import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime,
  NodeSemanticRuntimeProjectInputHost,
  SemanticAppQueryKind,
  SemanticRuntimeProjectInputAuthority,
  type SemanticAppDiagnosticsResult,
} from '../src/index.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

test('binding behavior arguments use only declared or rest parameters, not the last framework argument', async () => {
  const workspaceRoot = fileURLToPath(new URL('../fixtures/pressure/app-pattern-validated-state-backed-form/', import.meta.url));
  const overlay = new MutableProjectSourceOverlay();
  // ValidateBindingBehavior.bind(scope, binding) reads the trigger through
  // its connector. The literal is not a second invocation of the binding slot.
  const template = [
    '<input value.bind="name & validate:\'changeOrBlur\'">',
    '<input value.bind="name & validate:missingTrigger">',
    '<input value.bind="name & fixed:100:\'excess\'">',
    '<input value.bind="name & fixed:\'wrong\'">',
    '<input value.bind="name & spread:100:\'wrongRest\'">',
    // Ordinary TypeScript calls still check declared types and arity.
    '<p>${fixedSize(10, \'extraInCall\')}</p>',
    '<p>${fixedSize(\'invalid\')}</p>',
    '<p>${extras(10, \'wrongTail\')}</p>',
  ].join('\n');
  overlay.write(path.join(workspaceRoot, 'src/app.html'), template);
  overlay.write(path.join(workspaceRoot, 'src/app.ts'), `
    import { bindingBehavior, customElement } from 'aurelia';
    import template from './app.html';

    @bindingBehavior('fixed')
    class Fixed {
      bind(_scope: unknown, _binding: unknown, _duration?: number): void {}
    }

    @bindingBehavior('spread')
    class Spread {
      bind(_scope: unknown, _binding: unknown, ..._durations: number[]): void {}
    }

    @customElement({ name: 'app-root', template, dependencies: [Fixed, Spread] })
    export class App {
      name = '';
      fixedSize(bytes: number) { return bytes; }
      extras(...samples: number[]) { return samples.length; }
    }
  `);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const answer = await runtime.answerAppQuery({
    kind: SemanticAppQueryKind.AppDiagnostics,
    sourceFile: { filePath: 'src/app.html' },
    analysisDepth: 'binding-observation',
    appRetention: 'dispose-app',
    page: { size: 20 },
  });
  expect(answer).toMatchObject({ result: 'answered', coverage: 'complete', page: { exhausted: true } });
  const { rows } = answer.value as SemanticAppDiagnosticsResult;
  const tokens = rows.map(row => ({
    token: template.slice(row.source!.start!, row.source!.end!),
    issue: row.typeScriptDiagnosticCode ?? row.diagnosticKind,
  }));
  expect(tokens).toHaveLength(6);
  expect(tokens).toEqual(expect.arrayContaining([
    { token: 'missingTrigger', issue: 'missing-expression-member' },
    { token: "'wrong'", issue: 2345 },
    { token: "'wrongRest'", issue: 2345 },
    { token: "'extraInCall'", issue: 2554 },
    { token: "'invalid'", issue: 2345 },
    { token: "'wrongTail'", issue: 2345 },
  ]));
}, 60_000);
