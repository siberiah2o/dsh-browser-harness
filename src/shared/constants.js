/**
 * Shared constants, model catalog, and default settings for DeepSeek Browser Harness.
 */

export const EXTENSION_NAME = 'DeepSeek Browser Harness';
export const OVERLAY_HOST_ID = '__dsh_agy_overlay_host__';

/**
 * Official & compatible DeepSeek model presets.
 * Aligned with DeepSeek V4 / V4.1 API conventions:
 * - `deepseek-flash`: Multimodal (text + vision `image_url`), fast MoE, 1M context, ideal for browser harness.
 * - `deepseek-v4-pro`: Flagship heavy reasoning (text-only, relies on Set-of-Marks DOM tree).
 * - `deepseek-chat` / `deepseek-reasoner`: Legacy / compatible gateway aliases.
 */
export const MODEL_CATALOG = [
  {
    id: 'deepseek-flash',
    label: 'DeepSeek Flash (V4.1 · 视觉+工具推荐)',
    supportsVision: true,
    supportsThinking: true,
    description: '原生多模态视觉 + 高速工具调用（1M 上下文），最适合浏览器实时操控'
  },
  {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek V4 Pro (深度推理 · 纯文本 DOM)',
    supportsVision: false,
    supportsThinking: true,
    description: '旗舰复杂逻辑推理模型，基于 DOM 结构树与元素编号精准规划'
  },
  {
    id: 'deepseek-chat',
    label: 'deepseek-chat (兼容网关 / V3 别名)',
    supportsVision: false,
    supportsThinking: false,
    description: '适用于兼容网关或旧版路由别名'
  },
  {
    id: 'deepseek-reasoner',
    label: 'deepseek-reasoner (兼容网关推理别名)',
    supportsVision: false,
    supportsThinking: true,
    description: '适用于第三方兼容 OpenAI 网关的推理路由'
  }
];

/** Default user settings persisted in `chrome.storage.local`. */
export const DEFAULT_SETTINGS = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  customModel: '',
  reasoningEffort: 'low', // 'off' | 'low' | 'high' | 'max'
  enableVision: true,
  showSetOfMarks: true,
  controlMode: 'hybrid', // 'hybrid' | 'dom-only' | 'cdp-always'
  maxSteps: 30,
  temperature: 0.2,
  spotlightShortcutEnabled: true,
  confirmHighRisk: true,
  domainPolicy: 'allow-all-except-blocked', // 'allow-all-except-blocked' | 'allowlist-only'
  domainAllowlist: [
    'localhost',
    '127.0.0.1',
    '*.github.com',
    'github.com',
    '*.google.com',
    '*.deepseek.com',
    '*.feishu.cn',
    '*.larksuite.com'
  ],
  domainBlocklist: [
    '*.alipay.com',
    '*.paypal.com',
    '*.stripe.com'
  ],
  maxRetainedScreenshots: 2
};

/** Agent run states */
export const RUN_STATUS = {
  IDLE: 'idle',
  RUNNING: 'running',
  PAUSED: 'paused',
  TAKEOVER: 'takeover',
  WAITING_APPROVAL: 'waiting_approval',
  WAITING_HUMAN: 'waiting_human',
  COMPLETED: 'completed',
  ERROR: 'error',
  STOPPED: 'stopped'
};

/** RPC Message Actions between Side Panel, Background SW, and Content Script */
export const MSG = {
  // User / UI -> Background
  START_TASK: 'dsh:start-task',
  FOLLOWUP_TASK: 'dsh:followup-task',
  PAUSE_TASK: 'dsh:pause-task',
  RESUME_TASK: 'dsh:resume-task',
  TAKEOVER_TAB: 'dsh:takeover-tab',
  STOP_TASK: 'dsh:stop-task',
  RESET_SESSION: 'dsh:reset-session',
  RESOLVE_APPROVAL: 'dsh:resolve-approval',
  RESOLVE_HUMAN: 'dsh:resolve-human',
  GET_STATE: 'dsh:get-state',
  GET_SETTINGS: 'dsh:get-settings',
  SAVE_SETTINGS: 'dsh:save-settings',
  LIST_TABS: 'dsh:list-tabs',
  OPEN_SIDEPANEL: 'dsh:open-sidepanel',
  TOGGLE_CDP: 'dsh:toggle-cdp',
  TOGGLE_SOM_PREVIEW: 'dsh:toggle-som-preview',

  // Background -> UI broadcast
  STATE_UPDATE: 'dsh:state-update',

  // Background -> Content Script
  CS_PING: 'dsh:cs-ping',
  CS_OBSERVE: 'dsh:cs-observe',
  CS_HIDE_HUD_FOR_SHOT: 'dsh:cs-hide-hud-for-shot',
  CS_RESTORE_HUD_AFTER_SHOT: 'dsh:cs-restore-hud-after-shot',
  CS_ACTION: 'dsh:cs-action',
  CS_OVERLAY_STATE: 'dsh:cs-overlay-state',
  CS_CURSOR_MOVE: 'dsh:cs-cursor-move',
  CS_TOGGLE_SPOTLIGHT: 'dsh:cs-toggle-spotlight',
  CS_CLEAR_MARKS: 'dsh:cs-clear-marks'
};

/** Quick preset prompts displayed in Mac Spotlight bar and Side Panel empty state */
export const QUICK_PROMPTS = [
  {
    icon: '✦',
    title: '总结并提炼核心要点',
    prompt: '请仔细浏览当前页面（必要时向下滚动阅读完整内容），用结构化 Markdown 总结核心观点、关键数据与待办结论。'
  },
  {
    icon: '⌗',
    title: '提取页面结构化数据',
    prompt: '识别当前页面中的列表、表格或关键条目，提取为整洁的 Markdown 表格或 JSON 数据。'
  },
  {
    icon: '⚡',
    title: '诊断前端页面与交互',
    prompt: '检查当前页面的可交互组件、布局状态与控制台异常，帮我做一次快速可用性与错误巡检。'
  },
  {
    icon: '✎',
    title: '智能辅助填写表单',
    prompt: '先观察当前页面的表单字段结构，列出需要填写的项目并询问我具体内容，确认后再帮我逐项填入（不要直接提交）。'
  }
];
