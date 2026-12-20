import { expect, test } from 'vitest';
import { createSemanticRuntime, SemanticAppQueryKind, type SemanticAppDiagnosticsResult } from '../src/index.js';
import { routerReviewApp } from './support/router-review-app.js';

test.each([
  ['no resolver', '', true],
  ['same label with own default', 'Other', true],
  ['same label with explicit resolver', 'Registration.singleton(Other, Stub)', true],
  ['import alias', 'Registration.singleton(Actual, Stub)', false],
  ['re-export', 'Registered', false],
  ['opaque registry', 'dynamicRegistry', false],
] as const)('sanitize: %s', async (_label, registration, expected) => {
  const app = routerReviewApp();
  const markup = '<p innerhtml.bind="text | sanitize"></p><span innerhtml.bind="null | sanitize"></span>';
  app.save('app.html', markup);
  app.save('services.ts', [
    "import { DI, Registration } from '@aurelia/kernel';",
    "import { ISanitizer } from '@aurelia/runtime-html';",
    'export class Stub { sanitize(value: string) { return value; } }',
    "export const Other = DI.createInterface<ISanitizer>('ISanitizer', x => x.singleton(Stub));",
    'export const Registered = Registration.singleton(ISanitizer, Stub);',
  ].join('\n'));
  app.save('app.ts', [
    "import { Registration } from '@aurelia/kernel';",
    "import { Aurelia, StandardConfiguration, ISanitizer as Actual, customElement } from '@aurelia/runtime-html';",
    "import { Stub, Registered, Other } from './services';",
    "import template from './app.html';",
    'declare const dynamicRegistry: unknown;',
    "@customElement({ name: 'my-app', template }) export class App { text = 'sample'; }",
    `new Aurelia().register(StandardConfiguration, ${registration}).app({ host: document.body, component: App }).start();`,
  ].join('\n'));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  try {
    const result = await runtime.answerAppQuery({ kind: SemanticAppQueryKind.AppDiagnostics });
    const data = result.value as SemanticAppDiagnosticsResult;
    expect(data.templateScope.appResources).toBe(1);
    const issues = data.rows.filter(row => row.frameworkErrorCode === 'AUR0099');
    expect(issues.map(row => row.source?.start)).toEqual(expected ? [markup.indexOf('sanitize')] : []);
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
});
