import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import {
  SemanticAppQueryKind, type SemanticTemplateCompletionResult, type SemanticTemplateDiagnosticsResult,
} from '../src/api/contracts.js';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { HydrateElementInstruction } from '../src/template/instruction-ir.js';
import { materializeSemanticAppTemplateCompilerHandoffs } from '../src/template/browser-template.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/recursive-custom-element-surfaces');
const view = path.join(workspaceRoot, 'src/tree-node.html');
const entry = path.join(workspaceRoot, 'src/main.ts');
const markup = [
  '<au-compose flush-mode="async" template="first"></au-compose>',
  '<au-compose flush-mode="bogus"></au-compose>',
  '<au-compose flush-mode.bind="nodeId" template="last"></au-compose>',
  '<au-compose flush-mode.attr="nodeId"></au-compose>',
  '<au-compose ></au-compose>',
  '<tree-node></tree-node>',
  '<tree-node if.bind="childId"></tree-node>',
  '<div as-element="tree-node"></div>',
  '<tree-node show.bind="childId"></tree-node>',
].join('');

// Synthetic metadata-only installation. Never present the local checkout's
// JavaScript as historical artifacts when changing the advertised release.
class Install extends NodeSemanticRuntimeProjectInputHost {
  version = '2.0.0-rc.0';
  compilerVersion?: string;
  override readFile(file: string): string | undefined {
    if (/[/\\](runtime-html|template-compiler)[/\\]dist[/\\].+\.[cm]?js$/u.test(file)) return undefined;
    const text = super.readFile(file);
    if (!text || path.basename(file) !== 'package.json') return text;
    const manifest = JSON.parse(text);
    if (manifest.name === '@aurelia/template-compiler') {
      return JSON.stringify({ ...manifest, version: this.compilerVersion ?? this.version });
    }
    return manifest.name === '@aurelia/runtime-html' ? JSON.stringify({ ...manifest, version: this.version }) : text;
  }
}

test.each(['implicit', 'inherited', 'dependency', 'registry'] as const)(
  'self registration is controller-local, after dependencies and before compilation: %s', async mode => {
    const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
    const file = path.join(root, 'src/app.html');
    const overlay = new MutableProjectSourceOverlay();
    overlay.write(path.join(root, 'src/main.ts'), `
      import { Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
      import { App, Other } from './app';
      new Aurelia().register(StandardConfiguration${mode === 'inherited' ? ', Other' : ''})
        .app({ host: document.body, component: App }).start();
    `);
    overlay.write(path.join(root, 'src/app.ts'), `
      import { customElement } from '@aurelia/runtime-html';
      import template from './app.html';
      @customElement({ name: 'rc-view', template: 'other' }) export class Other {}
      @customElement({ name: 'rc-view', aliases: ['alias-view'], template,
        dependencies: [${mode === 'dependency' ? 'Other' : ''}] })
      export class App {
        static seen = 0;
        open = ++App.seen === 1;
        ${mode === 'registry' ? 'static register() {}' : ''}
      }
    `);
    overlay.write(file, '<rc-view if.bind="open"></rc-view><alias-view if.bind="open"></alias-view>');
    const runtime = await createSemanticRuntime({ workspaceRoot: root,
      projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)) });
    try {
      runtime.frameworkSupport.selectBuildCompilerTarget('rc2');
      const app = await runtime.openApp({
        analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'app-aggregate',
        includeCompilerOccurrencePrecedents: true, includeAuthoringTemplates: false, telemetry: { inquiryProfile: 'aot' },
      });
      const { templates } = app.emission;
      const component = templates.resources.find(r => r.compilation.definition.target.localName === 'App')!.compilation;
      const self = component.definition.productHandle;
      const parent = app.emission.appWorld.compilerWorlds[0]!.resourceResolver;
      const local = component.compilerWorld.resourceResolver;
      const other = templates.resources.find(r => r.compilation.definition.target.localName === 'Other')?.compilation;
      if (mode === 'dependency' || mode === 'inherited') expect(other).toBeDefined();
      expect(parent.el('rc-view')?.definitionProductHandle).toBe(mode === 'inherited' ? other!.definition.productHandle : undefined);
      expect(parent.el('alias-view')).toBeNull();
      const visible = mode === 'implicit' || mode === 'inherited';
      expect(local.el('rc-view')?.definitionProductHandle).toBe(visible ? self :
        mode === 'dependency' ? other!.definition.productHandle : undefined);
      expect(local.el('alias-view')?.definitionProductHandle).toBe(visible ? self : undefined);
      const handoff = materializeSemanticAppTemplateCompilerHandoffs({ app, templateSourcePaths: [file] }).resources[0]!;
      if (mode === 'registry') {
        expect(handoff).toMatchObject({ state: 'open', value: null, reasons: [{ reasonKind: 'owner-registry-unverified' }] });
      } else {
        expect(handoff.state).toBe('exact');
        const elements = handoff.value!.definitions.flatMap(d => d.rows.flat().map(i => i.value)).filter(v => v.type === 0);
        expect(elements.map(element => element.res)).toEqual(visible ? ['rc-view', 'rc-view'] : ['rc-view']);
      }
    } finally { runtime.retireWorkspaceIncarnation(); }
  }, 90_000,
);

test('the installed AuCompose owns capture, lowering, observer setup and completion; only direct recursion can warn', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(view, markup);
  const host = new Install(overlay);
  const runtime = await createSemanticRuntime({
    workspaceRoot, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host),
  });
  async function check(enabled: boolean, warns = enabled) {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const projectKey = app.project.projectKey;
    const tree = app.emission.templates.resources.find(row => row.compilation.definition.name === 'tree-node')!;
    const instructions = tree.compilation.compiledTemplate.instructions.filter(
      (i): i is HydrateElementInstruction => i instanceof HydrateElementInstruction && i.elementName === 'au-compose',
    );
    expect(instructions.map(i => i.captureSyntaxProductHandles.length)).toEqual(enabled ? [0, 0, 0, 1, 0] : [1, 1, 1, 1, 0]);
    expect(instructions.map(i => i.bindableInstructionProductHandles.length)).toEqual(enabled ? [2, 1, 2, 0, 0] : [1, 0, 1, 0, 0]);
    const controllers = tree.runtimeAnalysis.runtimeRendering.controllers.filter(c => c.name === 'au-compose');
    expect(controllers.length).toBeGreaterThan(0);
    expect(controllers.every(c => (c.readObserverSetup('flushMode') != null) === enabled)).toBe(true);
    const contexts = tree.runtimeAnalysis.runtimeComposition.contexts;
    expect(contexts.some(context => context.flushMode === 'async')).toBe(enabled);
    const offset = markup.indexOf('<au-compose >') + '<au-compose '.length;
    const list = app.ask({
      kind: SemanticAppQueryKind.TemplateCompletions, cursor: { filePath: view, offset, line: 0, character: offset },
      page: { size: 100 },
    }).value as SemanticTemplateCompletionResult;
    expect(list.candidates.some(item => item.name === 'scope-behavior')).toBe(true);
    expect(list.candidates.some(item => item.name === 'flush-mode')).toBe(enabled);
    const errors = () => (app.ask({
      kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath: view }, page: { size: 50 },
    }).value as SemanticTemplateDiagnosticsResult).rows.filter(row => row.frameworkErrorCode === 'AUR0809');
    expect(errors()).toHaveLength(enabled ? 1 : 0);

    const answer = runtime.frameworkReport({ projectKey, compareTo: enabled ? '2.0.0-rc.0' : '2.0.0-rc.1' });
    const { active, changes } = answer.value;
    const flush = active.observations.filter(row => row.rule === 'compose-flush-mode');
    expect(flush.map(row => row.value)).toEqual(enabled ? ['bindable', 'AUR0809', 'bindable', 'captured'] : Array(4).fill('captured'));
    expect(answer.value.unchanged.filter(row => row.rule === 'compose-flush-mode')
      .map(row => markup.slice(row.start, row.end))).toEqual(['flush-mode.attr']);
    const self = active.observations.filter(row => row.rule === 'self-reference-warning');
    // show.bind is not a guard. A template controller such as if.bind creates a nested definition instead.
    expect(self.map(row => row.start)).toEqual([
      markup.indexOf('<tree-node>') + 1,
      markup.indexOf('"tree-node"') + 1,
      markup.indexOf('<tree-node show') + 1,
    ]);
    expect(self.map(row => row.value)).toEqual(Array(3).fill(warns ? 'development-warning' : 'no-warning'));
    const sites = changes.filter(row => row.rule === 'self-reference-warning' || row.rule === 'compose-flush-mode');
    expect(sites).toHaveLength(warns === enabled ? 6 : 3);
    expect(sites.every(site => site.kind === 'changed')).toBe(true);
    expect(app.isCurrent()).toBe(true);
    expect(errors()).toHaveLength(enabled ? 1 : 0);
  }
  try {
    await check(false);
    host.compilerVersion = '2.0.0-rc.1';
    await check(false, true); // Changing only the compiler doesn't change AuCompose.
    host.version = '2.0.0-rc.1';
    await check(true);
    host.version = '2.0.0-rc.0';
    host.compilerVersion = undefined;
    await check(false);
    host.version = '0.0.0-local';
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const answer = runtime.frameworkReport({ projectKey: app.project.projectKey, compareTo: '2.0.0-rc.1' });
    const sites = answer.value.active.observations.filter(row => row.rule === 'compose-flush-mode');
    expect(sites.map(row => row.state)).toEqual(Array(4).fill('unknown'));
    expect(answer.value.changes.some(row => row.rule === 'compose-flush-mode')).toBe(false);
    const diagnostics = app.ask({
      kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath: view }, page: { size: 50 },
    }).value as SemanticTemplateDiagnosticsResult;
    expect(diagnostics.rows.some(row => row.frameworkErrorCode === 'AUR0809')).toBe(false);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('the removed define declaration affects actual view-model type lookups, not methods with that spelling', async () => {
  const script = readFileSync(entry, 'utf8') + `
    import type { ICustomElementViewModel as VM } from '@aurelia/runtime-html';
    export type FormerHook = VM['define'];
    export function use(vm: VM) { return [vm.define, vm["define"]]; }
    export class Other { define() {} }
    export type Ordinary = Other['define'];
    new Other().define();
  `;
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(entry, script);
  const runtime = await createSemanticRuntime({
    workspaceRoot, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const answer = runtime.frameworkReport({ projectKey: runtime.workspace.projects[0]!.projectKey, compareTo: '2.0.0-rc.1' });
    const sites = assessFrameworkMigration(answer).rows.filter(row => row.rule === 'element-define-types');
    expect(sites.map(row => script.slice(row.source?.start, row.source?.end))).toEqual(["'define'", 'define', '"define"']);
    expect(sites.every(row => row.status === 'changed' && row.before?.includes('no longer') && row.after?.includes('optional'))).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); }
});

test('a local au-compose retains its own flushMode property and setter contract on either side', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const file = path.join(workspaceRoot, 'src/app.html');
  overlay.write(path.join(workspaceRoot, 'src/app.ts'), [
    "import { customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    "@customElement({ name: 'au-compose', bindables: ['flushMode'], template: '<p>user resource</p>' })",
    'class AuCompose { flushMode = "user-defined"; }',
    "@customElement({ name: 'recursive-custom-element-app', template, dependencies: [AuCompose] })",
    'export class RecursiveCustomElementApp {}',
  ].join('\n'));
  overlay.write(file, '<au-compose flush-mode="user-defined"></au-compose>');
  const runtime = await createSemanticRuntime({
    workspaceRoot, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new Install(overlay)),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const root = app.emission.templates.resources.find(row => row.compilation.definition.name === 'recursive-custom-element-app')!;
    const instructions = root.compilation.compiledTemplate.instructions;
    expect(instructions.find(i => i instanceof HydrateElementInstruction)).toMatchObject({
      elementName: 'au-compose', bindableInstructionProductHandles: [expect.any(String)], captureSyntaxProductHandles: [],
    });
    const diagnostics = app.ask({
      kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath: file }, page: { size: 50 },
    }).value as SemanticTemplateDiagnosticsResult;
    expect(diagnostics.rows.some(row => row.frameworkErrorCode === 'AUR0809')).toBe(false);
    const answer = runtime.frameworkReport({ projectKey: app.project.projectKey, compareTo: '2.0.0-rc.2' });
    for (const selection of [answer.value.active, answer.value.proposed!]) {
      expect(selection.observations.some(row => row.rule === 'compose-flush-mode')).toBe(false);
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
});
