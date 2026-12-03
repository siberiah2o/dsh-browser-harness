(() => {
"use strict";

// --- shared/constants.js ---
/**
 * Shared constants, model catalog, and default settings for DeepSeek Browser Harness.
 */
const EXTENSION_NAME = 'DeepSeek Browser Harness';
const OVERLAY_HOST_ID = '__dsh_agy_overlay_host__';

/**
 * Official & compatible DeepSeek model presets.
 * Aligned with DeepSeek V4 / V4.1 API conventions:
 * - `deepseek-flash`: Multimodal (text + vision `image_url`), fast MoE, 1M context, ideal for browser harness.
 * - `deepseek-v4-pro`: Flagship heavy reasoning (text-only, relies on Set-of-Marks DOM tree).
 * - `deepseek-chat` / `deepseek-reasoner`: Legacy / compatible gateway aliases.
 */
const MODEL_CATALOG = [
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
const DEFAULT_SETTINGS = {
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
const RUN_STATUS = {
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
const MSG = {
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
const QUICK_PROMPTS = [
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


// --- content/dom-engine.js ---
/**
 * Content-side Interactive DOM Scanner, Set-of-Marks (SoM) Indexer, and Realistic Event Actuator.
 *
 * Runs inside the target webpage (Content Script context), skipping `#__dsh_agy_overlay_host__`.
 */

const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY', 'DETAILS', 'OPTION']);
const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'tab',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'checkbox',
  'radio',
  'switch',
  'combobox',
  'listbox',
  'option',
  'textbox',
  'searchbox',
  'slider',
  'spinbutton'
]);

const MAX_REFS = 110;
const MAX_DIGEST_CHARS = 5500;
class DomEngine {
  constructor() {
    /** @type {Map<number, { el: Element, meta: object }>} */
    this.refMap = new Map();
    this.lastMarks = [];
  }

  /**
   * Check whether an element is visible and inside or near the current viewport.
   * @param {Element} el
   */
  _getVisibleRect(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;

    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;

    // Must intersect viewport (with tiny margin)
    if (rect.bottom < 0 || rect.right < 0 || rect.top > vh || rect.left > vw) {
      return null;
    }

    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.pointerEvents === 'none' ||
      parseFloat(style.opacity || '1') < 0.05
    ) {
      return null;
    }

    const clampedLeft = Math.max(0, rect.left);
    const clampedTop = Math.max(0, rect.top);
    const clampedRight = Math.min(vw, rect.right);
    const clampedBottom = Math.min(vh, rect.bottom);

    if (clampedRight - clampedLeft < 3 || clampedBottom - clampedTop < 3) {
      return null;
    }

    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      centerX: Math.round(clampedLeft + (clampedRight - clampedLeft) / 2),
      centerY: Math.round(clampedTop + (clampedBottom - clampedTop) / 2)
    };
  }

  /**
   * Determine if `el` is meaningfully interactive.
   * @param {Element} el
   */
  _isInteractive(el) {
    const tag = el.tagName;
    if (tag === 'INPUT' && /** @type {HTMLInputElement} */ (el).type === 'hidden') {
      return false;
    }
    if (INTERACTIVE_TAGS.has(tag)) {
      if (tag === 'A' && !el.hasAttribute('href') && !el.getAttribute('role') && !el.hasAttribute('onclick')) {
        // Still check cursor pointer below
      } else {
        return true;
      }
    }

    const role = (el.getAttribute('role') || '').toLowerCase().trim();
    if (role && INTERACTIVE_ROLES.has(role)) return true;

    if (el.getAttribute('contenteditable') === 'true' || el.getAttribute('contenteditable') === '') {
      return true;
    }

    if (el.hasAttribute('onclick') || el.hasAttribute('@click') || el.hasAttribute('ng-click')) {
      return true;
    }

    const tabIndex = el.getAttribute('tabindex');
    if (tabIndex !== null && Number(tabIndex) >= 0 && tag !== 'BODY' && tag !== 'MAIN') {
      const rect = el.getBoundingClientRect();
      if (rect.width < window.innerWidth * 0.9 || rect.height < 160) {
        return true;
      }
    }

    const style = window.getComputedStyle(el);
    if (style.cursor === 'pointer') {
      // Avoid marking huge container divs if only a child has pointer
      const rect = el.getBoundingClientRect();
      if (rect.width <= 600 && rect.height <= 180) {
        return true;
      }
    }

    return false;
  }

  /**
   * Collect candidate interactive elements across document and open Shadow Roots.
   * @param {ParentNode} root
   * @param {Array<Element>} out
   */
  _walkCandidates(root, out) {
    const children = root.children || [];
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      if (el.id === OVERLAY_HOST_ID || el.hasAttribute('data-dsh-ignore')) continue;
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'NOSCRIPT' || el.tagName === 'SVG') {
        continue;
      }

      const isInter = this._isInteractive(el);
      if (isInter) {
        out.push(el);
      }

      if (el.shadowRoot) {
        this._walkCandidates(el.shadowRoot, out);
      }

      // Do not descend inside <button> or <a> or <select> so inner spans/icons don't duplicate badges
      if (isInter && (el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'SELECT' || el.tagName === 'LABEL')) {
        continue;
      }

      this._walkCandidates(el, out);
    }
  }

  _extractElementMeta(el, ref, rect) {
    const tag = el.tagName.toLowerCase();
    const role = (el.getAttribute('role') || '').trim();
    const inputType = tag === 'input' ? (/** @type {HTMLInputElement} */ (el).type || 'text') : '';
    const ariaLabel = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
    const placeholder = (el.getAttribute('placeholder') || '').trim();
    const name = (el.getAttribute('name') || '').trim();

    let text = '';
    if (tag === 'input' || tag === 'textarea') {
      text = '';
    } else {
      text = (/** @type {HTMLElement} */ (el).innerText || el.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 90);
    }

    let value = '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      const rawVal = /** @type {HTMLInputElement} */ (el).value || '';
      value = inputType === 'password' ? (rawVal ? '••••••' : '') : rawVal.slice(0, 60);
    } else if (el.getAttribute('contenteditable') === 'true') {
      value = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    }

    const checked =
      inputType === 'checkbox' || inputType === 'radio'
        ? Boolean(/** @type {HTMLInputElement} */ (el).checked)
        : el.getAttribute('aria-checked') === 'true'
          ? true
          : undefined;

    const disabled =
      Boolean(/** @type {HTMLButtonElement} */ (el).disabled) || el.getAttribute('aria-disabled') === 'true';

    const href = tag === 'a' ? (/** @type {HTMLAnchorElement} */ (el).getAttribute('href') || '').slice(0, 100) : '';

    return {
      ref,
      tag,
      role,
      inputType,
      text,
      ariaLabel,
      placeholder,
      name,
      value,
      checked,
      disabled,
      href,
      rect
    };
  }

  /**
   * Scan page, assign `[ref]` Set-of-Marks indices, and build structured observation text + mark boxes.
   * @param {{ includeText?: boolean, focusSelector?: string }} [opts]
   */
  observe({ includeText = true, focusSelector = '' } = {}) {
    this.refMap.clear();
    let rootNode = document.body || document.documentElement;
    if (focusSelector) {
      try {
        const matched = document.querySelector(focusSelector);
        if (matched) rootNode = /** @type {HTMLElement} */ (matched);
      } catch {
        // Invalid selector fallback to body
      }
    }

    /** @type {Array<Element>} */
    const rawCandidates = [];
    if (rootNode) {
      this._walkCandidates(rootNode, rawCandidates);
    }

    const marks = [];
    let refCounter = 1;

    for (const el of rawCandidates) {
      if (refCounter > MAX_REFS) break;
      const rect = this._getVisibleRect(el);
      if (!rect) continue;

      // Check top-most hit test near center so occluded background items behind modals aren't indexed!
      const topEl = document.elementFromPoint(rect.centerX, rect.centerY);
      if (topEl && topEl.id !== OVERLAY_HOST_ID && !el.contains(topEl) && !topEl.contains(el)) {
        // Could be inside shadow root or covered by modal backdrop; verify shadow ancestor
        let cur = topEl;
        let related = false;
        while (cur) {
          if (cur === el) {
            related = true;
            break;
          }
          const root = cur.getRootNode?.();
          cur = cur.parentElement || (root instanceof ShadowRoot ? root.host : null);
        }
        if (!related) continue;
      }

      const meta = this._extractElementMeta(el, refCounter, rect);
      this.refMap.set(refCounter, { el, meta });
      marks.push(meta);
      refCounter++;
    }

    this.lastMarks = marks;

    const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
    const vh = window.innerHeight || document.documentElement.clientHeight || 1;
    const vw = window.innerWidth || document.documentElement.clientWidth || 1;
    const docHeight = Math.max(
      document.body?.scrollHeight || 0,
      document.documentElement?.scrollHeight || 0,
      vh
    );
    const maxScroll = Math.max(0, docHeight - vh);
    const scrollPct = maxScroll > 0 ? Math.round((scrollY / maxScroll) * 100) : 100;

    const lines = [
      `URL: ${location.href}`,
      `Title: ${document.title || '(无标题)'}`,
      `Viewport: ${vw}x${vh} | Scroll: ${scrollY}px / ${maxScroll}px (${scrollPct}%)`,
      `Interactive Elements (${marks.length}):`
    ];

    if (marks.length === 0) {
      lines.push('  (当前视口未检测到可见可交互控件，可尝试滚动页面或等待加载)');
    } else {
      for (const m of marks) {
        const parts = [`[${m.ref}] <${m.tag}${m.inputType ? ` type="${m.inputType}"` : ''}${m.role ? ` role="${m.role}"` : ''}>`];
        const label = m.text || m.ariaLabel || m.placeholder || m.name || '';
        if (label) parts.push(`"${label}"`);
        if (m.placeholder && m.placeholder !== label) parts.push(`placeholder="${m.placeholder}"`);
        if (m.value) parts.push(`val="${m.value}"`);
        if (m.checked !== undefined) parts.push(m.checked ? 'checked' : 'unchecked');
        if (m.disabled) parts.push('disabled');
        if (m.href && !m.href.startsWith('javascript:')) parts.push(`-> ${m.href}`);
        parts.push(`@(${m.rect.centerX},${m.rect.centerY})`);
        lines.push(`  ${parts.join(' ')}`);
      }
    }

    if (includeText && rootNode) {
      const digest = this._extractTextDigest(rootNode);
      if (digest) {
        lines.push('\nPage Readable Text Digest:');
        lines.push(digest);
      }
    }

    return {
      url: location.href,
      title: document.title,
      viewport: { width: vw, height: vh, scrollY, maxScroll },
      marks,
      formattedText: lines.join('\n')
    };
  }

  _extractTextDigest(rootNode) {
    const cloneText = (/** @type {HTMLElement} */ (rootNode).innerText || '')
      .split('\n')
      .map((l) => l.replace(/\s+/g, ' ').trim())
      .filter((l) => l.length > 1);

    // Deduplicate consecutive identical lines
    const deduped = [];
    for (const line of cloneText) {
      if (deduped[deduped.length - 1] !== line) {
        deduped.push(line);
      }
    }
    const joined = deduped.join('\n');
    if (joined.length <= MAX_DIGEST_CHARS) return joined;
    return `${joined.slice(0, MAX_DIGEST_CHARS)}\n... [正文较长已截断，可向下滚动查看更多]`;
  }

  /**
   * Look up element metadata without mutating DOM (used by risk classifier before action).
   * @param {number} ref
   */
  getElementMeta(ref) {
    return this.refMap.get(Number(ref))?.meta || null;
  }

  _resolveTarget({ ref, x, y }) {
    if (ref != null) {
      const entry = this.refMap.get(Number(ref));
      if (!entry || !entry.el.isConnected) {
        return { error: `找不到编号 [${ref}] 对应的有效元素（页面可能已刷新，请先重新调用 browser_observe）` };
      }
      const el = /** @type {HTMLElement} */ (entry.el);
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight || document.documentElement.clientHeight;
      if (rect.top < 0 || rect.bottom > vh) {
        el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
      }
      const freshRect = el.getBoundingClientRect();
      const cx = Math.round(freshRect.left + freshRect.width / 2);
      const cy = Math.round(freshRect.top + freshRect.height / 2);
      return { el, x: cx, y: cy, meta: entry.meta };
    }

    if (typeof x === 'number' && typeof y === 'number') {
      const el = /** @type {HTMLElement|null} */ (document.elementFromPoint(x, y));
      if (!el) {
        return { error: `视口坐标 (${x}, ${y}) 处未找到任何元素` };
      }
      return { el, x: Math.round(x), y: Math.round(y), meta: null };
    }

    return { error: '请提供元素编号 ref 或坐标 (x, y)' };
  }

  click({ ref, x, y, doubleClick = false }) {
    const resolved = this._resolveTarget({ ref, x, y });
    if (resolved.error) return { ok: false, error: resolved.error };

    const { el, x: cx, y: cy, meta } = resolved;
    const eventInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: cx,
      clientY: cy,
      button: 0,
      buttons: 1
    };

    el.dispatchEvent(new PointerEvent('pointerover', eventInit));
    el.dispatchEvent(new MouseEvent('mouseover', eventInit));
    el.dispatchEvent(new PointerEvent('pointerdown', eventInit));
    el.dispatchEvent(new MouseEvent('mousedown', eventInit));
    if (typeof el.focus === 'function') {
      el.focus({ preventScroll: true });
    }
    el.dispatchEvent(new PointerEvent('pointerup', { ...eventInit, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...eventInit, buttons: 0 }));

    // Native `.click()` triggers default link navigation, label toggles, and form submits reliably
    if (typeof el.click === 'function') {
      el.click();
    } else {
      el.dispatchEvent(new MouseEvent('click', { ...eventInit, buttons: 0, detail: 1 }));
    }

    if (doubleClick) {
      el.dispatchEvent(new MouseEvent('dblclick', { ...eventInit, buttons: 0, detail: 2 }));
    }

    const needsCdpHint = el.tagName === 'CANVAS';
    return {
      ok: true,
      x: cx,
      y: cy,
      meta,
      needsCdpFallback: needsCdpHint,
      message: `已点击 ${meta ? `[${meta.ref}] <${meta.tag}> "${(meta.text || meta.ariaLabel || '').slice(0, 32)}"` : `坐标 (${cx}, ${cy})`}`
    };
  }

  type({ ref, text, clearFirst = true, pressEnter = false }) {
    const resolved = this._resolveTarget({ ref });
    if (resolved.error) return { ok: false, error: resolved.error };

    const { el, x: cx, y: cy, meta } = resolved;
    el.focus({ preventScroll: true });

    const tag = el.tagName.toLowerCase();
    const isContentEditable = el.isContentEditable || el.getAttribute('contenteditable') === 'true';

    if (tag === 'input' || tag === 'textarea') {
      const proto = tag === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      const currentVal = /** @type {HTMLInputElement} */ (el).value || '';
      const nextVal = clearFirst ? String(text ?? '') : `${currentVal}${String(text ?? '')}`;

      if (nativeSetter) {
        nativeSetter.call(el, nextVal);
      } else {
        /** @type {HTMLInputElement} */ (el).value = nextVal;
      }

      el.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          composed: true,
          inputType: 'insertText',
          data: String(text ?? '')
        })
      );
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    } else if (isContentEditable) {
      if (clearFirst) {
        el.textContent = '';
      }
      // `execCommand('insertText')` triggers Slate / ProseMirror / Lexical / Draft.js state updates cleanly when focused
      const inserted = typeof document.execCommand === 'function' && document.execCommand('insertText', false, String(text ?? ''));
      if (!inserted) {
        el.textContent = clearFirst ? String(text ?? '') : `${el.textContent || ''}${String(text ?? '')}`;
        el.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            composed: true,
            inputType: 'insertText',
            data: String(text ?? '')
          })
        );
      }
    } else {
      return {
        ok: false,
        x: cx,
        y: cy,
        needsCdpFallback: true,
        error: `元素 [${ref}] (<${tag}>) 不是标准输入控件，建议使用 useCdp: true 输入`
      };
    }

    if (pressEnter) {
      this._dispatchKeyOnElement(el, 'Enter');
      const form = el.closest('form');
      if (form && typeof form.requestSubmit === 'function') {
        try {
          form.requestSubmit();
        } catch {
          // Ignore if form validation blocks or custom handler already ran
        }
      }
    }

    return {
      ok: true,
      x: cx,
      y: cy,
      meta,
      message: `已在 [${ref}] 输入文本 (${String(text ?? '').length} 字符)${pressEnter ? ' 并按下 Enter' : ''}`
    };
  }

  _dispatchKeyOnElement(target, key) {
    const keyMap = {
      Enter: { code: 'Enter', keyCode: 13 },
      Escape: { code: 'Escape', keyCode: 27 },
      Tab: { code: 'Tab', keyCode: 9 },
      Backspace: { code: 'Backspace', keyCode: 8 },
      ArrowDown: { code: 'ArrowDown', keyCode: 40 },
      ArrowUp: { code: 'ArrowUp', keyCode: 38 },
      ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
      ArrowRight: { code: 'ArrowRight', keyCode: 39 },
      PageDown: { code: 'PageDown', keyCode: 34 },
      PageUp: { code: 'PageUp', keyCode: 33 },
      ' ': { code: 'Space', keyCode: 32 }
    };
    const info = keyMap[key] || { code: key, keyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0 };
    const init = {
      key,
      code: info.code,
      keyCode: info.keyCode,
      which: info.keyCode,
      bubbles: true,
      cancelable: true,
      composed: true
    };
    target.dispatchEvent(new KeyboardEvent('keydown', init));
    target.dispatchEvent(new KeyboardEvent('keypress', init));
    target.dispatchEvent(new KeyboardEvent('keyup', init));
  }

  pressKey({ key, ref }) {
    let target = /** @type {HTMLElement} */ (document.activeElement || document.body);
    let cx = Math.round(window.innerWidth / 2);
    let cy = Math.round(window.innerHeight / 2);

    if (ref != null) {
      const resolved = this._resolveTarget({ ref });
      if (resolved.error) return { ok: false, error: resolved.error };
      target = resolved.el;
      cx = resolved.x;
      cy = resolved.y;
      target.focus({ preventScroll: true });
    }

    this._dispatchKeyOnElement(target, key);
    return {
      ok: true,
      x: cx,
      y: cy,
      message: `已按下按键 "${key}"`
    };
  }

  scroll({ direction = 'down', amount, ref }) {
    const vh = window.innerHeight || 800;
    const dist = Number(amount) > 0 ? Number(amount) : Math.round(vh * 0.72);

    let scrollContainer = null;
    if (ref != null) {
      const resolved = this._resolveTarget({ ref });
      if (!resolved.error && resolved.el) {
        let cur = /** @type {HTMLElement|null} */ (resolved.el);
        while (cur && cur !== document.body && cur !== document.documentElement) {
          const st = window.getComputedStyle(cur);
          if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 8) {
            scrollContainer = cur;
            break;
          }
          cur = cur.parentElement;
        }
      }
    }

    const target = scrollContainer || window;
    if (direction === 'top') {
      target.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (direction === 'bottom') {
      const maxH = scrollContainer
        ? scrollContainer.scrollHeight
        : Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0);
      target.scrollTo({ top: maxH, behavior: 'smooth' });
    } else {
      const delta = direction === 'up' ? -dist : dist;
      target.scrollBy({ top: delta, behavior: 'smooth' });
    }

    return {
      ok: true,
      message: `已向 ${direction} 滚动 ${direction === 'top' || direction === 'bottom' ? '至边界' : `${dist}px`}`
    };
  }

  select({ ref, value }) {
    const resolved = this._resolveTarget({ ref });
    if (resolved.error) return { ok: false, error: resolved.error };

    const { el, x: cx, y: cy } = resolved;
    if (el.tagName.toLowerCase() !== 'select') {
      return { ok: false, error: `元素 [${ref}] 不是原生 <select> 下拉框，请改用 browser_click 展开后点击对应选项` };
    }

    const selectEl = /** @type {HTMLSelectElement} */ (el);
    const wanted = String(value ?? '').trim();
    const options = Array.from(selectEl.options);
    const match =
      options.find((o) => o.value === wanted) ||
      options.find((o) => o.text.trim() === wanted) ||
      options.find((o) => o.text.trim().toLowerCase().includes(wanted.toLowerCase()));

    if (!match) {
      return {
        ok: false,
        error: `在下拉框 [${ref}] 中未找到匹配 "${wanted}" 的选项。可用项: ${options
          .slice(0, 12)
          .map((o) => `"${o.text.trim()}"(${o.value})`)
          .join(', ')}`
      };
    }

    selectEl.value = match.value;
    selectEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    selectEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));

    return {
      ok: true,
      x: cx,
      y: cy,
      message: `已在下拉框 [${ref}] 选中 "${match.text.trim()}" (value="${match.value}")`
    };
  }

  hover({ ref }) {
    const resolved = this._resolveTarget({ ref });
    if (resolved.error) return { ok: false, error: resolved.error };

    const { el, x: cx, y: cy } = resolved;
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: cx,
      clientY: cy
    };
    el.dispatchEvent(new PointerEvent('pointerenter', init));
    el.dispatchEvent(new MouseEvent('mouseenter', init));
    el.dispatchEvent(new PointerEvent('pointerover', init));
    el.dispatchEvent(new MouseEvent('mouseover', init));
    el.dispatchEvent(new MouseEvent('mousemove', init));

    return {
      ok: true,
      x: cx,
      y: cy,
      message: `已悬停在元素 [${ref}]`
    };
  }
}


// --- content/agy-overlay.js ---
/**
 * AGY-Style Visual Takeover Overlay (Shadow-DOM isolated).
 *
 * Renders:
 * 1. Breathing viewport halo border (Cyan-Blue running, Amber takeover/approval, Emerald completed)
 * 2. Smooth animated AI cursor + action tag + click ripple wave
 * 3. Crisp Set-of-Marks `[ref]` numbered badges for both user clarity & `deepseek-flash` Vision
 * 4. Floating macOS-inspired bottom HUD pill (Pause / Take Over / Resume / Stop / Inline Approval)
 */

const OVERLAY_CSS = `
  :host {
    all: initial;
    position: fixed;
    inset: 0;
    z-index: 2147483645;
    pointer-events: none;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
  }

  * {
    box-sizing: border-box;
  }

  /* Viewport Glowing Border Halo */
  .agy-halo {
    position: fixed;
    inset: 0;
    pointer-events: none;
    opacity: 0;
    transition: opacity 0.32s ease, box-shadow 0.35s ease;
  }

  .agy-halo.active {
    opacity: 1;
  }

  .agy-halo.mode-running {
    box-shadow:
      inset 0 0 0 2.5px rgba(56, 189, 248, 0.9),
      inset 0 0 22px rgba(59, 130, 246, 0.38),
      inset 0 0 52px rgba(99, 102, 241, 0.16);
    animation: dshHaloPulse 2.4s ease-in-out infinite;
  }

  .agy-halo.mode-handoff {
    box-shadow:
      inset 0 0 0 2.5px rgba(245, 158, 11, 0.92),
      inset 0 0 24px rgba(245, 158, 11, 0.32);
  }

  .agy-halo.mode-done {
    box-shadow:
      inset 0 0 0 2.5px rgba(16, 185, 129, 0.9),
      inset 0 0 22px rgba(16, 185, 129, 0.28);
  }

  @keyframes dshHaloPulse {
    0%, 100% {
      box-shadow:
        inset 0 0 0 2.5px rgba(56, 189, 248, 0.85),
        inset 0 0 20px rgba(59, 130, 246, 0.32),
        inset 0 0 44px rgba(99, 102, 241, 0.14);
    }
    50% {
      box-shadow:
        inset 0 0 0 3px rgba(96, 165, 250, 0.98),
        inset 0 0 30px rgba(56, 189, 248, 0.52),
        inset 0 0 64px rgba(129, 140, 248, 0.24);
    }
  }

  /* Set-of-Marks Layer */
  .som-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
  }

  .som-box {
    position: fixed;
    border: 1.5px dashed rgba(56, 189, 248, 0.68);
    border-radius: 5px;
    background: rgba(56, 189, 248, 0.04);
    pointer-events: none;
  }

  .som-box.kind-input {
    border-color: rgba(168, 85, 247, 0.72);
    background: rgba(168, 85, 247, 0.04);
  }

  .som-badge {
    position: fixed;
    min-width: 18px;
    height: 17px;
    padding: 0 4.5px;
    border-radius: 4px;
    background: linear-gradient(135deg, #0284c7, #2563eb);
    color: #ffffff;
    font-size: 10.5px;
    font-weight: 700;
    line-height: 17px;
    text-align: center;
    letter-spacing: -0.2px;
    box-shadow: 0 2px 6px rgba(0, 0, 0, 0.35), 0 0 0 1px rgba(255, 255, 255, 0.45);
    pointer-events: none;
    user-select: none;
  }

  .som-badge.kind-input {
    background: linear-gradient(135deg, #7c3aed, #db2777);
  }

  /* Animated AI Cursor */
  .ai-cursor {
    position: fixed;
    left: 0;
    top: 0;
    transform: translate3d(-100px, -100px, 0);
    transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
    opacity: 0;
    pointer-events: none;
    z-index: 2147483646;
    display: flex;
    align-items: flex-start;
    gap: 4px;
  }

  .ai-cursor.visible {
    opacity: 1;
  }

  .ai-cursor svg {
    width: 22px;
    height: 22px;
    filter: drop-shadow(0 3px 8px rgba(37, 99, 235, 0.55));
    flex-shrink: 0;
  }

  .ai-cursor-label {
    margin-top: 14px;
    margin-left: -2px;
    padding: 3px 8px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.88);
    backdrop-filter: blur(8px);
    color: #f8fafc;
    border: 1px solid rgba(56, 189, 248, 0.5);
    font-size: 11px;
    font-weight: 600;
    white-space: nowrap;
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.28);
  }

  .click-ripple {
    position: fixed;
    width: 34px;
    height: 34px;
    margin-left: -17px;
    margin-top: -17px;
    border-radius: 50%;
    border: 2.5px solid #38bdf8;
    background: rgba(56, 189, 248, 0.24);
    pointer-events: none;
    animation: dshRipple 0.58s cubic-bezier(0.16, 1, 0.3, 1) forwards;
  }

  @keyframes dshRipple {
    0% {
      transform: scale(0.25);
      opacity: 1;
    }
    100% {
      transform: scale(1.85);
      opacity: 0;
    }
  }

  /* Bottom Floating macOS Control HUD */
  .hud-wrap {
    position: fixed;
    left: 50%;
    bottom: 20px;
    transform: translateX(-50%) translateY(20px);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.24s ease, transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    max-width: min(92vw, 660px);
  }

  .hud-wrap.visible {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
    pointer-events: auto;
  }

  .hud-wrap.shot-hidden {
    opacity: 0 !important;
    transition: none !important;
    pointer-events: none !important;
  }

  .hud-prompt-card {
    background: rgba(15, 23, 42, 0.92);
    backdrop-filter: blur(18px) saturate(180%);
    -webkit-backdrop-filter: blur(18px) saturate(180%);
    border: 1px solid rgba(245, 158, 11, 0.55);
    border-radius: 14px;
    padding: 10px 14px;
    color: #f8fafc;
    font-size: 12.5px;
    line-height: 1.45;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.38);
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: 560px;
  }

  .hud-prompt-text {
    flex: 1;
    color: #fde68a;
  }

  .hud-pill {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 10px 7px 14px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.86);
    backdrop-filter: blur(18px) saturate(180%);
    -webkit-backdrop-filter: blur(18px) saturate(180%);
    border: 1px solid rgba(148, 163, 184, 0.28);
    box-shadow: 0 10px 30px rgba(2, 6, 23, 0.42), 0 0 0 1px rgba(56, 189, 248, 0.16);
    color: #f1f5f9;
    font-size: 12px;
    user-select: none;
  }

  .hud-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #38bdf8;
    box-shadow: 0 0 10px #38bdf8;
    animation: dshDotBlink 1.4s ease-in-out infinite;
    flex-shrink: 0;
  }

  .hud-dot.amber {
    background: #f59e0b;
    box-shadow: 0 0 10px #f59e0b;
  }

  @keyframes dshDotBlink {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.45; transform: scale(0.85); }
  }

  .hud-status-text {
    font-weight: 600;
    letter-spacing: 0.1px;
    white-space: nowrap;
  }

  .hud-divider {
    width: 1px;
    height: 14px;
    background: rgba(148, 163, 184, 0.28);
  }

  .hud-actions {
    display: flex;
    align-items: center;
    gap: 5px;
  }

  .hud-btn {
    appearance: none;
    border: 1px solid rgba(148, 163, 184, 0.24);
    background: rgba(30, 41, 59, 0.85);
    color: #e2e8f0;
    font-size: 11.5px;
    font-weight: 600;
    padding: 4px 10px;
    border-radius: 999px;
    cursor: pointer;
    transition: all 0.15s ease;
    white-space: nowrap;
  }

  .hud-btn:hover {
    background: rgba(51, 65, 85, 0.95);
    border-color: rgba(148, 163, 184, 0.48);
    color: #ffffff;
  }

  .hud-btn.primary {
    background: linear-gradient(135deg, #0284c7, #2563eb);
    border-color: rgba(56, 189, 248, 0.6);
    color: #ffffff;
  }

  .hud-btn.primary:hover {
    filter: brightness(1.1);
  }

  .hud-btn.amber {
    background: rgba(217, 119, 6, 0.26);
    border-color: rgba(245, 158, 11, 0.55);
    color: #fde68a;
  }

  .hud-btn.danger {
    background: rgba(225, 29, 72, 0.22);
    border-color: rgba(244, 63, 94, 0.48);
    color: #fda4af;
  }
`;
class AgyOverlay {
  /**
   * @param {ShadowRoot} shadowRoot
   */
  constructor(shadowRoot) {
    this.shadow = shadowRoot;
    this.status = RUN_STATUS.IDLE;
    this.marksVisible = false;
    this._cursorHideTimer = null;
    this._doneFadeTimer = null;

    this._mount();
  }

  _mount() {
    const style = document.createElement('style');
    style.textContent = OVERLAY_CSS;

    this.haloEl = document.createElement('div');
    this.haloEl.className = 'agy-halo';

    this.somLayerEl = document.createElement('div');
    this.somLayerEl.className = 'som-layer';

    this.cursorEl = document.createElement('div');
    this.cursorEl.className = 'ai-cursor';
    this.cursorEl.innerHTML = `
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M4.2 3.4L19.6 10.8C20.5 11.2 20.4 12.6 19.4 12.9L12.7 14.8L9.6 21C9.2 21.9 7.8 21.7 7.6 20.7L3.1 4.6C2.9 3.7 3.5 3.0 4.2 3.4Z"
              fill="#0ea5e9" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/>
      </svg>
      <div class="ai-cursor-label">DeepSeek</div>
    `;
    this.cursorLabelEl = this.cursorEl.querySelector('.ai-cursor-label');

    this.hudWrapEl = document.createElement('div');
    this.hudWrapEl.className = 'hud-wrap';

    this.shadow.append(style, this.haloEl, this.somLayerEl, this.cursorEl, this.hudWrapEl);
  }

  /**
   * Render Set-of-Marks `[ref]` boxes and numbered tags.
   * @param {Array<object>} marks
   */
  renderMarks(marks = []) {
    this.somLayerEl.textContent = '';
    if (!marks.length || this.status === RUN_STATUS.TAKEOVER) {
      this.marksVisible = false;
      return;
    }

    this.marksVisible = true;
    const frag = document.createDocumentFragment();
    const vw = window.innerWidth || 1280;

    for (const m of marks) {
      if (!m.rect) continue;
      const isInput = m.tag === 'input' || m.tag === 'textarea' || m.tag === 'select';

      const box = document.createElement('div');
      box.className = `som-box${isInput ? ' kind-input' : ''}`;
      box.style.left = `${m.rect.x}px`;
      box.style.top = `${m.rect.y}px`;
      box.style.width = `${m.rect.width}px`;
      box.style.height = `${m.rect.height}px`;

      const badge = document.createElement('div');
      badge.className = `som-badge${isInput ? ' kind-input' : ''}`;
      badge.textContent = String(m.ref);
      const bx = Math.max(2, Math.min(vw - 26, m.rect.x - 4));
      const by = Math.max(2, m.rect.y - 11);
      badge.style.left = `${bx}px`;
      badge.style.top = `${by}px`;

      frag.append(box, badge);
    }

    this.somLayerEl.appendChild(frag);
  }

  clearMarks() {
    this.somLayerEl.textContent = '';
    this.marksVisible = false;
  }

  /**
   * Smoothly glide AI cursor to `(x, y)` and optionally trigger a click ripple.
   */
  moveCursor({ x, y, label = 'DeepSeek', ripple = false }) {
    if (typeof x !== 'number' || typeof y !== 'number') return;

    if (this.cursorLabelEl) {
      this.cursorLabelEl.textContent = label || 'DeepSeek';
    }
    this.cursorEl.classList.add('visible');
    this.cursorEl.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;

    if (ripple) {
      const rippleEl = document.createElement('div');
      rippleEl.className = 'click-ripple';
      rippleEl.style.left = `${Math.round(x)}px`;
      rippleEl.style.top = `${Math.round(y)}px`;
      this.shadow.appendChild(rippleEl);
      setTimeout(() => rippleEl.remove(), 620);
    }

    clearTimeout(this._cursorHideTimer);
    this._cursorHideTimer = setTimeout(() => {
      if (this.status !== RUN_STATUS.RUNNING) {
        this.cursorEl.classList.remove('visible');
      }
    }, 3200);
  }

  hideHudForScreenshot() {
    this.hudWrapEl.classList.add('shot-hidden');
  }

  restoreHudAfterScreenshot() {
    this.hudWrapEl.classList.remove('shot-hidden');
  }

  /**
   * Update visual takeover halo & floating HUD pill according to `AgentLoop` state.
   */
  updateStatus(status, extra = {}) {
    this.status = status;
    clearTimeout(this._doneFadeTimer);

    if (status === RUN_STATUS.RUNNING) {
      this.haloEl.className = 'agy-halo active mode-running';
      this._renderHud({
        dotAmber: false,
        title: `DeepSeek 控制中${extra.stepCount ? ` · Step ${extra.stepCount}` : ''}`,
        promptBanner: null,
        buttons: [
          { label: '暂停', cls: '', onClick: () => chrome.runtime.sendMessage({ type: MSG.PAUSE_TASK }) },
          { label: '手动接管', cls: 'amber', onClick: () => chrome.runtime.sendMessage({ type: MSG.TAKEOVER_TAB }) },
          { label: '停止', cls: 'danger', onClick: () => chrome.runtime.sendMessage({ type: MSG.STOP_TASK }) },
          { label: '侧边栏 ↗', cls: '', onClick: () => chrome.runtime.sendMessage({ type: MSG.OPEN_SIDEPANEL }) }
        ]
      });
      return;
    }

    if (status === RUN_STATUS.PAUSED || status === RUN_STATUS.TAKEOVER) {
      if (status === RUN_STATUS.TAKEOVER) {
        this.clearMarks();
        this.cursorEl.classList.remove('visible');
      }
      this.haloEl.className = 'agy-halo active mode-handoff';
      this._renderHud({
        dotAmber: true,
        title: status === RUN_STATUS.TAKEOVER ? '人工接管中 · 可自由操作网页' : 'DeepSeek 已暂停',
        promptBanner: null,
        buttons: [
          { label: '▶ 交回继续', cls: 'primary', onClick: () => chrome.runtime.sendMessage({ type: MSG.RESUME_TASK }) },
          { label: '停止', cls: 'danger', onClick: () => chrome.runtime.sendMessage({ type: MSG.STOP_TASK }) },
          { label: '侧边栏 ↗', cls: '', onClick: () => chrome.runtime.sendMessage({ type: MSG.OPEN_SIDEPANEL }) }
        ]
      });
      return;
    }

    if (status === RUN_STATUS.WAITING_HUMAN) {
      this.clearMarks();
      this.cursorEl.classList.remove('visible');
      this.haloEl.className = 'agy-halo active mode-handoff';
      this._renderHud({
        dotAmber: true,
        title: '等待人工协助',
        promptBanner: extra.human?.prompt || '请在当前页面完成登录/验证或确认，完成后点击「已完成，继续」。',
        buttons: [
          {
            label: '✓ 已完成，继续',
            cls: 'primary',
            onClick: () => chrome.runtime.sendMessage({ type: MSG.RESOLVE_HUMAN, reply: '我已在页面中完成操作，请继续。' })
          },
          { label: '在侧边栏回复 ↗', cls: '', onClick: () => chrome.runtime.sendMessage({ type: MSG.OPEN_SIDEPANEL }) },
          { label: '停止', cls: 'danger', onClick: () => chrome.runtime.sendMessage({ type: MSG.STOP_TASK }) }
        ]
      });
      return;
    }

    if (status === RUN_STATUS.WAITING_APPROVAL) {
      this.haloEl.className = 'agy-halo active mode-handoff';
      this._renderHud({
        dotAmber: true,
        title: '安全护栏：待确认操作',
        promptBanner: extra.approval?.reason || '检测到高敏操作，请确认是否允许执行。',
        buttons: [
          {
            label: '允许本次',
            cls: 'primary',
            onClick: () => chrome.runtime.sendMessage({ type: MSG.RESOLVE_APPROVAL, decision: 'allow_once' })
          },
          ...(extra.approval?.hostname
            ? [
                {
                  label: `信任该域名`,
                  cls: 'amber',
                  onClick: () => chrome.runtime.sendMessage({ type: MSG.RESOLVE_APPROVAL, decision: 'allow_domain' })
                }
              ]
            : []),
          {
            label: '拒绝',
            cls: 'danger',
            onClick: () => chrome.runtime.sendMessage({ type: MSG.RESOLVE_APPROVAL, decision: 'deny' })
          },
          { label: '侧边栏 ↗', cls: '', onClick: () => chrome.runtime.sendMessage({ type: MSG.OPEN_SIDEPANEL }) }
        ]
      });
      return;
    }

    if (status === RUN_STATUS.COMPLETED) {
      this.clearMarks();
      this.cursorEl.classList.remove('visible');
      this.haloEl.className = 'agy-halo active mode-done';
      this._renderHud({
        dotAmber: false,
        title: '✓ DeepSeek 已完成任务',
        promptBanner: null,
        buttons: [
          { label: '查看结果 ↗', cls: 'primary', onClick: () => chrome.runtime.sendMessage({ type: MSG.OPEN_SIDEPANEL }) },
          { label: '收起', cls: '', onClick: () => this.hideAll() }
        ]
      });
      this._doneFadeTimer = setTimeout(() => {
        if (this.status === RUN_STATUS.COMPLETED) {
          this.hideAll();
        }
      }, 4200);
      return;
    }

    // IDLE / STOPPED / ERROR
    this.hideAll();
  }

  hideAll() {
    this.clearMarks();
    this.cursorEl.classList.remove('visible');
    this.haloEl.className = 'agy-halo';
    this.hudWrapEl.classList.remove('visible');
  }

  _renderHud({ dotAmber, title, promptBanner, buttons }) {
    this.hudWrapEl.textContent = '';

    if (promptBanner) {
      const banner = document.createElement('div');
      banner.className = 'hud-prompt-card';
      const txt = document.createElement('div');
      txt.className = 'hud-prompt-text';
      txt.textContent = promptBanner;
      banner.appendChild(txt);
      this.hudWrapEl.appendChild(banner);
    }

    const pill = document.createElement('div');
    pill.className = 'hud-pill';

    const dot = document.createElement('span');
    dot.className = `hud-dot${dotAmber ? ' amber' : ''}`;

    const label = document.createElement('span');
    label.className = 'hud-status-text';
    label.textContent = title;

    const div = document.createElement('span');
    div.className = 'hud-divider';

    const actions = document.createElement('div');
    actions.className = 'hud-actions';

    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `hud-btn ${b.cls || ''}`.trim();
      btn.textContent = b.label;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        b.onClick();
      });
      actions.appendChild(btn);
    }

    pill.append(dot, label, div, actions);
    this.hudWrapEl.appendChild(pill);
    this.hudWrapEl.classList.add('visible');
  }
}


// --- content/spotlight.js ---
/**
 * Mac-Style Floating Spotlight Command Bar (Shadow-DOM isolated).
 *
 * Summoned via `Alt+K` / `Cmd+Shift+K` (or in-page `Cmd/Ctrl+K` when not focused in a text input).
 * Allows launching DeepSeek Browser Harness tasks, selecting presets, or jumping to the Side Panel.
 */

const SPOTLIGHT_CSS = `
  .spot-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(2, 6, 23, 0.36);
    backdrop-filter: blur(4px);
    -webkit-backdrop-filter: blur(4px);
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.16s ease;
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding-top: 16vh;
    z-index: 2147483647;
  }

  .spot-backdrop.open {
    opacity: 1;
    pointer-events: auto;
  }

  .spot-modal {
    width: min(620px, 92vw);
    border-radius: 18px;
    background: rgba(15, 23, 42, 0.88);
    backdrop-filter: blur(28px) saturate(190%);
    -webkit-backdrop-filter: blur(28px) saturate(190%);
    border: 1px solid rgba(148, 163, 184, 0.28);
    box-shadow:
      0 26px 70px rgba(2, 6, 23, 0.65),
      0 0 0 1px rgba(56, 189, 248, 0.18),
      inset 0 1px 0 rgba(255, 255, 255, 0.12);
    color: #f8fafc;
    overflow: hidden;
    transform: scale(0.96) translateY(-8px);
    transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  }

  .spot-backdrop.open .spot-modal {
    transform: scale(1) translateY(0);
  }

  .spot-input-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 15px 18px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.16);
  }

  .spot-orb {
    width: 28px;
    height: 28px;
    border-radius: 9px;
    background: linear-gradient(135deg, #38bdf8 0%, #2563eb 55%, #6366f1 100%);
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 800;
    font-size: 13px;
    color: #ffffff;
    box-shadow: 0 4px 14px rgba(37, 99, 235, 0.5);
    flex-shrink: 0;
  }

  .spot-input {
    flex: 1;
    border: none;
    outline: none;
    background: transparent;
    color: #f8fafc;
    font-size: 15.5px;
    font-weight: 500;
    letter-spacing: -0.1px;
    font-family: inherit;
  }

  .spot-input::placeholder {
    color: rgba(148, 163, 184, 0.72);
  }

  .spot-submit-kbd {
    padding: 4px 9px;
    border-radius: 7px;
    background: rgba(56, 189, 248, 0.16);
    border: 1px solid rgba(56, 189, 248, 0.38);
    color: #7dd3fc;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    white-space: nowrap;
  }

  .spot-submit-kbd:hover {
    background: rgba(56, 189, 248, 0.28);
  }

  .spot-list {
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .spot-section-label {
    padding: 4px 10px 6px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: #94a3b8;
  }

  .spot-item {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 9px 12px;
    border-radius: 10px;
    cursor: pointer;
    transition: background 0.12s ease;
  }

  .spot-item:hover,
  .spot-item.selected {
    background: rgba(56, 189, 248, 0.15);
  }

  .spot-item-icon {
    width: 24px;
    height: 24px;
    border-radius: 6px;
    background: rgba(30, 41, 59, 0.9);
    border: 1px solid rgba(148, 163, 184, 0.2);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 12.5px;
    color: #38bdf8;
    flex-shrink: 0;
  }

  .spot-item-body {
    flex: 1;
    min-width: 0;
  }

  .spot-item-title {
    font-size: 13px;
    font-weight: 600;
    color: #f1f5f9;
  }

  .spot-item-desc {
    font-size: 11.5px;
    color: #94a3b8;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .spot-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 9px 14px;
    background: rgba(2, 6, 23, 0.45);
    border-top: 1px solid rgba(148, 163, 184, 0.14);
    font-size: 11.5px;
    color: #94a3b8;
  }

  .spot-footer-hints {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .spot-link-btn {
    appearance: none;
    border: none;
    background: transparent;
    color: #38bdf8;
    font-size: 11.5px;
    font-weight: 600;
    cursor: pointer;
    padding: 2px 6px;
    border-radius: 6px;
  }

  .spot-link-btn:hover {
    background: rgba(56, 189, 248, 0.14);
  }
`;
class MacSpotlight {
  /**
   * @param {ShadowRoot} shadowRoot
   */
  constructor(shadowRoot) {
    this.shadow = shadowRoot;
    this.isOpen = false;
    this.selectedIndex = 0;
    this._mount();
  }

  _mount() {
    const style = document.createElement('style');
    style.textContent = SPOTLIGHT_CSS;

    this.backdropEl = document.createElement('div');
    this.backdropEl.className = 'spot-backdrop';
    this.backdropEl.addEventListener('mousedown', (e) => {
      if (e.target === this.backdropEl) this.close();
    });

    this.modalEl = document.createElement('div');
    this.modalEl.className = 'spot-modal';

    const inputRow = document.createElement('div');
    inputRow.className = 'spot-input-row';

    const orb = document.createElement('div');
    orb.className = 'spot-orb';
    orb.textContent = 'DS';

    this.inputEl = document.createElement('input');
    this.inputEl.type = 'text';
    this.inputEl.className = 'spot-input';
    this.inputEl.placeholder = '输入指令让 DeepSeek 接管当前网页…';

    const submitKbd = document.createElement('button');
    submitKbd.type = 'button';
    submitKbd.className = 'spot-submit-kbd';
    submitKbd.textContent = '↵ 运行';
    submitKbd.addEventListener('click', () => this._submitCurrent());

    inputRow.append(orb, this.inputEl, submitKbd);

    this.listEl = document.createElement('div');
    this.listEl.className = 'spot-list';

    const footer = document.createElement('div');
    footer.className = 'spot-footer';
    footer.innerHTML = `
      <div class="spot-footer-hints">
        <span>↑↓ 选择快捷指令</span>
        <span>·</span>
        <span>Esc 关闭</span>
      </div>
    `;
    const openSideBtn = document.createElement('button');
    openSideBtn.type = 'button';
    openSideBtn.className = 'spot-link-btn';
    openSideBtn.textContent = '在侧边栏打开 ↗';
    openSideBtn.addEventListener('click', () => {
      this.close();
      chrome.runtime.sendMessage({ type: MSG.OPEN_SIDEPANEL });
    });
    footer.appendChild(openSideBtn);

    this.modalEl.append(inputRow, this.listEl, footer);
    this.backdropEl.appendChild(this.modalEl);
    this.shadow.append(style, this.backdropEl);

    this.inputEl.addEventListener('keydown', (e) => this._onKeyDown(e));
    this._renderPresets();
  }

  _renderPresets() {
    this.listEl.textContent = '';
    const label = document.createElement('div');
    label.className = 'spot-section-label';
    label.textContent = '快捷页面动作';
    this.listEl.appendChild(label);

    QUICK_PROMPTS.forEach((p, idx) => {
      const row = document.createElement('div');
      row.className = `spot-item${idx === this.selectedIndex ? ' selected' : ''}`;
      row.innerHTML = `
        <div class="spot-item-icon">${p.icon}</div>
        <div class="spot-item-body">
          <div class="spot-item-title">${p.title}</div>
          <div class="spot-item-desc">${p.prompt}</div>
        </div>
      `;
      row.addEventListener('mouseenter', () => {
        this.selectedIndex = idx;
        this._syncSelectedHighlight();
      });
      row.addEventListener('click', () => {
        this._launchTask(p.prompt);
      });
      this.listEl.appendChild(row);
    });
  }

  _syncSelectedHighlight() {
    const items = this.listEl.querySelectorAll('.spot-item');
    items.forEach((el, idx) => {
      el.classList.toggle('selected', idx === this.selectedIndex);
    });
  }

  _onKeyDown(e) {
    e.stopPropagation();

    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      this.selectedIndex = (this.selectedIndex + 1) % QUICK_PROMPTS.length;
      this._syncSelectedHighlight();
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      this.selectedIndex = (this.selectedIndex - 1 + QUICK_PROMPTS.length) % QUICK_PROMPTS.length;
      this._syncSelectedHighlight();
      return;
    }

    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      this._submitCurrent();
    }
  }

  _submitCurrent() {
    const typed = this.inputEl.value.trim();
    if (typed) {
      this._launchTask(typed);
    } else if (QUICK_PROMPTS[this.selectedIndex]) {
      this._launchTask(QUICK_PROMPTS[this.selectedIndex].prompt);
    }
  }

  _launchTask(prompt) {
    this.inputEl.value = '';
    this.close();
    chrome.runtime.sendMessage({
      type: MSG.START_TASK,
      prompt
    });
    // Also open Side Panel if user wants to watch Thinking stream, without blocking if browser disallows non-gesture open
    chrome.runtime.sendMessage({ type: MSG.OPEN_SIDEPANEL }).catch(() => {});
  }

  toggle({ hasApiKey = true } = {}) {
    if (this.isOpen) {
      this.close();
    } else {
      this.open({ hasApiKey });
    }
  }

  open({ hasApiKey = true } = {}) {
    this.isOpen = true;
    this.selectedIndex = 0;
    this._syncSelectedHighlight();
    this.inputEl.placeholder = hasApiKey
      ? '输入指令让 DeepSeek 接管当前网页（回车运行，或按 ↓ 选预设）…'
      : '请先点击右下角「在侧边栏打开」配置 DeepSeek API Key…';
    this.backdropEl.classList.add('open');
    setTimeout(() => {
      this.inputEl.focus();
      this.inputEl.select();
    }, 20);
  }

  close() {
    this.isOpen = false;
    this.backdropEl.classList.remove('open');
    this.inputEl.blur();
  }
}


// --- content/index.js ---
/**
 * Content Script Entry Point for DeepSeek Browser Harness.
 *
 * Mounts a single isolated Shadow Root (`#__dsh_agy_overlay_host__`) hosting:
 * - `AgyOverlay` (glowing border halo, AI cursor + click ripple, Set-of-Marks, floating HUD)
 * - `MacSpotlight` (floating macOS command bar)
 * And wires `DomEngine` RPC commands from Background Service Worker.
 */




if (!window.__DSH_CONTENT_READY__) {
  window.__DSH_CONTENT_READY__ = true;

  let hostEl = document.getElementById(OVERLAY_HOST_ID);
  if (hostEl) hostEl.remove();

  hostEl = document.createElement('div');
  hostEl.id = OVERLAY_HOST_ID;
  hostEl.setAttribute('data-dsh-ignore', 'true');
  const shadow = hostEl.attachShadow({ mode: 'open' });
  (document.documentElement || document.body).appendChild(hostEl);

  const domEngine = new DomEngine();
  const overlay = new AgyOverlay(shadow);
  const spotlight = new MacSpotlight(shadow);

  // Re-attach host if page JS replaces `document.body` / mutates root
  const ensureMounted = () => {
    if (!hostEl.isConnected && document.documentElement) {
      document.documentElement.appendChild(hostEl);
    }
  };

  // Clear stale Set-of-Marks boxes when user manually scrolls so badges never float detached
  let scrollClearTimer = null;
  window.addEventListener(
    'scroll',
    () => {
      if (!overlay.marksVisible) return;
      clearTimeout(scrollClearTimer);
      scrollClearTimer = setTimeout(() => {
        // Re-project existing live refs to their updated scroll positions!
        const updatedMarks = [];
        for (const [, entry] of domEngine.refMap.entries()) {
          if (!entry.el.isConnected) continue;
          const r = entry.el.getBoundingClientRect();
          if (r.bottom < 0 || r.top > window.innerHeight) continue;
          entry.meta.rect = {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
            centerX: Math.round(r.left + r.width / 2),
            centerY: Math.round(r.top + r.height / 2)
          };
          updatedMarks.push(entry.meta);
        }
        overlay.renderMarks(updatedMarks);
      }, 90);
    },
    { passive: true }
  );

  // In-page Mac Spotlight Shortcut:
  // - `Alt+K` or `Cmd/Ctrl + Shift + K` works anywhere on the page
  // - `Cmd+K` (Mac) / `Ctrl+K` (Win/Linux) opens Spotlight when focus is NOT inside a page input/editor
  window.addEventListener(
    'keydown',
    (e) => {
      const keyLower = (e.key || '').toLowerCase();
      const isAltK = e.altKey && !e.ctrlKey && !e.metaKey && keyLower === 'k';
      const isModShiftK = (e.metaKey || e.ctrlKey) && e.shiftKey && keyLower === 'k';
      const isModK = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && keyLower === 'k';

      if (!isAltK && !isModShiftK && !isModK) return;

      if (isModK && !spotlight.isOpen) {
        const active = document.activeElement;
        const isEditable =
          active &&
          (active.tagName === 'INPUT' ||
            active.tagName === 'TEXTAREA' ||
            active.tagName === 'SELECT' ||
            /** @type {HTMLElement} */ (active).isContentEditable);
        // Also avoid hijacking pages that have their own `[aria-keyshortcuts*="k"]` search unless Alt+K/Shift+K used
        if (isEditable) return;
      }

      e.preventDefault();
      e.stopPropagation();
      ensureMounted();
      chrome.runtime.sendMessage({ type: MSG.GET_SETTINGS }, (res) => {
        if (res?.settings?.spotlightShortcutEnabled === false && isModK) return;
        spotlight.toggle({
          hasApiKey: Boolean((res?.settings?.apiKey || '').trim())
        });
      });
    },
    true
  );

  // RPC Handler from Background Service Worker
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return false;
    ensureMounted();

    switch (msg.type) {
      case MSG.CS_PING:
        sendResponse({ ok: true });
        return false;

      case MSG.CS_OBSERVE: {
        try {
          const data = domEngine.observe({
            includeText: msg.includeText !== false,
            focusSelector: msg.focusSelector || ''
          });
          if (msg.renderMarks !== false) {
            overlay.renderMarks(data.marks);
          } else {
            overlay.clearMarks();
          }
          sendResponse({ ok: true, data });
        } catch (err) {
          sendResponse({ ok: false, error: err?.message || String(err) });
        }
        return false;
      }

      case MSG.CS_CLEAR_MARKS:
        overlay.clearMarks();
        sendResponse({ ok: true });
        return false;

      case MSG.CS_HIDE_HUD_FOR_SHOT:
        overlay.hideHudForScreenshot();
        sendResponse({ ok: true });
        return false;

      case MSG.CS_RESTORE_HUD_AFTER_SHOT:
        overlay.restoreHudAfterScreenshot();
        sendResponse({ ok: true });
        return false;

      case MSG.CS_OVERLAY_STATE:
        overlay.updateStatus(msg.status, msg);
        sendResponse({ ok: true });
        return false;

      case MSG.CS_CURSOR_MOVE:
        overlay.moveCursor({
          x: msg.x,
          y: msg.y,
          label: msg.label,
          ripple: Boolean(msg.ripple)
        });
        sendResponse({ ok: true });
        return false;

      case MSG.CS_TOGGLE_SPOTLIGHT:
        spotlight.toggle({ hasApiKey: msg.hasApiKey !== false });
        sendResponse({ ok: true });
        return false;

      case MSG.CS_ACTION: {
        try {
          const { toolName, args = {} } = msg;
          let result;
          switch (toolName) {
            case 'browser_click':
              result = domEngine.click(args);
              break;
            case 'browser_type':
              result = domEngine.type(args);
              break;
            case 'browser_press_key':
              result = domEngine.pressKey(args);
              break;
            case 'browser_scroll':
              result = domEngine.scroll(args);
              break;
            case 'browser_select':
              result = domEngine.select(args);
              break;
            case 'browser_hover':
              result = domEngine.hover(args);
              break;
            default:
              result = { ok: false, error: `未知的 DOM 动作: ${toolName}` };
          }
          sendResponse(result);
        } catch (err) {
          sendResponse({ ok: false, error: err?.message || String(err) });
        }
        return false;
      }

      default:
        return false;
    }
  });
}

})();
