/**
 * Mac-Style Floating Spotlight Command Bar (Shadow-DOM isolated).
 *
 * Summoned via `Alt+K` / `Cmd+Shift+K` (or in-page `Cmd/Ctrl+K` when not focused in a text input).
 * Allows launching DeepSeek Browser Harness tasks, selecting presets, or jumping to the Side Panel.
 */

import { MSG, QUICK_PROMPTS } from '../shared/constants.js';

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

export class MacSpotlight {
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
