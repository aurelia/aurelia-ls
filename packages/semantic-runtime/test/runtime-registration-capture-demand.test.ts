import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  RuntimeRegistrationRequirementReasonKind,
  RuntimeRegistrationRequirementSelectionKind,
} from '../src/template/browser-template.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = fileURLToPath(new URL('../../aot-assurance/fixtures/ce-composition', import.meta.url));
const app = path.join(root, 'src/ce-composition-app.ts');
const main = path.join(root, 'src/main.ts');

// The method receivers deliberately have no checker identity as framework services. The reached resource,
// not the occurrence of a method name in unrelated application code, must carry the retention pressure.
const once = `
@bindingBehavior('once')
class Delegate {
  bind(scope: any, binding: any) { binding.bindBehavior('oneTime', scope, []); }
  unbind(scope: any, binding: any) { binding.unbindBehavior('oneTime', scope); }
}`;

const unbindOnly = `
@bindingBehavior('once')
class Delegate {
  bind() {}
  unbind(scope: any, binding: any) { binding.unbindBehavior('oneTime', scope); }
}`;

function converter(context: string): string {
  return `
@valueConverter({ name: 'delegate', aliases: ['wrapped'] })
class Delegate {
  ${context}
  toView(value: string, caller?: any) {
    return caller == null ? value : caller.binding.useConverter('sanitize', 'toView', value, []);
  }
}`;
}

test.each([
  ['transfer', 'message & once', once, 'once'],
  ['transfer', 'message & once', unbindOnly, 'once'],
  ['transfer', 'message & once', "@bindingBehavior('once') class Delegate { bind() {} }", null],
  ['composition', 'message & once', "@bindingBehavior('once') class Delegate { bind(scope: any, b: any, arg = b.bindBehavior('oneTime', scope, [])) {} }", 'once'],
  ['transfer', 'message | wrapped', converter('readonly withContext = true;'), 'wrapped'],
  ['composition', 'message | wrapped', converter('readonly withContext = true;'), 'wrapped'],
  ['composition', 'message | wrapped', converter('withContext: boolean = true;'), 'wrapped'],
  ['transfer', 'message | wrapped', converter('readonly withContext = false;'), null],
  ['transfer', 'message | wrapped', converter(''), null],
  ['composition', 'message | wrapped', converter(''), null],
] as const)('bounds %s resource demand for %s (case %#)', async (mode, expression, declaration, opaqueName) => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(main, readFileSync(main, 'utf8')
    .replace('import { Aurelia', "import { Registration } from 'aurelia';\nimport { bindingBehavior, valueConverter, ISanitizer, Aurelia")
    .replace('const aurelia =', `${declaration}\nconst aurelia =`)
    .replace('register(StandardConfiguration)', [
      'register(StandardConfiguration, Delegate,',
      "Registration.instance(ISanitizer, { sanitize(value: string) { return 'root:' + value; } }))",
    ].join(' ')));
  let appSource = readFileSync(app, 'utf8')
    .replace('@customElement({', [
      `@customElement({ name: 'forward-card', capture: true, template: '<span ...$attrs></span>' })`,
      'class ForwardCard {}',
      '@customElement({',
    ].join('\n'))
    .replace('dependencies: [ChartWidget', 'dependencies: [ForwardCard, ChartWidget');
  if (declaration === unbindOnly) {
    // The declaring-scope namesake is a no-op. ForwardCard must still select the root behavior.
    appSource = appSource.replace('import { customElement }', 'import { bindingBehavior, customElement }')
      .replace('@customElement({', "@bindingBehavior('once') class LocalOnce { bind() {} }\n@customElement({")
      .replace('dependencies: [ForwardCard', 'dependencies: [LocalOnce, ForwardCard');
  }
  overlay.write(app, appSource);
  // Keep the neighboring composition (and thus the deeper inquiry) constant for ordinary transfers.
  overlay.write(path.join(root, 'src/ce-composition-app.html'), [
    `<forward-card title.bind="${mode === 'transfer' ? expression : 'message'}"></forward-card>`,
    `<au-compose component="chart-widget" message.bind="${mode === 'composition' ? expression : 'message'}"></au-compose>`,
  ].join('\n'));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectDiscovery: 'single-root', storeKey: 'registration:capture-demand',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const current = await runtime.openApp({
      analysisDepth: 'binding-observation', includeAuthoringTemplates: false,
      includeCompilerOccurrencePrecedents: true, telemetry: { inquiryProfile: 'aot' },
    });
    const source = current.emission.templates.resources.find(row => row.compilation.definition.name === 'ce-composition-app')!;
    expect(source.runtimeAnalysis.runtimeRendering.dynamicExpressionParses.length).toBeGreaterThan(0);
    expect(source.runtimeAnalysis.runtimeComposition.spreads.expressionParses.length).toBeGreaterThan(0);
    if (declaration === unbindOnly) {
      const selected = source.runtimeAnalysis.expressionResourcePlan.entries.find(entry => entry.resource?.name === 'once');
      const actual = current.emission.resources.readDefinitions().find(definition => definition.productHandle === selected?.resource?.definitionProductHandle);
      expect(actual?.target.localName).toBe('Delegate');
    }
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app: current });
    expect(batch.resources.every(row => row.value?.spreadClosure.state === 'exact')).toBe(true);
    const { resources, renderers } = batch.runtimeRegistrationRequirements;
    expect(renderers.selectionKind).toBe(RuntimeRegistrationRequirementSelectionKind.ExactLeaves);
    if (opaqueName == null) {
      expect(resources.reasons).toEqual([]);
      expect(resources.leaves.map(leaf => leaf.exportName)).toEqual(['AuCompose', 'AuSlot']);
    } else {
      expect(resources.selectionKind).toBe(RuntimeRegistrationRequirementSelectionKind.ConservativeGroup);
      expect(resources.reasons).toContainEqual(expect.objectContaining({
        reasonKind: RuntimeRegistrationRequirementReasonKind.ResourceReferenceOpen,
        stableKeys: expect.arrayContaining([opaqueName]),
        summary: expect.stringContaining(opaqueName === 'once' ? 'unbind' : 'withContext'),
      }));
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 30_000);
