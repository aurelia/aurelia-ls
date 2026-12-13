import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { EvaluationUndefined } from '../src/evaluation/values.js';
import { scopeOptionalAncestor } from '../src/expression/ast.js';
import { ExpressionParser } from '../src/expression/expression-parser.js';
import { ExpressionParseResultKind } from '../src/expression/parse-result-algebra.js';
import { projectRuntimeExpressionAstValue } from '../src/expression/runtime-ast-value.js';
import { SourceFileRef } from '../src/expression/source-span.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { RuntimeBindingSourceValueEvaluationContext } from '../src/observation/binding-source-value-evaluation-context.js';
import { RuntimeBindingSourceValueEvaluator } from '../src/observation/binding-source-value-evaluator.js';
import { collectRuntimeTemplateAccessUseDrafts } from '../src/runtime-expression/template-access-use-collector.js';
import { TemplateTypeSystemOverlayExpressionProjector } from '../src/template/template-type-system-overlay-expression.js';
import { CheckerExpressionTypeEvaluationContext } from '../src/type-system/expression-type-context.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = fileURLToPath(new URL('../fixtures/pressure/app-pattern-convention-minimal-app/', import.meta.url));
const file = path.join(root, 'src/my-app.html');

test.each([false, true])('selected guard (%s) does not change authored grammar or optional callee semantics', enabled => {
  const parser = new ExpressionParser([{
    id: 'optional-ancestor', state: enabled ? 'enabled' : 'disabled', explanation: 'selected parser/runtime',
  }]);
  const overlay = new MutableProjectSourceOverlay();
  for (const [source, guard, prefix] of [
    ['$parent?.$parent.label', 1, '__au_parent_lookup?.$parent.label'],
    ['$parent.$parent?.label', 2, '__au_parent_lookup.$parent?.label'],
    ['($parent.$parent)?.label', 2, '__au_parent_lookup.$parent?.label'],
    ['$parent?.run()', 1, '__au_parent_lookup?.run()'],
  ] as const) {
    overlay.write(file, source);
    const projector = new TemplateTypeSystemOverlayExpressionProjector(root, new NodeSemanticRuntimeProjectInputHost(overlay));
    const result = parser.parse(source, { file: new SourceFileRef('template', file) });
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess
      || (result.ast.$kind !== 'AccessScope' && result.ast.$kind !== 'CallScope')) throw new Error(source);
    expect(scopeOptionalAncestor(result.ast)).toBe(enabled ? guard : undefined);
    expect(result.ast.authoredScopePath?.optionalAccesses[0]?.span.start).toBe(source.indexOf('?.'));
    const projected = projector.copyableExpression(result.ast, {
      scopeAliases: { currentBindingContext: true, parentBindingContextDepth: 2 },
      strictBinding: true,
      valueConverterCallSurface: () => null,
    });
    expect(projected.text, source).toBe(enabled ? prefix : prefix.replace('?.', '.'));
    expect(projectRuntimeExpressionAstValue(result.ast, 'rc2').state).toBe('pending');
    expect(projectRuntimeExpressionAstValue(result.ast, 'post-rc2-preview').state).toBe(enabled ? 'exact' : 'pending');
  }
  for (const [source, conditional, optionalArgument] of [
    ['$parent?.run(arg)', enabled, enabled],
    ['$parent.run?.(arg)', false, true],
    ['($parent?.run)(arg)', false, false],
    ['($parent?.run)?.(arg)', enabled, true],
  ] as const) {
    const result = parser.parse(source);
    if (result.kind !== ExpressionParseResultKind.ExpressionSuccess) throw new Error(source);
    const [call, arg] = collectRuntimeTemplateAccessUseDrafts({ expression: result.ast });
    expect(call?.minimumExecutions).toBe(conditional ? 'zero' : 'one');
    expect(arg?.executionQualifiers.map(row => row.kind)).toEqual([optionalArgument ? 'optional-continuation' : 'callable-target']);
  }
  expect(parser.parse('$parent?.label = 1')).toMatchObject({ frameworkErrorCode: 'AUR0158' });
});

test.each(['installed', 'master-af62886741'] as const)('binding scopes consume the %s parser/runtime pair', async profile => {
  const preview = profile !== 'installed';
  const markup = [
    '<p>🌏 ${$parent?.label ?? label} ${$parent?.run(argument())}</p>',
    '<p title.bind="$parent?.$parent.label"></p>',
    '<p repeat.for="item of [1]">${$parent.$parent?.label}</p>',
    '<p>${$parent.run?.()} ${($parent?.run)()} ${$this?.label} ${$parent?.[0]}</p>',
    '<!-- ${$parent?.notABinding} -->',
  ].join('\n');
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(path.join(root, 'src/my-app.ts'), "export class MyApp { label = 'local'; run() { return this.label; } }");
  overlay.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile: profile }));
  overlay.write(file, markup);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const { resources, expressionWorld } = app.emission.templates;
    const resource = resources.find(row => row.compilation.definition.name === 'my-app')!;
    const scopes = resource.runtimeAnalysis.scopes;
    const evaluator = RuntimeBindingSourceValueEvaluator.create(
      runtime.workspace.store, expressionWorld.projector, app.emission.evaluation.forkSession(),
    );
    const expressions = resource.runtimeAnalysis.expressionAccesses.accessOccurrences.map(row => row.expression);
    for (const source of ['$parent?.label', '$parent?.run(argument())']) {
      const ast = expressions.find(item => markup.slice(item.span.start, item.span.end) === source)!;
      expect(ast, source).toBeDefined();
      const value = evaluator.evaluate(RuntimeBindingSourceValueEvaluationContext.knownScope(
        ast, scopes.rootScope, null, null, true,
      ));
      const type = expressionWorld.evaluator().evaluate(CheckerExpressionTypeEvaluationContext.knownScope(
        ast, scopes.rootScope, 'optional:' + source,
      ));
      if (preview) {
        expect(value.executableValue).toBe(EvaluationUndefined);
        expect(type).toMatchObject({ kind: 'type', typeShape: { display: 'undefined' } });
      } else {
        expect(value.openReason).toContain('Could not resolve ancestor 1');
        expect(type).toMatchObject({ kind: 'open', openKind: 'missing-ancestor' });
      }
    }
    const rows = app.emission.framework.observations.filter(row => row.rule === 'optional-ancestor');
    expect(rows.every(row => row.filePath === file && row.state === 'known')).toBe(true);
    expect(rows.map(row => [markup.slice(row.start, row.end), row.value])).toEqual([
      ['$parent?.label', preview ? 'guard:1' : 'unguarded'],
      ['$parent?.run(argument())', preview ? 'guard:1' : 'unguarded'],
      ['$parent?.$parent.label', preview ? 'guard:1' : 'unguarded'],
      ['$parent.$parent?.label', preview ? 'guard:2' : 'unguarded'],
    ]);
  } finally {
    runtime.retireWorkspaceIncarnation();
  }
}, 30_000);
