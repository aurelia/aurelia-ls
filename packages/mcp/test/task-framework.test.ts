import path from 'node:path';
import { expect, test } from 'vitest';
import {
  SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION,
  SEMANTIC_RUNTIME_API_VERSION,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerResult,
  SemanticRuntimeAnswerSelection,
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
  const build = { state: 'matched', matches: ['2.0.0-rc.0', '2.0.0-rc.1'], reason: 'Shared entry.' } as const;
  const runtimeFile = path.join(projectRoot, 'node_modules/aurelia/index.js');
  const conflict = {
    ...edge, importer: path.join(projectRoot, 'other.ts'), runtimeFile,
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
    view: 'packages', installed: { preview: true, conflicts: 1, unverified: 1 },
    active: { observations: [], packages: [] }, packageName: 'aurelia',
  });
  expect(zero.text).toContain('Page: 0/4 package edges for "aurelia"');
  expect(zero.text).toContain('Implementation differs');
  expect(zero.text).not.toContain('other.ts');
  const call = JSON.parse(zero.text.match(/^Next call: (.+)$/m)![1]!);
  expect(call.arguments).toMatchObject({ ...install, projectKey: 'app' });
  const page = frameworkTask(source, 'app', call.arguments);
  expect(page.text).toContain('JS candidate: app/node_modules/aurelia/index.js');
  expect(page.text).toContain('Build: matched [2.0.0-rc.0, 2.0.0-rc.1]. Shared entry.');
  expect(page.text).toContain('Build: conflict [2.0.0-rc.2]. Other release.');
  expect(page.text).toContain('preview request');
  expect(page.text).toContain('Type only');
  expect(page.text).not.toContain('sibling.html');
  expect((page.answer.value as typeof evidence.value).active.packages[0]).toEqual(conflict);
  expect(frameworkTask(source, 'app', { ...pin, page: call.arguments.page }).answer.result).toBe('invalid');
  expect(frameworkTask(source, 'app', { workspaceRoot, page: call.arguments.page }).answer.result).toBe('invalid');
  expect(frameworkTask(source, 'app', { ...pin, packageName: 'other' }).text).toContain('No matching edges');
});
