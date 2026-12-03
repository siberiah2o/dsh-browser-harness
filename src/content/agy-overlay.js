/**
 * AGY-Style Visual Takeover Overlay (Shadow-DOM isolated).
 *
 * Renders:
 * 1. Breathing viewport halo border (Cyan-Blue running, Amber takeover/approval, Emerald completed)
 * 2. Smooth animated AI cursor + action tag + click ripple wave
 * 3. Crisp Set-of-Marks `[ref]` numbered badges for both user clarity & `deepseek-flash` Vision
 * 4. Floating macOS-inspired bottom HUD pill (Pause / Take Over / Resume / Stop / Inline Approval)
 */

import { MSG, OVERLAY_HOST_ID, RUN_STATUS } from '../shared/constants.js';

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

export class AgyOverlay {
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
