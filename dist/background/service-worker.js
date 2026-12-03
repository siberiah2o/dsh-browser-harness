/**
 * Chrome Manifest V3 Background Service Worker for DeepSeek Browser Harness.
 */

import { DEFAULT_SETTINGS, MSG } from '../shared/constants.js';
import { AgentLoop } from '../harness/agent-loop.js';
import { HybridToolExecutor } from '../harness/tool-executor.js';
import { CdpManager } from './cdp-manager.js';

const STORAGE_KEY_SETTINGS = 'dsh_settings_v1';

/** @type {Set<chrome.runtime.Port>} */
const sidePanelPorts = new Set();
let keepAliveInterval = null;

async function getSettings() {
  const stored = await chrome.storage.local.get(STORAGE_KEY_SETTINGS);
  return {
    ...DEFAULT_SETTINGS,
    ...(stored?.[STORAGE_KEY_SETTINGS] || {})
  };
}

async function saveSettings(partial) {
  const current = await getSettings();
  const merged = {
    ...current,
    ...partial
  };
  await chrome.storage.local.set({ [STORAGE_KEY_SETTINGS]: merged });
  return merged;
}

const cdpManager = new CdpManager(async (tabId, attached) => {
  if (agentLoop.controlledTabId === tabId) {
    const brief = await toolExecutor.getTabBrief(tabId);
    agentLoop.setControlledTabInfo(brief || { id: tabId, cdpAttached: attached });
  }
});

const toolExecutor = new HybridToolExecutor({ cdpManager });

const agentLoop = new AgentLoop({
  getSettings,
  toolExecutor,
  onStateChange: (snapshot) => {
    syncKeepAlive(agentLoop.isRunning);
    broadcastState(snapshot);
  }
});

function syncKeepAlive(active) {
  if (active && !keepAliveInterval) {
    keepAliveInterval = setInterval(() => {
      chrome.runtime.getPlatformInfo(() => {});
    }, 20000);
  } else if (!active && keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }
}

function broadcastState(snapshot) {
  const payload = {
    type: MSG.STATE_UPDATE,
    state: snapshot
  };

  for (const port of sidePanelPorts) {
    try {
      port.postMessage(payload);
    } catch {
      sidePanelPorts.delete(port);
    }
  }

  chrome.runtime.sendMessage(payload).catch(() => {});
}

// Configure Side Panel to open automatically when clicking toolbar icon
chrome.runtime.onInstalled.addListener(() => {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
});

if (chrome.sidePanel?.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

// Live port connection from Side Panel UI
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'dsh-sidepanel') return;
  sidePanelPorts.add(port);
  port.postMessage({
    type: MSG.STATE_UPDATE,
    state: agentLoop.getSnapshot()
  });

  port.onDisconnect.addListener(() => {
    sidePanelPorts.delete(port);
  });
});

// Keyboard shortcut command (`Alt+K` / `Cmd+Shift+K`) -> Toggle Mac Spotlight bar in active tab
chrome.commands?.onCommand.addListener(async (command) => {
  if (command === 'toggle-spotlight') {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) return;
    try {
      await toolExecutor.ensureContentScript(tab.id);
      const settings = await getSettings();
      await chrome.tabs.sendMessage(tab.id, {
        type: MSG.CS_TOGGLE_SPOTLIGHT,
        state: agentLoop.getSnapshot(),
        hasApiKey: Boolean((settings.apiKey || '').trim())
      });
    } catch {
      // Restricted browser page (e.g. chrome://extensions) — open Side Panel instead!
      if (tab.windowId && chrome.sidePanel?.open) {
        chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
      }
    }
  }
});

// Keep controlled tab metadata fresh if title/URL updates
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (tabId === agentLoop.controlledTabId && (changeInfo.status === 'complete' || changeInfo.title || changeInfo.url)) {
    const brief = await toolExecutor.getTabBrief(tabId);
    if (brief) agentLoop.setControlledTabInfo(brief);
    if (changeInfo.status === 'complete' && agentLoop.isRunning) {
      toolExecutor.onRunStatusChanged(tabId, agentLoop.status, {
        stepCount: agentLoop.stepCount,
        maxSteps: agentLoop.maxSteps,
        approval: agentLoop.pendingApproval,
        human: agentLoop.pendingHuman
      });
    }
  }
});

// Unified RPC Message Router
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return false;

  (async () => {
    switch (message.type) {
      case MSG.GET_STATE: {
        let state = agentLoop.getSnapshot();
        if (!state.controlledTabInfo) {
          const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          if (active?.id) {
            state = {
              ...state,
              activeBrowserTab: await toolExecutor.getTabBrief(active.id)
            };
          }
        }
        sendResponse({ ok: true, state });
        return;
      }

      case MSG.GET_SETTINGS: {
        const settings = await getSettings();
        sendResponse({ ok: true, settings });
        return;
      }

      case MSG.SAVE_SETTINGS: {
        const settings = await saveSettings(message.settings || {});
        sendResponse({ ok: true, settings });
        return;
      }

      case MSG.LIST_TABS: {
        const tabs = await chrome.tabs.query({ lastFocusedWindow: true });
        const list = tabs.map((t) => ({
          id: t.id,
          title: t.title || '(无标题)',
          url: t.url || '',
          active: Boolean(t.active),
          favIconUrl: t.favIconUrl || '',
          cdpAttached: cdpManager.isAttached(t.id)
        }));
        sendResponse({ ok: true, tabs: list });
        return;
      }

      case MSG.START_TASK: {
        let targetTabId = message.tabId || sender?.tab?.id || agentLoop.controlledTabId;
        if (!targetTabId) {
          const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          targetTabId = active?.id || null;
        }
        // Kick off asynchronously so caller gets immediate acknowledgment
        agentLoop.startTask({
          prompt: message.prompt,
          tabId: targetTabId,
          resetHistory: Boolean(message.resetHistory)
        });
        sendResponse({ ok: true, sessionId: agentLoop.sessionId, tabId: targetTabId });
        return;
      }

      case MSG.PAUSE_TASK: {
        agentLoop.pause();
        sendResponse({ ok: true });
        return;
      }

      case MSG.TAKEOVER_TAB: {
        agentLoop.takeover();
        sendResponse({ ok: true });
        return;
      }

      case MSG.RESUME_TASK: {
        agentLoop.resume(message.note || '');
        sendResponse({ ok: true });
        return;
      }

      case MSG.STOP_TASK: {
        agentLoop.stop(message.reason || '已手动停止任务');
        sendResponse({ ok: true });
        return;
      }

      case MSG.RESET_SESSION: {
        const prevTab = agentLoop.controlledTabId;
        agentLoop.resetState();
        if (prevTab) {
          await toolExecutor.onRunStatusChanged(prevTab, 'idle', {});
        }
        broadcastState(agentLoop.getSnapshot());
        sendResponse({ ok: true, state: agentLoop.getSnapshot() });
        return;
      }

      case MSG.RESOLVE_APPROVAL: {
        agentLoop.resolveApproval(message.decision || 'deny', message.userNote || '');
        sendResponse({ ok: true });
        return;
      }

      case MSG.RESOLVE_HUMAN: {
        agentLoop.resolveHumanHandoff(message.reply || '');
        sendResponse({ ok: true });
        return;
      }

      case MSG.TOGGLE_CDP: {
        const tabId = Number(message.tabId || agentLoop.controlledTabId);
        if (!tabId) {
          sendResponse({ ok: false, error: '未选择标签页' });
          return;
        }
        if (cdpManager.isAttached(tabId)) {
          await cdpManager.detach(tabId);
        } else {
          await cdpManager.attach(tabId);
        }
        const brief = await toolExecutor.getTabBrief(tabId);
        if (agentLoop.controlledTabId === tabId && brief) {
          agentLoop.setControlledTabInfo(brief);
        }
        sendResponse({ ok: true, attached: cdpManager.isAttached(tabId), tabInfo: brief });
        return;
      }

      case MSG.TOGGLE_SOM_PREVIEW: {
        let tabId = Number(message.tabId || agentLoop.controlledTabId);
        if (!tabId) {
          const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          tabId = active?.id;
        }
        if (!tabId) {
          sendResponse({ ok: false, error: '无有效标签页' });
          return;
        }
        if (message.show) {
          const obs = await toolExecutor.sendToTab(tabId, {
            type: MSG.CS_OBSERVE,
            includeText: false,
            renderMarks: true
          });
          sendResponse({ ok: Boolean(obs?.ok), count: obs?.data?.marks?.length || 0 });
        } else {
          await toolExecutor.sendToTab(tabId, { type: MSG.CS_CLEAR_MARKS });
          sendResponse({ ok: true, count: 0 });
        }
        return;
      }

      case MSG.OPEN_SIDEPANEL: {
        const winId = sender?.tab?.windowId || message.windowId;
        if (winId && chrome.sidePanel?.open) {
          await chrome.sidePanel.open({ windowId: winId });
          sendResponse({ ok: true });
        } else {
          const win = await chrome.windows.getLastFocused();
          if (win?.id && chrome.sidePanel?.open) {
            await chrome.sidePanel.open({ windowId: win.id });
          }
          sendResponse({ ok: true });
        }
        return;
      }

      default:
        sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err?.message || String(err) });
  });

  return true;
});
