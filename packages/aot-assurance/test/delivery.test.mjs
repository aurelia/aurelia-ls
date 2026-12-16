import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { build } from 'vite';

import { ProductionBuildBatch } from '../out/build.js';
import { assertWrittenBuild, fixtureSourceTree, verifyBuildOutput, verifyPageDelivery } from '../out/delivery.js';
import { StaticBuildServer } from '../out/server.js';

const entry = 'assets/desk.js';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'assurance delivery '));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outDir = join(root, 'dist');
  const publicDir = join(root, 'public');
  await mkdir(publicDir);
  await writeFile(join(publicDir, 'pickup.txt'), 'West');
  await writeFile(join(root, 'index.html'), '<button></button><script type="module" src="/main.js"></script>');
  await writeFile(join(root, 'desk.css'), 'button { color: green }');
  await writeFile(join(root, 'detail.js'), 'export const detail = "Open";');
  const update = label => writeFile(join(root, 'main.js'), `
    import './desk.css';
    const desk = document.querySelector('button');
    desk.textContent = '${label} ' + await (await fetch('/pickup.txt')).text();
    desk.onclick = async () => { desk.textContent = (await import('./detail.js')).detail; };
  `);
  await update('Desk');
  const compile = async plugin => {
    const result = await build({
      root, configFile: false, mode: 'production', logLevel: 'silent',
      plugins: [plugin],
      build: {
        outDir, target: 'es2022', sourcemap: true, minify: false,
        rolldownOptions: { output: { entryFileNames: entry, chunkFileNames: 'assets/[name].js' } },
      },
    });
    return verifyBuildOutput(result, outDir, publicDir);
  };
  return { root, publicDir, outDir, update, compile };
}

test('two internally consistent builds cannot be paired across a public data change', async t => {
  const { root, compile } = await fixture(t);
  const before = await fixtureSourceTree(root);
  await compile();
  assert.equal(await fixtureSourceTree(root), before, 'Generated files are not fixture inputs');
  // Isolate the consumer boundary. This adapter does not invoke an AOT compiler.
  const adapterSpecifier = join(root, 'change.mjs');
  await writeFile(adapterSpecifier, `
    import { writeFile } from 'node:fs/promises';
    export function createAotAssuranceAdapter() {
      return {
        plugins: [{
          name: 'between-builds',
          buildStart() { return writeFile(new URL('./public/pickup.txt', import.meta.url), 'East'); },
        }],
        async readEvidence() { return {}; },
      };
    }
  `);
  assert.equal(await fixtureSourceTree(root), before, 'Tooling is outside the fixture-content fingerprint');
  await assert.rejects(ProductionBuildBatch.create({ adapterSpecifier, fixtureRoot: root, keepOutput: false }),
    /Fixture changed during the AOT build/);
  assert.notEqual(await fixtureSourceTree(root), before);
});

test('a late write, a late memory-only edit and a rejected build cannot certify delivery', async t => {
  const { outDir, compile } = await fixture(t);
  const good = await compile();
  for (const medium of ['disk', 'memory']) {
    await assert.rejects(compile({
      name: 'late-' + medium, enforce: 'post',
      async writeBundle(_, bundle) {
        const code = bundle[entry].code;
        const changed = code.replace('Desk ', 'Test ');
        assert.notEqual(changed, code);
        if (medium === 'disk') await writeFile(join(outDir, entry), changed);
        else bundle[entry].code = changed;
      },
    }), /Written bytes differ: assets\/desk.js/);
  }
  await assert.rejects(compile({
    name: 'stale-map', enforce: 'post',
    async writeBundle(_, bundle) {
      // The returned asset and disk agree, but not the chunk's map.
      const file = bundle[entry + '.map'];
      const map = JSON.parse(file.source);
      map.sourcesContent[0] = 'unrelated source';
      file.source = JSON.stringify(map);
      await writeFile(join(outDir, file.fileName), file.source);
    },
  }), /Detached source map sourcesContent/);
  await assert.rejects(compile({
    name: 'late-failure',
    writeBundle() { throw new Error('Rejected after writing'); },
  }), /Rejected after writing/);
  // Even the exact expected bytes can survive a failed invocation.
  await assertWrittenBuild(outDir, good);
  assert.deepEqual(await compile(), good);
});

test('one manifest covers assets and maps, even at reused names and lengths', async t => {
  const { outDir, update, compile } = await fixture(t);
  const original = await compile();
  await update('Test');
  const next = await compile();
  assert.notEqual(original.sha256, next.sha256);
  await assert.rejects(assertWrittenBuild(outDir, original), /Written bytes differ/);
  await update('Desk');
  assert.deepEqual(await compile(), original);
  for (const name of [entry + '.map', 'index.html', 'pickup.txt', original.files.find(f => f.fileName.endsWith('.css')).fileName]) {
    const file = join(outDir, name);
    const data = await readFile(file);
    data[0] ^= 1;
    await writeFile(file, data);
    await assert.rejects(assertWrittenBuild(outDir, original), /Written bytes differ/);
    data[0] ^= 1;
    await writeFile(file, data);
  }
  await writeFile(join(outDir, 'obsolete.js'), 'old');
  await assert.rejects(assertWrittenBuild(outDir, original), /Unaccounted build file: obsolete.js/);
  await rm(join(outDir, 'obsolete.js'));
  await rm(join(outDir, entry + '.map'));
  await assert.rejects(assertWrittenBuild(outDir, original), /Missing build files: assets\/desk.js.map/);
  await assert.rejects(assertWrittenBuild(outDir, { ...next, files: original.files }), /manifest/i);
});

test('same-page delivery distinguishes a live lazy import, substituted responses and download without execution', async t => {
  const { outDir, compile } = await fixture(t);
  const written = await compile();
  const server = new StaticBuildServer(outDir);
  const origin = await server.start();
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const visit = async journey => {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    try {
      return await verifyPageDelivery(page, origin, written, () => journey(page));
    } finally { await page.close(); }
  };
  for (const open of [false, true]) {
    const { delivery } = await visit(async page => {
      await page.goto(origin);
      await page.getByText('Desk West').waitFor();
      if (open) {
        await page.locator('button').click();
        await page.getByText('Open').waitFor();
      }
    });
    assert.equal(delivery.build, written.sha256);
    assert(delivery.executed.includes(entry));
    assert.equal(delivery.executed.includes('assets/detail.js'), open);
    assert(delivery.fetched.some(f => f.fileName === 'pickup.txt'));
    assert(!delivery.fetched.some(f => f.fileName.endsWith('.map')));
    assert(delivery.checkedMaps.includes('assets/detail.js.map'));
  }
  await assert.rejects(visit(async page => {
    await page.route('**/pickup.txt', route => route.fulfill({ body: 'East' }));
    await page.goto(origin);
    await page.getByText('Desk East').waitFor();
  }), /Fetched bytes differ: pickup.txt/);
  await assert.rejects(visit(async page => {
    const body = (await readFile(join(outDir, entry), 'utf8')).replace('Desk ', 'Test ');
    await page.route('**/desk.js', route => route.fulfill({ contentType: 'text/javascript', body }));
    await page.goto(origin);
    await page.getByText('Test West').waitFor();
  }), /Fetched bytes differ: assets\/desk.js/);
  await assert.rejects(visit(async page => {
    await page.route('**/pickup.txt', route => route.abort());
    await Promise.all([
      page.waitForEvent('requestfailed', request => request.url() === origin + '/pickup.txt'),
      page.goto(origin),
    ]);
  }), /No response observed: .*pickup.txt/);
  const mapName = join(outDir, entry + '.map');
  const original = await readFile(mapName);
  try {
    await assert.rejects(visit(async page => {
      await page.goto(origin);
      await page.getByText('Desk West').waitFor();
      await writeFile(mapName, '{}');
    }), /Served source map differs/);
  } finally { await writeFile(mapName, original); }
  await assert.rejects(visit(async page => {
    await page.route(origin + '/', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), 'content-security-policy': "script-src 'none'" } });
    });
    await page.goto(origin);
    const body = await page.evaluate(async url => (await fetch(url)).text(), entry);
    assert.equal(body, await readFile(join(outDir, entry), 'utf8'));
    assert.equal(await page.locator('button').innerText(), '');
  }), /No emitted entry executed/);
  await assertWrittenBuild(outDir, written);
});

test('a default icon fallback must not replace a real public asset', async t => {
  const { publicDir, outDir, compile } = await fixture(t);
  const bytes = Buffer.from([0, 1, 255]);
  await writeFile(join(publicDir, 'favicon.ico'), bytes);
  const manifest = await compile();
  const server = new StaticBuildServer(outDir);
  const origin = await server.start();
  try {
    assert(manifest.files.some(f => f.kind === 'public' && f.fileName === 'favicon.ico'));
    const response = await fetch(origin + '/favicon.ico');
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    await rm(join(outDir, 'favicon.ico'));
    assert.equal((await fetch(origin + '/favicon.ico')).status, 204);
    await assert.rejects(assertWrittenBuild(outDir, manifest), /Missing build files: favicon.ico/);
  } finally { await server.close(); }
});
