/**
 * Hybrid Browser Tool Executor (Background Service Worker side).
 *
 * Bridges:
 * - Content Script DOM Engine + AGY Visual Overlay (Set-of-Marks, AI Cursor, HUD)
 * - `chrome.tabs` navigation & multi-tab switching
 * - `chrome.tabs.captureVisibleTab` + `OffscreenCanvas` smart JPEG resizing for `deepseek-flash` Vision
 * - On-demand `CdpManager` (`chrome.debugger`) escalation
 * - Security Guardrails (`evaluateUrlPolicy` + `classifyActionRisk`)
 */

import { MSG } from '../shared/constants.js';
import { sleep } from '../shared/protocol.js';
import { classifyActionRisk, evaluateUrlPolicy } from '../shared/security.js';

const MAX_SCREENSHOT_DIM = 1280;
const JPEG_QUALITY = 0.76;

export class HybridToolExecutor {
  /**
   * @param {object} deps
   * @param {import('../background/cdp-manager.js').CdpManager} deps.cdpManager
   */
  constructor({ cdpManager }) {
    this.cdpManager = cdpManager;
    /** @type {Map<number, Map<number, object>>} Cached last observed element metas per tabId */
    this.tabRefCache = new Map();
  }

  async getTabBrief(tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      return {
        id: tab.id,
        title: tab.title || '',
        url: tab.url || '',
        favIconUrl: tab.favIconUrl || '',
        cdpAttached: this.cdpManager.isAttached(tab.id)
      };
    } catch {
      return null;
    }
  }

  /**
   * Ensure `content/bundle.js` is alive on `tabId` (handles tabs opened before extension reload).
   */
  async ensureContentScript(tabId) {
    try {
      const pong = await chrome.tabs.sendMessage(tabId, { type: MSG.CS_PING });
      if (pong?.ok) return true;
    } catch {
      // Not injected yet; inject dynamically below
    }

    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/bundle.js']
    });
    await sleep(60);
    return true;
  }

  async sendToTab(tabId, message) {
    await this.ensureContentScript(tabId);
    return chrome.tabs.sendMessage(tabId, message);
  }

  async onRunStatusChanged(tabId, status, extra = {}) {
    if (!tabId) return;
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab?.url || /^(chrome|edge|about|chrome-extension):/i.test(tab.url)) return;
      await this.ensureContentScript(tabId);
      await chrome.tabs.sendMessage(tabId, {
        type: MSG.CS_OVERLAY_STATE,
        status,
        ...extra
      });
    } catch {
      // Ignore if tab cannot receive content scripts (e.g., chrome://newtab before navigation)
    }
  }

  /**
   * Wait until `tabId` finishes loading (`status === 'complete'`), up to `timeoutMs`.
   */
  async waitForTabComplete(tabId, timeoutMs = 12000, signal) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === 'complete') {
          await sleep(250, signal);
          return tab;
        }
      } catch {
        break;
      }
      await sleep(200, signal);
    }
    return chrome.tabs.get(tabId).catch(() => null);
  }

  /**
   * Capture visible tab screenshot and downscale via `OffscreenCanvas` so `deepseek-flash`
   * receives crisp, fast, token-efficient JPEG data URLs.
   */
  async captureViewportScreenshot(tabId, { hideHud = true } = {}) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab || !tab.active) {
        await chrome.tabs.update(tabId, { active: true });
        await sleep(120);
      }

      if (hideHud) {
        await chrome.tabs.sendMessage(tabId, { type: MSG.CS_HIDE_HUD_FOR_SHOT }).catch(() => {});
        await sleep(35);
      }

      const rawDataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
        format: 'jpeg',
        quality: 82
      });

      if (hideHud) {
        await chrome.tabs.sendMessage(tabId, { type: MSG.CS_RESTORE_HUD_AFTER_SHOT }).catch(() => {});
      }

      if (!rawDataUrl) return null;
      return await this._downscaleDataUrl(rawDataUrl);
    } catch {
      if (hideHud) {
        await chrome.tabs.sendMessage(tabId, { type: MSG.CS_RESTORE_HUD_AFTER_SHOT }).catch(() => {});
      }
      return null;
    }
  }

  async _downscaleDataUrl(dataUrl) {
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') {
      return dataUrl;
    }
    try {
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      const bmp = await createImageBitmap(blob);

      let targetW = bmp.width;
      let targetH = bmp.height;
      const longest = Math.max(targetW, targetH);
      if (longest > MAX_SCREENSHOT_DIM) {
        const scale = MAX_SCREENSHOT_DIM / longest;
        targetW = Math.max(1, Math.round(targetW * scale));
        targetH = Math.max(1, Math.round(targetH * scale));
      }

      const canvas = new OffscreenCanvas(targetW, targetH);
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bmp, 0, 0, targetW, targetH);
      bmp.close();

      const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
      const buf = await outBlob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let binary = '';
      const chunkSize = 0x8000;
      for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
      }
      return `data:image/jpeg;base64,${btoa(binary)}`;
    } catch {
      return dataUrl;
    }
  }

  /**
   * Check URL security policy & prompt approval if required.
   */
  async _enforceUrlPolicy(url, ctx) {
    const check = evaluateUrlPolicy(url, ctx.settings, ctx.sessionApprovedHosts);
    if (check.allowed) return { ok: true };

    if (check.requiresApproval && ctx.requestApproval) {
      const res = await ctx.requestApproval({
        toolName: 'domain_access',
        hostname: check.hostname,
        riskLevel: 'high',
        reason: check.reason,
        args: { url }
      });
      if (res.decision === 'allow_once' || res.decision === 'allow_domain') {
        return { ok: true };
      }
      return {
        ok: false,
        denied: true,
        reason: `用户拒绝访问受限域名 "${check.hostname}"${res.userNote ? `（备注: ${res.userNote}）` : ''}`
      };
    }

    return { ok: false, reason: check.reason };
  }

  /**
   * Check high-risk action policy & prompt approval if required.
   */
  async _enforceActionRisk(toolName, args, elementMeta, tabUrl, ctx) {
    const risk = classifyActionRisk(toolName, args, elementMeta, ctx.settings);
    if (!risk.highRisk) return { ok: true };

    let hostname = '';
    try {
      hostname = new URL(tabUrl).hostname;
    } catch {
      // Ignore
    }

    const res = await ctx.requestApproval({
      toolName,
      hostname,
      riskLevel: risk.riskLevel,
      reason: risk.reason,
      args
    });

    if (res.decision === 'allow_once' || res.decision === 'allow_domain') {
      return { ok: true };
    }

    return {
      ok: false,
      denied: true,
      reason: `用户拒绝了高敏操作 (${toolName})${res.userNote ? `：${res.userNote}` : '。请询问用户下一步意图或调整方案。'}`
    };
  }

  /**
   * Execute a single tool call from `AgentLoop`.
   */
  async executeTool(call, ctx) {
    const { name, args = {} } = call;
    let tabId = ctx.tabId;

    // Multi-tab management works even before content script injection
    if (name === 'browser_tabs') {
      return this._handleTabsTool(args, ctx);
    }

    if (!tabId) {
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (!active?.id) {
        return { isError: true, output: '未找到可用的浏览器标签页。' };
      }
      tabId = active.id;
      ctx.updateTabId(tabId, await this.getTabBrief(tabId));
    }

    // Navigation works even when starting on `chrome://newtab`!
    if (name === 'browser_navigate') {
      return this._handleNavigateTool(tabId, args, ctx);
    }

    const currentTab = await chrome.tabs.get(tabId);
    const urlCheck = await this._enforceUrlPolicy(currentTab?.url || '', ctx);
    if (!urlCheck.ok) {
      return {
        isError: !urlCheck.denied,
        denied: Boolean(urlCheck.denied),
        output: urlCheck.reason,
        preview: urlCheck.reason
      };
    }

    // Auto-attach CDP if user selected `cdp-always` mode
    if (ctx.settings.controlMode === 'cdp-always' && !this.cdpManager.isAttached(tabId)) {
      await this.cdpManager.attach(tabId).catch(() => {});
    }

    if (name === 'browser_cdp_diagnostics') {
      return this._handleCdpDiagnostics(tabId, args);
    }

    if (name === 'browser_evaluate_js') {
      const riskCheck = await this._enforceActionRisk(name, args, null, currentTab.url, ctx);
      if (!riskCheck.ok) {
        return { denied: true, output: riskCheck.reason, preview: riskCheck.reason };
      }
      return this._handleEvaluateJs(tabId, args);
    }

    if (name === 'browser_observe') {
      return this._performObservation(tabId, args, ctx);
    }

    if (name === 'browser_wait') {
      return this._handleWaitTool(tabId, args, ctx);
    }

    // Interactive DOM / Hybrid actions (`click`, `type`, `press_key`, `scroll`, `select`, `hover`)
    const cachedMeta = args.ref != null ? this.tabRefCache.get(tabId)?.get(Number(args.ref)) || null : null;
    const riskCheck = await this._enforceActionRisk(name, args, cachedMeta, currentTab.url, ctx);
    if (!riskCheck.ok) {
      return { denied: true, output: riskCheck.reason, preview: riskCheck.reason };
    }

    return this._handleInteractiveAction(tabId, name, args, cachedMeta, ctx);
  }

  async _performObservation(tabId, args, ctx) {
    const showMarks = ctx.settings.showSetOfMarks !== false;
    const obs = await this.sendToTab(tabId, {
      type: MSG.CS_OBSERVE,
      includeText: args.includeText !== false,
      focusSelector: args.focusSelector || '',
      renderMarks: showMarks
    });

    if (!obs?.ok) {
      return {
        isError: true,
        output: obs?.error || '页面观测失败',
        preview: obs?.error || '页面观测失败'
      };
    }

    const refMap = new Map();
    for (const m of obs.data.marks || []) {
      refMap.set(Number(m.ref), m);
    }
    this.tabRefCache.set(tabId, refMap);

    let screenshotDataUrl = null;
    if (ctx.supportsVision) {
      screenshotDataUrl = await this.captureViewportScreenshot(tabId, { hideHud: true });
    }

    const tabInfo = await this.getTabBrief(tabId);
    return {
      output: obs.data.formattedText,
      preview: `已建立 ${obs.data.marks.length} 个交互元素索引 · ${obs.data.title || obs.data.url}`,
      screenshotDataUrl,
      screenshotCaption: `${obs.data.title || obs.data.url} (${obs.data.marks.length} 个 [ref] 元素)`,
      tabInfo
    };
  }

  async _handleNavigateTool(tabId, args, ctx) {
    const navAction = args.action || 'goto';
    if (navAction === 'goto') {
      let targetUrl = (args.url || '').trim();
      if (!targetUrl) {
        return { isError: true, output: 'browser_navigate 的 goto 操作需要提供 url 参数。' };
      }
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(targetUrl)) {
        targetUrl = `https://${targetUrl}`;
      }

      const policy = await this._enforceUrlPolicy(targetUrl, ctx);
      if (!policy.ok) {
        return {
          isError: !policy.denied,
          denied: Boolean(policy.denied),
          output: policy.reason,
          preview: policy.reason
        };
      }

      await chrome.tabs.update(tabId, { url: targetUrl, active: true });
    } else if (navAction === 'back') {
      await chrome.tabs.goBack(tabId);
    } else if (navAction === 'forward') {
      await chrome.tabs.goForward(tabId);
    } else if (navAction === 'reload') {
      await chrome.tabs.reload(tabId);
    }

    await sleep(300, ctx.signal);
    const updatedTab = await this.waitForTabComplete(tabId, 14000, ctx.signal);

    // Re-sync overlay halo onto newly loaded page and automatically observe it!
    await this.onRunStatusChanged(tabId, 'running', {});
    const obsRes = await this._performObservation(tabId, { includeText: true }, ctx).catch(() => null);

    if (obsRes && !obsRes.isError) {
      return {
        output: `导航完成 (${navAction}) -> ${updatedTab?.url || args.url || ''}\n\n${obsRes.output}`,
        preview: `已跳转至 ${updatedTab?.title || updatedTab?.url || args.url}`,
        screenshotDataUrl: obsRes.screenshotDataUrl,
        screenshotCaption: obsRes.screenshotCaption,
        tabInfo: obsRes.tabInfo
      };
    }

    const tabInfo = await this.getTabBrief(tabId);
    return {
      output: `已导航至 ${updatedTab?.url || args.url || navAction}`,
      preview: `已导航至 ${updatedTab?.url || args.url || navAction}`,
      tabInfo
    };
  }

  async _handleInteractiveAction(tabId, toolName, args, cachedMeta, ctx) {
    const forceCdp =
      ctx.settings.controlMode === 'cdp-always' ||
      (ctx.settings.controlMode !== 'dom-only' && Boolean(args.useCdp));

    // Animate AGY AI Cursor to target coordinates first for delightful visual feedback!
    const targetX = cachedMeta?.rect?.centerX ?? args.x;
    const targetY = cachedMeta?.rect?.centerY ?? args.y;
    if (typeof targetX === 'number' && typeof targetY === 'number') {
      await this.sendToTab(tabId, {
        type: MSG.CS_CURSOR_MOVE,
        x: targetX,
        y: targetY,
        label: args.reason || this._shortActionBadge(toolName, args),
        ripple: toolName === 'browser_click'
      }).catch(() => {});
      await sleep(220, ctx.signal);
    }

    let usedCdp = false;
    let actionMsg = '';

    if (forceCdp && ['browser_click', 'browser_type', 'browser_press_key'].includes(toolName)) {
      usedCdp = true;
      if (toolName === 'browser_click') {
        if (typeof targetX !== 'number' || typeof targetY !== 'number') {
          return { isError: true, output: 'CDP 点击需要有效的最新 [ref] 或 (x, y) 坐标，请先调用 browser_observe。' };
        }
        await this.cdpManager.clickAt(tabId, targetX, targetY, { doubleClick: Boolean(args.doubleClick) });
        actionMsg = `已通过 CDP 真实鼠标事件点击 (${targetX}, ${targetY})`;
      } else if (toolName === 'browser_type') {
        await this.cdpManager.typeText(tabId, {
          x: targetX,
          y: targetY,
          text: args.text,
          clearFirst: args.clearFirst !== false,
          pressEnter: Boolean(args.pressEnter)
        });
        actionMsg = `已通过 CDP 输入文本 (${String(args.text || '').length} 字符)`;
      } else if (toolName === 'browser_press_key') {
        await this.cdpManager.pressKey(tabId, args.key);
        actionMsg = `已通过 CDP 按下按键 "${args.key}"`;
      }
    } else {
      const domRes = await this.sendToTab(tabId, {
        type: MSG.CS_ACTION,
        toolName,
        args
      });

      if (!domRes?.ok) {
        // Smart Hybrid Escalation: if DOM action requests CDP fallback and mode allows it, escalate automatically!
        if (domRes?.needsCdpFallback && ctx.settings.controlMode === 'hybrid' && typeof domRes.x === 'number') {
          usedCdp = true;
          if (toolName === 'browser_click') {
            await this.cdpManager.clickAt(tabId, domRes.x, domRes.y, { doubleClick: Boolean(args.doubleClick) });
            actionMsg = `DOM 检测到复杂组件，已自动升级为 CDP 硬件点击 (${domRes.x}, ${domRes.y})`;
          } else if (toolName === 'browser_type') {
            await this.cdpManager.typeText(tabId, {
              x: domRes.x,
              y: domRes.y,
              text: args.text,
              clearFirst: args.clearFirst !== false,
              pressEnter: Boolean(args.pressEnter)
            });
            actionMsg = `已自动升级为 CDP 输入文本`;
          }
        } else {
          return {
            isError: true,
            output: domRes?.error || `动作执行失败 (${toolName})`,
            preview: domRes?.error || `动作执行失败 (${toolName})`
          };
        }
      } else {
        actionMsg = domRes.message || `已完成 ${toolName}`;
        // If Canvas was clicked in hybrid mode, also dispatch real CDP click so Canvas hit listeners fire!
        if (domRes.needsCdpFallback && ctx.settings.controlMode === 'hybrid' && toolName === 'browser_click') {
          try {
            await this.cdpManager.clickAt(tabId, domRes.x, domRes.y, { doubleClick: Boolean(args.doubleClick) });
            usedCdp = true;
            actionMsg += ' (已同步派发 CDP Canvas 坐标点击)';
          } catch {
            // Keep DOM result if CDP attach was declined
          }
        }
      }
    }

    // Wait briefly for UI transitions, SPA route changes, or full-page navigation
    await sleep(toolName === 'browser_scroll' ? 420 : 380, ctx.signal);
    await this.waitForTabComplete(tabId, 5000, ctx.signal);
    await this.onRunStatusChanged(tabId, 'running', {});

    // Auto-refresh Set-of-Marks & optional screenshot on scroll or Enter/click so next turn has fresh refs!
    if (toolName === 'browser_scroll' || toolName === 'browser_click' || args.pressEnter) {
      const postObs = await this._performObservation(tabId, { includeText: toolName === 'browser_scroll' }, ctx).catch(
        () => null
      );
      if (postObs && !postObs.isError) {
        return {
          output: `${actionMsg}\n\n[动作后最新页面观测]\n${postObs.output}`,
          preview: actionMsg,
          screenshotDataUrl: postObs.screenshotDataUrl,
          screenshotCaption: `${actionMsg} 后的页面状态`,
          usedCdp,
          tabInfo: postObs.tabInfo
        };
      }
    }

    const tabInfo = await this.getTabBrief(tabId);
    return {
      output: actionMsg,
      preview: actionMsg,
      usedCdp,
      tabInfo
    };
  }

  async _handleWaitTool(tabId, args, ctx) {
    const seconds = Math.min(10, Math.max(0.5, Number(args.seconds) || 2));
    const totalMs = Math.round(seconds * 1000);
    const waitForText = (args.waitForText || '').trim();

    if (!waitForText) {
      await sleep(totalMs, ctx.signal);
      return {
        output: `已等待 ${seconds} 秒`,
        preview: `已等待 ${seconds} 秒`
      };
    }

    const started = Date.now();
    while (Date.now() - started < totalMs) {
      const obs = await this.sendToTab(tabId, {
        type: MSG.CS_OBSERVE,
        includeText: true,
        renderMarks: ctx.settings.showSetOfMarks !== false
      }).catch(() => null);

      if (obs?.ok && obs.data?.formattedText?.includes(waitForText)) {
        return {
          output: `已在页面中检测到目标文本 "${waitForText}"。\n\n${obs.data.formattedText}`,
          preview: `已检测到 "${waitForText}"`
        };
      }
      await sleep(400, ctx.signal);
    }

    return {
      output: `等待 ${seconds} 秒后仍未检测到文本 "${waitForText}"`,
      preview: `等待超时（未出现 "${waitForText}"）`
    };
  }

  async _handleTabsTool(args, ctx) {
    const action = args.action || 'list';

    if (action === 'list') {
      const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
      const lines = tabs.map(
        (t) =>
          `- tabId=${t.id}${t.id === ctx.tabId ? ' [当前受控]' : ''}${t.active ? ' [前台激活]' : ''} | "${t.title || ''}" | ${t.url || ''}`
      );
      return {
        output: `当前窗口共有 ${tabs.length} 个标签页:\n${lines.join('\n')}`,
        preview: `列出 ${tabs.length} 个标签页`
      };
    }

    if (action === 'switch') {
      const targetId = Number(args.tabId);
      if (!targetId) return { isError: true, output: 'switch 需要提供目标 tabId。' };
      const tab = await chrome.tabs.update(targetId, { active: true });
      if (ctx.tabId && ctx.tabId !== targetId) {
        await this.onRunStatusChanged(ctx.tabId, 'idle', {});
      }
      const brief = await this.getTabBrief(targetId);
      ctx.updateTabId(targetId, brief);
      await this.onRunStatusChanged(targetId, 'running', {});
      return {
        output: `已切换受控标签页至 tabId=${targetId} ("${tab?.title || ''}" - ${tab?.url || ''})，请调用 browser_observe 观察该页内容。`,
        preview: `已切换至标签页 #${targetId} (${tab?.title || ''})`,
        tabInfo: brief
      };
    }

    if (action === 'open') {
      let targetUrl = (args.url || 'https://www.google.com').trim();
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(targetUrl)) {
        targetUrl = `https://${targetUrl}`;
      }
      const policy = await this._enforceUrlPolicy(targetUrl, ctx);
      if (!policy.ok) {
        return { denied: Boolean(policy.denied), isError: !policy.denied, output: policy.reason, preview: policy.reason };
      }
      if (ctx.tabId) {
        await this.onRunStatusChanged(ctx.tabId, 'idle', {});
      }
      const created = await chrome.tabs.create({ url: targetUrl, active: true });
      await this.waitForTabComplete(created.id, 12000, ctx.signal);
      const brief = await this.getTabBrief(created.id);
      ctx.updateTabId(created.id, brief);
      await this.onRunStatusChanged(created.id, 'running', {});
      return {
        output: `已新建并切换至标签页 tabId=${created.id} (${targetUrl})，请调用 browser_observe 观察新页面。`,
        preview: `新建标签页 #${created.id}`,
        tabInfo: brief
      };
    }

    if (action === 'close') {
      const closeId = Number(args.tabId || ctx.tabId);
      if (!closeId) return { isError: true, output: '未指定要关闭的 tabId。' };
      await chrome.tabs.remove(closeId);
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      const brief = active?.id ? await this.getTabBrief(active.id) : null;
      if (active?.id) {
        ctx.updateTabId(active.id, brief);
      }
      return {
        output: `已关闭标签页 #${closeId}${active?.id ? `，当前激活标签页为 #${active.id} (${active.url})` : ''}`,
        preview: `已关闭标签页 #${closeId}`,
        tabInfo: brief
      };
    }

    return { isError: true, output: `未知的 browser_tabs action: ${action}` };
  }

  async _handleCdpDiagnostics(tabId, args) {
    if (args.action === 'detach') {
      await this.cdpManager.detach(tabId);
      const tabInfo = await this.getTabBrief(tabId);
      return {
        output: '已卸载 Chrome Debugger (CDP)，恢复无调试条轻量模式。',
        preview: '已卸载 CDP 调试器',
        tabInfo
      };
    }

    if (args.action === 'attach_and_read' && !this.cdpManager.isAttached(tabId)) {
      await this.cdpManager.attach(tabId);
      await sleep(300);
    }

    const diag = this.cdpManager.getDiagnostics(tabId);
    const tabInfo = await this.getTabBrief(tabId);
    const consoleSection =
      diag.consoleLogs.length > 0
        ? diag.consoleLogs.map((c) => `  [${c.level}] ${c.text}${c.url ? ` (${c.url})` : ''}`).join('\n')
        : '  (暂无捕获到的新日志；CDP 现已挂载，后续页面交互产生的报错会自动记录)';
    const netSection =
      diag.networkFailures.length > 0
        ? diag.networkFailures
            .map((n) => `  ${n.method} ${n.url} -> ${n.status || n.errorText} ${n.statusText || ''}`)
            .join('\n')
        : '  (暂无失败或 4xx/5xx 请求)';

    return {
      usedCdp: true,
      tabInfo,
      preview: `CDP 已挂载 · ${diag.consoleLogs.length} 条日志 / ${diag.networkFailures.length} 条异常请求`,
      output: `CDP Diagnostics (attached=${diag.attached}):\nConsole Logs / Exceptions:\n${consoleSection}\n\nFailed Network Requests:\n${netSection}`
    };
  }

  async _handleEvaluateJs(tabId, args) {
    try {
      // Execute via chrome.scripting in ISOLATED or MAIN world, or CDP if attached
      if (this.cdpManager.isAttached(tabId)) {
        const val = await this.cdpManager.evaluateJs(tabId, args.expression);
        return {
          usedCdp: true,
          output: `执行结果:\n${JSON.stringify(val, null, 2) ?? String(val)}`,
          preview: '已完成 CDP JS 表达式求值'
        };
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: (expr) => {
          // Indirect eval inside MAIN world after explicit user approval
          return (0, eval)(expr);
        },
        args: [args.expression]
      });
      const val = results?.[0]?.result;
      return {
        output: `执行结果:\n${typeof val === 'object' ? JSON.stringify(val, null, 2) : String(val)}`,
        preview: '已完成页面 JS 表达式求值'
      };
    } catch (err) {
      return {
        isError: true,
        output: `JavaScript 执行报错: ${err?.message || String(err)}`,
        preview: `JS 报错: ${err?.message || String(err)}`
      };
    }
  }

  _shortActionBadge(toolName, args) {
    if (toolName === 'browser_click') return args.ref != null ? `点击 [${args.ref}]` : '点击';
    if (toolName === 'browser_type') return `输入 "${String(args.text || '').slice(0, 14)}"`;
    if (toolName === 'browser_hover') return `悬停 [${args.ref}]`;
    if (toolName === 'browser_select') return `选择 "${args.value}"`;
    return toolName.replace('browser_', '');
  }
}
