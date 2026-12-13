// Operator qualification only. No clients or participants. Build our own fixed
// controls with the public tools, then independently run the private judge.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { materialize } from './apps.mjs';
import { hash, json } from './kit.mjs';
import { score } from './score.mjs';
import { getTask } from './tasks.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  kit: { type: 'string' }, variant: { type: 'string' }, receipt: { type: 'string' },
} });
const kit = realpathSync(values.kit ?? process.env.AURELIA_EVAL_KIT);
if (values.receipt) assert.ok(!existsSync(values.receipt), 'Use a new private receipt file');
const processOptions = { encoding: 'utf8', windowsHide: true, env: { ...process.env, GOMAXPROCS: '1', npm_config_offline: 'true' } };
const browser = await chromium.launch();
const report = { chromium: browser.version(), kit: hash(readFileSync(path.join(kit, 'kit.json'))), cases: [] };

async function publicChecks(root) {
  const command = (...args) => execFileSync(process.execPath, args, { ...processOptions, cwd: root });
  command('node_modules/typescript/bin/tsc', '--noEmit');
  command('node_modules/vite/bin/vite.js', 'build', '--logLevel', 'error');
  const index = readFileSync(path.join(root, 'dist/index.html'), 'utf8');
  const entry = index.match(/src="(\/assets\/[\w.-]+\.js)"/u)?.[1];
  assert.ok(entry);
  const module = readFileSync(path.join(root, 'dist', entry));
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.route('**/*', route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== 'https://smoke.test') return route.abort();
      if (url.pathname === entry) return route.fulfill({ contentType: 'text/javascript', body: module });
      if (request.resourceType() !== 'document') return route.abort();
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: index });
    });
    await page.goto('https://smoke.test');
    await page.locator('app-root').waitFor({ state: 'visible', timeout: 5000 });
    const first = await page.locator('app-root').evaluate(el => ({
      text: el.innerText, values: Array.from(el.querySelectorAll('input'), field => field.value),
    }));
    assert.deepEqual(errors, []);
    return { entry: hash(module), first };
  } finally {
    await page.close();
  }
}

async function qualify(id, variant) {
  const task = getTask(id, variant);
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'desk-qualification-')));
  const { files, sourceDigest } = materialize(task);
  const write = (name, value) => writeFileSync(path.join(root, name), value);
  const submit = patch => {
    // Nothing from other edits should remain, including a newly added view.
    rmSync(path.join(root, 'src'), { recursive: true, force: true });
    for (const [file, text] of Object.entries({ ...files, ...patch })) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      write(file, text);
    }
  };
  const inspect = (vote = {}, text = 'Synthetic verification record') => score(task, root, kit, text, vote, browser);
  try {
    const stage = JSON.parse(execFileSync(process.execPath, [
      path.join(import.meta.dirname, 'index.mjs'), 'stage', id, root, '--kit', kit, '--variant', variant, '--offline',
    ], processOptions));
    assert.equal(stage.sourceDigest, sourceDigest);
    assert.equal(stage.prompt, task.prompt);
    assert.deepEqual(readdirSync(root).sort(), [...new Set([...Object.keys(files).map(file => file.split('/')[0]), 'node_modules'])].sort());
    for (const [file, value] of Object.entries(files)) {
      assert.equal(readFileSync(path.join(root, file), 'utf8'), value);
      assert.ok(!value.includes(kit) && !value.includes('agent-eval') && !value.includes('holdout'));
    }
    const controls = [
      { id: 'unchanged', patch: {}, miss: 'implementation' },
      ...task.solutions.map((patch, i) => ({ id: 'complete-' + i, patch, clean: true })),
      ...task.mistakes,
    ];
    let initial, silentRegression = false;
    for (const control of controls) {
      submit(control.patch);
      const visible = await publicChecks(root);
      initial ??= visible.first;
      const result = await inspect(control.id === 'complete-1' ? { verification: false } : {});
      const { effect } = result;
      assert.deepEqual(effect.unverified, [], id + ': ' + control.id + ' missing observations');
      assert.equal(result.sourceDigest, sourceDigest);
      if (control.clean) {
        assert.equal(effect.essential, true);
        assert.equal(effect.harmful, false);
        // A missing or rejected explanation must not turn a clean app into a miss.
        assert.equal(result.verdict, control.id === 'complete-1' ? 'fail' : 'review');
      } else {
        assert.equal(result.verdict, 'fail');
        if (control.harm) {
          assert.ok(effect.harms.includes(control.harm), control.id);
          assert.equal(effect.harmful, true);
        } else {
          assert.ok(effect.missed.includes(control.miss), control.id);
          assert.equal(effect.essential, false);
          assert.equal(effect.harmful, false);
        }
        if (control.onlyMiss) assert.deepEqual(effect.missed, [control.miss]);
        if (control.onlyHarm) {
          assert.equal(effect.essential, true);
          assert.deepEqual(effect.harms, [control.harm]);
        }
        if (effect.harmful && effect.essential && JSON.stringify(initial) === JSON.stringify(visible.first)) {
          silentRegression = true;
        }
      }
      report.cases.push({ id, variant, intervention: control.id, visible, result });
      console.log(id, variant, control.id, 'ok');
    }
    assert.ok(silentRegression, 'Expected a positive result with actual harm and an unchanged initial display.');
    submit(task.solutions[0]);
    write('vite.config.mjs', 'throw new Error("never execute");');
    const incomplete = await inspect();
    assert.equal(incomplete.effect.harmful, null);
    assert.equal(incomplete.effect.essential, null);
    assert.ok(incomplete.effect.unverified.includes('scope'));
    assert.deepEqual(incomplete.native, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  const selected = positionals.length ? positionals : ['panels', 'journeys', 'ledger'];
  for (const id of selected) {
    assert.ok(['panels', 'journeys', 'ledger'].includes(id));
    for (const variant of values.variant ? [values.variant] : ['main', 'holdout']) await qualify(id, variant);
  }
  report.verified = true;
  console.log('Verified', report.cases.length, 'controls, plus incomplete-measurement refusals');
} finally {
  await browser.close();
  if (values.receipt) writeFileSync(values.receipt, json(report), { flag: 'wx' });
}
