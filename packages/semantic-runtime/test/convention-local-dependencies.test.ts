import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  type TemplateCompilerCompiledHandoffDefinition,
  TemplateCompilerFrameworkInstructionType,
} from '../src/template/browser-template.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = fileURLToPath(new URL('../fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url));
const file = path.join(root, 'src/my-app.html');

function conventionTransformAdmissions(exportedClassesOnly: boolean) {
  return [{
    providerModuleSpecifier: '@aurelia-ls/aot-vite',
    patternResolutionBase: root,
    include: ['src/**/*.{ts,html}'],
    exclude: [],
    exportedClassesOnly,
  }];
}

function selectedAttributes(definition: TemplateCompilerCompiledHandoffDefinition) {
  return definition.rows.flatMap(row => row.flatMap(({ value }) =>
    value.type === TemplateCompilerFrameworkInstructionType.HydrateAttribute ? [value.res] : []
  ));
}

test('explicit dependencies cannot grant convention metadata to private classes skipped by the transform', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.remove(file);
  overlay.write(path.join(root, 'src/my-app.ts'), [
    'import { customAttribute, customElement } from "aurelia";',
    'class StampCustomAttribute {}',
    '@customAttribute("marked") class Marked {}',
    'class Owned { static $au = { type: "custom-attribute", name: "owned" }; }',
    '@customElement({ name: "my-app", template: "<p stamp marked owned></p>", dependencies: [StampCustomAttribute, Marked, Owned] })',
    'export class MyApp {}',
  ].join('\n'));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    for (const exportedClassesOnly of [false, true]) {
      const app = await runtime.openApp({
        analysisDepth: 'binding-observation',
        telemetry: { inquiryProfile: 'aot' },
        conventionTransformAdmissions: conventionTransformAdmissions(exportedClassesOnly),
      });
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
      const resource = batch.resources.find(row => row.resourceName === 'my-app')!;
      expect(resource.state, JSON.stringify(resource.reasons)).toBe('exact');
      const selected = selectedAttributes(resource.value!.definitions[0]!);
      expect(selected).toEqual(exportedClassesOnly ? ['marked', 'owned'] : ['stamp', 'marked', 'owned']);
      expect(app.emission.resources.definitionSelections.some(row =>
        'name' in row.definition && row.definition.name === 'stamp'
      )).toBe(!exportedClassesOnly);
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 60_000);

test('conventions select ordered in-file dependencies scoped to the paired element and current transform', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(path.join(root, 'src/my-app.ts'), [
    'import { customAttribute, customAttribute as alias, alias as markNames } from "aurelia";',
    'class PrivateCustomAttribute {}',
    'export class MyApp { message = "ok"; }',
    'export class StampCustomAttribute { static $au = { type: "custom-attribute", name: "stamp" }; }',
    '@alias("seal") export class SealCustomAttribute {}',
    '@alias("other") export class InkCustomAttribute {}',
    'export class WaxCustomAttribute { static $au = { type: "custom-attribute", name: "different" }; }',
    'export class Plain { static $au = { type: "custom-attribute", name: "plain" }; }',
    'class SwatchCustomAttribute {}',
    'export { SwatchCustomAttribute as Colour };',
    'class ToneCustomAttribute {}',
    'export default ToneCustomAttribute;',
    '@markNames("brand") @customAttribute("direct") export class Mark {}',
    '@alias("indirect") export class Aliased {}',
    'export class Unrelated { static $au = { type: "custom-element", name: "unrelated", template: "<p stamp></p>" }; }',
  ].join('\n'));
  overlay.write(file, '<p private stamp seal ink other wax different plain swatch tone direct indirect>${message}</p><p brand></p>');
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const read = async (exportedClassesOnly: boolean) => {
      const app = await runtime.openApp({
        analysisDepth: 'binding-observation',
        telemetry: { inquiryProfile: 'aot' },
        conventionTransformAdmissions: conventionTransformAdmissions(exportedClassesOnly),
      });
      const unrelated = app.emission.resources.definitionSelections.find(row =>
        'name' in row.definition && row.definition.name === 'unrelated'
      );
      expect(unrelated?.definition).toMatchObject({ dependencies: [] });
      for (const [effective, authored] of [['wax', 'different'], ['ink', 'other']] as const) {
        const selected = app.emission.resources.definitionSelections.find(row =>
          'name' in row.definition && row.definition.name === effective
        );
        expect(selected?.supersededDefinitions).toMatchObject([{ name: authored }]);
      }
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app, templateSourcePaths: [file] });
      const resource = batch.resources.find(row => row.resourceName === 'my-app')!;
      expect(resource.state, JSON.stringify(resource.reasons)).toBe('exact');
      const definition = resource.value!.definitions[0]!;
      const local = definition.header.dependencies.map(dep => {
        expect(dep.identityHandle).not.toBeNull();
        expect(dep.moduleKey).toBe(resource.value!.address.sourceAttachment?.owningModuleKey);
        return dep.localName;
      });
      return { local, selected: selectedAttributes(definition) };
    };
    const published = {
      local: ['PrivateCustomAttribute', 'StampCustomAttribute', 'SealCustomAttribute', 'InkCustomAttribute',
        'WaxCustomAttribute', 'SwatchCustomAttribute', 'ToneCustomAttribute', 'Mark'],
      selected: ['private', 'stamp', 'seal', 'ink', 'wax', 'swatch', 'tone', 'direct', 'direct'],
    };
    expect(await read(false)).toEqual(published);
    expect(await read(true)).toEqual({ local: published.local.slice(1), selected: published.selected.slice(1) });
    expect(await read(false)).toEqual(published);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 60_000);
