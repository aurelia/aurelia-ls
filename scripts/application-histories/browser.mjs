import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest } from '../release-hosts/install.mjs';
import { createDispatchWorld, observeDispatch } from './dispatch-world.mjs';

const dependencies = createRequire(new URL('../../packages/aot-assurance/package.json', import.meta.url));

// Build the actual entry through the app's config. A detached provider is a
// useful observation only if this import, not some unrelated dependency, failed.
async function bundle(build, world) {
  try {
    const { output } = await build({
      root: world.root, configFile: world.config, logLevel: 'silent',
      build: { write: false, target: 'es2022', minify: true },
    });
    const chunks = output.filter(file => file.type === 'chunk');
    assert.ok(chunks.length === 1 && chunks[0].isEntry, 'Expected one dispatch entry');
    const entry = chunks[0];
    const html = output.find(file => file.fileName === 'index.html')?.source;
    assert.ok(typeof html === 'string' && html.includes(entry.fileName), 'Missing dispatch shell');
    return { html, entry };
  } catch (error) {
    if (error.message?.includes('failed to resolve import "@dispatch/shift"')) return null;
    throw error;
  }
}

// The entry's claimed import paths and the code actually running in the
// browser are independent witnesses. A symlink can change under a cached ID.
async function submit(browser, { html, entry }) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const origin = 'https://dispatch.invalid/';
  const script = new URL(entry.fileName, origin).href;
  page.setDefaultTimeout(7500);
  try {
    const errors = [];
    page.on('pageerror', error => errors.push(error));
    await page.route('**/*', route => {
      const url = route.request().url();
      if (url === origin) return route.fulfill({ contentType: 'text/html', body: html });
      if (url === script) return route.fulfill({ contentType: 'text/javascript', body: entry.code });
      return route.abort();
    });
    const [response] = await Promise.all([page.waitForResponse(script), page.goto(origin)]);
    assert.equal(digest(await response.body()), digest(entry.code), 'Different entry delivered');
    const read = selector => page.locator(selector).textContent();
    const click = id => page.locator('#' + id).click();
    const first = await read('#first');
    const driver = await read('#driver');
    const recipient = await read('#recipient');
    await click('reverse');
    await click('review');
    const reversed = await read('#first');
    const ticket = await read('#ticket');
    const receipt = await read('output:not(#driver)');
    assert.equal(errors.length, 0, 'Unexpected page errors');
    return { first, driver, recipient, reversed, ticket, receipt };
  } finally {
    await page.close();
  }
}

function mismatch(input, actual) {
  const night = input.provider === 'night';
  const first = night ? 'Coast' : 'North';
  // This is an outcome of the intermediate app, not an endorsement of it.
  // Editing only one side of the field rename still mounts a blank output.
  const driver = night ? (input.script === input.view ? 'Noah' : '') : 'Alex';
  const expected = {
    first, driver, recipient: 'Jo', reversed: 'South', ticket: 'S-09',
    receipt: JSON.stringify(['South', first]),
  };
  return Object.keys(expected).find(field => expected[field] !== actual[field]);
}

/** A fresh Vite build and page per inspection, not a retained Vite watcher.
 * Restart drops the browser, never the workspace. Requires local Chromium. */
export async function replay(steps) {
  if (!steps.includes('inspect')) return { status: 'invalid' };
  const { build } = await import(pathToFileURL(dependencies.resolve('vite')));
  const { chromium } = dependencies('playwright');
  const world = createDispatchWorld();
  const observations = [];
  let browser;
  try {
    for (const step of steps) {
      if (step === 'restart') {
        await browser?.close();
        browser = undefined;
      } else if (step !== 'inspect') {
        world.apply(step);
      } else {
        const input = observeDispatch(world);
        const artifact = await bundle(build, world);
        assert.deepEqual(observeDispatch(world), input, 'Build changed its inputs');
        if ((input.provider === 'detached') !== (artifact == null)) {
          return { status: 'fail', signature: 'browser:' + input.provider + ':resolution',
            evidence: { input, built: artifact != null } };
        }
        if (!artifact) {
          observations.push({ input, built: false });
          continue;
        }
        browser ??= await chromium.launch({ headless: true });
        const actual = await submit(browser, artifact);
        const field = mismatch(input, actual);
        if (field) return { status: 'fail', signature: 'browser:' + input.provider + ':' + field, evidence: { input, actual } };
        const script = input.provider === 'night' ? world.night : world.entry;
        for (const file of [script, path.join(path.dirname(script), 'shift.html')]) {
          const selected = artifact.entry.moduleIds.some(id => {
            const source = id.split('?')[0];
            return path.isAbsolute(source) && realpathSync.native(source) === file;
          });
          if (!selected) return { status: 'fail', signature: 'browser:' + input.provider + ':owner',
            evidence: { input, actual, missing: path.basename(file) } };
        }
        observations.push({ input, actual });
      }
    }
    return { status: 'pass', evidence: { observations } };
  } finally {
    try { await browser?.close(); } finally { world.dispose(); }
  }
}
