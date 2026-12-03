import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequestBody, streamDeepSeekCompletion } from '../src/harness/deepseek-client.js';

function makeSseResponse(events, status = 200) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const ev of events) {
        const line = typeof ev === 'string' ? `data: ${ev}\n\n` : `data: ${JSON.stringify(ev)}\n\n`;
        controller.enqueue(encoder.encode(line));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    }
  });

  return new Response(stream, {
    status,
    headers: { 'Content-Type': 'text/event-stream' }
  });
}

test('buildRequestBody configures DeepSeek thinking mode & reasoning_effort accurately', () => {
  const enabled = buildRequestBody({
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [],
    supportsThinking: true,
    reasoningEffort: 'high'
  });
  assert.deepEqual(enabled.thinking, { type: 'enabled' });
  assert.equal(enabled.reasoning_effort, 'high');

  const disabled = buildRequestBody({
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'hi' }],
    supportsThinking: true,
    reasoningEffort: 'off'
  });
  assert.deepEqual(disabled.thinking, { type: 'disabled' });
  assert.equal(disabled.reasoning_effort, undefined);
});

test('streamDeepSeekCompletion streams reasoning_content and preserves tool_call id/name across empty continuation deltas', async () => {
  const reasoningStreamed = [];
  const res = await streamDeepSeekCompletion({
    apiKey: 'sk-test-key',
    baseUrl: 'https://api.deepseek.com/',
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'Click button 3' }],
    onDelta: (d) => {
      if (d.reasoningDelta) reasoningStreamed.push(d.reasoningDelta);
    },
    fetchImpl: async () =>
      makeSseResponse([
        { choices: [{ delta: { role: 'assistant', reasoning_content: '' } }] },
        { choices: [{ delta: { reasoning_content: 'First observe ' } }] },
        { choices: [{ delta: { reasoning_content: 'element [3].' } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_abc123',
                    type: 'function',
                    function: { name: 'browser_click', arguments: '{"re' }
                  }
                ]
              }
            }
          ]
        },
        {
          choices: [
            {
              delta: {
                // Simulate gateway emitting empty string / null id & name on continuation chunks
                tool_calls: [
                  {
                    index: 0,
                    id: '',
                    function: { name: null, arguments: 'f": 3}' }
                  }
                ]
              },
              finish_reason: 'tool_calls'
            }
          ],
          usage: { prompt_tokens: 120, completion_tokens: 45 }
        }
      ])
  });

  assert.equal(res.reasoning_content, 'First observe element [3].');
  assert.equal(reasoningStreamed.join(''), 'First observe element [3].');
  assert.equal(res.tool_calls.length, 1);
  assert.equal(res.tool_calls[0].id, 'call_abc123');
  assert.equal(res.tool_calls[0].function.name, 'browser_click');
  assert.deepEqual(JSON.parse(res.tool_calls[0].function.arguments), { ref: 3 });
  assert.equal(res.finish_reason, 'tool_calls');
  assert.equal(res.usage.prompt_tokens, 120);
});

test('streamDeepSeekCompletion automatically retries without thinking param if 3rd-party gateway rejects it', async () => {
  const bodies = [];
  let callCount = 0;

  const res = await streamDeepSeekCompletion({
    apiKey: 'sk-gateway',
    baseUrl: 'https://custom-gateway.example.com/v1',
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'Hello' }],
    fetchImpl: async (_url, init) => {
      callCount++;
      bodies.push(JSON.parse(init.body));
      if (callCount === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'Unknown parameter: thinking' } }),
          { status: 400 }
        );
      }
      return makeSseResponse([
        { choices: [{ delta: { content: 'Gateway OK' }, finish_reason: 'stop' }] }
      ]);
    }
  });

  assert.equal(callCount, 2);
  assert.deepEqual(bodies[0].thinking, { type: 'enabled' });
  assert.equal(bodies[1].thinking, undefined);
  assert.equal(res.content, 'Gateway OK');
});
