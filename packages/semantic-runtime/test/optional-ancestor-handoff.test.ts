import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { BindingScopeOwnerKind } from '../src/configuration/scope.js';
import { EvaluationUndefined } from '../src/evaluation/values.js';
import { ExpressionParser } from '../src/expression/expression-parser.js';
import { ExpressionParseResultKind } from '../src/expression/parse-result-algebra.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { RuntimeBindingSourceValueEvaluationContext } from '../src/observation/binding-source-value-evaluation-context.js';
import { RuntimeBindingSourceValueEvaluator } from '../src/observation/binding-source-value-evaluator.js';
import { materializeSemanticAppTemplateCompilerHandoffs } from '../src/template/browser-template.js';
import { CheckerExpressionTypeEvaluationContext } from '../src/type-system/expression-type-context.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = fileURLToPath(new URL('../fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url));
const file = path.join(root, 'src/my-app.html');

test.each(['rc2', 'post-rc2-preview'] as const)('optional ancestor through a real %s template handoff', async target => {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(path.join(root, 'src/my-app.ts'), "export class MyApp { message = 'selected'; run() { return this.message; } }");
  overlay.write(file, '<p>${$parent?.$parent.message}</p><p repeat.for="item of [1]">${$parent.$parent?.run(argument())}</p>');
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    if (target !== 'rc2') runtime.frameworkSupport.selectCompilerPreview(target);
    const app = await runtime.openApp({ analysisDepth: 'binding-observation', telemetry: { inquiryProfile: 'aot' } });
    const batch = materializeSemanticAppTemplateCompilerHandoffs({ app, templateSourcePaths: [file] });
    const row = batch.resources[0]!;
    if (target === 'rc2') {
      expect(row.value).toBeNull();
      expect(row.reasons).toContainEqual(expect.objectContaining({ reasonKind: 'expression-ast-projection-pending' }));
      return;
    }

    expect(row.state, JSON.stringify(row.reasons)).toBe('exact');
    expect(row.value?.compilerTarget).toBe(target);
    expect(row.value!.definitions.flatMap(d => d.rows.flat().flatMap(i => i.scopeReads ?? []))).toMatchObject([
      { scope: { name: 'message', ancestor: 2, optionalAncestor: 1 }, iteratorLocal: false },
    ]);
    const instructions = row.value!.definitions.flatMap(d => d.rows.flat().map(i => i.value));
    expect(instructions).toContainEqual(expect.objectContaining({
      from: { $kind: 'AccessScope', name: 'message', ancestor: 2, optionalAncestor: 1 },
    }));
    expect(instructions).toContainEqual(expect.objectContaining({
      from: {
        $kind: 'CallScope', name: 'run', ancestor: 2, optionalAncestor: 2, optional: false,
        args: [{ $kind: 'CallScope', name: 'argument', ancestor: 0, optional: false, args: [] }],
      },
    }));

    const { resources, expressionWorld } = app.emission.templates;
    const scopes = resources[0]!.runtimeAnalysis.scopes;
    const child = scopes.derivedScopes.find(scope => scope.ownerKind === BindingScopeOwnerKind.RepeatedItem)!;
    const evaluator = RuntimeBindingSourceValueEvaluator.create(
      runtime.workspace.store, expressionWorld.projector, app.emission.evaluation.forkSession(),
    );
    const parser = new ExpressionParser();
    for (const source of ['$parent?.run()', '($parent?.run)()', '($parent?.run)?.()']) {
      const result = parser.parse(source);
      if (result.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error(source);
      const value = evaluator.evaluate(RuntimeBindingSourceValueEvaluationContext.knownScope(
        result.ast, child, null, null, true,
      ));
      expect(value.executableValue, source).toMatchObject({ value: 'selected' });
    }
    for (const suffix of ['message', 'run?.(argument())']) {
      for (const [prefix, scope, guarded] of [
        ['$parent?.$parent.', scopes.rootScope, true],
        ['$parent?.$parent.', child, false],
        ['$parent.$parent?.', child, true],
      ] as const) {
        const source = prefix + suffix;
        const result = parser.parse(source);
        if (result.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error(source);
        const value = evaluator.evaluate(RuntimeBindingSourceValueEvaluationContext.knownScope(
          result.ast, scope, null, null, true,
        ));
        const type = expressionWorld.evaluator().evaluate(CheckerExpressionTypeEvaluationContext.knownScope(
          result.ast, scope, 'guard:' + source,
        ));
        if (guarded) {
          expect(value.executableValue, source).toBe(EvaluationUndefined);
          expect(type, source).toMatchObject({ kind: 'type', typeShape: { display: 'undefined' } });
        } else {
          expect(value.openReason, source).toContain('Could not resolve ancestor 2');
          expect(type, source).toMatchObject({ kind: 'open', openKind: 'missing-ancestor' });
        }
      }
    }
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 45_000);
