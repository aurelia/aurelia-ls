import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';
import {
  answerSemanticRuntimeAppBuilderQuery,
  appBuilderArchitectureOptions,
  appBuilderSourceLoweringSourcePlan,
  singleQuotedTypeScriptStringLiteralText,
} from '../src/index.js';

function fixtureRequest(name: string) {
  const file = path.join(import.meta.dirname, '../fixtures/app-builder', name, 'app-builder-request.json');
  return JSON.parse(readFileSync(file, 'utf8'));
}

test('generated string literals round-trip line breaks, apostrophes and literal backslashes', () => {
  const value = "one\r\ntwo's\\three";
  const code = singleQuotedTypeScriptStringLiteralText(value);
  const file = ts.createSourceFile('seed.ts', code, ts.ScriptTarget.Latest);
  const statement = file.statements[0]!;
  expect(file.statements).toHaveLength(1);
  expect(ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression) && statement.expression.text).toBe(value);
});

test('a convention-based component pair requires its companion at the discoverable path', () => {
  const request = fixtureRequest('component-pair-task-draft-app-shell');
  expect(appBuilderSourceLoweringSourcePlan(request.sourceLoweringSourcePlan).sourcePlan).toBeTruthy();
  request.sourceLoweringSourcePlan.templatePath = 'src/alternate.html';
  const invalid = appBuilderSourceLoweringSourcePlan(request.sourceLoweringSourcePlan);
  expect(invalid.sourcePlan).toBeNull();
  expect(invalid.issues).toEqual(expect.arrayContaining([
    expect.objectContaining({ issueKind: 'inconsistent-convention-carrier' }),
  ]));
});

test('service interfaces emit the choice type used by a finite field', () => {
  const request = fixtureRequest('component-pair-task-table-service-loading');
  const pair = request.sourceLoweringSourcePlan.sourceLoweringComponentPair;
  const fields = pair.decisionBundles[0].decisions[0].facetPayloads.find((facet: { inputFacetId: string }) => facet.inputFacetId === 'domain-fields').value;
  fields.push({ name: 'priority', title: 'Priority', valueKind: 'choice', options: [
    { value: 'low', title: 'Low' }, { value: 'high', title: 'High' },
  ] });
  const plan = appBuilderSourceLoweringSourcePlan(request.sourceLoweringSourcePlan);
  expect(plan.issues).toEqual([]);
  const service = plan.sourcePlan!.files.find(file => file.path.endsWith('-service.ts'))!;
  expect(service.text!.text).toContain("export type TaskItemPriority = 'low' | 'high';");
  expect(service.text!.text).toContain('readonly priority: TaskItemPriority;');
});

const collections = [
  ['local-view-model-state', 'component-pair-task-relationship-overview-section'],
  ['router-backed-list-detail', 'router-backed-task-relationship-overview-browser'],
] as const;

function collectionRequest(fixture: string) {
  const request = fixtureRequest(fixture).sourceLoweringSourcePlan;
  const target = request.sourceLoweringComponentPair ?? request.sourceLoweringRouterBackedListDetail;
  const payloads = target.decisionBundles[0].decisions.flatMap(
    (decision: { facetPayloads?: unknown[] }) => decision.facetPayloads ?? [],
  );
  const facet = (id: string) => payloads.find((item: { inputFacetId: string }) => item.inputFacetId === id).value;
  const relationships = facet('domain-relationships');
  const relationship = (name: string) => relationships.find((row: { name: string }) => row.name === name);
  const records = (entity: string) => facet('seed-record-set').find(
    (group: { entityName: string }) => group.entityName === entity,
  ).records;
  return { request, relationships, relationship, records, fields: facet('domain-fields') };
}

test.each(collections)('%s keeps relationship diagnostics ordered by family and scoped to the parent seed', (kind, fixture) => {
  const { request, relationships, records } = collectionRequest(fixture);
  const original = appBuilderSourceLoweringSourcePlan(request);
  expect(original.issues).toEqual([]);
  expect(original.sourcePlan).not.toBeNull();

  relationships.reverse();
  const [first, second] = records('TaskItem');
  first.checkpoints = 'not a collection';
  second.schedule = null;
  second.effort = null;
  records('ContactEntry')[0].contactId = null;
  const invalid = appBuilderSourceLoweringSourcePlan(request);
  expect(invalid.sourcePlan).toBeNull();
  expect(invalid.issues.filter(issue => issue.inputFacetId === 'seed-record-set').map(issue =>
    [issue.issueKind, issue.relationshipNames, issue.seedRecordIndex],
  )).toEqual([
    ['seed-record-missing-identity-value', ['reviewers'], 0],
    ['seed-record-missing-identity-value', ['assignee'], 0],
    [`${kind}-invalid-relationship-descriptor`, ['checkpoints'], 0],
    [`${kind}-invalid-relationship-descriptor`, ['schedule'], 1],
    [`${kind}-invalid-relationship-descriptor`, ['effort'], 1],
  ]);
});

test.each(collections)('%s keeps generated members distinct from fields and each other', (kind, fixture) => {
  const { request, relationship } = collectionRequest(fixture);
  const owned = relationship('checkpoints');
  const nested = relationship('effort');
  nested.required = false;
  const invalid = (member: string, ...relationshipNames: string[]) => {
    const plan = appBuilderSourceLoweringSourcePlan(request);
    expect(plan.sourcePlan).toBeNull();
    expect(plan.issues).toContainEqual(expect.objectContaining({
      issueKind: `${kind}-invalid-relationship-descriptor`,
      inputFacetId: 'domain-relationships',
      relationshipNames,
      summary: expect.stringContaining(member),
    }));
  };
  owned.localFieldName = 'not-a-member';
  invalid('not-a-member', 'checkpoints');
  owned.localFieldName = 'extra';
  nested.localFieldName = 'extra';
  invalid('extra', 'checkpoints', 'effort');
  nested.localFieldName = 'id';
  invalid('id', 'effort');
  nested.localFieldName = 'unit/name';
  invalid('unit/name', 'effort');
  nested.localFieldName = '$estimate';
  const valid = appBuilderSourceLoweringSourcePlan(request);
  expect(valid.issues).toEqual([]);
  expect(valid.sourcePlan!.files.some(file => file.text?.text.includes('readonly $estimate:'))).toBe(true);
});

test.each([
  'component-pair-task-object-assignment-section',
  'router-backed-task-object-assignment-table-browser',
])('%s cannot emit two assignee members for one object reference', fixture => {
  const { request, fields } = collectionRequest(fixture);
  expect(appBuilderSourceLoweringSourcePlan(request).issues).toEqual([]);
  fields.push({ entityName: 'TaskItem', name: 'assignee', title: 'Assignee', valueKind: 'text' });
  const plan = appBuilderSourceLoweringSourcePlan(request);
  expect(plan.sourcePlan).toBeNull();
  expect(plan.issues).toContainEqual(expect.objectContaining({
    inputFacetId: 'domain-relationships',
    relationshipNames: ['assignee'],
    summary: expect.stringContaining('scalar'),
  }));
});

test('routed choice-set display needs a source after its reference becomes object-valued', () => {
  const { request, relationship, fields } = collectionRequest('router-backed-task-relationship-overview-browser');
  // The implicit identity lookup was the only source of reviewer labels.
  const reviewers = relationship('reviewers');
  reviewers.localValueKind = 'object';
  reviewers.localFieldName = 'reviewers';
  const invalid = appBuilderSourceLoweringSourcePlan(request);
  expect(invalid.sourcePlan).toBeNull();
  expect(invalid.issues).toContainEqual(expect.objectContaining({
    issueKind: 'router-backed-list-detail-invalid-supplied-payload',
    inputFacetId: 'domain-fields',
    fieldNames: ['reviewerIds'],
  }));
  fields.find((field: { name: string }) => field.name === 'reviewerIds').options = [
    { value: 'ada', title: 'Ada' },
    { value: 'grace', title: 'Grace' },
  ];
  const valid = appBuilderSourceLoweringSourcePlan(request);
  expect(valid.issues).toEqual([]);
  expect(valid.sourcePlan).not.toBeNull();
});

test('architecture option next steps execute through the same query dispatcher', () => {
  const steps = appBuilderArchitectureOptions({ scaleHints: ['compact'] }).rows[0]!.queryPlan!;
  expect(steps).toHaveLength(4);
  for (const step of steps) {
    const response = answerSemanticRuntimeAppBuilderQuery(step.appBuilderQuery);
    expect(response.result).toBe('answered');
  }
});
