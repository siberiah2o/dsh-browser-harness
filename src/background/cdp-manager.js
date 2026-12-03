/**
 * Smart On-Demand Chrome DevTools Protocol (`chrome.debugger`) Manager.
 *
 * Keeps normal browsing completely free of Chrome's debugging infobar,
 * and attaches CDP 1.3 on-demand when:
 * - User toggles CDP Pro Mode on a tab
 * - A complex Canvas / custom widget requires hardware-trusted mouse/keyboard events
 * - Agent runs `browser_cdp_diagnostics` to inspect Console errors & Network failures
 */

const MAX_CONSOLE_ITEMS = 50;
const MAX_NETWORK_ITEMS = 40;

export class CdpManager {
  /**
   * @param {(tabId: number, attached: boolean) => void} [onStatusChange]
   */
  constructor(onStatusChange) {
    /** @type {Map<number, { attached: boolean, consoleLogs: Array<object>, networkFailures: Array<object>, pendingRequests: Map<string, object> }>} */
    this.sessions = new Map();
    this.onStatusChange = onStatusChange;
    this._setupListeners();
  }

  _setupListeners() {
    if (!globalThis.chrome?.debugger) return;

    chrome.debugger.onEvent.addListener((source, method, params) => {
      const tabId = source.tabId;
      if (!tabId) return;
      const session = this.sessions.get(tabId);
      if (!session) return;

      if (method === 'Runtime.consoleAPICalled') {
        const type = params?.type || 'log';
        const text = (params?.args || [])
          .map((a) => a.value ?? a.description ?? a.unserializableValue ?? '')
          .join(' ')
          .slice(0, 400);
        this._pushBounded(session.consoleLogs, {
          level: type,
          text,
          ts: new Date().toISOString()
        }, MAX_CONSOLE_ITEMS);
      } else if (method === 'Runtime.exceptionThrown') {
        const details = params?.exceptionDetails;
        const text =
          details?.exception?.description ||
          details?.text ||
          'Uncaught exception';
        this._pushBounded(session.consoleLogs, {
          level: 'exception',
          text: String(text).slice(0, 500),
          url: details?.url || '',
          line: details?.lineNumber ?? 0,
          ts: new Date().toISOString()
        }, MAX_CONSOLE_ITEMS);
      } else if (method === 'Log.entryAdded') {
        const entry = params?.entry;
        if (entry && (entry.level === 'error' || entry.level === 'warning')) {
          this._pushBounded(session.consoleLogs, {
            level: entry.level,
            text: `${entry.source ? `[${entry.source}] ` : ''}${String(entry.text || '').slice(0, 400)}`,
            url: entry.url || '',
            ts: new Date().toISOString()
          }, MAX_CONSOLE_ITEMS);
        }
      } else if (method === 'Network.requestWillBeSent') {
        if (params?.requestId && params?.request?.url) {
          session.pendingRequests.set(params.requestId, {
            url: params.request.url.slice(0, 200),
            method: params.request.method || 'GET',
            type: params.type || 'Other'
          });
          if (session.pendingRequests.size > 200) {
            const oldestKey = session.pendingRequests.keys().next().value;
            session.pendingRequests.delete(oldestKey);
          }
        }
      } else if (method === 'Network.responseReceived') {
        const status = params?.response?.status || 0;
        const reqInfo = session.pendingRequests.get(params?.requestId);
        if (status >= 400) {
          this._pushBounded(session.networkFailures, {
            method: reqInfo?.method || 'GET',
            url: (params?.response?.url || reqInfo?.url || '').slice(0, 200),
            status,
            statusText: params?.response?.statusText || '',
            type: params?.type || reqInfo?.type || ''
          }, MAX_NETWORK_ITEMS);
        }
      } else if (method === 'Network.loadingFailed') {
        const reqInfo = session.pendingRequests.get(params?.requestId);
        if (!params?.canceled) {
          this._pushBounded(session.networkFailures, {
            method: reqInfo?.method || 'GET',
            url: reqInfo?.url || '(unknown)',
            status: 0,
            errorText: params?.errorText || 'net::ERR_FAILED',
            type: params?.type || reqInfo?.type || ''
          }, MAX_NETWORK_ITEMS);
        }
      }
    });

    chrome.debugger.onDetach.addListener((source) => {
      if (source.tabId && this.sessions.has(source.tabId)) {
        const sess = this.sessions.get(source.tabId);
        sess.attached = false;
        this.sessions.delete(source.tabId);
        this.onStatusChange?.(source.tabId, false);
      }
    });
  }

  _pushBounded(arr, item, limit) {
    arr.push(item);
    if (arr.length > limit) {
      arr.shift();
    }
  }

  isAttached(tabId) {
    return Boolean(this.sessions.get(tabId)?.attached);
  }

  async attach(tabId) {
    if (this.isAttached(tabId)) return true;

    await chrome.debugger.attach({ tabId }, '1.3');
    const session = {
      attached: true,
      consoleLogs: [],
      networkFailures: [],
      pendingRequests: new Map()
    };
    this.sessions.set(tabId, session);

    await Promise.allSettled([
      chrome.debugger.sendCommand({ tabId }, 'Runtime.enable'),
      chrome.debugger.sendCommand({ tabId }, 'Log.enable'),
      chrome.debugger.sendCommand({ tabId }, 'Network.enable')
    ]);

    this.onStatusChange?.(tabId, true);
    return true;
  }

  async detach(tabId) {
    if (!this.isAttached(tabId)) return;
    try {
      await chrome.debugger.detach({ tabId });
    } catch {
      // Ignore already detached
    } finally {
      this.sessions.delete(tabId);
      this.onStatusChange?.(tabId, false);
    }
  }

  async send(tabId, method, params = {}) {
    if (!this.isAttached(tabId)) {
      await this.attach(tabId);
    }
    return chrome.debugger.sendCommand({ tabId }, method, params);
  }

  /**
   * Dispatch trusted hardware-level mouse click at viewport coordinates `(x, y)`.
   */
  async clickAt(tabId, x, y, { doubleClick = false } = {}) {
    await this.attach(tabId);
    const clickCount = doubleClick ? 2 : 1;

    await this.send(tabId, 'Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x,
      y,
      button: 'none'
    });

    for (let i = 1; i <= clickCount; i++) {
      await this.send(tabId, 'Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        buttons: 1,
        clickCount: i
      });
      await this.send(tabId, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        buttons: 0,
        clickCount: i
      });
    }
  }

  /**
   * Insert text via CDP `Input.insertText` (optionally clicking `(x, y)` and clearing first).
   */
  async typeText(tabId, { x, y, text, clearFirst = true, pressEnter = false }) {
    await this.attach(tabId);
    if (typeof x === 'number' && typeof y === 'number') {
      await this.clickAt(tabId, x, y);
    }

    if (clearFirst) {
      // Select All (Ctrl+A / Meta+A handled via DOM selection or Backspace)
      await this.send(tabId, 'Runtime.evaluate', {
        expression: `(() => {
          const el = document.activeElement;
          if (!el) return;
          if (typeof el.select === 'function') { el.select(); }
          else if (el.isContentEditable) { document.execCommand('selectAll', false, null); }
        })()`
      });
      await this.pressKey(tabId, 'Backspace');
    }

    if (text) {
      await this.send(tabId, 'Input.insertText', { text: String(text) });
    }

    if (pressEnter) {
      await this.pressKey(tabId, 'Enter');
    }
  }

  async pressKey(tabId, key) {
    await this.attach(tabId);
    const keyDefs = {
      Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
      Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
      Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
      Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
      ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
      ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
      ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', windowsVirtualKeyCode: 37 },
      ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 }
    };
    const def = keyDefs[key] || {
      key,
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
      text: key.length === 1 ? key : undefined
    };

    await this.send(tabId, 'Input.dispatchKeyEvent', {
      type: def.text ? 'keyDown' : 'rawKeyDown',
      ...def
    });
    await this.send(tabId, 'Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.windowsVirtualKeyCode
    });
  }

  async evaluateJs(tabId, expression) {
    await this.attach(tabId);
    const res = await this.send(tabId, 'Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Script error');
    }
    return res?.result?.value;
  }

  getDiagnostics(tabId) {
    const sess = this.sessions.get(tabId);
    if (!sess) {
      return {
        attached: false,
        consoleLogs: [],
        networkFailures: []
      };
    }
    return {
      attached: sess.attached,
      consoleLogs: [...sess.consoleLogs],
      networkFailures: [...sess.networkFailures]
    };
  }
}
