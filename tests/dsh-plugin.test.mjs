import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

test('lib/client.js registers Right-Sidebar native webview tab type, slots, and Desktop bridge poll', async () => {
  const clientCode = readFileSync(join(ROOT, 'lib', 'client.js'), 'utf-8');
  let loadedModule = null;
  const polledUrls = [];

  const mockWindow = {
    dshDesktop: {
      protocolVersion: 1,
      browser: {
        acquire: async () => ({ lease: 'lease-1', partition: 'part-1' }),
        release: async () => {},
        onOpenRequested: () => () => {}
      }
    },
    __ModuleLoader__: {
      load(entry) {
        loadedModule = entry;
      }
    }
  };

  vm.runInNewContext(clientCode, {
    window: mockWindow,
    fetch: async (url) => {
      polledUrls.push(String(url));
      // Hang poll gracefully after first capture so loop stays clean during test
      await new Promise((r) => setTimeout(r, 80));
      return { ok: true, json: async () => ({ commands: [] }) };
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {}
  });

  assert.equal(loadedModule.id, 'dsh-browser-harness');
  const mockUI = {
    Menu: 'MockMenu',
    IconGlobeOutline14: 'MockIconGlobe14',
    IconChevronLeftOutline14: 'MockIconLeft',
    IconChevronRightOutline14: 'MockIconRight',
    IconRefreshOutline14: 'MockIconRefresh',
    IconLinkOutline14: 'MockIconLink',
    IconRightUpOutline14: 'MockIconExt',
    IconEllipsisOutline16: 'MockIconMore',
    IconCheckOutline16: 'MockIconCheck',
    IconPauseOutline16: 'MockIconPause',
    IconPlayOutline16: 'MockIconPlay',
    IconSparkle16: 'MockIconSparkle'
  };
  const modExports = loadedModule.factory((pkg) => {
    if (pkg === '@deepseek-ai/dsh-client-ui-primitives') return mockUI;
    assert.equal(pkg, 'react');
    return {
      createElement: (tag, props, ...children) => ({ tag, props, children }),
      useState: (init) => [init, () => {}],
      useCallback: (fn) => fn,
      useEffect: () => {},
      useRef: (init) => ({ current: init }),
      Fragment: 'Fragment'
    };
  });

  const registeredTabs = [];
  const registeredSlots = [];
  const disposers = [];
  let openedKind = null;

  try {
    modExports.apply({
      effect: (fn) => {
        const dispose = fn();
        if (typeof dispose === 'function') disposers.push(dispose);
        return dispose;
      },
      locale: {
        register: () => () => {},
        bind: () => (k) => k
      },
      sidebarRightTabs: {
        register: (def) => {
          registeredTabs.push(def);
          return () => {};
        }
      },
      sidebarRight: {
        openTab: (kind) => {
          openedKind = kind;
        }
      },
      slots: {
        inject: (_slot, cb) => cb(),
        register: (meta, comp) => {
          registeredSlots.push({ meta, comp });
          return () => {};
        }
      }
    });

    assert.equal(registeredTabs.length, 1);
    assert.equal(registeredTabs[0].kind, 'browser');
    assert.equal(registeredTabs[0].priority, 'extension');
    assert.equal(registeredTabs[0].keepMounted, true);
    assert.equal(registeredSlots.length, 3);
    assert.equal(registeredSlots[0].meta.name, 'sidebar.right.pane.tab');
    assert.equal(registeredSlots[1].meta.name, 'sidebar.right.pane.tab.title');
    assert.equal(registeredSlots[2].meta.name, 'conversation.session.header.utilities');

    // Verify BrowserTabTitle renders icon + non-empty title even before <webview> dom-ready
    const TabTitleComp = registeredSlots[1].comp;
    const titleTree = TabTitleComp({
      useTabInfo: () => ({ tab: { id: 'tab-1', title: '浏览器' } })
    });
    assert.equal(titleTree.tag, 'Fragment');
    assert.equal(titleTree.children.length, 2);
    assert.equal(titleTree.children[1].children[0], '浏览器');

    // Verify BrowserTabBody renders toolbar with native UI.Menu & guard checked by default
    const TabBodyComp = registeredSlots[0].comp;
    const bodyTree = TabBodyComp({
      t: (k) => k,
      sessionId: 'sess-1',
      useTabInfo: () => ({ tab: { id: 'tab-1', title: '浏览器', navigation: {} } })
    });
    const toolbar = bodyTree.children[0];
    const agyBtn = toolbar.children.find((c) => c && c.props?.title === 'toolbar.agy');
    assert.ok(agyBtn, 'Expected AGY Sparkle HUD toggle button in browser toolbar');
    const menuEl = toolbar.children.find((c) => c && c.tag === 'MockMenu');
    assert.ok(menuEl, 'Expected BrowserTabBody to use native @deepseek-ai/dsh-client-ui-primitives Menu');
    assert.equal(menuEl.props.portal, true);
    assert.equal(menuEl.props.dense, true);
    assert.equal(menuEl.props.selection, 'check');
    assert.deepEqual(Array.from(menuEl.props.selectedIds), ['guard']);

    registeredSlots[2].meta.inject().openBrowserTab();
    assert.equal(openedKind, 'browser');

    await new Promise((r) => setTimeout(r, 25));
    assert.ok(polledUrls.some((u) => u.endsWith('/api/dsh-browser-harness/bridge/poll')));
  } finally {
    for (const dispose of disposers) {
      dispose();
    }
  }
});

test('WEBVIEW_PAGE_AGENT_BOOTSTRAP compiles and initializes __dshWebviewAgent cleanly', async () => {
  const { WEBVIEW_PAGE_AGENT_BOOTSTRAP } = await import('../src/dsh-plugin/webview-scripts.js');
  assert.doesNotThrow(() => new vm.Script(WEBVIEW_PAGE_AGENT_BOOTSTRAP, { filename: 'webview-bootstrap.js' }));

  const createMockElement = (tag, props = {}) => {
    const el = {
      id: '',
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      isConnected: true,
      style: {},
      className: '',
      classList: {
        add() {},
        remove() {},
        toggle() {}
      },
      textContent: '',
      innerText: '',
      innerHTML: '',
      value: '',
      scrollTop: 0,
      scrollHeight: 0,
      children: [],
      attrs: new Map(),
      attachShadow() {
        return {
          append(...items) {
            el.children.push(...items);
          },
          appendChild(child) {
            el.children.push(child);
            return child;
          }
        };
      },
      querySelector() {
        return createMockElement('span');
      },
      addEventListener() {},
      focus() {},
      setAttribute(k, v) {
        this.attrs.set(k, String(v));
      },
      getAttribute(k) {
        return this.attrs.get(k) ?? null;
      },
      hasAttribute(k) {
        return this.attrs.has(k);
      },
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      append(...items) {
        this.children.push(...items);
      },
      contains(other) {
        return other === this || this.children.includes(other);
      },
      getBoundingClientRect() {
        return props.rect || { left: 20, top: 40, width: 120, height: 36, right: 140, bottom: 76 };
      },
      remove() {},
      ...props
    };
    return el;
  };

  const submitBtn = createMockElement('button', { innerText: '提交测试' });
  const body = createMockElement('body', { innerText: 'Hello Sidebar Browser', children: [submitBtn] });
  const docEl = createMockElement('html', { clientWidth: 480, clientHeight: 820, children: [body] });

  const mockWindow = {
    innerWidth: 480,
    innerHeight: 820,
    devicePixelRatio: 2,
    scrollX: 0,
    scrollY: 0,
    scrollBy: () => {},
    scrollTo: () => {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', pointerEvents: 'auto', cursor: 'pointer' }),
    addEventListener: () => {}
  };
  const mockDocument = {
    title: 'Mock Sidebar Page',
    documentElement: docEl,
    body,
    getElementById: () => null,
    createElement: (tag) => createMockElement(tag),
    elementFromPoint: () => submitBtn,
    querySelector: () => null,
    querySelectorAll: () => []
  };

  vm.runInNewContext(WEBVIEW_PAGE_AGENT_BOOTSTRAP, {
    window: mockWindow,
    document: mockDocument,
    location: { href: 'https://example.com/' },
    console: { error: () => {}, warn: () => {}, log: () => {} },
    ShadowRoot: class {},
    Node: { ELEMENT_NODE: 1 },
    CSS: { escape: (s) => s },
    Map,
    Set,
    Math,
    Date,
    setTimeout,
    clearTimeout
  });

  assert.equal(typeof mockWindow.__dshWebviewAgent?.observe, 'function');
  assert.equal(typeof mockWindow.__dshWebviewAgent?.setTelemetry, 'function');
  assert.equal(typeof mockWindow.__dshWebviewAgent?.highlightTarget, 'function');
  assert.equal(typeof mockWindow.__dshWebviewAgent?.getDiagnostics, 'function');

  mockWindow.__dshWebviewAgent.setTelemetry({
    mode: 'thinking',
    label: '规划下一步操作',
    thought: '正在分析搜索框并准备提交查询',
    steps: [{ label: '打开页面', status: 'done' }, { label: '思考中', status: 'running' }],
    openPrompt: true
  });
  mockWindow.__dshWebviewAgent.showCursor(80, 58, true, '点击', { x: 20, y: 40, width: 120, height: 36 });

  const snapshot = mockWindow.__dshWebviewAgent.observe({});
  assert.equal(snapshot.url, 'https://example.com/');
  assert.equal(snapshot.title, 'Mock Sidebar Page');
  assert.equal(snapshot.viewportWidth, 480);
  assert.equal(snapshot.viewportHeight, 820);
  assert.equal(snapshot.marks.length, 1);
  assert.equal(snapshot.marks[0].ref, 1);
  assert.equal(snapshot.marks[0].text, '提交测试');
  const resolved = mockWindow.__dshWebviewAgent.resolveRef(1);
  assert.equal(resolved.rect.width, 120);
  assert.equal(resolved.rect.height, 36);
});

test('lib/index.js bundle declares Desktop bridge routes and all 11 browser tools', () => {
  const hostCode = readFileSync(join(ROOT, 'lib', 'index.js'), 'utf-8');
  assert.match(hostCode, /\/bridge\/poll/);
  assert.match(hostCode, /\/bridge\/result/);
  assert.match(hostCode, /\/bridge\/event/);
  for (const toolName of [
    'browser_open',
    'browser_observe',
    'browser_click',
    'browser_type',
    'browser_press_key',
    'browser_scroll',
    'browser_select',
    'browser_hover',
    'browser_tabs',
    'browser_diagnostics',
    'browser_handoff'
  ]) {
    assert.ok(hostCode.includes(`'${toolName}'`), `Missing tool ${toolName} in lib/index.js`);
  }
  assert.match(hostCode, /export\s*\{\s*Config\s*,\s*apply\s*,\s*inject\s*,\s*name\s*\}/);
});
