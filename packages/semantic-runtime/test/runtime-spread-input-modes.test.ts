import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { materializeSemanticAppTemplateCompilerHandoffs } from '../src/template/browser-template.js';
import { PropertyBindingInstruction, TemplateBindingMode } from '../src/template/instruction-ir.js';
import { TemplateCompilerFrameworkInstructionType as Instruction } from '../src/template/template-instruction-runtime-value.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

test('receiver-only input type edits update ordinary and composed default modes without changing explicit modes', async () => {
  const root = fileURLToPath(new URL('../../aot-assurance/fixtures/composition-forwarding', import.meta.url));
  const shellFile = path.join(root, 'src/input-shell.ts');
  const shell = readFileSync(shellFile, 'utf8');
  const modelFile = path.join(root, 'src/name-editor.ts');
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(modelFile, readFileSync(modelFile, 'utf8').replace("message = 'alpha'", "enabled = false; message = 'alpha'"));
  overlay.write(path.join(root, 'src/name-editor.html'), [
    '<au-compose component="input-shell" value.bind="message" checked.bind="enabled"></au-compose>',
    '<input-shell value.bind="message" checked.bind="enabled"></input-shell>',
    '<input-shell value.two-way="message" checked.to-view="enabled"></input-shell>',
  ].join('\n'));
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectDiscovery: 'single-root', projectInputAuthority: authority, storeKey: 'spread:input-modes',
  });
  try {
    for (const type of ['checkbox', 'RADIO', 'text', 'checkbox']) {
      overlay.write(shellFile, shell.replace('<input ...$attrs>', () => `<input type="${type}" ...$attrs>`));
      authority.advance();
      const app = await runtime.openApp({
        analysisDepth: 'binding-observation', includeAuthoringTemplates: false,
        includeCompilerOccurrencePrecedents: true, telemetry: { inquiryProfile: 'aot' },
      });
      const analysis = app.emission.templates.resources.find(row => row.compilation.definition.name === 'name-editor')!.runtimeAnalysis;
      const defaults = type === 'text' ? [TemplateBindingMode.TwoWay, TemplateBindingMode.ToView]
        : [TemplateBindingMode.ToView, TemplateBindingMode.TwoWay];
      expect(analysis.runtimeRendering.dynamicInstructions.filter(item => item instanceof PropertyBindingInstruction)
        .map(item => item.bindingMode)).toEqual([...defaults, TemplateBindingMode.TwoWay, TemplateBindingMode.ToView]);
      expect(analysis.runtimeComposition.spreads.instructions.filter(item => item instanceof PropertyBindingInstruction)
        .map(item => item.bindingMode)).toEqual(defaults);
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
      const owner = batch.resources.find(row => row.resourceName === 'name-editor')!.value!;
      expect(owner.spreadClosure.state).toBe('exact');
      const cases = owner.definitions.flatMap(definition => definition.rows.flat().flatMap(({ value }) =>
        value.type === Instruction.HydrateElement ? value.spreadPlan?.cases ?? [] : []));
      const wire = cases.filter(row => row.target.localName === 'input').map(row =>
        row.instructions.flatMap(instruction => instruction.type === Instruction.PropertyBinding
          ? [[instruction.to, instruction.mode]] : []));
      const expected = type === 'text' ? [['value', 6], ['checked', 2]] : [['value', 2], ['checked', 6]];
      expect(wire).toEqual([expected, expected, [['value', 6], ['checked', 2]]]);
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);
