import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, vi } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import {
  materializeSemanticAppTemplateCompilerHandoffs,
  RuntimeRegistrationRequirementReasonKind,
} from '../src/template/browser-template.js';
import { TemplateCompilerFrameworkInstructionType as Instruction } from '../src/template/template-instruction-runtime-value.js';
import * as spreadHandoff from '../src/template/runtime-spread-compilation-handoff.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = fileURLToPath(new URL('../../aot-assurance/fixtures/ce-composition', import.meta.url));
const template = path.join(root, 'src/ce-composition-app.html');
const viewModel = path.join(root, 'src/ce-composition-app.ts');
const options = {
  analysisDepth: 'binding-observation' as const, includeAuthoringTemplates: false,
  includeCompilerOccurrencePrecedents: true, telemetry: { inquiryProfile: 'aot' as const },
};

async function open(overlay: MutableProjectSourceOverlay) {
  const authority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectDiscovery: 'single-root', projectInputAuthority: authority, storeKey: 'composition:choices',
  });
  return { runtime, authority };
}

test('proves every name in the expression, not just the current activation, across a dependency-only edit and repair', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const source = readFileSync(viewModel, 'utf8');
  const inventory = path.join(root, 'src/inventory-widget.ts');
  overlay.write(inventory, readFileSync(inventory, 'utf8')
    .replace("name: 'inventory-widget', template", "name: 'inventory-widget', aliases: ['stock-card'], template"));
  overlay.write(template, `<au-compose component.bind="message ? 'chart-widget' : (hostId ? 'inventory-widget' : 'stock-card')"
    message.bind="message" id.bind="hostId" model.bind="model"></au-compose>`);
  const { runtime, authority } = await open(overlay);
  try {
    for (const phase of ['initial', 'withdraw', 'repair', 'flip'] as const) {
      overlay.write(viewModel, phase === 'withdraw' ? source.replace('ChartWidget, InventoryWidget,', 'ChartWidget,')
        : phase === 'flip' ? source.replace("message = 'alpha'", "message = ''") : source);
      authority.advance();
      const app = await runtime.openApp(options);
      const resource = app.emission.templates.resources.find(row => row.compilation.definition.name === 'ce-composition-app')!;
      const composition = resource.runtimeAnalysis.runtimeComposition;
      // The compiler must not create active child controllers just to prove future targets.
      expect(composition.composedControllers.map(child => child.name)).toEqual([
        phase === 'flip' ? 'inventory-widget' : 'chart-widget',
      ]);
      const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
      const { resources } = batch.runtimeRegistrationRequirements;
      if (phase === 'withdraw') {
        expect(composition.spreads.compilations).toEqual([]);
        expect(resources.reasons).toContainEqual(expect.objectContaining({
          reasonKind: RuntimeRegistrationRequirementReasonKind.RuntimeTemplateCompilationRequired,
          summary: expect.stringContaining("component name 'inventory-widget' did not resolve"),
        }));
        continue;
      }
      expect(resources.reasons).toEqual([]);
      expect(resources.leaves.map(leaf => leaf.exportName)).toEqual(['AuCompose', 'AuSlot']);
      const owner = batch.resources.find(row => row.resourceName === 'ce-composition-app')!.value!;
      const cases = owner.definitions.flatMap(definition => definition.rows.flat().flatMap(({ value }) =>
        value.type === Instruction.HydrateElement ? value.spreadPlan?.cases ?? [] : []));
      // The alias selects the same class. id.bind transfers to a host on one branch and a bindable on the other.
      expect(cases.map(row => [row.target.definitionName, row.instructions.map(child => child.type)])).toEqual([
        ['chart-widget', [Instruction.SpreadElementProp, Instruction.PropertyBinding]],
        ['inventory-widget', [Instruction.SpreadElementProp, Instruction.SpreadElementProp]],
      ]);
      expect(new Set(cases.map(row => row.target.definitionIdentity)).size).toBe(2);
      if (phase === 'initial') {
        // Keep both definition identities and the active branch untouched. A broken dormant capture
        // partition cannot serve a later switch, even when the enclosing handoff still says exact.
        const project = spreadHandoff.projectRuntimeSpreadCompilationHandoffs;
        const fault = vi.spyOn(spreadHandoff, 'projectRuntimeSpreadCompilationHandoffs').mockImplementation(request => {
          const result = project(request);
          const plans = new Map(result.plansByInstruction);
          for (const [owner, plan] of plans) plans.set(owner, {
            cases: plan.cases.map(entry => entry.target.definitionName === 'inventory-widget'
              ? { ...entry, captureOrdinals: [...entry.captureOrdinals].reverse() } : entry),
          });
          return new spreadHandoff.RuntimeSpreadCompilationHandoffResult(
            result.state, plans, result.instructionClosures, result.reasons, result.directExpressions);
        });
        try {
          const corrupted = materializeSemanticAppTemplateCompilerHandoffs({ app });
          expect(corrupted.runtimeRegistrationRequirements.resources.reasons.map(reason => reason.summary))
            .toContain("AuCompose component name 'inventory-widget' has no exact capture plan in this invocation.");
        } finally { fault.mockRestore(); }
      }
      const subset = materializeSemanticAppTemplateCompilerHandoffs({
        app, templateSourcePaths: ['src/ce-composition-app.html', 'src/chart-widget.html'],
      });
      expect(subset.runtimeRegistrationRequirements.resources.reasons.map(reason => reason.summary))
        .toContain("AuCompose component name 'inventory-widget' selected a definition outside the exact emitted compiler cohort.");
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('checks names even without captured attributes and refuses mutable, converted and missing branches independently', async () => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(viewModel, readFileSync(viewModel, 'utf8')
    .replace("message = 'alpha'", "chosen: 'chart-widget' | 'inventory-widget' = 'chart-widget'; message = 'alpha'"));
  overlay.write(template, `
    <au-compose component.bind="message ? 'chart-widget' : 'inventory-widget'"></au-compose>
    <au-compose component.one-time="'inventory-widget'"></au-compose>
    <au-compose component.bind="chosen"></au-compose>
    <au-compose component.bind="message ? 'chart-widget' : hostId"></au-compose>
    <au-compose component.bind="(message ? 'chart-widget' : 'inventory-widget') | sanitize"></au-compose>
    <au-compose component.bind="message ? 'chart-widget' : 'missing-card'"></au-compose>
    <au-compose component.two-way="message ? 'chart-widget' : 'inventory-widget'"></au-compose>
    <au-compose component.bind="message ? 'chart-widget' : 'inventory-widget'" template.bind="message"></au-compose>`);
  const { runtime } = await open(overlay);
  try {
    const app = await runtime.openApp(options);
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
    const reasons = batch.runtimeRegistrationRequirements.resources.reasons.filter(
      reason => reason.reasonKind === RuntimeRegistrationRequirementReasonKind.RuntimeTemplateCompilationRequired);
    expect(reasons).toHaveLength(6);
    expect(reasons.filter(reason => reason.summary.includes('literal resource names'))).toHaveLength(3);
    expect(reasons.map(reason => reason.summary)).toEqual(expect.arrayContaining([
      expect.stringContaining("component name 'missing-card' did not resolve"),
      expect.stringContaining('to-view or one-time'),
      expect.stringContaining('component/template inputs'),
    ]));
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 30_000);

test('resolves projected and fallback choices at their own construction containers despite equal names', async () => {
  const overlay = new MutableProjectSourceOverlay();
  for (const file of [template, path.join(root, 'src/composition-shell.html')]) {
    overlay.write(file, readFileSync(file, 'utf8').replace('component="scoped-compose-widget"',
      `component.bind="message ? 'scoped-compose-widget' : 'scoped-compose-widget'"`));
  }
  const { runtime } = await open(overlay);
  try {
    const app = await runtime.openApp(options);
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app });
    expect(batch.runtimeRegistrationRequirements.resources.reasons).toEqual([]);
    const cases = batch.resources.flatMap(resource => resource.value?.definitions.flatMap(definition =>
      definition.rows.flat().flatMap(({ value }) => value.type === Instruction.HydrateElement
        ? value.spreadPlan?.cases ?? [] : [])) ?? []);
    const scoped = cases.filter(row => row.target.definitionName === 'scoped-compose-widget');
    expect(scoped).toHaveLength(2);
    const definitions = app.emission.resources.readDefinitions().filter(definition =>
      definition.target.localName === 'DeclaringComposeWidget' || definition.target.localName === 'ReceivingComposeWidget');
    expect(definitions).toHaveLength(2);
    expect(new Set(scoped.map(row => row.target.definitionIdentity))).toEqual(new Set(definitions.map(row => row.identityHandle)));
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 30_000);
