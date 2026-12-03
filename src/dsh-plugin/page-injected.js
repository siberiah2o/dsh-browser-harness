/**
 * Minimal, understated page helper injected into controlled Chrome/Edge tabs via CDP.
 *
 * Design principles:
 * - Zero visual clutter during normal browsing (no permanent Set-of-Marks boxes, no marketing banners, no emojis).
 * - Set-of-Marks `[ref]` badges render ONLY transiently (~35ms) while capturing an AI model observation screenshot,
 *   unless the user explicitly enables `persistMarks`.
 * - Subtle 1.5px hairline border only during active tool execution; minimal corner pill only during manual Handoff.
 */

export const INJECTED_PAGE_BOOTSTRAP_SOURCE = `(() => {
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
