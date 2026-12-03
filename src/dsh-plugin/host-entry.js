/**
 * `dsh-browser-harness` — DeepSeek Harness (`dsh` / `dsh-desktop`) Host Plugin Entry.
 *
 * Execution Strategy:
 * 1. **Inside `dsh-desktop` (Electron)**: Routes every `browser_*` tool call directly to the
 *    embedded native `<webview>` inside the Right Sidebar via the authenticated `/api/dsh-browser-harness/bridge/*`
 *    channel — ZERO external Chrome window opened, 100% pixel-accurate sidebar resolution, 100% native UI interaction!
 * 2. **Headless CLI / Non-Desktop Fallback**: Falls back to `BrowserSupervisor` (CDP) only when no Desktop
 *    Right-Sidebar client bridge is active.
 */

import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { uid } from '../shared/protocol.js';
import { classifyActionRisk, evaluateUrlPolicy } from '../shared/security.js';
import { BrowserSupervisor } from './browser-controller.js';

export const name = 'dsh-browser-harness';
export const inject = ['tools', 'systemPrompt'];

export const Config = z.object({
  cdpPort: z.natural().max(65535).default(0)
    .description('仅无桌面界面（headless CLI）回退时的 CDP 端口（0 = 自动分配）'),
  browserKind: z.string().default('chrome')
    .description('headless 回退时默认启动的浏览器：chrome 或 edge'),
  showSetOfMarks: z.boolean().default(true)
    .description('在供模型读取的截图副本上绘制 [ref] 元素角标（不遮挡用户界面）'),
  confirmHighRisk: z.boolean().default(true)
    .description('对支付、删除、密码框输入等高敏动作启用安全护栏'),
  keepBrowserOnDispose: z.boolean().default(true)
    .description('退出时保留回退浏览器进程'),
  panel: z.boolean().default(true)
    .description('在右侧边栏启用原生嵌入式浏览器')
});

const ROUTE_PREFIX = '/api/dsh-browser-harness';

/**
 * Coordinates long-polling commands between `dsh` Host tools and the active `dsh-desktop` Renderer `<webview>`.
 */
class ClientWebviewBridge {
  constructor() {
    this.lastSeenMs = 0;
    /** @type {Array<object>} */
    this.queue = [];
    /** @type {Set<{ resolve: Function, timer: any }>} */
    this.pollWaiters = new Set();
    /** @type {Map<string, { resolve: Function, reject: Function, timer: any }>} */
    this.inflight = new Map();
    /** @type {Array<(msg: any) => void>} */
    this.handoffWaiters = [];
    this.liveState = {
      activeTabId: null,
      url: '',
      title: '',
      handoffMode: false,
      persistMarks: false,
      confirmHighRisk: true,
      lastMarks: []
    };
  }

  isClientConnected() {
    return Date.now() - this.lastSeenMs < 35000 || this.pollWaiters.size > 0;
  }

  touchClient() {
    this.lastSeenMs = Date.now();
  }

  /**
   * Called by `client.js` long-poll (`POST /bridge/poll`).
   * Immediately delivers queued commands or waits up to 25s.
   */
  waitForNextCommand(signal) {
    this.touchClient();
    if (this.queue.length > 0) {
      return Promise.resolve({ commands: this.queue.splice(0, this.queue.length) });
    }

    return new Promise((resolve) => {
      const waiter = {
        resolve,
        timer: setTimeout(() => {
          this.pollWaiters.delete(waiter);
          resolve({ commands: [] });
        }, 25000)
      };

      if (signal) {
        if (signal.aborted) {
          clearTimeout(waiter.timer);
          resolve({ commands: [] });
          return;
        }
        signal.addEventListener(
          'abort',
          () => {
            clearTimeout(waiter.timer);
            this.pollWaiters.delete(waiter);
            resolve({ commands: [] });
          },
          { once: true }
        );
      }

      this.pollWaiters.add(waiter);
    });
  }

  /**
   * Dispatch a command to the Right-Sidebar `<webview>` and await its result.
   */
  dispatch(action, args = {}, timeoutMs = 25000, signal) {
    const requestId = uid('cmd');
    const cmd = { requestId, action, args };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.inflight.delete(requestId);
        reject(new Error(`右侧边栏浏览器执行超时 (${action})，请确认桌面端右侧边栏处于可用状态。`));
      }, timeoutMs);

      const onAbort = () => {
        clearTimeout(timer);
        this.inflight.delete(requestId);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal) {
        if (signal.aborted) {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      this.inflight.set(requestId, {
        resolve: (val) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve(val);
        },
        reject: (err) => {
          if (signal) signal.removeEventListener('abort', onAbort);
          reject(err);
        },
        timer
      });

      if (this.pollWaiters.size > 0) {
        const first = this.pollWaiters.values().next().value;
        this.pollWaiters.delete(first);
        clearTimeout(first.timer);
        first.resolve({ commands: [cmd] });
      } else {
        this.queue.push(cmd);
      }
    });
  }

  submitResult(payload) {
    this.touchClient();
    const entry = this.inflight.get(payload?.requestId);
    if (!entry) return;
    this.inflight.delete(payload.requestId);
    clearTimeout(entry.timer);

    if (payload.result?.marks) {
      this.liveState.lastMarks = payload.result.marks;
    }
    if (payload.result?.url) this.liveState.url = payload.result.url;
    if (payload.result?.title) this.liveState.title = payload.result.title;

    if (payload.ok) {
      entry.resolve(payload.result || {});
    } else {
      entry.reject(new Error(payload.error || '浏览器操作失败'));
    }
  }

  handleClientEvent(ev) {
    this.touchClient();
    if (!ev) return;
    if (typeof ev.url === 'string') this.liveState.url = ev.url;
    if (typeof ev.title === 'string') this.liveState.title = ev.title;
    if (typeof ev.handoffMode === 'boolean') this.liveState.handoffMode = ev.handoffMode;
    if (typeof ev.persistMarks === 'boolean') this.liveState.persistMarks = ev.persistMarks;
    if (typeof ev.confirmHighRisk === 'boolean') this.liveState.confirmHighRisk = ev.confirmHighRisk;

    if (ev.type === 'handoff-resumed') {
      this.liveState.handoffMode = false;
      const waiters = [...this.handoffWaiters];
      this.handoffWaiters = [];
      for (const w of waiters) {
        w({ resumed: true, note: ev.note || '用户已完成手动操作并交回控制权。' });
      }
    }
  }

  waitForHandoffResume(signal) {
    return new Promise((resolve, reject) => {
      const onDone = (res) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(res);
      };
      const onAbort = () => {
        this.handoffWaiters = this.handoffWaiters.filter((w) => w !== onDone);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.handoffWaiters.push(onDone);
    });
  }
}

const IMAGE_REF_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: {
      type: 'string',
      enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
      required: true
    },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object',
      additionalProperties: false,
      properties: {
        width: { type: 'integer', required: true },
        height: { type: 'integer', required: true }
      }
    }
  }
};

const MULTIMODAL_OUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', required: true },
    image: IMAGE_REF_SCHEMA
  }
};

function renderMultimodalOutput(_args, value) {
  const blocks = [{ type: 'text', text: value.text }];
  if (value.image) {
    blocks.push({
      type: 'image',
      attachment: value.image
    });
  }
  return blocks;
}

async function maybeAttachScreenshot(ctx, exec, screenshotBytesOrBase64, fileName = 'browser-viewport.jpg') {
  if (!screenshotBytesOrBase64) return undefined;
  const attachments = ctx.get('attachments');
  if (!attachments) return undefined;

  let bytes;
  if (typeof screenshotBytesOrBase64 === 'string') {
    const raw = screenshotBytesOrBase64.replace(/^data:image\/\w+;base64,/, '');
    if (!raw) return undefined;
    bytes = new Uint8Array(Buffer.from(raw, 'base64'));
  } else {
    bytes = screenshotBytesOrBase64;
  }
  if (!bytes || bytes.byteLength === 0) return undefined;

  try {
    const llm = ctx.get('llm');
    const routed = exec?.agent?.session?.requestHeader?.()?.config;
    const provider = routed?.provider ?? exec?.agent?.options?.provider;
    const model = routed?.model ?? exec?.agent?.options?.model;
    if (llm && provider && model) {
      const info = await llm.resolveModelInfo(provider, model, exec?.signal);
      if (!info?.inputModalities || !info.inputModalities.includes('image')) {
        return undefined;
      }
    }
  } catch {
    return undefined;
  }

  try {
    const ref = await attachments.saveImage({
      data: bytes,
      mediaType: 'image/jpeg',
      name: fileName
    });
    return {
      attachmentId: ref.attachmentId,
      mediaType: ref.mediaType,
      bytes: ref.bytes,
      width: ref.width,
      height: ref.height,
      ...(ref.name !== undefined ? { name: ref.name } : {}),
      ...(ref.originalDimensions !== undefined ? { originalDimensions: { ...ref.originalDimensions } } : {})
    };
  } catch {
    return undefined;
  }
}

function registerSystemPrompt(ctx, bridge, supervisor) {
  return ctx.systemPrompt.section({
    name: 'dsh-browser-harness',
    order: 110,
    text: () => {
      const desktopReady = bridge.isClientConnected();
      const statusText = desktopReady
        ? `当前已接入桌面端右侧边栏内置浏览器（当前页：${bridge.liveState.url || '待打开'}）。调用 \`browser_open\` 会直接在右侧边栏打开并控制网页，不会额外弹出外部浏览器窗口。`
        : supervisor.cdpPort
          ? `当前通过 CDP 连接外部受控浏览器 (端口 ${supervisor.cdpPort})。`
          : '调用 `browser_open` 即可打开受控浏览器并开始浏览与交互。';

      return [
        '## 浏览器控制 (Sidebar Browser Harness)',
        statusText,
        '- **核心流程**：`browser_open` 打开网址 -> `browser_observe` 获取可交互元素编号 `[ref]` 与标注截图 -> `browser_click` / `browser_type` / `browser_scroll` / `browser_select` 传入 `ref` 交互。',
        '- **页面内实时思考状态**：调用各 `browser_*` 工具时建议传入简短 `thought`（例如“定位搜索框并提交关键词”），网页内的 AGY 悬浮浮窗会实时向用户展示你的思考与操作步骤。',
        '- **人机接力底线**：遇到账号密码、二次验证（2FA）、图形验证码或真实支付页面时，严禁自行猜测或绕过，必须调用 `browser_handoff` 交由用户在右侧边栏手动完成后继续。'
      ].join('\n');
    }
  });
}

function registerTools(ctx, bridge, supervisor, config) {
  const defaultBrowserKind = config.browserKind || 'chrome';
  const sessionApprovedHosts = new Set();

  const useDesktopWebview = () => bridge.isClientConnected();

  const checkRisk = (toolName, args, ref) => {
    const meta =
      ref !== undefined
        ? useDesktopWebview()
          ? bridge.liveState.lastMarks.find((m) => Number(m.ref) === Number(ref)) || null
          : supervisor.resolveCachedMeta(ref)
        : null;
    const enabled = useDesktopWebview() ? bridge.liveState.confirmHighRisk : supervisor.confirmHighRisk;
    return classifyActionRisk(toolName, args, meta, { confirmHighRisk: enabled });
  };

  const checkUrl = (url) =>
    evaluateUrlPolicy(
      url,
      {
        domainPolicy: 'allow-all-except-blocked',
        domainBlocklist: ['*.alipay.com', '*.paypal.com', '*.stripe.com']
      },
      sessionApprovedHosts
    );

  const disposers = [
    ctx.tools.register(
      defineTool({
        name: 'browser_open',
        description:
          '在右侧边栏内置浏览器中打开指定 URL（支持 back / forward / reload），自动扫描页面可交互元素 [ref] 并返回状态与标注截图。',
        parameters: {
          url: { type: 'string', description: '要访问的完整网址（action 为 goto 时必填）' },
          action: { type: 'string', enum: ['goto', 'back', 'forward', 'reload'], description: '导航类型，默认 goto' },
          thought: { type: 'string', description: '简短说明这一步的目的（将显示在页面内 AGY 悬浮条）' },
          confirm_restricted_domain: { type: 'boolean', description: '用户明确授权访问敏感黑名单域名后设为 true' }
        },
        output: { schema: MULTIMODAL_OUT_SCHEMA, render: renderMultimodalOutput },
        isConcurrencySafe: () => false,
        presentCall: (args) => ({
          card: 'generic',
          title: args.action && args.action !== 'goto' ? `Browser ${args.action}` : `Open ${args.url || 'browser'}`,
          kind: 'other'
        }),
        async execute(args, exec) {
          const navAction = args.action || 'goto';
          let normalizedUrl = '';
          if (navAction === 'goto') {
            if (!args.url || !args.url.trim()) {
              return { text: '错误：goto 导航必须提供非空 url 参数。' };
            }
            normalizedUrl = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(args.url.trim())
              ? args.url.trim()
              : `https://${args.url.trim()}`;
            const check = checkUrl(normalizedUrl);
            if (!check.allowed && !args.confirm_restricted_domain) {
              return {
                text: `安全护栏拦截：${check.reason}\n请先征求用户确认是否允许访问 "${check.hostname || normalizedUrl}"；获准后可传 confirm_restricted_domain: true 重试，或调用 browser_handoff 让用户亲自操作。`
              };
            }
            if (args.confirm_restricted_domain && check.hostname) {
              sessionApprovedHosts.add(check.hostname);
            }
          }

          if (useDesktopWebview()) {
            const res = await bridge.dispatch(
              'open',
              { url: normalizedUrl, action: navAction, thought: args.thought || '', drawMarks: config.showSetOfMarks !== false },
              25000,
              exec.signal
            );
            const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBase64, 'browser-open.jpg');
            return {
              text: `已在右侧边栏打开: ${res.url || normalizedUrl}\n\n${res.formattedText || ''}`,
              ...(image ? { image } : {})
            };
          }

          await supervisor.ensureBrowser({ browserKind: defaultBrowserKind });
          const obs = await supervisor.navigate(normalizedUrl, navAction);
          const image = await maybeAttachScreenshot(ctx, exec, obs.screenshotBytes, 'browser-open.jpg');
          return { text: `已打开页面: ${obs.url}\n\n${obs.formattedText}`, ...(image ? { image } : {}) };
        }
      })
    ),

    ctx.tools.register(
      defineTool({
        name: 'browser_observe',
        description: '观察当前侧边栏浏览器页面：扫描可交互元素 [ref]、提取正文摘要，并在视觉模式下提供标注截图。',
        parameters: {
          include_text: { type: 'boolean', description: '是否提取正文摘要（默认 true）' },
          focus_selector: { type: 'string', description: '可选 CSS 选择器，限定观察区域' },
          thought: { type: 'string', description: '简短说明这一步的目的' }
        },
        output: { schema: MULTIMODAL_OUT_SCHEMA, render: renderMultimodalOutput },
        isConcurrencySafe: () => false,
        presentCall: () => ({ card: 'generic', title: 'Observe browser page', kind: 'read' }),
        async execute(args, exec) {
          if (useDesktopWebview()) {
            const res = await bridge.dispatch(
              'observe',
              {
                includeText: args.include_text !== false,
                focusSelector: args.focus_selector || '',
                thought: args.thought || '',
                drawMarks: config.showSetOfMarks !== false
              },
              20000,
              exec.signal
            );
            const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBase64, 'browser-observe.jpg');
            return { text: res.formattedText || '', ...(image ? { image } : {}) };
          }

          const obs = await supervisor.observe({
            includeText: args.include_text !== false,
            focusSelector: args.focus_selector || ''
          });
          const image = await maybeAttachScreenshot(ctx, exec, obs.screenshotBytes, 'browser-observe.jpg');
          return { text: obs.formattedText, ...(image ? { image } : {}) };
        }
      })
    ),

    ctx.tools.register(
      defineTool({
        name: 'browser_click',
        description: '点击页面元素（优先传最新 browser_observe 返回的 ref 编号，特殊区域可传坐标 x, y）。',
        parameters: {
          ref: { type: 'integer', description: '目标元素的 [ref] 数字编号' },
          x: { type: 'number', description: '可选视口横坐标' },
          y: { type: 'number', description: '可选视口纵坐标' },
          double_click: { type: 'boolean', description: '是否双击' },
          reason: { type: 'string', description: '点击意图简述' },
          thought: { type: 'string', description: '简短说明这一步的思考过程' },
          confirm_high_risk: { type: 'boolean', description: '仅用户明确同意高敏点击后设为 true' }
        },
        output: { schema: MULTIMODAL_OUT_SCHEMA, render: renderMultimodalOutput },
        isConcurrencySafe: () => false,
        presentCall: (args) => ({
          card: 'generic',
          title: args.reason ? `Click [${args.ref ?? ''}] · ${args.reason}` : `Click [${args.ref ?? `${args.x},${args.y}`}]`,
          kind: 'other'
        }),
        async execute(args, exec) {
          const risk = checkRisk('browser_click', args, args.ref);
          if (risk.highRisk && !args.confirm_high_risk) {
            return {
              text: `安全护栏拦截：${risk.reason}\n请先征求用户同意；若用户确认再带 confirm_high_risk: true 调用，或调用 browser_handoff 交由用户亲自点击。`
            };
          }

          if (useDesktopWebview()) {
            const res = await bridge.dispatch(
              'click',
              {
                ref: args.ref,
                x: args.x,
                y: args.y,
                doubleClick: Boolean(args.double_click),
                reason: args.reason || '',
                thought: args.thought || args.reason || '',
                drawMarks: config.showSetOfMarks !== false
              },
              20000,
              exec.signal
            );
            const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBase64, 'browser-click.jpg');
            return { text: `${res.actionSummary || '已点击'}\n\n${res.formattedText || ''}`, ...(image ? { image } : {}) };
          }

          const res = await supervisor.click({
            ref: args.ref,
            x: args.x,
            y: args.y,
            doubleClick: Boolean(args.double_click),
            reason: args.reason || ''
          });
          const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBytes, 'browser-click.jpg');
          return { text: `${res.actionSummary}\n\n${res.formattedText}`, ...(image ? { image } : {}) };
        }
      })
    ),

    ctx.tools.register(
      defineTool({
        name: 'browser_type',
        description: '在指定 [ref] 输入框中输入文字（兼容 React/Vue），可选清空与回车。',
        parameters: {
          ref: { type: 'integer', required: true, description: '输入框 [ref] 编号' },
          text: { type: 'string', required: true, description: '输入内容' },
          clear_first: { type: 'boolean', description: '是否先清空（默认 true）' },
          press_enter: { type: 'boolean', description: '输入后是否按回车' },
          thought: { type: 'string', description: '简短说明输入目的' },
          confirm_high_risk: { type: 'boolean', description: '用户明确授权填入敏感框时设为 true' }
        },
        output: { schema: MULTIMODAL_OUT_SCHEMA, render: renderMultimodalOutput },
        isConcurrencySafe: () => false,
        presentCall: (args) => ({
          card: 'generic',
          title: `Type into [${args.ref}]`,
          kind: 'other'
        }),
        async execute(args, exec) {
          const risk = checkRisk('browser_type', args, args.ref);
          if (risk.highRisk && !args.confirm_high_risk) {
            return { text: `敏感凭据保护：${risk.reason}\n请调用 browser_handoff 让用户在右侧边栏亲自输入密码或验证码。` };
          }

          if (useDesktopWebview()) {
            const res = await bridge.dispatch(
              'type',
              {
                ref: args.ref,
                text: args.text,
                clearFirst: args.clear_first !== false,
                pressEnter: Boolean(args.press_enter),
                thought: args.thought || '',
                drawMarks: config.showSetOfMarks !== false
              },
              20000,
              exec.signal
            );
            const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBase64, 'browser-type.jpg');
            return { text: `${res.actionSummary || '已输入'}\n\n${res.formattedText || ''}`, ...(image ? { image } : {}) };
          }

          const res = await supervisor.type({
            ref: args.ref,
            text: args.text,
            clearFirst: args.clear_first !== false,
            pressEnter: Boolean(args.press_enter)
          });
          const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBytes, 'browser-type.jpg');
          return { text: `${res.actionSummary}\n\n${res.formattedText}`, ...(image ? { image } : {}) };
        }
      })
    ),

    ctx.tools.register(
      defineTool({
        name: 'browser_press_key',
        description: '在页面按下键盘按键（Enter / Escape / Tab / ArrowDown / Backspace）。',
        parameters: {
          key: { type: 'string', required: true, description: '按键名' },
          ref: { type: 'integer', description: '可选，先聚焦该 [ref] 元素' },
          thought: { type: 'string', description: '简短说明按键目的' }
        },
        output: { schema: MULTIMODAL_OUT_SCHEMA, render: renderMultimodalOutput },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
          if (useDesktopWebview()) {
            const res = await bridge.dispatch('press_key', { key: args.key, ref: args.ref, thought: args.thought || '', drawMarks: config.showSetOfMarks !== false }, 15000, exec.signal);
            const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBase64, 'browser-key.jpg');
            return { text: `已按下 "${args.key}"\n\n${res.formattedText || ''}`, ...(image ? { image } : {}) };
          }
          const obs = await supervisor.pressKey({ key: args.key, ref: args.ref });
          const image = await maybeAttachScreenshot(ctx, exec, obs.screenshotBytes, 'browser-key.jpg');
          return { text: `已按下 "${args.key}"\n\n${obs.formattedText}`, ...(image ? { image } : {}) };
        }
      })
    ),

    ctx.tools.register(
      defineTool({
        name: 'browser_scroll',
        description: '滚动侧边栏浏览器页面或局部滚动容器，并返回最新元素索引。',
        parameters: {
          direction: { type: 'string', required: true, enum: ['down', 'up', 'top', 'bottom'], description: '滚动方向' },
          amount: { type: 'number', description: '像素距离' },
          ref: { type: 'integer', description: '可选，局部滚动容器内元素 [ref]' },
          thought: { type: 'string', description: '简短说明滚动目的' }
        },
        output: { schema: MULTIMODAL_OUT_SCHEMA, render: renderMultimodalOutput },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
          if (useDesktopWebview()) {
            const res = await bridge.dispatch(
              'scroll',
              { direction: args.direction, amount: args.amount, ref: args.ref, thought: args.thought || '', drawMarks: config.showSetOfMarks !== false },
              15000,
              exec.signal
            );
            const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBase64, 'browser-scroll.jpg');
            return { text: `已向 ${args.direction} 滚动\n\n${res.formattedText || ''}`, ...(image ? { image } : {}) };
          }
          const obs = await supervisor.scroll({ direction: args.direction, amount: args.amount, ref: args.ref });
          const image = await maybeAttachScreenshot(ctx, exec, obs.screenshotBytes, 'browser-scroll.jpg');
          return { text: `已向 ${args.direction} 滚动\n\n${obs.formattedText}`, ...(image ? { image } : {}) };
        }
      })
    ),

    ctx.tools.register(
      defineTool({
        name: 'browser_select',
        description: '为原生 <select> 下拉框选择指定选项。',
        parameters: {
          ref: { type: 'integer', required: true, description: '下拉框 [ref]' },
          value: { type: 'string', required: true, description: '选项 value 或可见文本' },
          thought: { type: 'string', description: '简短说明选择目的' }
        },
        output: { schema: MULTIMODAL_OUT_SCHEMA, render: renderMultimodalOutput },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
          if (useDesktopWebview()) {
            const res = await bridge.dispatch('select', { ref: args.ref, value: args.value, thought: args.thought || '', drawMarks: config.showSetOfMarks !== false }, 15000, exec.signal);
            const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBase64, 'browser-select.jpg');
            return { text: `${res.actionSummary || '已选择'}\n\n${res.formattedText || ''}`, ...(image ? { image } : {}) };
          }
          const res = await supervisor.select({ ref: args.ref, value: args.value });
          const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBytes, 'browser-select.jpg');
          return { text: `${res.actionSummary}\n\n${res.formattedText}`, ...(image ? { image } : {}) };
        }
      })
    ),

    ctx.tools.register(
      defineTool({
        name: 'browser_hover',
        description: '将鼠标悬停在指定 [ref] 元素上。',
        parameters: {
          ref: { type: 'integer', required: true, description: '元素 [ref]' },
          thought: { type: 'string', description: '简短说明悬停目的' }
        },
        output: { schema: MULTIMODAL_OUT_SCHEMA, render: renderMultimodalOutput },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
          if (useDesktopWebview()) {
            const res = await bridge.dispatch('hover', { ref: args.ref, thought: args.thought || '', drawMarks: config.showSetOfMarks !== false }, 15000, exec.signal);
            const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBase64, 'browser-hover.jpg');
            return { text: `已悬停在 [${args.ref}]\n\n${res.formattedText || ''}`, ...(image ? { image } : {}) };
          }
          const obs = await supervisor.hover({ ref: args.ref });
          const image = await maybeAttachScreenshot(ctx, exec, obs.screenshotBytes, 'browser-hover.jpg');
          return { text: `已悬停在 [${args.ref}]\n\n${obs.formattedText}`, ...(image ? { image } : {}) };
        }
      })
    ),

    ctx.tools.register(
      defineTool({
        name: 'browser_tabs',
        description: '浏览器多标签页管理：list / switch / open / close。',
        parameters: {
          action: { type: 'string', required: true, enum: ['list', 'switch', 'open', 'close'], description: '标签页操作' },
          tab_id: { type: 'string', description: '目标 tab_id' },
          url: { type: 'string', description: 'open 时的网址' }
        },
        output: { schema: MULTIMODAL_OUT_SCHEMA, render: renderMultimodalOutput },
        isConcurrencySafe: () => false,
        async execute(args, exec) {
          if (useDesktopWebview()) {
            const res = await bridge.dispatch('tabs', { action: args.action, tabId: args.tab_id, url: args.url, drawMarks: config.showSetOfMarks !== false }, 15000, exec.signal);
            const image = await maybeAttachScreenshot(ctx, exec, res.screenshotBase64, 'browser-tabs.jpg');
            return { text: res.text || res.formattedText || '完成', ...(image ? { image } : {}) };
          }
          if (args.action === 'list') {
            await supervisor.ensureBrowser({ browserKind: defaultBrowserKind });
            const tabs = await supervisor.listTabs();
            return { text: tabs.map((t) => `- ${t.id} ${t.title} (${t.url})`).join('\n') || '(无标签页)' };
          }
          if (args.action === 'switch' && args.tab_id) {
            await supervisor.switchTab(args.tab_id);
            const obs = await supervisor.observe({ includeText: true });
            return { text: obs.formattedText };
          }
          if (args.action === 'open') {
            await supervisor.openTab(args.url || 'https://www.deepseek.com');
            const obs = await supervisor.observe({ includeText: true });
            return { text: obs.formattedText };
          }
          if (args.action === 'close') {
            const left = await supervisor.closeTab(args.tab_id || '');
            return { text: `剩余 ${left.length} 个标签页` };
          }
          return { text: '无效的 tabs 参数' };
        }
      })
    ),

    ctx.tools.register(
      defineTool({
        name: 'browser_diagnostics',
        description: '读取当前受控网页的 Console 报错或异常信息。',
        parameters: {},
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: value }]
        },
        isConcurrencySafe: () => true,
        async execute(_args, exec) {
          if (useDesktopWebview()) {
            const res = await bridge.dispatch('diagnostics', {}, 10000, exec.signal);
            const logs = res.consoleLogs || [];
            return logs.length
              ? logs.map((l) => `[${l.level}] ${l.text}`).join('\n')
              : '当前页面暂无捕获到 Console 错误或未处理异常。';
          }
          const d = supervisor.getDiagnostics();
          const cLines = d.consoleLogs.length ? d.consoleLogs.map((c) => `[${c.level}] ${c.text}`).join('\n') : '(无异常)';
          const nLines = d.networkFailures.length ? d.networkFailures.map((n) => `${n.req} -> ${n.status || n.error}`).join('\n') : '(无失败请求)';
          return `Console:\n${cLines}\n\nNetwork:\n${nLines}`;
        }
      })
    ),

    ctx.tools.register(
      defineTool({
        name: 'browser_handoff',
        description:
          '将控制权暂时交还用户在右侧边栏手动完成登录、2FA 验证码或图形验证码，待用户点击「恢复自动」后返回最新页面状态。',
        parameters: {
          prompt: { type: 'string', required: true, description: '给用户的操作提示' },
          wait_for_user: { type: 'boolean', description: '是否等待用户点击恢复按钮（默认 true）' }
        },
        output: { schema: MULTIMODAL_OUT_SCHEMA, render: renderMultimodalOutput },
        isConcurrencySafe: () => false,
        presentCall: (args) => ({ card: 'generic', title: `Human Handoff · ${args.prompt.slice(0, 36)}`, kind: 'other' }),
        async execute(args, exec) {
          const wait = args.wait_for_user !== false;
          if (useDesktopWebview()) {
            await bridge.dispatch('handoff_start', { prompt: args.prompt }, 10000, exec.signal);
            if (!wait) {
              return { text: `已进入人工接管状态，请用户在右侧边栏手动操作："${args.prompt}"` };
            }
            const done = await bridge.waitForHandoffResume(exec.signal);
            const obs = await bridge.dispatch('observe', { includeText: true, drawMarks: config.showSetOfMarks !== false }, 20000, exec.signal);
            const image = await maybeAttachScreenshot(ctx, exec, obs.screenshotBase64, 'browser-resumed.jpg');
            return {
              text: `${done.note}\n\n${obs.formattedText || ''}`,
              ...(image ? { image } : {})
            };
          }

          const handoffRes = await supervisor.startHandoff(args.prompt, { wait, signal: exec.signal });
          if (!wait) return { text: `已进入人工接管模式："${args.prompt}"` };
          const obs = await supervisor.observe({ includeText: true });
          const image = await maybeAttachScreenshot(ctx, exec, obs.screenshotBytes, 'browser-resumed.jpg');
          return { text: `${handoffRes.note}\n\n${obs.formattedText}`, ...(image ? { image } : {}) };
        }
      })
    )
  ];

  return () => {
    for (const d of disposers) d();
  };
}

function registerSlashCommand(ctx, bridge, supervisor, defaultBrowserKind) {
  const commands = ctx.get('commands');
  if (!commands) return () => {};

  const dispose = commands.register({
    name: 'browser',
    description: '管理侧边栏浏览器：status | open <url> | takeover | resume',
    input: { hint: '<status|open|takeover|resume> [url]' },
    handler: async ({ rawInput }) => {
      const parts = (rawInput || '').trim().split(/\s+/).filter(Boolean);
      const sub = parts[0] || 'status';

      try {
        if (bridge.isClientConnected()) {
          if (sub === 'open' || sub === 'launch') {
            const url = parts[1] || 'https://www.deepseek.com';
            const res = await bridge.dispatch('open', { url, action: 'goto', drawMarks: false });
            return { kind: 'success', text: `已在右侧边栏打开：${res.url || url}` };
          }
          if (sub === 'takeover') {
            await bridge.dispatch('handoff_start', { prompt: '手动接管中' });
            return { kind: 'success', text: '右侧边栏浏览器已切换为手动操作模式。' };
          }
          if (sub === 'resume') {
            await bridge.dispatch('handoff_stop', {});
            bridge.handleClientEvent({ type: 'handoff-resumed' });
            return { kind: 'success', text: '已恢复自动控制。' };
          }
          return {
            kind: 'success',
            text: `右侧边栏内置浏览器已连接\n当前页面：${bridge.liveState.title || '(空白)'} (${bridge.liveState.url || '未打开'})`
          };
        }

        const st = await supervisor.getStatus();
        return {
          kind: 'success',
          text: st.alive
            ? `CDP 模式运行中 (:${st.cdpPort}) - ${st.currentUrl}`
            : '当前未检测到桌面端连接；在聊天框说“打开某网页”或点击会话顶栏「浏览器」按钮即可在右侧边栏打开。'
        };
      } catch (err) {
        return { kind: 'error', text: err?.message || String(err) };
      }
    }
  });

  return () => dispose();
}

function registerPanelRoutes(ctx, bridge, supervisor, defaultBrowserKind) {
  ctx.inject(['connection'], (inner) => {
    const routes = [
      {
        path: `${ROUTE_PREFIX}/bridge/poll`,
        methods: ['POST'],
        fetch: async (req) => {
          const body = await req.json().catch(() => ({}));
          if (body.state) bridge.handleClientEvent(body.state);
          const payload = await bridge.waitForNextCommand(req.signal);
          return Response.json(payload);
        }
      },
      {
        path: `${ROUTE_PREFIX}/bridge/result`,
        methods: ['POST'],
        fetch: async (req) => {
          const body = await req.json().catch(() => ({}));
          bridge.submitResult(body);
          return Response.json({ ok: true });
        }
      },
      {
        path: `${ROUTE_PREFIX}/bridge/event`,
        methods: ['POST'],
        fetch: async (req) => {
          const body = await req.json().catch(() => ({}));
          bridge.handleClientEvent(body);
          return Response.json({ ok: true });
        }
      },
      // Legacy / headless web fallback routes
      {
        path: `${ROUTE_PREFIX}/status`,
        methods: ['GET'],
        fetch: async () => Response.json(await supervisor.getStatus())
      },
      {
        path: `${ROUTE_PREFIX}/frame`,
        methods: ['GET'],
        fetch: async (req) => {
          const since = Number(new URL(req.url).searchParams.get('since') || 0);
          return Response.json(supervisor.getFrameSnapshot(since));
        }
      },
      {
        path: `${ROUTE_PREFIX}/launch`,
        methods: ['POST'],
        fetch: async (req) => {
          const body = await req.json().catch(() => ({}));
          await supervisor.ensureBrowser({
            port: Number(body.port || 0),
            browserKind: body.browserKind || defaultBrowserKind,
            startUrl: body.url || 'https://www.deepseek.com'
          });
          return Response.json(await supervisor.getStatus());
        }
      }
    ];

    const disposers = routes.map((r) =>
      inner.connection.fetch.register({
        path: r.path,
        methods: r.methods,
        requestBody: 'buffered',
        fetch: r.fetch
      })
    );

    inner.effect(
      () => () => {
        for (const d of disposers) void d();
      },
      'dsh-browser-harness.routes'
    );
  });
}

export function apply(ctx, config) {
  const logger = ctx.logger(name);
  const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const bridge = new ClientWebviewBridge();
  const supervisor = new BrowserSupervisor({
    cdpPort: config.cdpPort,
    showSetOfMarks: config.showSetOfMarks,
    confirmHighRisk: config.confirmHighRisk,
    extensionDir: join(pkgRoot, 'dist')
  });

  logger.info('DeepSeek Browser Harness 已就绪（优先绑定右侧边栏内置浏览器）');

  ctx.effect(() => registerSystemPrompt(ctx, bridge, supervisor), 'dsh-browser-harness.prompt');
  ctx.effect(() => registerTools(ctx, bridge, supervisor, config), 'dsh-browser-harness.tools');
  ctx.effect(() => registerSlashCommand(ctx, bridge, supervisor, config.browserKind || 'chrome'), 'dsh-browser-harness.commands');

  if (config.panel) {
    registerPanelRoutes(ctx, bridge, supervisor, config.browserKind || 'chrome');
  }

  ctx.effect(
    () => async () => {
      await supervisor.dispose(!config.keepBrowserOnDispose);
    },
    'dsh-browser-harness.dispose'
  );
}
