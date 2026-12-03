/**
 * Content-side Interactive DOM Scanner, Set-of-Marks (SoM) Indexer, and Realistic Event Actuator.
 *
 * Runs inside the target webpage (Content Script context), skipping `#__dsh_agy_overlay_host__`.
 */

import { OVERLAY_HOST_ID } from '../shared/constants.js';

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

export class DomEngine {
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
