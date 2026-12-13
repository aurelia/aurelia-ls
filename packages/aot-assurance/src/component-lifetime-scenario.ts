/* global window, document, HTMLElement, HTMLButtonElement, HTMLInputElement, requestAnimationFrame */
import assert from 'node:assert/strict';
import type { Browser, Page } from 'playwright';
import type { AotBuildEvidence, AssuranceLane, CheckpointTranscript, LaneTranscript, LiveElementTranscript } from './contract.js';

declare global {
  interface Window {
    __orderAssurance?: {
      readonly app: {
        readonly card: { readonly label: string } | null;
        readonly controller: { readonly viewModel: object; readonly host: HTMLElement; readonly isActive: boolean } | null;
        readonly count: number;
      };
      readonly rootConversions: readonly string[];
      stop(): Promise<void>;
    };
  }
}

export interface ComponentLifetimeObservation {
  readonly kind: 'component-lifetime';
  readonly live: readonly LiveElementTranscript[];
  readonly focus: string | null;
  readonly selection: string;
  readonly local: string;
  readonly summary: string | null;
  readonly refs: 'active' | 'cleared' | 'inconsistent';
  readonly unexpectedHosts: number;
  readonly card: {
    readonly classes: readonly string[];
    readonly padding: string;
    readonly margin: string;
    readonly title: string;
    readonly label: string;
    readonly badge: string;
    readonly button: string;
  } | null;
}

export async function runComponentLifetimeLane(browser: Browser, lane: AssuranceLane, url: string): Promise<LaneTranscript> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const consoleMessages: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', message => consoleMessages.push(`${message.type()}:${message.text()}`));
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await page.goto(url, { waitUntil: 'load' });
    try {
      await page.waitForFunction(() => window.__orderAssurance != null, undefined, { timeout: 15_000 });
    } catch (error) {
      throw new Error(`${lane} component-lifetime application did not start\n${pageErrors.join('\n')}`, { cause: error });
    }

    const checkpoints: CheckpointTranscript[] = [];
    const checkpoint = async (label: string): Promise<void> => {
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      checkpoints.push({ label, observation: await capture(page) });
    };
    await checkpoint('initial');
    const original = await page.evaluateHandle(() => {
      const { card, controller } = window.__orderAssurance!.app;
      return { card, controller: controller!, button: document.querySelector<HTMLButtonElement>('#pick')! };
    });
    await page.locator('#message').fill('bravo');
    await checkpoint('live-card-stale-summary');
    await page.locator('#pick').click();
    await checkpoint('callback');
    await page.locator('#refresh').click();
    await checkpoint('capture-signaled');

    await page.locator('#toggle').click();
    const inactiveConversions = await page.evaluate(() => window.__orderAssurance!.rootConversions.length);
    await page.locator('#message').fill('charlie');
    await page.locator('#refresh').click();
    // A disconnected button is still a usable EventTarget. Its original handler must have been unbound.
    assert.equal(await original.evaluate(({ controller, button }) => {
      button.click();
      return !button.isConnected && !controller.isActive;
    }), true, `${lane} conditional card deactivation`);
    await checkpoint('inactive-and-detached');
    assert.equal(await page.evaluate(() => window.__orderAssurance!.rootConversions.length), inactiveConversions,
      `${lane} deactivation must remove the captured binding's signal subscription`);
    await page.locator('#toggle').click();
    await checkpoint('restored');
    assert.equal(await original.evaluate(({ card, controller, button }) => {
      const app = window.__orderAssurance!.app;
      return app.card === card && app.controller === controller && document.querySelector('#pick') === button;
    }), true, `${lane} cached if must rebind the same card and controller`);
    await page.locator('#pick').click();
    await checkpoint('callback-rebound');
    await page.locator('#message').fill('delta');
    await checkpoint('capture-rebound');
    await page.locator('#refresh').click();
    await checkpoint('capture-resignaled');

    await page.evaluate(() => window.__orderAssurance!.stop());
    assert.equal(await original.evaluate(({ button }) => {
      button.click();
      const app = window.__orderAssurance!.app;
      return document.querySelector('order-app')!.childNodes.length === 0
        && app.card === null && app.controller === null && app.count === 2;
    }), true, `${lane} teardown must clear refs and detach the rebound listener`);
    await original.dispose();
    return { lane, semantic: { checkpoints, teardownEvents: null, console: consoleMessages, pageErrors }, probes: null };
  } finally { await context.close(); }
}

async function capture(page: Page): Promise<ComponentLifetimeObservation> {
  return page.evaluate(() => {
    const { card, controller } = window.__orderAssurance!.app;
    const section = document.querySelector('section');
    const input = document.querySelector<HTMLInputElement>('#message')!;
    return {
      kind: 'component-lifetime',
      live: [{ id: input.id, value: input.value }],
      focus: document.activeElement instanceof HTMLElement ? document.activeElement.id || null : null,
      selection: document.querySelector('#selection')!.textContent,
      local: document.querySelector('#local')!.textContent,
      summary: document.querySelector('order-summary > #summary')?.textContent ?? null,
      refs: card === null && controller === null ? 'cleared'
        : controller?.isActive && controller.viewModel === card && controller.host === section ? 'active' : 'inconsistent',
      unexpectedHosts: document.querySelectorAll('order-card, order-badge').length,
      card: section == null ? null : {
        classes: Array.from(section.classList).sort(),
        padding: section.style.padding,
        margin: section.style.margin,
        title: section.title,
        label: card!.label,
        badge: section.querySelector(':scope > #badge')!.textContent,
        button: section.querySelector(':scope > #pick')!.textContent,
      },
    };
  });
}

export function assertComponentLifetimeBuildEvidence(evidence: AotBuildEvidence): void {
  assert.equal(evidence.compilation.mode, 'strict');
  assert.equal(evidence.compilation.fallbackScope, 'none');
  assert.deepEqual(evidence.artifacts.map(artifact => artifact.definitionName).sort(), [
    'order-app', 'order-badge', 'order-card', 'order-summary',
  ]);
  assert.equal(evidence.runtimeConfiguration.modules.length, 1);
  // RC.2 registers SpreadValueRenderer but does not export it independently. This is
  // renderer retention, not general parser retention: the badge still needs a precompiled lookup.
  assert.deepEqual(evidence.runtimeConfiguration.modules[0]!.registrations.renderers, {
    kind: 'conservative-group',
    group: { moduleSpecifier: '@aurelia/runtime-html', exportName: 'DefaultRenderers' },
  });
  assert.deepEqual(evidence.runtimeConfiguration.modules[0]!.registrations.resources, {
    kind: 'exact-leaves',
    leaves: ['OneTimeBindingBehavior', 'SignalBindingBehavior', 'SanitizeValueConverter', 'If', 'AuCompose', 'AuSlot']
      .map(exportName => ({ moduleSpecifier: '@aurelia/runtime-html', exportName })),
  });
}

export function assertComponentLifetimeExpectations(transcript: LaneTranscript): void {
  assert.deepEqual(transcript.semantic.pageErrors, []);
  assert.deepEqual(transcript.semantic.console, []);
  assert.equal(transcript.probes, null);
  assert.equal(transcript.semantic.teardownEvents, null);
  const first = '1:draft:bravo';
  const second = '2:confirmed:charlie';
  // The composed bindable is one-time: it updates on refresh or re-creation, not input.
  const cases: readonly [string, string, string, string, string | null, string | null][] = [
    ['initial', 'alpha', 'draft', '', 'alpha', null],
    ['live-card-stale-summary', 'bravo', 'draft', '', 'alpha', 'message'],
    ['callback', 'bravo', 'confirmed', first, 'alpha', 'pick'],
    ['capture-signaled', 'bravo', 'confirmed', first, 'bravo', 'refresh'],
    ['inactive-and-detached', 'charlie', 'confirmed', first, null, 'refresh'],
    ['restored', 'charlie', 'confirmed', first, 'charlie', 'toggle'],
    ['callback-rebound', 'charlie', 'draft', second, 'charlie', 'pick'],
    ['capture-rebound', 'delta', 'draft', second, 'charlie', 'message'],
    ['capture-resignaled', 'delta', 'draft', second, 'delta', 'refresh'],
  ];
  assert.equal(transcript.semantic.checkpoints.length, cases.length);
  for (const [index, [label, message, tone, selection, summary, focus]] of cases.entries()) {
    assert.deepEqual(transcript.semantic.checkpoints[index], {
      label,
      observation: {
        kind: 'component-lifetime',
        live: [{ id: 'message', value: message }],
        focus, selection, local: `local:${message}`, summary: summary == null ? null : `root:${summary}`,
        refs: summary == null ? 'cleared' : 'active',
        unexpectedHosts: 0,
        card: summary == null ? null : {
          classes: ['card', 'host', tone].sort(),
          padding: '4px',
          margin: '2px',
          title: `Order: ${message}`,
          label: message,
          badge: `${message}:${tone}`,
          button: `Choose ${message}`,
        },
      },
    }, `${transcript.lane} ${label}`);
  }
}
