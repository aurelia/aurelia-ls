import { expect, test } from 'vitest';
import type { SemanticRuntimeAnswer } from '@aurelia-ls/semantic-runtime';
import { declarations, routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import {
  SemanticRuntimeSessionRegistry,
  type SemanticRuntimeSessionOperation,
  type SemanticRuntimeSessionRegistryOptions,
} from '../src/session-registry.js';
import { aureliaTaskOperations } from '../src/tasks/index.js';

function setup(sessions = new SemanticRuntimeSessionRegistry()) {
  const app = routerReviewApp();
  const menu = aureliaTaskOperations(sessions);
  const scope = { workspaceRoot: app.root };
  const ask = async <T>(name: string, args: object) => {
    const task = menu.find(t => t.name === name)!;
    const result = await task.invoke({ ...scope, ...args });
    const text = result.content.filter(row => row.type === 'text').map(row => row.text).join('\n');
    return { text, ...result.structuredContent.value as SemanticRuntimeAnswer<T> };
  };
  return {
    ...app, ask,
    async close() { await sessions.disposeAll(); app.dispose(); },
  };
}

interface Check {
  readonly baselineId?: string;
  readonly compareCall: { arguments: object };
  readonly totals: { added: number };
  readonly count: number;
  readonly templateScope: { representation: string };
}

test('a saved UTF-16 finding offset reaches the same template token without converting it to line and column', async () => {
  const app = setup();
  const filePath = 'app.html';
  const source = '<!-- parcel 📦 -->\r\n<div>${missing}</div>';
  try {
    app.save(filePath, source);
    const report = await app.ask<{ rows: { source: { start: number } }[] }>('aurelia_check', { filePath });
    expect(report.value).toMatchObject({ projectCheckCall: {
      name: 'aurelia_check', arguments: { workspaceRoot: app.root, projectKey: expect.any(String) },
    } });
    const offset = report.value.rows[0]!.source.start;
    expect(offset).toBe(source.indexOf('missing'));
    const position = { filePath, line: 1, character: 7 };
    const a = await app.ask('aurelia_explain', position);
    const b = await app.ask('aurelia_explain', { filePath, offset });
    expect(b.value).toEqual(a.value);
    expect(b.text).toContain('missing');
    await expect(app.ask('aurelia_explain', { ...position, offset })).rejects.toThrow(/either/);
    await expect(app.ask('aurelia_explain', { filePath, line: 1 })).rejects.toThrow(/either/);
    await expect(app.ask('aurelia_explain', { filePath, offset: source.length + 1 })).rejects.toThrow(/outside/);
  } finally { await app.close(); }
}, 90_000);

test('compare saved diagnostics across all pages, without certifying lost template coverage or pairing moved reports as fixes', async () => {
  const app = setup();
  const check = (args: object) => app.ask<Check>('aurelia_check', args);
  try {
    const filePath = 'app.html';
    const html = '<p>${absent}</p>\n'.repeat(12);
    app.save(filePath, html);
    const summary = await check({ filePath, view: 'summary' });
    expect(summary.value).toMatchObject({
      templateScope: { request: 'template-file', representation: 'represented' },
      totalDiagnosticRows: expect.any(Number), groups: expect.arrayContaining([expect.objectContaining({ count: 12 })]),
    });
    const first = await check({ filePath, view: 'baseline' });
    expect(first.value.count, first.text).toBeGreaterThan(8);
    expect(first.value).not.toHaveProperty('rows');
    for (const view of ['summary', undefined]) {
      const empty = await check({ filePath, view, page: { size: 0 } });
      expect(empty.value).toMatchObject({ diagnosticTotals: { severity: { error: 12 }, domain: { template: 12 } } });
      expect(empty.text).toContain('error=12');
    }
    const since = first.value.baselineId!;
    const after = first.value.compareCall.arguments;
    expect(after).toMatchObject({ since });
    expect((await check({ since })).value).toMatchObject({ comparison: 'unavailable' });

    app.save(filePath, html + '<div>${lost} ${other}</div>');
    const added = await check({ ...after, page: { size: 1 } });
    expect(added.value).toMatchObject({
      comparison: 'reported', totals: { unchanged: first.value.count, absent: 0, relocated: 0 },
      rows: [{ kind: 'added', finding: { source: { path: filePath } } }],
      nextCall: { name: 'aurelia_check', arguments: { since } },
    });
    expect(added.value.totals.added).toBeGreaterThanOrEqual(2);
    const cursor = { size: 1, cursor: added.page!.nextCursor! };
    expect((await check({ ...after, page: cursor })).page?.returnedRows).toBe(1);

    app.save(filePath, '<!-- 🌱 -->' + html);
    expect((await check({ ...after, page: cursor })).result).toBe('invalid');
    const moved = await check(after);
    expect(moved.value, moved.text).toMatchObject({ totals: { added: 0, absent: 0, relocated: first.value.count } });
    expect(moved.text).toContain('Duplicate reports');
    expect(moved.text).toContain(since.slice(0, 8));
    app.save(filePath, '<p>OK</p>');
    const noLonger = await check(after);
    expect(noLonger.value).toMatchObject({ totals: { added: 0, absent: first.value.count } });
    expect(noLonger.text).toContain('not proof');
    app.save('app.ts', declarations.replace("import template from './app.html';", "const template = '<main>OK</main>';"));
    const loose = await check({ filePath });
    expect(loose.value).toMatchObject({ rows: [], templateScope: { representation: 'unrepresented' } });
    expect(loose.text).toContain('no compiled template resource');
    expect((await check(after)).value).toMatchObject({ comparison: 'unavailable' });
    expect((await check({ filePath, view: 'baseline' })).value).not.toHaveProperty('baselineId');
    const interrupted = await check({ ...after, page: cursor });
    expect(interrupted).toMatchObject({
      result: 'invalid', coverage: 'not-applicable', selection: 'not-applicable',
      summary: expect.stringContaining('Template representation'),
    });
    expect(interrupted.value).toEqual({ projectKey: expect.any(String), nextCall: null });
    expect(interrupted).not.toHaveProperty('diagnosticOmissions');
    app.save('app.ts', declarations);
    expect((await check(after)).value).toMatchObject({
      comparison: 'reported', totals: { absent: first.value.count },
    });
  } finally { await app.close(); }
}, 90_000);

test('only validated baselines consume session slots, and a policy change cannot clear a previous report', async () => {
  class Registry extends SemanticRuntimeSessionRegistry {
    rejectNext = false;
    override async run<T>(options: SemanticRuntimeSessionRegistryOptions, read: SemanticRuntimeSessionOperation<T>) {
      const result = await super.run(options, read);
      if (this.rejectNext) {
        this.rejectNext = false;
        throw new Error('Rejected after reading');
      }
      return result;
    }
  }
  const registry = new Registry();
  const app = setup(registry);
  const check = (args: object) => app.ask<Check>('aurelia_check', args);
  const capture = { view: 'baseline' };
  try {
    app.save('legacy.ts', 'export const count: number = "missing";');
    const original = await check(capture);
    const compare = original.value.compareCall.arguments;
    expect(original.value.count).toBeGreaterThan(0);
    for (let i = 1; i < 8; ++i) await check(capture);
    registry.rejectNext = true;
    await expect(check(capture)).rejects.toThrow('Rejected after reading');
    const same = await check(compare);
    expect(same.value).toMatchObject({ comparison: 'reported', totals: { unchanged: original.value.count } });
    expect(same.text).toContain('findings remain');
    app.save('legacy.ts', 'export const count = 10;');
    app.save('app.html', '<p>${absent} ${missing}</p>');
    const changes = await check({ ...compare, page: { size: 1 } });
    const next = { ...compare, page: { size: 1, cursor: changes.page!.nextCursor! } };
    expect((await check(next)).page?.returnedRows).toBe(1);
    app.save('aurelia.project.json', JSON.stringify({
      version: 1, findings: { 'aurelia.analysis.dynamic-registration-spread': 'off' },
    }));
    expect((await check(compare)).value).toMatchObject({ comparison: 'unavailable', reason: expect.stringContaining('scope changed') });
    const changed = await check(next);
    expect(changed).toMatchObject({ result: 'invalid', summary: expect.stringContaining('scope changed') });
    expect(changed.value).toEqual({ projectKey: expect.any(String), nextCall: null });
    await check(capture);
    expect((await check(compare)).value).toMatchObject({ comparison: 'unavailable', reason: expect.stringContaining('expired') });
    const retired = await check(next);
    expect(retired).toMatchObject({ result: 'invalid', summary: expect.stringContaining('expired') });
    expect(retired.value).toEqual({ projectKey: expect.any(String), nextCall: null });
  } finally { await app.close(); }
}, 90_000);

test('one migration task distinguishes release rule sites from router proposals and rejects stale or mixed selectors', async () => {
  const app = setup();
  const migration = (args: object) => app.ask<{ rows: { id: string }[] }>('aurelia_migration', args);
  const compareTo = '2.0.0-rc.1';
  const router = 'redesign-2595-a46dfd2565';
  try {
    const html = '<let review_name.bind="x" next_id.bind="y"></let>';
    app.save('app.html', html);
    const active = await app.ask('aurelia_framework', { page: { size: 0 } });
    expect(active.text).toContain('aurelia_migration');
    expect(active.text).toContain(router);
    const filter = { compareTo, status: 'changed', area: 'templates', filePath: 'app.html' };
    const exact = await migration({ ...filter, page: { size: 1 } });
    expect(exact.value, exact.text).toMatchObject({
      scope: 'framework', target: { profile: compareTo },
      rows: [{ rule: 'let-underscores', status: 'changed', before: expect.stringContaining('review_name'),
        after: expect.stringContaining('reviewName') }],
      nextCall: { name: 'aurelia_migration', arguments: { area: 'templates' } },
    });
    expect(exact.page?.totalRows).toBe(2);
    const rowId = exact.value.rows[0]!.id;
    const more = { ...filter, page: { cursor: exact.page!.nextCursor! } };
    expect((await migration(more)).text).toContain('nextId');
    expect((await migration({ ...more, area: 'expressions' })).result).toBe('invalid');
    expect((await migration({ compareTo, rowId })).value.rows).toEqual(exact.value.rows);
    expect((await migration({ compareTo: '2.0.0-rc.2', rowId })).result).toBe('invalid');
    await expect(migration({ compareTo, siteId: rowId })).rejects.toThrow(/router-only/);
    await expect(migration({ compareTo: router, area: 'expressions' })).rejects.toThrow(/routing only/);
    await expect(migration({ compareTo, view: 'navigation' })).rejects.toThrow(/router proposal/);
    expect((await migration({ compareTo: router })).value).toMatchObject({ area: 'routing', sites: expect.any(Array) });
    app.save('app.html', '<!-- save -->' + html);
    expect((await migration({ compareTo, rowId })).result).toBe('invalid');
    expect((await migration(more)).result).toBe('invalid');
  } finally { await app.close(); }
}, 90_000);

test.each([
  ['freeze-5ca34bb1f0', '5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d', 'preview', 'candidate-5e3888dfe6'],
  ['candidate-5e3888dfe6', '5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48', 'candidate', 'freeze-5ca34bb1f0'],
] as const)('%s needs explicit navigation on every hop; project rules and site receipts are separate', async (compareTo, revision, label, other) => {
  const app = setup();
  const scope = { compareTo, excludedWorkspaceRoots: ['archive'] };
  type Call = { name: string; arguments: Record<string, unknown> };
  type Review = Record<'nextCall' | 'siteCall' | 'proofCall' | 'navigationCall' | 'projectCall' | 'rulesCall', Call>;
  const ask = (args: object) => app.ask<Review>('aurelia_migration', args);
  try {
    const first = await ask({ ...scope, area: 'templates', page: { size: 0 } });
    expect(first.value).toMatchObject({
      view: 'rules', scope: 'framework', active: { profile: 'installed' }, target: { profile: compareTo, revision },
    });
    const navigation = first.value.navigationCall;
    expect(first.text).toContain(JSON.stringify(navigation));
    const pin = { compareTo, projectKey: expect.any(String), excludedWorkspaceRoots: [expect.stringContaining('archive')] };
    expect(navigation).toMatchObject({ name: 'aurelia_migration', arguments: { ...pin, view: 'navigation' } });
    expect(navigation.arguments).not.toHaveProperty('area');
    const inventory = await ask({ ...navigation.arguments, page: { size: 1 } });
    expect(inventory.value).toMatchObject({
      view: 'navigation', target: compareTo, targetRevision: revision, activeProfile: 'installed',
      rulesCall: { arguments: { ...pin, view: 'rules' } },
      sites: [{ placements: [{ after: { lookup: expect.stringContaining('Matched by path') } }] }],
    });
    expect(inventory.text).toContain('Matched by path');
    const filtered = await ask({ ...navigation.arguments, kind: 'imperative', filePath: 'app.html', page: { size: 0 } });
    expect(filtered.value).toMatchObject({ selected: { rows: 0 }, projectCall: navigation });
    expect(filtered.text).toContain('All project navigation: ' + JSON.stringify(navigation));
    const reset = await ask(filtered.value.projectCall.arguments);
    expect(reset.value).toMatchObject({
      view: 'navigation', target: compareTo, selected: { sites: 3 }, projectCall: null,
    });
    expect(inventory.text.indexOf('Matched by path')).toBeLessThan(inventory.text.indexOf('Site call: '));
    expect(inventory.text).toContain('Saved · target');
    expect(inventory.text).toContain(`Aurelia 2.0 ${label} (${revision.slice(0, 10)}, unreleased)`);
    expect(inventory.text).toContain('installed → 2.0 ' + label);
    expect(inventory.text).not.toContain('#2595');
    for (const call of [inventory.value.nextCall, inventory.value.siteCall]) {
      expect(inventory.text).toContain(JSON.stringify(call));
      expect(call.arguments).toMatchObject({ ...pin, view: 'navigation' });
      const focused = await ask(call.arguments);
      expect(focused.value).toMatchObject({ view: 'navigation', targetRevision: revision });
      if (call === inventory.value.siteCall) {
        expect(focused.value.proofCall.arguments).toEqual({ ...call.arguments, detail: 'full' });
        const proof = await ask(focused.value.proofCall.arguments);
        expect(proof.value).toMatchObject({ view: 'navigation', targetRevision: revision, proofCall: null });
        expect(proof.value).toMatchObject({ editReview: { target: compareTo, targetRevision: revision } });
        expect(proof.summary).toMatch(/^Proposed · not applied\.|^Change review \[refused\]/);
        expect(JSON.stringify(proof.value)).not.toContain('packageInputs');
      }
      expect((await ask({ ...call.arguments, compareTo: 'redesign-2595-a46dfd2565' })).result).toBe('invalid');
      expect((await ask({ ...call.arguments, compareTo: other })).result).toBe('invalid');
    }
    const rules = await ask(inventory.value.rulesCall.arguments);
    expect(rules.value).toMatchObject({ view: 'rules', target: { revision } });
    const here = await ask({ ...scope, filePath: 'app.html', offset: 10, area: 'routing' });
    const impact = 'Click: Archive → Report · same href';
    expect(here.value).toMatchObject({ rows: [expect.objectContaining({ status: 'changed', impact })] });
    expect(here.text).toContain('Static comparison: ' + impact);
    expect(here.text.indexOf('Static comparison:')).toBeLessThan(here.text.indexOf('Project navigation sites'));
    await expect(ask({ ...scope, siteId: inventory.value.siteCall.arguments.siteId })).rejects.toThrow(/view=navigation/);
    await expect(ask({ ...scope, view: 'navigation', area: 'templates' })).rejects.toThrow(/routing only/);
    app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: compareTo }));
    expect((await ask(inventory.value.nextCall.arguments)).result).toBe('invalid');
    expect((await ask(inventory.value.siteCall.arguments)).result).toBe('invalid');
    const self = await ask(navigation.arguments);
    expect(self.value).toMatchObject({ activeProfile: compareTo, target: compareTo });
    expect(self.text).toContain('Same profile on both sides. Inspect placements; no migration edit.');
    const across = await ask({ ...scope, compareTo: other, page: { size: 0 } });
    expect(across.value).toMatchObject({ view: 'rules', active: { profile: compareTo, revision }, target: { profile: other },
      navigationCall: { arguments: { compareTo: other, view: 'navigation' } } });
    for (const target of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', compareTo]) {
      const reverse = await ask({ ...scope, compareTo: target, area: 'routing', page: { size: 0 } });
      expect(reverse.value).toMatchObject({
        view: 'rules', scope: 'framework', active: { profile: compareTo, revision }, target: { profile: target },
        navigationCall: target === compareTo ? navigation : null,
      });
    }
  } finally { await app.close(); }
}, 90_000);

test('zero navigation sites can still have a changed route factory under the very same proposal', async () => {
  const app = setup();
  const compareTo = 'redesign-2595-a46dfd2565';
  const ask = (args: object) => app.ask<{
    rulesCall: { arguments: object };
    navigationCall: { arguments: object };
    rows: { id: string; rule: string }[];
  }>('aurelia_migration', args);
  try {
    app.save('app.html', '<au-viewport></au-viewport>');
    app.save('app.ts', declarations.replace('routes:[', "routes:[{path:'later',component:()=>import('./later')},"));
    app.save('later.ts', 'export class Later {}');
    const inventory = await ask({ compareTo, page: { size: 0 } });
    expect(inventory.value).toMatchObject({
      view: 'navigation', totals: { sites: 0 }, rulesCall: { arguments: { compareTo, view: 'rules' } },
    });
    expect(inventory.text).toContain('No navigation sites');
    const request = inventory.value.rulesCall.arguments;
    const rules = await ask({ ...request, status: 'changed' });
    expect(rules.value, rules.text).toMatchObject({
      view: 'rules', scope: 'router-only',
      rows: expect.arrayContaining([expect.objectContaining({ rule: 'router.lazy-factory', area: 'routing' })]),
    });
    const rowId = rules.value.rows.find(row => row.rule === 'router.lazy-factory')!.id;
    expect((await ask({ ...request, rowId })).value.rows).toHaveLength(1);
    expect((await ask(rules.value.navigationCall.arguments)).value).toMatchObject({
      view: 'navigation', target: compareTo, totals: { sites: 0 },
    });
  } finally { await app.close(); }
}, 90_000);

test('a filtered zero is not a clean project or a successful profile switch', async () => {
  const app = setup();
  type Rules = {
    counts: { changed: number }; selectedCounts: { changed: number };
    projectCall: { arguments: object }; configurationCall: { arguments: object };
    guidance: string; nextCall: { arguments: object }; rows: { id: string }[];
  };
  const review = (input: object) => app.ask<Rules>('aurelia_migration', input);
  const compareTo = '2.0.0-rc.1';
  const filePath = 'app.html';
  try {
    app.save(filePath, '<let review_name.bind="x" next_id.bind="y"></let>');
    app.save('quiet.ts', 'export const value = 1;');
    app.save('aurelia.project.json', JSON.stringify({ version: 1, frameworkProfile: 'master-af62886741' }));
    const filter = { filePath, compareTo, area: 'templates', status: 'changed', excludedWorkspaceRoots: ['archive'] };
    const totals = await review({ ...filter, page: { size: 0 } });
    expect(totals.value, totals.text).toMatchObject({
      active: { profile: 'installed' }, configuration: { applicationState: 'rejected' },
      counts: { changed: 2 }, selectedCounts: { changed: 2 }, rows: [],
    });
    expect(totals.text).toContain('0 of 2 evidence rows shown');
    expect(totals.text).toContain('Selected: 2 changed');
    expect(totals.text).toContain('effective frameworkProfile=installed');
    expect(totals.text.match(/earlier install or edit/g)).toHaveLength(1);
    expect(totals.value.guidance).toContain('Unchanged means the observation agrees');
    const check = await app.ask('aurelia_check', totals.value.configurationCall.arguments);
    expect(check.value).toMatchObject({ applicationState: 'rejected' });
    const replay = await review(totals.value.nextCall.arguments);
    expect(replay.value.rows).toHaveLength(2);
    const hidden = await review({ ...filter, status: 'unknown' });
    expect(hidden.value).toMatchObject({ rows: [], selectedCounts: { changed: 0 }, counts: { changed: 2 } });
    expect(hidden.text).toContain('No rows match these filters');
    const quiet = await review({ ...filter, filePath: 'quiet.ts' });
    expect(quiet.text).toContain('No rule sites observed in this file');
    const call = JSON.parse(quiet.text.match(/^Whole project: (.+)$/m)![1]!);
    expect(call).toEqual(quiet.value.projectCall);
    expect(call.arguments).toMatchObject({ compareTo, excludedWorkspaceRoots: ['archive'], view: 'rules' });
    for (const key of ['filePath', 'area', 'status', 'page']) expect(call.arguments).not.toHaveProperty(key);
    const whole = await review(call.arguments);
    expect(whole.value.selectedCounts).toEqual(whole.value.counts);
    expect(whole.text).toContain(app.root);
    app.save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: 'master-af62886741' }));
    expect((await review(totals.value.nextCall.arguments)).result).toBe('invalid');
    const active = await review(call.arguments);
    expect(active.value).toMatchObject({ active: { profile: 'master-af62886741' }, target: { profile: compareTo } });
    expect(active.text).toContain('Installed now:');
    expect(active.text.match(/earlier install or edit/g)).toHaveLength(1);
    expect(active.value).not.toHaveProperty('configurationCall');
  } finally { await app.close(); }
}, 90_000);
