import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, test, vi } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { ContainerResolverSlot } from '../src/di/container-slot.js';
import {
  FrameworkIntrinsicDiKey,
  frameworkIntrinsicDiKeyLocal,
} from '../src/di/framework-intrinsic-di-key.js';
import {
  DiProviderActivationView,
  noDiProviderActivationValues,
} from '../src/di/provider-activation.js';
import { Resolver } from '../src/di/resolver.js';
import {
  NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange, SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import { runtimeRepeatableHandlerAdmission } from '../src/template/repeatable-handler-admission.js';
import { CheckerRepeatableHandlerCapability } from '../src/type-system/checker-related-types.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

describe('repeat-handler admission', () => {
  let resolverSlotCount = 0;
  let capabilities = CheckerRepeatableHandlerCapability.None;
  let customContractCount = 0;
  let customSourceType = '';
  let customDeclarationRemapped = false;
  let checkerUsedProgramDeclaration = false;
  let checkerUsedEvaluatorDeclaration = false;
  const assignments = new Map<string, boolean | null>();

  beforeAll(async () => {
    const fixtureRoot = path.resolve(fileURLToPath(new URL(
      '../fixtures/pressure/template-controller-scope-lab',
      import.meta.url,
    )));
    const runtime = await createSemanticRuntime({
      workspaceRoot: fixtureRoot,
      storeKey: 'test:repeat-handler-admission',
    });
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const root = app.emission.appWorld.diWorld.containers.find((container) => container.parent == null);
    if (root == null) {
      throw new Error('Expected the fixture app DI root container.');
    }
    const keyHandle = runtime.workspace.store.handles.identity(
      frameworkIntrinsicDiKeyLocal(FrameworkIntrinsicDiKey.IRepeatableHandler),
    );
    const resolverSlots = root.readResolverSlots(keyHandle);
    resolverSlotCount = resolverSlots.length;
    const activationView = new DiProviderActivationView(
      runtime.workspace.store,
      app.emission.evaluation,
      app.emission.typeSystem,
      app.emission.appWorld.configuration,
      app.emission.appWorld.diWorld,
      noDiProviderActivationValues,
    );
    const customClassValue = resolverSlots
      .filter((slot): slot is ContainerResolverSlot => slot instanceof ContainerResolverSlot)
      .flatMap((slot) => slot.resolver instanceof Resolver
        ? [activationView.classValueForReference(slot.resolver._state)]
        : [])
      .find((value) => value?.declaration.name?.text === 'TaskWindowHandler') ?? null;
    if (customClassValue == null) {
      throw new Error('Expected the custom repeatable handler class value.');
    }
    const programDeclaration = app.emission.typeSystem.readProgramNode(customClassValue.declaration);
    if (programDeclaration == null) {
      throw new Error('Expected the custom repeatable handler Program declaration.');
    }
    customDeclarationRemapped = programDeclaration !== customClassValue.declaration;
    const checkerLocationSpy = vi.spyOn(app.emission.typeSystem.checker, 'getTypeOfSymbolAtLocation');
    const admission = runtimeRepeatableHandlerAdmission(
      runtime.workspace.store,
      root,
      app.emission.typeSystem,
      activationView,
    );
    checkerUsedProgramDeclaration = checkerLocationSpy.mock.calls.some(([, location]) =>
      location === programDeclaration
    );
    checkerUsedEvaluatorDeclaration = checkerLocationSpy.mock.calls.some(([, location]) =>
      location === customClassValue.declaration
    );
    checkerLocationSpy.mockRestore();
    capabilities = admission.capabilities;
    customContractCount = admission.customContracts.length;
    customSourceType = admission.customContracts[0]?.sourceType == null
      ? ''
      : app.emission.typeSystem.checker.typeToString(admission.customContracts[0].sourceType);
    for (const flow of app.bindingDataFlows({ size: 200 }).value.rows) {
      if (flow.valueChannelKind === 'template-controller-iteration' && flow.sourceName != null) {
        assignments.set(flow.sourceName, flow.sourceToTargetAssignable);
      }
    }
    runtime.retireWorkspaceIncarnation();
  });

  test('distinguishes built-ins, blocked sources and handler-dependent iteration flows', () => {
    expect(assignments.get('tasks')).toBe(true);
    expect(assignments.get('notIterable')).toBe(false);
    expect(assignments.get('customTaskWindow')).toBeNull();
    expect(assignments.get('taskWindow')).toBeNull();
  });

  test('joins framework and app handlers through the canonical interface key', () => {
    expect(resolverSlotCount).toBe(2);
  });

  test('retains exact ArrayLike and open custom handler capabilities', () => {
    expect(capabilities & CheckerRepeatableHandlerCapability.ArrayLike)
      .toBe(CheckerRepeatableHandlerCapability.ArrayLike);
    expect(capabilities & CheckerRepeatableHandlerCapability.Custom)
      .toBe(CheckerRepeatableHandlerCapability.Custom);
    expect(customContractCount).toBe(1);
    expect(customSourceType).toBe('TaskWindow');
    expect(customDeclarationRemapped).toBe(true);
    expect(checkerUsedProgramDeclaration).toBe(true);
    expect(checkerUsedEvaluatorDeclaration).toBe(false);
  });
});

test('a root handler removes a false rejection without proving activation, and withdrawal restores the rejection', async () => {
  const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
  const main = path.join(root, 'src/main.ts');
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(path.join(root, 'src/app.ts'), `
    import { bindable, customElement } from 'aurelia';
    import template from './app.html';
    interface Row { title: string }
    @customElement({ name: 'text-label', template: '' })
    class TextLabel { @bindable items = ''; }
    @customElement({ name: 'row-list', template, dependencies: [TextLabel] })
    export class App {
      declare rows: ArrayLike<Row> | undefined;
      declare mixed: ArrayLike<Row> | { size: number };
      declare untyped: unknown;
    }`);
  const template = [
    '<p repeat.for="row of rows">${row.titel}</p>',
    '<p repeat.for="row of mixed"></p>',
    '<p repeat.for="row of untyped"></p>',
    '<text-label items.bind="rows"></text-label>',
  ].join('\n');
  overlay.write(path.join(root, 'src/app.html'), template);
  const entry = (registered: boolean) => `
    import Aurelia, { ArrayLikeHandler } from 'aurelia';
    import { App } from './app';
    Aurelia${registered ? '.register(ArrayLikeHandler)' : ''}.app(App).start();`;
  overlay.write(main, entry(false));
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectInputAuthority });
  try {
    for (const registered of [false, true, false]) {
      overlay.write(main, entry(registered));
      projectInputAuthority.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, main)]);
      const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const flows = app.bindingDataFlows({ size: 100 }).value.rows;
      const verdict = (name: string) => flows.find(flow => flow.sourceName === name
        && flow.valueChannelKind === 'template-controller-iteration')?.sourceToTargetAssignable;
      const rows = app.appDiagnostics({ kind: 'app-diagnostics', sourceFile: { filePath: 'src/app.html' } }).value.rows;
      const rejected = rows.filter(r => r.frameworkErrorCode === 'AUR0777').map(r => r.source?.start ?? -1);
      const warnings = rows.filter(r => r.diagnosticKind === 'binding-target-assignment-strictness')
        .map(r => r.source?.start ?? -1);
      const expected = registered ? [template.indexOf('mixed')] : [template.indexOf('rows'), template.indexOf('mixed')];
      expect(verdict('mixed')).toBe(false);
      expect(verdict('untyped')).toBeNull();
      expect(rejected.sort((a, b) => a - b)).toEqual(expected);
      // Same source and target name, but a different runtime binding and value channel.
      expect(warnings.sort((a, b) => a - b)).toEqual([...expected, template.lastIndexOf('rows')]);
      if (registered) {
        expect(rows.some(r => r.diagnosticKind === 'missing-expression-member'
          && r.source?.start === template.indexOf('titel'))).toBe(true);
        const answer = app.bindingUncertaintyExplanation({
          kind: 'binding-uncertainty-explanation',
          cursor: { filePath: 'src/app.html', line: 0, character: template.indexOf('rows') + 1 },
        });
        expect(answer.value.explanation).toMatchObject({
          subject: { targetProperties: ['items'] },
          conclusion: { kind: 'flow-partially-proved' },
          uncertainty: { state: 'open', reasons: expect.arrayContaining(['source-to-target-assignability-open']) },
        });
      }
      expect(verdict('rows')).toBe(registered ? null : false);
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 60_000);
