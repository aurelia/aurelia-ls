import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { copyFile, cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
import { AOT_RECEIPT_FILE, aureliaAot } from '@aurelia-ls/aot-vite';
import official from '@aurelia/vite-plugin';
import { chromium } from 'playwright';
import { build } from 'vite';
import { assignmentHistory } from '../../../scripts/application-histories/assignments.mjs';
import { fixtureSourceTree, outputFiles } from '../out/delivery.js';
import { frameworkEsmAliases, frameworkPackages } from '../out/framework-esm.js';
import { assertProjectsAndMilestonesBuildEvidence } from '../out/projects-and-milestones-expectations.js';
import { StaticBuildServer } from '../out/server.js';
import { nextBuild } from './watch-events.mjs';

const seed = resolve(import.meta.dirname, '../../../fixtures/projects-and-milestones');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const alias = frameworkEsmAliases('router');
const conventions = { include: '**/src/**/*.{ts,js,html}', transformStandardDecorators: true };
const assigned = 'Check receipt 📎';
const route = 'src/routes/task-item-list-route.html';

async function observe(browser, directory, entry) {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => errors.push(msg.text()));
  const server = new StaticBuildServer(directory);
  const navigate = name => page.locator('my-app > main > nav').getByRole('link', { name, exact: true }).click();
  const readCells = rows => rows.last().locator('td').allTextContents().then(cells => cells.slice(0, 3).map(t => t.trim()));
  try {
    const url = await server.start();
    // Check the script from this navigation, not a second request for the same URL.
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === new URL(entry, url).href),
      page.goto(url),
    ]);
    const delivered = sha(await response.body());
    assert.equal(delivered, sha(await readFile(resolve(directory, entry))));
    await page.locator('project-list-route > section > ul > li > span').nth(1).waitFor();

    // The other form deliberately still uses title, including the same field id.
    await navigate('Reviews');
    const reviews = page.locator('review-item-list-route tbody tr');
    await reviews.nth(1).waitFor();
    await page.locator('#title-field').fill('Review control');
    await page.locator('#reviewer-field').selectOption({ label: 'Grace Hopper' });
    await page.getByRole('button', { name: 'Create review' }).click();
    await reviews.nth(2).waitFor();
    const review = await readCells(reviews);

    await navigate('Assignments');
    const tasks = page.locator('task-item-list-route tbody tr');
    await tasks.nth(2).waitFor();
    await page.locator('#title-field').fill(assigned);
    await page.locator('#done-field').check();
    await page.locator('#project-id-field').selectOption({ label: 'Docs cleanup' });
    await page.getByRole('button', { name: 'Create assignment' }).click();
    await tasks.nth(3).waitFor();
    const row = await readCells(tasks);
    const status = await page.locator('#assignment-create-status').innerText();
    await tasks.nth(3).getByRole('link', { name: 'Open assignment' }).click();
    const article = page.locator('task-item-detail-route article');
    await article.locator('p').nth(1).waitFor();
    const detail = await article.locator('h2, p').allTextContents();

    // A missing label does not mean that we lost the link to the project.
    await navigate('Projects');
    await page.locator('project-list-route li').filter({ hasText: 'Docs cleanup' })
      .getByRole('link', { name: 'Open project' }).click();
    const projectRows = page.locator('project-detail-route tbody tr');
    await projectRows.nth(1).waitFor();
    const linked = (await readCells(projectRows)).slice(0, 2);
    assert.deepEqual(errors, []);
    return { delivered, state: { review, row, status, detail, linked } };
  } finally {
    await page.close();
    await server.close();
  }
}

function expected(id) {
  const title = id === 'owner' ? '' : assigned;
  return {
    review: ['Review control', 'Grace Hopper', 'Open'],
    row: [title, id === 'dependency' ? '' : 'Docs cleanup', 'Done'],
    status: 'Assignment saved.',
    detail: [title, 'Done: Done', 'Project: ' + (id === 'dependency' || id === 'list' ? '' : 'Docs cleanup')],
    linked: [title, 'Done'],
  };
}

test('one assignment watcher follows owner and dependency changes, a failed rebuild and restoration', async t => {
  const work = await mkdtemp(resolve(tmpdir(), 'aot-assignment-'));
  const root = resolve(work, 'app');
  const browser = await chromium.launch();
  t.after(async () => {
    await browser.close();
    await rm(work, { force: true, recursive: true });
  });
  await cp(resolve(seed, 'src'), resolve(root, 'src'), { recursive: true });
  for (const name of ['package.json', 'index.html', 'tsconfig.json']) {
    await copyFile(resolve(seed, name), resolve(root, name));
  }
  const read = file => readFileSync(resolve(root, file), 'utf8');
  const config = JSON.parse(read('tsconfig.json'));
  config.compilerOptions.paths = {
    aurelia: [resolve(frameworkPackages, 'aurelia')],
    '@aurelia/router': [resolve(frameworkPackages, 'router')],
  };
  await writeFile(resolve(root, 'tsconfig.json'), JSON.stringify(config));
  const history = assignmentHistory(read);
  const lane = (outDir, plugins, watch) => build({
    root, configFile: false, mode: 'production', logLevel: 'silent', plugins,
    resolve: { alias }, build: { watch, outDir, emptyOutDir: true, minify: true, sourcemap: true },
  });

  // Keep the JIT control outside the watched tree; only shipping is AOT output.
  const jit = resolve(work, 'jit');
  const output = resolve(root, 'shipping');
  const provider = new SemanticAotArtifactProvider();
  const receipts = [];
  const plugins = aureliaAot({
    provider, conventions, runtimeConfiguration: 'require-replaceable',
    receipt: { onReceipt(receipt) { receipts.push(receipt); } },
  });
  const watcher = await lane(output, plugins, { buildDelay: 100 });

  async function rebuild(id, changes) {
    const count = receipts.length;
    const [result] = await Promise.all([
      nextBuild(watcher, id),
      ...changes.map(([file, value]) => writeFile(resolve(root, file), value)),
    ]);
    if (id === 'broken') {
      assert.equal(result.code, 'ERROR');
      assert.match(result.error.message, /task-item-list-route\.html/);
      assert.equal(receipts.length, count);
      assert.equal(provider.evidence(), null);
      return;
    }
    if (result.code === 'ERROR') throw result.error;
    assert.equal(receipts.length, count + 1, id);
    const receipt = receipts.at(-1);
    assert.deepEqual(JSON.parse(await readFile(resolve(output, AOT_RECEIPT_FILE), 'utf8')), receipt);
    const evidence = provider.evidence();
    assert.equal(evidence.compilation.fallbackScope, 'none');
    const entry = receipt.chunks.find(row => row.isEntry);
    const digests = {};
    for (const artifact of evidence.artifacts) {
      const row = receipt.artifacts.find(r => r.compilerVariantKey === artifact.compilerVariantKey);
      assert.equal(row.digest, artifact.digest);
      assert.ok(entry.modules.some(m => m.id === row.virtualId && m.renderedLength > 0), artifact.definitionName);
      digests[artifact.definitionName] = artifact.digest;
    }
    assertProjectsAndMilestonesBuildEvidence(evidence);
    const { state, delivered } = await observe(browser, output, entry.fileName);
    assert.deepEqual(state, expected(id), id + ' watch');
    return { digests, delivered };
  }

  let first;
  let previous;
  try {
    for (const { id, saved } of history) {
      const changes = Object.entries(saved).filter(([file, value]) => read(file) !== value);
      if (id === 'draft' || id === 'repair') {
        assert.deepEqual(changes, []);
        continue;
      }
      const result = await rebuild(id, changes);
      const built = await lane(jit, official({ ...conventions, useDev: false }));
      const entry = outputFiles(built).find(row => row.type === 'chunk' && row.isEntry);
      const cold = await observe(browser, jit, entry.fileName);
      assert.equal(cold.delivered, sha(entry.code));
      assert.deepEqual(cold.state, expected(id), id + ' cold JIT');
      for (const [file, text] of Object.entries(saved)) assert.equal(read(file), text, id + ' ' + file);
      if (first == null) first = result;
      else if (id === 'restore') assert.deepEqual(result, first);
      else {
        const changed = Object.keys(result.digests).filter(key => result.digests[key] !== previous.digests[key]);
        const affected = id === 'saved' || id === 'list' ? ['task-item-list-route']
          : id === 'complete' ? ['task-item-detail-route'] : [];
        assert.deepEqual(changed, affected, id);
        assert.notEqual(result.delivered, previous.delivered, id);
      }
      previous = result;
      if (id === 'complete') {
        await rebuild('broken', [[route, saved[route].replace('value.bind="topic"', 'value.bind="topic."')]]);
        assert.deepEqual(await rebuild('repaired', [[route, saved[route]]]), result);
      }
    }
  } finally {
    await watcher.close();
  }
  assert.equal(receipts.length, 8);
  assert.equal(await fixtureSourceTree(root), await fixtureSourceTree(seed));
});
