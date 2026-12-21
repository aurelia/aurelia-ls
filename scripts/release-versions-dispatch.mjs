// An optional editor is imported from a real local package. Use the consumer's
// pinned installation, not the repo's deps or a second framework in the package.
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const fixture = fileURLToPath(new URL('../fixtures/release-versions/dispatch/', import.meta.url));

// Hold startup constant while switching how the *same* JavaScript file is
// reached. Calling app() in a click handler is a separate activation case.
export function dispatchStartup(mode) {
  assert.ok(mode === 'linked' || mode === 'relative', mode);
  const specifier = mode === 'linked' ? '@dispatch/shift' : '../vendor/shift/index.js';
  return `import { Shift } from '${specifier}';
import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
await new Aurelia().register(StandardConfiguration).app({ host: document.querySelector('main'), component: Shift }).start();
`;
}

export function stageDispatch(parent) {
  const root = mkdtempSync(path.join(parent, 'dispatch-'));
  cpSync(fixture, root, { recursive: true, filter: file => path.basename(file) !== 'node_modules' });
  const dir = path.join(root, 'vendor/shift');
  const scope = path.join(root, 'node_modules/@dispatch');
  mkdirSync(scope, { recursive: true });
  symlinkSync(dir, path.join(scope, 'shift'), process.platform === 'win32' ? 'junction' : 'dir');
  const main = path.join(root, 'src/main.js');
  const resolve = createRequire(main).resolve;
  const entry = path.join(dir, 'index.js');
  const view = path.join(dir, 'shift.html');
  assert.equal(realpathSync(resolve('@dispatch/shift')), entry);
  assert.equal(realpathSync(resolve('../vendor/shift/index.js')), entry);

  const read = file => readFileSync(file, 'utf8');
  function replace(source, old, value) {
    assert.equal(source.split(old).length, 2, old);
    return source.replace(old, value);
  }
  const original = [read(entry), read(view)];
  const readonly = '  /** @readonly */' + (original[0].includes('\r\n') ? '\r\n' : '\n');
  const mutable = replace(original[0], readonly, '');
  const watch = replace(original[0], 'immediate: false', 'immediate: true');
  const explicit = replace(replace(original[1], '{ destination: depot }', 'trip'), 'two-way="depot"', 'two-way="trip.destination"');
  const sources = { original, mutable: [mutable, original[1]], tracking: [watch, original[1]], explicit: [watch, explicit] };
  const itinerary = path.join(fixture, '../itinerary');
  const script = read(path.join(itinerary, 'index.js'));
  const template = read(path.join(itinerary, 'shift.html'));
  sources.itinerary = [script, template];
  sources.continuous = [script, replace(template, 'if.bind="expanded"', 'show.bind="expanded"')];
  const shell = path.join(root, 'index.html');
  const lazy = [read(shell), read(main)];
  const immediate = '<!doctype html><meta charset="utf-8"><main></main><script type="module" src="/src/main.js"></script>\n';
  let startup = lazy;
  let current = original;
  return {
    root, entry, main,
    get onDemand() { return startup === lazy; },
    start(mode) {
      const next = mode === 'lazy' ? lazy : [immediate, dispatchStartup(mode)];
      assert.deepEqual([read(shell), read(main)], startup, 'Unexpected edits in dispatch startup');
      if (next[0] !== startup[0]) writeFileSync(shell, next[0]);
      if (next[1] !== startup[1]) writeFileSync(main, next[1]);
      startup = next;
    },
    save(phase) {
      assert.ok(Object.hasOwn(sources, phase), phase);
      const next = sources[phase];
      assert.deepEqual([read(entry), read(view)], current, 'Unexpected edits in linked package');
      if (next[0] !== current[0]) writeFileSync(entry, next[0]);
      if (next[1] !== current[1]) writeFileSync(view, next[1]);
      current = next;
    },
    dispose() { rmSync(root, { recursive: true, force: true }); },
  };
}

export async function editShift(page, onDemand = true) {
  const driver = page.locator('#driver');
  const stops = page.locator('.stop');
  const snapshot = async () => ({
    driver: await driver.inputValue(),
    badge: await page.locator('#pending').textContent(),
    stops: await stops.evaluateAll(inputs => inputs.map(input => input.value)),
  });
  const open = page.locator('#open');
  if (onDemand) await open.click();
  const initial = await snapshot();
  await driver.fill('Jordan');
  await stops.nth(1).fill('West');
  await page.locator('#review').click();
  const edited = await snapshot();
  const payload = JSON.parse(await page.locator('output').textContent());
  if (!onDemand) return { initial, edited, payload };
  await page.locator('#close').click();
  await driver.waitFor({ state: 'detached' });
  await open.click();
  const reopened = await snapshot();
  assert.deepEqual(reopened, initial);
  return { initial, edited, payload, reopened };
}

export function checkShift(label, phase, { initial, edited, payload }) {
  assert.ok(['rc0', 'rc1', 'rc2', 'freeze', 'candidate'].includes(label), 'Missing dispatch expectations: ' + label);
  const tracks = label !== 'rc0' || phase !== 'original';
  const explicit = phase === 'explicit';
  // RC.2 projects the row into a local. A changed input is not evidence
  // of a write to the source object. Read the actual review payload below.
  const readsRow = label === 'rc2' || label === 'freeze' || label === 'candidate' || explicit;
  assert.deepEqual(initial, {
    driver: 'Alex', badge: 'Driver saved', stops: readsRow ? ['North', 'South'] : ['Central', 'Central'],
  });
  assert.deepEqual(edited, {
    driver: 'Jordan', badge: tracks ? 'Driver changed' : 'Driver saved',
    stops: readsRow ? ['North', 'West'] : ['West', 'West'],
  });
  assert.deepEqual(payload, {
    driver: 'Jordan', fallback: readsRow ? 'Central' : 'West',
    trips: [{ destination: 'North' }, { destination: explicit ? 'West' : 'South' }],
  });
}

// Keep the array length fixed. The second array remains observed and must
// not keep an extra subscriber alive on the first stop being tested.
const stopActions = [null, 'reverse', 'reverse', 'toggle', 'reverse', 'toggle', 'reverse', 'reverse', 'reverse'];
const firstReturn = stopActions.lastIndexOf('toggle') + 1;

export async function reviewStops(page, { frozen, continuous }) {
  const states = [];
  for (const action of stopActions) {
    if (action) await page.locator('#' + action).click();
    await page.locator('#review').click();
    const snapshot = await page.evaluate(() => ({
      manifest: JSON.parse(document.querySelector('output').textContent),
      stop: document.querySelector('#first')?.textContent ?? null,
      ticket: document.querySelector('#ticket').textContent,
    }));
    states.push({ action, ...snapshot, visible: await page.locator('#first').isVisible() });
  }
  checkStops(states, { frozen, continuous });
  return states;
}

export function checkStops(states, { frozen, continuous }) {
  assert.deepEqual(states.map(row => row.action), stopActions);
  const north = ['North', 'South'];
  const south = ['South', 'North'];
  for (const [i, expected] of [north, south, north, north, south, south, north, south, north].entries()) {
    const state = states[i];
    const visible = i !== 3 && i !== 4;
    assert.deepEqual(state.manifest, expected);
    assert.equal(state.ticket, expected === north ? 'N-08' : 'S-09');
    assert.equal(state.visible, visible);
    // The old first read after reattachment looks correct. It is the
    // subsequent reversal to the pre-hide order that can be dropped.
    const stale = i === firstReturn && !continuous && !frozen;
    assert.equal(state.stop, stale ? 'South' : !visible && !continuous ? null : expected[0]);
  }
  return states[firstReturn];
}
