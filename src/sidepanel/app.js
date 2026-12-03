/**
 * Side Panel UI Controller for DeepSeek Browser Harness.
 */

import { MODEL_CATALOG, MSG, QUICK_PROMPTS, RUN_STATUS } from '../shared/constants.js';
import { resolveActiveModel } from '../shared/protocol.js';

const els = {
  statusBadge: document.getElementById('statusBadge'),
  modelSubLabel: document.getElementById('modelSubLabel'),
  btnSomPreview: document.getElementById('btnSomPreview'),
  btnCdpToggle: document.getElementById('btnCdpToggle'),
  btnExport: document.getElementById('btnExport'),
  btnReset: document.getElementById('btnReset'),
  btnSettings: document.getElementById('btnSettings'),
  tabSelect: document.getElementById('tabSelect'),
  btnRefreshTabs: document.getElementById('btnRefreshTabs'),
  timeline: document.getElementById('timeline'),
  dockArea: document.getElementById('dockArea'),
  promptInput: document.getElementById('promptInput'),
  usageStats: document.getElementById('usageStats'),
  btnStopInline: document.getElementById('btnStopInline'),
  btnSend: document.getElementById('btnSend'),

  settingsDrawer: document.getElementById('settingsDrawer'),
  btnCloseSettings: document.getElementById('btnCloseSettings'),
  cfgApiKey: document.getElementById('cfgApiKey'),
  btnToggleKeyVis: document.getElementById('btnToggleKeyVis'),
  cfgBaseUrl: document.getElementById('cfgBaseUrl'),
  cfgModel: document.getElementById('cfgModel'),
  cfgEffort: document.getElementById('cfgEffort'),
  cfgCustomModel: document.getElementById('cfgCustomModel'),
  cfgControlMode: document.getElementById('cfgControlMode'),
  cfgMaxSteps: document.getElementById('cfgMaxSteps'),
  cfgEnableVision: document.getElementById('cfgEnableVision'),
  cfgShowSom: document.getElementById('cfgShowSom'),
  cfgSpotlight: document.getElementById('cfgSpotlight'),
  cfgConfirmRisk: document.getElementById('cfgConfirmRisk'),
  cfgDomainPolicy: document.getElementById('cfgDomainPolicy'),
  cfgBlocklist: document.getElementById('cfgBlocklist'),
  cfgAllowlist: document.getElementById('cfgAllowlist'),
  btnSaveSettings: document.getElementById('btnSaveSettings'),
  saveToast: document.getElementById('saveToast'),

  lightbox: document.getElementById('lightbox'),
  lightboxImg: document.getElementById('lightboxImg')
};

let currentSettings = null;
let currentState = null;
let selectedTabId = null;
let somPreviewActive = false;
/** @type {Set<string>} Preserve expanded state of tool cards across re-renders */
const expandedTools = new Set();

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Safe lightweight Markdown-to-HTML formatter for assistant output.
 */
function renderMarkdown(raw) {
  if (!raw) return '';
  const blocks = [];
  // Extract fenced code blocks first
  let text = String(raw).replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
    const idx = blocks.length;
    blocks.push(`<pre><code class="lang-${escapeHtml(lang)}">${escapeHtml(code.trimEnd())}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  text = escapeHtml(text);

  // Inline code
  text = text.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  // Bold
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  const lines = text.split('\n');
  const htmlParts = [];
  let inList = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^@@CODEBLOCK_\d+@@$/.test(trimmed)) {
      if (inList) {
        htmlParts.push('</ul>');
        inList = false;
      }
      htmlParts.push(trimmed);
      continue;
    }
    if (trimmed.startsWith('### ')) {
      if (inList) { htmlParts.push('</ul>'); inList = false; }
      htmlParts.push(`<h3>${trimmed.slice(4)}</h3>`);
    } else if (trimmed.startsWith('## ')) {
      if (inList) { htmlParts.push('</ul>'); inList = false; }
      htmlParts.push(`<h2>${trimmed.slice(3)}</h2>`);
    } else if (trimmed.startsWith('# ')) {
      if (inList) { htmlParts.push('</ul>'); inList = false; }
      htmlParts.push(`<h1>${trimmed.slice(2)}</h1>`);
    } else if (/^[-*]\s+/.test(trimmed)) {
      if (!inList) {
        htmlParts.push('<ul>');
        inList = true;
      }
      htmlParts.push(`<li>${trimmed.replace(/^[-*]\s+/, '')}</li>`);
    } else if (trimmed === '') {
      if (inList) {
        htmlParts.push('</ul>');
        inList = false;
      }
    } else {
      if (inList) {
        htmlParts.push('</ul>');
        inList = false;
      }
      htmlParts.push(`<p>${line}</p>`);
    }
  }
  if (inList) htmlParts.push('</ul>');

  let finalHtml = htmlParts.join('\n');
  blocks.forEach((b, idx) => {
    finalHtml = finalHtml.replace(`@@CODEBLOCK_${idx}@@`, b);
  });
  return finalHtml;
}

function populateModelCatalog() {
  els.cfgModel.textContent = '';
  for (const m of MODEL_CATALOG) {
    const opt = document.createElement('option');
    opt.value = m.id;
    opt.textContent = m.label;
    els.cfgModel.appendChild(opt);
  }
}

async function loadSettings() {
  const res = await chrome.runtime.sendMessage({ type: MSG.GET_SETTINGS });
  if (res?.ok) {
    currentSettings = res.settings;
    syncSettingsForm(currentSettings);
    updateHeaderSubLabel();
  }
}

function syncSettingsForm(s) {
  els.cfgApiKey.value = s.apiKey || '';
  els.cfgBaseUrl.value = s.baseUrl || 'https://api.deepseek.com';
  els.cfgModel.value = s.model || 'deepseek-flash';
  els.cfgEffort.value = s.reasoningEffort || 'low';
  els.cfgCustomModel.value = s.customModel || '';
  els.cfgControlMode.value = s.controlMode || 'hybrid';
  els.cfgMaxSteps.value = String(s.maxSteps || 30);
  els.cfgEnableVision.checked = s.enableVision !== false;
  els.cfgShowSom.checked = s.showSetOfMarks !== false;
  els.cfgSpotlight.checked = s.spotlightShortcutEnabled !== false;
  els.cfgConfirmRisk.checked = s.confirmHighRisk !== false;
  els.cfgDomainPolicy.value = s.domainPolicy || 'allow-all-except-blocked';
  els.cfgBlocklist.value = (s.domainBlocklist || []).join('\n');
  els.cfgAllowlist.value = (s.domainAllowlist || []).join('\n');
}

function updateHeaderSubLabel() {
  if (!currentSettings) return;
  const active = resolveActiveModel(currentSettings, MODEL_CATALOG);
  const modeLabel =
    currentSettings.controlMode === 'dom-only'
      ? '纯 DOM'
      : currentSettings.controlMode === 'cdp-always'
        ? '全程 CDP'
        : '智能混合';
  els.modelSubLabel.textContent = `${active.id}${active.supportsVision ? ' · 视觉' : ''} · ${modeLabel}`;
}

async function refreshTabList() {
  const res = await chrome.runtime.sendMessage({ type: MSG.LIST_TABS });
  if (!res?.ok) return;

  const tabs = res.tabs || [];
  els.tabSelect.textContent = '';

  const controlledId = currentState?.controlledTabId;
  const activeTab = tabs.find((t) => t.active);

  if (!selectedTabId || !tabs.some((t) => t.id === selectedTabId)) {
    selectedTabId = controlledId || activeTab?.id || tabs[0]?.id || null;
  }

  for (const t of tabs) {
    const opt = document.createElement('option');
    opt.value = String(t.id);
    const shortTitle = t.title.length > 36 ? `${t.title.slice(0, 36)}…` : t.title;
    opt.textContent = `${t.id === controlledId ? '● ' : ''}${shortTitle}${t.cdpAttached ? ' [CDP]' : ''}`;
    if (t.id === selectedTabId) opt.selected = true;
    els.tabSelect.appendChild(opt);
  }

  const selObj = tabs.find((t) => t.id === Number(els.tabSelect.value));
  els.btnCdpToggle.classList.toggle('active', Boolean(selObj?.cdpAttached));
}

function renderStatusBadge(state) {
  const st = state?.status || RUN_STATUS.IDLE;
  const stepInfo = state?.stepCount ? ` · ${state.stepCount}/${state.maxSteps || 30}` : '';

  els.statusBadge.className = 'status-badge';
  if (st === RUN_STATUS.RUNNING) {
    els.statusBadge.classList.add('running');
    els.statusBadge.textContent = `控制中${stepInfo}`;
  } else if ([RUN_STATUS.PAUSED, RUN_STATUS.TAKEOVER, RUN_STATUS.WAITING_HUMAN, RUN_STATUS.WAITING_APPROVAL].includes(st)) {
    els.statusBadge.classList.add('handoff');
    els.statusBadge.textContent =
      st === RUN_STATUS.TAKEOVER
        ? '人工接管中'
        : st === RUN_STATUS.WAITING_APPROVAL
          ? '待安全确认'
          : st === RUN_STATUS.WAITING_HUMAN
            ? '等待人工接力'
            : '已暂停';
  } else if (st === RUN_STATUS.COMPLETED) {
    els.statusBadge.classList.add('completed');
    els.statusBadge.textContent = '已完成';
  } else if (st === RUN_STATUS.ERROR) {
    els.statusBadge.classList.add('error');
    els.statusBadge.textContent = '出错';
  } else {
    els.statusBadge.textContent = '待命';
  }

  const isActive = [
    RUN_STATUS.RUNNING,
    RUN_STATUS.PAUSED,
    RUN_STATUS.TAKEOVER,
    RUN_STATUS.WAITING_APPROVAL,
    RUN_STATUS.WAITING_HUMAN
  ].includes(st);
  els.btnStopInline.classList.toggle('hidden', !isActive);

  if (state?.controlledTabInfo) {
    els.btnCdpToggle.classList.toggle('active', Boolean(state.controlledTabInfo.cdpAttached));
  }

  const u = state?.usageTotals;
  if (u && (u.promptTokens > 0 || u.completionTokens > 0)) {
    els.usageStats.textContent = `输入 ${(u.promptTokens / 1000).toFixed(1)}k (缓存 ${(u.cachedTokens / 1000).toFixed(1)}k) · 输出 ${u.completionTokens}`;
  } else {
    els.usageStats.textContent = '快捷键 Alt+K / ⌘⇧K 唤起网页悬浮栏';
  }
}

function renderDock(state) {
  const st = state?.status || RUN_STATUS.IDLE;
  els.dockArea.textContent = '';

  if (st === RUN_STATUS.RUNNING) {
    els.dockArea.classList.remove('hidden');
    const card = document.createElement('div');
    card.className = 'dock-card';
    card.innerHTML = `<div class="dock-btns">
      <button type="button" class="chip-btn" data-act="pause">⏸ 暂停</button>
      <button type="button" class="chip-btn amber" data-act="takeover">✋ 手动接管页面 (登录/过验证)</button>
      <button type="button" class="chip-btn danger" data-act="stop">■ 停止</button>
    </div>`;
    card.querySelector('[data-act="pause"]').onclick = () => chrome.runtime.sendMessage({ type: MSG.PAUSE_TASK });
    card.querySelector('[data-act="takeover"]').onclick = () => chrome.runtime.sendMessage({ type: MSG.TAKEOVER_TAB });
    card.querySelector('[data-act="stop"]').onclick = () => chrome.runtime.sendMessage({ type: MSG.STOP_TASK });
    els.dockArea.appendChild(card);
    return;
  }

  if (st === RUN_STATUS.PAUSED || st === RUN_STATUS.TAKEOVER) {
    els.dockArea.classList.remove('hidden');
    const card = document.createElement('div');
    card.className = 'dock-card amber';
    card.innerHTML = `
      <div class="dock-title">${st === RUN_STATUS.TAKEOVER ? '✋ 人工接管模式' : '⏸ 任务已暂停'}</div>
      <div class="dock-desc">${
        st === RUN_STATUS.TAKEOVER
          ? '你现在可以直接在网页中登录、输入验证码或调整页面状态。操作完毕后点击下方按钮交回控制权。'
          : '点击继续恢复 DeepSeek 自动执行，也可以补充一句附言指导下一步。'
      }</div>
      <input type="text" class="dock-input" placeholder="可选：给 DeepSeek 补充说明（如：我已登录成功）…" />
      <div class="dock-btns">
        <button type="button" class="chip-btn primary" data-act="resume">▶ 交回 DeepSeek 继续</button>
        <button type="button" class="chip-btn danger" data-act="stop">■ 结束任务</button>
      </div>
    `;
    const noteInput = card.querySelector('.dock-input');
    card.querySelector('[data-act="resume"]').onclick = () =>
      chrome.runtime.sendMessage({ type: MSG.RESUME_TASK, note: noteInput.value });
    card.querySelector('[data-act="stop"]').onclick = () => chrome.runtime.sendMessage({ type: MSG.STOP_TASK });
    els.dockArea.appendChild(card);
    return;
  }

  if (st === RUN_STATUS.WAITING_HUMAN && state.pendingHuman) {
    els.dockArea.classList.remove('hidden');
    const card = document.createElement('div');
    card.className = 'dock-card amber';
    card.innerHTML = `
      <div class="dock-title">🤝 DeepSeek 请求你协助 (${escapeHtml(state.pendingHuman.category || 'handoff')})</div>
      <div class="dock-desc">${escapeHtml(state.pendingHuman.prompt)}</div>
      <input type="text" class="dock-input" placeholder="输入回复或留空直接点击「已完成，继续」…" />
      <div class="dock-btns">
        <button type="button" class="chip-btn primary" data-act="reply">✓ 已完成，继续执行</button>
        <button type="button" class="chip-btn danger" data-act="stop">■ 停止</button>
      </div>
    `;
    const replyInput = card.querySelector('.dock-input');
    const submitReply = () =>
      chrome.runtime.sendMessage({
        type: MSG.RESOLVE_HUMAN,
        reply: replyInput.value.trim() || '我已在页面中完成操作，请重新观察页面并继续。'
      });
    card.querySelector('[data-act="reply"]').onclick = submitReply;
    replyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitReply();
    });
    card.querySelector('[data-act="stop"]').onclick = () => chrome.runtime.sendMessage({ type: MSG.STOP_TASK });
    els.dockArea.appendChild(card);
    return;
  }

  if (st === RUN_STATUS.WAITING_APPROVAL && state.pendingApproval) {
    const appr = state.pendingApproval;
    els.dockArea.classList.remove('hidden');
    const card = document.createElement('div');
    card.className = 'dock-card amber';
    card.innerHTML = `
      <div class="dock-title">🛡 安全护栏确认 (${escapeHtml(appr.toolName)})</div>
      <div class="dock-desc">${escapeHtml(appr.reason || '请确认是否允许执行该敏感操作')}</div>
      <div class="dock-btns">
        <button type="button" class="chip-btn primary" data-act="once">允许本次</button>
        ${appr.hostname ? `<button type="button" class="chip-btn amber" data-act="domain">本会话信任 ${escapeHtml(appr.hostname)}</button>` : ''}
        <button type="button" class="chip-btn danger" data-act="deny">拒绝</button>
      </div>
    `;
    card.querySelector('[data-act="once"]').onclick = () =>
      chrome.runtime.sendMessage({ type: MSG.RESOLVE_APPROVAL, decision: 'allow_once' });
    const domainBtn = card.querySelector('[data-act="domain"]');
    if (domainBtn) {
      domainBtn.onclick = () =>
        chrome.runtime.sendMessage({ type: MSG.RESOLVE_APPROVAL, decision: 'allow_domain' });
    }
    card.querySelector('[data-act="deny"]').onclick = () =>
      chrome.runtime.sendMessage({ type: MSG.RESOLVE_APPROVAL, decision: 'deny' });
    els.dockArea.appendChild(card);
    return;
  }

  els.dockArea.classList.add('hidden');
}

function renderTimeline(state) {
  const items = state?.timeline || [];
  const nearBottom =
    els.timeline.scrollHeight - els.timeline.scrollTop - els.timeline.clientHeight < 90;

  els.timeline.textContent = '';

  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';

    const hasKey = Boolean((currentSettings?.apiKey || '').trim());
    const keyBanner = !hasKey
      ? `<div class="key-alert">
          <span>尚未配置 DeepSeek API Key</span>
          <button type="button" class="chip-btn amber" id="btnQuickSetup">去填写 ⚙</button>
         </div>`
      : '';

    empty.innerHTML = `
      <div class="welcome-hero">
        <h3>像 AGY 一样让 DeepSeek 接管浏览器</h3>
        <p>支持发光边框接管态、动画光标、Set-of-Marks 视觉标注与按需 CDP 混合控制。遇到登录或验证码可一键「手动接管」无缝接力。</p>
      </div>
      ${keyBanner}
      <div class="preset-grid" id="presetGrid"></div>
    `;

    const quickSetupBtn = empty.querySelector('#btnQuickSetup');
    if (quickSetupBtn) {
      quickSetupBtn.onclick = () => els.settingsDrawer.classList.remove('hidden');
    }

    const grid = empty.querySelector('#presetGrid');
    for (const p of QUICK_PROMPTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'preset-card';
      btn.innerHTML = `
        <div class="preset-icon">${p.icon}</div>
        <div>
          <div class="preset-title">${escapeHtml(p.title)}</div>
          <div class="preset-desc">${escapeHtml(p.prompt)}</div>
        </div>
      `;
      btn.onclick = () => submitPrompt(p.prompt);
      grid.appendChild(btn);
    }

    els.timeline.appendChild(empty);
    return;
  }

  for (const item of items) {
    if (item.type === 'user') {
      const div = document.createElement('div');
      div.className = 'msg-user';
      div.textContent = item.text;
      els.timeline.appendChild(div);
      continue;
    }

    if (item.type === 'assistant') {
      const hasReasoning = Boolean(item.reasoning);
      const hasContent = Boolean(item.content);
      if (!hasReasoning && !hasContent && !item.streaming) continue;

      const card = document.createElement('div');
      card.className = 'msg-assistant';

      if (hasReasoning || item.streaming) {
        const details = document.createElement('details');
        details.className = 'thinking-box';
        if (item.streaming && !hasContent) details.open = true;

        const summary = document.createElement('summary');
        summary.innerHTML = `${item.streaming ? '<span class="stream-pulse"></span>' : '✦'} <span>${
          item.streaming && !hasContent ? 'DeepSeek 思考规划中…' : '思考过程 (Thinking)'
        }</span>`;
        details.appendChild(summary);

        if (hasReasoning) {
          const body = document.createElement('div');
          body.className = 'thinking-body';
          body.textContent = item.reasoning;
          details.appendChild(body);
        }
        card.appendChild(details);
      }

      if (hasContent) {
        const md = document.createElement('div');
        md.className = 'md-content';
        md.innerHTML = renderMarkdown(item.content);
        card.appendChild(md);
      }

      els.timeline.appendChild(card);
      continue;
    }

    if (item.type === 'tool') {
      const card = document.createElement('div');
      const isExpanded = expandedTools.has(item.id);
      card.className = `tool-card status-${item.status}${isExpanded ? ' expanded' : ''}`;

      const icon =
        item.status === 'running'
          ? '⏳'
          : item.status === 'done'
            ? '✓'
            : item.status === 'denied'
              ? '🛡'
              : '⚠';

      const header = document.createElement('div');
      header.className = 'tool-header';
      header.innerHTML = `
        <span class="tool-status-icon">${icon}</span>
        <span class="tool-summary">${escapeHtml(item.summary)}</span>
        ${item.usedCdp ? '<span class="cdp-pill">CDP</span>' : ''}
        <span class="tool-dur">${item.durationMs ? `${(item.durationMs / 1000).toFixed(1)}s` : ''}</span>
      `;
      header.onclick = () => {
        if (expandedTools.has(item.id)) expandedTools.delete(item.id);
        else expandedTools.add(item.id);
        card.classList.toggle('expanded');
      };
      card.appendChild(header);

      if (item.screenshotDataUrl) {
        const shotWrap = document.createElement('div');
        shotWrap.className = 'tool-shot-wrap';
        const img = document.createElement('img');
        img.className = 'tool-shot-img';
        img.src = item.screenshotDataUrl;
        img.alt = item.summary;
        img.onclick = (e) => {
          e.stopPropagation();
          els.lightboxImg.src = item.screenshotDataUrl;
          els.lightbox.classList.remove('hidden');
        };
        shotWrap.appendChild(img);
        card.appendChild(shotWrap);
      }

      const detailBox = document.createElement('div');
      detailBox.className = 'tool-details';
      detailBox.textContent = `Tool: ${item.toolName}\nArgs: ${JSON.stringify(item.args, null, 2)}\n\nOutput:\n${item.outputPreview || '(running...)'}`;
      card.appendChild(detailBox);

      els.timeline.appendChild(card);
      continue;
    }

    if (item.type === 'system') {
      const sys = document.createElement('div');
      sys.className = `msg-system ${item.level || 'info'}`;
      sys.textContent = item.text;
      els.timeline.appendChild(sys);
    }
  }

  if (nearBottom) {
    els.timeline.scrollTop = els.timeline.scrollHeight;
  }
}

function applyState(state) {
  currentState = state;
  if (state?.controlledTabId) {
    selectedTabId = state.controlledTabId;
  }
  renderStatusBadge(state);
  renderDock(state);
  renderTimeline(state);
}

async function submitPrompt(overridePrompt) {
  const prompt = (overridePrompt ?? els.promptInput.value).trim();
  if (!prompt) return;

  if (!currentSettings?.apiKey?.trim()) {
    els.settingsDrawer.classList.remove('hidden');
    els.cfgApiKey.focus();
    return;
  }

  if (!overridePrompt) {
    els.promptInput.value = '';
  }

  const targetTabId = Number(els.tabSelect.value) || selectedTabId || null;
  await chrome.runtime.sendMessage({
    type: MSG.START_TASK,
    prompt,
    tabId: targetTabId
  });
}

function exportSessionMarkdown() {
  if (!currentState?.timeline?.length) return;
  const lines = [
    `# DeepSeek Browser Harness 会话记录`,
    `- 时间: ${new Date().toLocaleString()}`,
    `- 模型: ${currentState.activeModel?.id || currentSettings?.model || 'deepseek-flash'}`,
    `- 步数: ${currentState.stepCount}`,
    ''
  ];

  for (const item of currentState.timeline) {
    if (item.type === 'user') {
      lines.push(`## 👤 用户\n\n${item.text}\n`);
    } else if (item.type === 'assistant') {
      if (item.reasoning) {
        lines.push(`### 💭 DeepSeek 思考\n\n\`\`\`text\n${item.reasoning}\n\`\`\`\n`);
      }
      if (item.content) {
        lines.push(`## 🤖 DeepSeek\n\n${item.content}\n`);
      }
    } else if (item.type === 'tool') {
      lines.push(
        `- **🔧 ${item.summary}** (\`${item.toolName}\`, ${item.status}${item.usedCdp ? ', CDP' : ''})\n  - Args: \`${JSON.stringify(item.args)}\``
      );
    }
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `deepseek-harness-${Date.now()}.md`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Event Listeners
els.btnSend.addEventListener('click', () => submitPrompt());

els.promptInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submitPrompt();
  }
});

els.btnStopInline.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: MSG.STOP_TASK });
});

els.btnReset.addEventListener('click', async () => {
  expandedTools.clear();
  const res = await chrome.runtime.sendMessage({ type: MSG.RESET_SESSION });
  if (res?.state) applyState(res.state);
});

els.btnExport.addEventListener('click', exportSessionMarkdown);

els.btnSettings.addEventListener('click', () => {
  els.settingsDrawer.classList.remove('hidden');
});

els.btnCloseSettings.addEventListener('click', () => {
  els.settingsDrawer.classList.add('hidden');
});

els.btnToggleKeyVis.addEventListener('click', () => {
  const isPwd = els.cfgApiKey.type === 'password';
  els.cfgApiKey.type = isPwd ? 'text' : 'password';
  els.btnToggleKeyVis.textContent = isPwd ? '隐藏' : '显示';
});

els.btnSaveSettings.addEventListener('click', async () => {
  const next = {
    apiKey: els.cfgApiKey.value.trim(),
    baseUrl: els.cfgBaseUrl.value.trim() || 'https://api.deepseek.com',
    model: els.cfgModel.value,
    reasoningEffort: els.cfgEffort.value,
    customModel: els.cfgCustomModel.value.trim(),
    controlMode: els.cfgControlMode.value,
    maxSteps: Math.max(3, Math.min(100, Number(els.cfgMaxSteps.value) || 30)),
    enableVision: els.cfgEnableVision.checked,
    showSetOfMarks: els.cfgShowSom.checked,
    spotlightShortcutEnabled: els.cfgSpotlight.checked,
    confirmHighRisk: els.cfgConfirmRisk.checked,
    domainPolicy: els.cfgDomainPolicy.value,
    domainBlocklist: els.cfgBlocklist.value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean),
    domainAllowlist: els.cfgAllowlist.value
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
  };

  const res = await chrome.runtime.sendMessage({ type: MSG.SAVE_SETTINGS, settings: next });
  if (res?.ok) {
    currentSettings = res.settings;
    updateHeaderSubLabel();
    renderTimeline(currentState);
    els.saveToast.textContent = '✓ 已保存';
    setTimeout(() => {
      els.saveToast.textContent = '';
      els.settingsDrawer.classList.add('hidden');
    }, 650);
  }
});

els.tabSelect.addEventListener('change', () => {
  selectedTabId = Number(els.tabSelect.value) || null;
  refreshTabList();
});

els.btnRefreshTabs.addEventListener('click', refreshTabList);

els.btnSomPreview.addEventListener('click', async () => {
  somPreviewActive = !somPreviewActive;
  els.btnSomPreview.classList.toggle('active', somPreviewActive);
  await chrome.runtime.sendMessage({
    type: MSG.TOGGLE_SOM_PREVIEW,
    tabId: Number(els.tabSelect.value) || selectedTabId,
    show: somPreviewActive
  });
});

els.btnCdpToggle.addEventListener('click', async () => {
  const tabId = Number(els.tabSelect.value) || selectedTabId;
  const res = await chrome.runtime.sendMessage({
    type: MSG.TOGGLE_CDP,
    tabId
  });
  if (res?.ok) {
    els.btnCdpToggle.classList.toggle('active', Boolean(res.attached));
    refreshTabList();
  }
});

els.lightbox.addEventListener('click', () => {
  els.lightbox.classList.add('hidden');
  els.lightboxImg.src = '';
});

// Boot & connect live stream port to Background Service Worker
(async function init() {
  populateModelCatalog();
  await loadSettings();

  const port = chrome.runtime.connect({ name: 'dsh-sidepanel' });
  port.onMessage.addListener((msg) => {
    if (msg?.type === MSG.STATE_UPDATE && msg.state) {
      applyState(msg.state);
      refreshTabList();
    }
  });

  const initRes = await chrome.runtime.sendMessage({ type: MSG.GET_STATE });
  if (initRes?.ok) {
    applyState(initRes.state);
  }
  await refreshTabList();
})();
