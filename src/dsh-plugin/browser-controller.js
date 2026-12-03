/**
 * Host-Side Browser Supervisor for `dsh-desktop` (`dsh-browser-harness`).
 *
 * Features:
 * - Launches or attaches to Chrome / Edge via CDP
 * - Streams live unmarked viewport frames via CDP `Page.startScreencast` for the Right-Sidebar Browser
 * - Forwards interactive mouse clicks, wheel scrolling, keyboard keys, and paste directly from the Right Sidebar
 * - Renders Set-of-Marks `[ref]` badges ONLY transiently when capturing AI observation screenshots (unless `persistMarks` is enabled)
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sleep } from '../shared/protocol.js';
import { classifyActionRisk, evaluateUrlPolicy } from '../shared/security.js';
import { CdpPageConnection } from './cdp-client.js';
import { INJECTED_PAGE_BOOTSTRAP_SOURCE } from './page-injected.js';

const MAX_LOGS = 50;

function detectBrowserCandidates() {
  const platform = process.platform;
  if (platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return [
      { kind: 'chrome', label: 'Chrome', path: join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { kind: 'chrome', label: 'Chrome', path: join(pfx86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { kind: 'chrome', label: 'Chrome', path: join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { kind: 'edge', label: 'Edge', path: join(pfx86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { kind: 'edge', label: 'Edge', path: join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe') }
    ].filter((b, idx, arr) => existsSync(b.path) && arr.findIndex((x) => x.kind === b.kind) === idx);
  }

  if (platform === 'darwin') {
    return [
      { kind: 'chrome', label: 'Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { kind: 'edge', label: 'Edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      { kind: 'brave', label: 'Brave', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' }
    ].filter((b) => existsSync(b.path));
  }

  return [
    { kind: 'chrome', label: 'Chrome', path: '/usr/bin/google-chrome' },
    { kind: 'chromium', label: 'Chromium', path: '/usr/bin/chromium-browser' },
    { kind: 'chromium', label: 'Chromium', path: '/usr/bin/chromium' }
  ].filter((b) => existsSync(b.path));
}

async function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 9229;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

export class BrowserSupervisor {
  constructor(options = {}) {
    const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
    this.userDataDir = options.userDataDir || join(dshHome, 'browser-harness', 'chrome-profile');
    this.extensionDir = options.extensionDir || '';
    this.preferredPort = Number(options.cdpPort || 0);
    this.showSetOfMarks = options.showSetOfMarks !== false;
    this.persistMarks = Boolean(options.persistMarks);
    this.confirmHighRisk = options.confirmHighRisk !== false;
    this.domainBlocklist = options.domainBlocklist || ['*.alipay.com', '*.paypal.com', '*.stripe.com'];
    this.sessionApprovedHosts = new Set();

    this.browserProcess = null;
    this.cdpPort = 0;
    this.browserLabel = '';
    this.activeTargetId = null;
    /** @type {CdpPageConnection|null} */
    this.conn = null;
    this.handoffMode = false;
    this.handoffPrompt = '';
    this.handoffWaiters = [];

    this.frameSeq = 0;
    this.liveFrameBase64 = null;
    this.viewportWidth = 1280;
    this.viewportHeight = 820;
    this.currentUrl = '';
    this.currentTitle = '';

    this.lastObservation = null;
    this.consoleLogs = [];
    this.networkFailures = [];
    this._reqUrls = new Map();
  }

  getAvailableBrowsers() {
    return detectBrowserCandidates();
  }

  async isCdpAlive(port = this.cdpPort) {
    if (!port) return false;
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(1000)
      });
      return resp.ok;
    } catch {
      return false;
    }
  }

  async ensureBrowser({ port = 0, browserKind = '', startUrl = 'about:blank' } = {}) {
    const targetPort = Number(port || this.cdpPort || this.preferredPort || 0);
    if (targetPort && (await this.isCdpAlive(targetPort))) {
      this.cdpPort = targetPort;
      await this._ensureActiveTarget(startUrl !== 'about:blank' ? startUrl : '');
      return this.getStatus();
    }

    const candidates = detectBrowserCandidates();
    if (candidates.length === 0) {
      throw new Error('未检测到 Chrome 或 Edge 浏览器。');
    }

    const chosen = (browserKind && candidates.find((c) => c.kind === browserKind)) || candidates[0];
    const freePort = targetPort || (await findFreePort());
    mkdirSync(this.userDataDir, { recursive: true });

    const args = [
      `--remote-debugging-port=${freePort}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${this.userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1320,880'
    ];

    if (this.extensionDir && existsSync(join(this.extensionDir, 'manifest.json'))) {
      args.push(`--disable-extensions-except=${this.extensionDir}`);
      args.push(`--load-extension=${this.extensionDir}`);
    }

    args.push(startUrl && startUrl !== 'about:blank' ? startUrl : 'https://www.deepseek.com');

    const child = spawn(chosen.path, args, {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();

    this.browserProcess = child;
    this.browserLabel = chosen.label;
    this.cdpPort = freePort;

    const deadline = Date.now() + 12000;
    let ready = false;
    while (Date.now() < deadline) {
      if (await this.isCdpAlive(freePort)) {
        ready = true;
        break;
      }
      await sleep(200);
    }

    if (!ready) {
      throw new Error(`启动 ${chosen.label} 超时 (端口 ${freePort})`);
    }

    await this._ensureActiveTarget('');
    return this.getStatus();
  }

  async listTabs() {
    if (!(await this.isCdpAlive())) return [];
    const resp = await fetch(`http://127.0.0.1:${this.cdpPort}/json/list`);
    if (!resp.ok) return [];
    const list = await resp.json();
    return list
      .filter((t) => t.type === 'page' && !String(t.url || '').startsWith('devtools://') && !String(t.url || '').startsWith('chrome-extension://'))
      .map((t) => ({
        id: t.id,
        title: t.title || 'New Tab',
        url: t.url || '',
        webSocketDebuggerUrl: t.webSocketDebuggerUrl || '',
        controlled: t.id === this.activeTargetId
      }));
  }

  async _ensureActiveTarget(navigateUrl = '') {
    let tabs = await this.listTabs();
    if (tabs.length === 0) {
      const newUrl = navigateUrl || 'https://www.deepseek.com';
      const resp = await fetch(
        `http://127.0.0.1:${this.cdpPort}/json/new?${encodeURIComponent(newUrl)}`,
        { method: 'PUT' }
      ).catch(() => fetch(`http://127.0.0.1:${this.cdpPort}/json/new?${encodeURIComponent(newUrl)}`));
      if (resp?.ok) {
        const created = await resp.json();
        tabs = [{
          id: created.id,
          title: created.title || '',
          url: created.url || newUrl,
          webSocketDebuggerUrl: created.webSocketDebuggerUrl,
          controlled: true
        }];
      }
    }

    const chosen = tabs.find((t) => t.id === this.activeTargetId) || tabs[0];
    if (!chosen) {
      throw new Error('没有可用的浏览器标签页');
    }

    this.currentUrl = chosen.url || this.currentUrl;
    this.currentTitle = chosen.title || this.currentTitle;

    if (!this.conn || this.conn.closed || this.activeTargetId !== chosen.id) {
      await this._attachToTarget(chosen);
    }

    if (navigateUrl && chosen.url !== navigateUrl) {
      await this.navigate(navigateUrl);
    }
  }

  async _attachToTarget(target) {
    if (this.conn) {
      await this.conn.send('Page.stopScreencast').catch(() => {});
      await this.conn
        .send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.setOverlayState("idle", "")' })
        .catch(() => {});
      this.conn.close();
      this.conn = null;
    }

    if (!target.webSocketDebuggerUrl) {
      throw new Error(`无法挂载至标签页 (${target.url})`);
    }

    this.consoleLogs = [];
    this.networkFailures = [];
    this._reqUrls.clear();
    this.activeTargetId = target.id;
    this.currentUrl = target.url || '';
    this.currentTitle = target.title || '';

    const conn = new CdpPageConnection(target.webSocketDebuggerUrl, {
      onEvent: (method, params) => this._handleCdpEvent(method, params),
      onClose: () => {
        if (this.conn === conn) {
          this.conn = null;
        }
      }
    });

    await conn.connect();
    this.conn = conn;

    await Promise.allSettled([
      conn.send('Page.enable'),
      conn.send('Runtime.enable'),
      conn.send('DOM.enable'),
      conn.send('Log.enable'),
      conn.send('Network.enable'),
      conn.send('Runtime.addBinding', { name: '__dshPageSignal' }),
      conn.send('Page.addScriptToEvaluateOnNewDocument', { source: INJECTED_PAGE_BOOTSTRAP_SOURCE })
    ]);

    await conn.send('Runtime.evaluate', { expression: INJECTED_PAGE_BOOTSTRAP_SOURCE }).catch(() => {});
    await conn
      .send('Runtime.evaluate', {
        expression: `window.__dshPageAgent?.setOverlayState(${JSON.stringify(this.handoffMode ? 'handoff' : 'connected')}, ${JSON.stringify(this.handoffPrompt)})`
      })
      .catch(() => {});

    // Start live low-latency CDP screencast for the Right-Sidebar interactive viewport!
    await conn
      .send('Page.startScreencast', {
        format: 'jpeg',
        quality: 80,
        maxWidth: 1280,
        maxHeight: 960,
        everyNthFrame: 1
      })
      .catch(() => {});

    await this._refreshCleanLiveFrame();
  }

  async _refreshCleanLiveFrame() {
    if (!this.conn || this.conn.closed) return;
    try {
      const meta = await this.conn
        .send('Runtime.evaluate', {
          expression: '({ url: location.href, title: document.title, vw: window.innerWidth, vh: window.innerHeight })',
          returnByValue: true
        })
        .catch(() => null);
      const val = meta?.result?.value;
      if (val) {
        if (val.url) this.currentUrl = val.url;
        if (val.title) this.currentTitle = val.title;
        if (val.vw > 0) this.viewportWidth = val.vw;
        if (val.vh > 0) this.viewportHeight = val.vh;
      }

      const shot = await this.conn.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 80,
        optimizeForSpeed: true
      });
      if (shot?.data) {
        this.liveFrameBase64 = shot.data;
        this.frameSeq += 1;
      }
    } catch {
      // Ignore transient navigation screenshot error
    }
  }

  _handleCdpEvent(method, params) {
    if (method === 'Page.screencastFrame') {
      if (params?.sessionId && this.conn && !this.conn.closed) {
        this.conn.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
      }
      if (params?.data) {
        this.liveFrameBase64 = params.data;
        this.frameSeq += 1;
      }
      if (params?.metadata?.deviceWidth > 0) {
        this.viewportWidth = params.metadata.deviceWidth;
      }
      if (params?.metadata?.deviceHeight > 0) {
        this.viewportHeight = params.metadata.deviceHeight;
      }
      return;
    }

    if (method === 'Page.frameNavigated' && !params?.frame?.parentId) {
      if (params?.frame?.url) this.currentUrl = params.frame.url;
      return;
    }

    if (method === 'Runtime.bindingCalled' && params?.name === '__dshPageSignal') {
      try {
        const payload = JSON.parse(params.payload || '{}');
        if (payload.type === 'takeover-start') {
          this.handoffMode = true;
          this.handoffPrompt = '';
        } else if (payload.type === 'handoff-resume') {
          void this.resolveHandoff('用户已完成手动操作并继续。');
        }
      } catch {}
      return;
    }

    if (method === 'Page.loadEventFired' && this.conn && !this.conn.closed) {
      this.conn
        .send('Runtime.evaluate', { expression: INJECTED_PAGE_BOOTSTRAP_SOURCE })
        .then(() =>
          this.conn?.send('Runtime.evaluate', {
            expression: `window.__dshPageAgent?.setOverlayState(${JSON.stringify(this.handoffMode ? 'handoff' : 'connected')}, ${JSON.stringify(this.handoffPrompt)})`
          })
        )
        .then(() => this._refreshCleanLiveFrame())
        .catch(() => {});
      return;
    }

    if (method === 'Runtime.consoleAPICalled') {
      const text = (params?.args || [])
        .map((a) => a.value ?? a.description ?? '')
        .join(' ')
        .slice(0, 400);
      this._pushLog(this.consoleLogs, { level: params?.type || 'log', text });
    } else if (method === 'Runtime.exceptionThrown') {
      const d = params?.exceptionDetails;
      this._pushLog(this.consoleLogs, {
        level: 'exception',
        text: String(d?.exception?.description || d?.text || 'Uncaught Error').slice(0, 450)
      });
    } else if (method === 'Network.requestWillBeSent') {
      if (params?.requestId && params?.request?.url) {
        this._reqUrls.set(params.requestId, `${params.request.method || 'GET'} ${params.request.url.slice(0, 180)}`);
        if (this._reqUrls.size > 200) {
          this._reqUrls.delete(this._reqUrls.keys().next().value);
        }
      }
    } else if (method === 'Network.responseReceived') {
      const st = params?.response?.status || 0;
      if (st >= 400) {
        const req = this._reqUrls.get(params?.requestId) || params?.response?.url || '';
        this._pushLog(this.networkFailures, { req, status: st, error: params?.response?.statusText || '' });
      }
    } else if (method === 'Network.loadingFailed' && !params?.canceled) {
      const req = this._reqUrls.get(params?.requestId) || '(unknown)';
      this._pushLog(this.networkFailures, { req, status: 0, error: params?.errorText || 'ERR_FAILED' });
    }
  }

  _pushLog(arr, item) {
    arr.push(item);
    if (arr.length > MAX_LOGS) arr.shift();
  }

  checkUrlSafety(url) {
    return evaluateUrlPolicy(
      url,
      {
        domainPolicy: 'allow-all-except-blocked',
        domainBlocklist: this.domainBlocklist
      },
      this.sessionApprovedHosts
    );
  }

  checkActionRisk(toolName, args, meta) {
    return classifyActionRisk(toolName, args, meta, {
      confirmHighRisk: this.confirmHighRisk
    });
  }

  async _evalInPage(expression) {
    if (!this.conn || this.conn.closed) {
      await this.ensureBrowser();
    }
    await this.conn.send('Runtime.evaluate', { expression: INJECTED_PAGE_BOOTSTRAP_SOURCE }).catch(() => {});
    const res = await this.conn.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || '页面执行报错');
    }
    return res?.result?.value;
  }

  async setRunningVisual(active) {
    if (!this.conn || this.conn.closed || this.handoffMode) return;
    await this.conn
      .send('Runtime.evaluate', {
        expression: `window.__dshPageAgent?.setOverlayState(${JSON.stringify(active ? 'running' : 'connected')}, "")`
      })
      .catch(() => {});
  }

  /**
   * Capture screenshot bytes for AI model (while keeping `liveFrameBase64` unmarked for the human sidebar!).
   */
  async captureModelScreenshotBytes({ clearAfter = true } = {}) {
    if (!this.conn || this.conn.closed) return null;
    try {
      await this.conn.send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.hideHud()' }).catch(() => {});
      await sleep(20);
      const shot = await this.conn.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 76,
        optimizeForSpeed: true
      });
      if (clearAfter && !this.persistMarks) {
        await this.conn.send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.clearMarks()' }).catch(() => {});
      }
      await this.conn.send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.restoreHud()' }).catch(() => {});
      if (!shot?.data) return null;

      // Refresh clean unmarked frame for human sidebar if marks were just cleared
      if (clearAfter && !this.persistMarks) {
        void this._refreshCleanLiveFrame();
      } else {
        this.liveFrameBase64 = shot.data;
        this.frameSeq += 1;
      }

      return new Uint8Array(Buffer.from(shot.data, 'base64'));
    } catch {
      await this.conn?.send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.restoreHud()' }).catch(() => {});
      return null;
    }
  }

  /**
   * Forward real-time interactive mouse/wheel/keyboard input from the Right-Sidebar viewport to Chrome!
   */
  async dispatchUserInteraction(payload = {}) {
    if (!this.conn || this.conn.closed) return;

    const x = Math.round(Math.max(0, Math.min(1, Number(payload.normX ?? 0.5))) * (this.viewportWidth || 1280));
    const y = Math.round(Math.max(0, Math.min(1, Number(payload.normY ?? 0.5))) * (this.viewportHeight || 820));

    switch (payload.kind) {
      case 'click':
      case 'dblclick': {
        const count = payload.kind === 'dblclick' ? 2 : 1;
        await this.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
        for (let i = 1; i <= count; i++) {
          await this.conn.send('Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x,
            y,
            button: 'left',
            buttons: 1,
            clickCount: i
          });
          await this.conn.send('Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x,
            y,
            button: 'left',
            buttons: 0,
            clickCount: i
          });
        }
        setTimeout(() => void this._refreshCleanLiveFrame(), 120);
        break;
      }

      case 'wheel': {
        await this.conn.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x,
          y,
          deltaX: Number(payload.deltaX || 0),
          deltaY: Number(payload.deltaY || 0)
        });
        setTimeout(() => void this._refreshCleanLiveFrame(), 90);
        break;
      }

      case 'keydown': {
        const key = String(payload.key || '');
        if (!key) return;
        if (key.length === 1 && !payload.ctrlKey && !payload.metaKey && !payload.altKey) {
          await this.conn.send('Input.insertText', { text: key });
        } else {
          const vk = Number(payload.keyCode || 0);
          await this.conn.send('Input.dispatchKeyEvent', {
            type: key === 'Enter' ? 'keyDown' : 'rawKeyDown',
            key,
            code: String(payload.code || key),
            windowsVirtualKeyCode: vk,
            nativeVirtualKeyCode: vk,
            ...(key === 'Enter' ? { text: '\r' } : {})
          });
          await this.conn.send('Input.dispatchKeyEvent', {
            type: 'keyUp',
            key,
            code: String(payload.code || key),
            windowsVirtualKeyCode: vk,
            nativeVirtualKeyCode: vk
          });
        }
        setTimeout(() => void this._refreshCleanLiveFrame(), 80);
        break;
      }

      case 'paste': {
        if (payload.text) {
          await this.conn.send('Input.insertText', { text: String(payload.text) });
          setTimeout(() => void this._refreshCleanLiveFrame(), 80);
        }
        break;
      }
    }
  }

  async navigate(rawUrl, action = 'goto') {
    await this.ensureBrowser();
    await this.setRunningVisual(true);

    if (action === 'back' || action === 'forward') {
      const hist = await this.conn.send('Page.getNavigationHistory');
      const nextIdx = action === 'back' ? hist.currentIndex - 1 : hist.currentIndex + 1;
      if (hist.entries?.[nextIdx]) {
        await this.conn.send('Page.navigateToHistoryEntry', { entryId: hist.entries[nextIdx].id });
      }
    } else if (action === 'reload') {
      await this.conn.send('Page.reload', {});
    } else {
      let url = String(rawUrl || '').trim();
      if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
        // Support typing search terms or bare domain into Omnibox
        if (url.includes(' ') || (!url.includes('.') && !url.startsWith('localhost'))) {
          url = `https://www.bing.com/search?q=${encodeURIComponent(url)}`;
        } else {
          url = url.startsWith('localhost') || url.startsWith('127.0.0.1') ? `http://${url}` : `https://${url}`;
        }
      }
      this.currentUrl = url;
      await this.conn.send('Page.navigate', { url });
    }

    await sleep(600);
    await this.setRunningVisual(false);
    await this._refreshCleanLiveFrame();
    return this.observe({ includeText: true });
  }

  async observe({ includeText = true, focusSelector = '', forHumanOnly = false } = {}) {
    await this.ensureBrowser();
    if (forHumanOnly) {
      await this._evalInPage(
        `window.__dshPageAgent.observe(${JSON.stringify({
          includeText: false,
          renderMarks: this.persistMarks
        })})`
      ).catch(() => {});
      await this._refreshCleanLiveFrame();
      return { url: this.currentUrl, title: this.currentTitle, marks: [], formattedText: '' };
    }

    await this.setRunningVisual(true);
    const data = await this._evalInPage(
      `window.__dshPageAgent.observe(${JSON.stringify({
        includeText,
        focusSelector,
        renderMarks: this.showSetOfMarks
      })})`
    );
    this.lastObservation = data;
    if (data?.url) this.currentUrl = data.url;
    if (data?.title) this.currentTitle = data.title;
    if (data?.viewportWidth) this.viewportWidth = data.viewportWidth;
    if (data?.viewportHeight) this.viewportHeight = data.viewportHeight;

    const screenshotBytes = await this.captureModelScreenshotBytes({ clearAfter: true });
    await this.setRunningVisual(false);

    return {
      ...data,
      screenshotBytes
    };
  }

  resolveCachedMeta(ref) {
    if (!this.lastObservation?.marks) return null;
    return this.lastObservation.marks.find((m) => Number(m.ref) === Number(ref)) || null;
  }

  async click({ ref, x, y, doubleClick = false, reason = '' }) {
    await this.ensureBrowser();
    await this.setRunningVisual(true);

    let cx = x;
    let cy = y;
    if (ref != null) {
      const resolved = await this._evalInPage(`window.__dshPageAgent.resolveRef(${Number(ref)})`);
      if (resolved?.error) {
        await this.setRunningVisual(false);
        throw new Error(resolved.error);
      }
      cx = resolved.x;
      cy = resolved.y;
    }

    if (typeof cx !== 'number' || typeof cy !== 'number') {
      await this.setRunningVisual(false);
      throw new Error('请提供有效的元素编号 ref 或坐标 (x, y)。');
    }

    await this._evalInPage(`window.__dshPageAgent.moveCursor(${cx}, ${cy}, ${JSON.stringify(reason)}, true)`).catch(
      () => {}
    );
    await sleep(160);

    const clickCount = doubleClick ? 2 : 1;
    await this.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cx, y: cy, button: 'none' });
    for (let i = 1; i <= clickCount; i++) {
      await this.conn.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x: cx,
        y: cy,
        button: 'left',
        buttons: 1,
        clickCount: i
      });
      await this.conn.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x: cx,
        y: cy,
        button: 'left',
        buttons: 0,
        clickCount: i
      });
    }

    await sleep(420);
    const obs = await this.observe({ includeText: false });
    return {
      actionSummary: `已点击 ${ref != null ? `[${ref}] ` : ''}(${cx}, ${cy})`,
      ...obs
    };
  }

  async type({ ref, text, clearFirst = true, pressEnter = false }) {
    await this.ensureBrowser();
    await this.setRunningVisual(true);

    const domRes = await this._evalInPage(
      `window.__dshPageAgent.setValueControlled(${Number(ref)}, ${JSON.stringify(String(text ?? ''))}, ${Boolean(clearFirst)})`
    );
    if (domRes?.error) {
      await this.setRunningVisual(false);
      throw new Error(domRes.error);
    }

    if (typeof domRes?.x === 'number') {
      await this._evalInPage(`window.__dshPageAgent.moveCursor(${domRes.x}, ${domRes.y}, "", false)`).catch(() => {});
    }

    if (domRes?.useCdpInsert) {
      if (typeof domRes.x === 'number') {
        await this.conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: domRes.x, y: domRes.y, button: 'left', buttons: 1, clickCount: 1 });
        await this.conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: domRes.x, y: domRes.y, button: 'left', buttons: 0, clickCount: 1 });
      }
      await this.conn.send('Input.insertText', { text: String(text ?? '') });
    }

    if (pressEnter) {
      await this.pressKey({ key: 'Enter' });
      await sleep(420);
      const obs = await this.observe({ includeText: false });
      return {
        actionSummary: `已在 [${ref}] 输入文本并按下 Enter`,
        ...obs
      };
    }

    const screenshotBytes = await this.captureModelScreenshotBytes({ clearAfter: true });
    await this.setRunningVisual(false);
    await this._refreshCleanLiveFrame();
    return {
      actionSummary: `已在 [${ref}] 输入 ${String(text ?? '').length} 个字符`,
      formattedText: `已在元素 [${ref}] 填入内容。`,
      screenshotBytes
    };
  }

  async pressKey({ key, ref }) {
    await this.ensureBrowser();
    if (ref != null) {
      const resolved = await this._evalInPage(`window.__dshPageAgent.resolveRef(${Number(ref)})`);
      if (!resolved?.error && typeof resolved?.x === 'number') {
        await this.conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: resolved.x, y: resolved.y, button: 'left', buttons: 1, clickCount: 1 });
        await this.conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: resolved.x, y: resolved.y, button: 'left', buttons: 0, clickCount: 1 });
      }
    }

    const keyMap = {
      Enter: { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' },
      Escape: { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 },
      Tab: { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 },
      Backspace: { key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 },
      ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 },
      ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38 },
      PageDown: { key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 },
      PageUp: { key: 'PageUp', code: 'PageUp', windowsVirtualKeyCode: 33 }
    };
    const def = keyMap[key] || {
      key,
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      windowsVirtualKeyCode: key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0,
      text: key.length === 1 ? key : undefined
    };

    await this.conn.send('Input.dispatchKeyEvent', { type: def.text ? 'keyDown' : 'rawKeyDown', ...def });
    await this.conn.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.windowsVirtualKeyCode
    });

    await sleep(280);
    return this.observe({ includeText: false });
  }

  async scroll({ direction = 'down', amount, ref }) {
    await this.ensureBrowser();
    await this._evalInPage(
      `window.__dshPageAgent.scrollPage(${JSON.stringify(direction)}, ${Number(amount) || 0}, ${ref != null ? Number(ref) : 'null'})`
    );
    await sleep(320);
    return this.observe({ includeText: true });
  }

  async select({ ref, value }) {
    await this.ensureBrowser();
    const res = await this._evalInPage(
      `window.__dshPageAgent.selectOption(${Number(ref)}, ${JSON.stringify(String(value ?? ''))})`
    );
    if (res?.error) throw new Error(res.error);
    const obs = await this.observe({ includeText: false });
    return {
      actionSummary: `已在下拉框 [${ref}] 选择 "${res.label || value}"`,
      ...obs
    };
  }

  async hover({ ref }) {
    await this.ensureBrowser();
    const resolved = await this._evalInPage(`window.__dshPageAgent.resolveRef(${Number(ref)})`);
    if (resolved?.error) throw new Error(resolved.error);
    await this.conn.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: resolved.x,
      y: resolved.y,
      button: 'none'
    });
    await sleep(250);
    return this.observe({ includeText: false });
  }

  async switchTab(targetId) {
    const tabs = await this.listTabs();
    const found = tabs.find((t) => t.id === targetId);
    if (!found) throw new Error(`未找到标签页 id=${targetId}`);
    await fetch(`http://127.0.0.1:${this.cdpPort}/json/activate/${targetId}`).catch(() => {});
    await this._attachToTarget(found);
    return this.getStatus();
  }

  async openTab(url) {
    await this.ensureBrowser();
    const targetUrl = url && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) ? `https://${url}` : (url || 'https://www.deepseek.com');
    const resp = await fetch(
      `http://127.0.0.1:${this.cdpPort}/json/new?${encodeURIComponent(targetUrl)}`,
      { method: 'PUT' }
    ).catch(() => fetch(`http://127.0.0.1:${this.cdpPort}/json/new?${encodeURIComponent(targetUrl)}`));
    if (!resp?.ok) throw new Error('新建标签页失败');
    const created = await resp.json();
    await sleep(400);
    await this._attachToTarget(created);
    return this.getStatus();
  }

  async closeTab(targetId) {
    const id = targetId || this.activeTargetId;
    if (!id) throw new Error('无活动标签页');
    if (this.conn && id === this.activeTargetId) {
      this.conn.close();
      this.conn = null;
      this.activeTargetId = null;
    }
    await fetch(`http://127.0.0.1:${this.cdpPort}/json/close/${id}`).catch(() => {});
    await sleep(180);
    const tabs = await this.listTabs();
    if (tabs[0]) {
      await this._attachToTarget(tabs[0]);
    }
    return tabs;
  }

  async startHandoff(prompt, { wait = false, signal } = {}) {
    await this.ensureBrowser();
    this.handoffMode = true;
    this.handoffPrompt = prompt || '';

    await this.conn
      ?.send('Runtime.evaluate', {
        expression: `window.__dshPageAgent?.setOverlayState("handoff", ${JSON.stringify(this.handoffPrompt)})`
      })
      .catch(() => {});

    if (!wait) {
      return { resumed: false, note: '已进入手动操作状态' };
    }

    return new Promise((resolve, reject) => {
      const onResume = (res) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve(res);
      };
      const onAbort = () => {
        this.handoffWaiters = this.handoffWaiters.filter((w) => w !== onResume);
        reject(new DOMException('Aborted', 'AbortError'));
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.handoffWaiters.push(onResume);
    });
  }

  async resolveHandoff(note = '') {
    this.handoffMode = false;
    this.handoffPrompt = '';
    await this.conn
      ?.send('Runtime.evaluate', {
        expression: 'window.__dshPageAgent?.setOverlayState("connected", "")'
      })
      .catch(() => {});

    const waiters = [...this.handoffWaiters];
    this.handoffWaiters = [];
    for (const w of waiters) {
      w({ resumed: true, note: note || '已完成手动操作并继续。' });
    }
  }

  getDiagnostics() {
    return {
      cdpPort: this.cdpPort,
      connected: Boolean(this.conn && !this.conn.closed),
      consoleLogs: [...this.consoleLogs],
      networkFailures: [...this.networkFailures]
    };
  }

  getFrameSnapshot(sinceSeq = 0) {
    const alive = Boolean(this.conn && !this.conn.closed && this.cdpPort > 0);
    if (!alive) {
      return { alive: false, seq: 0 };
    }
    if (sinceSeq === this.frameSeq && this.liveFrameBase64) {
      return {
        alive: true,
        unchanged: true,
        seq: this.frameSeq,
        url: this.currentUrl,
        title: this.currentTitle,
        handoffMode: this.handoffMode
      };
    }
    return {
      alive: true,
      unchanged: false,
      seq: this.frameSeq,
      dataUrl: this.liveFrameBase64 ? `data:image/jpeg;base64,${this.liveFrameBase64}` : null,
      viewportWidth: this.viewportWidth,
      viewportHeight: this.viewportHeight,
      url: this.currentUrl,
      title: this.currentTitle,
      handoffMode: this.handoffMode
    };
  }

  async getStatus() {
    const alive = await this.isCdpAlive();
    const tabs = alive ? await this.listTabs() : [];
    const currentTab = tabs.find((t) => t.id === this.activeTargetId) || tabs[0] || null;
    if (currentTab) {
      this.currentUrl = currentTab.url || this.currentUrl;
      this.currentTitle = currentTab.title || this.currentTitle;
    }
    return {
      alive,
      cdpPort: alive ? this.cdpPort : 0,
      browserLabel: this.browserLabel || (alive ? `:${this.cdpPort}` : ''),
      activeTargetId: currentTab?.id || null,
      currentUrl: currentTab?.url || '',
      currentTitle: currentTab?.title || '',
      handoffMode: this.handoffMode,
      handoffPrompt: this.handoffPrompt,
      persistMarks: this.persistMarks,
      confirmHighRisk: this.confirmHighRisk,
      seq: this.frameSeq,
      lastScreenshotDataUrl: this.liveFrameBase64 ? `data:image/jpeg;base64,${this.liveFrameBase64}` : null,
      tabs,
      availableBrowsers: this.getAvailableBrowsers()
    };
  }

  async dispose(killBrowser = false) {
    if (this.conn) {
      await this.conn.send('Page.stopScreencast').catch(() => {});
      await this.conn
        .send('Runtime.evaluate', { expression: 'window.__dshPageAgent?.setOverlayState("idle", "")' })
        .catch(() => {});
      this.conn.close();
      this.conn = null;
    }
    if (killBrowser && this.browserProcess && !this.browserProcess.killed) {
      try {
        this.browserProcess.kill();
      } catch {}
      this.browserProcess = null;
    }
    this.cdpPort = 0;
    this.activeTargetId = null;
    this.liveFrameBase64 = null;
  }
}
