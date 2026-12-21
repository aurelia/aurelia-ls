import path from 'node:path';
import { expect, test } from 'vitest';
import {
  SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION,
  SEMANTIC_RUNTIME_API_VERSION,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerResult,
  SemanticRuntimeAnswerSelection,
  frameworkInstallation,
  type ManagedSemanticWorkspaceOperationContext,
  type SemanticFrameworkReport,
  type SemanticRuntimeAnswer,
} from '@aurelia-ls/semantic-runtime';
import { pageFrameworkReport } from '../src/framework-review.js';
import { frameworkTask } from '../src/tasks/framework.js';

test('framework task leads with project-wide sites, keeps rule gaps and binds its own continuation', () => {
  const workspaceRoot = path.resolve('workspace');
  const projectRoot = path.join(workspaceRoot, 'app');
  const filePath = path.join(projectRoot, 'main.ts');
  const observation = {
    rule: 'let-underscores', state: 'known', value: 'localName', message: 'Target: localName.',
    filePath: path.join(projectRoot, 'sibling.html'), start: 5, end: 15,
  } as const;
  const evidence: SemanticRuntimeAnswer<SemanticFrameworkReport> = {
    result: SemanticRuntimeAnswerResult.Answered, selection: SemanticRuntimeAnswerSelection.NotApplicable,
    coverage: SemanticRuntimeAnswerCoverage.Open, schemaVersion: SEMANTIC_RUNTIME_API_VERSION,
    analysisBasis: {
      schemaVersion: SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION,
      runtimeApiVersion: SEMANTIC_RUNTIME_API_VERSION, semanticWorkspaceKey: 'workspace',
      sourceWorldRevision: 'world', semanticModelRevision: 'model', revision: 'one',
    },
    summary: 'Installed packages.',
    value: {
      projectRoot, projectKey: 'app', summary: 'Installed packages.', proposed: null, changes: [], unchanged: [],
      active: {
        profile: 'installed', label: 'Installed', revision: null, summary: 'Installed packages.',
        observations: [observation],
        rules: [{ id: 'conventions-export', state: 'unknown', explanation: 'Missing plugin.' }],
        packages: [{
          importer: filePath, specifier: 'aurelia', name: 'aurelia', requested: '^2.0.0-rc.1', role: 'compiler',
          kind: 'value', mode: 'import', linked: false, status: 'resolved', version: '2.0.0-rc.1',
          manifest: path.join(projectRoot, 'node_modules/aurelia/package.json'), runtimeFile: null, resolvedFile: null,
        }],
      },
    },
  };
  const context = { runtime: { frameworkReport: () => evidence } } as unknown as ManagedSemanticWorkspaceOperationContext;
  const read = (size: number, cursor?: string) =>
    frameworkTask(context, 'app', { workspaceRoot, filePath, page: { size, cursor } });
  const summary = read(0);
  expect(summary.text).toContain('Page: 0/2');
  expect(summary.text).toContain('Missing plugin.');
  expect(summary.text).not.toContain('localName');
  const first = read(1, summary.answer.page!.nextCursor!);
  expect(first.text).toContain('app/sibling.html@5..15 [let-underscores]: Target: localName.');
  const next = JSON.parse(first.text.match(/^Next call: (.+)$/m)![1]!);
  expect(first.answer.value).toMatchObject({ nextCall: next });
  expect(next).toMatchObject({ name: 'aurelia_framework', arguments: { filePath, projectKey: 'app', workspaceRoot } });
  const last = frameworkTask(context, 'app', next.arguments);
  expect(last.text).toContain('app/main.ts → aurelia (requested ^2.0.0-rc.1) → aurelia@2.0.0-rc.1');
  expect(last.answer.page?.nextCursor).toBeNull();
  const expert = pageFrameworkReport(evidence, { size: 1 }, {});
  expect(expert.value).toMatchObject({ active: { observations: [] } });
  const rejected = read(1, expert.page!.nextCursor!);
  expect(rejected.answer).toMatchObject({ result: 'invalid', page: { cursorProblem: { kind: 'query-mismatch' } } });
  expect(rejected.text).not.toContain('localName');
  expect(JSON.stringify(first)).not.toContain('aurelia_diagnostic_overview');

  const edge = evidence.value.active.packages[0]!;
  const pin = { workspaceRoot, filePath, excludedWorkspaceRoots: ['old'], view: 'packages' as const };
  const install = { ...pin, packageName: 'aurelia' };
  const build = {
    state: 'matched', matches: ['2.0.0-rc.0', '2.0.0-rc.1'],
    variantIssues: ['dist/cjs/index.cjs'], reason: 'Shared entry. Check dist/cjs/index.cjs.',
  } as const;
  const runtimeFile = path.join(projectRoot, 'node_modules/aurelia/index.js');
  const conflict = {
    ...edge, importer: path.join(projectRoot, 'vendor/other.ts'),
    runtimeFile: path.join(projectRoot, 'vendor/node_modules/aurelia/index.js'),
    manifest: path.join(projectRoot, 'vendor/node_modules/aurelia/package.json'),
    build: { state: 'conflict' as const, matches: ['2.0.0-rc.2'], reason: 'Other release.' },
  };
  const selection = { ...evidence.value.active, packages: [
    { ...edge, runtimeFile, build }, { ...edge, previewRequest: true as const, requested: null },
    { ...edge, kind: 'type' as const, runtimeFile: null }, conflict,
  ] };
  const source = {
    runtime: { frameworkReport: () => ({ ...evidence, value: { ...evidence.value, active: selection } }) },
  } as unknown as ManagedSemanticWorkspaceOperationContext;
  const zero = frameworkTask(source, 'app', { ...install, page: { size: 0 } });
  expect(zero.answer.value).toMatchObject({
    view: 'packages', installed: { preview: true, conflicts: 1, unverified: 1, variantIssues: 1, multipleCopies: ['aurelia'] },
    totals: { activePackages: 4, runtimeEdges: 3, matchingEntries: 1 },
    active: { observations: [], packages: [] }, packageName: 'aurelia',
  });
  expect(zero.text).toContain('Page: 0/4 package edges for "aurelia"');
  expect(zero.text).toContain(frameworkInstallation(selection).summary);
  expect(zero.text).toContain('1/3 non-type edges');
  expect(zero.text).not.toContain('other.ts');
  const call = JSON.parse(zero.text.match(/^Next call: (.+)$/m)![1]!);
  expect(call.arguments).toMatchObject({ ...install, projectKey: 'app' });
  const page = frameworkTask(source, 'app', call.arguments);
  expect(page.text).toContain('JS candidate: app/node_modules/aurelia/index.js');
  expect(page.text).toContain('Build: matched [2.0.0-rc.0, 2.0.0-rc.1]. Shared entry.');
  expect(page.text).toContain('check other conditions');
  expect(page.text.match(/dist\/cjs\/index\.cjs/gu)).toHaveLength(1);
  expect(page.text).toContain('Build: conflict [2.0.0-rc.2]. Other release.');
  expect(page.text).toContain('preview request; URL withheld');
  expect(page.text).toContain('Type only');
  expect(page.text).not.toContain('sibling.html');
  expect((page.answer.value as typeof evidence.value).active.packages[0]).toEqual(conflict);
  expect(frameworkTask(source, 'app', { ...pin, page: call.arguments.page }).answer.result).toBe('invalid');
  expect(frameworkTask(source, 'app', { workspaceRoot, page: call.arguments.page }).answer.result).toBe('invalid');
  expect(frameworkTask(source, 'app', { ...pin, packageName: 'other' }).text).toContain('No matching edges');

  // One matching importer does not select a whole-stack interpretation.
  const freeze = 'freeze-5ca34bb1f0';
  const frozen = { ...edge, runtimeFile, version: '2.0.0-rc.2', build: {
    state: 'conflict' as const, matches: [freeze], variantFiles: ['dist/cjs/index.cjs'], reason: 'Different build.',
  } };
  const shared = { ...conflict, build: { ...build, matches: ['2.0.0-rc.1', freeze] } };
  const typeEdge = {
    ...edge, kind: 'type' as const, runtimeFile: null, declarationIssues: ['dist/types/leaf.d.ts'],
    freezeDifferences: ['dist/types/index.d.ts'],
  };
  const mixed = { runtime: { frameworkReport: () => ({ ...evidence, value: {
    ...evidence.value, active: { ...selection, packages: [frozen, shared, { ...frozen, importer: filePath }, typeEdge] },
  } }) } } as unknown as ManagedSemanticWorkspaceOperationContext;
  for (const view of [undefined, 'packages'] as const) {
    const report = frameworkTask(mixed, 'app', { workspaceRoot, view });
    expect(report.answer.value).toMatchObject({
      active: { profile: 'installed' }, installed: { conflicts: 2, freezeEntries: 1, sharedEntries: 1, declarationIssues: 1 },
      totals: { runtimeEdges: 3, matchingEntries: 1 },
      guidance: expect.stringContaining('File matches never select a profile'),
    });
    expect(report.text).toContain('Other JS checked (relative to package.json): dist/cjs/index.cjs');
    expect(report.text).toContain('JS entry evidence: Different build.');
    expect(report.text).not.toContain('Build vs published');
    expect(report.text).toContain('Missing or different from ' + freeze + ' (relative to package.json): dist/types/index.d.ts');
    expect(report.text).toContain('dist/types/leaf.d.ts. Check the type selected at the importer, separately from JS.');
    expect(report.text).toContain('Type only; not a runtime selection.');
    expect(report.text).toContain('Build: matched [2.0.0-rc.1, 2.0 preview]');
    expect(report.text).toContain('frameworkProfile to "' + freeze + '"');
  }
  const firstDifference = frameworkTask(mixed, 'app', { ...install, page: { size: 1 } });
  expect(firstDifference.answer.value).toMatchObject({
    installed: { differentFromFreeze: ['aurelia'] },
    active: { packages: [typeEdge] },
  });

  const candidate = 'candidate-5e3888dfe6';
  const sharedEntry = { ...frozen, build: { ...frozen.build, matches: [freeze, candidate], reason: 'Shared JS.' } };
  const changedEntry = { ...conflict, build: { ...conflict.build, matches: [candidate], reason: 'Candidate JS.' },
    candidateDifferences: ['dist/esm/index.dev.mjs'] };
  const candidateInput = (packages: (typeof sharedEntry | typeof changedEntry)[]) => ({
    runtime: { frameworkReport: () => ({ ...evidence, value: {
      ...evidence.value, active: { ...selection, packages },
    } }) },
  } as unknown as ManagedSemanticWorkspaceOperationContext);
  const ambiguous = frameworkTask(candidateInput([sharedEntry]), 'app', install);
  expect(ambiguous.answer.value).toMatchObject({ active: { profile: 'installed' }, installed: { sharedEntries: 1 } });
  expect(ambiguous.text).not.toContain('setting frameworkProfile');
  const newer = frameworkTask(candidateInput([sharedEntry, changedEntry]), 'app', { ...install, page: { size: 1 } });
  expect(newer.answer.value).toMatchObject({
    active: { profile: 'installed', packages: [changedEntry] },
    installed: { sharedEntries: 1, candidateEntries: 1, differentFromCandidate: ['aurelia'] },
  });
  expect(newer.text).toContain('Missing or different from ' + candidate);
  expect(newer.text).toContain('frameworkProfile to "' + candidate + '"');
  expect(newer.text).not.toContain('frameworkProfile to "' + freeze + '"');

  // A match is still an observation about the analyzer's path. Do not
  // promote it to a claim about what Vite will actually load or run.
  function inspectAlias(marker: Pick<typeof edge, 'viteRemap' | 'viteAliasRisk'> & { tsRemap?: true }) {
    const active = { ...selection, packages: [
      { ...edge, runtimeFile, ...marker, build: { ...build, variantIssues: [] } },
    ] };
    const context = {
      runtime: { frameworkReport: () => ({ ...evidence, value: { ...evidence.value, active } }) },
    } as unknown as ManagedSemanticWorkspaceOperationContext;
    return frameworkTask(context, 'app', install);
  }
  for (const [viteRemap, hint] of [
    ['serve', 'view=serve'], ['build', 'view=build'], ['both', 'view=build and view=serve'],
  ] as const) {
    const result = inspectAlias({ viteRemap });
    expect(result.answer.value).toMatchObject({
      installed: { remapped: ['aurelia'], sharedEntries: 1 },
      active: { packages: [{ viteRemap, build: { state: 'matched' } }] },
    });
    expect(result.text).toContain('Vite resolution');
    expect(result.text).toContain('preserveSymlinks');
    expect(result.text).toContain('may redirect this import');
    expect(result.text).not.toContain('TypeScript resolution points to different JS');
    expect(result.text).toContain(hint);
    expect(result.text).toContain('same workspace scope and projectKey only');
    expect(result.text).not.toContain('check other conditions');

    const warning = inspectAlias({ viteAliasRisk: viteRemap });
    expect(warning.answer.value).toMatchObject({
      active: { packages: [{ viteAliasRisk: viteRemap, build: { state: 'matched' } }] },
    });
    expect(warning.text).toContain('unresolved Vite alias');
    expect(warning.text).toContain(hint);
    expect(warning.text).not.toContain('follow that remap');
  }
  const mapped = inspectAlias({ tsRemap: true });
  expect(mapped.answer.value).toMatchObject({ active: { packages: [{ tsRemap: true }] } });
  expect(mapped.text).toContain('TypeScript resolution points to different JS than bare package lookup');
  expect(mapped.text).not.toContain('may redirect this import');
  const both = inspectAlias({ tsRemap: true, viteRemap: 'serve' });
  expect(both.text).toContain('Vite resolution (serve)');
  expect(both.text).toContain('TypeScript resolution points to different JS');
});

test('a summary offers bounded examples and a separate active rule table, even with no observed sites', () => {
  const workspaceRoot = path.resolve('workspace');
  const rules = Array.from({ length: 60 }, (_, i) => ({
    id: 'rule-' + i, state: i % 3 ? 'unknown' as const : 'enabled' as const, explanation: 'Reason ' + i,
    ...(i === 54 ? { unverifiedTarget: true } : {}),
  }));
  const runtime = {
    frameworkReport: () => ({
      result: 'answered', coverage: 'open', analysisBasis: { semanticWorkspaceKey: 'work', revision: 'one' },
      value: {
        projectKey: 'app', projectRoot: workspaceRoot, changes: [], unchanged: [], proposed: null,
        active: { profile: 'installed', revision: null, observations: [], packages: [], rules },
      },
    }),
  };
  const context = { runtime } as unknown as ManagedSemanticWorkspaceOperationContext;
  const summary = frameworkTask(context, 'app', { workspaceRoot, excludedWorkspaceRoots: ['old'], page: { size: 0 } });
  expect(summary.answer.value).toMatchObject({
    totals: { activeRules: 60, activeUnknownRules: 40 },
    active: { rules: [rules[1], rules[2], rules[54]] },
  });
  expect(summary.text).toContain('Project rules shown: 3/60');
  expect(summary.text).toContain('Verify rename ownership where compiler behavior differs');
  expect(summary.text).not.toContain('Reason 59');
  const call = JSON.parse(summary.text.match(/^All project rules: (.+)$/m)![1]!);
  expect(call.arguments).toEqual({ workspaceRoot, projectKey: 'app', view: 'rules', excludedWorkspaceRoots: ['old'] });
  const zero = frameworkTask(context, 'app', { ...call.arguments, page: { size: 0 } });
  expect(zero.answer.page).toMatchObject({ totalRows: rules.length, returnedRows: 0 });
  expect(zero.answer.value).toMatchObject({ active: { rules: [] } });
  const found: typeof rules = [];
  let next = JSON.parse(zero.text.match(/^Next call: (.+)$/m)![1]!);
  while (next) {
    const page = frameworkTask(context, 'app', next.arguments);
    const value = page.answer.value as { active: { rules: typeof rules }; nextCall: unknown };
    for (const rule of value.active.rules) expect(page.text).toContain(rule.explanation);
    found.push(...value.active.rules);
    expect(found.length).toBeLessThanOrEqual(rules.length);
    next = value.nextCall;
  }
  expect(found).toEqual([...rules.filter(row => row.state === 'unknown'), ...rules.filter(row => row.state !== 'unknown')]);
  const wrong = frameworkTask(context, 'app', { ...call.arguments, view: 'packages', page: { cursor: zero.answer.page!.nextCursor } });
  expect(wrong.answer.result).toBe('invalid');
});
