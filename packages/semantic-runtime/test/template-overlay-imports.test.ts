import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { ProjectModuleResolver } from '../src/project-analysis/project-module-resolution.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { moduleSpecifierForGeneratedTypeScriptSource } from '../src/type-system/generated-type-expression.js';
import { TypeSystemOverlaySourceBuilder } from '../src/type-system/overlay.js';
import { TypeSystemProjectBuilder } from '../src/type-system/project.js';
import { routerReviewApp } from './support/router-review-app.js';

test.each(['component', 'converter'])('an unrelated %s overlay cannot introduce an excluded global augmentation', async kind => {
  const { root, save, dispose } = routerReviewApp();
  const component = kind === 'component';
  const config = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
  const panel = component ? 'panel.js' : 'panel.ts';
  config.files = ['app.ts', 'typings.d.ts', panel, 'rates.d.ts'];
  config.compilerOptions.allowJs = component;
  config.compilerOptions.paths['@panel'] = ['./' + panel];
  if (!component) {
    config.files.push('money.mts');
    config.compilerOptions.paths['@money'] = ['./money.mts'];
    save('money.mts', `export class Money {
      static $au = { type: 'value-converter', name: 'money' };
      toView(value: number) { return String(value); }
    }`);
  }
  save('tsconfig.json', JSON.stringify(config));
  save('rates.d.ts', 'interface CurrencyCode { EUR: true }');
  // A sibling's generated type import of panel.js or money.mts used to
  // resolve this declaration instead, adding USD to the whole Program.
  const excluded = component ? 'panel.d.ts' : 'money.d.ts';
  save(excluded, 'export {}; declare global { interface CurrencyCode { USD: true } }');
  save(panel, `import template from './panel.html';
    ${component ? '' : "import { Money } from '@money';"}
    export class Panel {
      static $au = { type: 'custom-element', name: 'currency-panel', template, dependencies: [${component ? '' : 'Money'}] };
      amount = 42;
    }`);
  save('panel.html', component ? '<p>${amount}</p>' : '<p>${amount | money}</p>');
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import { Panel } from '@panel';
    import template from './app.html';
    @customElement({ name: 'finance-app', dependencies: [Panel], template })
    export class App { selectCurrency(key: keyof CurrencyCode) { return key; } }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  const text = '<currency-panel></currency-panel>\n<p>💸 ${selectCurrency("EUR")} ${selectCurrency("USD")}</p>';
  save('app.html', text);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const filePath = path.join(root, 'app.html');
    const query = {
      kind: 'app-diagnostics', analysisDepth: 'binding-observation', templateAnalysisBreadth: 'resource-local',
      includeAuthoringTemplates: true, sourceFilePath: filePath, sourceFile: { filePath },
      diagnosticProjection: 'type-projection', inquiryProfile: 'lsp-diagnostics', appRetention: 'retain-app',
    } as const;
    const start = text.indexOf('"USD"');
    const expected = [expect.objectContaining({
      typeScriptDiagnosticCode: 2345,
      source: expect.objectContaining({ path: 'app.html', start, end: start + 5 }),
    })];
    expect(await runtime.answerAppQuery(query)).toMatchObject({ result: 'answered', value: { rows: expected } });
    const full = await runtime.openApp({
      analysisDepth: 'binding-observation', templateAnalysisBreadth: 'resource-local', includeAuthoringTemplates: true,
    });
    expect(full.emission.templates.resources.map(r => r.compilation.definition.name)).toContain('currency-panel');
    expect(full.emission.typeSystem.readProgramSourceFileByProjectPath(excluded)).toBeNull();
    expect(full.appDiagnostics(query).value.rows).toEqual(expected);
    expect(await runtime.answerAppQuery(query)).toMatchObject({ result: 'answered', value: { rows: expected } });
  } finally {
    runtime.retireWorkspaceIncarnation();
    dispose();
  }
}, 60_000);

test('generated type imports follow their configured Program without changing ordinary overlay resolution', async () => {
  const { root, save, dispose } = routerReviewApp();
  const { compilerOptions } = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
  const file = (name: string) => path.join(root, name);
  save('tsconfig.json', JSON.stringify({ files: [], references: [{ path: './shell.json' }, { path: './other.json' }] }));
  save('shell.json', JSON.stringify({ compilerOptions, files: ['app.ts', 'typings.d.ts', 'rates.d.ts'] }));
  save('other.json', JSON.stringify({ compilerOptions, files: ['other.ts'] }));
  save('other.ts', 'export interface Other { label: string }');
  save('rates.d.ts', 'export interface Rate { code: string }');
  save('rates.d.d.ts', 'export interface Rate { code: number }');
  save('generic.d.ts', 'export interface Generic { id: string }');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp();
    const base = app.emission.typeSystem;
    expect(base.readProgramSourceFileByProjectPath('other.ts')).not.toBeNull();
    expect(base.forSourceFile(file('app.ts')).readProgramSourceFileByProjectPath('other.ts')).toBeNull();
    const make = (name: string) => new TypeSystemOverlaySourceBuilder({
      kind: 'semantic-checker-surface', fileName: file(name), compilerContextFile: file('app.ts'), originKey: name,
    });
    const specifier = (target: string) => moduleSpecifierForGeneratedTypeScriptSource(file('generated.ts'), file(target));
    const generated = {
      ...make('generated.ts')
        .appendLine(`import type { Rate } from '${specifier('rates.d.ts')}';`)
        .appendLine(`import type { Other } from '${specifier('other.ts')}';`)
        .build(),
      declarationImportsOnly: true as const,
    };
    const generic = make('generic-overlay.ts').appendLine("import type { Generic } from './generic';").build();
    const builder = new TypeSystemProjectBuilder(base.programSources);
    const built = builder.build(app.project, app.emission.evaluation, {
      templateImportBase: base, overlaySources: [generated, generic],
    });
    const shell = built.forSourceFile(generated.fileName);
    expect(shell).not.toBe(built);
    expect(shell.readProgramSourceFileByProjectPath('other.ts')).toBeNull();
    expect(shell.readProgramSourceFileByProjectPath('rates.d.d.ts')).toBeNull();
    expect(shell.readProgramSourceFileByProjectPath('generic.d.ts')).not.toBeNull();
    const source = shell.readProgramSourceFileByHostPath(generated.fileName)!;
    const errors = shell.program.getSemanticDiagnostics(source);
    expect(errors.map(d => d.code)).toEqual([2307]);
    expect(errors[0]?.messageText).toContain('other.ts');
    expect(built.program.getSemanticDiagnostics(built.readProgramSourceFileByHostPath(generated.fileName)!)).toEqual([]);
  } finally {
    runtime.retireWorkspaceIncarnation();
    dispose();
  }
}, 60_000);

test('overlay diagnostics keep authored offsets and observe a newly available type supplier', async () => {
  const { root, save, dispose } = routerReviewApp();
  const config = JSON.parse(readFileSync(path.join(root, 'tsconfig.json'), 'utf8'));
  config.compilerOptions.paths['@order'] = ['./preferred', './order'];
  save('tsconfig.json', JSON.stringify(config));
  save('order.ts', 'export interface Order { total: string }');
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    import type { Order } from '@order';
    @customElement({ name: 'board-app', template })
    export class Board { order!: Order; format(value: string) { return value; } }
    new Aurelia().register(StandardConfiguration).app({host:document.body, component:Board}).start();`);
  const filePath = path.join(root, 'app.html');
  const valid = '<p>💸 ${format(order.total)}</p>';
  const invalid = valid.replace('order.total', '42');
  save('app.html', valid);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  const read = () => runtime.answerAppQuery({
    kind: 'app-diagnostics', analysisDepth: 'binding-observation', appRetention: 'retain-app',
    includeAuthoringTemplates: true, sourceFilePath: filePath, sourceFile: { filePath },
    diagnosticProjection: 'type-projection', inquiryProfile: 'lsp-diagnostics',
  });
  try {
    expect(await read()).toMatchObject({ value: { rows: [] } });
    for (const text of [invalid, '   ' + invalid]) {
      save('app.html', text);
      const start = text.indexOf('42');
      expect(await read()).toMatchObject({ value: { rows: [{
        typeScriptDiagnosticCode: 2345,
        source: { path: 'app.html', start, end: start + 2 },
      }] } });
    }
    save('app.html', valid);
    expect(await read()).toMatchObject({ value: { rows: [] } });
    save('preferred.ts', 'export interface Order { total: number }');
    expect(await read()).toMatchObject({ value: { rows: [{ typeScriptDiagnosticCode: 2345 }] } });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('share exact project scripts with template checkers without sharing augmented answers', async () => {
  const { root, save, dispose } = routerReviewApp();
  save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import template from './app.html';
    @customElement({ name: 'board-app', template }) export class Board { count = 0; }
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Board }).start();`);
  save('app.html', '<p>${count}</p>');
  save('model.ts', 'export interface Warm { id: number } export interface Cold { id: number }');
  for (const name of ['Warm', 'Cold']) {
    save(name.toLowerCase() + '.ts', `import type { ${name} } from './model';
      declare const value: ${name}; export const result = value.tag;`);
  }
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp();
    const base = app.emission.typeSystem;
    const builder = new TypeSystemProjectBuilder(base.programSources);
    const overlay = (text: string, templateDiagnosticsOnly = true) => builder.build(app.project, app.emission.evaluation, {
      templateImportBase: base, templateDiagnosticsOnly,
      overlaySources: [{
        ...new TypeSystemOverlaySourceBuilder({
          kind: 'semantic-checker-surface', originKey: 'view', fileName: path.join(root, 'view.ts'),
          compilerContextFile: path.join(root, 'app.ts'),
        }).appendLine(text).build(),
        declarationImportsOnly: true,
      }],
    });
    function answer(project: typeof base, file: string) {
      const source = project.readProgramSourceFileByProjectPath(file)!;
      const module = project.checker.getSymbolAtLocation(source)!;
      const result = project.checker.getExportsOfModule(module).find(s => s.name === 'result')!;
      return {
        type: project.checker.typeToString(project.checker.getTypeOfSymbolAtLocation(result, source)),
        codes: project.program.getSemanticDiagnostics(source).map(d => d.code),
      };
    }
    const original = overlay('export {};');
    const missing = { type: 'any', codes: [2339] };
    expect(answer(base, 'warm.ts')).toEqual(missing);
    expect(answer(original, 'warm.ts')).toEqual(missing);
    const augmented = overlay(`import type { Warm } from './model.ts';
      declare module './model.ts' { interface Warm { tag: string } interface Cold { tag: boolean } }`);
    expect(answer(augmented, 'warm.ts')).toEqual({ type: 'string', codes: [] });
    expect(answer(augmented, 'cold.ts')).toEqual({ type: 'boolean', codes: [] });
    // Same root set and module requests, different declarations. Ask TS to reuse the
    // structure only: its prior checker must keep answering with the original augmentation.
    const resolutions = vi.spyOn(ProjectModuleResolver.prototype, 'resolveModuleName');
    const visitedConsumer = () => resolutions.mock.calls.some(([name, from]) =>
      name === './model' && path.basename(from) === 'cold.ts');
    try {
      const updated = overlay(`import type { Warm } from './model.ts';
        declare module './model.ts' { interface Warm { tag: boolean } interface Cold { tag: number } }`);
      expect(updated.checker).not.toBe(augmented.checker);
      expect(answer(updated, 'cold.ts')).toEqual({ type: 'number', codes: [] });
      expect(answer(augmented, 'cold.ts')).toEqual({ type: 'boolean', codes: [] });
      expect(visitedConsumer()).toBe(false);

      // An overlay-only negative probe cannot be vouched for by the active base.
      const absent = '/// <reference path="./overlay-only-input.d.ts" />\nexport {};';
      const previous = overlay(absent);
      expect(previous.program.getSemanticDiagnostics(previous.readProgramSourceFileByProjectPath('view.ts')!)
        .some(d => d.code === 6053)).toBe(true);
      resolutions.mockClear();
      const retry = overlay(absent);
      expect(visitedConsumer()).toBe(true);
      expect(answer(retry, 'cold.ts')).toEqual(missing);
      expect(answer(updated, 'cold.ts')).toEqual({ type: 'number', codes: [] });
    } finally { resolutions.mockRestore(); }

    const standalone = overlay('export {};', false);
    for (const project of [base, original, standalone]) {
      expect(project.checker).not.toBe(augmented.checker);
      expect(answer(project, 'cold.ts')).toEqual(missing);
      expect(answer(project, 'warm.ts')).toEqual(missing);
    }
    for (const file of ['model.ts', 'warm.ts', 'cold.ts']) {
      const current = base.readProgramSourceFileByProjectPath(file)!;
      expect(current).not.toBeNull();
      expect(original.readProgramSourceFileByProjectPath(file)).toBe(current);
      expect(augmented.readProgramSourceFileByProjectPath(file)).toBe(current);
      expect(standalone.readProgramSourceFileByProjectPath(file)).not.toBe(current);
    }
    expect(augmented.readProgramSourceFileByProjectPath('view.ts')).not.toBe(original.readProgramSourceFileByProjectPath('view.ts'));
    expect(answer(augmented, 'cold.ts')).toEqual({ type: 'boolean', codes: [] });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
