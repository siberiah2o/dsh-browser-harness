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

export const WEBVIEW_PAGE_AGENT_BOOTSTRAP = `(() => {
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
