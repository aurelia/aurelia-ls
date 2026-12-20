import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { DeclarationFrameworkHost } from './framework-package-fixture.js';

import {
  SemanticAppQueryKind,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateDiagnosticsResult,
} from '../src/api/contracts.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { ExpressionParser } from '../src/expression/expression-parser.js';
import { ExpressionParseResultKind } from '../src/expression/parse-result-algebra.js';
import { projectRuntimeExpressionAstValue, RuntimeExpressionAstProjectionState } from '../src/expression/runtime-ast-value.js';
import { frameworkRules } from '../src/framework/release-rules.js';
import {
  SemanticRuntimeProjectInputAuthority,
} from '../src/kernel/project-input.js';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  TemplateCompilerCompiledHandoffState,
} from '../src/template/browser-template.js';
import { IteratorBindingScopeEffect } from '../src/template/runtime-binding.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = fileURLToPath(new URL('../fixtures/pressure/app-pattern-minimal-app/', import.meta.url));
const filePath = path.join(workspaceRoot, 'src/app.html');
const script = path.join(workspaceRoot, 'src/app.ts');
const html = [
  '<p repeat.for="{ name: label } of rows">${label}</p>',
  '<input repeat.for="{ name: label } of rows" value.two-way="label">',
  '<p repeat.for="{ name: $item } of rows">${message}</p>',
  '<p repeat.for="{ name: title } of empties">${message}</p>',
  '<p repeat.for="item of rows">${item.name}</p>',
  '<p repeat.for="[first] of pairs">${first}</p>',
  '<p repeat.for="[compact]of pairs">${compact}</p>',
  '<div title="${rows}">${rows}|${message}|${r&#111;ws}</div>',
].join('\r\n');

/** Change only the selected installation. Neither application sources nor manifest requests vary by release. */
class ReleaseInstall extends DeclarationFrameworkHost {
  constructor(private readonly version: string, preview: boolean, markup = html, private readonly runtimeVersion = version) {
    const overlay = new MutableProjectSourceOverlay();
    overlay.write(filePath, markup);
    overlay.write(script, readFileSync(script, 'utf8').replace('message =',
      'rows = [{name: 42}]; label = "outer"; compact = "outer"; empties = [null]; pairs = [[42]]; message ='));
    if (preview) overlay.write(path.join(workspaceRoot, 'aurelia.project.json'),
      JSON.stringify({ version: 2, frameworkProfile: 'master-af62886741' }));
    super(overlay);
  }

  override readFile(file: string): string | undefined {
    const text = super.readFile(file);
    if (text != null && path.basename(file) === 'package.json') {
      const manifest = JSON.parse(text);
      if (manifest.name === 'aurelia' || manifest.name?.startsWith('@aurelia/')) {
        return JSON.stringify({ ...manifest, version: manifest.name === '@aurelia/runtime' ? this.runtimeVersion : this.version });
      }
    }
    return text;
  }
}

test('the iterator parser retains legacy syntax without applying a later reserved-name check', () => {
  const legacy = new ExpressionParser(frameworkRules('2.0.0-rc.1', []));
  const current = new ExpressionParser(frameworkRules('2.0.0-rc.2', []));
  for (const header of [
    '{ id, id }', '{ id: $item }', '{ id: x.y }', '{ id: fn() }', '{ id: { nested } }',
    '{ id: x = 1 }', '{ id: $parent.name }', '{ id: Math }', '{ id: true }',
  ]) {
    const expression = header + ' of rows';
    expect(legacy.parseIterator(expression).kind).toBe(ExpressionParseResultKind.IteratorSuccess);
    expect(current.parseIterator(expression)).toMatchObject({ frameworkErrorCode: 'AUR0177' });
  }
  for (const parser of [legacy, current]) {
    for (const [pattern, name] of [['{Math}', 'Math'], ['{Date}', 'Date'], ['{id: ((alias))}', 'alias']]) {
      const source = pattern + ' of rows';
      const result = parser.parseIterator(source);
      if (result.kind !== ExpressionParseResultKind.IteratorSuccess) throw new Error(source);
      expect(projectRuntimeExpressionAstValue(result.ast).value).toMatchObject({
        declaration: { $kind: 'ObjectBindingPattern', values: [{ $kind: 'AccessScope', name, ancestor: 0 }] },
      });
      if (result.ast.declaration.$kind !== 'ObjectBindingPattern') throw new Error(source);
      const span = result.ast.declaration.properties[0]!.value.span;
      expect(source.slice(span.start, span.end)).toBe(name);
    }
    expect(parser.parseIterator('{ id: keyed, ...items } of rows')).toMatchObject({ frameworkErrorCode: 'AUR0164' });
    expect(parser.parseIterator('{ $item: source } of rows').kind).toBe(ExpressionParseResultKind.IteratorSuccess);
    expect(parser.parseIterator('{ id: $this.local } of rows').kind).toBe(ExpressionParseResultKind.IteratorSuccess);
    expect(parser.parseIterator('{ id = 1 } of rows')).toMatchObject({ frameworkErrorCode: 'AUR0167' });
    expect(parser.parseIterator('{ ...items } of rows')).toMatchObject({ frameworkErrorCode: 'AUR0164' });
    expect(parser.parseIterator('{ id name } of rows')).toMatchObject({ frameworkErrorCode: 'AUR0167' });
  }
});

test('a mixed runtime tuple cannot establish a Repeat change; independent parser and text decisions survive', async () => {
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(
    new ReleaseInstall('2.0.0-rc.2', false, html + '<p repeat.for="[a.b]of rows"></p>', '2.0.0-rc.1'),
  );
  const runtime = await createSemanticRuntime({ workspaceRoot, projectInputAuthority });
  try {
    const report = runtime.frameworkReport({
      projectKey: runtime.workspace.projects[0]!.projectKey, compareTo: 'master-af62886741',
    }).value;
    expect(report.active.rules.find(rule => rule.id === 'repeat-object-reactivity')?.state).toBe('unknown');
    expect(report.active.observations.find(row => row.rule === 'repeat-object-reactivity')?.state).toBe('unknown');
    expect(report.changes.some(row => row.rule === 'repeat-object-reactivity')).toBe(false);
    expect(report.unchanged.find(row => row.rule === 'repeat-object-pattern')?.value).toBe('AUR0177');
    expect(report.changes.filter(row => row.rule === 'array-result-reconnect')).toHaveLength(2);
    const arrays = report.changes.filter(row => row.rule === 'repeat-array-adjacent-of');
    expect(arrays.map(row => row.kind)).toEqual(['changed', 'changed']);
    expect(arrays[1]?.after).toContain('AUR0170');
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
});

test('Repeat recognizes derived arrays without accepting structural or same-named impostors', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(script, readFileSync(script, 'utf8')
    .replace('message =', `
      typed = new Rows<{ id: number }>();
      Entries = class Entries extends Array<{ id: string }> {};
      indexed = {0: {id: 42}, length: 1};
      fake = new Other.Array();
      message =`) + `
    class Base<T> extends Array<T> {}
    class Rows<T> extends Base<T> {}
    namespace Other { export class Array { length = 1; } }
    `);
  const markup = ['typed', 'new Entries()', 'indexed', 'fake']
    .map(value => '<div repeat.for="item of ' + value + '">${item.id}</div>').join('\n');
  overlay.write(filePath, markup);
  const runtime = await createSemanticRuntime({ workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new DeclarationFrameworkHost(overlay)) });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const rows = (app.ask({ kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath },
      page: { size: 50 } }).value as SemanticTemplateDiagnosticsResult).rows;
    expect(rows.filter(row => row.frameworkErrorCode === 'AUR0777')
      .map(row => markup.slice(row.source?.start, row.source?.end))).toEqual(['indexed', 'fake']);
    expect(rows.filter(row => row.source?.start != null && row.source.start < markup.indexOf('indexed'))).toEqual([]);
    for (const [at, typeDisplay] of [[0, 'number'], [1, 'string']] as const) {
      const offset = markup.indexOf('item.id', at === 0 ? 0 : markup.indexOf('new Entries')) + 6;
      const info = app.ask({ kind: SemanticAppQueryKind.TemplateCursorInfo,
        cursor: { filePath, offset, line: at, character: offset - markup.lastIndexOf('\n', offset) - 1 },
      }).value as SemanticTemplateCursorInfoResult;
      expect(info.selectedMember).toMatchObject({ name: 'id', typeDisplay });
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test.each(['2.0.0-rc.1', '2.0.0-rc.2'] as const)('empty object patterns still check the actual row in %s', async version => {
  const markup = '<p repeat.for="{} of empties">A</p><p repeat.for="{} of rows">B</p>';
  const runtime = await createSemanticRuntime({ workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new ReleaseInstall(version, false, markup)) });
  try {
    const forward = version === '2.0.0-rc.1';
    const report = runtime.frameworkReport({ projectKey: runtime.workspace.projects[0]!.projectKey,
      compareTo: forward ? '2.0.0-rc.2' : '2.0.0-rc.1' });
    const rows = assessFrameworkMigration(report).rows.filter(r => r.source && r.rule === 'repeat-object-reactivity');
    expect(rows.map(r => [markup.slice(r.source!.start, r.source!.end), r.status])).toEqual([
      ['{} of empties', 'changed'], ['{} of rows', 'unchanged'],
    ]);
    expect(forward ? rows[0]!.after : rows[0]!.before).toContain('AUR0112');
    expect(forward ? rows[0]!.before : rows[0]!.after).not.toContain('AUR0112');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('a same-version PR parser request reopens compact repeat without changing unrelated rules or inferring a pin', async () => {
  const parser = '@aurelia/expression-parser';
  const rule = 'repeat-array-adjacent-of';
  class ParserInstall extends ReleaseInstall {
    request = '2.0.0-rc.2';
    override readFile(file: string): string | undefined {
      const text = super.readFile(file);
      if (text == null || path.basename(file) !== 'package.json') return text;
      const manifest = JSON.parse(text);
      if (manifest.name !== '@aurelia/runtime-html') return text;
      manifest.dependencies[parser] = this.request;
      return JSON.stringify(manifest);
    }
  }
  const markup = [
    '<p repeat.for="[item]of pairs">${item} ${typo} ${$parent.item}</p>',
    '<p>${item}</p>',
    '<p repeat.for="[spaced] of pairs">${spaced}</p>',
  ].join('\n');
  const host = new ParserInstall('2.0.0-rc.2', false, markup);
  const open = () => createSemanticRuntime({
    workspaceRoot, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host),
  });
  const runtime = await open();
  try {
    const request = { projectKey: runtime.workspace.projects[0]!.projectKey, compareTo: 'master-af62886741' as const };
    const diagnostics = async () => {
      const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const result = app.ask({
        kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath }, page: { size: 50 },
      }).value as SemanticTemplateDiagnosticsResult;
      return result.rows.map(row => [row.source?.start, row.diagnosticKind, row.severity, row.missingInput]);
    };
    const missing = (start: number) =>
      [start, 'missing-expression-member', 'error', 'expression-member:selected-member-missing'];
    const item = markup.indexOf('${item}') + 2;
    const unrelated = [
      missing(markup.indexOf('typo')), missing(markup.indexOf('$parent.item') + '$parent.'.length), missing(markup.lastIndexOf('item')),
    ];
    const original = runtime.frameworkReport(request).value;
    expect(original.changes.some(row => row.rule === rule)).toBe(true);
    expect(await diagnostics()).toEqual([missing(item), ...unrelated]);
    // Both the public RC.2 and the PR build advertise RC.2. Only the latter
    // parses [item]of pairs as ArrayDestructuring, not ArrayBindingPattern.
    host.request = 'https://user:secret@pkg.pr.new/aurelia/aurelia/@aurelia/expression-parser@95ee0f2';
    const answer = runtime.frameworkReport(request);
    const { active, proposed, changes, unchanged } = answer.value;
    expect(active.profile).toBe('installed');
    expect(active.summary).toContain('Advertised version 2.0.0-rc.2');
    expect(active.summary).toContain('PR build');
    expect(active.packages.filter(edge => edge.previewRequest)).toMatchObject([
      { name: parser, status: 'resolved', version: '2.0.0-rc.2', requested: null },
    ]);
    expect(JSON.stringify(answer.value)).not.toContain('secret');
    expect(active.rules.find(row => row.id === rule)).toMatchObject({
      state: 'unknown', explanation: expect.stringContaining('preview dependency'),
    });
    expect(active.rules.find(row => row.id === 'let-underscores')?.state).toBe('enabled');
    expect(active.observations.find(row => row.rule === rule)).toMatchObject({ state: 'unknown', value: 'unknown' });
    expect(proposed?.observations.find(row => row.rule === rule)).toMatchObject({
      state: 'known', value: 'array-destructuring',
    });
    expect([...changes, ...unchanged].some(row => row.rule === rule)).toBe(false);
    const assessment = assessFrameworkMigration(answer);
    expect(assessment.rows.find(row => row.rule === rule)?.status).toBe('unknown');
    expect(assessment.limitations.join(' ')).toContain('PR build');
    expect(await diagnostics()).toEqual([
      [item, 'binding-source-runtime-branch-open', 'information', 'framework-rule:repeat-array-adjacent-of'],
      ...unrelated,
    ]);
    const cold = await open();
    try { expect(cold.frameworkReport(request).value).toEqual(answer.value); }
    finally { cold.retireWorkspaceIncarnation(); }
    host.request = '2.0.0-rc.2';
    expect(runtime.frameworkReport(request).value).toEqual(original);
    expect(await diagnostics()).toEqual([missing(item), ...unrelated]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test.each(['rc2', 'post-rc2-preview'] as const)('compact repeat handoff under explicit %s build', async target => {
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(new ReleaseInstall(
    '2.0.0-rc.2', false, '<p repeat.for="[compact]of pairs">${compact}</p>',
  ));
  const runtime = await createSemanticRuntime({ workspaceRoot, projectInputAuthority });
  try {
    runtime.frameworkSupport.selectBuildCompilerTarget(target);
    const app = await runtime.openApp({
      analysisDepth: 'binding-observation', includeCompilerOccurrencePrecedents: true,
      includeAuthoringTemplates: false, telemetry: { inquiryProfile: 'aot' },
    });
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app, templateSourcePaths: [filePath] });
    const handoff = batch.resources.find(row => row.resourceName === 'app-root')!;
    if (target === 'rc2') {
      expect(handoff.state).toBe(TemplateCompilerCompiledHandoffState.Pending);
      expect(handoff.value).toBeNull();
      expect(handoff.reasons.map(row => row.reasonKind)).toContain('expression-ast-projection-pending');
    } else {
      expect(handoff.state).toBe(TemplateCompilerCompiledHandoffState.Exact);
      expect(handoff.value?.definitions[0]?.rows[0]?.[0]?.value).toMatchObject({
        res: 'repeat', props: [{ forOf: { declaration: { $kind: 'ArrayDestructuring' } } }],
      });
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
});

test('compact array repeat carries its parser assignment decision into the wire, including a target mismatch', () => {
  const rc = new ExpressionParser(frameworkRules('2.0.0-rc.2', []));
  const preview = new ExpressionParser(frameworkRules('master-af62886741', []));
  for (const header of ['[k,v]of rows', '[k,v] of[rows]', '[k,v]of rows; key:k']) {
    const old = rc.parseIterator(header);
    const next = preview.parseIterator(header);
    if (old.kind !== ExpressionParseResultKind.IteratorSuccess || next.kind !== ExpressionParseResultKind.IteratorSuccess) {
      throw new Error('Both parsers accept ' + header);
    }
    expect(projectRuntimeExpressionAstValue(old.ast).state).toBe(RuntimeExpressionAstProjectionState.Pending);
    expect(projectRuntimeExpressionAstValue(next.ast).state).toBe(RuntimeExpressionAstProjectionState.Pending);
    expect(projectRuntimeExpressionAstValue(next.ast, 'post-rc2-preview').value)
      .toMatchObject({ declaration: { $kind: 'ArrayDestructuring' } });
  }
  // The RC parser searches the entire input; a later space-delimited "of" also triggers assignment.
  for (const header of ['[k,v]\tof\nrows', '[k,v]of rows | filter:"x of y"']) {
    const result = rc.parseIterator(header);
    if (result.kind !== ExpressionParseResultKind.IteratorSuccess) throw new Error(header);
    expect(projectRuntimeExpressionAstValue(result.ast).value).toMatchObject({ declaration: { $kind: 'ArrayDestructuring' } });
  }
  expect(rc.parseIterator('[a.b]of rows').kind).toBe(ExpressionParseResultKind.IteratorSuccess);
  expect(preview.parseIterator('[a.b]of rows')).toMatchObject({ frameworkErrorCode: 'AUR0170' });
});

test.each([
  ['2.0.0-rc.0', false, false],
  ['2.0.0-rc.1', false, false],
  ['2.0.0-rc.2', true, false],
  ['2.0.0-rc.2', true, true],
] as const)('repeat and content refresh on %s: reactive=%s preview=%s', async (version, reactive, preview) => {
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(new ReleaseInstall(version, preview));
  const runtime = await createSemanticRuntime({ workspaceRoot, projectInputAuthority });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const resource = app.emission.templates.resources.find(row => row.compilation.definition.name === 'app-root')!;
    const effects = resource.runtimeAnalysis.runtimeRendering.scopeEffects
      .filter(effect => effect instanceof IteratorBindingScopeEffect);
    const label = reactive ? ['label'] : [];
    expect(effects.map(effect => effect.localNames)).toEqual([
      label, label, [], reactive ? ['title'] : [], ['item'], ['first'], preview ? ['compact'] : [],
    ]);
    expect(effects[0]?.objectBindingSourceKeys).toEqual(reactive ? ['name'] : []);
    const projections = resource.runtimeAnalysis.bindingDataFlow.dataFlows.filter(row => row.sourceName === 'label');
    expect(projections.map(row => row.sourceType?.display)).toEqual(reactive ? ['number', 'number'] : ['string', 'string']);
    const compact = resource.runtimeAnalysis.bindingDataFlow.dataFlows.find(row => row.sourceName === 'compact');
    expect(compact?.sourceType?.display).toBe(preview ? 'number' : 'string');

    const offset = html.indexOf('label}') + 2;
    const info = app.ask({
      kind: SemanticAppQueryKind.TemplateCursorInfo, cursor: { filePath, offset, line: 0, character: offset },
    }).value as SemanticTemplateCursorInfoResult;
    expect(info.selectedMember).toMatchObject({
      name: 'label', typeDisplay: reactive ? 'number' : 'string', scopeRole: reactive ? 'repeat-local' : null,
    });
    const diagnostics = app.ask({
      kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath }, page: { size: 50 },
    }).value as SemanticTemplateDiagnosticsResult;
    const errors = diagnostics.rows.filter(row => row.frameworkErrorCode != null)
      .map(row => [row.frameworkErrorCode, html.slice(row.source?.start, row.source?.end)]);
    expect(errors).toEqual(reactive ? [['AUR0177', '$item'], ['AUR0112', '{ name: title }']] : []);

    const observations = app.emission.framework.observations.filter(row =>
      row.rule.startsWith('repeat-') || row.rule === 'array-result-reconnect');
    expect(observations.every(row => row.state === 'known' && row.filePath === filePath)).toBe(true);
    const patterns = observations.filter(row => row.rule === 'repeat-object-pattern');
    expect(patterns.map(row => row.value)).toEqual([reactive ? 'AUR0177' : 'accepted']);
    const repeats = observations.filter(row => row.rule === 'repeat-object-reactivity');
    expect(repeats.map(row => html.slice(row.start, row.end))).toEqual([
      '{ name: label } of rows', '{ name: label } of rows', '{ name: title } of empties',
    ]);
    expect(repeats[0]?.message).toContain(reactive ? 'does not write back' : 'outer scope');
    expect(repeats[2]?.message).toContain(reactive ? 'AUR0112' : 'outer scope');
    const adjacent = observations.filter(row => row.rule === 'repeat-array-adjacent-of');
    expect(adjacent.map(row => row.value)).toEqual([preview ? 'array-destructuring' : 'array-binding']);

    // Two independent text holes, not the attribute, the primitive expression or plain repeat locals.
    const refresh = observations.filter(row => row.rule === 'array-result-reconnect');
    expect(refresh.map(row => html.slice(row.start, row.end))).toEqual(['rows', 'r&#111;ws']);
    expect(refresh.every(row => row.value === (preview ? 'reconnect' : 'identity-change'))).toBe(true);
    const site = html.indexOf('${rows}|') + 2;
    const guards = app.bindingObservedDependencies({ size: 100 }, 'handles').value.rows
      .filter(row => row.occurrence.dependencyKind === 'binding-result-collection-read'
        && row.occurrence.accessUse.phase === 'source-evaluation'
        && row.occurrence.accessUse.source?.start === site)
      .flatMap(row => row.occurrence.accessUse.executionQualifiers.map(q => q.kind));
    expect(guards).toEqual(preview
      ? ['runtime-array-result-guard']
      : ['runtime-array-result-guard', 'binding-result-changed-guard']);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
});
