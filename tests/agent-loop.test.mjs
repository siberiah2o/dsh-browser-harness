import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentLoop } from '../src/harness/agent-loop.js';
import { DEFAULT_SETTINGS, RUN_STATUS } from '../src/shared/constants.js';

test('AgentLoop executes multi-step observe -> click -> complete and passes back reasoning_content', async () => {
  const capturedWireRequests = [];
  let llmTurn = 0;

  const loop = new AgentLoop({
    getSettings: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
    onStateChange: () => {},
    toolExecutor: {
      getTabBrief: async (id) => ({ id, title: 'Demo Page', url: 'https://example.com', cdpAttached: false }),
      onRunStatusChanged: async () => {},
      executeTool: async (call) => {
        if (call.name === 'browser_observe') {
          return {
            output: 'URL: https://example.com\nInteractive Elements (1):\n  [1] <button> "Search" @(100,200)',
            preview: 'Observed 1 element',
            screenshotDataUrl: 'data:image/jpeg;base64,SHOT1'
          };
        }
        if (call.name === 'browser_click') {
          return {
            output: '已点击 [1] <button> "Search"',
            preview: '已点击 [1]'
          };
        }
        return { output: 'ok' };
      }
    },
    llmStreamer: async (opts) => {
      capturedWireRequests.push(opts.messages);
      llmTurn++;
      if (llmTurn === 1) {
        return {
          content: '',
          reasoning_content: 'Let me observe the page first.',
          tool_calls: [{ id: 'c1', type: 'function', function: { name: 'browser_observe', arguments: '{}' } }],
          finish_reason: 'tool_calls',
          usage: { prompt_tokens: 100, completion_tokens: 20 }
        };
      }
      if (llmTurn === 2) {
        return {
          content: '',
          reasoning_content: 'Button [1] is Search, clicking it now.',
          tool_calls: [{ id: 'c2', type: 'function', function: { name: 'browser_click', arguments: '{"ref":1}' } }],
          finish_reason: 'tool_calls',
          usage: { prompt_tokens: 220, completion_tokens: 25 }
        };
      }
      return {
        content: '已完成点击搜索按钮并确认结果。',
        reasoning_content: 'All done.',
        tool_calls: [],
        finish_reason: 'stop',
        usage: { prompt_tokens: 260, completion_tokens: 30 }
      };
    }
  });

  await loop.startTask({ prompt: '帮我点击页面上的搜索按钮', tabId: 42 });

  assert.equal(loop.status, RUN_STATUS.COMPLETED);
  assert.equal(loop.stepCount, 3);
  assert.equal(loop.usageTotals.promptTokens, 580);

  // Check turn 2 request replayed turn 1's `reasoning_content` + screenshot attachment!
  const secondTurnMsgs = capturedWireRequests[1];
  const replayedAssistant = secondTurnMsgs.find((m) => m.role === 'assistant');
  assert.equal(replayedAssistant.reasoning_content, 'Let me observe the page first.');
  assert.equal(JSON.stringify(secondTurnMsgs).includes('SHOT1'), true);
});

test('AgentLoop pauses on ask_human and High-Risk Approval, then resumes cleanly after user resolution', async () => {
  const states = [];
  let turn = 0;

  const loop = new AgentLoop({
    getSettings: async () => ({ ...DEFAULT_SETTINGS, apiKey: 'sk-test' }),
    onStateChange: (snap) => states.push(snap.status),
    toolExecutor: {
      getTabBrief: async (id) => ({ id, title: 'Login', url: 'https://app.example.com/login', cdpAttached: false }),
      onRunStatusChanged: async () => {},
      executeTool: async (call, ctx) => {
        if (call.name === 'browser_evaluate_js') {
          const appr = await ctx.requestApproval({
            toolName: 'browser_evaluate_js',
            hostname: 'app.example.com',
            riskLevel: 'high',
            reason: '确认执行自定义 JS'
          });
          if (appr.decision === 'deny') {
            return { denied: true, output: 'Denied' };
          }
          return { output: 'Title is Dashboard' };
        }
        return { output: 'ok' };
      }
    },
    llmStreamer: async () => {
      turn++;
      if (turn === 1) {
        return {
          content: '',
          reasoning_content: 'Login has CAPTCHA, ask human.',
          tool_calls: [
            {
              id: 'h1',
              type: 'function',
              function: {
                name: 'ask_human',
                arguments: JSON.stringify({ prompt: '请完成登录和图形验证码', category: 'captcha' })
              }
            }
          ],
          finish_reason: 'tool_calls'
        };
      }
      if (turn === 2) {
        return {
          content: '',
          reasoning_content: 'Now verify dashboard title via JS.',
          tool_calls: [
            {
              id: 'j1',
              type: 'function',
              function: {
                name: 'browser_evaluate_js',
                arguments: JSON.stringify({ expression: 'document.title' })
              }
            }
          ],
          finish_reason: 'tool_calls'
        };
      }
      return {
        content: '登录与校验均已完成！',
        tool_calls: [],
        finish_reason: 'stop'
      };
    }
  });

  const runPromise = loop.startTask({ prompt: '登录后台并检查标题', tabId: 7 });

  // Wait until loop enters `WAITING_HUMAN`
  while (loop.status !== RUN_STATUS.WAITING_HUMAN) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(loop.pendingHuman.category, 'captcha');
  loop.resolveHumanHandoff('我已经完成登录和验证码了');

  // Wait until loop enters `WAITING_APPROVAL`
  while (loop.status !== RUN_STATUS.WAITING_APPROVAL) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(loop.pendingApproval.toolName, 'browser_evaluate_js');
  loop.resolveApproval('allow_once');

  await runPromise;
  assert.equal(loop.status, RUN_STATUS.COMPLETED);
  assert.ok(states.includes(RUN_STATUS.WAITING_HUMAN));
  assert.ok(states.includes(RUN_STATUS.WAITING_APPROVAL));
});
