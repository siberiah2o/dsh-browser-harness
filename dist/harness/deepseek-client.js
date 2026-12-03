/**
 * DeepSeek Chat Completions Streaming Client (`POST {baseURL}/chat/completions`).
 *
 * Implements exact DeepSeek V4/V4.1 wire semantics:
 * - Top-level `thinking: { type: 'enabled' | 'disabled' }` + `reasoning_effort` ('low' | 'high' | 'max')
 * - Incremental SSE streaming for `reasoning_content`, `content`, and indexed `tool_calls` deltas
 * - Preserves first-seen `tool_calls[i].id` & `function.name` when continuation chunks emit `""` or `null`
 * - Automatic graceful fallback if a custom 3rd-party OpenAI gateway rejects `thinking` field
 */

import { normalizeBaseUrl, sleep } from '../shared/protocol.js';

export class DeepSeekApiError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   * @param {number} [status]
   */
  constructor(message, code, status = 0) {
    super(message);
    this.name = 'DeepSeekApiError';
    this.code = code;
    this.status = status;
  }
}

/**
 * Build request body for DeepSeek Chat Completions.
 * @param {object} opts
 */
export function buildRequestBody({
  model,
  messages,
  tools,
  supportsThinking = true,
  reasoningEffort = 'low',
  temperature = 0.2,
  maxTokens = 8192,
  includeThinkingParam = true
}) {
  /** @type {Record<string, any>} */
  const body = {
    model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: maxTokens
  };

  if (Array.isArray(tools) && tools.length > 0) {
    body.tools = tools;
  }

  const isOfficialReasonerAlias = model === 'deepseek-reasoner';

  if (includeThinkingParam && supportsThinking && !isOfficialReasonerAlias) {
    if (!reasoningEffort || reasoningEffort === 'off') {
      body.thinking = { type: 'disabled' };
      body.temperature = temperature;
    } else {
      body.thinking = { type: 'enabled' };
      if (['low', 'high', 'max'].includes(reasoningEffort)) {
        body.reasoning_effort = reasoningEffort;
      }
    }
  } else if (!isOfficialReasonerAlias) {
    body.temperature = temperature;
  }

  return body;
}

/**
 * Parse SSE lines from a ReadableStream async iterator.
 * @param {ReadableStream<Uint8Array>} stream
 * @param {AbortSignal} [signal]
 */
export async function* parseSseStream(stream, signal) {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let boundary;
      while ((boundary = buffer.indexOf('\n')) !== -1) {
        const rawLine = buffer.slice(0, boundary).replace(/\r$/, '');
        buffer = buffer.slice(boundary + 1);

        const line = rawLine.trim();
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('data:')) {
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') {
            return;
          }
          yield payload;
        }
      }
    }

    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const payload = tail.slice(5).trim();
      if (payload && payload !== '[DONE]') {
        yield payload;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // Ignore lock release errors
    }
  }
}

/**
 * Stream a single chat completion turn from DeepSeek API.
 *
 * @param {object} options
 * @param {string} options.apiKey
 * @param {string} options.baseUrl
 * @param {string} options.model
 * @param {Array<object>} options.messages
 * @param {Array<object>} [options.tools]
 * @param {boolean} [options.supportsThinking]
 * @param {string} [options.reasoningEffort]
 * @param {number} [options.temperature]
 * @param {AbortSignal} [options.signal]
 * @param {(delta: { reasoningDelta?: string, contentDelta?: string, toolCallPreview?: Array<object>, usage?: object }) => void} [options.onDelta]
 * @param {typeof fetch} [options.fetchImpl]
 * @returns {Promise<{ content: string, reasoning_content?: string, tool_calls: Array<object>, finish_reason: string|null, usage: object|null }>}
 */
export async function streamDeepSeekCompletion(options) {
  const {
    apiKey,
    baseUrl,
    model,
    messages,
    tools,
    supportsThinking = true,
    reasoningEffort = 'low',
    temperature = 0.2,
    signal,
    onDelta,
    fetchImpl = globalThis.fetch
  } = options;

  const trimmedKey = (apiKey || '').trim();
  if (!trimmedKey) {
    throw new DeepSeekApiError(
      '尚未配置 DeepSeek API Key，请点击右上角「设置」填入你的 API Key。',
      'MISSING_CREDENTIAL'
    );
  }

  const endpoint = `${normalizeBaseUrl(baseUrl)}/chat/completions`;
  let includeThinkingParam = true;
  let attempt = 0;
  const maxRetries = 2;

  while (true) {
    attempt++;
    const body = buildRequestBody({
      model,
      messages,
      tools,
      supportsThinking,
      reasoningEffort,
      temperature,
      includeThinkingParam
    });

    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
          Authorization: `Bearer ${trimmedKey}`
        },
        body: JSON.stringify(body),
        signal
      });
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) {
        throw err;
      }
      if (attempt <= maxRetries) {
        await sleep(600 * attempt, signal);
        continue;
      }
      throw new DeepSeekApiError(
        `网络请求失败 (${err?.message || '连接异常'})，请检查 Base URL 或网络。`,
        'TRANSPORT'
      );
    }

    if (!response.ok) {
      let errText = '';
      let parsedMsg = '';
      try {
        errText = await response.text();
        const json = JSON.parse(errText);
        parsedMsg = json?.error?.message || errText;
      } catch {
        parsedMsg = errText || `HTTP ${response.status}`;
      }

      // If a 3rd-party gateway doesn't recognize `thinking` or `reasoning_effort`, retry once cleanly without it
      if (
        response.status === 400 &&
        includeThinkingParam &&
        /(thinking|reasoning_effort)/i.test(parsedMsg) &&
        !/reasoning_content/i.test(parsedMsg)
      ) {
        includeThinkingParam = false;
        continue;
      }

      // Retry transient 429 / 5xx once
      if ((response.status === 429 || response.status >= 500) && attempt <= maxRetries) {
        await sleep(900 * attempt, signal);
        continue;
      }

      const code =
        response.status === 401 || response.status === 403
          ? 'AUTH'
          : response.status === 429
            ? 'RATE_LIMIT'
            : response.status === 400
              ? 'INVALID_REQUEST'
              : `HTTP_${response.status}`;

      throw new DeepSeekApiError(`DeepSeek API 错误 (${response.status}): ${parsedMsg}`, code, response.status);
    }

    if (!response.body) {
      throw new DeepSeekApiError('响应流为空 (empty body)', 'MALFORMED_RESPONSE');
    }

    let content = '';
    let reasoning = '';
    let sawReasoningField = false;
    let finishReason = null;
    let usage = null;

    /** @type {Map<number, { id: string, type: 'function', function: { name: string, arguments: string } }>} */
    const toolCallMap = new Map();

    for await (const rawPayload of parseSseStream(response.body, signal)) {
      let chunk;
      try {
        chunk = JSON.parse(rawPayload);
      } catch {
        continue;
      }

      if (chunk.usage) {
        usage = chunk.usage;
      }

      const choice = chunk.choices?.[0];
      if (!choice) {
        if (chunk.usage && onDelta) onDelta({ usage: chunk.usage });
        continue;
      }

      if (choice.finish_reason) {
        finishReason = choice.finish_reason;
      }

      const delta = choice.delta;
      if (!delta) continue;

      let reasoningDelta = '';
      let contentDelta = '';
      let updatedToolCalls = false;

      if (typeof delta.reasoning_content === 'string') {
        sawReasoningField = true;
        if (delta.reasoning_content.length > 0) {
          reasoning += delta.reasoning_content;
          reasoningDelta = delta.reasoning_content;
        }
      }

      if (typeof delta.content === 'string' && delta.content.length > 0) {
        content += delta.content;
        contentDelta = delta.content;
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const tcDelta of delta.tool_calls) {
          const idx = typeof tcDelta.index === 'number' ? tcDelta.index : 0;
          let entry = toolCallMap.get(idx);
          if (!entry) {
            entry = {
              id: tcDelta.id || `call_${idx}_${Date.now()}`,
              type: 'function',
              function: {
                name: tcDelta.function?.name || '',
                arguments: ''
              }
            };
            toolCallMap.set(idx, entry);
          } else {
            // Retain established id/name if continuation delta repeats "" or null
            if (tcDelta.id) entry.id = tcDelta.id;
            if (tcDelta.function?.name) entry.function.name = tcDelta.function.name;
          }

          if (typeof tcDelta.function?.arguments === 'string') {
            entry.function.arguments += tcDelta.function.arguments;
          }
          updatedToolCalls = true;
        }
      }

      if (onDelta && (reasoningDelta || contentDelta || updatedToolCalls || chunk.usage)) {
        onDelta({
          reasoningDelta: reasoningDelta || undefined,
          contentDelta: contentDelta || undefined,
          toolCallPreview: updatedToolCalls
            ? Array.from(toolCallMap.entries())
                .sort((a, b) => a[0] - b[0])
                .map(([, v]) => ({
                  id: v.id,
                  name: v.function.name,
                  argumentsPreview: v.function.arguments
                }))
            : undefined,
          usage: chunk.usage || undefined
        });
      }
    }

    const toolCalls = Array.from(toolCallMap.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);

    const result = {
      content,
      tool_calls: toolCalls,
      finish_reason: finishReason,
      usage
    };

    if (sawReasoningField) {
      result.reasoning_content = reasoning;
    }

    return result;
  }
}
