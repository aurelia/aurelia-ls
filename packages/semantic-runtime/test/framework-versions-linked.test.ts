import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { DeclarationFrameworkHost } from './framework-package-fixture.js';
import { SemanticAppQueryKind, type SemanticTemplateDiagnosticsResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { frameworkRules } from '../src/framework/release-rules.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { TemplateCompilerReadView, TemplateCompilerWorldAuthority } from '../src/template/compiler-read-view.js';
import { templateControllerLinks } from '../src/template/template-compiler-instruction-staging.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = fileURLToPath(new URL('../fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url));
const file = path.join(root, 'src/my-app.html');
const component = path.join(root, 'src/my-app.ts');
const source = [
  "type Entry = { kind: 'a', a: string } | { kind: 'b', b: string } | { kind: 'c', c: string };",
  'export class MyApp {',
  "  entry: Entry = { kind: 'a', a: 'initial' };",
  '}',
].join('\n');
const first = '<p if.bind="entry.kind === \'a\'">${entry.a}</p>';
const middle = '<p else class="branch" if.bind="entry.kind === \'b\'">${entry.b}</p>';
const last = '<p else>${entry.c} ${entry.a}</p>';

async function open(markup: string, preview: boolean, script = source) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(file, markup);
  overlay.write(component, script);
  overlay.write(path.join(root, 'aurelia.project.json'), JSON.stringify({
    version: 2, frameworkProfile: preview ? 'master-af62886741' : 'installed',
  }));
  return createSemanticRuntime({ workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
}

async function inspect(markup: string, preview: boolean) {
  const runtime = await open(markup, preview);
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const resource = app.emission.templates.resources.find(row => row.compilation.definition.name === 'my-app')!;
    const answer = app.ask({ kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath: file }, page: { size: 100 } });
    const rows = (answer.value as SemanticTemplateDiagnosticsResult).rows;
    return {
      orphans: rows.filter(row => row.frameworkErrorCode === 'AUR0810').map(row => row.source?.start),
      missing: rows.filter(row => row.diagnosticKind === 'missing-expression-member')
        .map(row => markup.slice(row.source?.start, row.source?.end)),
      links: resource.runtimeAnalysis.scopes.templateControllerLinks.map(link => link.sourceInstruction.controllerName),
      outcomes: app.emission.framework.observations.filter(row => row.rule === 'linked-else').map(row => row.value),
    };
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}

test('a linked Else narrows the trailing branch to the remaining variant, unlike RC.2', async () => {
  const markup = first + middle + last;
  expect(await inspect(markup, false)).toEqual({
    orphans: [markup.lastIndexOf('else')], missing: ['c', 'a'], links: ['else'], outcomes: ['terminal', 'orphan'],
  });
  expect(await inspect(markup, true)).toEqual({
    orphans: [], missing: ['a'], links: ['else', 'else'], outcomes: ['linked', 'continuation'],
  });
}, 60_000);

test('controller-free bindings do not break runtime adjacency or false-edge narrowing', async () => {
  // Runtime characterization, not advice to place unrelated markup between branches.
  const markup = first + '<p>${entry.kind}</p>' + middle + '<div title.bind="entry.kind"></div>' + last;
  expect(await inspect(markup, true)).toEqual({
    orphans: [], missing: ['a'], links: ['else', 'else'], outcomes: ['linked', 'continuation'],
  });
}, 60_000);

test.each([
  '<p repeat.for="item of [entry]"></p>',
  '<template portal="body"><p if.bind="entry"></p></template>',
])('an intervening controller cannot lend a false branch to an orphan: %s', async between => {
  const markup = first + middle + between + last;
  expect(await inspect(markup, true)).toEqual({
    orphans: [markup.lastIndexOf('else')], missing: ['c', 'a'], links: ['else'], outcomes: ['linked', 'orphan'],
  });
}, 60_000);

test('a missing first controller fails before the mapped error on RC, not on the linked implementation', async () => {
  const markup = '<p else>orphan</p>';
  expect((await inspect(markup, false)).outcomes).toEqual(['missing-sibling']);
  expect((await inspect(markup, true)).outcomes).toEqual(['orphan']);
}, 60_000);

test('report joins lowered custom-element branches and preserves terminal controls at exact UTF-16 sites', async () => {
  const markup = [
    '<!-- 😀 -->',
    '<box-view if.bind="entry"></box-view>',
    '<box-view else marker if.bind="entry"></box-view>',
    '<box-view else></box-view>',
    '<p if.bind="entry"></p><p else></p>',
    '<p if.bind="entry"></p><p else with.bind="entry" if.bind="kind"></p><p else></p>',
  ].join('\n');
  const runtime = await open(markup, false, `
    import { customAttribute, customElement } from 'aurelia';
    import template from './my-app.html';
    @customElement({ name: 'box-view', template: '<slot></slot>' }) class BoxView {}
    @customAttribute('marker') class Marker {}
    @customElement({ name: 'my-app', template, dependencies: [BoxView, Marker] })
    export class MyApp { entry = { kind: 'a', a: 'initial' }; }`);
  try {
    const report = runtime.frameworkReport({
      projectKey: runtime.workspace.projects[0]!.projectKey, compareTo: 'master-af62886741',
    }).value!;
    const changed = report.changes.filter(row => row.rule === 'linked-else');
    expect(changed.map(row => [row.filePath, row.start, row.end, row.kind])).toEqual(
      [...markup.matchAll(/else/g)].slice(0, 2).map(match => [file, match.index, match.index + 4, 'changed']),
    );
    expect(changed[1]!.before).toContain('AUR0810');
    expect(changed[1]!.after).toContain('false');
    expect(report.unchanged.filter(row => row.rule === 'linked-else').map(row => row.value))
      .toEqual(['terminal', 'terminal', 'orphan']);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 60_000);

test('an app-owned else does not fund a framework observation or a comparison', async () => {
  const runtime = await open(first + middle + last, true, `
    import { customAttribute, customElement } from 'aurelia';
    import template from './my-app.html';
    @customAttribute({ name: 'else', isTemplateController: true }) class LocalElse {}
    @customElement({ name: 'my-app', template, dependencies: [LocalElse] })
    export class MyApp { entry = { kind: 'a', a: 'initial' }; }`);
  try {
    const report = runtime.frameworkReport({
      projectKey: runtime.workspace.projects[0]!.projectKey, compareTo: 'installed',
    }).value!;
    for (const selection of [report.active, report.proposed!]) {
      expect(selection.observations.filter(row => row.rule === 'linked-else')).toEqual([]);
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 60_000);

test('a renamed custom controller pair prompts review without assuming built-in runtime hooks', async () => {
  const pair = '<p otherwise when.bind="b">b</p>';
  const html = '<p when.bind="b">a</p>' + pair + '<p otherwise>c</p>'
    + '<p otherwise repeat.for="item of items" when.bind="b">d</p>'
    + '<section otherwise><p when.bind="b">e</p></section>';
  const runtime = await open(html, true, `
    import { CustomAttribute, If, Else, customElement } from '@aurelia/runtime-html';
    import template from './my-app.html';
    const When = CustomAttribute.define({ name:'when', isTemplateController:true, bindables:If.$au.bindables },
      class When extends If {});
    const Otherwise = CustomAttribute.define({ name:'otherwise', isTemplateController:true, linkTarget:'when' },
      class Otherwise extends Else {});
    @customElement({ name: 'my-app', template, dependencies: [When, Otherwise] })
    export class MyApp { b = false; items = []; }`);
  try {
    const report = runtime.frameworkReport({
      projectKey: runtime.workspace.projects[0]!.projectKey, compareTo: 'installed',
    }).value;
    for (const selection of [report.active, report.proposed!]) {
      expect(selection.observations.filter(row => row.rule === 'linked-else')).toMatchObject([{
        filePath: file, state: 'unknown', start: html.indexOf('otherwise'),
        message: expect.stringContaining('runtime link hook'),
      }]);
    }
    expect(report.changes.filter(row => row.rule === 'linked-else')).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('a mixed compiler and runtime pair does not fund a confirmed chain migration', async () => {
  class OlderCompiler extends DeclarationFrameworkHost {
    override readFile(name: string): string | undefined {
      const text = super.readFile(name);
      if (text == null || !name.replaceAll('\\', '/').endsWith('/template-compiler/package.json')) return text;
      const manifest = JSON.parse(text);
      return manifest.name === '@aurelia/template-compiler'
        ? JSON.stringify({ ...manifest, version: '2.0.0-rc.1' }) : text;
    }
  }
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(component, source);
  overlay.write(file, first + middle + last);
  const runtime = await createSemanticRuntime({ workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new OlderCompiler(overlay)),
  });
  try {
    const report = runtime.frameworkReport({
      projectKey: runtime.workspace.projects[0]!.projectKey, compareTo: 'master-af62886741',
    }).value!;
    expect(report.active.rules.find(rule => rule.id === 'linked-else')).toMatchObject({ state: 'unknown' });
    expect(report.active.observations.filter(row => row.rule === 'linked-else').map(row => row.state))
      .toEqual(['unknown', 'unknown']);
    expect(report.changes.filter(row => row.rule === 'linked-else')).toEqual([]);
    expect(report.unchanged.filter(row => row.rule === 'linked-else')).toEqual([]);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 60_000);

test('a simulated release can enable just the link flag without selecting the whole preview ABI', async () => {
  const runtime = await open(first + middle + last, false);
  try {
    const app = await runtime.openApp();
    const { compilerWorld, attributeClassification } = app.emission.templates.resources
      .find(row => row.compilation.definition.name === 'my-app')!.compilation;
    const simulated = '0.0.0-test.42';
    const packages = app.emission.framework.packages.map(row => ({ ...row, version: simulated }));
    const rules = frameworkRules('installed', packages, new Map([[simulated, { 'linked-else': true }]]));
    const attributes = attributeClassification.classifications;
    const outer = attributes.find(row => row.resource?.name === 'else')!;
    const branch = attributes.filter(row => row.ownerNode.productHandle === outer.ownerNode.productHandle);
    for (const [selection, expected] of [[rules, true], [compilerWorld.frameworkRules, undefined]] as const) {
      const reads = new TemplateCompilerReadView(runtime.workspace.store, TemplateCompilerWorldAuthority.fixed({
        ...compilerWorld,
        forContainerGeneration: compilerWorld.forContainerGeneration,
        frameworkRules: selection,
      }));
      expect(reads.world.compilerTarget).toBe('rc2');
      expect(templateControllerLinks(reads, branch, row => row)?.get(outer)).toBe(expected);
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 60_000);
