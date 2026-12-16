import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import type { SemanticAppDiagnosticsResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import {
  TemplateResourceScopeBlockedLookup, TemplateResourceScopeLane, TemplateResourceScopeResolution,
} from '../src/template/compiler-world.js';
import {
  HydrateAttributeInstruction, PropertyBindingInstruction, SpreadElementPropBindingInstruction,
} from '../src/template/instruction-ir.js';
import { resourceLocalRuntimeSpreadCompilations } from '../src/template/runtime-resource-ownership.js';
import { withAuthoringRootDefaults } from '../src/template/template-authoring-world.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

async function library(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), 'sr-authoring-spread-'));
  roots.push(root);
  const write = (file: string, value: string) => writeFileSync(path.join(root, 'src', file), value);
  mkdirSync(path.join(root, 'src'));
  for (const [file, text] of Object.entries(files)) write(file, text);
  writeFileSync(path.join(root, 'vite.config.ts'), 'import au from "@aurelia/vite-plugin"; export default { plugins: [au()] };');
  const dependency = path.resolve(import.meta.dirname, '../node_modules/@aurelia').replaceAll('\\', '/');
  writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], strict: true, skipLibCheck: true,
    paths: { '@aurelia/*': [dependency + '/*/dist/types/index.d.ts'] },
  }, include: ['src'] }));
  const projectKey = 'library';
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projects: [{ rootDir: root, projectKey }] });
  async function inspect(name: string) {
    const app = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
    const templates = app.emission.templates;
    expect(templates.resources).toHaveLength(0);
    const resource = templates.authoringResources.find(item => item.compilation.definition.name === name)!;
    const rootWorld = templates.cohortPlan.authoringCompilerWorld!;
    expect(resource.compilation.analysisContextProductHandle).toBe(rootWorld.world.productHandle);
    const answer = app.ask({ kind: 'app-diagnostics', diagnosticProjection: 'type-projection', page: { size: 50 } });
    const errors = (answer.value as SemanticAppDiagnosticsResult).rows.filter(row => row.frameworkErrorCode === 'AUR0713');
    return {
      errors, rootWorld, runtimeAnalysis: resource.runtimeAnalysis,
      transfers: resourceLocalRuntimeSpreadCompilations(resource),
      receipt: semanticRuntimeAnalysisReceiptFor(answer)!,
    };
  }
  return { write, inspect, dispose: () => runtime.retireWorkspaceIncarnation() };
}

test('standalone transfer lowers the captured binding in the receiver and still rejects an unknown command', async () => {
  const markup = '<import from="./field-shell"></import><field-shell type="email" value.bind="email" show.bind="email"></field-shell>';
  const project = await library({
    'profile-contact.ts': 'export class ProfileContact { email = ""; }',
    'profile-contact.html': markup,
    'field-shell.ts': [
      'import { customElement } from "@aurelia/runtime-html";',
      '@customElement({ name: "field-shell", capture: true, template: "<input ...$attrs>" })',
      'export class FieldShell {}',
    ].join('\n'),
  });
  const inspect = () => project.inspect('profile-contact');
  try {
    const compiled = await inspect();
    expect(compiled.errors).toEqual([]);
    expect(compiled.transfers).toMatchObject([{ state: 'compiled', origin: { kind: 'template' } }]);
    const created = compiled.runtimeAnalysis.runtimeRendering.dynamicInstructions;
    const command = compiled.rootWorld.bindingCommandResolver.get('bind')!;
    const value = created.find(row => row instanceof PropertyBindingInstruction && row.attribute.rawName === 'value.bind');
    expect(value).toBeInstanceOf(PropertyBindingInstruction);
    expect(value).toMatchObject({ bindingMode: 'two-way', targetProperty: 'value', command: { productHandle: command.productHandle } });
    // The JIT hydrates Show before ordinary property bindings. A plain input.show
    // property would silently lose the behavior despite a successful command.
    const show = created.find(row => row instanceof HydrateAttributeInstruction && row.resourceName === 'show');
    expect(show).toBeDefined();
    expect(compiled.transfers[0]!.rootInstructionProductHandles[0]).toBe(show!.productHandle);
    // Keep the authored binding unchanged through a fresh generation.
    project.write('profile-contact.ts', 'export class ProfileContact { email = "test"; }');
    const carried = await inspect();
    expect(carried.errors).toEqual([]);
    expect(carried.transfers).toMatchObject([{ state: 'compiled' }]);

    const bad = markup.replace('value.bind', 'value.mistake');
    project.write('profile-contact.html', bad);
    expect(carried.receipt.isCurrent()).toBe(false);
    const negative = await inspect();
    expect(negative.errors.map(row => bad.slice(row.source!.start!, row.source!.end!))).toEqual(['mistake']);
    project.write('profile-contact.html', markup);
    const restored = await inspect();
    expect(restored.errors).toEqual([]);
    expect(restored.transfers).toMatchObject([{ state: 'compiled' }]);
  } finally { project.dispose(); }
}, 60_000);

test('a receiver-local custom attribute overrides the authoring default, not its binding command', async () => {
  const project = await library({
    'profile-contact.ts': 'export class ProfileContact { visible = true; }',
    'profile-contact.html': '<import from="./field-shell"></import><field-shell show.bind="visible"></field-shell>',
    'field-shell.ts': [
      'import { bindable, customAttribute, customElement } from "@aurelia/runtime-html";',
      '@customAttribute({ name: "own-show", aliases: ["show"], defaultProperty: "enabled" })',
      'export class OwnShow { @bindable enabled = false; }',
      '@customElement({ name: "field-shell", dependencies: [OwnShow], capture: true, template: "<input ...$attrs>" })',
      'export class FieldShell {}',
    ].join('\n'),
  });
  try {
    const { transfers, errors, runtimeAnalysis, rootWorld } = await project.inspect('profile-contact');
    expect(errors).toEqual([]);
    expect(transfers).toMatchObject([{ state: 'compiled' }]);
    const created = runtimeAnalysis.runtimeRendering.dynamicInstructions;
    const show = created.find(row => row instanceof HydrateAttributeInstruction);
    expect(show).toMatchObject({ resourceName: 'own-show', resourceAlias: 'show' });
    expect(created.find(row => row instanceof PropertyBindingInstruction))
      .toMatchObject({ targetProperty: 'enabled', command: { productHandle: rootWorld.bindingCommandResolver.get('bind')!.productHandle } });

    // An occupied but unreadable leaf key is not a request for the root default.
    const showDefault = rootWorld.resourceScope.lookups.find(row => row.winner.name === 'show')!;
    const blocked = new TemplateResourceScopeBlockedLookup(showDefault.lookupKey, TemplateResourceScopeLane.Local, null);
    const scope = withAuthoringRootDefaults(new TemplateResourceScopeResolution([], [], [], [blocked]), [showDefault]);
    expect(scope).toMatchObject({ resources: [], lookups: [], blockedLookups: [blocked] });
  } finally { project.dispose(); }
}, 60_000);

test('standalone au-compose compiles captured bindables without treating the whole library as registered', async () => {
  const project = await library({
    'dashboard.ts': [
      'import { SummaryWidget } from "./widgets";',
      'export class Dashboard { widget = SummaryWidget; title = "Status"; rows = ["ready"]; }',
    ].join('\n'),
    'dashboard.html': '<au-compose component.bind="widget" title.bind="title" items.bind="rows" ambient.bind="title"></au-compose>',
    'widgets.ts': [
      'import { bindable, customAttribute, customElement } from "@aurelia/runtime-html";',
      '@customElement({ name: "summary-widget", template: "<h2>${title}</h2>" })',
      'export class SummaryWidget { @bindable title = ""; @bindable items: string[] = []; }',
      '@customAttribute("ambient") export class Ambient { @bindable value = ""; }',
    ].join('\n'),
  });
  try {
    const { transfers, errors, rootWorld, runtimeAnalysis } = await project.inspect('dashboard');
    expect(errors).toEqual([]);
    expect(transfers).toMatchObject([{ state: 'compiled', origin: { kind: 'composition-host' } }]);
    const origin = transfers[0]!.origin;
    if (origin.kind !== 'composition-host') throw new Error('Expected the composed host.');
    expect(rootWorld.resourceResolver.attr('ambient')).not.toBeNull();
    expect(origin.resourceScope.resources.some(row => row.name === 'ambient')).toBe(false);
    const created = runtimeAnalysis.runtimeComposition.spreads.instructions;
    const wrapped = created.filter(row => row instanceof SpreadElementPropBindingInstruction);
    expect(wrapped.map(row => created.find(inner => inner.productHandle === row.instructionProductHandle)))
      .toMatchObject([{ targetProperty: 'title' }, { targetProperty: 'items' }]);
    expect(created.some(row => row instanceof PropertyBindingInstruction && row.targetProperty === 'ambient')).toBe(true);
    expect(created.some(row => row instanceof HydrateAttributeInstruction)).toBe(false);
  } finally { project.dispose(); }
}, 60_000);
