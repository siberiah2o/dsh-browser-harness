window.__ModuleLoader__.load({ id: "dsh-browser-harness", factory: (require) => { var module = { exports: {} }; var exports = module.exports;
"use strict";
/**
 * Browser-side helper functions & strings executed inside `dsh-desktop`'s embedded `<webview>`
 * via `webview.executeJavaScript(...)`.
 *
 * Key design choices:
 * - Zero visual clutter during normal browsing: no permanent `[ref]` boxes or labels over the user's webpage!
 * - Set-of-Marks `[ref]` numbers are drawn onto an offscreen `<canvas>` copy of the screenshot ONLY
 *   for the image sent to DeepSeek (unless the user explicitly toggles `persistMarks` on).
 * - Subtle 1.5px hairline border + minimal cursor dot appear ONLY while DeepSeek is actively running a step.
 */
const WEBVIEW_PAGE_AGENT_BOOTSTRAP = `(() => {
  if (window.__dshWebviewAgent) return true;

  const HOST_ID = '__dsh_wv_overlay__';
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
    }
    * { box-sizing: border-box; }
    .border {
      position: fixed;
      inset: 0;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.24s ease, box-shadow 0.24s ease;
    }
    .border.thinking {
      opacity: 1;
      animation: dshAgyThinkPulse 2.2s ease-in-out infinite;
    }
    .border.acting,
    .border.running {
      opacity: 1;
      box-shadow:
        inset 0 0 0 2px rgba(56, 189, 248, 0.92),
        inset 0 0 28px rgba(59, 130, 246, 0.28),
        inset 0 0 64px rgba(99, 102, 241, 0.14);
    }
    .border.handoff {
      opacity: 1;
      box-shadow:
        inset 0 0 0 2px rgba(245, 158, 11, 0.88),
        inset 0 0 26px rgba(245, 158, 11, 0.2);
    }
    .border.done {
      opacity: 1;
      box-shadow:
        inset 0 0 0 1.5px rgba(34, 197, 94, 0.72),
        inset 0 0 20px rgba(34, 197, 94, 0.15);
    }
    @keyframes dshAgyThinkPulse {
      0%, 100% {
        box-shadow:
          inset 0 0 0 1.5px rgba(96, 165, 250, 0.72),
          inset 0 0 22px rgba(59, 130, 246, 0.2),
          inset 0 0 48px rgba(99, 102, 241, 0.1);
      }
      50% {
        box-shadow:
          inset 0 0 0 2.5px rgba(99, 102, 241, 0.92),
          inset 0 0 34px rgba(59, 130, 246, 0.34),
          inset 0 0 72px rgba(129, 140, 248, 0.2);
      }
    }
    .marks { position: fixed; inset: 0; pointer-events: none; }
    .mark-box {
      position: fixed;
      border: 1px solid rgba(37, 99, 235, 0.55);
      border-radius: 3px;
    }
    .mark-tag {
      position: fixed;
      min-width: 15px;
      height: 14px;
      padding: 0 3.5px;
      border-radius: 3px;
      background: #18181b;
      color: #fafafa;
      font-family: -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      font-size: 9.5px;
      font-weight: 600;
      line-height: 14px;
      text-align: center;
      box-shadow: 0 1px 2px rgba(0,0,0,0.3);
    }
    .spotlight {
      position: fixed;
      left: 0;
      top: 0;
      width: 0;
      height: 0;
      border-radius: 7px;
      border: 1.5px solid rgba(59, 130, 246, 0.92);
      background: rgba(59, 130, 246, 0.08);
      box-shadow: 0 0 0 4px rgba(59, 130, 246, 0.16), 0 0 18px rgba(59, 130, 246, 0.22);
      opacity: 0;
      pointer-events: none;
      transition: left 0.22s cubic-bezier(0.22, 1, 0.36, 1),
                  top 0.22s cubic-bezier(0.22, 1, 0.36, 1),
                  width 0.22s cubic-bezier(0.22, 1, 0.36, 1),
                  height 0.22s cubic-bezier(0.22, 1, 0.36, 1),
                  opacity 0.2s ease;
    }
    .spotlight.visible { opacity: 1; }
    .cursor {
      position: fixed;
      left: 0;
      top: 0;
      transform: translate3d(50vw, 50vh, 0);
      transition: transform 0.36s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease;
      opacity: 0;
      pointer-events: none;
      display: inline-flex;
      align-items: flex-start;
      gap: 4px;
    }
    .cursor.visible { opacity: 1; }
    .cursor svg { width: 18px; height: 18px; flex: none; filter: drop-shadow(0 2px 5px rgba(0,0,0,0.34)); }
    .cursor-badge {
      margin-top: 12px;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(17, 19, 24, 0.88);
      border: 0.5px solid rgba(255, 255, 255, 0.18);
      color: #f4f4f5;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      font-size: 10.5px;
      font-weight: 500;
      line-height: 15px;
      white-space: nowrap;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.26);
      display: none;
    }
    .cursor-badge.visible { display: inline-block; }
    .ripple {
      position: fixed;
      width: 28px;
      height: 28px;
      margin-left: -14px;
      margin-top: -14px;
      border-radius: 50%;
      border: 1.5px solid rgba(56, 189, 248, 0.85);
      pointer-events: none;
      animation: dshWvRipple 0.48s cubic-bezier(0.16, 1, 0.3, 1) forwards;
    }
    @keyframes dshWvRipple {
      0% { transform: scale(0.28); opacity: 0.95; }
      100% { transform: scale(1.8); opacity: 0; }
    }
    .hud {
      position: fixed;
      left: 50%;
      bottom: 14px;
      transform: translateX(-50%) translateY(10px);
      width: min(440px, calc(100vw - 24px));
      z-index: 2147483647;
      pointer-events: none;
      opacity: 0;
      transition: opacity 0.2s ease, transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    }
    .hud.visible {
      opacity: 1;
      transform: translateX(-50%) translateY(0);
    }
    .hud-shell {
      pointer-events: auto;
      display: flex;
      flex-direction: column;
      border-radius: 18px;
      background: rgba(16, 18, 24, 0.88);
      backdrop-filter: blur(18px) saturate(165%);
      -webkit-backdrop-filter: blur(18px) saturate(165%);
      border: 0.5px solid rgba(255, 255, 255, 0.16);
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.36), inset 0 1px 0 rgba(255, 255, 255, 0.08);
      color: #f4f4f5;
      overflow: hidden;
    }
    .hud-drawer {
      display: none;
      flex-direction: column;
      gap: 7px;
      padding: 10px 13px 8px;
      border-bottom: 0.5px solid rgba(255, 255, 255, 0.1);
      background: rgba(255, 255, 255, 0.02);
    }
    .hud-drawer.open { display: flex; }
    .hud-thought-label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 10.5px;
      font-weight: 500;
      letter-spacing: 0.02em;
      color: rgba(165, 180, 252, 0.92);
    }
    .hud-thought-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #60a5fa;
      box-shadow: 0 0 8px rgba(96, 165, 250, 0.85);
      animation: dshDotPulse 1.3s ease-in-out infinite;
    }
    .hud-thought-dot.idle { animation: none; background: rgba(161, 161, 170, 0.65); box-shadow: none; }
    @keyframes dshDotPulse {
      0%, 100% { transform: scale(0.85); opacity: 0.6; }
      50% { transform: scale(1.15); opacity: 1; }
    }
    .hud-thought-text {
      max-height: 72px;
      overflow-y: auto;
      font-size: 11.5px;
      line-height: 1.5;
      color: rgba(244, 244, 245, 0.86);
      white-space: pre-wrap;
      word-break: break-word;
      scrollbar-width: none;
    }
    .hud-thought-text::-webkit-scrollbar { display: none; }
    .hud-steps {
      display: flex;
      flex-direction: column;
      gap: 3px;
      padding-top: 5px;
      border-top: 0.5px solid rgba(255, 255, 255, 0.08);
    }
    .hud-steps:empty { display: none; padding-top: 0; border-top: 0; }
    .hud-step {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      line-height: 1.4;
      color: rgba(212, 212, 216, 0.84);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .hud-step-mark {
      flex: none;
      width: 12px;
      text-align: center;
      font-size: 10px;
      color: #60a5fa;
    }
    .hud-step.done .hud-step-mark { color: #4ade80; }
    .hud-step-label {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .hud-prompt-row {
      display: none;
      align-items: center;
      gap: 6px;
      padding: 8px 9px;
      border-bottom: 0.5px solid rgba(255, 255, 255, 0.1);
    }
    .hud-prompt-row.open { display: flex; }
    .hud-input {
      flex: 1 1 auto;
      min-width: 0;
      height: 30px;
      padding: 0 10px;
      border-radius: 10px;
      border: 0.5px solid rgba(255, 255, 255, 0.18);
      background: rgba(255, 255, 255, 0.08);
      color: #ffffff;
      font-family: inherit;
      font-size: 12.5px;
      outline: none;
    }
    .hud-input::placeholder { color: rgba(228, 228, 231, 0.48); }
    .hud-input:focus { border-color: rgba(96, 165, 250, 0.85); }
    .hud-bar {
      min-height: 36px;
      padding: 4px 7px 4px 10px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .hud-orb {
      width: 15px;
      height: 15px;
      border-radius: 50%;
      flex: none;
      background: conic-gradient(from 0deg, #60a5fa, #818cf8, #38bdf8, #60a5fa);
      position: relative;
      animation: dshOrbSpin 1.8s linear infinite;
    }
    .hud-orb::after {
      content: '';
      position: absolute;
      inset: 3px;
      border-radius: 50%;
      background: #101218;
    }
    .hud-orb.handoff {
      animation: none;
      background: #f59e0b;
      box-shadow: 0 0 10px rgba(245, 158, 11, 0.65);
    }
    .hud-orb.handoff::after { inset: 4px; background: #fef3c7; }
    .hud-orb.done {
      animation: none;
      background: #22c55e;
      box-shadow: 0 0 8px rgba(34, 197, 94, 0.55);
    }
    .hud-orb.done::after { inset: 4px; background: #dcfce7; }
    .hud-orb.prompt {
      animation: none;
      background: linear-gradient(135deg, #60a5fa, #818cf8);
    }
    .hud-orb.prompt::after { inset: 3.5px; background: #101218; }
    @keyframes dshOrbSpin {
      to { transform: rotate(360deg); }
    }
    .hud-status {
      flex: 1 1 auto;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      line-height: 18px;
    }
    .hud-phase {
      flex: none;
      font-weight: 600;
      color: #ffffff;
    }
    .hud-summary {
      flex: 1 1 auto;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: rgba(228, 228, 231, 0.78);
      font-size: 11.5px;
    }
    .hud-actions {
      flex: none;
      display: flex;
      align-items: center;
      gap: 4px;
    }
    .hud-btn {
      appearance: none;
      border: 0.5px solid rgba(255, 255, 255, 0.16);
      background: rgba(255, 255, 255, 0.08);
      color: #f4f4f5;
      font-family: inherit;
      font-size: 11px;
      font-weight: 500;
      line-height: 18px;
      height: 24px;
      padding: 0 8px;
      border-radius: 999px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      white-space: nowrap;
    }
    .hud-btn:hover { background: rgba(255, 255, 255, 0.16); }
    .hud-btn.primary {
      background: rgba(59, 130, 246, 0.85);
      border-color: rgba(96, 165, 250, 0.8);
      color: #ffffff;
    }
    .hud-btn.primary:hover { background: rgba(59, 130, 246, 1); }
    .hud-btn.amber {
      background: rgba(245, 158, 11, 0.22);
      border-color: rgba(245, 158, 11, 0.55);
      color: #fde68a;
    }
    .hud-btn.amber:hover { background: rgba(245, 158, 11, 0.34); }
  \`;

  let host = null;
  let shadow = null;
  let borderEl = null;
  let marksEl = null;
  let spotlightEl = null;
  let cursorEl = null;
  let cursorBadgeEl = null;
  let hudEl = null;
  let hudDrawerEl = null;
  let hudThoughtDotEl = null;
  let hudThoughtLabelEl = null;
  let hudThoughtTextEl = null;
  let hudStepsEl = null;
  let hudPromptRowEl = null;
  let hudInputEl = null;
  let hudOrbEl = null;
  let hudPhaseEl = null;
  let hudSummaryEl = null;
  let hudToggleBtnEl = null;
  let hudTakeoverBtnEl = null;
  let hudStopBtnEl = null;
  let hudCloseBtnEl = null;
  let cursorTimer = null;
  let spotlightTimer = null;
  let lastX = 120;
  let lastY = 120;
  const uiState = {
    mode: 'idle',
    label: '',
    thought: '',
    steps: [],
    drawerOpen: false,
    drawerAuto: true,
    promptOpen: false
  };
  const refMap = new Map();
  const consoleLogs = [];

  function emitHostAction(payload) {
    try {
      console.debug('__DSH_WV_ACTION__:' + JSON.stringify(payload));
    } catch {}
  }

  // Capture console errors silently for browser_diagnostics
  const origError = console.error;
  console.error = function(...args) {
    try {
      consoleLogs.push({ level: 'error', text: args.map((a) => String(a)).join(' ').slice(0, 350) });
      if (consoleLogs.length > 40) consoleLogs.shift();
    } catch {}
    return origError.apply(this, args);
  };
  window.addEventListener('error', (e) => {
    try {
      consoleLogs.push({ level: 'exception', text: String(e.message || 'Error').slice(0, 350) });
      if (consoleLogs.length > 40) consoleLogs.shift();
    } catch {}
  });
  window.addEventListener('unhandledrejection', (e) => {
    try {
      consoleLogs.push({ level: 'rejection', text: String(e.reason || 'Unhandled rejection').slice(0, 350) });
      if (consoleLogs.length > 40) consoleLogs.shift();
    } catch {}
  });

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
    borderEl = document.createElement('div');
    borderEl.className = 'border';
    marksEl = document.createElement('div');
    marksEl.className = 'marks';
    spotlightEl = document.createElement('div');
    spotlightEl.className = 'spotlight';
    cursorEl = document.createElement('div');
    cursorEl.className = 'cursor';
    cursorEl.innerHTML = \`<svg viewBox="0 0 24 24" fill="none"><path d="M4.5 3.5L19 10.8C19.8 11.2 19.7 12.4 18.8 12.7L12.5 14.5L9.6 20.5C9.2 21.3 8 21.1 7.8 20.2L3.5 4.6C3.3 3.8 3.8 3.2 4.5 3.5Z" fill="#18181b" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/></svg><span class="cursor-badge"></span>\`;
    cursorBadgeEl = cursorEl.querySelector ? cursorEl.querySelector('.cursor-badge') : null;

    hudEl = document.createElement('div');
    hudEl.className = 'hud';
    const hudShell = document.createElement('div');
    hudShell.className = 'hud-shell';

    hudDrawerEl = document.createElement('div');
    hudDrawerEl.className = 'hud-drawer';
    hudThoughtLabelEl = document.createElement('div');
    hudThoughtLabelEl.className = 'hud-thought-label';
    hudThoughtDotEl = document.createElement('span');
    hudThoughtDotEl.className = 'hud-thought-dot';
    const thoughtTitleSpan = document.createElement('span');
    thoughtTitleSpan.textContent = '自动思考';
    hudThoughtLabelEl.append(hudThoughtDotEl, thoughtTitleSpan);

    hudThoughtTextEl = document.createElement('div');
    hudThoughtTextEl.className = 'hud-thought-text';
    hudStepsEl = document.createElement('div');
    hudStepsEl.className = 'hud-steps';
    hudDrawerEl.append(hudThoughtLabelEl, hudThoughtTextEl, hudStepsEl);

    hudPromptRowEl = document.createElement('div');
    hudPromptRowEl.className = 'hud-prompt-row';
    hudInputEl = document.createElement('input');
    hudInputEl.className = 'hud-input';
    hudInputEl.type = 'text';
    hudInputEl.placeholder = '描述希望 DeepSeek 在当前页面执行的任务…';
    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'hud-btn primary';
    runBtn.textContent = '运行';

    const submitPrompt = () => {
      const text = String(hudInputEl.value || '').trim();
      if (!text) return;
      hudInputEl.value = '';
      uiState.promptOpen = false;
      uiState.mode = 'thinking';
      uiState.label = '正在提交任务…';
      uiState.drawerAuto = true;
      renderHud();
      emitHostAction({ action: 'prompt', text });
    };
    runBtn.addEventListener?.('click', submitPrompt);
    hudInputEl.addEventListener?.('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        submitPrompt();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        uiState.promptOpen = false;
        if (uiState.mode === 'prompt') uiState.mode = 'idle';
        renderHud();
        emitHostAction({ action: 'closeHud' });
      }
    });
    hudInputEl.addEventListener?.('keyup', (e) => e.stopPropagation());
    hudInputEl.addEventListener?.('keypress', (e) => e.stopPropagation());
    hudPromptRowEl.append(hudInputEl, runBtn);

    const hudBar = document.createElement('div');
    hudBar.className = 'hud-bar';
    hudOrbEl = document.createElement('span');
    hudOrbEl.className = 'hud-orb';
    const hudStatus = document.createElement('div');
    hudStatus.className = 'hud-status';
    hudPhaseEl = document.createElement('span');
    hudPhaseEl.className = 'hud-phase';
    hudSummaryEl = document.createElement('span');
    hudSummaryEl.className = 'hud-summary';
    hudStatus.append(hudPhaseEl, hudSummaryEl);

    const hudActions = document.createElement('div');
    hudActions.className = 'hud-actions';
    hudToggleBtnEl = document.createElement('button');
    hudToggleBtnEl.type = 'button';
    hudToggleBtnEl.className = 'hud-btn';
    hudToggleBtnEl.textContent = '▾';
    hudToggleBtnEl.title = '展开/收起思考流';
    hudToggleBtnEl.addEventListener?.('click', () => {
      uiState.drawerOpen = !uiState.drawerOpen;
      uiState.drawerAuto = false;
      renderHud();
    });

    hudTakeoverBtnEl = document.createElement('button');
    hudTakeoverBtnEl.type = 'button';
    hudTakeoverBtnEl.className = 'hud-btn';
    hudTakeoverBtnEl.addEventListener?.('click', () => {
      if (uiState.mode === 'handoff') {
        emitHostAction({ action: 'resume' });
      } else {
        emitHostAction({ action: 'takeover' });
      }
    });

    hudStopBtnEl = document.createElement('button');
    hudStopBtnEl.type = 'button';
    hudStopBtnEl.className = 'hud-btn';
    hudStopBtnEl.textContent = '停止';
    hudStopBtnEl.addEventListener?.('click', () => {
      emitHostAction({ action: 'stop' });
    });

    hudCloseBtnEl = document.createElement('button');
    hudCloseBtnEl.type = 'button';
    hudCloseBtnEl.className = 'hud-btn';
    hudCloseBtnEl.textContent = '✕';
    hudCloseBtnEl.addEventListener?.('click', () => {
      uiState.promptOpen = false;
      if (uiState.mode === 'done' || uiState.mode === 'prompt') uiState.mode = 'idle';
      renderHud();
      emitHostAction({ action: 'closeHud' });
    });

    hudActions.append(hudToggleBtnEl, hudTakeoverBtnEl, hudStopBtnEl, hudCloseBtnEl);
    hudBar.append(hudOrbEl, hudStatus, hudActions);
    hudShell.append(hudDrawerEl, hudPromptRowEl, hudBar);
    hudEl.appendChild(hudShell);

    shadow.append(style, borderEl, marksEl, spotlightEl, cursorEl, hudEl);
    root.appendChild(host);
    return true;
  }

  function renderHud() {
    if (!ensureMounted() || !hudEl) return;
    const mode = uiState.mode || 'idle';
    const active = mode === 'thinking' || mode === 'acting' || mode === 'running';
    const hasThought = Boolean(uiState.thought && uiState.thought.trim());
    const hasSteps = Array.isArray(uiState.steps) && uiState.steps.length > 0;
    const visible = mode !== 'idle' || uiState.promptOpen;

    hudEl.className = 'hud' + (visible ? ' visible' : '');
    if (borderEl) {
      borderEl.className = 'border' + (mode !== 'idle' && mode !== 'prompt' ? ' ' + mode : '');
    }

    const showDrawer = Boolean((uiState.drawerAuto ? (active && (hasThought || hasSteps)) : uiState.drawerOpen) && (hasThought || hasSteps));
    if (hudDrawerEl) {
      hudDrawerEl.className = 'hud-drawer' + (showDrawer ? ' open' : '');
    }
    if (hudThoughtDotEl) {
      hudThoughtDotEl.className = 'hud-thought-dot' + (active ? '' : ' idle');
    }
    if (hudThoughtTextEl) {
      const txt = (uiState.thought || '').trim();
      hudThoughtTextEl.textContent = txt || (active ? '正在分析当前网页结构与上下文…' : '');
      hudThoughtTextEl.scrollTop = hudThoughtTextEl.scrollHeight || 0;
    }
    if (hudStepsEl) {
      hudStepsEl.textContent = '';
      const recent = (uiState.steps || []).slice(-4);
      for (const s of recent) {
        const row = document.createElement('div');
        row.className = 'hud-step' + (s.status === 'done' ? ' done' : '');
        const mark = document.createElement('span');
        mark.className = 'hud-step-mark';
        mark.textContent = s.status === 'done' ? '✓' : '●';
        const lbl = document.createElement('span');
        lbl.className = 'hud-step-label';
        lbl.textContent = s.label || '';
        row.append(mark, lbl);
        hudStepsEl.appendChild(row);
      }
    }

    if (hudPromptRowEl) {
      hudPromptRowEl.className = 'hud-prompt-row' + (uiState.promptOpen ? ' open' : '');
    }
    if (hudOrbEl) {
      hudOrbEl.className = 'hud-orb' + (mode === 'handoff' ? ' handoff' : mode === 'done' ? ' done' : mode === 'prompt' || uiState.promptOpen && !active ? ' prompt' : '');
    }

    if (hudPhaseEl) {
      hudPhaseEl.textContent =
        mode === 'handoff' ? '人工接管' :
        mode === 'done' ? '已完成' :
        mode === 'acting' || mode === 'running' ? '自动操作' :
        mode === 'thinking' ? '自动思考' :
        uiState.promptOpen ? 'AGY 助手' : '';
    }
    if (hudSummaryEl) {
      const fallbackText =
        mode === 'handoff' ? '请在页面内完成操作后交回 AI' :
        mode === 'done' ? '本次网页任务已执行完成' :
        mode === 'thinking' ? '正在规划下一步网页操作…' :
        uiState.promptOpen ? '输入指令让 DeepSeek 自动操控此页面' : '';
      hudSummaryEl.textContent = uiState.label || fallbackText;
    }

    if (hudToggleBtnEl) {
      hudToggleBtnEl.style.display = (hasThought || hasSteps) ? 'inline-flex' : 'none';
      hudToggleBtnEl.textContent = showDrawer ? '▾' : '▴';
    }
    if (hudTakeoverBtnEl) {
      if (active || mode === 'handoff') {
        hudTakeoverBtnEl.style.display = 'inline-flex';
        hudTakeoverBtnEl.textContent = mode === 'handoff' ? '交回 AI 继续' : '接管';
        hudTakeoverBtnEl.className = 'hud-btn' + (mode === 'handoff' ? ' amber' : '');
      } else {
        hudTakeoverBtnEl.style.display = 'none';
      }
    }
    if (hudStopBtnEl) {
      hudStopBtnEl.style.display = active ? 'inline-flex' : 'none';
    }
    if (hudCloseBtnEl) {
      hudCloseBtnEl.style.display = (!active && mode !== 'handoff' && visible) ? 'inline-flex' : 'none';
    }
  }

  function setState(mode) {
    ensureMounted();
    if (mode === 'idle' || mode === 'running' || mode === 'thinking' || mode === 'acting' || mode === 'handoff' || mode === 'done') {
      uiState.mode = mode === 'running' ? 'acting' : mode;
    }
    if (uiState.mode !== 'acting' && uiState.mode !== 'thinking' && cursorEl) {
      cursorEl.classList.remove('visible');
    }
    renderHud();
  }

  function setTelemetry(patch = {}) {
    ensureMounted();
    if (typeof patch.mode === 'string') uiState.mode = patch.mode;
    if (typeof patch.label === 'string') uiState.label = patch.label;
    if (typeof patch.thought === 'string') uiState.thought = patch.thought;
    if (Array.isArray(patch.steps)) uiState.steps = patch.steps;
    if (typeof patch.openDrawer === 'boolean') {
      uiState.drawerOpen = patch.openDrawer;
      uiState.drawerAuto = false;
    }
    if (typeof patch.resetDrawerAuto === 'boolean' && patch.resetDrawerAuto) {
      uiState.drawerAuto = true;
    }
    if (typeof patch.openPrompt === 'boolean') {
      uiState.promptOpen = patch.openPrompt;
      if (patch.openPrompt && uiState.mode === 'idle') {
        uiState.mode = 'prompt';
      } else if (!patch.openPrompt && uiState.mode === 'prompt') {
        uiState.mode = 'idle';
      }
    }
    renderHud();
    if (patch.openPrompt && hudInputEl && typeof hudInputEl.focus === 'function') {
      setTimeout(() => { try { hudInputEl.focus(); } catch {} }, 40);
    }
  }

  function highlightTarget(rect, durationMs = 1200) {
    if (!ensureMounted() || !spotlightEl || !rect) return;
    const pad = 3;
    spotlightEl.style.left = Math.max(1, Math.round(rect.x - pad)) + 'px';
    spotlightEl.style.top = Math.max(1, Math.round(rect.y - pad)) + 'px';
    spotlightEl.style.width = Math.max(12, Math.round(rect.width + pad * 2)) + 'px';
    spotlightEl.style.height = Math.max(12, Math.round(rect.height + pad * 2)) + 'px';
    spotlightEl.classList.add('visible');
    clearTimeout(spotlightTimer);
    spotlightTimer = setTimeout(() => {
      spotlightEl?.classList.remove('visible');
    }, durationMs);
  }

  function clearSpotlight() {
    clearTimeout(spotlightTimer);
    spotlightEl?.classList.remove('visible');
  }

  function showCursor(x, y, ripple, badgeText, targetRect) {
    if (!ensureMounted()) return;
    lastX = Math.round(x);
    lastY = Math.round(y);
    cursorEl.classList.add('visible');
    cursorEl.style.transform = 'translate3d(' + lastX + 'px,' + lastY + 'px,0)';
    if (cursorBadgeEl) {
      if (badgeText) {
        cursorBadgeEl.textContent = String(badgeText);
        cursorBadgeEl.classList.add('visible');
      } else {
        cursorBadgeEl.classList.remove('visible');
      }
    }
    if (targetRect) {
      highlightTarget(targetRect, 1250);
    }
    if (ripple) {
      const r = document.createElement('div');
      r.className = 'ripple';
      r.style.left = lastX + 'px';
      r.style.top = lastY + 'px';
      shadow.appendChild(r);
      setTimeout(() => r.remove(), 480);
    }
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => {
      cursorEl?.classList.remove('visible');
    }, 1500);
  }

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && String(e.key || '').toLowerCase() === 'k') {
      e.preventDefault();
      e.stopPropagation();
      setTelemetry({ openPrompt: !uiState.promptOpen });
    }
  }, true);

  function clearMarks() {
    if (marksEl) marksEl.textContent = '';
  }

  function renderMarks(marks) {
    ensureMounted();
    if (!marksEl) return;
    marksEl.textContent = '';
    const vw = window.innerWidth || 600;
    const frag = document.createDocumentFragment();
    for (const m of marks) {
      const b = document.createElement('div');
      b.className = 'mark-box';
      b.style.left = m.rect.x + 'px';
      b.style.top = m.rect.y + 'px';
      b.style.width = m.rect.width + 'px';
      b.style.height = m.rect.height + 'px';
      const t = document.createElement('div');
      t.className = 'mark-tag';
      t.textContent = String(m.ref);
      t.style.left = Math.max(2, Math.min(vw - 22, m.rect.x)) + 'px';
      t.style.top = Math.max(2, m.rect.y - 14) + 'px';
      frag.append(b, t);
    }
    marksEl.appendChild(frag);
  }

  function isInteractive(el) {
    const tag = el.tagName;
    if (tag === 'INPUT' && el.type === 'hidden') return false;
    if (INTERACTIVE_TAGS.has(tag)) {
      if (tag === 'A' && !el.hasAttribute('href') && !el.getAttribute('role') && !el.hasAttribute('onclick')) {
        // check cursor below
      } else {
        return true;
      }
    }
    const role = (el.getAttribute('role') || '').toLowerCase().trim();
    if (role && INTERACTIVE_ROLES.has(role)) return true;
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') return true;
    if (el.hasAttribute('onclick')) return true;
    const st = window.getComputedStyle(el);
    if (st.cursor === 'pointer') {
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

    if (opts.showOverlayMarks) {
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
      return { error: '找不到元素 [' + ref + ']（请先调用 browser_observe 刷新）' };
    }
    const el = entry.el;
    const r = el.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    if (r.top < 0 || r.bottom > vh) {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    }
    const nr = el.getBoundingClientRect();
    return {
      meta: entry.meta,
      x: Math.round(nr.left + nr.width / 2),
      y: Math.round(nr.top + nr.height / 2),
      rect: {
        x: Math.round(nr.left),
        y: Math.round(nr.top),
        width: Math.round(nr.width),
        height: Math.round(nr.height)
      }
    };
  }

  function clickRef(ref) {
    const resolved = resolveRef(ref);
    if (resolved.error) return resolved;
    const entry = refMap.get(Number(ref));
    const el = entry.el;
    const cx = resolved.x, cy = resolved.y;
    const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: cx, clientY: cy, button: 0, buttons: 1 };
    el.dispatchEvent(new PointerEvent('pointerdown', init));
    el.dispatchEvent(new MouseEvent('mousedown', init));
    if (typeof el.focus === 'function') el.focus({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
    if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0, detail: 1 }));
    return { ok: true, x: cx, y: cy, rect: resolved.rect, meta: resolved.meta };
  }

  function typeRef(ref, text, clearFirst) {
    const resolved = resolveRef(ref);
    if (resolved.error) return resolved;
    const el = refMap.get(Number(ref)).el;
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
      return { ok: true, x: resolved.x, y: resolved.y, rect: resolved.rect, meta: resolved.meta };
    }
    if (el.isContentEditable || el.getAttribute('contenteditable') === 'true') {
      if (clearFirst) el.textContent = '';
      const ok = typeof document.execCommand === 'function' && document.execCommand('insertText', false, String(text ?? ''));
      if (!ok) {
        el.textContent = clearFirst ? String(text ?? '') : String(el.textContent || '') + String(text ?? '');
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: String(text ?? '') }));
      }
      return { ok: true, x: resolved.x, y: resolved.y, rect: resolved.rect, meta: resolved.meta, needsInsertText: !ok };
    }
    return { ok: false, x: resolved.x, y: resolved.y, rect: resolved.rect, meta: resolved.meta, needsInsertText: true };
  }

  function pressKey(key, ref) {
    let target = document.activeElement || document.body;
    if (ref != null) {
      const r = resolveRef(ref);
      if (r.error) return r;
      target = refMap.get(Number(ref)).el;
      target.focus({ preventScroll: true });
    }
    const init = { key, code: key, bubbles: true, cancelable: true, composed: true };
    target.dispatchEvent(new KeyboardEvent('keydown', init));
    target.dispatchEvent(new KeyboardEvent('keypress', init));
    target.dispatchEvent(new KeyboardEvent('keyup', init));
    if (key === 'Enter') {
      const form = target.closest && target.closest('form');
      if (form && typeof form.requestSubmit === 'function') {
        try { form.requestSubmit(); } catch {}
      }
    }
    return { ok: true };
  }

  function selectOption(ref, value) {
    const resolved = resolveRef(ref);
    if (resolved.error) return resolved;
    const el = refMap.get(Number(ref)).el;
    if (el.tagName.toLowerCase() !== 'select') {
      return { error: '元素 [' + ref + '] 不是原生 <select> 下拉框' };
    }
    const wanted = String(value ?? '').trim();
    const opts = Array.from(el.options);
    const match = opts.find((o) => o.value === wanted)
      || opts.find((o) => o.text.trim() === wanted)
      || opts.find((o) => o.text.trim().toLowerCase().includes(wanted.toLowerCase()));
    if (!match) return { error: '未找到选项 "' + wanted + '"' };
    el.value = match.value;
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return { ok: true, label: match.text.trim() };
  }

  function scrollPage(direction, amount, ref) {
    const vh = window.innerHeight || 700;
    const dist = Number(amount) > 0 ? Number(amount) : Math.round(vh * 0.72);
    let container = null;
    if (ref != null) {
      const entry = refMap.get(Number(ref));
      if (entry?.el) {
        let cur = entry.el;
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
    if (direction === 'top') target.scrollTo({ top: 0, behavior: 'smooth' });
    else if (direction === 'bottom') {
      const maxH = container ? container.scrollHeight : Math.max(document.body?.scrollHeight || 0, document.documentElement?.scrollHeight || 0);
      target.scrollTo({ top: maxH, behavior: 'smooth' });
    } else {
      target.scrollBy({ top: direction === 'up' ? -dist : dist, behavior: 'smooth' });
    }
    return { ok: true };
  }

  function hoverRef(ref) {
    const resolved = resolveRef(ref);
    if (resolved.error) return resolved;
    const el = refMap.get(Number(ref)).el;
    const init = { bubbles: true, cancelable: true, composed: true, view: window, clientX: resolved.x, clientY: resolved.y };
    el.dispatchEvent(new PointerEvent('pointerenter', init));
    el.dispatchEvent(new MouseEvent('mouseenter', init));
    el.dispatchEvent(new PointerEvent('pointerover', init));
    el.dispatchEvent(new MouseEvent('mouseover', init));
    return { ok: true, x: resolved.x, y: resolved.y, rect: resolved.rect };
  }

  function getDiagnostics() {
    return { consoleLogs: [...consoleLogs] };
  }

  window.__dshWebviewAgent = {
    setState,
    setTelemetry,
    highlightTarget,
    clearSpotlight,
    showCursor,
    clearMarks,
    renderMarks,
    observe,
    resolveRef,
    clickRef,
    typeRef,
    pressKey,
    selectOption,
    scrollPage,
    hoverRef,
    getDiagnostics
  };

  return true;
})();`;


/**
 * `dsh-browser-harness` — Native Right-Sidebar Browser (`lib/client.js`).
 *
 * Uses `dsh-desktop`'s native Electron `<webview>` lease API (`window.dshDesktop.browser`)
 * when running inside DeepSeek Harness Desktop, giving:
 * - Zero external browser popups — runs 100% embedded inside the Right Sidebar
 * - 1:1 native pixel resolution & resizing with the sidebar pane
 * - 100% native mouse, hover, scrollbar, Chinese IME, selection, and copy/paste
 * - Offscreen `<canvas>` Set-of-Marks annotation so the user's live page stays clean & uncluttered
 */

const React = require('react');
const h = React.createElement;
let UI = null;
try {
  UI = require('@deepseek-ai/dsh-client-ui-primitives');
} catch {}

const NS = 'dshBrowserHarness';
const TAB_ID = 'dsh-browser-harness';
const TAB_KIND = 'browser';
const API_BASE = '/api/dsh-browser-harness';

const zh = {
  'type.label': '浏览器',
  'guide.title': '浏览器',
  'guide.description': '在侧边栏浏览网页并由智能体协同操控',
  'header.open': '浏览器',
  'toolbar.back': '后退',
  'toolbar.forward': '前进',
  'toolbar.reload': '刷新',
  'toolbar.urlPlaceholder': '输入网址…',
  'toolbar.go': '前往',
  'toolbar.external': '在外部浏览器打开',
  'toolbar.agy': '页面内 AGY 思考与操作浮窗 (Ctrl+Shift+K)',
  'toolbar.more': '智能体控制与设置',
  'empty.start': '输入网址并在当前右侧边栏打开',
  'handoff.active': '手动接管中，完成后可恢复智能体自动执行',
  'handoff.resume': '恢复自动',
  'menu.section': '智能体协同',
  'menu.takeover': '手动接管控制',
  'menu.resume': '恢复智能体继续',
  'menu.marks': '页面叠加元素编号',
  'menu.guard': '高风险操作保护',
  'load.failed': '页面加载失败'
};

const en = {
  'type.label': 'Browser',
  'guide.title': 'Browser',
  'guide.description': 'Browse and automate web pages in the right sidebar',
  'header.open': 'Browser',
  'toolbar.back': 'Back',
  'toolbar.forward': 'Forward',
  'toolbar.reload': 'Reload',
  'toolbar.urlPlaceholder': 'Enter URL…',
  'toolbar.go': 'Go',
  'toolbar.external': 'Open in browser',
  'toolbar.agy': 'In-page AGY thought & command bar (Ctrl+Shift+K)',
  'toolbar.more': 'Agent controls',
  'empty.start': 'Enter a URL to open in this sidebar',
  'handoff.active': 'Manual control active',
  'handoff.resume': 'Resume',
  'menu.section': 'Agent Control',
  'menu.takeover': 'Manual control',
  'menu.resume': 'Resume agent',
  'menu.marks': 'Overlay element indices',
  'menu.guard': 'Sensitive action guard',
  'load.failed': 'Failed to load page'
};

const STYLE_ID = 'dsh-browser-harness/sidebar-webview.css';
const STYLESHEET = `
.dsh-bh-root {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, system-ui, sans-serif);
  position: relative;
}

.dsh-bh-header-pill {
  box-sizing: border-box;
  height: 28px;
  padding: 0 9px;
  border-radius: 14px;
  border: 0.5px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.28));
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, inherit);
  font-size: 11px;
  font-weight: 400;
  line-height: 16px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
  white-space: nowrap;
}

.dsh-bh-header-pill:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1));
}

.dsh-bh-toolbar {
  display: flex;
  flex: 0 0 auto;
  gap: 4px;
  align-items: center;
  box-sizing: border-box;
  height: 38px;
  padding: 5px 6px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.2));
}

.dsh-bh-tool {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  color: var(--dsw-alias-label-secondary);
  background: transparent;
  border: 0;
  border-radius: var(--dsw-radius-sm, 6px);
  cursor: pointer;
}

.dsh-bh-tool:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1));
}

.dsh-bh-tool:disabled {
  color: var(--dsw-alias-label-quaternary, rgba(128,128,128,0.35));
  cursor: default;
}

.dsh-bh-tool.active {
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.12));
}

.dsh-bh-title-icon {
  flex: 0 0 auto;
}

.dsh-bh-title-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-bh-addressBox {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
}

.dsh-bh-address {
  width: 100%;
  height: 28px;
  box-sizing: border-box;
  padding: 0 32px 0 9px;
  color: var(--dsw-alias-label-primary);
  font: var(--dsw-font-xxs-12, 12px/1.4 system-ui);
  background: var(--dsw-alias-bg-layer-1, rgba(128,128,128,0.06));
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.22));
  border-radius: var(--dsw-radius-sm, 6px);
  outline: none;
}

.dsh-bh-address:focus {
  outline: 1px solid var(--dsw-alias-state-business-primary, #2563eb);
  outline-offset: -1px;
}

.dsh-bh-addressGo {
  position: absolute;
  top: 0;
  right: 0;
  visibility: hidden;
  opacity: 0;
  transition: opacity 0.12s ease;
}

.dsh-bh-addressBox:focus-within .dsh-bh-addressGo {
  visibility: visible;
  opacity: 1;
}

.dsh-bh-handoff-bar {
  flex: 0 0 auto;
  padding: 6px 12px;
  background: var(--dsw-alias-bg-layer-2, rgba(128,128,128,0.06));
  border-bottom: 0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.2));
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font: var(--dsw-font-xxxs-11, 11px/1.4 system-ui);
  color: var(--dsw-alias-label-secondary);
}

.dsh-bh-text-btn {
  appearance: none;
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.28));
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 11px;
  line-height: 18px;
  padding: 1px 9px;
  border-radius: 999px;
  cursor: pointer;
  flex: 0 0 auto;
}

.dsh-bh-text-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1));
}

.dsh-bh-content {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
}

.dsh-bh-viewport {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
}

.dsh-bh-webview,
.dsh-bh-iframe {
  display: flex;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  border: 0;
  -webkit-app-region: no-drag;
}

html:has([data-dockkit-pointer]) .dsh-bh-webview,
html:has([data-dockkit-pointer]) .dsh-bh-iframe {
  pointer-events: none;
}

.dsh-bh-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xs-13, 13px/1.5 system-ui);
  text-align: center;
  pointer-events: none;
}

.dsh-bh-failure {
  flex: 0 0 auto;
  padding: 6px 12px;
  color: var(--dsw-alias-state-error-primary, #dc2626);
  font: var(--dsw-font-xxxs-11, 11px/1.4 system-ui);
  border-bottom: 0.5px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
}

.dsh-bh-popover {
  position: absolute;
  top: 40px;
  right: 6px;
  min-width: 218px;
  padding: 4px;
  border-radius: 16px;
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(128,128,128,0.18));
  background: var(--dsw-specific-menu, var(--dsw-alias-bg-layer-3, #ffffff));
  box-shadow: var(--dsw-elevation-prominent, 0 8px 28px rgba(0, 0, 0, 0.14));
  z-index: 1100;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.dsh-bh-menu-label {
  padding: 5px 10px 4px;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-bh-menu-item {
  width: 100%;
  min-height: 34px;
  padding: 5px 10px;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}

.dsh-bh-menu-item:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128,128,128,0.1));
}

.dsh-bh-menu-icon {
  display: inline-flex;
  flex: 0 0 auto;
  width: 16px;
  height: 16px;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-bh-menu-text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-bh-menu-check {
  flex: 0 0 auto;
  color: var(--dsw-alias-label-primary);
}
`;

function injectStylesOnce() {
  if (typeof document === 'undefined') return;
  if (document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`)) return;
  const tag = document.createElement('style');
  tag.dataset.plugin = TAB_ID;
  tag.dataset.pluginCss = STYLE_ID;
  tag.textContent = STYLESHEET;
  document.head.appendChild(tag);
}

/* First-party UI-primitives icons with inline SVG fallback */
function IconGlobe({ size = 15, className }) {
  if (UI?.IconGlobeOutline14) return h(UI.IconGlobeOutline14, { size, className });
  return h(
    'svg',
    { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', className },
    h('circle', { cx: 12, cy: 12, r: 9 }),
    h('path', { d: 'M3.6 9h16.8M3.6 15h16.8' }),
    h('path', { d: 'M12 3a14.5 14.5 0 0 0 0 18 14.5 14.5 0 0 0 0-18Z' })
  );
}

function IconChevronLeft() {
  if (UI?.IconChevronLeftOutline14) return h(UI.IconChevronLeftOutline14);
  return h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'm15 18-6-6 6-6' }));
}

function IconChevronRight() {
  if (UI?.IconChevronRightOutline14) return h(UI.IconChevronRightOutline14);
  return h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'm9 18 6-6-6-6' }));
}

function IconRefresh() {
  if (UI?.IconRefreshOutline14) return h(UI.IconRefreshOutline14);
  return h(
    'svg',
    { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
    h('path', { d: 'M21 12a9 9 0 1 1-2.64-6.36' }),
    h('path', { d: 'M21 3v6h-6' })
  );
}

function IconMore() {
  if (UI?.IconEllipsisOutline16) return h(UI.IconEllipsisOutline16);
  return h(
    'svg',
    { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'currentColor' },
    h('circle', { cx: 5, cy: 12, r: 1.6 }),
    h('circle', { cx: 12, cy: 12, r: 1.6 }),
    h('circle', { cx: 19, cy: 12, r: 1.6 })
  );
}

function IconCheck() {
  if (UI?.IconCheckOutline16) return h(UI.IconCheckOutline16);
  return h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'M20 6 9 17l-5-5' }));
}

function IconExternal() {
  if (UI?.IconRightUpOutline16) return h(UI.IconRightUpOutline16, { size: 15 });
  return h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'M7 17 17 7M9 7h8v8' }));
}

function IconLinkGo() {
  if (UI?.IconLinkOutline14) return h(UI.IconLinkOutline14);
  return h('svg', { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'M5 12h14m-6-6 6 6-6 6' }));
}

function IconPause() {
  if (UI?.IconPauseOutline16) return h(UI.IconPauseOutline16);
  return h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: 'M9 6v12M15 6v12' }));
}

function IconPlay() {
  if (UI?.IconPlayOutline16) return h(UI.IconPlayOutline16);
  return h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('polygon', { points: '7 5 19 12 7 19 7 5' }));
}

function IconMarks() {
  return h(
    'svg',
    { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.35, strokeLinecap: 'round', strokeLinejoin: 'round' },
    h('rect', { x: 2.25, y: 2.75, width: 11.5, height: 10.5, rx: 2.2 }),
    h('path', { d: 'M6 5.75h1.5v4.5M9.5 6.5h1.25a.75.75 0 0 1 .75.75v2a.75.75 0 0 1-.75.75H9.5z' })
  );
}

function IconShield() {
  return h(
    'svg',
    { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round' },
    h('path', { d: 'M8 1.75 2.75 3.9v3.65c0 3.32 2.2 6.08 5.25 6.95 3.05-.87 5.25-3.63 5.25-6.95V3.9L8 1.75Z' })
  );
}

function IconSparkle() {
  if (UI?.IconSparkle16) return h(UI.IconSparkle16, { size: 15 });
  return h(
    'svg',
    { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinejoin: 'round' },
    h('path', { d: 'M6.8 2.3 8 6.4l4.1 1.2L8 8.8 6.8 12.9 5.6 8.8 1.5 7.6 5.6 6.4 6.8 2.3Z' })
  );
}

function normalizeUrlInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) return s;
  if (s.includes(' ') || (!s.includes('.') && !s.startsWith('localhost'))) {
    return `https://www.bing.com/search?q=${encodeURIComponent(s)}`;
  }
  return s.startsWith('localhost') || s.startsWith('127.0.0.1') ? `http://${s}` : `https://${s}`;
}

function sleepMs(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Draw Set-of-Marks `[ref]` numbers onto an offscreen `<canvas>` copy of the captured JPEG/PNG,
 * keeping the user's live `<webview>` completely clean without flashing boxes!
 */
async function annotateScreenshotOffscreen(rawDataUrl, marks = [], viewportWidth = 0, drawMarks = true) {
  if (!rawDataUrl || typeof document === 'undefined') return null;

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || 1;
        const hPx = img.naturalHeight || img.height || 1;
        // Scale down oversized Retina captures cleanly to max 1280px longest edge
        const scaleDown = Math.min(1, 1280 / Math.max(w, hPx));
        const cw = Math.max(1, Math.round(w * scaleDown));
        const ch = Math.max(1, Math.round(hPx * scaleDown));

        const canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        const ctx2d = canvas.getContext('2d');
        ctx2d.drawImage(img, 0, 0, cw, ch);

        if (drawMarks && Array.isArray(marks) && marks.length > 0 && viewportWidth > 0) {
          const factor = cw / viewportWidth;
          ctx2d.font = 'bold 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
          ctx2d.textBaseline = 'top';

          for (const m of marks) {
            if (!m.rect) continue;
            const rx = Math.round(m.rect.x * factor);
            const ry = Math.round(m.rect.y * factor);
            const rw = Math.round(m.rect.width * factor);
            const rh = Math.round(m.rect.height * factor);

            ctx2d.strokeStyle = 'rgba(37, 99, 235, 0.72)';
            ctx2d.lineWidth = 1.25;
            ctx2d.strokeRect(rx, ry, rw, rh);

            const label = String(m.ref);
            const tw = Math.ceil(ctx2d.measureText(label).width) + 7;
            const th = 14;
            const bx = Math.max(1, Math.min(cw - tw - 1, rx));
            const by = Math.max(1, ry - th);

            ctx2d.fillStyle = '#18181b';
            ctx2d.fillRect(bx, by, tw, th);
            ctx2d.fillStyle = '#ffffff';
            ctx2d.fillText(label, bx + 3.5, by + 1.5);
          }
        }

        const outUrl = canvas.toDataURL('image/jpeg', 0.78);
        resolve(outUrl.replace(/^data:image\/jpeg;base64,/, ''));
      } catch {
        resolve(rawDataUrl.replace(/^data:image\/\w+;base64,/, ''));
      }
    };
    img.onerror = () => resolve(null);
    img.src = rawDataUrl;
  });
}

async function postBridge(path, body) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  return res.json().catch(() => ({}));
}

function summarizeAgentCommand(action, args = {}) {
  switch (action) {
    case 'open': {
      if (args.action === 'back') return '后退到上一页';
      if (args.action === 'forward') return '前进到下一页';
      if (args.action === 'reload') return '刷新当前网页';
      const u = String(args.url || '').replace(/^https?:\/\//, '');
      return `打开 ${u.length > 34 ? u.slice(0, 34) + '…' : u}`;
    }
    case 'observe':
      return '识别页面可交互元素';
    case 'click':
      if (args.reason) return `点击 · ${args.reason}`;
      return args.ref != null ? `点击元素 [${args.ref}]` : `点击位置 (${args.x}, ${args.y})`;
    case 'type': {
      const s = String(args.text || '');
      return `键入 "${s.length > 16 ? s.slice(0, 16) + '…' : s}"`;
    }
    case 'press_key':
      return `按下 ${args.key || 'Enter'}`;
    case 'scroll':
      return args.direction === 'up' ? '向上滚动浏览' : args.direction === 'top' ? '回到页面顶部' : args.direction === 'bottom' ? '滚动到页面底部' : '向下滚动浏览';
    case 'select':
      return `选择选项 "${args.value || ''}"`;
    case 'hover':
      return `悬停元素 [${args.ref}]`;
    case 'diagnostics':
      return '采集页面控制台诊断信息';
    default:
      return String(action || '执行网页操作');
  }
}

function extractTurnTelemetry(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { reasoning: '', usesBrowserTool: false };
  }
  let startIdx = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    const t = entries[i]?.event?.type;
    if (t === 'turn/start') {
      startIdx = i;
      break;
    }
    if (t === 'turn/end' && i < entries.length - 1) {
      startIdx = i + 1;
      break;
    }
  }
  let reasoning = '';
  let usesBrowserTool = false;
  let lastAttemptId = null;

  for (let i = startIdx; i < entries.length; i++) {
    const ev = entries[i]?.event;
    if (!ev) continue;
    if (ev.type === 'assistant/live-chunk') {
      const data = ev.data || {};
      if (lastAttemptId !== data.attemptId) {
        lastAttemptId = data.attemptId;
        reasoning = '';
      }
      const chunk = data.chunk;
      if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') {
        reasoning += chunk.text;
      } else if (chunk?.type === 'tool-call-delta' && typeof chunk.name === 'string' && chunk.name.startsWith('browser_')) {
        usesBrowserTool = true;
      }
    } else if (ev.type === 'tool/call' && typeof ev.data?.name === 'string' && ev.data.name.startsWith('browser_')) {
      usesBrowserTool = true;
    } else if (ev.type === 'assistant/message' && Array.isArray(ev.data?.blocks)) {
      for (const blk of ev.data.blocks) {
        if (blk?.type === 'reasoning' && typeof blk.text === 'string' && blk.text.trim()) {
          reasoning = blk.text;
        }
        if (blk?.type === 'tool-call' && typeof blk.name === 'string' && blk.name.startsWith('browser_')) {
          usesBrowserTool = true;
        }
      }
    }
  }

  const trimmed = reasoning.trim();
  const tail = trimmed.length > 260 ? '…' + trimmed.slice(-260) : trimmed;
  return { reasoning: tail, usesBrowserTool };
}

/**
 * Global Registry & Execution Hub connecting all Right-Sidebar Browser `<webview>` tabs to the `dsh` Host Agent.
 */
class EmbeddedBrowserHub {
  constructor() {
    /** @type {Map<string, object>} tabId -> controller handle */
    this.tabs = new Map();
    this.activeTabId = null;
    this.sidebarRight = null;
    this.sessions = null;
    this.handoffMode = false;
    this.persistMarks = false;
    this.confirmHighRisk = true;
    this.listeners = new Set();
    this._waiters = [];
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _notify() {
    for (const fn of [...this.listeners]) fn();
  }

  registerTab(tabId, handle) {
    this.tabs.set(tabId, handle);
    this.activeTabId = tabId;
    const waiters = [...this._waiters];
    this._waiters = [];
    for (const w of waiters) w(handle);
    this._notify();
  }

  markFocused(tabId) {
    if (this.tabs.has(tabId)) {
      this.activeTabId = tabId;
    }
  }

  unregisterTab(tabId) {
    this.tabs.delete(tabId);
    if (this.activeTabId === tabId) {
      const next = this.tabs.keys().next().value || null;
      this.activeTabId = next;
    }
    this._notify();
  }

  async ensureActiveTab(initialUrl = '') {
    let handle = (this.activeTabId && this.tabs.get(this.activeTabId)) || this.tabs.values().next().value;
    if (!handle && this.sidebarRight?.openTab) {
      this.sidebarRight.openTab(TAB_KIND, initialUrl ? { params: { url: initialUrl } } : undefined);
      handle = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this._waiters = this._waiters.filter((w) => w !== onReady);
          reject(new Error('未能打开右侧边栏浏览器标签页（请先选中一个对话会话）'));
        }, 7000);
        const onReady = (hObj) => {
          clearTimeout(timer);
          resolve(hObj);
        };
        this._waiters.push(onReady);
      });
    }
    if (!handle) {
      throw new Error('右侧边栏浏览器尚未挂载，请先打开右侧边栏浏览器标签页。');
    }
    await handle.waitReady(8000);
    return handle;
  }

  setHandoff(enabled) {
    this.handoffMode = enabled;
    const handle = (this.activeTabId && this.tabs.get(this.activeTabId)) || this.tabs.values().next().value;
    if (handle?.syncHandoff) {
      handle.syncHandoff(enabled);
    } else if (handle?.webview) {
      handle.webview
        .executeJavaScript(`window.__dshWebviewAgent?.setState(${JSON.stringify(enabled ? 'handoff' : 'idle')})`)
        .catch(() => {});
    }
    this._notify();
  }

  async runAgentCommand(action, args = {}) {
    if (action === 'handoff_start') {
      this.setHandoff(true);
      return { ok: true };
    }
    if (action === 'handoff_stop') {
      this.setHandoff(false);
      return { ok: true };
    }

    if (action === 'tabs') {
      if (args.action === 'list') {
        const list = Array.from(this.tabs.entries()).map(([id, hObj]) => ({
          id,
          controlled: id === this.activeTabId,
          url: hObj.getUrl(),
          title: hObj.getTitle()
        }));
        return {
          text: list.map((t) => `- id="${t.id}"${t.controlled ? ' [当前]' : ''} | ${t.title} | ${t.url}`).join('\n') || '(当前无打开的浏览器标签页)'
        };
      }
      if (args.action === 'switch' && args.tabId && this.tabs.has(args.tabId)) {
        this.activeTabId = args.tabId;
        this.sidebarRight?.focus?.(args.tabId);
        const hObj = this.tabs.get(args.tabId);
        await hObj.waitReady(6000);
        return hObj.observe({ includeText: true, drawMarks: args.drawMarks !== false });
      }
      if (args.action === 'open') {
        const url = normalizeUrlInput(args.url || 'https://www.deepseek.com');
        if (this.sidebarRight?.openTab) {
          this.sidebarRight.openTab(TAB_KIND, { params: { url }, revealIfOpened: false });
        }
        await sleepMs(450);
        const hObj = await this.ensureActiveTab(url);
        return hObj.observe({ includeText: true, drawMarks: args.drawMarks !== false });
      }
      if (args.action === 'close') {
        const closeId = args.tabId || this.activeTabId;
        if (closeId) this.sidebarRight?.close?.(closeId);
        return { text: `已关闭标签页 ${closeId || ''}` };
      }
    }

    const handle = await this.ensureActiveTab(action === 'open' ? args.url : '');
    handle.beginCommand?.(action, args);

    try {
      switch (action) {
        case 'open': {
          if (args.action === 'back') await handle.goBack();
          else if (args.action === 'forward') await handle.goForward();
          else if (args.action === 'reload') await handle.reload();
          else await handle.loadUrl(normalizeUrlInput(args.url));
          return await handle.observe({ includeText: true, drawMarks: args.drawMarks !== false });
        }
        case 'observe':
          return await handle.observe({
            includeText: args.includeText !== false,
            focusSelector: args.focusSelector || '',
            drawMarks: args.drawMarks !== false
          });
        case 'click':
          return await handle.click(args);
        case 'type':
          return await handle.type(args);
        case 'press_key':
          return await handle.pressKey(args);
        case 'scroll':
          return await handle.scroll(args);
        case 'select':
          return await handle.select(args);
        case 'hover':
          return await handle.hover(args);
        case 'diagnostics':
          return await handle.getDiagnostics();
        default:
          throw new Error(`未知操作: ${action}`);
      }
    } finally {
      handle.endCommand?.(action, args);
    }
  }
}

const globalHub = new EmbeddedBrowserHub();

/**
 * Header utility pill button (`浏览器`) in top-right of conversation header.
 */
function HeaderOpenBrowserButton({ openBrowserTab, t }) {
  injectStylesOnce();
  return h(
    'button',
    {
      type: 'button',
      className: 'dsh-bh-header-pill',
      title: t('guide.description'),
      onClick: () => openBrowserTab()
    },
    h(IconGlobe, { size: 13.5 }),
    h('span', null, t('header.open'))
  );
}

/**
 * Tab Chip Title (`sidebar.right.pane.tab.title`).
 */
function BrowserTabTitle({ useTabInfo }) {
  injectStylesOnce();
  const { tab } = useTabInfo();
  const [, setTick] = React.useState(0);
  React.useEffect(() => globalHub.subscribe(() => setTick((v) => v + 1)), []);
  let liveTitle = '';
  try {
    liveTitle = globalHub.tabs.get(tab.id)?.getTitle?.() || '';
  } catch {}
  const cleanTitle = liveTitle && !liveTitle.startsWith('about:blank') ? liveTitle : '';
  const displayTitle = cleanTitle || tab.title || '浏览器';
  return h(
    React.Fragment,
    null,
    h(IconGlobe, { size: 14, className: 'dsh-bh-title-icon' }),
    h('span', { className: 'dsh-bh-title-text', title: displayTitle }, displayTitle)
  );
}

/**
 * Right-Sidebar Embedded Browser Body (`sidebar.right.pane.tab`).
 */
function BrowserTabBody(props) {
  injectStylesOnce();
  const { t, useTabInfo, sessionId } = props;
  const { tab } = useTabInfo();
  const tabId = tab.id;
  const initialParamUrl = React.useRef(tab.navigation?.params?.url || '');
  const lastParamRevRef = React.useRef(tab.navigation?.revision ?? 0);

  const desktopBridge = typeof window !== 'undefined' ? window.dshDesktop?.browser : undefined;
  const isElectronDesktop = Boolean(desktopBridge && typeof desktopBridge.acquire === 'function');

  const viewportRef = React.useRef(null);
  const webviewRef = React.useRef(null);
  const iframeRef = React.useRef(null);
  const readyRef = React.useRef(false);
  const readyWaitersRef = React.useRef([]);
  const firstDocRef = React.useRef(true);
  const pendingUrlRef = React.useRef(initialParamUrl.current ? normalizeUrlInput(initialParamUrl.current) : '');
  const liveUrlRef = React.useRef(pendingUrlRef.current);
  const liveTitleRef = React.useRef('');
  const leaseRef = React.useRef(null);
  const addressFocusedRef = React.useRef(false);

  const hudPromptOpenRef = React.useRef(false);
  const browserTurnActiveRef = React.useRef(false);
  const sessionRunningRef = React.useRef(false);
  const commandActiveRef = React.useRef(false);
  const liveReasoningRef = React.useRef('');
  const toolThoughtRef = React.useRef('');
  const stepListRef = React.useRef([]);
  const lastActionLabelRef = React.useRef('');
  const doneFadeTimerRef = React.useRef(null);
  const telemetryThrottleRef = React.useRef(null);

  const [urlDraft, setUrlDraft] = React.useState(pendingUrlRef.current);
  const [hasTarget, setHasTarget] = React.useState(Boolean(pendingUrlRef.current));
  const [loading, setLoading] = React.useState(false);
  const [canBack, setCanBack] = React.useState(false);
  const [canForward, setCanForward] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState('');
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [hudPromptOpen, setHudPromptOpen] = React.useState(false);
  const [, setTick] = React.useState(0);

  React.useEffect(() => globalHub.subscribe(() => setTick((v) => v + 1)), []);

  const ensureAgentBootstrapped = React.useCallback(async () => {
    const wv = webviewRef.current;
    if (!wv || !readyRef.current) return;
    await wv.executeJavaScript(WEBVIEW_PAGE_AGENT_BOOTSTRAP, true);
  }, []);

  const computeHudPatch = React.useCallback((override = {}) => {
    let mode = override.mode;
    if (!mode) {
      if (globalHub.handoffMode) mode = 'handoff';
      else if (commandActiveRef.current) mode = 'acting';
      else if (browserTurnActiveRef.current && sessionRunningRef.current) mode = 'thinking';
      else if (hudPromptOpenRef.current) mode = 'prompt';
      else mode = 'idle';
    }
    const thought =
      (liveReasoningRef.current && liveReasoningRef.current.trim()) ||
      (toolThoughtRef.current && toolThoughtRef.current.trim()) ||
      '';
    return {
      mode,
      label: override.label !== undefined ? override.label : lastActionLabelRef.current,
      thought,
      steps: stepListRef.current.slice(-5),
      ...(override.openPrompt !== undefined ? { openPrompt: override.openPrompt } : {}),
      ...(override.openDrawer !== undefined ? { openDrawer: override.openDrawer } : {}),
      ...(override.resetDrawerAuto ? { resetDrawerAuto: true } : {})
    };
  }, []);

  const pushTelemetryToWebview = React.useCallback(
    async (override = {}, immediate = false) => {
      const wv = webviewRef.current;
      if (!wv || !readyRef.current || !isElectronDesktop) return;
      const sendNow = async () => {
        try {
          await wv.executeJavaScript(WEBVIEW_PAGE_AGENT_BOOTSTRAP, true);
          const payload = computeHudPatch(override);
          await wv.executeJavaScript(`window.__dshWebviewAgent?.setTelemetry(${JSON.stringify(payload)})`, true);
        } catch {}
      };
      if (immediate) {
        if (telemetryThrottleRef.current) {
          clearTimeout(telemetryThrottleRef.current);
          telemetryThrottleRef.current = null;
        }
        await sendNow();
      } else if (!telemetryThrottleRef.current) {
        telemetryThrottleRef.current = setTimeout(() => {
          telemetryThrottleRef.current = null;
          void sendNow();
        }, 90);
      }
    },
    [computeHudPatch, isElectronDesktop]
  );

  const beginCommand = React.useCallback(
    (action, args = {}) => {
      clearTimeout(doneFadeTimerRef.current);
      browserTurnActiveRef.current = true;
      commandActiveRef.current = true;
      const label = summarizeAgentCommand(action, args);
      lastActionLabelRef.current = label;
      if (args.thought || args.reason) {
        toolThoughtRef.current = String(args.thought || args.reason);
      }
      const prev = stepListRef.current.map((s) => ({ ...s, status: 'done' }));
      if (!(action === 'observe' && prev[prev.length - 1]?.label === label)) {
        prev.push({ label, status: 'running' });
      }
      stepListRef.current = prev.slice(-8);
      void pushTelemetryToWebview({ resetDrawerAuto: true }, true);
    },
    [pushTelemetryToWebview]
  );

  const endCommand = React.useCallback(() => {
    commandActiveRef.current = false;
    stepListRef.current = stepListRef.current.map((s) => ({ ...s, status: 'done' }));
    if (globalHub.handoffMode) {
      void pushTelemetryToWebview({ mode: 'handoff' }, true);
    } else if (browserTurnActiveRef.current && sessionRunningRef.current) {
      void pushTelemetryToWebview({ mode: 'thinking', label: '分析页面结果，规划下一步…' }, true);
    } else {
      browserTurnActiveRef.current = false;
      const count = stepListRef.current.length;
      void pushTelemetryToWebview({ mode: 'done', label: count ? `已完成 · 共 ${count} 步` : '操作已完成' }, true);
      doneFadeTimerRef.current = setTimeout(() => {
        if (!browserTurnActiveRef.current && !globalHub.handoffMode) {
          void pushTelemetryToWebview({ mode: hudPromptOpenRef.current ? 'prompt' : 'idle' }, true);
        }
      }, 2600);
    }
  }, [pushTelemetryToWebview]);

  const waitReady = React.useCallback((timeoutMs = 7000) => {
    if (readyRef.current && webviewRef.current) return Promise.resolve();
    if (!isElectronDesktop) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('内置浏览器初始化超时')), timeoutMs);
      readyWaitersRef.current.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }, [isElectronDesktop]);

  const syncNavState = React.useCallback(() => {
    const wv = webviewRef.current;
    if (!wv || !readyRef.current) return;
    try {
      const rawUrl = wv.getURL?.() || '';
      if (rawUrl && !rawUrl.startsWith('about:blank')) {
        liveUrlRef.current = rawUrl;
        if (!addressFocusedRef.current) {
          setUrlDraft(rawUrl);
        }
        setHasTarget(true);
        if (firstDocRef.current) {
          wv.clearHistory?.();
          firstDocRef.current = false;
        }
        const title = wv.getTitle?.() || liveTitleRef.current || rawUrl;
        liveTitleRef.current = title;
        globalHub._notify();
        void postBridge('/bridge/event', { type: 'nav', url: rawUrl, title }).catch(() => {});
      }
      setCanBack(Boolean(wv.canGoBack?.()));
      setCanForward(Boolean(wv.canGoForward?.()));
      setLoading(Boolean(wv.isLoading?.()));
    } catch {}
  }, []);

  const waitNavigationIdle = React.useCallback(async (timeoutMs = 8000) => {
    const wv = webviewRef.current;
    if (!wv) return;
    await new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        wv.removeEventListener('did-stop-loading', done);
        wv.removeEventListener('did-fail-load', done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      wv.addEventListener('did-stop-loading', () => { clearTimeout(timer); done(); }, { once: true });
      wv.addEventListener('did-fail-load', () => { clearTimeout(timer); done(); }, { once: true });
    });
    await sleepMs(260);
    syncNavState();
  }, [syncNavState]);

  const loadUrlDirect = React.useCallback(async (url) => {
    const clean = normalizeUrlInput(url);
    if (!clean) return;
    setUrlDraft(clean);
    setHasTarget(true);
    setErrorMsg('');

    if (!isElectronDesktop) {
      pendingUrlRef.current = clean;
      if (iframeRef.current) iframeRef.current.src = clean;
      return;
    }

    if (!readyRef.current || !webviewRef.current) {
      pendingUrlRef.current = clean;
      return;
    }

    setLoading(true);
    const waitIdle = waitNavigationIdle(10000);
    try {
      await webviewRef.current.loadURL(clean);
    } catch (err) {
      if (err?.code !== 'ERR_ABORTED') {
        setErrorMsg(t('load.failed'));
      }
    }
    await waitIdle;
  }, [isElectronDesktop, t, waitNavigationIdle]);

  // Mount native Electron `<webview>` using `window.dshDesktop.browser`
  React.useEffect(() => {
    if (!isElectronDesktop) {
      // Fallback for `dsh web` (outside Electron)
      globalHub.registerTab(tabId, {
        webview: null,
        waitReady: () => Promise.resolve(),
        getUrl: () => pendingUrlRef.current,
        getTitle: () => pendingUrlRef.current,
        loadUrl: loadUrlDirect,
        observe: async () => ({
          url: pendingUrlRef.current,
          title: pendingUrlRef.current,
          formattedText: `当前运行在纯 Web 模式 iframe (${pendingUrlRef.current})，受限于浏览器跨域策略无法注入脚本；请在 DeepSeek Harness 桌面端使用完整内置浏览器控制。`
        })
      });
      return () => globalHub.unregisterTab(tabId);
    }

    let disposed = false;
    let offOpenReq = null;
    const container = viewportRef.current;

    void desktopBridge
      .acquire(`dsh-browser-harness:${sessionId || 'shared'}`)
      .then((res) => {
        if (disposed) {
          void desktopBridge.release(res.lease).catch(() => {});
          return;
        }
        leaseRef.current = res.lease;

        const wv = document.createElement('webview');
        wv.className = 'dsh-bh-webview';
        wv.dataset.sidebarBrowserFrame = 'webview';
        wv.setAttribute('name', res.lease);
        wv.setAttribute('partition', res.partition);
        wv.setAttribute('allowpopups', '');
        wv.setAttribute('src', `about:blank#${res.lease}`);
        webviewRef.current = wv;

        offOpenReq = desktopBridge.onOpenRequested(res.lease, (url) => {
          if (!disposed) {
            void loadUrlDirect(url);
          }
        });

        wv.addEventListener('dom-ready', () => {
          readyRef.current = true;
          const waiters = [...readyWaitersRef.current];
          readyWaitersRef.current = [];
          for (const w of waiters) w();

          if (pendingUrlRef.current) {
            const next = pendingUrlRef.current;
            pendingUrlRef.current = '';
            void loadUrlDirect(next);
          } else {
            syncNavState();
          }
          if (browserTurnActiveRef.current || globalHub.handoffMode || hudPromptOpenRef.current) {
            void pushTelemetryToWebview({}, true);
          }
        });

        wv.addEventListener('did-navigate', syncNavState);
        wv.addEventListener('did-navigate-in-page', (e) => {
          if (e.isMainFrame) syncNavState();
        });
        wv.addEventListener('did-start-loading', () => setLoading(true));
        wv.addEventListener('did-stop-loading', () => {
          setLoading(false);
          syncNavState();
          if (browserTurnActiveRef.current || globalHub.handoffMode || hudPromptOpenRef.current) {
            void pushTelemetryToWebview({}, true);
          }
        });
        wv.addEventListener('page-title-updated', (e) => {
          if (e?.title && !String(e.title).startsWith('about:blank')) {
            liveTitleRef.current = e.title;
          }
          syncNavState();
        });
        wv.addEventListener('focus', () => setMenuOpen(false));
        wv.addEventListener('console-message', (e) => {
          const msg = String(e?.message || '');
          if (!msg.startsWith('__DSH_WV_ACTION__:')) return;
          try {
            const payload = JSON.parse(msg.slice('__DSH_WV_ACTION__:'.length));
            if (payload.action === 'takeover') {
              globalHub.setHandoff(true);
              void postBridge('/bridge/event', { handoffMode: true });
            } else if (payload.action === 'resume') {
              globalHub.setHandoff(false);
              void postBridge('/bridge/event', { type: 'handoff-resumed', handoffMode: false });
            } else if (payload.action === 'closeHud') {
              hudPromptOpenRef.current = false;
              setHudPromptOpen(false);
            } else if (payload.action === 'stop') {
              const b = sessionId ? globalHub.sessions?.binding?.(sessionId) : null;
              void b?.session?.cancel?.();
              browserTurnActiveRef.current = false;
              commandActiveRef.current = false;
              void pushTelemetryToWebview({ mode: 'done', label: '已停止执行' }, true);
            } else if (payload.action === 'prompt' && payload.text) {
              globalHub.markFocused(tabId);
              hudPromptOpenRef.current = false;
              setHudPromptOpen(false);
              clearTimeout(doneFadeTimerRef.current);
              browserTurnActiveRef.current = true;
              liveReasoningRef.current = '';
              toolThoughtRef.current = '';
              lastActionLabelRef.current = String(payload.text).slice(0, 32);
              stepListRef.current = [{ label: `指令: ${String(payload.text).slice(0, 28)}`, status: 'running' }];
              void pushTelemetryToWebview({ mode: 'thinking', openPrompt: false, resetDrawerAuto: true }, true);

              const curUrl = liveUrlRef.current || '';
              const curTitle = liveTitleRef.current || '';
              const composed = curUrl && !curUrl.startsWith('about:blank')
                ? `[当前右侧栏网页: ${curTitle || curUrl} (${curUrl})]\n${payload.text}`
                : String(payload.text);
              const b = sessionId ? globalHub.sessions?.binding?.(sessionId) : null;
              if (b?.session?.prompt) {
                void b.session.prompt([{ type: 'text', text: composed }], 'queue');
              }
            }
          } catch {}
        });
        wv.addEventListener('did-fail-load', (e) => {
          if (e.isMainFrame && e.errorCode !== -3) {
            setLoading(false);
            setErrorMsg(`${t('load.failed')} (${e.errorCode})`);
          }
        });

        if (container) {
          container.textContent = '';
          container.appendChild(wv);
        }

        // Register rich AI execution handle onto globalHub
        globalHub.registerTab(tabId, {
          webview: wv,
          waitReady,
          beginCommand,
          endCommand,
          syncHandoff: (enabled) => {
            void pushTelemetryToWebview({ mode: enabled ? 'handoff' : browserTurnActiveRef.current ? 'thinking' : 'idle' }, true);
          },
          getUrl: () => {
            if (!readyRef.current) return liveUrlRef.current || pendingUrlRef.current || '';
            try {
              return wv.getURL?.() || liveUrlRef.current || '';
            } catch {
              return liveUrlRef.current || '';
            }
          },
          getTitle: () => {
            if (!readyRef.current) return liveTitleRef.current || '';
            try {
              return wv.getTitle?.() || liveTitleRef.current || '';
            } catch {
              return liveTitleRef.current || '';
            }
          },
          loadUrl: loadUrlDirect,
          goBack: async () => {
            if (wv.canGoBack?.()) {
              const p = waitNavigationIdle(7000);
              wv.goBack();
              await p;
            }
          },
          goForward: async () => {
            if (wv.canGoForward?.()) {
              const p = waitNavigationIdle(7000);
              wv.goForward();
              await p;
            }
          },
          reload: async () => {
            const p = waitNavigationIdle(7000);
            wv.reload();
            await p;
          },
          observe: async ({ includeText = true, focusSelector = '', drawMarks = true } = {}) => {
            await ensureAgentBootstrapped();
            await wv.executeJavaScript(`window.__dshWebviewAgent.setTelemetry(${JSON.stringify(computeHudPatch({ mode: 'acting' }))})`, true).catch(() => {});
            const obs = await wv.executeJavaScript(
              `window.__dshWebviewAgent.observe(${JSON.stringify({
                includeText,
                focusSelector,
                showOverlayMarks: globalHub.persistMarks
              })})`,
              true
            );
            let screenshotBase64 = null;
            if (typeof wv.capturePage === 'function') {
              const nativeImg = await wv.capturePage().catch(() => null);
              const rawDataUrl = nativeImg?.toDataURL?.();
              if (rawDataUrl) {
                screenshotBase64 = await annotateScreenshotOffscreen(
                  rawDataUrl,
                  obs.marks,
                  obs.viewportWidth,
                  drawMarks
                );
              }
            }
            return { ...obs, screenshotBase64 };
          },
          click: async (args) => {
            await ensureAgentBootstrapped();
            await wv.executeJavaScript(`window.__dshWebviewAgent.setTelemetry(${JSON.stringify(computeHudPatch({ mode: 'acting' }))})`, true).catch(() => {});
            let cx = args.x;
            let cy = args.y;
            let rect = null;
            if (args.ref != null) {
              const res = await wv.executeJavaScript(
                `window.__dshWebviewAgent.resolveRef(${Number(args.ref)})`,
                true
              );
              if (res?.error) throw new Error(res.error);
              cx = res.x;
              cy = res.y;
              rect = res.rect || null;
            }
            if (typeof cx !== 'number' || typeof cy !== 'number') {
              throw new Error('请提供有效的 [ref] 或 (x, y) 坐标');
            }

            const badge = args.doubleClick ? '双击' : '点击';
            await wv
              .executeJavaScript(
                `window.__dshWebviewAgent.showCursor(${cx}, ${cy}, true, ${JSON.stringify(badge)}, ${JSON.stringify(rect)})`,
                true
              )
              .catch(() => {});
            await sleepMs(260);

            let usedNativeInput = false;
            if (typeof wv.sendInputEvent === 'function') {
              try {
                wv.sendInputEvent({ type: 'mouseMove', x: cx, y: cy });
                const clicks = args.doubleClick ? 2 : 1;
                wv.sendInputEvent({ type: 'mouseDown', x: cx, y: cy, button: 'left', clickCount: clicks });
                wv.sendInputEvent({ type: 'mouseUp', x: cx, y: cy, button: 'left', clickCount: clicks });
                usedNativeInput = true;
              } catch {}
            }
            if (!usedNativeInput && args.ref != null) {
              await wv.executeJavaScript(`window.__dshWebviewAgent.clickRef(${Number(args.ref)})`, true);
            }

            await sleepMs(450);
            const obs = await globalHub.tabs.get(tabId).observe({ includeText: false, drawMarks: args.drawMarks !== false });
            return {
              actionSummary: `已点击 ${args.ref != null ? `[${args.ref}] ` : ''}(${cx}, ${cy})`,
              ...obs
            };
          },
          type: async (args) => {
            await ensureAgentBootstrapped();
            await wv.executeJavaScript(`window.__dshWebviewAgent.setTelemetry(${JSON.stringify(computeHudPatch({ mode: 'acting' }))})`, true).catch(() => {});
            const domRes = await wv.executeJavaScript(
              `window.__dshWebviewAgent.typeRef(${Number(args.ref)}, ${JSON.stringify(String(args.text ?? ''))}, ${args.clearFirst !== false})`,
              true
            );
            if (domRes?.error) throw new Error(domRes.error);

            if (typeof domRes?.x === 'number') {
              await wv
                .executeJavaScript(
                  `window.__dshWebviewAgent.showCursor(${domRes.x}, ${domRes.y}, false, "输入", ${JSON.stringify(domRes.rect || null)})`,
                  true
                )
                .catch(() => {});
              await sleepMs(200);
            }

            if (domRes?.needsInsertText && typeof wv.insertText === 'function') {
              if (typeof wv.sendInputEvent === 'function' && typeof domRes.x === 'number') {
                wv.sendInputEvent({ type: 'mouseDown', x: domRes.x, y: domRes.y, button: 'left', clickCount: 1 });
                wv.sendInputEvent({ type: 'mouseUp', x: domRes.x, y: domRes.y, button: 'left', clickCount: 1 });
              }
              await wv.insertText(String(args.text ?? ''));
            }

            if (args.pressEnter) {
              await globalHub.tabs.get(tabId).pressKey({ key: 'Enter', drawMarks: args.drawMarks });
              await sleepMs(450);
            }

            const obs = await globalHub.tabs.get(tabId).observe({ includeText: false, drawMarks: args.drawMarks !== false });
            return {
              actionSummary: `已在 [${args.ref}] 输入内容${args.pressEnter ? '并按下 Enter' : ''}`,
              ...obs
            };
          },
          pressKey: async (args) => {
            await ensureAgentBootstrapped();
            if (args.ref != null) {
              await wv.executeJavaScript(`window.__dshWebviewAgent.pressKey(${JSON.stringify(args.key)}, ${Number(args.ref)})`, true);
            } else if (typeof wv.sendInputEvent === 'function') {
              try {
                wv.sendInputEvent({ type: 'keyDown', keyCode: args.key });
                if (args.key === 'Enter') wv.sendInputEvent({ type: 'char', keyCode: '\r' });
                wv.sendInputEvent({ type: 'keyUp', keyCode: args.key });
              } catch {
                await wv.executeJavaScript(`window.__dshWebviewAgent.pressKey(${JSON.stringify(args.key)}, null)`, true);
              }
            } else {
              await wv.executeJavaScript(`window.__dshWebviewAgent.pressKey(${JSON.stringify(args.key)}, null)`, true);
            }
            await sleepMs(300);
            return globalHub.tabs.get(tabId).observe({ includeText: false, drawMarks: args.drawMarks !== false });
          },
          scroll: async (args) => {
            await ensureAgentBootstrapped();
            await wv.executeJavaScript(
              `window.__dshWebviewAgent.scrollPage(${JSON.stringify(args.direction || 'down')}, ${Number(args.amount) || 0}, ${args.ref != null ? Number(args.ref) : 'null'})`,
              true
            );
            await sleepMs(380);
            return globalHub.tabs.get(tabId).observe({ includeText: true, drawMarks: args.drawMarks !== false });
          },
          select: async (args) => {
            await ensureAgentBootstrapped();
            const res = await wv.executeJavaScript(
              `window.__dshWebviewAgent.selectOption(${Number(args.ref)}, ${JSON.stringify(String(args.value ?? ''))})`,
              true
            );
            if (res?.error) throw new Error(res.error);
            const obs = await globalHub.tabs.get(tabId).observe({ includeText: false, drawMarks: args.drawMarks !== false });
            return { actionSummary: `已选择 "${res.label || args.value}"`, ...obs };
          },
          hover: async (args) => {
            await ensureAgentBootstrapped();
            const res = await wv.executeJavaScript(`window.__dshWebviewAgent.hoverRef(${Number(args.ref)})`, true);
            if (res?.error) throw new Error(res.error);
            if (typeof res.x === 'number') {
              await wv
                .executeJavaScript(
                  `window.__dshWebviewAgent.showCursor(${res.x}, ${res.y}, false, "悬停", ${JSON.stringify(res.rect || null)})`,
                  true
                )
                .catch(() => {});
            }
            if (typeof wv.sendInputEvent === 'function' && typeof res.x === 'number') {
              try { wv.sendInputEvent({ type: 'mouseMove', x: res.x, y: res.y }); } catch {}
            }
            await sleepMs(280);
            return globalHub.tabs.get(tabId).observe({ includeText: false, drawMarks: args.drawMarks !== false });
          },
          getDiagnostics: async () => {
            await ensureAgentBootstrapped();
            return wv.executeJavaScript(`window.__dshWebviewAgent.getDiagnostics()`, true);
          }
        });
      })
      .catch((err) => {
        if (!disposed) setErrorMsg(err?.message || String(err));
      });

    return () => {
      disposed = true;
      offOpenReq?.();
      clearTimeout(doneFadeTimerRef.current);
      clearTimeout(telemetryThrottleRef.current);
      globalHub.unregisterTab(tabId);
      if (webviewRef.current) {
        webviewRef.current.remove();
        webviewRef.current = null;
      }
      if (leaseRef.current) {
        void desktopBridge.release(leaseRef.current).catch(() => {});
        leaseRef.current = null;
      }
    };
  }, [beginCommand, computeHudPatch, desktopBridge, endCommand, ensureAgentBootstrapped, isElectronDesktop, loadUrlDirect, pushTelemetryToWebview, sessionId, syncNavState, t, tabId, waitNavigationIdle, waitReady]);

  // Subscribe to DeepSeek Session live turn state + streaming reasoning chunks
  React.useEffect(() => {
    const binding = sessionId ? globalHub.sessions?.binding?.(sessionId) : null;
    if (!binding) return undefined;

    const syncFromSession = () => {
      const running = Boolean(binding.session?.getSnapshot?.()?.running);
      const wasRunning = sessionRunningRef.current;
      sessionRunningRef.current = running;

      if (running && !wasRunning) {
        clearTimeout(doneFadeTimerRef.current);
        if (!browserTurnActiveRef.current) {
          liveReasoningRef.current = '';
          toolThoughtRef.current = '';
          stepListRef.current = [];
          lastActionLabelRef.current = '';
        }
      }

      if (running) {
        const entries = binding.eventSource?.getSnapshot?.()?.entries;
        const { reasoning, usesBrowserTool } = extractTurnTelemetry(entries);
        if (reasoning) liveReasoningRef.current = reasoning;
        if (usesBrowserTool) {
          browserTurnActiveRef.current = true;
        }
        if (browserTurnActiveRef.current) {
          void pushTelemetryToWebview({}, false);
        }
      } else if (wasRunning && browserTurnActiveRef.current) {
        browserTurnActiveRef.current = false;
        commandActiveRef.current = false;
        stepListRef.current = stepListRef.current.map((s) => ({ ...s, status: 'done' }));
        const count = stepListRef.current.length;
        void pushTelemetryToWebview({ mode: 'done', label: count ? `已完成 · 共 ${count} 步` : '操作已完成' }, true);
        doneFadeTimerRef.current = setTimeout(() => {
          if (!browserTurnActiveRef.current && !globalHub.handoffMode) {
            void pushTelemetryToWebview({ mode: hudPromptOpenRef.current ? 'prompt' : 'idle' }, true);
          }
        }, 2800);
      }
    };

    syncFromSession();
    const unsubSession = binding.session?.subscribe?.(syncFromSession);
    const unsubEvents = binding.eventSource?.subscribe?.(syncFromSession);
    return () => {
      unsubSession?.();
      unsubEvents?.();
    };
  }, [globalHub.sessions, pushTelemetryToWebview, sessionId]);

  const toggleHudPrompt = React.useCallback(async () => {
    const next = !hudPromptOpenRef.current;
    hudPromptOpenRef.current = next;
    setHudPromptOpen(next);
    if (readyRef.current && webviewRef.current) {
      await pushTelemetryToWebview({ openPrompt: next, mode: next ? undefined : browserTurnActiveRef.current ? 'thinking' : globalHub.handoffMode ? 'handoff' : 'idle' }, true);
    }
  }, [pushTelemetryToWebview]);

  // Global shortcut Ctrl/Cmd+Shift+K while sidebar focused toggles the AGY floating prompt
  React.useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && String(e.key || '').toLowerCase() === 'k') {
        if (globalHub.activeTabId === tabId) {
          e.preventDefault();
          void toggleHudPrompt();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tabId, toggleHudPrompt]);

  React.useEffect(() => {
    if (typeof tab.actions?.bindCommands === 'function') {
      return tab.actions.bindCommands({ refresh: () => { webviewRef.current?.reload?.(); } });
    }
    return undefined;
  }, [tab.actions, tabId]);

  // Dismiss open menu if focus moves directly into an embedded <webview>
  React.useEffect(() => {
    if (!menuOpen || typeof window === 'undefined') return undefined;
    const onBlur = () => {
      if (document.activeElement?.tagName === 'WEBVIEW') {
        setMenuOpen(false);
      }
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [menuOpen]);

  // If tab receives new navigation params while mounted
  React.useEffect(() => {
    const nextUrl = tab.navigation?.params?.url;
    const rev = tab.navigation?.revision ?? 0;
    if (nextUrl && (rev !== lastParamRevRef.current || nextUrl !== pendingUrlRef.current)) {
      lastParamRevRef.current = rev;
      void loadUrlDirect(nextUrl);
    }
  }, [loadUrlDirect, tab.navigation?.params?.url, tab.navigation?.revision]);

  const togglePersistMarks = () => {
    globalHub.persistMarks = !globalHub.persistMarks;
    setTick((v) => v + 1);
    const wv = webviewRef.current;
    if (wv && readyRef.current) {
      void ensureAgentBootstrapped().then(() =>
        wv.executeJavaScript(
          globalHub.persistMarks
            ? `window.__dshWebviewAgent.observe({ includeText: false, showOverlayMarks: true })`
            : `window.__dshWebviewAgent.clearMarks()`,
          true
        )
      ).catch(() => {});
    }
  };

  const toggleConfirmRisk = () => {
    globalHub.confirmHighRisk = !globalHub.confirmHighRisk;
    setTick((v) => v + 1);
    void postBridge('/bridge/event', { confirmHighRisk: globalHub.confirmHighRisk }).catch(() => {});
  };

  const toggleHandoff = () => {
    const next = !globalHub.handoffMode;
    globalHub.setHandoff(next);
    void postBridge('/bridge/event', next ? { handoffMode: true } : { type: 'handoff-resumed', handoffMode: false });
  };

  const externalUrl = hasTarget ? (liveUrlRef.current || urlDraft || '').trim() : '';

  const moreButton = h(
    'button',
    {
      type: 'button',
      className: `dsh-bh-tool${globalHub.handoffMode ? ' active' : ''}`,
      title: t('toolbar.more'),
      'aria-label': t('toolbar.more'),
      'aria-haspopup': 'menu',
      'aria-expanded': menuOpen,
      onClick: (e) => {
        e.stopPropagation();
        setMenuOpen((v) => !v);
      }
    },
    h(IconMore)
  );

  const menuSelectedIds = [
    ...(globalHub.handoffMode ? ['handoff'] : []),
    ...(globalHub.persistMarks ? ['marks'] : []),
    ...(globalHub.confirmHighRisk ? ['guard'] : [])
  ];

  const menuItems = [
    { type: 'label', id: 'section-agent', text: t('menu.section') },
    {
      id: 'handoff',
      label: globalHub.handoffMode ? t('menu.resume') : t('menu.takeover'),
      icon: globalHub.handoffMode ? h(IconPlay) : h(IconPause)
    },
    {
      id: 'marks',
      label: t('menu.marks'),
      icon: h(IconMarks)
    },
    {
      id: 'guard',
      label: t('menu.guard'),
      icon: h(IconShield)
    }
  ];

  const handleMenuSelect = (id) => {
    if (id === 'handoff') {
      toggleHandoff();
      setMenuOpen(false);
    } else if (id === 'marks') {
      togglePersistMarks();
    } else if (id === 'guard') {
      toggleConfirmRisk();
    }
  };

  const renderMoreControl = () => {
    if (UI?.Menu) {
      return h(UI.Menu, {
        open: menuOpen,
        anchor: moreButton,
        items: menuItems,
        selectedIds: menuSelectedIds,
        selection: 'check',
        align: 'end',
        side: 'bottom',
        portal: true,
        dense: true,
        onSelect: handleMenuSelect,
        onClose: () => setMenuOpen(false)
      });
    }
    return moreButton;
  };

  return h(
    'div',
    {
      className: 'dsh-bh-root',
      onMouseDown: () => {
        globalHub.markFocused(tabId);
        if (menuOpen) setMenuOpen(false);
      }
    },
    // Native 38px Browser Toolbar
    h(
      'form',
      {
        className: 'dsh-bh-toolbar',
        onSubmit: (e) => {
          e.preventDefault();
          if (urlDraft.trim()) void loadUrlDirect(urlDraft.trim());
        }
      },
      h(
        'button',
        {
          type: 'button',
          className: 'dsh-bh-tool',
          title: t('toolbar.back'),
          'aria-label': t('toolbar.back'),
          disabled: !canBack,
          onClick: () => webviewRef.current?.goBack?.()
        },
        h(IconChevronLeft)
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'dsh-bh-tool',
          title: t('toolbar.forward'),
          'aria-label': t('toolbar.forward'),
          disabled: !canForward,
          onClick: () => webviewRef.current?.goForward?.()
        },
        h(IconChevronRight)
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'dsh-bh-tool',
          title: t('toolbar.reload'),
          'aria-label': t('toolbar.reload'),
          disabled: !hasTarget,
          onClick: () => {
            if (webviewRef.current && hasTarget) webviewRef.current.reload?.();
          }
        },
        h(IconRefresh)
      ),
      h(
        'div',
        { className: 'dsh-bh-addressBox' },
        h('input', {
          className: 'dsh-bh-address',
          value: urlDraft,
          'aria-label': t('toolbar.urlPlaceholder'),
          placeholder: t('toolbar.urlPlaceholder'),
          spellCheck: false,
          onFocus: (e) => {
            addressFocusedRef.current = true;
            e.currentTarget.select();
          },
          onBlur: () => {
            addressFocusedRef.current = false;
          },
          onChange: (e) => setUrlDraft(e.target.value)
        }),
        h(
          'button',
          {
            type: 'submit',
            className: 'dsh-bh-tool dsh-bh-addressGo',
            title: t('toolbar.go'),
            'aria-label': t('toolbar.go')
          },
          h(IconLinkGo)
        )
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'dsh-bh-tool',
          title: t('toolbar.external'),
          'aria-label': t('toolbar.external'),
          disabled: !externalUrl,
          onClick: () => {
            if (externalUrl) window.open(externalUrl, '_blank', 'noopener,noreferrer');
          }
        },
        h(IconExternal)
      ),
      h(
        'button',
        {
          type: 'button',
          className: `dsh-bh-tool${hudPromptOpen || (browserTurnActiveRef.current && sessionRunningRef.current) ? ' active' : ''}`,
          title: t('toolbar.agy'),
          'aria-label': t('toolbar.agy'),
          onClick: () => {
            void toggleHudPrompt();
          }
        },
        h(IconSparkle)
      ),
      renderMoreControl()
    ),

    // Fallback Popover Menu when UI.Menu is absent (e.g. unit test context)
    !UI?.Menu && menuOpen
      ? h(
          'div',
          { className: 'dsh-bh-popover', onMouseDown: (e) => e.stopPropagation(), role: 'menu' },
          h('div', { className: 'dsh-bh-menu-label', role: 'presentation' }, t('menu.section')),
          menuItems
            .filter((item) => item.type !== 'label')
            .map((item) => {
              const checked = menuSelectedIds.includes(item.id);
              return h(
                'button',
                {
                  key: item.id,
                  type: 'button',
                  role: 'menuitem',
                  className: 'dsh-bh-menu-item',
                  onClick: () => handleMenuSelect(item.id)
                },
                h('span', { className: 'dsh-bh-menu-icon' }, item.icon),
                h('span', { className: 'dsh-bh-menu-text' }, item.label),
                checked ? h('span', { className: 'dsh-bh-menu-check' }, h(IconCheck)) : null
              );
            })
        )
      : null,

    // Optional Minimal Handoff Bar (only visible during manual takeover)
    globalHub.handoffMode
      ? h(
          'div',
          { className: 'dsh-bh-handoff-bar' },
          h('span', null, t('handoff.active')),
          h(
            'button',
            {
              type: 'button',
              className: 'dsh-bh-text-btn',
              onClick: () => {
                globalHub.setHandoff(false);
                void postBridge('/bridge/event', { type: 'handoff-resumed', handoffMode: false });
              }
            },
            t('handoff.resume')
          )
        )
      : null,

    errorMsg ? h('div', { className: 'dsh-bh-failure' }, errorMsg) : null,

    // Native Embedded `<webview>` Viewport (1:1 pixel match, zero extra window!)
    h(
      'div',
      { className: 'dsh-bh-content', 'aria-busy': loading },
      isElectronDesktop
        ? h('div', { ref: viewportRef, className: 'dsh-bh-viewport' })
        : h('iframe', {
            ref: iframeRef,
            className: 'dsh-bh-iframe',
            src: pendingUrlRef.current || 'about:blank'
          }),
      !hasTarget ? h('div', { className: 'dsh-bh-placeholder' }, t('empty.start')) : null
    )
  );
}

/**
 * Start background long-poll worker so Host agent tools (`browser_open` etc.) can reach this client anytime.
 */
function startHostBridgeLoop() {
  if (typeof window === 'undefined' || window.__DSH_BH_POLLING__) return () => {};
  window.__DSH_BH_POLLING__ = true;
  let stopped = false;

  (async () => {
    while (!stopped) {
      try {
        const active = (globalHub.activeTabId && globalHub.tabs.get(globalHub.activeTabId)) || null;
        const resp = await postBridge('/bridge/poll', {
          state: {
            handoffMode: globalHub.handoffMode,
            persistMarks: globalHub.persistMarks,
            confirmHighRisk: globalHub.confirmHighRisk,
            ...(active ? { url: active.getUrl(), title: active.getTitle() } : {})
          }
        });

        const commands = Array.isArray(resp?.commands) ? resp.commands : [];
        for (const cmd of commands) {
          try {
            const result = await globalHub.runAgentCommand(cmd.action, cmd.args || {});
            await postBridge('/bridge/result', { requestId: cmd.requestId, ok: true, result });
          } catch (err) {
            await postBridge('/bridge/result', {
              requestId: cmd.requestId,
              ok: false,
              error: err instanceof Error ? err.message : String(err)
            });
          }
        }
      } catch {
        await sleepMs(1200);
      }
    }
  })();

  return () => {
    stopped = true;
    window.__DSH_BH_POLLING__ = false;
  };
}

Object.defineProperty(exports, '__esModule', { value: true });
exports.name = TAB_ID;
exports.inject = ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight'];
exports.apply = function apply(ctx) {
  const t = ctx.locale.bind(NS);
  const isElectronDesktop = Boolean(typeof window !== 'undefined' && window.dshDesktop?.browser);
  globalHub.sidebarRight = ctx.sidebarRight;
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessions'], (inner) => {
      globalHub.sessions = inner.sessions;
      globalHub._notify();
    });
  }

  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-browser-harness: locales');
  ctx.effect(() => startHostBridgeLoop(), 'dsh-browser-harness: bridge loop');

  // Override builtin `browser` tab type cleanly (`priority: 'extension'`, `keepMounted: true` on Desktop)
  ctx.effect(
    () =>
      ctx.sidebarRightTabs.register({
        id: TAB_ID,
        kind: TAB_KIND,
        multiple: true,
        priority: 'extension',
        keepMounted: isElectronDesktop,
        title: () => t('type.label'),
        guide: [
          {
            id: 'new',
            order: 30,
            title: () => t('guide.title'),
            description: () => t('guide.description'),
            icon: IconGlobe
          }
        ]
      }),
    'dsh-browser-harness: right-sidebar tab type'
  );

  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          {
            name: 'sidebar.right.pane.tab',
            key: TAB_ID,
            locale: NS
          },
          BrowserTabBody
        )
      ),
    'dsh-browser-harness: right-sidebar tab body'
  );

  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.right.pane.tab.title', () =>
        ctx.slots.register(
          {
            name: 'sidebar.right.pane.tab.title',
            key: TAB_ID
          },
          BrowserTabTitle
        )
      ),
    'dsh-browser-harness: right-sidebar tab title'
  );

  ctx.effect(
    () =>
      ctx.slots.inject('conversation.session.header.utilities', () =>
        ctx.slots.register(
          {
            name: 'conversation.session.header.utilities',
            id: 'dsh-browser-harness-open',
            order: -5,
            locale: NS,
            inject: () => ({
              openBrowserTab: () => {
                ctx.sidebarRight.openTab(TAB_KIND);
              }
            })
          },
          HeaderOpenBrowserButton
        )
      ),
    'dsh-browser-harness: session header button'
  );
};

return module.exports; } });
