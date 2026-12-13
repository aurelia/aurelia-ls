import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  RuntimeRegistrationRequirementReasonKind,
  RuntimeRegistrationRequirementSelectionKind,
} from '../src/template/browser-template.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../../aot-assurance/fixtures/ce-composition');
const main = path.join(root, 'src/main.ts');

/** Leave the same two-resource composition intact and vary only a caller outside the templates. */
async function requirements(extra: string) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(main, readFileSync(main, 'utf8') + '\n' + extra);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectDiscovery: 'single-root',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const app = await runtime.openApp({
      analysisDepth: 'binding-observation', includeAuthoringTemplates: false,
      includeCompilerOccurrencePrecedents: true, telemetry: { inquiryProfile: 'aot' },
    });
    const { runtimeRegistrationRequirements: result } = materializeSemanticAppTemplateCompilerHandoffs({ app });
    expect(result.renderers.selectionKind).toBe(RuntimeRegistrationRequirementSelectionKind.ExactLeaves);
    expect(result.eventModifier.selectionKind).toBe(RuntimeRegistrationRequirementSelectionKind.ExactLeaves);
    return result.resources;
  } finally { runtime.retireWorkspaceIncarnation(); }
}

async function programmaticUses(extra: string) {
  const resources = await requirements(extra);
  expect(resources.selectionKind).toBe(RuntimeRegistrationRequirementSelectionKind.ConservativeGroup);
  return resources.reasons.map(reason => {
    expect(reason.reasonKind).toBe(RuntimeRegistrationRequirementReasonKind.ProgrammaticRuntimeRegistrationUse);
    return reason.stableKeys.slice(1).join(':');
  }).sort();
}

test('preserves public behavior and converter lookups through imports, aliases and namespace members', async () => {
  const uses = await programmaticUses(`
    import { BindingBehavior as Behavior } from '@aurelia/runtime-html';
    import * as html from '@aurelia/runtime-html';
    const converters = html.ValueConverter;
    Behavior.get(aurelia.container, 'oneTime');
    html.BindingBehavior.get(aurelia.container, 'oneTime');
    const method = 'get';
    converters[method](aurelia.container, 'sanitize');
    html.ValueConverter.find(aurelia.container, 'sanitize');
  `);
  expect(uses).toEqual(['BindingBehavior:resource-get', 'ValueConverter:resource-find', 'ValueConverter:resource-get']);
}, 45_000);

test.each([
  "aurelia.container.find('binding-behavior', 'oneTime');",
  "const kind = 'value-converter'; const locator = aurelia.container; locator['find'](kind, 'sanitize');",
  "aurelia.container.find('au:resource:custom-attribute:show');",
  "function inspect(c: typeof aurelia.container | null) { return c?.find('binding-behavior', 'oneTime'); }",
  "function inspect(kind: string, name: string) { return aurelia.container.find(kind, name); }",
])('preserves container lookup: %s', async source => {
  expect(await programmaticUses(source)).toEqual(['find:container-resource-find']);
}, 45_000);

test('recognizes wrapped resource keys and binding evaluator demand, including teardown', async () => {
  const uses = await programmaticUses(`
    import { resource, type Scope } from 'aurelia';
    import type { PropertyBinding } from '@aurelia/runtime-html';
    aurelia.container.get(resource('au:resource:binding-behavior:oneTime'));
    function inspect(binding: PropertyBinding, scope: Scope) {
      binding.bindBehavior?.('oneTime', scope, []);
      binding.unbindBehavior?.('oneTime', scope);
      binding.bindConverter?.('sanitize');
      binding.useConverter?.('sanitize', 'toView', 'text', []);
      binding.unbindConverter?.('sanitize');
    }
  `);
  expect(uses).toEqual([
    'bindBehavior:binding-resource-lookup', 'bindConverter:binding-resource-lookup',
    'get:container-resource-key-use', 'unbindBehavior:binding-resource-lookup',
    'unbindConverter:binding-resource-lookup', 'useConverter:binding-resource-lookup',
  ]);
}, 45_000);

test('keeps composition narrow for unrelated methods, non-resource keys and local namesakes', async () => {
  const result = await requirements(`
    import { BindingBehavior } from '@aurelia/runtime-html';
    const ValueConverter = {
      get(...args: unknown[]) { return args; },
      find(...args: unknown[]) { return args; },
      useConverter(name: string) { return name; },
    };
    ValueConverter.get(aurelia.container, 'sanitize');
    ValueConverter.find(BindingBehavior, 'oneTime');
    ValueConverter.find('binding-behavior', 'oneTime');
    ValueConverter.useConverter('sanitize');
    new Map().get('au:resource:custom-attribute:show');
    aurelia.container.find('ordinary-key');
    aurelia.container.find('plugin-kind', 'oneTime');
    aurelia.container.has('ordinary-key', true);
  `);
  expect(result.selectionKind).toBe(RuntimeRegistrationRequirementSelectionKind.ExactLeaves);
  expect(result.leaves.map(leaf => leaf.exportName)).toEqual(['AuCompose', 'AuSlot']);
}, 45_000);
