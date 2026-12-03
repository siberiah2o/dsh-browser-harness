import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import z from '@deepseek-ai/schemastery';
import { defineTool } from '@deepseek-ai/dsh-tools';

// --- shared/protocol.js ---
/**
 * Lightweight typed RPC message helpers for Chrome runtime & tabs communication.
 */

/**
 * Resolve effective model capability metadata from user settings.
 * @param {object} settings
 * @param {Array<object>} catalog
 */
function resolveActiveModel(settings, catalog) {
  const custom = (settings.customModel || '').trim();
  const activeId = custom || settings.model || 'deepseek-flash';
  const preset = catalog.find((m) => m.id === activeId);

  if (preset) {
    return {
      id: preset.id,
      label: preset.label,
      supportsVision: Boolean(preset.supportsVision && settings.enableVision !== false),
      supportsThinking: Boolean(preset.supportsThinking)
    };
  }

  // Heuristic for custom model IDs (e.g., deepseek-flash-*, vl, vision, gpt-4o, claude, gemini)
  const lower = activeId.toLowerCase();
  const likelyVision =
    lower.includes('flash') ||
    lower.includes('vl') ||
    lower.includes('vision') ||
    lower.includes('4o') ||
    lower.includes('claude') ||
    lower.includes('gemini');
  const likelyThinking =
    lower.includes('flash') ||
    lower.includes('pro') ||
    lower.includes('reasoner') ||
    lower.includes('r1');

  return {
    id: activeId,
    label: activeId,
    supportsVision: Boolean(likelyVision && settings.enableVision !== false),
    supportsThinking: likelyThinking
  };
}

/**
 * Normalize DeepSeek / OpenAI-compatible baseURL so `/chat/completions` appends cleanly.
 * @param {string} rawUrl
 * @returns {string}
 */
function normalizeBaseUrl(rawUrl) {
  const trimmed = (rawUrl || 'https://api.deepseek.com').trim().replace(/\/+$/, '');
  if (!trimmed) return 'https://api.deepseek.com';
  return trimmed;
}

/**
 * Generate a compact unique ID.
 * @param {string} [prefix]
 */
function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Sleep utility supporting AbortSignal.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}


// --- shared/security.js ---
/**
 * Security Guardrails:
 * 1. Domain policy evaluation (allowlist / blocklist with wildcard support, e.g. `*.github.com`)
 * 2. High-risk browser action classification (payments, destructive actions, credential fields, raw JS execution)
 */

const RESTRICTED_PROTOCOLS = ['chrome:', 'edge:', 'about:', 'chrome-extension:', 'devtools:', 'view-source:'];

const HIGH_RISK_LABEL_PATTERNS = [
  // Payment / Checkout / Financial
  /\b(pay|checkout|purchase|buy\s*now|place\s*order|confirm\s*order|transfer|withdraw|subscribe|billing)\b/i,
  /(支付|付款|结账|立即购买|确认订单|提交订单|转账|提现|扣款|开通会员|充值)/,
  // Destructive / Account / Publish
  /\b(delete|remove\s*account|destroy|revoke|drop\s*table|unsubscribe|send\s*email|publish|deploy)\b/i,
  /(删除|注销|永久移除|清空|撤销权限|发送邮件|群发|发布上线|确认提交)/
];

const PASSWORD_OR_SECRET_PATTERNS = [
  /\b(password|passcode|passwd|secret|api[_\s-]?key|private[_\s-]?key|cvv|cvc|card\s*number|otp|verification\s*code)\b/i,
  /(密码|验证码|口令|私钥|安全码|银行卡号)/
];

/**
 * Match hostname against a pattern like `github.com` or `*.github.com` or `127.0.0.1`.
 * @param {string} hostname
 * @param {string} pattern
 * @returns {boolean}
 */
function matchDomainPattern(hostname, pattern) {
  if (!hostname || !pattern) return false;
  const host = hostname.trim().toLowerCase();
  const pat = pattern.trim().toLowerCase();
  if (!pat) return false;
  if (pat === '*') return true;

  if (pat.startsWith('*.')) {
    const suffix = pat.slice(2);
    return host === suffix || host.endsWith(`.${suffix}`);
  }
  return host === pat;
}

/**
 * Evaluate whether the agent is allowed to navigate to or act on a URL.
 * @param {string} rawUrl
 * @param {object} settings
 * @param {Set<string>} [sessionApprovedHosts]
 * @returns {{ allowed: boolean, requiresApproval?: boolean, reason?: string, hostname?: string }}
 */
function evaluateUrlPolicy(rawUrl, settings = {}, sessionApprovedHosts = new Set()) {
  if (!rawUrl) {
    return { allowed: false, reason: 'URL 为空' };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: `无效的 URL: ${rawUrl}` };
  }

  if (RESTRICTED_PROTOCOLS.includes(parsed.protocol)) {
    return {
      allowed: false,
      reason: `浏览器内置安全页面 (${parsed.protocol}) 不允许扩展脚本直接注入，请先导航到普通网页（http/https）。`
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    return { allowed: true, hostname: '' };
  }

  if (sessionApprovedHosts.has(hostname)) {
    return { allowed: true, hostname };
  }

  const blocklist = Array.isArray(settings.domainBlocklist) ? settings.domainBlocklist : [];
  for (const pat of blocklist) {
    if (matchDomainPattern(hostname, pat)) {
      return {
        allowed: false,
        requiresApproval: true,
        hostname,
        reason: `域名 "${hostname}" 命中安全黑名单规则 (${pat})，涉及敏感站点需手动确认。`
      };
    }
  }

  if (settings.domainPolicy === 'allowlist-only') {
    const allowlist = Array.isArray(settings.domainAllowlist) ? settings.domainAllowlist : [];
    const matched = allowlist.some((pat) => matchDomainPattern(hostname, pat));
    if (!matched) {
      return {
        allowed: false,
        requiresApproval: true,
        hostname,
        reason: `当前启用仅白名单模式，域名 "${hostname}" 不在白名单中。`
      };
    }
  }

  return { allowed: true, hostname };
}

/**
 * Assess whether a tool call requires explicit Human-in-the-Loop confirmation before executing.
 * @param {string} toolName
 * @param {object} args
 * @param {object|null} elementMeta - Optional resolved interactive element metadata from DOM cache
 * @param {object} settings
 * @returns {{ highRisk: boolean, riskLevel: 'low'|'medium'|'high', reason?: string }}
 */
function classifyActionRisk(toolName, args = {}, elementMeta = null, settings = {}) {
  if (settings.confirmHighRisk === false) {
    return { highRisk: false, riskLevel: 'low' };
  }

  // Arbitrary JavaScript execution in page context
  if (toolName === 'browser_evaluate_js') {
    return {
      highRisk: true,
      riskLevel: 'high',
      reason: '即将在当前页面执行自定义 JavaScript 脚本，请确认脚本内容安全。'
    };
  }

  const combinedText = [
    elementMeta?.text || '',
    elementMeta?.ariaLabel || '',
    elementMeta?.placeholder || '',
    elementMeta?.name || '',
    args?.reason || '',
    args?.selector || ''
  ].join(' ');

  // Typing into password / secret inputs
  if (toolName === 'browser_type') {
    const inputType = (elementMeta?.inputType || '').toLowerCase();
    if (inputType === 'password' || PASSWORD_OR_SECRET_PATTERNS.some((re) => re.test(combinedText))) {
      return {
        highRisk: true,
        riskLevel: 'high',
        reason: '检测到正在向密码/敏感凭据输入框填入内容，建议改用「手动接管 (Take Over)」或确认允许。'
      };
    }
  }

  // Clicking submit/payment/delete buttons
  if (toolName === 'browser_click' || toolName === 'cdp_click') {
    for (const re of HIGH_RISK_LABEL_PATTERNS) {
      if (re.test(combinedText)) {
        return {
          highRisk: true,
          riskLevel: 'high',
          reason: `目标元素包含高敏操作语义（"${(elementMeta?.text || elementMeta?.ariaLabel || combinedText).slice(0, 40).trim()}"），请确认是否执行点击。`
        };
      }
    }
  }

  // Pressing Enter on high-risk element
  if (toolName === 'browser_press_key' && /^(enter|return)$/i.test(args?.key || '')) {
    for (const re of HIGH_RISK_LABEL_PATTERNS) {
      if (re.test(combinedText)) {
        return {
          highRisk: true,
          riskLevel: 'medium',
          reason: '即将在敏感表单或按钮上按下 Enter 提交，请确认。'
        };
      }
    }
  }

  return { highRisk: false, riskLevel: 'low' };
}


// --- dsh-plugin/page-injected.js ---
/**
 * Minimal, understated page helper injected into controlled Chrome/Edge tabs via CDP.
 *
 * Design principles:
 * - Zero visual clutter during normal browsing (no permanent Set-of-Marks boxes, no marketing banners, no emojis).
 * - Set-of-Marks `[ref]` badges render ONLY transiently (~35ms) while capturing an AI model observation screenshot,
 *   unless the user explicitly enables `persistMarks`.
 * - Subtle 1.5px hairline border only during active tool execution; minimal corner pill only during manual Handoff.
 */
const INJECTED_PAGE_BOOTSTRAP_SOURCE = `(() => {
  if (window.__dshPageAgent) return;

  const HOST_ID = '__dsh_desktop_agy_host__';
  const INTERACTIVE_TAGS = new Set(['A', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'SUMMARY', 'DETAILS', 'OPTION']);
  const INTERACTIVE_ROLES = new Set([
    'button', 'link', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'checkbox', 'radio', 'switch', 'combobox', 'listbox', 'option', 'textbox', 'searchbox'
  ]);

  const CSS = \`
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      z-index: 2147483645;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", "PingFang SC", system-ui, sans-serif;
    }
    * { box-sizing: border-box; }
    .halo {
      position: fixed;
      inset: 0;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.2s ease;
    }
    .halo.running {
      opacity: 1;
      box-shadow: inset 0 0 0 1.5px rgba(59, 130, 246, 0.65);
    }
    .halo.handoff {
      opacity: 1;
      box-shadow: inset 0 0 0 1.5px rgba(217, 119, 6, 0.65);
    }
    .som-layer { position: fixed; inset: 0; pointer-events: none; }
    .som-box {
      position: fixed;
      border: 1px solid rgba(37, 99, 235, 0.55);
      border-radius: 3px;
    }
    .som-badge {
      position: fixed;
      min-width: 16px;
      height: 15px;
      padding: 0 4px;
      border-radius: 3px;
      background: #18181b;
      color: #fafafa;
      font-size: 10px;
      font-weight: 600;
      line-height: 15px;
      text-align: center;
      box-shadow: 0 1px 3px rgba(0,0,0,0.3);
    }
    .cursor {
      position: fixed;
      left: 0;
      top: 0;
      transform: translate3d(-100px, -100px, 0);
      transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease;
      opacity: 0;
      pointer-events: none;
      z-index: 2147483646;
    }
    .cursor.visible { opacity: 1; }
    .cursor svg { width: 18px; height: 18px; filter: drop-shadow(0 2px 5px rgba(0,0,0,0.28)); }
    .ripple {
      position: fixed;
      width: 26px;
      height: 26px;
      margin-left: -13px;
      margin-top: -13px;
      border-radius: 50%;
      border: 1.5px solid rgba(37, 99, 235, 0.7);
      pointer-events: none;
      animation: dshRipple 0.45s cubic-bezier(0.16, 1, 0.3, 1) forwards;
    }
    @keyframes dshRipple {
      0% { transform: scale(0.3); opacity: 0.9; }
      100% { transform: scale(1.7); opacity: 0; }
    }
    .hud {
      position: fixed;
      right: 16px;
      bottom: 16px;
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 6px 8px 6px 12px;
      border-radius: 999px;
      background: rgba(24, 24, 27, 0.9);
      backdrop-filter: blur(12px);
      border: 0.5px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 6px 20px rgba(0,0,0,0.24);
      color: #f4f4f5;
      font-size: 12px;
      pointer-events: auto;
    }
    .hud.hidden { display: none !important; }
    .btn {
      appearance: none;
      border: 0.5px solid rgba(255, 255, 255, 0.18);
      background: rgba(255, 255, 255, 0.1);
      color: #fafafa;
      font-size: 11.5px;
      font-weight: 500;
      padding: 3px 10px;
      border-radius: 999px;
      cursor: pointer;
    }
    .btn:hover { background: rgba(255, 255, 255, 0.18); }
  \`;

  let host = null;
  let shadow = null;
  let haloEl = null;
  let somLayerEl = null;
  let cursorEl = null;
  let hudEl = null;
  let currentMode = 'connected';
  let handoffPrompt = '';
  let cursorHideTimer = null;
  const refMap = new Map();

  function sendSignal(payload) {
    try {
      if (typeof window.__dshPageSignal === 'function') {
        window.__dshPageSignal(JSON.stringify(payload));
      }
    } catch {}
  }

  function ensureMounted() {
    if (host && host.isConnected) return true;
    const root = document.documentElement || document.body;
    if (!root) return false;

    const old = document.getElementById(HOST_ID);
    if (old) old.remove();

    host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('data-dsh-ignore', '1');
    shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = CSS;

    haloEl = document.createElement('div');
    haloEl.className = 'halo';

    somLayerEl = document.createElement('div');
    somLayerEl.className = 'som-layer';

    cursorEl = document.createElement('div');
    cursorEl.className = 'cursor';
    cursorEl.innerHTML = \`
      <svg viewBox="0 0 24 24" fill="none">
        <path d="M4.5 3.5L19 10.8C19.8 11.2 19.7 12.4 18.8 12.7L12.5 14.5L9.6 20.5C9.2 21.3 8 21.1 7.8 20.2L3.5 4.6C3.3 3.8 3.8 3.2 4.5 3.5Z"
              fill="#18181b" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/>
      </svg>
    \`;

    hudEl = document.createElement('div');
    hudEl.className = 'hud hidden';

    shadow.append(style, haloEl, somLayerEl, cursorEl, hudEl);
    root.appendChild(host);
    renderHud();
    return true;
  }

  function renderHud() {
    if (!hudEl || !haloEl) return;
    hudEl.textContent = '';

    if (currentMode === 'running') {
      haloEl.className = 'halo running';
      hudEl.className = 'hud hidden';
      return;
    }

    if (currentMode === 'handoff') {
      haloEl.className = 'halo handoff';
      hudEl.className = 'hud';
      const txt = document.createElement('span');
      txt.textContent = handoffPrompt ? handoffPrompt.slice(0, 46) : '手动操作模式';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = '完成并继续';
      btn.onclick = (e) => {
        e.stopPropagation();
        setOverlayState('connected', '');
        sendSignal({ type: 'handoff-resume', url: location.href, title: document.title });
      };
      hudEl.append(txt, btn);
      return;
    }

    // Idle / connected: completely invisible, zero visual noise!
    haloEl.className = 'halo';
    hudEl.className = 'hud hidden';
  }

  function setOverlayState(mode, promptText) {
    ensureMounted();
    currentMode = mode || 'connected';
    handoffPrompt = promptText || '';
    if (currentMode !== 'running') {
      if (cursorEl) cursorEl.classList.remove('visible');
    }
    if (currentMode === 'handoff' || currentMode === 'idle') {
      clearMarks();
    }
    renderHud();
  }

  function clearMarks() {
    if (somLayerEl) somLayerEl.textContent = '';
  }

  function moveCursor(x, y, _label, ripple) {
    if (!ensureMounted()) return;
    cursorEl.classList.add('visible');
    cursorEl.style.transform = 'translate3d(' + Math.round(x) + 'px,' + Math.round(y) + 'px,0)';
    if (ripple) {
      const r = document.createElement('div');
      r.className = 'ripple';
      r.style.left = Math.round(x) + 'px';
      r.style.top = Math.round(y) + 'px';
      shadow.appendChild(r);
      setTimeout(() => r.remove(), 480);
    }
    clearTimeout(cursorHideTimer);
    cursorHideTimer = setTimeout(() => {
      cursorEl.classList.remove('visible');
    }, 1200);
  }

  function isInteractive(el) {
    const tag = el.tagName;
    if (tag === 'INPUT' && el.type === 'hidden') return false;
    if (INTERACTIVE_TAGS.has(tag)) {
      if (tag === 'A' && !el.hasAttribute('href') && !el.getAttribute('role') && !el.hasAttribute('onclick')) {
        // fallback below
      } else {
        return true;
      }
    }
    const role = (el.getAttribute('role') || '').toLowerCase().trim();
    if (role && INTERACTIVE_ROLES.has(role)) return true;
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') return true;
    if (el.hasAttribute('onclick')) return true;
    const style = window.getComputedStyle(el);
    if (style.cursor === 'pointer') {
      const r = el.getBoundingClientRect();
      if (r.width <= 600 && r.height <= 180) return true;
    }
    return false;
  }

  function walk(root, out) {
    const children = root.children || [];
    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      if (el.id === HOST_ID || el.hasAttribute('data-dsh-ignore')) continue;
      if (el.tagName === 'SCRIPT' || el.tagName === 'STYLE' || el.tagName === 'NOSCRIPT' || el.tagName === 'SVG') continue;
      const inter = isInteractive(el);
      if (inter) out.push(el);
      if (el.shadowRoot) walk(el.shadowRoot, out);
      if (inter && (el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'SELECT' || el.tagName === 'LABEL')) continue;
      walk(el, out);
    }
  }

  function visibleRect(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) return null;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    if (rect.bottom < 0 || rect.right < 0 || rect.top > vh || rect.left > vw) return null;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || st.pointerEvents === 'none' || parseFloat(st.opacity || '1') < 0.05) return null;
    const cl = Math.max(0, rect.left), ct = Math.max(0, rect.top);
    const cr = Math.min(vw, rect.right), cb = Math.min(vh, rect.bottom);
    if (cr - cl < 3 || cb - ct < 3) return null;
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      centerX: Math.round(cl + (cr - cl) / 2),
      centerY: Math.round(ct + (cb - ct) / 2)
    };
  }

  function renderMarks(marks) {
    if (!somLayerEl) return;
    somLayerEl.textContent = '';
    const vw = window.innerWidth || 1280;
    const frag = document.createDocumentFragment();
    for (const m of marks) {
      const box = document.createElement('div');
      box.className = 'som-box';
      box.style.left = m.rect.x + 'px';
      box.style.top = m.rect.y + 'px';
      box.style.width = m.rect.width + 'px';
      box.style.height = m.rect.height + 'px';

      const badge = document.createElement('div');
      badge.className = 'som-badge';
      badge.textContent = String(m.ref);
      badge.style.left = Math.max(2, Math.min(vw - 24, m.rect.x)) + 'px';
      badge.style.top = Math.max(2, m.rect.y - 15) + 'px';
      frag.append(box, badge);
    }
    somLayerEl.appendChild(frag);
  }

  function observe(opts = {}) {
    ensureMounted();
    refMap.clear();
    let rootNode = document.body || document.documentElement;
    if (opts.focusSelector) {
      try {
        const m = document.querySelector(opts.focusSelector);
        if (m) rootNode = m;
      } catch {}
    }

    const candidates = [];
    if (rootNode) walk(rootNode, candidates);

    const marks = [];
    let idx = 1;
    for (const el of candidates) {
      if (idx > 110) break;
      const rect = visibleRect(el);
      if (!rect) continue;

      const topEl = document.elementFromPoint(rect.centerX, rect.centerY);
      if (topEl && topEl.id !== HOST_ID && !el.contains(topEl) && !topEl.contains(el)) {
        let cur = topEl, ok = false;
        while (cur) {
          if (cur === el) { ok = true; break; }
          const rn = cur.getRootNode && cur.getRootNode();
          cur = cur.parentElement || (rn instanceof ShadowRoot ? rn.host : null);
        }
        if (!ok) continue;
      }

      const tag = el.tagName.toLowerCase();
      const inputType = tag === 'input' ? (el.type || 'text') : '';
      const role = (el.getAttribute('role') || '').trim();
      const ariaLabel = (el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
      const placeholder = (el.getAttribute('placeholder') || '').trim();
      const text = (tag === 'input' || tag === 'textarea')
        ? ''
        : (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 90);
      const rawVal = (tag === 'input' || tag === 'textarea' || tag === 'select') ? (el.value || '') : '';
      const value = inputType === 'password' ? (rawVal ? '••••••' : '') : String(rawVal).slice(0, 60);
      const href = tag === 'a' ? (el.getAttribute('href') || '').slice(0, 100) : '';

      const meta = { ref: idx, tag, inputType, role, text, ariaLabel, placeholder, value, href, rect };
      refMap.set(idx, { el, meta });
      marks.push(meta);
      idx++;
    }

    if (opts.renderMarks && currentMode !== 'handoff') {
      renderMarks(marks);
    } else {
      clearMarks();
    }

    const scrollY = Math.round(window.scrollY || document.documentElement.scrollTop || 0);
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1280;
    const docH = Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0, vh);
    const maxScroll = Math.max(0, docH - vh);
    const pct = maxScroll > 0 ? Math.round((scrollY / maxScroll) * 100) : 100;

    const lines = [
      'URL: ' + location.href,
      'Title: ' + (document.title || '(Untitled)'),
      'Viewport: ' + vw + 'x' + vh + ' | Scroll: ' + scrollY + 'px / ' + maxScroll + 'px (' + pct + '%)',
      'Interactive Elements (' + marks.length + '):'
    ];
    for (const m of marks) {
      const p = ['[' + m.ref + '] <' + m.tag + (m.inputType ? ' type="' + m.inputType + '"' : '') + (m.role ? ' role="' + m.role + '"' : '') + '>'];
      const lbl = m.text || m.ariaLabel || m.placeholder || '';
      if (lbl) p.push('"' + lbl + '"');
      if (m.placeholder && m.placeholder !== lbl) p.push('placeholder="' + m.placeholder + '"');
      if (m.value) p.push('val="' + m.value + '"');
      if (m.href && !m.href.startsWith('javascript:')) p.push('-> ' + m.href);
      p.push('@(' + m.rect.centerX + ',' + m.rect.centerY + ')');
      lines.push('  ' + p.join(' '));
    }

    if (opts.includeText !== false && rootNode) {
      const rawLines = (rootNode.innerText || '')
        .split('\\n')
        .map((s) => s.replace(/\\s+/g, ' ').trim())
        .filter((s) => s.length > 1);
      const dedup = [];
      for (const l of rawLines) {
        if (dedup[dedup.length - 1] !== l) dedup.push(l);
      }
      const digest = dedup.join('\\n').slice(0, 5500);
      if (digest) {
        lines.push('\\nPage Readable Text Digest:');
        lines.push(digest);
      }
    }

    return {
      url: location.href,
      title: document.title,
      viewportWidth: vw,
      viewportHeight: vh,
      marks,
      formattedText: lines.join('\\n')
    };
  }

  function resolveRef(ref) {
    const entry = refMap.get(Number(ref));
    if (!entry || !entry.el.isConnected) {
      return { error: '找不到元素 [' + ref + ']（页面可能已变化，请先调用 browser_observe 刷新元素编号）' };
    }
    const el = entry.el;
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    if (r.top < 0 || r.bottom > vh) {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    }
    const nr = el.getBoundingClientRect();
    return {
      el,
      meta: entry.meta,
      x: Math.round(nr.left + nr.width / 2),
      y: Math.round(nr.top + nr.height / 2)
    };
  }

  function setValueControlled(ref, text, clearFirst) {
    const res = resolveRef(ref);
    if (res.error) return res;
    const { el, x, y, meta } = res;
    el.focus({ preventScroll: true });
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' || tag === 'textarea') {
      const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      const next = clearFirst ? String(text ?? '') : String(el.value || '') + String(text ?? '');
      if (setter) setter.call(el, next);
      else el.value = next;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: String(text ?? '') }));
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      return { ok: true, x, y, meta };
    }
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') {
      if (clearFirst) el.textContent = '';
      return { ok: true, x, y, meta, useCdpInsert: true };
    }
    return { ok: false, x, y, meta, useCdpInsert: true };
  }

  function selectOption(ref, value) {
    const res = resolveRef(ref);
    if (res.error) return res;
    const { el, x, y } = res;
    if (el.tagName.toLowerCase() !== 'select') {
      return { error: '元素 [' + ref + '] 不是原生 <select> 下拉框，请改用 browser_click 展开后点击选项' };
    }
    const wanted = String(value ?? '').trim();
    const opts = Array.from(el.options);
    const match = opts.find((o) => o.value === wanted)
      || opts.find((o) => o.text.trim() === wanted)
      || opts.find((o) => o.text.trim().toLowerCase().includes(wanted.toLowerCase()));
    if (!match) {
      return { error: '未找到选项 "' + wanted + '"' };
    }
    el.value = match.value;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return { ok: true, x, y, label: match.text.trim() };
  }

  function scrollPage(direction, amount, ref) {
    const vh = window.innerHeight || 800;
    const dist = Number(amount) > 0 ? Number(amount) : Math.round(vh * 0.72);
    let container = null;
    if (ref != null) {
      const res = resolveRef(ref);
      if (res.el) {
        let cur = res.el;
        while (cur && cur !== document.body && cur !== document.documentElement) {
          const st = window.getComputedStyle(cur);
          if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 8) {
            container = cur;
            break;
          }
          cur = cur.parentElement;
        }
      }
    }
    const target = container || window;
    if (direction === 'top') target.scrollTo({ top: 0, behavior: 'instant' });
    else if (direction === 'bottom') {
      const maxH = container ? container.scrollHeight : Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0);
      target.scrollTo({ top: maxH, behavior: 'instant' });
    } else {
      target.scrollBy({ top: direction === 'up' ? -dist : dist, behavior: 'instant' });
    }
    return { ok: true };
  }

  window.__dshPageAgent = {
    ensureMounted,
    setOverlayState,
    clearMarks,
    hideHud: () => { if (hudEl) hudEl.classList.add('hidden'); },
    restoreHud: () => { renderHud(); },
    moveCursor,
    observe,
    resolveRef,
    setValueControlled,
    selectOption,
    scrollPage
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => ensureMounted(), { once: true });
  } else {
    ensureMounted();
  }
})();`;


// --- dsh-plugin/cdp-client.js ---
/**
 * Zero-dependency Chrome DevTools Protocol (CDP) JSON-RPC Client over native Node `WebSocket`.
 */
class CdpPageConnection {
  /**
   * @param {string} wsUrl
   * @param {{ onEvent?: (method: string, params: any) => void, onClose?: () => void }} [hooks]
   */
  constructor(wsUrl, hooks = {}) {
    this.wsUrl = wsUrl;
    this.hooks = hooks;
    this.ws = null;
    this.nextId = 1;
    /** @type {Map<number, { resolve: Function, reject: Function, timer: any }>} */
    this.pending = new Map();
    this.closed = false;
  }

  async connect(timeoutMs = 8000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new Error(`CDP WebSocket 连接超时 (${this.wsUrl})`));
      }, timeoutMs);

      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve(this);
      });

      ws.addEventListener('message', (event) => {
        let dataStr = '';
        if (typeof event.data === 'string') {
          dataStr = event.data;
        } else if (event.data instanceof ArrayBuffer) {
          dataStr = Buffer.from(event.data).toString('utf8');
        } else {
          dataStr = String(event.data);
        }

        let msg;
        try {
          msg = JSON.parse(dataStr);
        } catch {
          return;
        }

        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error) {
            entry.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
          } else {
            entry.resolve(msg.result);
          }
          return;
        }

        if (msg.method && this.hooks.onEvent) {
          try {
            this.hooks.onEvent(msg.method, msg.params);
          } catch {
            // Ignore observer errors
          }
        }
      });

      ws.addEventListener('error', (err) => {
        clearTimeout(timer);
        if (this.pending.size === 0) {
          reject(new Error(`CDP WebSocket 连接错误: ${err?.message || this.wsUrl}`));
        }
      });

      ws.addEventListener('close', () => {
        this.closed = true;
        for (const [, entry] of this.pending) {
          clearTimeout(entry.timer);
          entry.reject(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
        this.hooks.onClose?.();
      });
    });
  }

  /**
   * Send a CDP command and await its JSON-RPC result.
   * @param {string} method
   * @param {Record<string, any>} [params]
   * @param {number} [timeoutMs]
   */
  send(method, params = {}, timeoutMs = 15000) {
    if (!this.ws || this.closed || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket 未处于连接状态'));
    }

    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 指令超时 (${method})`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.closed = true;
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
      this.ws = null;
    }
  }
}


// --- dsh-plugin/browser-controller.js ---
/**
 * Host-Side Browser Supervisor for `dsh-desktop` (`dsh-browser-harness`).
 *
 * Features:
 * - Launches or attaches to Chrome / Edge via CDP
 * - Streams live unmarked viewport frames via CDP `Page.startScreencast` for the Right-Sidebar Browser
 * - Forwards interactive mouse clicks, wheel scrolling, keyboard keys, and paste directly from the Right Sidebar
 * - Renders Set-of-Marks `[ref]` badges ONLY transiently when capturing AI observation screenshots (unless `persistMarks` is enabled)
 */









const MAX_LOGS = 50;

function detectBrowserCandidates() {
  const platform = process.platform;
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return [
      { kind: 'chrome', label: 'Chrome', path: join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { kind: 'chrome', label: 'Chrome', path: join(pfx86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { kind: 'chrome', label: 'Chrome', path: join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { kind: 'edge', label: 'Edge', path: join(pfx86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { kind: 'edge', label: 'Edge', path: join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe') }
    ].filter((b, idx, arr) => existsSync(b.path) && arr.findIndex((x) => x.kind === b.kind) === idx);
  }

  if (platform === 'darwin') {
    return [
      { kind: 'chrome', label: 'Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { kind: 'edge', label: 'Edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      { kind: 'brave', label: 'Brave', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' }
    ].filter((b) => existsSync(b.path));
  }

  return [
    { kind: 'chrome', label: 'Chrome', path: '/usr/bin/google-chrome' },
    { kind: 'chromium', label: 'Chromium', path: '/usr/bin/chromium-browser' },
    { kind: 'chromium', label: 'Chromium', path: '/usr/bin/chromium' }
  ].filter((b) => existsSync(b.path));
}

async function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 9229;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}
class BrowserSupervisor {
  constructor(options = {}) {
    const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
    this.userDataDir = options.userDataDir || join(dshHome, 'browser-harness', 'chrome-profile');
    this.extensionDir = options.extensionDir || '';
    this.preferredPort = Number(options.cdpPort || 0);
    this.showSetOfMarks = options.showSetOfMarks !== false;
    this.persistMarks = Boolean(options.persistMarks);
    this.confirmHighRisk = options.confirmHighRisk !== false;
    this.domainBlocklist = options.domainBlocklist || ['*.alipay.com', '*.paypal.com', '*.stripe.com'];
    this.sessionApprovedHosts = new Set();

    this.browserProcess = null;
    this.cdpPort = 0;
    this.browserLabel = '';
    this.activeTargetId = null;
    /** @type {CdpPageConnection|null} */
    this.conn = null;
    this.handoffMode = false;
    this.handoffPrompt = '';
    this.handoffWaiters = [];

    this.frameSeq = 0;
    this.liveFrameBase64 = null;
    this.viewportWidth = 1280;
    this.viewportHeight = 820;
    this.currentUrl = '';
    this.currentTitle = '';

    this.lastObservation = null;
    this.consoleLogs = [];
    this.networkFailures = [];
    this._reqUrls = new Map();
  }

  getAvailableBrowsers() {
    return detectBrowserCandidates();
  }

  async isCdpAlive(port = this.cdpPort) {
    if (!port) return false;
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(1000)
      });
      return resp.ok;
    } catch {
      return false;
    }
  }

  async ensureBrowser({ port = 0, browserKind = '', startUrl = 'about:blank' } = {}) {
    const targetPort = Number(port || this.cdpPort || this.preferredPort || 0);
    if (targetPort && (await this.isCdpAlive(targetPort))) {
      this.cdpPort = targetPort;
      await this._ensureActiveTarget(startUrl !== 'about:blank' ? startUrl : '');
      return this.getStatus();
    }

    const candidates = detectBrowserCandidates();
    if (candidates.length === 0) {
      throw new Error('未检测到 Chrome 或 Edge 浏览器。');
    }

    const chosen = (browserKind && candidates.find((c) => c.kind === browserKind)) || candidates[0];
    const freePort = targetPort || (await findFreePort());
    mkdirSync(this.userDataDir, { recursive: true });

    const args = [
      `--remote-debugging-port=${freePort}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${this.userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1320,880'
    ];

    if (this.extensionDir && existsSync(join(this.extensionDir, 'manifest.json'))) {
      args.push(`--disable-extensions-except=${this.extensionDir}`);
      args.push(`--load-extension=${this.extensionDir}`);
    }

    args.push(startUrl && startUrl !== 'about:blank' ? startUrl : 'https://www.deepseek.com');

    const child = spawn(chosen.path, args, {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();

    this.browserProcess = child;
    this.browserLabel = chosen.label;
    this.cdpPort = freePort;

    const deadline = Date.now() + 12000;
    let ready = false;
    while (Date.now() < deadline) {
      if (await this.isCdpAlive(freePort)) {
        ready = true;
        break;
      }
      await sleep(200);
    }

    if (!ready) {
      throw new Error(`启动 ${chosen.label} 超时 (端口 ${freePort})`);
    }

    await this._ensureActiveTarget('');
    return this.getStatus();
  }

  async listTabs() {
    if (!(await this.isCdpAlive())) return [];
    const resp = await fetch(`http://127.0.0.1:${this.cdpPort}/json/list`);
    if (!resp.ok) return [];
    const list = await resp.json();
    return list
      .filter((t) => t.type === 'page' && !String(t.url || '').startsWith('devtools://') && !String(t.url || '').startsWith('chrome-extension://'))
      .map((t) => ({
        id: t.id,
        title: t.title || 'New Tab',
        url: t.url || '',
        webSocketDebuggerUrl: t.webSocketDebuggerUrl || '',
        controlled: t.id === this.activeTargetId
      }));
  }

  async _ensureActiveTarget(navigateUrl = '') {
    let tabs = await this.listTabs();
    if (tabs.length === 0) {
      const newUrl = navigateUrl || 'https://www.deepseek.com';
      const resp = await fetch(
        `http://127.0.0.1:${this.cdpPort}/json/new?${encodeURIComponent(newUrl)}`,
        { method: 'PUT' }
      ).catch(() => fetch(`http://127.0.0.1:${this.cdpPort}/json/new?${encodeURIComponent(newUrl)}`));
      if (resp?.ok) {
        const created = await resp.json();
        tabs = [{
          id: created.id,
          title: created.title || '',
          url: created.url || newUrl,
          webSocketDebuggerUrl: created.webSocketDebuggerUrl,
          controlled: true
        }];
      }
    }

    const chosen = tabs.find((t) => t.id === this.activeTargetId) || tabs[0];
    if (!chosen) {
      throw new Error('没有可用的浏览器标签页');
    }

    this.currentUrl = chosen.url || this.currentUrl;
    this.currentTitle = chosen.title || this.currentTitle;

    if (!this.conn || this.conn.closed || this.activeTargetId !== chosen.id) {
      await this._attachToTarget(chosen);
    }

    if (navigateUrl && chosen.url !== navigateUrl) {
      await this.navigate(navigateUrl);
    }
  }

  async _attachToTarget(target) {
    if (this.conn) {
      await this.conn.send('Page.stopScreencast').catch(() => {});
      await this.conn
        .send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.setOverlayState("idle", "")' })
        .catch(() => {});
      this.conn.close();
      this.conn = null;
    }

    if (!target.webSocketDebuggerUrl) {
      throw new Error(`无法挂载至标签页 (${target.url})`);
    }

    this.consoleLogs = [];
    this.networkFailures = [];
    this._reqUrls.clear();
    this.activeTargetId = target.id;
    this.currentUrl = target.url || '';
    this.currentTitle = target.title || '';

    const conn = new CdpPageConnection(target.webSocketDebuggerUrl, {
      onEvent: (method, params) => this._handleCdpEvent(method, params),
      onClose: () => {
        if (this.conn === conn) {
          this.conn = null;
        }
      }
    });

    await conn.connect();
    this.conn = conn;

    await Promise.allSettled([
      conn.send('Page.enable'),
      conn.send('Runtime.enable'),
      conn.send('DOM.enable'),
      conn.send('Log.enable'),
      conn.send('Network.enable'),
      conn.send('Runtime.addBinding', { name: '__dshPageSignal' }),
      conn.send('Page.addScriptToEvaluateOnNewDocument', { source: INJECTED_PAGE_BOOTSTRAP_SOURCE })
    ]);

    await conn.send('Runtime.evaluate', { expression: INJECTED_PAGE_BOOTSTRAP_SOURCE }).catch(() => {});
    await conn
      .send('Runtime.evaluate', {
        expression: `window.__dshPageAgent?.setOverlayState(${JSON.stringify(this.handoffMode ? 'handoff' : 'connected')}, ${JSON.stringify(this.handoffPrompt)})`
      })
      .catch(() => {});

    // Start live low-latency CDP screencast for the Right-Sidebar interactive viewport!
    await conn
      .send('Page.startScreencast', {
        format: 'jpeg',
        quality: 80,
        maxWidth: 1280,
        maxHeight: 960,
        everyNthFrame: 1
      })
      .catch(() => {});

    await this._refreshCleanLiveFrame();
  }

  async _refreshCleanLiveFrame() {
    if (!this.conn || this.conn.closed) return;
    try {
      const meta = await this.conn
        .send('Runtime.evaluate', {
          expression: '({ url: location.href, title: document.title, vw: window.innerWidth, vh: window.innerHeight })',
          returnByValue: true
        })
        .catch(() => null);
      const val = meta?.result?.value;
      if (val) {
        if (val.url) this.currentUrl = val.url;
        if (val.title) this.currentTitle = val.title;
        if (val.vw > 0) this.viewportWidth = val.vw;
        if (val.vh > 0) this.viewportHeight = val.vh;
      }

      const shot = await this.conn.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 80,
        optimizeForSpeed: true
      });
      if (shot?.data) {
        this.liveFrameBase64 = shot.data;
        this.frameSeq += 1;
      }
    } catch {
      // Ignore transient navigation screenshot error
    }
  }

  _handleCdpEvent(method, params) {
    if (method === 'Page.screencastFrame') {
      if (params?.sessionId && this.conn && !this.conn.closed) {
        this.conn.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
      }
      if (params?.data) {
        this.liveFrameBase64 = params.data;
        this.frameSeq += 1;
      }
      if (params?.metadata?.deviceWidth > 0) {
        this.viewportWidth = params.metadata.deviceWidth;
      }
      if (params?.metadata?.deviceHeight > 0) {
        this.viewportHeight = params.metadata.deviceHeight;
      }
      return;
    }

    if (method === 'Page.frameNavigated' && !params?.frame?.parentId) {
      if (params?.frame?.url) this.currentUrl = params.frame.url;
      return;
    }

    if (method === 'Runtime.bindingCalled' && params?.name === '__dshPageSignal') {
      try {
        const payload = JSON.parse(params.payload || '{}');
        if (payload.type === 'takeover-start') {
          this.handoffMode = true;
          this.handoffPrompt = '';
        } else if (payload.type === 'handoff-resume') {
          void this.resolveHandoff('用户已完成手动操作并继续。');
        }
      } catch {}
      return;
    }

    if (method === 'Page.loadEventFired' && this.conn && !this.conn.closed) {
      this.conn
        .send('Runtime.evaluate', { expression: INJECTED_PAGE_BOOTSTRAP_SOURCE })
        .then(() =>
          this.conn?.send('Runtime.evaluate', {
            expression: `window.__dshPageAgent?.setOverlayState(${JSON.stringify(this.handoffMode ? 'handoff' : 'connected')}, ${JSON.stringify(this.handoffPrompt)})`
          })
        )
        .then(() => this._refreshCleanLiveFrame())
        .catch(() => {});
      return;
    }

    if (method === 'Runtime.consoleAPICalled') {
      const text = (params?.args || [])
        .map((a) => a.value ?? a.description ?? '')
        .join(' ')
        .slice(0, 400);
      this._pushLog(this.consoleLogs, { level: params?.type || 'log', text });
    } else if (method === 'Runtime.exceptionThrown') {
      const d = params?.exceptionDetails;
      this._pushLog(this.consoleLogs, {
        level: 'exception',
        text: String(d?.exception?.description || d?.text || 'Uncaught Error').slice(0, 450)
      });
    } else if (method === 'Network.requestWillBeSent') {
      if (params?.requestId && params?.request?.url) {
        this._reqUrls.set(params.requestId, `${params.request.method || 'GET'} ${params.request.url.slice(0, 180)}`);
        if (this._reqUrls.size > 200) {
          this._reqUrls.delete(this._reqUrls.keys().next().value);
        }
      }
    } else if (method === 'Network.responseReceived') {
      const st = params?.response?.status || 0;
      if (st >= 400) {
        const req = this._reqUrls.get(params?.requestId) || params?.response?.url || '';
        this._pushLog(this.networkFailures, { req, status: st, error: params?.response?.statusText || '' });
      }
    } else if (method === 'Network.loadingFailed' && !params?.canceled) {
      const req = this._reqUrls.get(params?.requestId) || '(unknown)';
      this._pushLog(this.networkFailures, { req, status: 0, error: params?.errorText || 'ERR_FAILED' });
    }
  }

  _pushLog(arr, item) {
    arr.push(item);
    if (arr.length > MAX_LOGS) arr.shift();
  }

  checkUrlSafety(url) {
    return evaluateUrlPolicy(
      url,
      {
        domainPolicy: 'allow-all-except-blocked',
        domainBlocklist: this.domainBlocklist
      },
      this.sessionApprovedHosts
    );
  }

  checkActionRisk(toolName, args, meta) {
    return classifyActionRisk(toolName, args, meta, {
      confirmHighRisk: this.confirmHighRisk
    });
  }

  async _evalInPage(expression) {
    if (!this.conn || this.conn.closed) {
      await this.ensureBrowser();
    }
    await this.conn.send('Runtime.evaluate', { expression: INJECTED_PAGE_BOOTSTRAP_SOURCE }).catch(() => {});
    const res = await this.conn.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || '页面执行报错');
    }
    return res?.result?.value;
  }

  async setRunningVisual(active) {
    if (!this.conn || this.conn.closed || this.handoffMode) return;
    await this.conn
      .send('Runtime.evaluate', {
        expression: `window.__dshPageAgent?.setOverlayState(${JSON.stringify(active ? 'running' : 'connected')}, "")`
      })
      .catch(() => {});
  }

  /**
   * Capture screenshot bytes for AI model (while keeping `liveFrameBase64` unmarked for the human sidebar!).
   */
  async captureModelScreenshotBytes({ clearAfter = true } = {}) {
    if (!this.conn || this.conn.closed) return null;
    try {
      await this.conn.send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.hideHud()' }).catch(() => {});
      await sleep(20);
      const shot = await this.conn.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 76,
        optimizeForSpeed: true
      });
      if (clearAfter && !this.persistMarks) {
        await this.conn.send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.clearMarks()' }).catch(() => {});
      }
      await this.conn.send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.restoreHud()' }).catch(() => {});
      if (!shot?.data) return null;

      // Refresh clean unmarked frame for human sidebar if marks were just cleared
      if (clearAfter && !this.persistMarks) {
        void this._refreshCleanLiveFrame();
      } else {
        this.liveFrameBase64 = shot.data;
        this.frameSeq += 1;
      }

      return new Uint8Array(Buffer.from(shot.data, 'base64'));
    } catch {
      await this.conn?.send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.restoreHud()' }).catch(() => {});
      return null;
    }
  }

  /**
   * Forward real-time interactive mouse/wheel/keyboard input from the Right-Sidebar viewport to Chrome!
   */
  async dispatchUserInteraction(payload = {}) {
    if (!this.conn || this.conn.closed) return;

    const x = Math.round(Math.max(0, Math.min(1, Number(payload.normX ?? 0.5))) * (this.viewportWidth || 1280));
    const y = Math.round(Math.max(0, Math.min(1, Number(payload.normY ?? 0.5))) * (this.viewportHeight || 820));

    switch (payload.kind) {
      case 'click':
      case 'dblclick': {
        const count = payload.kind === 'dblclick' ? 2 : 1;
        await this.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
        for (let i = 1; i <= count; i++) {
          await this.conn.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x,
            y,
            button: 'left',
            buttons: 1,
            clickCount: i
          });
          await this.conn.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x,
            y,
            button: 'left',
            buttons: 0,
            clickCount: i
          });
        }
        setTimeout(() => void this._refreshCleanLiveFrame(), 120);
        break;
      }

      case 'wheel': {
        await this.conn.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x,
          y,
          deltaX: Number(payload.deltaX || 0),
          deltaY: Number(payload.deltaY || 0)
        });
        setTimeout(() => void this._refreshCleanLiveFrame(), 90);
        break;
      }

      case 'keydown': {
        const key = String(payload.key || '');
        if (!key) return;
        if (key.length === 1 && !payload.ctrlKey && !payload.metaKey && !payload.altKey) {
          await this.conn.send('Input.insertText', { text: key });
        } else {
          const vk = Number(payload.keyCode || 0);
          await this.conn.send('Input.dispatchKeyEvent', {
            type: key === 'Enter' ? 'keyDown' : 'rawKeyDown',
            key,
            code: String(payload.code || key),
            windowsVirtualKeyCode: vk,
            nativeVirtualKeyCode: vk,
            ...(key === 'Enter' ? { text: '\r' } : {})
          });
          await this.conn.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key,
            code: String(payload.code || key),
            windowsVirtualKeyCode: vk,
            nativeVirtualKeyCode: vk
          });
        }
        setTimeout(() => void this._refreshCleanLiveFrame(), 80);
        break;
      }

      case 'paste': {
        if (payload.text) {
          await this.conn.send('Input.insertText', { text: String(payload.text) });
          setTimeout(() => void this._refreshCleanLiveFrame(), 80);
        }
        break;
      }
    }
  }

  async navigate(rawUrl, action = 'goto') {
    await this.ensureBrowser();
    await this.setRunningVisual(true);

    if (action === 'back' || action === 'forward') {
      const hist = await this.conn.send('Page.getNavigationHistory');
      const nextIdx = action === 'back' ? hist.currentIndex - 1 : hist.currentIndex + 1;
      if (hist.entries?.[nextIdx]) {
        await this.conn.send('Page.navigateToHistoryEntry', { entryId: hist.entries[nextIdx].id });
      }
    } else if (action === 'reload') {
      await this.conn.send('Page.reload', {});
    } else {
      let url = String(rawUrl || '').trim();
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
        // Support typing search terms or bare domain into Omnibox
        if (url.includes(' ') || (!url.includes('.') && !url.startsWith('localhost'))) {
          url = `https://www.bing.com/search?q=${encodeURIComponent(url)}`;
        } else {
          url = url.startsWith('localhost') || url.startsWith('127.0.0.1') ? `http://${url}` : `https://${url}`;
        }
      }
      this.currentUrl = url;
      await this.conn.send('Page.navigate', { url });
    }

    await sleep(600);
    await this.setRunningVisual(false);
    await this._refreshCleanLiveFrame();
    return this.observe({ includeText: true });
  }

  async observe({ includeText = true, focusSelector = '', forHumanOnly = false } = {}) {
    await this.ensureBrowser();
    if (forHumanOnly) {
      await this._evalInPage(
        `window.__dshPageAgent.observe(${JSON.stringify({
          includeText: false,
          renderMarks: this.persistMarks
        })})`
      ).catch(() => {});
      await this._refreshCleanLiveFrame();
      return { url: this.currentUrl, title: this.currentTitle, marks: [], formattedText: '' };
    }

    await this.setRunningVisual(true);
    const data = await this._evalInPage(
      `window.__dshPageAgent.observe(${JSON.stringify({
        includeText,
        focusSelector,
        renderMarks: this.showSetOfMarks
      })})`
    );
    this.lastObservation = data;
    if (data?.url) this.currentUrl = data.url;
    if (data?.title) this.currentTitle = data.title;
    if (data?.viewportWidth) this.viewportWidth = data.viewportWidth;
    if (data?.viewportHeight) this.viewportHeight = data.viewportHeight;

    const screenshotBytes = await this.captureModelScreenshotBytes({ clearAfter: true });
    await this.setRunningVisual(false);

    return {
      ...data,
      screenshotBytes
    };
  }

  resolveCachedMeta(ref) {
    if (!this.lastObservation?.marks) return null;
    return this.lastObservation.marks.find((m) => Number(m.ref) === Number(ref)) || null;
  }

  async click({ ref, x, y, doubleClick = false, reason = '' }) {
    await this.ensureBrowser();
    await this.setRunningVisual(true);

    let cx = x;
    let cy = y;
    if (ref != null) {
      const resolved = await this._evalInPage(`window.__dshPageAgent.resolveRef(${Number(ref)})`);
      if (resolved?.error) {
        await this.setRunningVisual(false);
        throw new Error(resolved.error);
      }
      cx = resolved.x;
      cy = resolved.y;
    }

    if (typeof cx !== 'number' || typeof cy !== 'number') {
      await this.setRunningVisual(false);
      throw new Error('请提供有效的元素编号 ref 或坐标 (x, y)。');
    }

    await this._evalInPage(`window.__dshPageAgent.moveCursor(${cx}, ${cy}, ${JSON.stringify(reason)}, true)`).catch(
      () => {}
    );
    await sleep(160);

    const clickCount = doubleClick ? 2 : 1;
    await this.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none' });
    for (let i = 1; i <= clickCount; i++) {
      await this.conn.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: cx,
        y: cy,
        button: 'left',
        buttons: 1,
        clickCount: i
      });
      await this.conn.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: cx,
        y: cy,
        button: 'left',
        buttons: 0,
        clickCount: i
      });
    }

    await sleep(420);
    const obs = await this.observe({ includeText: false });
    return {
      actionSummary: `已点击 ${ref != null ? `[${ref}] ` : ''}(${cx}, ${cy})`,
      ...obs
    };
  }

  async type({ ref, text, clearFirst = true, pressEnter = false }) {
    await this.ensureBrowser();
    await this.setRunningVisual(true);

    const domRes = await this._evalInPage(
      `window.__dshPageAgent.setValueControlled(${Number(ref)}, ${JSON.stringify(String(text ?? ''))}, ${Boolean(clearFirst)})`
    );
    if (domRes?.error) {
      await this.setRunningVisual(false);
      throw new Error(domRes.error);
    }

    if (typeof domRes?.x === 'number') {
      await this._evalInPage(`window.__dshPageAgent.moveCursor(${domRes.x}, ${domRes.y}, "", false)`).catch(() => {});
    }

    if (domRes?.useCdpInsert) {
      if (typeof domRes.x === 'number') {
        await this.conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: domRes.x, y: domRes.y, button: 'left', buttons: 1, clickCount: 1 });
        await this.conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: domRes.x, y: domRes.y, button: 'left', buttons: 0, clickCount: 1 });
      }
      await this.conn.send('Input.insertText', { text: String(text ?? '') });
    }

    if (pressEnter) {
      await this.pressKey({ key: 'Enter' });
      await sleep(420);
      const obs = await this.observe({ includeText: false });
      return {
        actionSummary: `已在 [${ref}] 输入文本并按下 Enter`,
        ...obs
      };
    }

    const screenshotBytes = await this.captureModelScreenshotBytes({ clearAfter: true });
    await this.setRunningVisual(false);
    await this._refreshCleanLiveFrame();
    return {
      actionSummary: `已在 [${ref}] 输入 ${String(text ?? '').length} 个字符`,
      formattedText: `已在元素 [${ref}] 填入内容。`,
      screenshotBytes
    };
  }

  async pressKey({ key, ref }) {
    await this.ensureBrowser();
    if (ref != null) {
      const resolved = await this._evalInPage(`window.__dshPageAgent.resolveRef(${Number(ref)})`);
      if (!resolved?.error && typeof resolved?.x === 'number') {
        await this.conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: resolved.x, y: resolved.y, button: 'left', buttons: 1, clickCount: 1 });
        await this.conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: resolved.x, y: resolved.y, button: 'left', buttons: 0, clickCount: 1 });
      }
    }

    const keyMap = {
      Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
      Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
      Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
      Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
      ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
      ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
      PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
      PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 }
    };
    const def = keyMap[key] || {
      key,
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
      text: key.length === 1 ? key : undefined
    };

    await this.conn.send('Input.dispatchKeyEvent', { type: def.text ? 'keyDown' : 'rawKeyDown', ...def });
    await this.conn.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.windowsVirtualKeyCode
    });

    await sleep(280);
    return this.observe({ includeText: false });
  }

  async scroll({ direction = 'down', amount, ref }) {
    await this.ensureBrowser();
    await this._evalInPage(
      `window.__dshPageAgent.scrollPage(${JSON.stringify(direction)}, ${Number(amount) || 0}, ${ref != null ? Number(ref) : 'null'})`
    );
    await sleep(320);
    return this.observe({ includeText: true });
  }

  async select({ ref, value }) {
    await this.ensureBrowser();
    const res = await this._evalInPage(
      `window.__dshPageAgent.selectOption(${Number(ref)}, ${JSON.stringify(String(value ?? ''))})`
    );
    if (res?.error) throw new Error(res.error);
    const obs = await this.observe({ includeText: false });
    return {
      actionSummary: `已在下拉框 [${ref}] 选择 "${res.label || value}"`,
      ...obs
    };
  }

  async hover({ ref }) {
    await this.ensureBrowser();
    const resolved = await this._evalInPage(`window.__dshPageAgent.resolveRef(${Number(ref)})`);
    if (resolved?.error) throw new Error(resolved.error);
    await this.conn.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: resolved.x,
      y: resolved.y,
      button: 'none'
    });
    await sleep(250);
    return this.observe({ includeText: false });
  }

  async switchTab(targetId) {
    const tabs = await this.listTabs();
    const found = tabs.find((t) => t.id === targetId);
    if (!found) throw new Error(`未找到标签页 id=${targetId}`);
    await fetch(`http://127.0.0.1:${this.cdpPort}/json/activate/${targetId}`).catch(() => {});
    await this._attachToTarget(found);
    return this.getStatus();
  }

  async openTab(url) {
    await this.ensureBrowser();
    const targetUrl = url && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? `https://${url}` : (url || 'https://www.deepseek.com');
    const resp = await fetch(
      `http://127.0.0.1:${this.cdpPort}/json/new?${encodeURIComponent(targetUrl)}`,
      { method: 'PUT' }
    ).catch(() => fetch(`http://127.0.0.1:${this.cdpPort}/json/new?${encodeURIComponent(targetUrl)}`));
    if (!resp?.ok) throw new Error('新建标签页失败');
    const created = await resp.json();
    await sleep(400);
    await this._attachToTarget(created);
    return this.getStatus();
  }

  async closeTab(targetId) {
    const id = targetId || this.activeTargetId;
    if (!id) throw new Error('无活动标签页');
    if (this.conn && id === this.activeTargetId) {
      this.conn.close();
      this.conn = null;
      this.activeTargetId = null;
    }
    await fetch(`http://127.0.0.1:${this.cdpPort}/json/close/${id}`).catch(() => {});
    await sleep(180);
    const tabs = await this.listTabs();
    if (tabs[0]) {
      await this._attachToTarget(tabs[0]);
    }
    return tabs;
  }

  async startHandoff(prompt, { wait = false, signal } = {}) {
    await this.ensureBrowser();
    this.handoffMode = true;
    this.handoffPrompt = prompt || '';

    await this.conn
      ?.send('Runtime.evaluate', {
        expression: `window.__dshPageAgent?.setOverlayState("handoff", ${JSON.stringify(this.handoffPrompt)})`
      })
      .catch(() => {});

    if (!wait) {
      return { resumed: false, note: '已进入手动操作状态' };
    }

    return new Promise((resolve, reject) => {
      const onResume = (res) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(res);
      };
      const onAbort = () => {
        this.handoffWaiters = this.handoffWaiters.filter((w) => w !== onResume);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.handoffWaiters.push(onResume);
    });
  }

  async resolveHandoff(note = '') {
    this.handoffMode = false;
    this.handoffPrompt = '';
    await this.conn
      ?.send('Runtime.evaluate', {
        expression: 'window.__dshPageAgent?.setOverlayState("connected", "")'
      })
      .catch(() => {});

    const waiters = [...this.handoffWaiters];
    this.handoffWaiters = [];
    for (const w of waiters) {
      w({ resumed: true, note: note || '已完成手动操作并继续。' });
    }
  }

  getDiagnostics() {
    return {
      cdpPort: this.cdpPort,
      connected: Boolean(this.conn && !this.conn.closed),
      consoleLogs: [...this.consoleLogs],
      networkFailures: [...this.networkFailures]
    };
  }

  getFrameSnapshot(sinceSeq = 0) {
    const alive = Boolean(this.conn && !this.conn.closed && this.cdpPort > 0);
    if (!alive) {
      return { alive: false, seq: 0 };
    }
    if (sinceSeq === this.frameSeq && this.liveFrameBase64) {
      return {
        alive: true,
        unchanged: true,
        seq: this.frameSeq,
        url: this.currentUrl,
        title: this.currentTitle,
        handoffMode: this.handoffMode
      };
    }
    return {
      alive: true,
      unchanged: false,
      seq: this.frameSeq,
      dataUrl: this.liveFrameBase64 ? `data:image/jpeg;base64,${this.liveFrameBase64}` : null,
      viewportWidth: this.viewportWidth,
      viewportHeight: this.viewportHeight,
      url: this.currentUrl,
      title: this.currentTitle,
      handoffMode: this.handoffMode
    };
  }

  async getStatus() {
    const alive = await this.isCdpAlive();
    const tabs = alive ? await this.listTabs() : [];
    const currentTab = tabs.find((t) => t.id === this.activeTargetId) || tabs[0] || null;
    if (currentTab) {
      this.currentUrl = currentTab.url || this.currentUrl;
      this.currentTitle = currentTab.title || this.currentTitle;
    }
    return {
      alive,
      cdpPort: alive ? this.cdpPort : 0,
      browserLabel: this.browserLabel || (alive ? `:${this.cdpPort}` : ''),
      activeTargetId: currentTab?.id || null,
      currentUrl: currentTab?.url || '',
      currentTitle: currentTab?.title || '',
      handoffMode: this.handoffMode,
      handoffPrompt: this.handoffPrompt,
      persistMarks: this.persistMarks,
      confirmHighRisk: this.confirmHighRisk,
      seq: this.frameSeq,
      lastScreenshotDataUrl: this.liveFrameBase64 ? `data:image/jpeg;base64,${this.liveFrameBase64}` : null,
      tabs,
      availableBrowsers: this.getAvailableBrowsers()
    };
  }

  async dispose(killBrowser = false) {
    if (this.conn) {
      await this.conn.send('Page.stopScreencast').catch(() => {});
      await this.conn
        .send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.setOverlayState("idle", "")' })
        .catch(() => {});
      this.conn.close();
      this.conn = null;
    }
    if (killBrowser && this.browserProcess && !this.browserProcess.killed) {
      try {
        this.browserProcess.kill();
      } catch {}
      this.browserProcess = null;
    }
    this.cdpPort = 0;
    this.activeTargetId = null;
    this.liveFrameBase64 = null;
  }
}


// --- dsh-plugin/host-entry.js ---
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
const name = 'dsh-browser-harness';
const inject = ['tools', 'systemPrompt'];
const Config = z.object({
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
function apply(ctx, config) {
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


export { Config, apply, inject, name };
