import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticTemplateCompilationResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { capturedAttributeSyntaxForDynamicInstruction } from '../src/template/runtime-resource-ownership.js';

test('summaries and operation rows count captured instructions under their author, not each rendering host', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/template-spread-capture-semantics');
  const runtime = await createSemanticRuntime({ workspaceRoot });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const summary = app.summary().value;
    const topology = app.appTopology().value;
    const compilations = app.ask({ kind: 'template-compilations', page: { size: 100 } }).value as SemanticTemplateCompilationResult;
    const operations = app.targetOperations({ size: 100 }, 'handles').value.rows;
    let total = 0;
    for (const resource of app.emission.templates.resources) {
      const { compilation, runtimeAnalysis } = resource;
      const name = compilation.definition.name;
      const rendering = runtimeAnalysis.runtimeRendering;
      // Independent direction: start with each authored instruction and follow its rendered contexts.
      const captured = [...rendering.dynamicInstructions, ...runtimeAnalysis.runtimeComposition.spreads.instructions]
        .filter(instruction => capturedAttributeSyntaxForDynamicInstruction(resource, instruction) != null);
      const bindings = [...compilation.compiledTemplate.instructions, ...captured]
        .flatMap(instruction => rendering.readBindingsForInstruction(instruction.productHandle));
      if (name === 'template-spread-capture-semantics-app') {
        expect(captured.length).toBeGreaterThan(0);
        expect(bindings.length).toBeGreaterThan(0);
        expect(rendering.bindings.length).toBeGreaterThan(bindings.length);
      }
      const rows = operations.filter(row => row.definitionName === name);
      const bound = rows.filter(row => row.handles?.bindingProductHandle != null);
      const owners = new Set(bindings.map(binding => binding.productHandle));
      for (const row of bound) expect(owners.has(row.handles!.bindingProductHandle!)).toBe(true);
      const expected = {
        runtimeBindings: bindings.length,
        runtimeTargetOperations: rows.length,
        runtimeBindingTargetOperations: bound.length,
        runtimeRendererTargetOperations: rows.length - bound.length,
      };
      expect(compilations.rows.find(row => row.definitionName === name)).toMatchObject(expected);
      expect(topology.components.find(component => component.elementName === name)?.template).toMatchObject(expected);
      total += bindings.length;
    }
    expect(summary.runtimeBindings).toBe(total);
    expect(summary.runtimeTargetOperations).toBe(operations.length);
    expect(summary.runtimeRendererTargetOperations).toBeGreaterThan(0);
    expect(summary.runtimeBindingTargetOperations).toBeGreaterThan(0);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 45_000);
