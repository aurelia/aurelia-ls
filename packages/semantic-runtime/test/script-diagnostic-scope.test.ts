import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { routerReviewApp } from './support/router-review-app.js';

function desk() {
  const app = routerReviewApp();
  onTestFinished(() => app.dispose());
  app.save('app.ts', '');
  const component = (className: string, name: string, view: string) => [
    "import { customElement } from '@aurelia/runtime-html';",
    `import template from './${view}';`,
    `@customElement({ name: '${name}', template })`,
    `export class ${className} { cost = 1; }`,
  ].join('\n');
  app.save('panel.ts', component('Card', 'desk-card', 'panel.html'));
  app.save('panel.html', '<p>${cost}</p>');
  app.save('other.ts', component('Other', 'other-card', 'other.html'));
  app.save('other.html', '<p>${cost}</p>');
  app.save('desk.html', '<desk-card></desk-card> <p>${cost}</p>');
  const script = [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './desk.html';",
    "import { Card } from './panel';",
    "import { Other } from './other';",
    "@customElement({ name: 'desk-app', template, dependencies: [Card, Other] })",
    'export class Desk { cost = 1; }',
    'new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Desk }).start();',
  ].join('\n');
  app.save('main.ts', script); // intentionally not desk.ts
  const diagnostic = (which: string) => {
    const filePath = path.join(app.root, which);
    return {
      kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', diagnosticProjection: 'type-projection',
      analysisDepth: 'binding-observation', appRetention: 'retain-app', includeAuthoringTemplates: true,
      sourceFile: { filePath }, sourceFilePath: filePath, page: { size: 200 },
    } as const;
  };
  const open = async () => {
    const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
    onTestFinished(() => { runtime.retireWorkspaceIncarnation(); });
    const pull = async (file: string) => {
      const result = await runtime.answerAppQuery(diagnostic(file));
      expect(result.result).toBe('answered');
      return result;
    };
    const count = () => {
      const { cachedApps } = runtime.sessionAnalysisCacheOverview().value;
      expect(cachedApps).toHaveLength(1);
      return cachedApps[0]!.runtimeTemplateFileCount;
    };
    return { runtime, pull, count };
  };
  return { ...app, open, script, component };
}

test('the hidden script tab keeps the external owner across HTML edits without expanding the app', async () => {
  const { open, save, script } = desk();
  const { runtime, pull, count } = await open();
  await pull('desk.html');
  expect(count()).toBe(1);
  const result = await pull('main.ts');
  expect(count()).toBe(1);
  expect(result.value).toMatchObject({
    rows: [],
    templateScope: { request: 'other-file', representedFiles: 0 },
  });

  save('desk.html', '<p>${lost}</p>');
  expect(receipt(result)?.isCurrent()).toBe(false);
  expect((await pull('main.ts')).value).toMatchObject({ rows: [] });
  expect(count()).toBe(1);
  expect((await pull('desk.html')).value).toMatchObject({
    rows: [{ source: { path: 'desk.html', start: 5, end: 9 } }],
  });

  save('main.ts', script.replace('cost = 1', 'cost: string = 1'));
  expect((await pull('main.ts')).value).toMatchObject({
    rows: [{ diagnosticKind: 'TS2322', source: { path: 'main.ts' } }],
  });
  expect(count()).toBe(1);
  await runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
  expect(count()).toBeUndefined();
}, 60_000);

test('a matching class in another module requires the full script product', async () => {
  const { open, save, component } = desk();
  save('other.ts', component('Desk', 'other-card', 'other.html') + '\nexport { Desk as Other };');
  const { pull, count } = await open();
  await pull('desk.html');
  await pull('main.ts');
  expect(count()).toBeUndefined();
}, 60_000);

test.each(['mounted', 'standalone'])('a %s inline sibling retains its real script span', async mode => {
  const { open, save, script } = desk();
  const inline = "@customElement({ name: 'inline-card', template: '<p>${absent}</p>' })";
  const mixed = mode === 'mounted'
    ? script.replace('@customElement', inline + ' class Inline {}\n@customElement')
      .replace('[Card, Other]', '[Card, Other, Inline]')
    : script + '\n' + inline + ' export class Inline {}';
  save('main.ts', mixed);
  const { pull, count } = await open();
  await pull('desk.html');
  expect(count()).toBe(1);
  const start = mixed.indexOf('absent');
  expect((await pull('main.ts')).value).toMatchObject({
    rows: expect.arrayContaining([expect.objectContaining({
      diagnosticKind: 'missing-expression-member',
      source: expect.objectContaining({ path: 'main.ts', start, end: start + 'absent'.length }),
    })]),
  });
  if (mode === 'mounted') expect(count()).toBeUndefined();
}, 60_000);

test('two mounted external templates in one script cannot use a single owner', async () => {
  const { open, save, script } = desk();
  save('extra.html', '<b>${hidden}</b>');
  const extra = "import extraView from './extra.html';\n"
    + "@customElement({ name: 'extra-card', template: extraView }) export class Extra {}\n";
  save('main.ts', script.replace('@customElement', extra + '@customElement').replace('Card, Other]', 'Card, Other, Extra]'));
  const { pull, count } = await open();
  await pull('desk.html');
  await pull('main.ts');
  expect(count()).toBeUndefined();
}, 60_000);

test('a script demand keeps Aurelia decorator errors after the HTML scan', async () => {
  const { open, save, script } = desk();
  const invalid = "import { observable } from '@aurelia/runtime';\n"
    + script.replace('cost = 1;', '@observable() invalidMethod() {} cost = 1;');
  save('main.ts', invalid);
  const { pull, count } = await open();
  await pull('desk.html');
  expect((await pull('main.ts')).value).toMatchObject({
    rows: expect.arrayContaining([expect.objectContaining({
      frameworkErrorCode: 'AUR0224',
      source: expect.objectContaining({ path: 'main.ts', start: invalid.indexOf('@observable()') }),
    })]),
  });
  expect(count()).toBe(1);
  save('main.ts', script);
  expect((await pull('main.ts')).value).toMatchObject({ rows: [] });
}, 60_000);

test('checkJs retains a script-local JSDoc type error and clears it after repair', async () => {
  const { root, save, open, script, component } = desk();
  const config = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
  save('tsconfig.json', JSON.stringify({
    ...config, compilerOptions: { ...config.compilerOptions, allowJs: true, checkJs: true },
  }));
  save('main.ts', script.replace("from './panel'", "from './component.js'"));
  const body = component('Card', 'desk-card', 'panel.html')
    .replace('cost = 1;', '\n/** @type {string} */\ncost = 1;\n');
  save('panel.ts', '');
  save('component.js', body);
  const { pull, count } = await open();
  await pull('panel.html');
  expect((await pull('component.js')).value).toMatchObject({
    rows: [{ diagnosticKind: 'TS2322', source: { path: 'component.js' } }],
  });
  expect(count()).toBe(1);
  save('component.js', body.replace('{string}', '{number}'));
  expect((await pull('component.js')).value).toMatchObject({ rows: [] });
}, 60_000);

test.each([
  { kind: 'attribute', code: 'AUR0507', span: "{ name: 'length', set: Number }" },
  { kind: 'inherited', code: 'AUR0508', span: 'value' },
  { kind: 'template-less', code: 'AUR0755', span: 'resolve(IViewFactory)' },
])('a sibling view can report controller errors in the paired script ($kind)', async ({ kind, code, span }) => {
  const { open, save, component, script } = desk();
  // Only other.html activates Probe. There is no property binding or writer to desk-card.
  const source = [
    "import { bindable, customAttribute, IViewFactory } from '@aurelia/runtime-html';",
    "import { observable } from '@aurelia/runtime';",
    "import { resolve } from '@aurelia/kernel';",
    component('Card', 'desk-card', 'panel.html'),
    kind === 'inherited' ? 'export class Base { @observable @bindable value = 1; valueChanged() {} }'
      : kind === 'template-less' ? "@customElement('bare-probe') export class Probe { factory = resolve(IViewFactory); }"
        : "@customAttribute({ name: 'probe', bindables: [{ name: 'length', set: Number }] }) export class Probe extends Array<unknown> {}",
  ].join('\n');
  save('panel.ts', source);
  if (kind === 'inherited') {
    save('probe.ts', [
      "import { customAttribute } from '@aurelia/runtime-html';",
      "import { Base } from './panel';",
      "@customAttribute('probe') export class Probe extends Base {}",
    ].join('\n'));
  }
  const moduleName = kind === 'inherited' ? 'probe' : 'panel';
  save('main.ts', "import { Probe } from './" + moduleName + "';\n"
    + script.replace('register(StandardConfiguration)', 'register(StandardConfiguration, Probe)'));
  save('desk.html', '<desk-card></desk-card><other-card></other-card>');
  save('other.html', kind === 'template-less' ? '<bare-probe></bare-probe>' : '<b probe></b>');
  const { pull, count } = await open();
  await pull('panel.html');
  expect(count()).toBe(1);
  const start = source.indexOf(span);
  expect((await pull('panel.ts')).value).toMatchObject({
    rows: [{ frameworkErrorCode: code, source: { path: 'panel.ts', start, end: start + span.length } }],
  });
  expect(count()).toBeUndefined();
  save('other.html', '<b></b>');
  expect((await pull('panel.ts')).value).toMatchObject({ rows: [] });
}, 60_000);
