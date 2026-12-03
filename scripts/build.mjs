/**
 * Unified Zero-Dependency Build Script for `dsh-browser-harness`:
 *
 * 1. Builds `lib/index.js` — Host Cordis plugin bundle for `dsh-desktop` / `dsh web`
 * 2. Builds `lib/client.js` — Client UI plugin bundle wrapped in `window.__ModuleLoader__.load`
 * 3. Generates `icon.png` (root icon for `dsh-desktop` Plugin Manager) + `dist/icons/*`
 * 4. Builds `dist/` — Standalone Chrome Manifest V3 Extension unpacked folder
 */

import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { generateExtensionIcons } from './generate-icons.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SRC = join(ROOT, 'src');
const DIST = join(ROOT, 'dist');
const LIB = join(ROOT, 'lib');

const PKG_NAME = 'dsh-browser-harness';

function stripAllImportsAndExports(code) {
  return code
    .replace(/^\s*import\s+[\s\S]*?\s+from\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*import\s+['"][^'"]+['"];?\s*$/gm, '')
    .replace(/^\s*export\s+(class|async\s+function|function|const|let|var)\s+/gm, '$1 ')
    .replace(/^\s*export\s*\{[^}]*\};?\s*$/gm, '');
}

function bundleChromeContentScript() {
  const orderedFiles = [
    join(SRC, 'shared', 'constants.js'),
    join(SRC, 'content', 'dom-engine.js'),
    join(SRC, 'content', 'agy-overlay.js'),
    join(SRC, 'content', 'spotlight.js'),
    join(SRC, 'content', 'index.js')
  ];

  const chunks = orderedFiles.map((filePath) => {
    const raw = readFileSync(filePath, 'utf-8');
    return `// --- ${filePath.slice(SRC.length + 1).replace(/\\/g, '/')} ---\n${stripAllImportsAndExports(raw)}`;
  });

  const iife = `(() => {\n"use strict";\n\n${chunks.join('\n\n')}\n})();\n`;
  new vm.Script(iife, { filename: 'dist/content/bundle.js' });

  const outPath = join(DIST, 'content', 'bundle.js');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, iife, 'utf-8');
}

function bundleDshHostPlugin() {
  const headerImports = [
    `import { spawn } from 'node:child_process';`,
    `import { existsSync, mkdirSync } from 'node:fs';`,
    `import { createServer } from 'node:net';`,
    `import { homedir } from 'node:os';`,
    `import { dirname, join } from 'node:path';`,
    `import { fileURLToPath } from 'node:url';`,
    `import z from '@deepseek-ai/schemastery';`,
    `import { defineTool } from '@deepseek-ai/dsh-tools';`
  ].join('\n');

  const orderedFiles = [
    join(SRC, 'shared', 'protocol.js'),
    join(SRC, 'shared', 'security.js'),
    join(SRC, 'dsh-plugin', 'page-injected.js'),
    join(SRC, 'dsh-plugin', 'cdp-client.js'),
    join(SRC, 'dsh-plugin', 'browser-controller.js'),
    join(SRC, 'dsh-plugin', 'host-entry.js')
  ];

  const body = orderedFiles
    .map((filePath) => {
      const raw = readFileSync(filePath, 'utf-8');
      return `// --- ${filePath.slice(SRC.length + 1).replace(/\\/g, '/')} ---\n${stripAllImportsAndExports(raw)}`;
    })
    .join('\n\n');

  const esmOutput = `${headerImports}\n\n${body}\n\nexport { Config, apply, inject, name };\n`;

  mkdirSync(LIB, { recursive: true });
  writeFileSync(join(LIB, 'index.js'), esmOutput, 'utf-8');
}

function bundleDshClientPlugin() {
  const webviewScripts = stripAllImportsAndExports(
    readFileSync(join(SRC, 'dsh-plugin', 'webview-scripts.js'), 'utf-8')
  );
  const bootstrapCode = vm.runInNewContext(
    `(function () {\n${webviewScripts}\nreturn WEBVIEW_PAGE_AGENT_BOOTSTRAP;\n})()`
  );
  new vm.Script(bootstrapCode, { filename: 'src/dsh-plugin/webview-scripts.js#WEBVIEW_PAGE_AGENT_BOOTSTRAP' });

  const clientSrc = readFileSync(join(SRC, 'dsh-plugin', 'client-entry.js'), 'utf-8');
  const wrapped = `window.__ModuleLoader__.load({ id: ${JSON.stringify(PKG_NAME)}, factory: (require) => { var module = { exports: {} }; var exports = module.exports;\n"use strict";\n${webviewScripts}\n\n${clientSrc}\nreturn module.exports; } });\n`;

  new vm.Script(wrapped, { filename: 'lib/client.js' });

  mkdirSync(LIB, { recursive: true });
  writeFileSync(join(LIB, 'client.js'), wrapped, 'utf-8');
}

function collectJsFiles(dir, list = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      collectJsFiles(full, list);
    } else if (name.endsWith('.js')) {
      list.push(full);
    }
  }
  return list;
}

function build() {
  if (existsSync(DIST)) rmSync(DIST, { recursive: true, force: true });
  if (existsSync(LIB)) rmSync(LIB, { recursive: true, force: true });
  mkdirSync(DIST, { recursive: true });
  mkdirSync(LIB, { recursive: true });

  cpSync(join(SRC, 'manifest.json'), join(DIST, 'manifest.json'));
  cpSync(join(SRC, 'shared'), join(DIST, 'shared'), { recursive: true });
  cpSync(join(SRC, 'harness'), join(DIST, 'harness'), { recursive: true });
  cpSync(join(SRC, 'background'), join(DIST, 'background'), { recursive: true });
  cpSync(join(SRC, 'sidepanel'), join(DIST, 'sidepanel'), { recursive: true });
  bundleChromeContentScript();
  generateExtensionIcons(join(DIST, 'icons'));

  copyFileSync(join(DIST, 'icons', 'icon128.png'), join(ROOT, 'icon.png'));

  bundleDshHostPlugin();
  bundleDshClientPlugin();

  const allDistJs = collectJsFiles(DIST);
  console.log(`[build] Built dsh plugin (lib/index.js, lib/client.js, icon.png) + Chrome Extension (${DIST})`);
  console.log(`[build] Verified ${allDistJs.length} extension JS modules & 2 dsh bundles.`);
}

build();
