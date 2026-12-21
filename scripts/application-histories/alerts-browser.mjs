// Opt-in: node scripts/application-histories/alerts-browser.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { chromium } from 'playwright';
import { isCliEntry } from '../is-cli-entry.mjs';
import { alertsFixture } from './alerts.mjs';
import { visitApp } from './fixture-browser.mjs';

// Wrap the authored setters and converter methods before binding. Observe
// the calls, not the DOM as a proxy for whether the setters ran. Preserve
// the receiver, arguments and actual result, including each detached array.
function entry(main, copy) {
  return `import { App, Minutes${copy ? ', Copy' : ''} } from './src/app';
import { CustomElement } from '@aurelia/runtime-html';
import { tasksSettled } from '@aurelia/runtime';
const writes = { selected: [], enabled: [], minutes: [], copy: [] };
const copies = [];
function observe(type, key, member, log) {
  const descriptor = Object.getOwnPropertyDescriptor(type.prototype, key);
  const original = descriptor[member];
  descriptor[member] = function(...args) {
    const result = original.apply(this, args);
    log(args[0], result);
    return result;
  };
  Object.defineProperty(type.prototype, key, descriptor);
}
observe(App, 'selected', 'set', value => writes.selected.push(typeof value));
observe(App, 'enabled', 'set', value => writes.enabled.push(value));
observe(Minutes, 'fromView', 'value', (from, to) => writes.minutes.push([from, to]));
${copy ? `observe(Copy, 'toView', 'value', (from, to) => copies.push(to));
observe(Copy, 'fromView', 'value', value => writes.copy.push(value));` : ''}
await import('./${main}');
const vm = CustomElement.for(document.getElementById('app')).viewModel;
await tasksSettled();
// An observed getter could itself cache a detached copy. Compare against
// the app's backing array too, not only repeated reads of the getter.
const initial = vm._selected;
const saved = initial?.[0];
function identities(value) {
  if (!Array.isArray(value)) return value === undefined ? 'undefined' : value;
  return value.map(area => area === saved ? 'saved' : area === vm.areas[0] ? 'north' : area === vm.areas[1] ? 'south' : 'other');
}
window.readAlerts = async () => {
  await tasksSettled();
  return {
    writes, distinct: saved !== vm.areas[0] && saved?.id === vm.areas[0].id,
    sameArray: Array.isArray(initial) && initial === vm.selected && initial === vm._selected,
    selection: identities(vm.selected), copies: copies.map(identities),
    checked: [...document.querySelectorAll('#areas input,#areas option')].map(e => e.checked ?? e.selected),
    enabled: [vm.enabled, document.querySelector('#enabled').checked],
    managed: [vm.managed, document.querySelector('#managed').checked],
    lead: [vm.lead, document.querySelector('#lead').value],
    status: document.querySelector('#status').textContent,
    saved: document.querySelector('#saved').textContent,
  };
};`;
}

const controls = [
  {}, { matcher: false }, { copy: true }, { mode: 'to-view' },
  { control: 'multiple' }, { control: 'multiple', copy: true },
  { mode: 'from-view', matcher: false }, { control: 'multiple', mode: 'from-view', matcher: false },
];

async function exercise(page, input) {
  const multiple = input.control === 'multiple';
  const read = () => page.evaluate(() => globalThis.readAlerts());
  const start = await read();
  if (multiple) await page.locator('#areas select').selectOption([{ index: 0 }, { index: 1 }]);
  else await page.locator('#areas input').nth(1).click();
  const addSouth = await read();

  // From-view does not seed the observer with the view-model array. Do
  // not call the ordinary save method on the resulting non-array value.
  if (input.mode === 'from-view') return { start, addSouth };
  const steps = [start, addSouth];
  for (const selection of [[1], [0, 1]]) {
    if (multiple) await page.locator('#areas select').selectOption(selection.map(index => ({ index })));
    else await page.locator('#areas input').first().click();
    steps.push(await read());
  }
  await page.locator('#save').click();
  const saved = await read();
  if (Object.keys(input).length) return { steps, saved };
  await page.locator('#enabled').click();
  const enabled = await read();
  await page.locator('#managed').click();
  const managed = await read();
  await page.locator('#lead').selectOption('30');
  return { steps, saved, enabled, managed, lead: await read() };
}

function check(input, observed) {
  assert.deepEqual(observed.errors, []);
  assert.deepEqual(observed.documents, ['/']);
  if (input.mode === 'from-view') {
    const { start, addSouth } = observed;
    const multiple = input.control === 'multiple';
    assert.equal(start.selection, 'undefined');
    assert.deepEqual(start.writes.selected, multiple ? ['undefined'] : ['undefined', 'undefined']);
    assert.deepEqual(addSouth.checked, [multiple, true]);
    assert.equal(addSouth.selection, multiple ? 'undefined' : true);
    assert.deepEqual(addSouth.writes.selected, multiple ? ['undefined'] : ['undefined', 'undefined', 'boolean']);
    return;
  }

  const { steps, saved, enabled, managed, lead } = observed;
  for (const step of [...steps, saved]) {
    assert.ok(step.distinct && step.sameArray);
    assert.deepEqual(step.writes, { selected: [], enabled: [], minutes: [], copy: [] });
    assert.equal(step.status, 'Up to date');
  }
  const matched = input.matcher !== false;
  assert.deepEqual(steps.map(s => s.checked), [[matched, false], [matched, true], [!matched, true], [matched, true]]);
  if (input.copy || input.mode === 'to-view') {
    assert.deepEqual(steps.map(s => s.selection), [['saved'], ['saved'], ['saved'], ['saved']]);
    if (input.copy) {
      // Repeated checkboxes each got their own converted array. The
      // multi-select received just one. Neither write reached the model.
      assert.deepEqual(steps[3].copies, input.control === 'multiple'
        ? [['south', 'north']] : [['north'], ['saved', 'south']]);
    }
    assert.equal(saved.saved, 'North');
  } else if (matched) {
    // Removing the original by ID, then adding the live row, is different
    // from replacing the array or re-sorting it to match the option order.
    assert.deepEqual(steps.map(s => s.selection), [['saved'], ['saved', 'south'], ['south'], ['south', 'north']]);
    assert.equal(saved.saved, 'South, North');
  } else {
    assert.deepEqual(steps.map(s => s.selection), [
      ['saved'], ['saved', 'south'], ['saved', 'south', 'north'], ['saved', 'south'],
    ]);
    assert.equal(saved.saved, 'North, South');
  }
  if (!Object.keys(input).length) {
    assert.deepEqual(saved.enabled, [false, false]);
    assert.deepEqual(enabled.enabled, [true, true]);
    assert.equal(enabled.status, 'Unsaved changes');
    assert.deepEqual(enabled.managed, [true, true]);
    assert.deepEqual(managed.managed, [true, false]);
    assert.deepEqual(managed.lead, [15, '15']);
    assert.deepEqual(lead.lead, [30, '30']);
    assert.deepEqual(lead.writes, { selected: [], enabled: [true], minutes: [['30', 30]], copy: [] });
  }
}

export async function replayAlerts({
  modules = path.resolve('aurelia/node_modules'), version = '2.0.0-rc.2', profile, language = 'ts',
} = {}) {
  const browser = await chromium.launch({ headless: true });
  const results = [];
  try {
    for (const input of controls) {
      const observed = await visitApp(browser, alertsFixture({ ...input, version, profile, language }), modules, {
        origin: 'https://alerts.invalid', entry: main => entry(main, input.copy),
      }, page => exercise(page, input));
      check(input, observed);
      results.push({ input, observed });
    }
    return { chromium: browser.version(), results };
  } finally { await browser.close(); }
}

if (isCliEntry(import.meta)) console.log(JSON.stringify(await replayAlerts(), null, 2));
