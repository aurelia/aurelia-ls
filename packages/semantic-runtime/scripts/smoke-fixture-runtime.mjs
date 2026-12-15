import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reportFixtureSelectionErrors, selectFixturePaths } from './fixture-selection.mjs';

const packageRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const workspaceRoot = path.resolve(packageRoot, '../..');
const workspaceRequire = createRequire(path.join(workspaceRoot, 'package.json'));
const keepTemp = process.env.FIXTURE_RUNTIME_KEEP_TEMP === '1';

const { paths, errors } = await selectFixturePaths({
  args: process.argv.slice(2),
  defaults: [{ root: path.join(packageRoot, 'fixtures/app-builder') }],
  collect: collectRunnableFixtureRoots,
});
const start = shardBound('FIXTURE_RUNTIME_START', 'SMOKE_START', 0);
const limit = shardBound('FIXTURE_RUNTIME_LIMIT', 'SMOKE_LIMIT', Number.POSITIVE_INFINITY);
if (errors.length > 0) {
  reportFixtureSelectionErrors(errors);
} else {
  await runSmoke(paths.slice(start, start + limit));
}

function shardBound(primary, fallback, defaultValue) {
  const option = process.env[primary] == null ? fallback : primary;
  const raw = process.env[option];
  if (raw == null) return defaultValue;
  const value = Number(raw);
  if (!raw.trim() || !Number.isSafeInteger(value) || value < 0) {
    errors.push({ option, value: raw, reason: 'expected-nonnegative-safe-integer' });
  }
  return value;
}

async function runSmoke(fixtureRoots) {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'aurelia-ls-fixture-runtime-'));
  try {
    const results = [];
    for (const fixtureRoot of fixtureRoots) {
      results.push(await smokeFixtureRuntime(fixtureRoot, tempRoot));
    }

    const failures = results.filter((result) => !result.ok);
    const summary = {
      ok: failures.length === 0,
      tempRoot: slash(tempRoot),
      start,
      limit: Number.isFinite(limit) ? limit : null,
      eligibleFixtureCount: paths.length,
      emptyShard: fixtureRoots.length === 0,
      fixtureCount: results.length,
      failures,
      fixtures: results,
    };
    if (failures.length > 0) {
      console.error(JSON.stringify(summary, null, 2));
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify(summary, null, 2));
    }
  } finally {
    if (!keepTemp && process.exitCode !== 1) {
      await rm(tempRoot, { recursive: true, force: true });
    }
  }
}

async function collectRunnableFixtureRoots(root, discovered) {
  const packageJson = await readJsonIfExists(path.join(root, 'package.json'));
  const hasRuntimeShape = packageJson?.scripts?.check != null
    && packageJson.scripts?.build != null
    && await fileExists(path.join(root, 'index.html'));
  if (hasRuntimeShape) {
    discovered.push(root);
    return;
  }
  for (const entry of await readdirIfExists(root)) {
    if (entry.isDirectory()) {
      await collectRunnableFixtureRoots(path.join(root, entry.name), discovered);
    }
  }
}

async function smokeFixtureRuntime(fixtureRoot, tempRoot) {
  const fixtureName = slash(path.relative(packageRoot, fixtureRoot));
  const copiedRoot = await copyFixture(fixtureRoot, tempRoot);
  const install = runShell('pnpm install --silent --no-frozen-lockfile', copiedRoot, 180_000);
  if (!install.ok) {
    return failedFixture(fixtureName, 'install', install, copiedRoot);
  }
  const check = runShell('pnpm check', copiedRoot, 120_000);
  if (!check.ok) {
    return failedFixture(fixtureName, 'check', check, copiedRoot);
  }
  const build = runShell('pnpm build', copiedRoot, 120_000);
  if (!build.ok) {
    return failedFixture(fixtureName, 'build', build, copiedRoot);
  }
  const render = await renderFixture(copiedRoot);
  if (!render.ok) {
    return failedFixture(fixtureName, 'render', render, copiedRoot);
  }
  return {
    fixture: fixtureName,
    ok: true,
    copiedRoot: slash(copiedRoot),
    render: {
      bodyTextLength: render.bodyTextLength,
      bodyHtmlLength: render.bodyHtmlLength,
    },
  };
}

async function copyFixture(fixtureRoot, tempRoot) {
  const copiedRoot = path.join(tempRoot, safeFileName(path.relative(packageRoot, fixtureRoot)));
  await rm(copiedRoot, { recursive: true, force: true });
  await cp(fixtureRoot, copiedRoot, { recursive: true });
  return copiedRoot;
}

async function renderFixture(root) {
  const { chromium } = workspaceRequire('playwright');
  const fixtureRequire = createRequire(path.join(root, 'package.json'));
  const { createServer } = await import(pathToFileURL(fixtureRequire.resolve('vite')).href);
  const server = await createServer({
    root,
    logLevel: 'silent',
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
      hmr: false,
    },
  });
  const errors = [];
  let browser;
  try {
    await server.listen();
    const address = server.httpServer.address();
    const port = typeof address === 'object' && address != null ? address.port : null;
    if (port == null) {
      throw new Error('Vite server did not expose a port.');
    }
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(`console:${message.text()}`);
      }
    });
    page.on('pageerror', (error) => {
      errors.push(`pageerror:${error.message}`);
    });
    await page.goto(`http://127.0.0.1:${port}/`, {
      waitUntil: 'networkidle',
      timeout: 45_000,
    });
    await page.waitForTimeout(500);
    const bodyText = (await page.locator('body').innerText({ timeout: 5_000 })).trim();
    const bodyHtmlLength = await page.locator('body').evaluate((body) => body.innerHTML.length);
    if (bodyText.length === 0 || bodyHtmlLength < 10) {
      errors.push(`blank-or-thin-render:text=${bodyText.length}:html=${bodyHtmlLength}`);
    }
    return {
      ok: errors.length === 0,
      bodyTextLength: bodyText.length,
      bodyHtmlLength,
      errors,
    };
  } finally {
    if (browser != null) {
      await browser.close();
    }
    await server.close();
  }
}

function runShell(command, cwd, timeout) {
  const shellCommand = process.platform === 'win32' ? 'cmd.exe' : '/bin/sh';
  const shellArgs = process.platform === 'win32' ? ['/d', '/c', command] : ['-c', command];
  const result = spawnSync(shellCommand, shellArgs, {
    cwd,
    encoding: 'utf8',
    timeout,
    maxBuffer: 1024 * 1024 * 20,
  });
  return {
    ok: result.status === 0,
    command,
    status: result.status,
    signal: result.signal,
    stdout: result.stdout?.slice(-4_000) ?? '',
    stderr: result.stderr?.slice(-4_000) ?? '',
  };
}

function failedFixture(fixture, phase, detail, copiedRoot) {
  return {
    fixture,
    ok: false,
    copiedRoot: slash(copiedRoot),
    phase,
    detail,
  };
}

async function readJsonIfExists(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

async function fileExists(filePath) {
  try {
    await readFile(filePath);
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

async function readdirIfExists(dirPath) {
  try {
    return await readdir(dirPath, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

function safeFileName(value) {
  return value.replace(/[\\/:*?"<>|]/g, '__');
}

function slash(value) {
  return value.replace(/\\/g, '/');
}
