import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';

import {
  createSemanticRuntime,
  SemanticAppQueryKind,
  SemanticRuntimeAnswerCoverage,
  SemanticRuntimeAnswerSelection,
  type SemanticRuntimeAnswer,
  type SemanticTemplateResourceAvailabilityResult,
} from '../src/index.js';
import { StaticEvaluator } from '../src/evaluation/evaluator.js';
import { EvaluationValueKind } from '../src/evaluation/values.js';
import { OpenSeamReasonKind } from '../src/kernel/open-seam.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { registrationKeyObservationForEvaluatedValue } from '../src/registration/evaluated-registration-factory.js';
import { projectEvaluatedRegistrationValue } from '../src/registration/evaluated-registration-projector.js';
import { RegistrationAdmissionKind, RegistrationStrategy } from '../src/registration/registration-admission.js';
import { RegistrationCarrierKind } from '../src/registration/registration-observation.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

test('a possible replacement is not a plain class admission, but a write to its label does not replace it', () => {
  const source = ts.createSourceFile('services.ts', [
    "class Service { static label = 'first'; }",
    'class Other {}',
    'const map = new Map([[1, Service]]);',
    "if (flag) { Service.label = 'other'; map.set(1, Other); }",
    'const selected = map.get(1);',
  ].join('\n'), ts.ScriptTarget.Latest, true);
  const { environment } = new StaticEvaluator().evaluateSourceFile(source);
  const selected = environment.readEvidence('selected')!;
  const service = environment.readValue('Service');
  if (service?.kind !== EvaluationValueKind.Class) throw Error('Expected Service class');
  expect(selected.value).toBe(service);
  const member = service.properties.get('label')!.openSeams;
  expect(member.length).toBeGreaterThan(0);
  const project = (pressure: typeof member) => projectEvaluatedRegistrationValue({
    sourceFileAddressHandleForNode: () => null,
    registrationKeyObservationForValue: (expression, value) =>
      registrationKeyObservationForEvaluatedValue(expression, value, () => null),
  }, service.declaration.name!, service, pressure,
  RegistrationAdmissionKind.ContainerRegisterArgument, RegistrationCarrierKind.ContainerRegisterCall)?.[0];

  expect(project(member)?.strategy).toBe(RegistrationStrategy.Singleton);
  const uncertain = project(selected.openSeams);
  expect(uncertain?.strategy).toBe(RegistrationStrategy.Unknown);
  expect(uncertain?.evaluatedCarrierValue).toBeNull();
  expect(uncertain?.registeredValue).toBeNull();
  expect(uncertain?.openSeams[0]?.reasonKinds).toContain(OpenSeamReasonKind.StaticEvaluationDynamicMutation);
});

test.each(['map', 'spread', 'array'])('template availability does not recover an uncertain %s registration from a compatible TypeScript type', async kind => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/resource-registration-component-scopes');
  const src = (name: string) => path.join(workspaceRoot, 'src', name);
  const overlay = new MutableProjectSourceOverlay();
  const ambient = src('aurelia-assets.d.ts');
  overlay.write(ambient, readFileSync(ambient, 'utf8') + '\ndeclare const flag: boolean;\n');
  overlay.write(src('main.ts'), [
    "import Aurelia from 'aurelia';",
    "import { ComponentScopesApp } from './component-scopes-app';",
    "import { GlobalScopeCard, AOnly, BOnly, DeepOnly } from './resources';",
    ...kind === 'map' ? [
      'const cards = new Map<number, typeof GlobalScopeCard>([[1, GlobalScopeCard], [2, BOnly], [3, AOnly]]);',
      'const alias = cards;',
      'if (flag) { cards.set(1, AOnly); cards.set(2, BOnly); }',
      'if (true) cards.set(3, DeepOnly);',
      'const selected = alias.get(1)!;',
      'Aurelia.register(selected, alias.get(2)!, alias.get(3)!).app(ComponentScopesApp).start();',
    ] : [
      'const cards = [GlobalScopeCard, BOnly, AOnly];',
      'const alias = cards;',
      'if (flag) alias[0] = AOnly;',
      'let replacement = DeepOnly; cards[2] = replacement; replacement = AOnly;',
      `Aurelia.register(${kind === 'spread' ? '...' : ''}cards).app(ComponentScopesApp).start();`,
    ],
  ].join('\n'));
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectDiscovery: 'single-root',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const filePath = src('component-scopes-app.html');
    const text = readFileSync(filePath, 'utf8');
    const offset = text.indexOf('<scope-card>');
    const lines = text.slice(0, offset).split(/\r?\n/);
    const answer = await runtime.answerAppQuery({
      kind: SemanticAppQueryKind.TemplateResourceAvailability,
      cursor: { filePath, offset, line: lines.length - 1, character: lines.at(-1)!.length },
      includeAuthoringTemplates: true,
    }) as SemanticRuntimeAnswer<SemanticTemplateResourceAvailabilityResult>;
    expect(answer.selection).toBe(SemanticRuntimeAnswerSelection.Exact);
    const names = answer.value.rows.map(row => row.resource.name);
    expect(names).toContain('b-only');
    expect(names).toContain('deep-only');
    expect(names).not.toContain('scope-card');
    expect(names).not.toContain('a-only');
    expect(answer.coverage).toBe(SemanticRuntimeAnswerCoverage.Open);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 60_000);
