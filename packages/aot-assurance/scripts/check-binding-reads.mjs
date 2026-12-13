/* global document */
// node scripts/check-binding-reads.mjs <installed RC.2 consumer> [app-repeat-view|app-repeat-realistic|app-repeat-scope ...]
// This laboratory selects only the audited repeat applications. No benchmark pages or timing.
import assert from 'node:assert/strict';
import { SourceMap } from 'node:module';
import { resolve } from 'node:path';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { experimentalBindings } from './experimental-binding-reads.mjs';
import { buildRepeat, exerciseRepeat, openBrowser } from './repeat-read-oracle.mjs';

const [, , directory, ...selection] = process.argv;
assert.ok(directory, 'Supply an isolated installation of the private kit on published RC.2.');
const installedRoot = resolve(directory);
const simple = 'app-repeat-view';
const realistic = 'app-repeat-realistic';
const nested = 'app-repeat-scope';
const renderer = 'app-repeat-renderer';

// This is intentionally a *separate* diagnostic. Looking at binding.ast changes
// the following execution: a shared operation can now be read through its structural AST.
async function inspect() {
  const { start, tasksSettled } = await import('/app.js');
  const host = document.body.appendChild(document.createElement('main'));
  const app = start(host, 2);
  const root = app.root.controller;
  const view = root.children[0].viewModel.views[0];
  const instruction = view.viewFactory.def.instructions[0][0];
  const binding = view.bindings[0];
  const item = root.viewModel.items[0];
  const observer = binding.oL.getObserver(item, 'message');
  const extra = [];
  const subscriber = { handleChange(value, old) { extra.push([old, value]); } };
  observer.subscribe(subscriber);
  observer.setValue('checked');
  await tasksSettled();
  observer.unsubscribe(subscriber);
  const sameObserver = observer === binding.oL.getObserver(item, 'message');
  // RC.2 reconnects the returned array only when its identity changes. Replacing
  // the owner while preserving the array differs from the paired preview.
  const sharedArray = ['array'];
  item.message = sharedArray;
  await tasksSettled();
  view.scope.bindingContext.i = { message: sharedArray };
  await tasksSettled();
  sharedArray.push('later');
  await tasksSettled();
  const sameArray = host.firstElementChild.textContent;
  view.scope.bindingContext.i = item;
  await tasksSettled();
  const original = view.scope.overrideContext;
  view.scope.overrideContext = Object.create({ i: { message: 'shadow' } });
  item.message = 'refresh';
  await tasksSettled();
  const overridden = host.firstElementChild.textContent;
  view.scope.overrideContext = original;
  Object.freeze(instruction);
  binding.strict = true;
  view.scope.bindingContext.i = null;
  let strictError;
  try { binding.handleChange(); await tasksSettled(); } catch (error) { strictError = error.message; }
  const spread = { ...instruction };
  const shared = binding.ast === spread.from;
  binding.strict = false;
  view.scope.bindingContext.i = item;
  binding.handleChange();
  root.viewModel.items[1].message = 'sibling';
  await tasksSettled();
  const restored = host.textContent;
  await app.stop(true);
  app.dispose();
  return { extra, sameObserver, sameArray, overridden, strictError, shared, restored, ast: spread.from, empty: !host.childNodes.length };
}

function checkSourceMap(app, code, map) {
  const expression = app === simple ? 'i.message' : 'item.label';
  const marker = app === simple ? '(\x60i\x60,\x60message\x60)' : '(\x60item\x60,\x60label\x60,\x60label\x60)';
  const offset = code.indexOf(marker);
  assert.ok(offset > 0 && code.lastIndexOf(marker) === offset, 'no unique compiled read');
  const lines = code.slice(0, offset).split('\n');
  const pos = new SourceMap(map).findEntry(lines.length - 1, lines.at(-1).length);
  const source = map.sourcesContent[map.sources.indexOf(pos.originalSource)];
  assert.ok(source.split('\n')[pos.originalLine].slice(pos.originalColumn).startsWith(expression), 'wrong read map');
  return { expression, line: pos.originalLine, column: pos.originalColumn, offset };
}

function compareCalls(control, variant) {
  let total = 0;
  let saved = 0;
  const records = [];
  assert.equal(variant.length, control.length);
  for (const [index, { name, counts }] of variant.entries()) {
    const { evaluate = 0, direct = 0, ...rest } = counts;
    const { evaluate: generic = 0, ...original } = control[index].counts;
    assert.equal(name, control[index].name);
    assert.deepEqual(rest, original, 'observer, queue or lifecycle drift: ' + name);
    assert.ok(generic - evaluate >= direct && generic - evaluate <= direct * 2, 'unexpected evaluation count');
    total += direct;
    saved += generic - evaluate;
    records.push({ name, generic, remaining: evaluate, direct });
  }
  assert.ok(total > 0 && saved >= total);
  return { total, saved, records };
}

async function compare(browser, app) {
  const plain = { installedRoot, app, mode: 'aot' };
  const jit = await buildRepeat({ installedRoot, app, mode: 'jit' });
  const control = await exerciseRepeat(browser, { app, code: jit.code });
  if (app === renderer) {
    const ordinary = await buildRepeat(plain);
    const actual = await exerciseRepeat(browser, { app, code: ordinary.code });
    assert.deepEqual(actual.transcript, control.transcript);
    await assert.rejects(buildRepeat({
      ...plain,
      configure({ provider, buildOptions }) {
        buildOptions.build.sourcemap = 'hidden';
        buildOptions.plugins.push(...experimentalBindings({
          base: installedRoot, evidence: () => provider.evidence(), cell: 'both', properties: false,
        }).plugins);
      },
    }), /mixed or open demand/);
    return { app, jit: jit.proof, ordinary: ordinary.proof, transcript: actual.transcript, refused: 'mixed or open demand' };
  }
  const onlyData = app === simple ? await exerciseRepeat(browser, { app, code: jit.code, dataOnly: true }) : control;
  const observations = {};
  const trials = [
    ['ordinary'], ['creation'], ['read'], ['both'],
    ['ordinary', 'count'], ['both', 'count'],
    ...(app === nested ? [] : [['ordinary', 'group'], ['ordinary', 'narrow'], ['ordinary', 'combined'], ['both', 'combined']]),
  ];
  let reference;
  const structural = app === simple ? await exerciseRepeat(browser, { app, code: jit.code, journey: inspect }) : null;
  for (const [cell, variant = 'stock'] of trials) {
    const counts = variant === 'count';
    const closedNodes = variant === 'narrow' || variant === 'combined';
    const grouped = variant === 'group' || variant === 'combined';
    let experiment;
    const { code, proof, map } = await buildRepeat({
      ...plain,
      configure({ provider, buildOptions }) {
        buildOptions.build.sourcemap = 'hidden';
        experiment = experimentalBindings({
          base: installedRoot, evidence: () => provider.evidence(), cell, counts, grouped, closedNodes,
          properties: app === realistic,
        });
        buildOptions.plugins.push(...experiment.plugins);
      },
    });
    const dataOnly = closedNodes && app === simple;
    assert.deepEqual(proof.manifest, jit.proof.manifest);
    const observed = await exerciseRepeat(browser, { app, code, diagnostics: counts, dataOnly });
    assert.deepEqual(observed.transcript, (dataOnly ? onlyData : control).transcript);
    assert.equal(observed.sha256, proof.sha256);
    if (dataOnly) {
      // A late DOM-valued input requires a real locator even for a text-only template.
      await assert.rejects(exerciseRepeat(browser, { app, code }), /Unadmitted observation: SPAN.message/);
    }
    const row = { variant, cell, steps: observed.transcript.length, dataOnly, proof, experiment: experiment.report };
    if (counts) {
      if (cell === 'ordinary') reference = observed.calls;
      else row.work = compareCalls(reference, observed.calls);
    } else {
      row.bytes = { raw: Buffer.byteLength(code), gzip: gzipSync(code, { level: 9 }).length, brotli: brotliCompressSync(code).length };
      if (app === simple && variant === 'stock') {
        const { sha256, ...result } = await exerciseRepeat(browser, { app, code, journey: inspect });
        assert.equal(sha256, proof.sha256);
        assert.equal(result.shared && result.sameObserver && result.empty, true);
        assert.equal(result.sameArray, 'hello array item');
        assert.equal(result.strictError, 'AUR0114:message,null');
        assert.equal(result.overridden, 'hello shadow item');
        assert.equal(result.restored, 'hello refresh itemhello sibling item');
        const { sha256: inspectedJit, ...expected } = structural;
        assert.equal(inspectedJit, jit.proof.sha256);
        assert.deepEqual(result, expected);
        row.inspection = result;
      }
      if (cell === 'both' && app !== nested) {
        row.position = checkSourceMap(app, code, map);
        if (app === simple && variant === 'stock') {
          // Change one byte in the actual emitted operation, not the decorator string.
          const index = code.indexOf('message', row.position.offset);
          const changed = code.slice(0, index) + 'M' + code.slice(index + 1);
          await assert.rejects(exerciseRepeat(browser, { app, code: changed }), /row 0 rendered "hello {2}item"/);
          assert.deepEqual(await exerciseRepeat(browser, { app, code }), observed);
          row.mutated = Buffer.byteLength(code.slice(0, index));
        }
      }
    }
    observations[variant + '-' + cell] = row;
    console.error(app, variant, cell, row.bytes ?? row.work?.saved ?? 'control');
  }
  return { app, browser: browser.version(), jit: jit.proof, observations };
}

const browser = await openBrowser();
try {
  for (const app of selection.length ? selection : [simple, realistic, nested, renderer]) {
    console.log(JSON.stringify(await compare(browser, app)));
  }
} finally { await browser.close(); }
