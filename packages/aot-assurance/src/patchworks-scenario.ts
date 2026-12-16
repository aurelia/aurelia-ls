/* global document, HTMLInputElement, HTMLSelectElement, HTMLElement, requestAnimationFrame */
import assert from 'node:assert/strict';
import { dirname, relative } from 'node:path';
import type { Browser, Page } from 'playwright';
import type { AotBuildEvidence, AssuranceLane, CheckpointTranscript, LaneTranscript, LiveElementTranscript } from './contract.js';
import { browserLane, type WrittenBuild } from './lane.js';

export interface PatchworksObservation {
  readonly kind: 'patchworks';
  readonly live: readonly LiveElementTranscript[];
  readonly focus: string | null;
  readonly tickets: readonly string[];
  readonly contact: string;
  readonly parts: readonly string[];
  readonly notice: string;
  readonly destination: string;
}

export function runPatchworksLane(
  browser: Browser, lane: AssuranceLane, url: string, written?: WrittenBuild,
): Promise<LaneTranscript> {
  return browserLane(browser, url, written, async (page, consoleMessages, pageErrors) => {
    await page.goto(url);
    const search = page.locator('#needle');
    const include = page.getByRole('checkbox', { name: 'Include customer names' });
    await page.locator('ticket-row button, main > p').first().waitFor();
    assert.deepEqual(await page.locator('main > p').allTextContents(), [], `${lane} intake failed`);

    const checkpoints: CheckpointTranscript[] = [];
    const capture = async (label: string) => {
      checkpoints.push({ label, observation: await observe(page) });
    };
    await capture('open');
    await search.fill('  sAM ');
    await capture('device-only');
    await include.check();
    await capture('legacy-contact');
    const open = page.getByRole('button', { name: 'Open R49', exact: true });
    assert.equal(await open.count(), 1, `${lane} could not open the legacy contact after filtering`);
    await open.click();
    await capture('picked');
    await search.fill('LEO');
    await capture('customer');
    await include.uncheck();
    await capture('disabled');
    await include.check();
    await capture('reenabled');
    await search.fill('ON');
    await capture('combined');
    await search.fill('iron');
    await capture('device');
    await include.uncheck();
    await capture('device-again');
    await page.locator('#station').selectOption({ label: 'North' });
    await capture('routed');
    await search.fill('radio');
    await capture('same-device');
    await page.locator('#station').selectOption({ label: 'West' });
    await search.clear();
    await capture('clear');

    return { lane, semantic: { checkpoints, teardownEvents: null, console: consoleMessages, pageErrors }, probes: null };
  });
}

async function observe(page: Page): Promise<PatchworksObservation> {
  return page.evaluate(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const input = (id: string) => document.querySelector<HTMLInputElement>('#' + id)!;
    const text = (selector: string) => document.querySelector<HTMLElement>(selector)!.innerText;
    return {
      kind: 'patchworks' as const,
      live: [
        { id: 'needle', value: input('needle').value },
        { id: 'include-customers', checked: input('include-customers').checked },
        { id: 'station', value: document.querySelector<HTMLSelectElement>('#station')!.value },
      ],
      focus: document.activeElement?.id || null,
      tickets: [...document.querySelectorAll<HTMLElement>('ticket-row article')].map(row => row.innerText.replace(/\s+/gu, ' ').trim()),
      contact: text('#contact'),
      parts: [...document.querySelectorAll<HTMLElement>('parts-list li')].map(row => row.innerText),
      notice: text('[role=status]'),
      destination: text('#drop'),
    };
  });
}

export function assertPatchworksBuildEvidence(evidence: AotBuildEvidence): void {
  assert.equal(evidence.compilation.mode, 'strict');
  assert.equal(evidence.compilation.fallbackScope, 'none');
  const desk = evidence.artifacts.find(row => row.definitionName === 'repair-desk');
  assert.ok(desk, 'Patchworks root not compiled');
  const root = dirname(desk.sourceId);
  assert.deepEqual(evidence.artifacts.map(row => [
    row.definitionName, relative(root, row.sourceId).replaceAll('\\', '/'),
  ]).sort(), [
    ['parts-list', 'handoff/parts-list.html'],
    ['repair-desk', 'repair-desk.html'],
    ['repair-slip', 'legacy/repair-slip.html'],
    ['ticket-queue', 'queue/ticket-queue.html'],
    ['ticket-row', 'queue/ticket-row.html'],
  ]);
}

export function assertPatchworksExpectations(transcript: LaneTranscript): void {
  const { checkpoints, pageErrors, console } = transcript.semantic;
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(console, []);
  if (transcript.delivery) {
    assert.ok(transcript.delivery.fetched.some(file => file.fileName === 'intake.json' && file.resourceType === 'fetch'),
      `${transcript.lane} did not fetch intake.json`);
  }
  const leona = 'Open R45 Radio · Leona No power';
  const sam = 'Open R49 Flat iron · Sam Loose cable';
  const dev = 'Open R52 Radio · Dev Loose dial';
  const all = [leona, sam, dev];
  // The legacy row alone cannot distinguish a correct lookup from reading contact_name.
  // “ON” matches Leona by customer and Flat iron by device.
  const cases: readonly [string, string, boolean, string[]][] = [
    ['open', '', false, all],
    ['device-only', '  sAM ', false, []],
    ['legacy-contact', '  sAM ', true, [sam]],
    ['picked', '  sAM ', true, [sam]],
    ['customer', 'LEO', true, [leona]],
    ['disabled', 'LEO', false, []],
    ['reenabled', 'LEO', true, [leona]],
    ['combined', 'ON', true, [leona, sam]],
    ['device', 'iron', true, [sam]],
    ['device-again', 'iron', false, [sam]],
    ['routed', 'iron', false, [sam]],
    ['same-device', 'radio', false, [leona, dev]],
    ['clear', '', false, all],
  ];
  assert.equal(checkpoints.length, cases.length);
  let picked = false;
  let station = 'West';
  for (const [index, [label, value, checked, tickets]] of cases.entries()) {
    if (label === 'picked') picked = true;
    if (label === 'routed') station = 'North';
    if (label === 'clear') station = 'West';
    const point = checkpoints[index]!;
    const where = `${transcript.lane} ${label}`;
    assert.equal(point.label, label, where);
    assert.equal(point.observation.kind, 'patchworks', where);
    const { focus: _focus, ...observed } = point.observation;
    assert.deepEqual(observed, {
      kind: 'patchworks',
      live: [{ id: 'needle', value }, { id: 'include-customers', checked }, { id: 'station', value: station }],
      tickets,
      contact: picked ? 'Return to: Sam' : 'Return to: Leona',
      parts: picked ? ['L13 · 1'] : ['AA · 2'],
      notice: picked ? 'Job R49 updated' : '',
      destination: `Route to: ${station} desk`,
    }, where);
  }
}
