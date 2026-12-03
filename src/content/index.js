/**
 * Content Script Entry Point for DeepSeek Browser Harness.
 *
 * Mounts a single isolated Shadow Root (`#__dsh_agy_overlay_host__`) hosting:
 * - `AgyOverlay` (glowing border halo, AI cursor + click ripple, Set-of-Marks, floating HUD)
 * - `MacSpotlight` (floating macOS command bar)
 * And wires `DomEngine` RPC commands from Background Service Worker.
 */

import { MSG, OVERLAY_HOST_ID } from '../shared/constants.js';
import { DomEngine } from './dom-engine.js';
import { AgyOverlay } from './agy-overlay.js';
import { MacSpotlight } from './spotlight.js';

if (!window.__DSH_CONTENT_READY__) {
  window.__DSH_CONTENT_READY__ = true;

  let hostEl = document.getElementById(OVERLAY_HOST_ID);
  if (hostEl) hostEl.remove();

  hostEl = document.createElement('div');
  hostEl.id = OVERLAY_HOST_ID;
  hostEl.setAttribute('data-dsh-ignore', 'true');
  const shadow = hostEl.attachShadow({ mode: 'open' });
  (document.documentElement || document.body).appendChild(hostEl);

  const domEngine = new DomEngine();
  const overlay = new AgyOverlay(shadow);
  const spotlight = new MacSpotlight(shadow);

  // Re-attach host if page JS replaces `document.body` / mutates root
  const ensureMounted = () => {
    if (!hostEl.isConnected && document.documentElement) {
      document.documentElement.appendChild(hostEl);
    }
  };

  // Clear stale Set-of-Marks boxes when user manually scrolls so badges never float detached
  let scrollClearTimer = null;
  window.addEventListener(
    'scroll',
    () => {
      if (!overlay.marksVisible) return;
      clearTimeout(scrollClearTimer);
      scrollClearTimer = setTimeout(() => {
        // Re-project existing live refs to their updated scroll positions!
        const updatedMarks = [];
        for (const [, entry] of domEngine.refMap.entries()) {
          if (!entry.el.isConnected) continue;
          const r = entry.el.getBoundingClientRect();
          if (r.bottom < 0 || r.top > window.innerHeight) continue;
          entry.meta.rect = {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
            centerX: Math.round(r.left + r.width / 2),
            centerY: Math.round(r.top + r.height / 2)
          };
          updatedMarks.push(entry.meta);
        }
        overlay.renderMarks(updatedMarks);
      }, 90);
    },
    { passive: true }
  );

  // In-page Mac Spotlight Shortcut:
  // - `Alt+K` or `Cmd/Ctrl + Shift + K` works anywhere on the page
  // - `Cmd+K` (Mac) / `Ctrl+K` (Win/Linux) opens Spotlight when focus is NOT inside a page input/editor
  window.addEventListener(
    'keydown',
    (e) => {
      const keyLower = (e.key || '').toLowerCase();
      const isAltK = e.altKey && !e.ctrlKey && !e.metaKey && keyLower === 'k';
      const isModShiftK = (e.metaKey || e.ctrlKey) && e.shiftKey && keyLower === 'k';
      const isModK = (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && keyLower === 'k';

      if (!isAltK && !isModShiftK && !isModK) return;

      if (isModK && !spotlight.isOpen) {
        const active = document.activeElement;
        const isEditable =
          active &&
          (active.tagName === 'INPUT' ||
            active.tagName === 'TEXTAREA' ||
            active.tagName === 'SELECT' ||
            /** @type {HTMLElement} */ (active).isContentEditable);
        // Also avoid hijacking pages that have their own `[aria-keyshortcuts*="k"]` search unless Alt+K/Shift+K used
        if (isEditable) return;
      }

      e.preventDefault();
      e.stopPropagation();
      ensureMounted();
      chrome.runtime.sendMessage({ type: MSG.GET_SETTINGS }, (res) => {
        if (res?.settings?.spotlightShortcutEnabled === false && isModK) return;
        spotlight.toggle({
          hasApiKey: Boolean((res?.settings?.apiKey || '').trim())
        });
      });
    },
    true
  );

  // RPC Handler from Background Service Worker
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return false;
    ensureMounted();

    switch (msg.type) {
      case MSG.CS_PING:
        sendResponse({ ok: true });
        return false;

      case MSG.CS_OBSERVE: {
        try {
          const data = domEngine.observe({
            includeText: msg.includeText !== false,
            focusSelector: msg.focusSelector || ''
          });
          if (msg.renderMarks !== false) {
            overlay.renderMarks(data.marks);
          } else {
            overlay.clearMarks();
          }
          sendResponse({ ok: true, data });
        } catch (err) {
          sendResponse({ ok: false, error: err?.message || String(err) });
        }
        return false;
      }

      case MSG.CS_CLEAR_MARKS:
        overlay.clearMarks();
        sendResponse({ ok: true });
        return false;

      case MSG.CS_HIDE_HUD_FOR_SHOT:
        overlay.hideHudForScreenshot();
        sendResponse({ ok: true });
        return false;

      case MSG.CS_RESTORE_HUD_AFTER_SHOT:
        overlay.restoreHudAfterScreenshot();
        sendResponse({ ok: true });
        return false;

      case MSG.CS_OVERLAY_STATE:
        overlay.updateStatus(msg.status, msg);
        sendResponse({ ok: true });
        return false;

      case MSG.CS_CURSOR_MOVE:
        overlay.moveCursor({
          x: msg.x,
          y: msg.y,
          label: msg.label,
          ripple: Boolean(msg.ripple)
        });
        sendResponse({ ok: true });
        return false;

      case MSG.CS_TOGGLE_SPOTLIGHT:
        spotlight.toggle({ hasApiKey: msg.hasApiKey !== false });
        sendResponse({ ok: true });
        return false;

      case MSG.CS_ACTION: {
        try {
          const { toolName, args = {} } = msg;
          let result;
          switch (toolName) {
            case 'browser_click':
              result = domEngine.click(args);
              break;
            case 'browser_type':
              result = domEngine.type(args);
              break;
            case 'browser_press_key':
              result = domEngine.pressKey(args);
              break;
            case 'browser_scroll':
              result = domEngine.scroll(args);
              break;
            case 'browser_select':
              result = domEngine.select(args);
              break;
            case 'browser_hover':
              result = domEngine.hover(args);
              break;
            default:
              result = { ok: false, error: `未知的 DOM 动作: ${toolName}` };
          }
          sendResponse(result);
        } catch (err) {
          sendResponse({ ok: false, error: err?.message || String(err) });
        }
        return false;
      }

      default:
        return false;
    }
  });
}
