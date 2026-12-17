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
import { aureliaMcpResultText } from '../src/result-text.js';
import { frameworkTask } from '../src/tasks/framework.js';
import { migrationTask, validateMigration } from '../src/tasks/migration.js';

test('a filtered placement is not a verdict on the other mounts of a shared link', () => {
  const workspaceRoot = path.resolve('workspace');
  const projectRoot = path.join(workspaceRoot, 'counter');
  const filePath = path.join(projectRoot, 'shared.html');
  const registration = path.join(projectRoot, 'routes.ts');
  const projectKey = 'counter';
  const base = { rule: 'router.link', filePath, start: 0, end: 15, state: 'known', value: 'same', message: 'Same' } as const;
  const place = (key: string, start: number) => ({ key, label: 'Desk', filePath: registration, start, end: start + 5 });
  const a = { ...base, placement: place('north', 20) };
  const b = { ...base, placement: place('south', 50) };
  const after = { ...b, value: 'different', message: 'New address' };
  const active = {
    profile: 'installed', label: 'Installed', revision: null, packages: [], summary: '',
    rules: [{ id: base.rule, state: 'disabled', explanation: 'Rule state is not a site verdict.' }],
    observations: [a, b],
  } as const;
  const compareTo = '2.0.0-rc.2';
  const report: SemanticRuntimeAnswer<SemanticFrameworkReport> = {
    result: SemanticRuntimeAnswerResult.Answered, selection: SemanticRuntimeAnswerSelection.NotApplicable,
    coverage: SemanticRuntimeAnswerCoverage.Complete, schemaVersion: SEMANTIC_RUNTIME_API_VERSION,
    analysisBasis: {
      schemaVersion: SEMANTIC_RUNTIME_ANALYSIS_BASIS_SCHEMA_VERSION,
      runtimeApiVersion: SEMANTIC_RUNTIME_API_VERSION, semanticWorkspaceKey: 'work',
      sourceWorldRevision: 'world', semanticModelRevision: 'model', revision: 'one',
    },
    summary: '',
    value: {
      projectRoot, projectKey, active, summary: '', unchanged: [a],
      proposed: { ...active, profile: compareTo, label: 'RC.2', observations: [after, a] },
      changes: [{ ...b, kind: 'changed', before: b.message, after: after.message, message: 'Changed address' }],
    },
  };
  const context = { runtime: { frameworkReport: () => report } } as unknown as ManagedSemanticWorkspaceOperationContext;
  type Input = Parameters<typeof migrationTask>[2];
  function read(input: Input) {
    validateMigration(input);
    const { answer, text } = migrationTask(context, projectKey, input);
    return { text, ...answer, value: answer.value as {
      summary: string;
      rangeCall: { arguments: Input };
      nextCall: { arguments: Input };
      rows: { id: string }[];
    } };
  }
  const scope = { workspaceRoot, compareTo, excludedWorkspaceRoots: ['old-app'] } as const;
  const changed = read({ ...scope, status: 'changed', area: 'routing' });
  expect(changed.value).toMatchObject({
    selectedCounts: { changed: 1, unchanged: 0 }, counts: { changed: 1, unchanged: 1 },
    rows: [{ placement: b.placement, before: b.message, after: after.message, rangeCounts: { changed: 1, unchanged: 1 } }],
  });
  expect(changed.text).toContain('placement Desk (counter/routes.ts@50..55)');
  expect(changed.text).not.toContain('routes.ts@20');
  expect(changed.text).toContain('1 changed, 0 unknown, 1 unchanged');
  const hidden = read({ ...scope, status: 'unchanged', page: { size: 0 } });
  expect(hidden.value.summary).toBe(hidden.summary);
  expect(hidden.summary).toMatch(/0 of 1 evidence rows shown\. Selected: 0 changed, 0 unknown, 1 unchanged; .*Whole project: .*1 changed/u);
  const project = read(scope);
  expect(project.text.indexOf('[changed]')).toBeGreaterThan(0);
  expect(project.text.indexOf('[changed]')).toBeLessThan(project.text.indexOf('  routing:'));
  const call = JSON.parse(changed.text.match(/^All rules covering this offset: (.+)$/m)![1]!);
  expect(call).toEqual(changed.value.rangeCall);
  expect(call.arguments).toEqual({ ...scope, projectKey, view: 'rules', filePath, offset: 0 });
  const head = read({ ...call.arguments, page: { size: 1 } });
  expect(head.page).toMatchObject({ totalRows: 2, returnedRows: 1 });
  expect(head.summary).toContain('1 of 2 evidence rows shown. Selected: 1 changed, 0 unknown, 1 unchanged');
  const tail = read(head.value.nextCall.arguments);
  expect(tail.text).toContain('placement Desk (counter/routes.ts@20..25)');
  expect(tail.value.rows[0]!.id).not.toBe(changed.value.rows[0]!.id);
  expect(read({ ...head.value.nextCall.arguments, offset: 1 }).result).toBe('invalid');
  expect(read({ ...call.arguments, offset: base.end }).text).toContain('No observed rule range');
  expect(() => validateMigration({ ...scope, offset: 0 })).toThrow(/requires filePath/);
  const focused = read({ ...scope, rowId: changed.value.rows[0]!.id });
  expect(focused.value).toMatchObject({ ruleContext: { active: active.rules[0], target: active.rules[0] }, rows: changed.value.rows });
  expect(focused.text).toContain('Project rule (target, disabled)');
  const expert = aureliaMcpResultText({ tool: 'aurelia_project_configurations', value: pageFrameworkReport(report, undefined, {}) });
  for (const mount of [20, 50]) expect(expert).toContain(registration + '@' + mount);
  const inspect = frameworkTask(context, projectKey, { workspaceRoot });
  expect(inspect.text).toContain('placement Desk (counter/routes.ts@50..55)');
});
