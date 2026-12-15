// Actual shipped router outcomes, independent of either language tool.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

export async function bundle(root, { typecheck = true } = {}) {
  const resolve = createRequire(path.join(root, 'package.json')).resolve;
  if (typecheck) {
    const cli = path.join(path.dirname(resolve('typescript/package.json')), 'bin/tsc');
    execFileSync(process.execPath, [cli, '--noEmit'], { cwd: root, windowsHide: true });
  }
  const { build } = await import(pathToFileURL(resolve('vite')));
  const cwd = process.cwd();
  process.chdir(root);
  try {
    return (await build({ root, mode: 'production', logLevel: 'error',
      build: { target: 'es2022', write: false } })).output;
  } finally { process.chdir(cwd); }
}

export async function serveBoard(browser, files) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const origin = 'https://boarding.test';
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    const document = route.request().resourceType() === 'document';
    const asset = files.find(item => item.fileName === (document ? 'index.html' : url.pathname.slice(1)));
    if (url.origin !== origin || !asset) return route.abort();
    return route.fulfill({
      contentType: document ? 'text/html; charset=utf-8' : asset.type === 'chunk' ? 'text/javascript' : 'text/css',
      body: asset.code ?? asset.source,
    });
  });
  const open = async () => {
    await page.goto(origin);
    await page.getByText('Today', { exact: true }).waitFor();
  };
  await open();
  return { page, open, errors, origin };
}

async function board(browser, root, linked) {
  const files = await bundle(root);
  const entry = files.find(item => item.type === 'chunk' && item.isEntry);
  assert.equal(Object.keys(entry.modules).some(file => file.endsWith('/vendor/card-kit/src/index.js')), linked);
  const { page, open, errors, origin } = await serveBoard(browser, files);
  const click = label => page.getByText(label, { exact: true }).click();
  const result = {};
  const arrival = async (label, heading, address) => {
    await page.getByRole('heading', { name: heading, exact: true }).waitFor();
    assert.equal(page.url(), origin + address);
    result[label] = { heading, address };
  };
  const recap = key => arrival(key, linked ? 'Reports' : 'Archive', linked ? '/reports' : '/archive');
  result.vendor = await page.locator('release-card').allTextContents();
  assert.deepEqual(result.vendor, linked ? ['Package card'] : []);
  const label = page.locator('voyage-card h1');
  assert.equal(await label.innerText(), 'Noord');
  await page.locator('button').first().click();
  assert.equal(await label.innerText(), 'NDSM');
  const link = page.getByText('Shift recap', { exact: true });
  result.href = new URL(await link.getAttribute('href'), page.url()).pathname;
  assert.equal(result.href, '/reports');
  await link.click();
  await recap('root');
  await page.reload();
  await recap('reload');
  for (const desk of ['North', 'South']) {
    await open();
    await click(desk + ' desk');
    await click('Desk reports');
    await arrival(desk, desk === 'North' ? 'North archive' : 'South reports',
      desk === 'North' ? '/north/summary' : '/south/reports');
    await page.locator('.desk button').click();
    await recap(desk + ' imperative');
  }
  await page.close();
  assert.deepEqual(errors, []);
  return result;
}

export async function witness({ alphaRoot, betaRoot }) {
  const browser = await chromium.launch();
  try {
    return { alpha: await board(browser, alphaRoot, true), beta: await board(browser, betaRoot, false) };
  } finally { await browser.close(); }
}
