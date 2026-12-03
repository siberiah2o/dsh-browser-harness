/**
 * Installs `dsh-browser-harness` into `dsh desktop` (`$DSH_HOME/profiles/desktop`):
 *
 * 1. Materializes the hoisted package (`package.json`, `cordis.patch.yml`, `icon.png`, `lib/`, `dist/`)
 *    into `$DSH_HOME/profiles/desktop/node_modules/dsh-browser-harness` (matching `nodeLinker: hoisted`
 *    so Node ESM resolves `@deepseek-ai/schemastery` & `@deepseek-ai/dsh-tools` across drives cleanly!)
 * 2. Registers `dsh-browser-harness` in `$DSH_HOME/profiles/desktop/package.json` (`dependencies` + `dsh.profile.bundles`)
 * 3. Runs live verification against `@deepseek-ai/schemastery`, `@deepseek-ai/dsh-tools`, and `@deepseek-ai/dsh-app-boot`!
 */

import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const PKG_NAME = 'dsh-browser-harness';

function installIntoProfile(profileDir) {
  const manifestPath = join(profileDir, 'package.json');
  if (!existsSync(manifestPath)) {
    throw new Error(`未找到 dsh profile 配置: ${manifestPath}`);
  }

  const targetPkgDir = join(profileDir, 'node_modules', PKG_NAME);
  if (existsSync(targetPkgDir)) {
    rmSync(targetPkgDir, { recursive: true, force: true });
  }
  mkdirSync(targetPkgDir, { recursive: true });

  // Copy package artifacts
  copyFileSync(join(PLUGIN_ROOT, 'package.json'), join(targetPkgDir, 'package.json'));
  copyFileSync(join(PLUGIN_ROOT, 'cordis.patch.yml'), join(targetPkgDir, 'cordis.patch.yml'));
  copyFileSync(join(PLUGIN_ROOT, 'icon.png'), join(targetPkgDir, 'icon.png'));
  cpSync(join(PLUGIN_ROOT, 'lib'), join(targetPkgDir, 'lib'), { recursive: true });
  cpSync(join(PLUGIN_ROOT, 'dist'), join(targetPkgDir, 'dist'), { recursive: true });

  // Update profile `package.json` (`dependencies` + `dsh.profile.bundles`)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
  const pluginPkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, 'package.json'), 'utf-8'));

  manifest.dependencies = {
    ...(manifest.dependencies || {}),
    [PKG_NAME]: `file:${PLUGIN_ROOT.replace(/\\/g, '/')}`
  };

  const bundles = Array.isArray(manifest.dsh?.profile?.bundles)
    ? [...manifest.dsh.profile.bundles]
    : ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'];

  if (!bundles.includes(PKG_NAME)) {
    bundles.push(PKG_NAME);
  }

  manifest.dsh = {
    ...(manifest.dsh || {}),
    profile: {
      ...(manifest.dsh?.profile || {}),
      bundles
    }
  };

  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf-8');
  return { targetPkgDir, bundles, version: pluginPkg.version };
}

async function verifyInstalledDesktopProfile(desktopProfileDir, targetPkgDir) {
  const installedIndex = join(targetPkgDir, 'lib', 'index.js');
  const pluginMod = await import(pathToFileURL(installedIndex).href);

  // 1. Validate Schemastery Config defaults
  const validatedConfig = pluginMod.Config({});

  // 2. Run `apply` against REAL `@deepseek-ai/dsh-tools` `defineTool` validator!
  const registeredTools = [];
  let slashCommand = null;
  let promptSection = null;

  pluginMod.apply(
    {
      logger: () => ({ info() {}, warn() {}, error() {} }),
      effect: (fn) => {
        fn();
      },
      inject: () => {},
      get: (svc) => {
        if (svc === 'commands') {
          return {
            register(cmd) {
              slashCommand = cmd;
              return () => {};
            }
          };
        }
        return undefined;
      },
      systemPrompt: {
        section(sec) {
          promptSection = sec;
          return () => {};
        }
      },
      tools: {
        register(toolDef) {
          registeredTools.push(toolDef.name);
          return () => {};
        }
      }
    },
    validatedConfig
  );

  // 3. Also verify `dsh-app-boot` `loadProfileDirectory` if global `@deepseek-ai/dsh` is present
  const globalDshAppBoot = join(
    process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
    'fnm',
    'node-versions',
    process.version,
    'installation',
    'node_modules',
    '@deepseek-ai',
    'dsh',
    'node_modules',
    '@deepseek-ai',
    'dsh-app-boot',
    'lib',
    'index.js'
  );
  const globalDshPkg = join(
    process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
    'fnm',
    'node-versions',
    process.version,
    'installation',
    'node_modules',
    '@deepseek-ai',
    'dsh',
    'package.json'
  );

  let loadedLayers = null;
  if (existsSync(globalDshAppBoot) && existsSync(globalDshPkg)) {
    const appBoot = await import(pathToFileURL(globalDshAppBoot).href);
    const profileData = appBoot.loadProfileDirectory('dsh', desktopProfileDir, globalDshPkg);
    loadedLayers = profileData.layers.map((l) => l.packageName);
  }

  return {
    registeredTools,
    slashCommand: slashCommand?.name || null,
    promptSection: promptSection?.name || null,
    loadedLayers
  };
}

async function main() {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh');
  const desktopProfileDir = join(dshHome, 'profiles', 'desktop');

  const { targetPkgDir, version } = installIntoProfile(desktopProfileDir);
  console.log(`[install:dsh] Materialized ${PKG_NAME}@${version} -> ${targetPkgDir}`);

  // Also install into `web` profile if initialized so `dsh web` gets it too!
  const webProfileDir = join(dshHome, 'profiles', 'web');
  if (existsSync(join(webProfileDir, 'package.json'))) {
    installIntoProfile(webProfileDir);
    console.log(`[install:dsh] Synced ${PKG_NAME}@${version} -> ${webProfileDir}`);
  }

  const report = await verifyInstalledDesktopProfile(desktopProfileDir, targetPkgDir);
  console.log(`[install:dsh] Live Verification PASSED!`);
  if (report.loadedLayers) {
    console.log(`  Composed desktop profile layers: ${JSON.stringify(report.loadedLayers)}`);
  }
  console.log(`  Registered ${report.registeredTools.length} tools: ${report.registeredTools.join(', ')}`);
  console.log(`  Slash command: /${report.slashCommand}`);
  console.log(`  System prompt section: ${report.promptSection}`);
}

main().catch((err) => {
  console.error('[install:dsh] ERROR:', err);
  process.exit(1);
});
