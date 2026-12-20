import path from 'node:path';
import { expect, test } from 'vitest';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { RuntimeBindingSourceValueEvaluator } from '../src/observation/binding-source-value-evaluator.js';
import { projectRuntimeBindingSourceValueContextInScope } from '../src/observation/binding-source-value-evaluation-context.js';
import { expressionProductHandleForBinding, isRuntimeExpressionBinding, runtimeBindingSourceExpression } from '../src/observation/runtime-binding-expression.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const file = path.join(root, 'src/app.html');
const markup = [
  '<p>🌏 ${model[\'label\']()} ${(model[\'title\'])()} ${model.title()}</p>',
  '<button click.trigger="model[action]()"></button>',
  '<button click.capture="model[action]"></button>',
  '<button click.trigger="model[unresolved]"></button>',
  '<button click.trigger="pass(model[\'title\'])"></button>',
  '<button click.trigger="pass(model[\'name\'])"></button>',
  '<p>${items[\'join\'](\',\')} ${items.join(\',\')} ${lookalike[\'join\']()}</p>',
  '<p>${items[\'some\'](item => item === wanted)} ${items[0]}</p>',
  '<p>${model[action]} ${model[unresolved]()} ${(true ? model[action] : null)()}</p>',
  '<p>${Math[\'max\'](1, 2)}</p>',
  '<i title.one-time="items[\'join\'](\'-\')"></i>',
  '<!-- ${model[\'title\']()} -->',
].join('\n');
const code = `import { customElement } from 'aurelia';
import { computed } from '@aurelia/runtime';
import template from './app.html';
class Model {
  name = 'item';
  @computed label() { return this.name; }
  @computed outer(input: string) { return input; }
  title() { return this.name; }
}
@customElement({ name: 'app-root', template })
export class App {
  model = new Model();
  @computed inner() { return 'test'; }
  get combined() { return this.model['outer'](this.inner()); }
  readonly action = 'title';
  unresolved: string = 'title';
  items = ['a', 'b'];
  wanted = 'b';
  lookalike = { join() { return 'other'; } };
  pass(input: unknown) {}
}`;

test('check nested tracked arguments on the keyed reading, not every use of the method', async () => {
  const sources = new MutableProjectSourceOverlay();
  const key = "model['outer']";
  const html = '<p>${' + key + '((inner()))} ${' + key + '("fixed")} ${combined}</p>'
    + '<button click.trigger="' + key + '(inner())">Run</button>';
  sources.write(file, html);
  sources.write(path.join(root, 'src/app.ts'), code);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    for (const toFreeze of [true, false]) {
      sources.write(path.join(root, 'aurelia.project.json'),
        JSON.stringify({ version: 2, frameworkProfile: toFreeze ? 'installed' : FREEZE_PROFILE }));
      const { rows } = assessFrameworkMigration(runtime.frameworkReport({
        projectKey, compareTo: toFreeze ? FREEZE_PROFILE : '2.0.0-rc.2',
      }));
      const sites = rows.filter(row => row.rule === 'keyed-method-receiver' && row.source);
      expect(sites).toHaveLength(3);
      const start = html.indexOf(key);
      const warnings = sites.filter(row => row.before?.includes('AUR0209') || row.after?.includes('AUR0209'));
      expect(warnings).toEqual([expect.objectContaining({
        source: { filePath: file, start, end: start + key.length }, status: 'changed',
        [toFreeze ? 'after' : 'before']: expect.stringContaining('both methods are tracked'),
        [toFreeze ? 'before' : 'after']: expect.stringContaining('without its owning object'),
      })]);
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test.each(['installed', FREEZE_PROFILE] as const)('keyed invocation, callback and observation in %s', async frameworkProfile => {
  const sources = new MutableProjectSourceOverlay();
  sources.write(file, markup);
  sources.write(path.join(root, 'src/app.ts'), code);
  sources.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile }));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  const receiver = frameworkProfile === FREEZE_PROFILE;
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const { resources, expressionWorld } = app.emission.templates;
    const resource = resources.find(row => row.compilation.definition.name === 'app-root')!;
    const { runtimeRendering, scopes, expressionResourcePlan, bindingDataFlow, expressionAccesses } = resource.runtimeAnalysis;
    const reads = bindingDataFlow.observedDependencies.map(row => row.occurrence);
    expect(reads.filter(row => row.dependencyKind === 'template-collection-read').map(row => row.methodName).sort())
      .toEqual(receiver ? ['join', 'join', 'some'] : ['join']);
    expect(reads.some(row => row.dependencyKind === 'proxy-property-read' && row.memberName === 'name')).toBe(receiver);
    expect(reads.some(row => row.sourceName === 'wanted')).toBe(receiver);
    const keyed = reads.find(row => row.dependencyKind === 'template-collection-read' && row.expressionKind === 'AccessKeyed');
    if (receiver) {
      expect(keyed).toMatchObject({ methodName: 'join', sourceName: 'items' });
      expect(reads.some(row => row.dependencyKind === 'template-expression-read'
        && row.accessUseProductHandle === keyed?.accessUseProductHandle)).toBe(true);
    }
    const evaluator = RuntimeBindingSourceValueEvaluator.create(
      runtime.workspace.store, expressionWorld.projector, app.emission.evaluation.forkSession(),
    );
    const call = runtimeRendering.bindings.filter(isRuntimeExpressionBinding).find(binding =>
      expressionAccesses.readAccessResolutionsForBinding(binding.productHandle)
        .some(row => row.occurrence.expression.span.start === markup.indexOf("items['join']")));
    expect(call).toBeDefined();
    const context = projectRuntimeBindingSourceValueContextInScope({
      runtimeBindings: runtimeRendering, bindingExpressionScopes: scopes.bindingExpressionScopes, expressionResourcePlan,
      binding: call!, expressionProductHandle: expressionProductHandleForBinding(call!), expressionChainIndex: 0,
      expression: runtimeBindingSourceExpression(runtime.workspace.store, call!)!,
      localKey: 'keyed-call', sourceScope: scopes.rootScope,
    }).context!;
    const value = evaluator.evaluate(context).executableValue;
    if (receiver) expect(value).toMatchObject({ kind: 'string', value: 'a,b' });
    else expect(value).toBeNull();

    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', 'master-af62886741', FREEZE_PROFILE] as const) {
      const review = assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo }));
      const rows = review.rows.filter(row => row.rule === 'keyed-method-receiver' && row.source?.filePath === file);
      const snippets = (status: string) => rows.filter(row => row.status === status)
        .map(row => markup.slice(row.source!.start, row.source!.end)).sort();
      expect(snippets('unknown')).toEqual(['model[unresolved]', 'model[unresolved]']);
      expect(snippets(receiver === !compareTo.startsWith('2.0.') ? 'unchanged' : 'changed')).toEqual([
        "model['label']", "model['title']", 'model[action]', 'model[action]', "model['title']",
        "items['join']", "lookalike['join']", "items['some']", "items['join']",
      ].sort());
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
