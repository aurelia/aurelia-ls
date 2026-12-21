import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { DeclarationFrameworkHost, metadataInstall } from './framework-package-fixture.js';

import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import {
  SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION, SEMANTIC_RUNTIME_API_VERSION,
  SemanticRuntimeAnswerCoverage, SemanticRuntimeAnswerResult, SemanticRuntimeAnswerSelection,
  type SemanticRuntimeAnswer,
} from '../src/api/contracts.js';
import { projectFrameworkReport, type SemanticFrameworkReport } from '../src/api/framework-report.js';
import { assessFrameworkMigration, SEMANTIC_MIGRATION_AREAS } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { selectFramework } from '../src/framework/release-rules.js';
import {
  FREEZE_PROFILE, isRouterMigrationTarget, isRouterRedesignProfile, SEMANTIC_FRAMEWORK_TARGETS, SEMANTIC_ROUTER_MIGRATION_TARGETS,
  type SemanticFrameworkObservation, type SemanticFrameworkProfile, type SemanticFrameworkSelection,
} from '../src/framework/versions.js';
import { SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { LetBindingInstruction } from '../src/template/instruction-ir.js';
import { declarations, routerReviewApp } from './support/router-review-app.js';

const one = '2.0.0-rc.1';
const two = '2.0.0-rc.2';
const master = 'master-af62886741';
const root = path.resolve(import.meta.dirname, 'migration-sample');
const rule = 'let-underscores';
const at = (start: number, value: string, state: 'known' | 'unknown' = 'known'): SemanticFrameworkObservation => ({
  filePath: path.join(root, 'src/app.html'), start, end: start + 1, rule, state, value, message: 'Reading: ' + value,
});

function selection(profile: SemanticFrameworkProfile, ...observations: SemanticFrameworkObservation[]): SemanticFrameworkSelection {
  const full = selectFramework(profile, []);
  return { ...full, observations, rules: full.rules.filter(row => row.id === rule) };
}

function comparison(active: SemanticFrameworkSelection, target: SemanticFrameworkSelection | null) {
  const value = projectFrameworkReport('sample', root, active, target);
  return {
    result: SemanticRuntimeAnswerResult.Answered, selection: SemanticRuntimeAnswerSelection.NotApplicable,
    schemaVersion: SEMANTIC_RUNTIME_API_VERSION, summary: value.summary, coverage: SemanticRuntimeAnswerCoverage.Complete,
    analysisBasis: {
      schemaVersion: SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION, runtimeApiVersion: SEMANTIC_RUNTIME_API_VERSION,
      semanticWorkspaceKey: 'workspace', sourceWorldRevision: 'world', semanticModelRevision: 'model', revision: 'revision',
    },
    value,
  } satisfies SemanticRuntimeAnswer<SemanticFrameworkReport>;
}

test('an unresolved mount cannot hide a change on the same line at another mount', () => {
  const placed = (key: string, value: string, label = 'Same title'): SemanticFrameworkObservation => ({
    ...at(8, value, value === '?' ? 'unknown' : 'known'),
    placement: { key, label, filePath: path.join(root, 'routes.ts'), start: 5, end: 9 },
  });
  const a = placed('east', 'old');
  const b = placed('west', '?');
  const review = (reversed: boolean) => comparison(selection(one, ...reversed ? [b, a] : [a, b]),
    selection(two, placed('west', 'old'), placed('east', 'new', 'Updated label')));
  const result = review(false);
  expect(result.value.changes).toHaveLength(1);
  expect(result.value.changes[0]?.placement).toEqual(a.placement);
  const assessment = assessFrameworkMigration(result);
  expect(assessment.rows.map(row => [row.status, row.placement?.key])).toEqual([
    ['changed', 'east'], ['unknown', 'west'],
  ]);
  expect(new Set(assessment.rows.map(row => row.id)).size).toBe(2);
  expect(assessFrameworkMigration(review(true)).rows).toEqual(assessment.rows);
});

test('only active let uncertainty follows a site through comparison, including omitted matching readings', () => {
  const flagged = (start: number, value: string) => ({ ...at(start, value), unverifiedTarget: true as const });
  const active = selection(one, flagged(0, 'same'), flagged(1, 'old'), at(2, 'same'),
    flagged(3, 'shared'), at(3, 'old'), flagged(4, 'old'), flagged(5, 'old'), at(5, 'other'));
  const target = selection(two, at(0, 'same'), at(1, 'new'), flagged(2, 'same'),
    at(3, 'shared'), at(3, 'new'), at(5, 'new'), flagged(6, 'added'));
  const answer = comparison(active, target);
  expect(answer.value.changes.map(row => [row.start, row.kind, row.unverifiedTarget])).toEqual([
    [1, 'changed', true], [3, 'changed', undefined], [4, 'removed', true],
    [5, 'added', undefined], [5, 'removed', true], [5, 'removed', undefined], [6, 'added', undefined],
  ]);
  expect(answer.value.unchanged.map(row => [row.start, row.unverifiedTarget])).toEqual([
    [0, true], [2, undefined], [3, true],
  ]);
  const rows = assessFrameworkMigration(answer).rows;
  expect(rows.map(row => [row.source?.start, row.status, row.unverifiedTarget])).toEqual([
    [1, 'changed', true], [3, 'changed', true],
    [4, 'unknown', true], [5, 'unknown', true], [6, 'unknown', undefined],
    [0, 'unchanged', true], [2, 'unchanged', undefined],
  ]);
});

test('one row per rule and UTF-16 range; context multiplicity, incomplete sides and wording are not edits', () => {
  const active = selection(one,
    at(0, 'old'), at(0, 'same'), at(1, 'same'), at(1, 'same'), at(2, 'old'), at(2, '?', 'unknown'),
    at(3, 'before-only'), at(5, 'same'), at(5, 'same'));
  const target = selection(two,
    at(0, 'same'), at(0, 'new'), { ...at(1, 'same'), message: 'New description' }, at(1, 'same'),
    at(2, 'new'), at(2, 'known'), at(4, 'after-only'), at(5, 'same'));
  const answer = comparison(active, target);
  const assessment = assessFrameworkMigration(answer);
  expect(assessment.coverage).toBe('open');
  expect(assessment.counts).toEqual({ changed: 1, unknown: 4, unchanged: 1, gap: 0 });
  expect(assessment.rows.map(row => [row.status, row.source?.start])).toEqual([
    ['changed', 0], ['unknown', 2], ['unknown', 3], ['unknown', 4], ['unknown', 5], ['unchanged', 1],
  ]);
  expect(assessment.rows[0]!.why).toContain('not paired');
  expect(assessment.rows[0]!.before).toContain('old');
  expect(assessment.rows[0]!.after).toContain('new');
  expect(assessment.rows[0]!.after).not.toContain('same');
  expect(assessment.rows[2]!.after).toBeNull();
  expect(assessment.rows[3]!.before).toBeNull();
  expect(new Set(assessment.rows.map(row => row.id)).size).toBe(6);
  expect(assessment.areas).toEqual([{ area: 'templates', counts: assessment.counts }]);
  const reversed = comparison({ ...active, observations: [...active.observations].reverse() },
    { ...target, observations: [...target.observations].reverse() });
  expect(assessFrameworkMigration(reversed)).toEqual(assessment);
  expect(assessFrameworkMigration(structuredClone(answer))).toEqual(assessment);
  expect(JSON.parse(JSON.stringify(assessment))).toEqual(assessment);
});

test('do not pair ambiguous residuals or let repeated matching readings hide the difference', () => {
  const active = selection(one, at(1, 'a'), at(1, 'b'), at(1, 'before'), at(1, 'a'), at(1, 'before'));
  const proposed = selection(two, at(1, 'a'), at(1, 'after'), at(1, 'b'), at(1, 'a'), at(1, 'after'));
  const matched = assessFrameworkMigration(comparison(active, proposed));
  expect(matched.rows).toMatchObject([{
    status: 'changed', before: "Targets 'before'. × 2", after: "Targets 'after'. × 2",
    why: expect.stringContaining('Matching readings omitted: 3'),
  }]);
  // The aggregate rule is open on one side. The report withheld one set of
  // residuals; do not reconstruct an asserted difference from the raw values.
  const partial = { ...active, rules: selection('installed').rules };
  const unresolved = assessFrameworkMigration(comparison(partial, proposed));
  expect(unresolved.rows).toMatchObject([{ status: 'unknown' }]);
  const huge = 'first🍀'.repeat(1000);
  const long = assessFrameworkMigration(comparison(selection(one, at(2, huge)), selection(two, at(2, 'new'))));
  expect(long.rows[0]!.before!.length).toBeLessThanOrEqual(300);
  expect(long.rows[0]!.before).toMatch(/…$/u);
});

test('missing rules, unobserved changes and one-sided evidence are not proof of compatibility', () => {
  const unknown = selection('installed');
  const current = selection(two);
  const gap = assessFrameworkMigration(comparison(unknown, current));
  expect(gap.rows).toMatchObject([{ rule, status: 'gap', source: null, before: expect.stringContaining('unknown') }]);
  expect(gap.coverage).toBe('open');
  const unobserved = assessFrameworkMigration(comparison(selection(one), current));
  expect(unobserved.rows).toMatchObject([{ status: 'gap', source: null, why: expect.stringContaining('no authored site') }]);
  const noSites = assessFrameworkMigration(comparison(current, current));
  expect(noSites.rows).toEqual([]);
  expect(noSites.coverage).toBe('open');
  expect(noSites.summary).toContain('No authored rule sites');
  expect(noSites.limitations.join(' ')).toContain('No authored rule sites');
  const missing = assessFrameworkMigration(comparison({ ...unknown, rules: [] }, current));
  expect(missing.rows).toMatchObject([{ status: 'gap', before: null, source: null }]);
  const oneSide = assessFrameworkMigration(comparison(unknown, selection(two, at(0, 'value'))));
  expect(oneSide.rows).toMatchObject([{ rule, status: 'unknown', before: null, after: expect.stringContaining('value') }]);
  const same = comparison(selection(one, at(2, 'fixed')), selection(two, at(2, 'fixed')));
  expect(assessFrameworkMigration(same).coverage).toBe('complete');
  expect(assessFrameworkMigration({ ...same, coverage: SemanticRuntimeAnswerCoverage.Open }).coverage).toBe('open');
  const truncated = assessFrameworkMigration({ ...same, coverage: SemanticRuntimeAnswerCoverage.Truncated });
  expect(truncated.coverage).toBe('open');
  expect(truncated.limitations.join(' ')).toContain('truncated');
});

test('installed evidence keeps linked and unresolved edges separate from comparison pins and type imports', () => {
  const dependency = {
    importer: path.join(root, 'app.ts'), specifier: 'aurelia', name: 'aurelia', mode: 'import', kind: 'value',
    role: 'compiler', linked: true, manifest: null, requested: '^' + one, version: two,
    resolvedFile: null, runtimeFile: null, status: 'resolved',
  } as const;
  const active: SemanticFrameworkSelection = { ...selection(master, at(0, 'active')), packages: [
    dependency, { ...dependency, kind: 'type', version: one }, { ...dependency, version: null, status: 'missing' },
    { ...dependency, name: 'not-aurelia', version: one, status: 'mismatch' },
  ] };
  const assessment = assessFrameworkMigration(comparison(active, selection('installed', at(0, 'installed'))));
  expect(assessment.installed).toMatchObject({
    versions: [two], linked: true, unresolved: 2, multipleCopies: [], preview: false, conflicts: 0, unverified: 2,
  });
  expect(assessment.active.revision).toMatch(/^af62886741/);
  expect(assessment.target.revision).toBeNull();
  expect(assessment.coverage).toBe('open');
  expect(assessment.limitations.join(' ')).toContain('Linked packages');
});

test('a same-version contradiction survives projection, without implying a different installed version', () => {
  const edge = {
    importer: path.join(root, 'app.ts'), specifier: 'aurelia', name: 'aurelia', mode: 'import', kind: 'value',
    role: 'compiler', linked: false, requested: two, version: two, manifest: path.join(root, 'app/package.json'),
    resolvedFile: null, runtimeFile: path.join(root, 'app/dist/esm/index.mjs'), status: 'resolved',
  } as const;
  const active: SemanticFrameworkSelection = { ...selection('installed', at(0, 'a')), packages: [
    { ...edge, build: { state: 'matched', matches: [one, two], reason: 'Shared implementation.' } },
    { ...edge, manifest: path.join(root, 'linked/package.json'), linked: true,
      build: { state: 'conflict', matches: [one], reason: 'Different implementation.' } },
    { ...edge, kind: 'type', version: one, previewRequest: true },
  ] };
  const report = assessFrameworkMigration(comparison(active, selection(two, at(0, 'a'))));
  expect(report.installed).toMatchObject({
    versions: [two], linked: true, unresolved: 0, multipleCopies: ['aurelia'], preview: false, conflicts: 1, unverified: 0,
  });
  expect(report.installed.summary).toContain('Multiple copies');
  expect(report.summary).toContain('Installed packages (advertised: ' + two + ')');
  expect(report.limitations.join(' ')).toContain('current source');
  expect(report.rows.find(row => row.rule === rule)?.review).toContain('what the app saves');
  expect(report.coverage).toBe('open');
  expect(report.limitations.join(' ')).toContain('does not match');
});

test('pins and the answer basis scope row ids; projection does not transfer an executable receipt', () => {
  const answer = comparison(selection(one, at(0, 'a')), selection(two, at(0, 'b')));
  const id = (input: SemanticRuntimeAnswer<SemanticFrameworkReport>) => assessFrameworkMigration(input).rows[0]!.id;
  const initial = id(answer);
  const { active, proposed } = answer.value;
  for (const sample of [
    comparison(active, selection(master, at(0, 'b'))),
    comparison(proposed!, active),
    { ...answer, value: { ...answer.value, projectKey: 'sibling' } },
    { ...answer, analysisBasis: { ...answer.analysisBasis, revision: 'edited' } },
    { ...answer, analysisBasis: { ...answer.analysisBasis, semanticWorkspaceKey: 'elsewhere' } },
  ]) expect(id(sample)).not.toBe(initial);
  const portable = assessFrameworkMigration(answer);
  expect(Object.getOwnPropertySymbols(portable)).toEqual([]);
  expect(portable.analysisBasis).not.toBe(answer.analysisBasis);
  expect(portable.rows[0]!.source).not.toBe(active.observations[0]);
  expect(() => assessFrameworkMigration(comparison(active, null))).toThrow(/target/);
  expect(() => assessFrameworkMigration({ ...answer, analysisBasis: undefined })).toThrow(/basis/);
  expect(() => assessFrameworkMigration({ ...answer, analysisBasis: { ...answer.analysisBasis, revision: '' } })).toThrow(/basis/);
  expect(() => assessFrameworkMigration({ ...answer, result: SemanticRuntimeAnswerResult.Invalid })).toThrow(/answered/);
  expect(() => assessFrameworkMigration({ ...answer, page: {
    size: 2, totalRows: 2, returnedRows: 2, exhausted: true, cursor: null, nextCursor: null,
  } })).toThrow(/unpaged/);
});

test('the frozen preview compares the full stack and permits navigation review without changing the historical overlays', () => {
  const freeze = selectFramework(FREEZE_PROFILE, []);
  expect(freeze.revision).toBe('5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d');
  expect(isRouterMigrationTarget(FREEZE_PROFILE)).toBe(true);
  expect(isRouterRedesignProfile(FREEZE_PROFILE)).toBe(false);
  expect(SEMANTIC_ROUTER_MIGRATION_TARGETS.filter(isRouterRedesignProfile)).toEqual([
    'redesign-2595', 'redesign-2595-a46dfd2565',
  ]);
  expect(isRouterMigrationTarget(master)).toBe(false);
  expect(isRouterMigrationTarget('master')).toBe(false);
  for (const id of ['router.link', 'router.disabled-href-literal', 'linked-else']) {
    expect(freeze.rules.find(row => row.id === id)).toMatchObject({ state: 'enabled', basis: 'explicit' });
  }
});

test('router-only comparisons keep only router rule sites and gaps, never inherited compiler findings', () => {
  const link = { ...at(2, 'archive'), rule: 'router.link' };
  const active = { ...selectFramework(one, []), observations: [link, at(2, 'orderId')] };
  for (const target of SEMANTIC_FRAMEWORK_TARGETS) {
    const proposed = { ...selectFramework(target, []), observations: [
      { ...link, value: 'reports', message: 'Reading: reports' }, at(2, 'order_id'),
    ] };
    const assessment = assessFrameworkMigration(comparison(active, proposed));
    expect(assessment.target.revision).toBe(proposed.revision);
    if (isRouterRedesignProfile(target)) {
      expect(assessment).toMatchObject({ scope: 'router-only', coverage: 'open', target: { profile: target } });
      expect(assessment.areas).toEqual([{ area: 'routing', counts: assessment.counts }]);
      expect(assessment.rows.every(row => row.rule.startsWith('router.'))).toBe(true);
      expect(assessment.rows.filter(row => row.status === 'changed')).toMatchObject([{ rule: 'router.link' }]);
      expect(assessment.rows.filter(row => row.status === 'gap').map(row => row.rule)).toContain('router.lazy-factory');
      expect(assessment.limitations.join(' ')).toContain('Do not add');
    } else {
      expect(assessment.scope).toBe('framework');
      expect(assessment.counts.changed).toBe(2);
      expect(assessment.rows.filter(row => row.status === 'changed').map(row => row.area)).toEqual(['templates', 'routing']);
      expect(assessment.rows.every(row => row.area !== 'other' && SEMANTIC_MIGRATION_AREAS.includes(row.area))).toBe(true);
      const limits = assessment.limitations.join(' ');
      expect(limits).not.toContain('#2595 placement inventory');
      expect(limits).toContain('navigation placements');
      if (target === FREEZE_PROFILE) expect(limits).toContain('Do not add');
    }
  }
});

test('a release comparison includes the registered convention route, not a count of navigations', async () => {
  const project = routerReviewApp();
  project.save('app.ts', declarations.replace('@route({routes:[', [
    "@customElement({name:'plain-child',template:'Child'}) class PlainChild { static nav = false; }",
    '@route({routes:[PlainChild,',
  ].join('\n')));
  const runtime = await createSemanticRuntime({ workspaceRoot: project.root });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo: one }));
    const route = review.rows.find(row => row.area === 'routing' && row.rule === 'router.convention-id'
      && row.before?.includes('PlainChild'));
    expect(route).toMatchObject({
      status: 'changed', source: { filePath: path.join(project.root, 'app.ts') },
      before: expect.stringContaining('id "plain-child"'), after: expect.stringContaining('id null'),
    });
    const proposal = assessFrameworkMigration(runtime.frameworkReport({
      projectKey, compareTo: 'redesign-2595-a46dfd2565',
    }));
    expect(proposal.scope).toBe('router-only');
    expect(proposal.rows.find(row => row.rule === 'router.convention-id' && row.before?.includes('PlainChild')))
      .toMatchObject({ status: 'unchanged', source: route!.source });
    expect(proposal.rows.some(row => row.rule === 'router.link' && row.status === 'changed')).toBe(true);
    expect(proposal.rows.every(row => row.area === 'routing')).toBe(true);
    expect(proposal.limitations.join(' ')).toContain('both');
  } finally {
    runtime.retireWorkspaceIncarnation();
    project.dispose();
  }
}, 60_000);

test('no navigation sites can coexist with changed factory timing and convention identities on both router pins', async () => {
  const project = routerReviewApp();
  const source = declarations.replace('@route({routes:[', [
    "@customElement({name:'plain-child',template:'Child'}) class PlainChild { static nav = false; }",
    "@route({routes:[PlainChild, { path:'forecast', component:()=>import('./forecast') },",
  ].join('\n'));
  project.save('app.ts', source);
  project.save('forecast.ts', 'throw Error("Never execute this factory"); export class Forecast {}');
  project.save('app.html', '<let order_id.bind="value"></let><au-viewport></au-viewport>');
  // RC.1 predates derived convention IDs. Keep the same declarations, source,
  // registration and declaration-only graph, changing the advertised versions.
  class LegacyInstall extends DeclarationFrameworkHost {
    override readFile(file: string) {
      const text = super.readFile(file);
      if (text == null || path.basename(file) !== 'package.json') return text;
      const pkg = JSON.parse(text);
      return ['@aurelia/runtime-html', '@aurelia/router', '@aurelia/route-recognizer'].includes(pkg.name)
        ? JSON.stringify({ ...pkg, version: one }) : text;
    }
  }
  const runtime = await createSemanticRuntime({
    workspaceRoot: project.root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new LegacyInstall()),
  });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const ids = new Set<string>();
    for (const target of SEMANTIC_ROUTER_MIGRATION_TARGETS.filter(isRouterRedesignProfile)) {
      const inventory = runtime.routerMigrationSites({ projectKey, target }).value;
      expect(inventory.totals.sites).toBe(0);
      const answer = runtime.frameworkReport({ projectKey, compareTo: target });
      expect(answer.value.active.observations.some(row => row.rule === rule)).toBe(true);
      expect(answer.value.changes.some(row => row.rule === 'router.lazy-factory')).toBe(true);
      const review = assessFrameworkMigration(answer);
      expect(review.target.revision).toBe(inventory.targetRevision);
      const factory = review.rows.find(row => row.rule === 'router.lazy-factory')!;
      expect(factory).toMatchObject({
        area: 'routing', status: 'changed', source: { filePath: path.join(project.root, 'app.ts') },
        before: expect.stringContaining('during route table setup'),
        after: expect.stringContaining('deferred until navigation or discovery'),
      });
      expect(source.slice(factory.source!.start, factory.source!.end)).toContain('forecast');
      ids.add(factory.id);
      expect(review.rows.find(row => row.rule === 'router.convention-id' && row.before?.includes('PlainChild')))
        .toMatchObject({ status: 'changed', before: expect.stringContaining('id null'), after: expect.stringContaining('id "plain-child"') });
      expect(review.rows.find(row => row.rule === 'router.link')).toMatchObject({ status: 'gap', source: null });
      expect(review.rows.every(row => row.area === 'routing')).toBe(true);
      expect(review.counts.changed).toBe(2);
      expect(review.rows.some(row => row.rule === 'router.disabled-href-literal')).toBe(target === 'redesign-2595-a46dfd2565');
    }
    expect(ids.size).toBe(2);
    project.save('app.ts', source.replace(',RouterConfiguration)', ',RouterConfiguration.customize({useEagerLoading:true}))'));
    const eager = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo: 'redesign-2595' }));
    expect(eager.rows.find(row => row.rule === 'router.lazy-factory')).toMatchObject({
      status: 'unchanged', after: expect.stringContaining('during route table setup'),
    });
    project.save('app.ts', source.replace(',RouterConfiguration)',
      ',RouterConfiguration.customize({useEagerLoading:globalThis.runtimeSetting}))'));
    const dynamic = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo: 'redesign-2595' }));
    expect(dynamic.rows.find(row => row.rule === 'router.lazy-factory')).toMatchObject({
      status: 'unknown', source: { filePath: path.join(project.root, 'app.ts') },
    });
  } finally {
    runtime.retireWorkspaceIncarnation();
    project.dispose();
  }
}, 60_000);

test('ordinary lowering and real convention admission feed a reversible upgrade review on one capture', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'sr-review-'));
  const put = (file: string, value: string | object) => {
    const name = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(name), { recursive: true });
    writeFileSync(name, typeof value === 'string' ? value : JSON.stringify(value));
  };
  function install(name: string, version: string, types = 'export {};', parent = '') {
    const dir = path.join(parent, 'node_modules', name);
    put(dir + '/package.json', { name, version, type: 'module', types: 'index.d.ts', main: 'index.js' });
    put(dir + '/index.d.ts', types);
    put(dir + '/index.js', 'throw Error("do not execute the project or its packages");');
    return dir;
  }
  const html = '@aurelia/runtime-html';
  const compiler = '@aurelia/template-compiler';
  const runtimeDir = install(html, two, [
    'export declare class Aurelia { register(...values: unknown[]): this; app(input: object): this; start(): void; }',
    'export declare const StandardConfiguration: unknown;',
    'export declare function customElement(options: object): (value: any) => void;',
  ].join('\n'));
  install(compiler, one, undefined, runtimeDir);
  const plugin = install('@aurelia/vite-plugin', one, 'export default function make(options?: object): object[];');
  install('@aurelia/plugin-conventions', one, undefined, plugin);
  put('package.json', { name: 'review', type: 'module', dependencies: { [html]: two } });
  put('tsconfig.json', { compilerOptions: {
    module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022', noLib: true, types: [],
  }, include: ['src'] });
  put('vite.config.ts', 'import au from "@aurelia/vite-plugin"; export default { plugins: [au()] };');
  const markup = '<!-- 🌿 -->\r\n<let order_id.bind="value" plain-name.bind="value"></let>';
  put('src/app.html', markup);
  put('src/app.ts', [
    'import { Aurelia, StandardConfiguration, customElement } from "@aurelia/runtime-html";',
    'import template from "./app.html";',
    '@customElement({ name: "sample-app", template }) export class App { value = "Hello"; }',
    'new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();',
  ].join('\n'));
  put('src/html.d.ts', 'declare module "*.html" { const text: string; export default text; }');
  put('src/token.ts', 'export class Token { query() { return "$authId"; } }');
  put('src/token.html', 'Token');
  const peer = 'export class Peer {} class StampCustomAttribute {}';
  put('src/peer.ts', peer);
  put('src/peer.html', '<p stamp></p>');
  const projectKey = 'app';
  const runtime = await createSemanticRuntime({ workspaceRoot, projects: [{ projectKey, rootDir: workspaceRoot }], projectInputAuthority: metadataInstall() });
  try {
    const live = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
    const targets = () => live.emission.templates.resources.flatMap(resource =>
      resource.compilation.compiledTemplate.instructions.filter(i => i instanceof LetBindingInstruction).map(i => i.target));
    expect(targets()).toEqual(['orderId', 'plainName']);
    const request = { projectKey, compareTo: two } as const;
    const answer = runtime.frameworkReport(request);
    const review = assessFrameworkMigration(answer);
    expect(Object.getOwnPropertySymbols(review)).toEqual([]);
    expect(review.active).toMatchObject({ profile: 'installed', revision: null });
    expect(review.target).toMatchObject({ profile: two, revision: expect.stringMatching(/^4ff609/) });
    expect(review.installed.versions).toEqual([one, two]);
    expect(review.installed.unresolved).toBeGreaterThan(0);
    const binding = review.rows.find(row => row.rule === rule && row.status === 'changed')!;
    expect(binding).toMatchObject({
      area: 'templates', source: { filePath: path.join(workspaceRoot, 'src/app.html'), start: markup.indexOf('order_id') },
      before: expect.stringContaining('orderId'), after: expect.stringContaining('order_id'), review: expect.stringContaining('reads'),
    });
    expect(markup.slice(binding.source!.start, binding.source!.end)).toBe('order_id');
    expect(review.rows.find(row => row.rule === rule && row.status === 'unchanged')?.after).toContain('plainName');
    expect(review.rows.find(row => row.rule === 'conventions-static-au')).toMatchObject({
      status: 'changed', area: 'conventions', before: expect.stringContaining('does not attach'),
      after: expect.stringContaining('pairs Token'),
    });
    const preview = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo: master }));
    const peerRow = preview.rows.find(row => row.rule === 'conventions-export' && row.status === 'changed')!;
    expect(peerRow).toMatchObject({ source: { filePath: path.join(workspaceRoot, 'src/peer.ts') },
      before: expect.stringContaining('adds private StampCustomAttribute'), after: expect.stringContaining('Skips') });
    expect(peer.slice(peerRow.source!.start, peerRow.source!.end)).toBe('StampCustomAttribute');
    expect(targets()).toEqual(['orderId', 'plainName']);
    expect(semanticRuntimeAnalysisReceiptFor(answer)?.isCurrent()).toBe(true);
    expect(assessFrameworkMigration(runtime.frameworkReport(request))).toEqual(review);

    install(compiler, two, undefined, runtimeDir);
    expect(semanticRuntimeAnalysisReceiptFor(answer)?.isCurrent()).toBe(false);
    const fresh = assessFrameworkMigration(runtime.frameworkReport(request));
    expect(fresh.rows.some(row => row.id === binding.id)).toBe(false);
    expect(fresh.rows.filter(row => row.rule === rule).map(row => row.status)).toEqual(['unchanged', 'unchanged']);
    expect(fresh.rows.find(row => row.rule === 'conventions-static-au')?.status).toBe('changed');

    install(compiler, '0.1.0', undefined, runtimeDir);
    const unsupported = assessFrameworkMigration(runtime.frameworkReport(request));
    expect(unsupported.coverage).toBe('open');
    expect(unsupported.rows.filter(row => row.rule === rule).map(row => row.status)).toEqual(['unknown', 'unknown']);
    expect(unsupported.rows.find(row => row.rule === 'conventions-static-au')?.status).toBe('changed');
    install(compiler, two, undefined, runtimeDir);

    put('aurelia.project.json', { version: 2, frameworkProfile: master });
    const reverse = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo: 'installed' }));
    expect(reverse.active.profile).toBe(master);
    expect(reverse.target.profile).toBe('installed');
    expect(reverse.rows.find(row => row.rule === 'conventions-export' && row.status === 'changed'))
      .toMatchObject({ before: peerRow.after, after: peerRow.before });
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 60_000);
