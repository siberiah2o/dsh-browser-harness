import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyActionRisk, evaluateUrlPolicy, matchDomainPattern } from '../src/shared/security.js';
import { buildWireMessages } from '../src/shared/compaction.js';
import { DEFAULT_SETTINGS } from '../src/shared/constants.js';

test('Domain policy enforces blocklist wildcards, restricted protocols, and session approvals', () => {
  assert.equal(matchDomainPattern('cashier.alipay.com', '*.alipay.com'), true);
  assert.equal(matchDomainPattern('alipay.com', '*.alipay.com'), true);
  assert.equal(matchDomainPattern('github.com', '*.alipay.com'), false);

  const chromeCheck = evaluateUrlPolicy('chrome://extensions', DEFAULT_SETTINGS);
  assert.equal(chromeCheck.allowed, false);
  assert.equal(Boolean(chromeCheck.requiresApproval), false);

  const payCheck = evaluateUrlPolicy('https://cashier.alipay.com/pay', DEFAULT_SETTINGS);
  assert.equal(payCheck.allowed, false);
  assert.equal(payCheck.requiresApproval, true);

  // Once approved for the session, subsequent checks allow it
  const approvedSet = new Set(['cashier.alipay.com']);
  const payApproved = evaluateUrlPolicy('https://cashier.alipay.com/pay', DEFAULT_SETTINGS, approvedSet);
  assert.equal(payApproved.allowed, true);
});

test('High-risk action classifier flags password fields, payment/delete buttons, and custom JS', () => {
  const pwdRisk = classifyActionRisk(
    'browser_type',
    { ref: 4, text: 'secret123' },
    { inputType: 'password', placeholder: '请输入登录密码' },
    DEFAULT_SETTINGS
  );
  assert.equal(pwdRisk.highRisk, true);

  const payClickRisk = classifyActionRisk(
    'browser_click',
    { ref: 9 },
    { tag: 'button', text: '立即支付 ¥199' },
    DEFAULT_SETTINGS
  );
  assert.equal(payClickRisk.highRisk, true);

  const safeClick = classifyActionRisk(
    'browser_click',
    { ref: 2 },
    { tag: 'a', text: '查看产品文档' },
    DEFAULT_SETTINGS
  );
  assert.equal(safeClick.highRisk, false);

  const evalRisk = classifyActionRisk('browser_evaluate_js', { expression: 'document.cookie' }, null, DEFAULT_SETTINGS);
  assert.equal(evalRisk.highRisk, true);
});

test('buildWireMessages preserves reasoning_content, keeps tool role string-only, and prunes older screenshots', () => {
  const history = [
    { role: 'user', content: 'Open dashboard and inspect' },
    {
      role: 'assistant',
      content: '',
      reasoning_content: 'Step 1 thinking',
      tool_calls: [{ id: 'tc_1', type: 'function', function: { name: 'browser_observe', arguments: '{}' } }]
    },
    {
      role: 'tool_batch',
      results: [
        {
          toolCallId: 'tc_1',
          toolName: 'browser_observe',
          output: 'URL: https://example.com/1\nTitle: Old\n' + 'x'.repeat(800),
          screenshotDataUrl: 'data:image/jpeg;base64,OLD_SHOT_1'
        }
      ]
    },
    {
      role: 'assistant',
      content: '',
      reasoning_content: 'Step 2 thinking',
      tool_calls: [{ id: 'tc_2', type: 'function', function: { name: 'browser_click', arguments: '{"ref":1}' } }]
    },
    {
      role: 'tool_batch',
      results: [
        {
          toolCallId: 'tc_2',
          toolName: 'browser_click',
          output: 'Clicked [1]',
          screenshotDataUrl: 'data:image/jpeg;base64,NEW_SHOT_2'
        }
      ]
    }
  ];

  const wire = buildWireMessages({
    systemPrompt: 'SYS',
    history,
    supportsVision: true,
    maxRetainedScreenshots: 1
  });

  // Verify assistant turns retain `reasoning_content` and non-null string `content`
  const asstTurns = wire.filter((m) => m.role === 'assistant');
  assert.equal(asstTurns.length, 2);
  assert.equal(asstTurns[0].content, '');
  assert.equal(asstTurns[0].reasoning_content, 'Step 1 thinking');
  assert.equal(asstTurns[1].reasoning_content, 'Step 2 thinking');

  // Verify `tool` messages are plain strings
  const toolTurns = wire.filter((m) => m.role === 'tool');
  assert.equal(toolTurns.length, 2);
  assert.equal(typeof toolTurns[0].content, 'string');
  assert.equal(typeof toolTurns[1].content, 'string');

  // Verify OLD_SHOT_1 was pruned while NEW_SHOT_2 is projected into a trailing multimodal `user` message
  const serialized = JSON.stringify(wire);
  assert.equal(serialized.includes('OLD_SHOT_1'), false);
  assert.equal(serialized.includes('NEW_SHOT_2'), true);
});
