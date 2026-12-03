import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DIST = join(__dirname, '..', 'dist');

test('Built dist/background/service-worker.js loads cleanly and handles RPC messages', async () => {
  const storageMem = {};
  let messageListener = null;

  globalThis.chrome = {
    storage: {
      local: {
        get: async (k) => ({ [k]: storageMem[k] }),
        set: async (obj) => Object.assign(storageMem, obj)
      }
    },
    debugger: {
      onEvent: { addListener: () => {} },
      onDetach: { addListener: () => {} },
      attach: async () => {},
      detach: async () => {},
      sendCommand: async () => ({})
    },
    runtime: {
      onInstalled: { addListener: () => {} },
      onConnect: { addListener: () => {} },
      onMessage: {
        addListener: (fn) => {
          messageListener = fn;
        }
      },
      sendMessage: async () => ({}),
      getPlatformInfo: (cb) => cb && cb({ os: 'win' })
    },
    sidePanel: {
      setPanelBehavior: async () => {},
      open: async () => {}
    },
    commands: {
      onCommand: { addListener: () => {} }
    },
    tabs: {
      onUpdated: { addListener: () => {} },
      query: async () => [{ id: 101, title: 'Test Tab', url: 'https://deepseek.com', active: true }],
      get: async (id) => ({ id, title: 'Test Tab', url: 'https://deepseek.com', status: 'complete', active: true })
    }
  };

  const swUrl = pathToFileURL(join(DIST, 'background', 'service-worker.js')).href;
  await import(swUrl);

  assert.equal(typeof messageListener, 'function');

  // Test GET_SETTINGS RPC
  const settingsRes = await new Promise((resolve) => {
    messageListener({ type: 'dsh:get-settings' }, {}, resolve);
  });
  assert.equal(settingsRes.ok, true);
  assert.equal(settingsRes.settings.model, 'deepseek-flash');

  // Test GET_STATE RPC
  const stateRes = await new Promise((resolve) => {
    messageListener({ type: 'dsh:get-state' }, {}, resolve);
  });
  assert.equal(stateRes.ok, true);
  assert.equal(stateRes.state.status, 'idle');
});

test('Built dist/content/bundle.js executes cleanly inside isolated page context and responds to CS_PING', () => {
  const bundleCode = readFileSync(join(DIST, 'content', 'bundle.js'), 'utf-8');
  let csListener = null;

  const makeEl = () => ({
    id: '',
    className: '',
    style: {},
    textContent: '',
    innerHTML: '',
    isConnected: true,
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    addEventListener() {},
    append() {},
    appendChild() {},
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
    attachShadow: () => ({ append() {}, appendChild() {} }),
    remove() {}
  });

  const sandboxWindow = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener() {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto' })
  };

  const context = vm.createContext({
    window: sandboxWindow,
    document: {
      title: 'Mock Page',
      documentElement: makeEl(),
      body: makeEl(),
      getElementById: () => null,
      createElement: () => makeEl(),
      createDocumentFragment: () => makeEl()
    },
    location: { href: 'https://example.com' },
    chrome: {
      runtime: {
        sendMessage: () => Promise.resolve({}),
        onMessage: {
          addListener: (fn) => {
            csListener = fn;
          }
        }
      }
    },
    setTimeout,
    clearTimeout
  });

  vm.runInContext(bundleCode, context, { filename: 'dist/content/bundle.js' });
  assert.equal(sandboxWindow.__DSH_CONTENT_READY__, true);
  assert.equal(typeof csListener, 'function');

  let pingReply = null;
  csListener({ type: 'dsh:cs-ping' }, {}, (res) => {
    pingReply = res;
  });
  assert.equal(pingReply?.ok, true);
});
