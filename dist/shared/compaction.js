/**
 * Harness Context Compaction & Screenshot Budget Pruner.
 *
 * Inspired by `@deepseek-ai/dsh-compaction-tool-result-pruner` and `@deepseek-ai/dsh-llm-deepseek`:
 * - Keeps durable step history intact for UI inspection
 * - Prunes older screenshots (`data:image/...`) beyond `maxRetainedScreenshots` when projecting wire messages
 * - Compacts stale `browser_observe` DOM dumps in older turns so 25+ step runs stay nimble & cache-friendly
 */

const STALE_OBSERVE_KEEP_RECENT = 3;
const MAX_TOOL_TEXT_CHARS = 18000;

/**
 * Project internal harness conversation history into DeepSeek Chat Completions `WireMessage[]`.
 *
 * Crucial DeepSeek API wire rules enforced here:
 * 1. `assistant` messages with `tool_calls` ALWAYS serialize `content: msg.content || ""` (never `null`),
 *    and ALWAYS preserve `reasoning_content` when present (required in DeepSeek thinking mode!).
 * 2. `tool` messages ALWAYS have `content: string` (non-empty, fallback `"(no output)"`).
 * 3. Tool-produced screenshots are emitted as a single trailing `role: "user"` multimodal message
 *    immediately after the consecutive `role: "tool"` batch (matching `dsh-llm-deepseek` wire projection!),
 *    ONLY if `supportsVision` is true and within the `maxRetainedScreenshots` budget.
 *
 * @param {object} params
 * @param {string} params.systemPrompt
 * @param {Array<object>} params.history - Internal harness entries
 * @param {boolean} params.supportsVision
 * @param {number} [params.maxRetainedScreenshots=2]
 * @returns {Array<object>}
 */
export function buildWireMessages({
  systemPrompt,
  history,
  supportsVision = true,
  maxRetainedScreenshots = 2
}) {
  /** @type {Array<object>} */
  const wire = [
    {
      role: 'system',
      content: systemPrompt
    }
  ];

  // Identify indices of entries carrying screenshots so we only retain the newest N
  const screenshotEntryIndices = [];
  history.forEach((entry, idx) => {
    if (entry.role === 'tool_batch' && Array.isArray(entry.results)) {
      const hasShot = entry.results.some((r) => Boolean(r.screenshotDataUrl));
      if (hasShot) screenshotEntryIndices.push(idx);
    } else if (entry.role === 'user' && entry.screenshotDataUrl) {
      screenshotEntryIndices.push(idx);
    }
  });

  const retainedShotSet = new Set(
    maxRetainedScreenshots > 0
      ? screenshotEntryIndices.slice(-maxRetainedScreenshots)
      : []
  );

  // Identify indices of `browser_observe` results so older DOM trees get compacted
  const observeLocations = [];
  history.forEach((entry, idx) => {
    if (entry.role === 'tool_batch' && Array.isArray(entry.results)) {
      entry.results.forEach((res, rIdx) => {
        if (res.toolName === 'browser_observe') {
          observeLocations.push(`${idx}:${rIdx}`);
        }
      });
    }
  });
  const recentObserveSet = new Set(observeLocations.slice(-STALE_OBSERVE_KEEP_RECENT));

  for (let idx = 0; idx < history.length; idx++) {
    const entry = history[idx];

    if (entry.role === 'user') {
      if (supportsVision && entry.screenshotDataUrl && retainedShotSet.has(idx)) {
        wire.push({
          role: 'user',
          content: [
            { type: 'text', text: entry.content || '' },
            { type: 'image_url', image_url: { url: entry.screenshotDataUrl } }
          ]
        });
      } else {
        wire.push({
          role: 'user',
          content: entry.content || ''
        });
      }
      continue;
    }

    if (entry.role === 'assistant') {
      const hasToolCalls = Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0;
      /** @type {Record<string, any>} */
      const assistantWire = {
        role: 'assistant',
        content: hasToolCalls ? (entry.content ?? '') : (entry.content ?? '')
      };

      if (typeof entry.reasoning_content === 'string') {
        assistantWire.reasoning_content = entry.reasoning_content;
      }

      if (hasToolCalls) {
        assistantWire.tool_calls = entry.tool_calls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.function.name,
            arguments:
              typeof tc.function.arguments === 'string'
                ? tc.function.arguments
                : JSON.stringify(tc.function.arguments || {})
          }
        }));
      }

      wire.push(assistantWire);
      continue;
    }

    if (entry.role === 'tool_batch' && Array.isArray(entry.results)) {
      const pendingImages = [];

      for (let rIdx = 0; rIdx < entry.results.length; rIdx++) {
        const res = entry.results[rIdx];
        let textOutput = typeof res.output === 'string' ? res.output : JSON.stringify(res.output ?? {});

        // Compact stale full-page DOM snapshots while preserving URL/title summary
        const locKey = `${idx}:${rIdx}`;
        if (res.toolName === 'browser_observe' && !recentObserveSet.has(locKey) && textOutput.length > 600) {
          const headerLines = textOutput.split('\n').slice(0, 6).join('\n');
          textOutput = `${headerLines}\n... [历史页面元素快照已折叠以节省上下文；如需最新状态请重新调用 browser_observe]`;
        } else if (textOutput.length > MAX_TOOL_TEXT_CHARS) {
          textOutput = `${textOutput.slice(0, MAX_TOOL_TEXT_CHARS)}\n... [输出过长已截断]`;
        }

        wire.push({
          role: 'tool',
          tool_call_id: res.toolCallId,
          content: textOutput || '(no output)'
        });

        if (res.screenshotDataUrl) {
          if (supportsVision && retainedShotSet.has(idx)) {
            pendingImages.push({
              toolName: res.toolName,
              url: res.screenshotDataUrl,
              caption: res.screenshotCaption || `页面实时视觉快照 (${res.toolName})`
            });
          }
        }
      }

      // Emit shared multimodal user message right after consecutive `tool` messages
      if (pendingImages.length > 0) {
        const parts = [];
        for (const img of pendingImages) {
          parts.push({
            type: 'text',
            text: `[视觉感知附件] ${img.caption}（带黄色/蓝色数字角标 [ref] 对应可交互元素编号）：`
          });
          parts.push({
            type: 'image_url',
            image_url: { url: img.url }
          });
        }
        wire.push({
          role: 'user',
          content: parts
        });
      }
    }
  }

  return wire;
}
