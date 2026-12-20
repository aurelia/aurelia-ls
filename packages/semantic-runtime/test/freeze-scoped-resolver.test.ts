import path from 'node:path';
import { expect, test } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import {
  NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange, SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-convention-minimal-app');
const file = path.join(root, 'src/my-app.html');
const component = path.join(root, 'src/my-app.ts');
const rule = 'di-scoped-disposal';
const projectKey = 'forms';
const markup = [
  '<!-- 😀 -->',
  '<form-field repeat.for="item of items"></form-field>',
  '<form-field if="value.bind: editing; cache: false"></form-field>',
  '<form-field if.bind="editing"></form-field>',
  '<form-field if="value.bind: editing; cache: true"></form-field>',
  '<form-field if="value.bind: editing; cache.bind: reuse"></form-field>',
  '<span repeat.for="item of items"></span>',
].join('\n');
const source = `
import { customElement, DI, resolve as ask, newInstanceForScope as local, newInstanceOf } from 'aurelia';
import template from './my-app.html';
class State {}
const Key = DI.createInterface('form', b => b.transient(State));
@customElement({ name: 'form-field', template: 'Field' })
class Field {
  constructor() { ask(local(State)); }
}
@customElement({ name: 'my-app', template, dependencies: [Field] })
export class MyApp {
  state = ask(local(Key));
  editing = true;
  reuse = false;
  items = [1, 2];
}`;

function inputs(script: string, template: string, active: 'installed' | typeof FREEZE_PROFILE) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(component, script);
  overlay.write(file, template);
  overlay.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile: active }));
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  return {
    options: { workspaceRoot: root, projects: [{ rootDir: root, projectKey }], projectInputAuthority },
    edit(text: string) {
      overlay.write(component, text);
      projectInputAuthority.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, component)]);
    },
  };
}

test('disposal follows scoped activations of the view owner and its child across edits', async () => {
  const { options, edit } = inputs(source, markup, 'installed');
  const runtime = await createSemanticRuntime(options);
  const review = () => runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE, inquiryProfile: 'mcp-orientation' });
  const sites = (report: ReturnType<typeof review>) => assessFrameworkMigration(report).rows.filter(row => row.rule === rule && row.source);
  try {
    const initial = review();
    const readings = sites(initial);
    const changed = readings.filter(row => row.status === 'changed');
    expect(changed.map(({ source: position }) => [position!.filePath, position!.start, markup.slice(position!.start, position!.end)]))
      .toEqual([
        [file, markup.indexOf('repeat.for'), 'repeat.for="item of items"'],
        [file, markup.indexOf('if='), 'if="value.bind: editing; cache: false"'],
        [file, markup.lastIndexOf('repeat.for'), 'repeat.for="item of items"'],
      ]);
    expect(changed.map(row => row.area)).toEqual(['services', 'services', 'services']);
    expect(changed[0]!.before).toContain('can skip child disposal');
    expect(changed[0]!.after).toContain('owner and child');
    expect(changed[1]!.after).toContain('uncached branch');
    expect(changed[2]!.after).toContain('in owner.');
    expect(readings.filter(row => row.status !== 'changed')).toMatchObject([
      { status: 'unknown', before: expect.stringContaining('caching') },
    ]);

    edit(source.replace('ask(local(Key))', 'ask(newInstanceOf(Key))'));
    expect(semanticRuntimeAnalysisReceiptFor(initial)?.isCurrent()).toBe(false);
    const childOnly = sites(review());
    expect(childOnly.filter(row => row.status === 'changed').map(row => row.after)).toEqual([
      expect.stringContaining('in child.'), expect.stringContaining('in child.'),
    ]);
    edit(source);
    expect(sites(review()).map(({ status, before, after }) => [status, before, after]))
      .toEqual(readings.map(({ status, before, after }) => [status, before, after]));
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('the frozen reading compares in reverse without borrowing unscoped, deferred or shadowed calls', async () => {
  const script = source.replace('state = ask(local(Key));', `
    state = ask(newInstanceOf(Key));
    later = () => ask(local(Key));
    method() { return ask(local(Key)); }
    constructor(local = (key: typeof State) => key) { ask(local(State)); }
  `);
  const { options } = inputs(script, markup, FREEZE_PROFILE);
  const runtime = await createSemanticRuntime(options);
  try {
    const app = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
    const activations = app.emission.preTemplate.serviceRoots.sourceApiRoots.resolveCallSites
      .filter(site => site.executionContextKind === 'class-instance-activation');
    expect(activations.map(site => [site.enclosingClassName, site.keyWrapperKind, site.keyExpression?.getText()])).toEqual([
      ['Field', 'newInstanceForScope', 'State'],
      ['MyApp', 'newInstanceOf', 'Key'],
      ['MyApp', null, 'local(State)'],
    ]);
    const report = runtime.frameworkReport({ projectKey, compareTo: '2.0.0-rc.0' });
    const changed = report.value.changes.filter(row => row.rule === rule);
    expect(changed.map(row => row.start)).toEqual([markup.indexOf('repeat.for'), markup.indexOf('if=')]);
    expect(changed.every(row => row.before?.includes('in child.') && row.after?.includes('can skip child disposal'))).toBe(true);
    const controls = runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE }).value;
    expect(controls.changes.filter(row => row.rule === rule)).toEqual([]);
    expect(controls.unchanged.filter(row => row.rule === rule)).toHaveLength(2);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('a dynamic key leaves the scope open and a local controller cannot supply built-in disposal', async () => {
  const script = source
    .replace('import { customElement', 'import { customAttribute, customElement')
    .replace('class State {}', `
      class State {}
      declare function choose(): typeof State;
      @customAttribute({ name: 'if', isTemplateController: true, bindables: ['value', 'cache'] })
      class LocalIf {}
    `)
    .replace('dependencies: [Field]', 'dependencies: [Field, LocalIf]')
    .replace('ask(local(Key))', 'ask(local(choose()))');
  const html = '<span repeat.for="item of items"></span><form-field if="value.bind: editing; cache: false"></form-field>';
  const { options } = inputs(script, html, 'installed');
  const runtime = await createSemanticRuntime(options);
  try {
    const report = runtime.frameworkReport({ projectKey, compareTo: FREEZE_PROFILE });
    const rows = assessFrameworkMigration(report).rows.filter(row => row.rule === rule);
    expect(rows).toMatchObject([{
      status: 'unknown', source: { filePath: file, start: html.indexOf('repeat.for') },
      before: expect.stringContaining('key'), after: expect.stringContaining('key'),
    }]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
