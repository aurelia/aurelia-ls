import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime,
  SemanticAppQueryKind,
  type SemanticTemplateCodeActionsResult,
  type SemanticTemplateCursorInfoResult,
  type SemanticTemplateDiagnosticsResult,
} from '../src/index.js';
import { routerReviewApp } from './support/router-review-app.js';

async function openComponent(markup: string, model: string, js = false) {
  const app = routerReviewApp();
  const filePath = path.join(app.root, 'app.html');
  app.save('app.html', markup);
  if (js) {
    const config = JSON.parse(readFileSync(path.join(app.root, 'tsconfig.json'), 'utf8'));
    Object.assign(config.compilerOptions, { allowJs: true, checkJs: true, noEmit: true });
    app.save('tsconfig.json', JSON.stringify(config));
    app.save('app.ts', "import './start';");
  }
  app.save(js ? 'start.js' : 'app.ts', [
    "import { Aurelia, StandardConfiguration, CustomElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    model,
    "CustomElement.define({ name:'my-app', template }, App);",
    "new Aurelia().register(StandardConfiguration).app({ component: App, host: document.body }).start();",
  ].join('\n'));
  const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
  const session = await runtime.openApp({ analysisDepth: 'binding-observation' });
  const cursor = (token: string) => {
    const offset = markup.indexOf(token);
    expect(offset).toBeGreaterThanOrEqual(0);
    const lines = markup.slice(0, offset).split('\n');
    return { filePath, line: lines.length - 1, character: lines.at(-1)!.length, offset };
  };
  return {
    diagnostics: () => (session.ask({
      kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath }, page: { size: 100 },
    }).value as SemanticTemplateDiagnosticsResult).rows,
    info: (token: string) => session.ask({
      kind: SemanticAppQueryKind.TemplateCursorInfo, cursor: cursor(token),
    }).value as SemanticTemplateCursorInfoResult,
    actions: (token: string) => (session.ask({
      kind: SemanticAppQueryKind.TemplateCodeActions, cursor: cursor(token),
    }).value as SemanticTemplateCodeActionsResult).rows,
    dispose: () => { runtime.retireWorkspaceIncarnation(); app.dispose(); },
  };
}

test('empty binding diagnostics select only the authored target, including at EOF', async () => {
  const markup = [
    '<input title.bind="" id="x">',
    '<input title.bind>',
    '<input title.bind="title">',
    '<div title.attr=""></div>',
    '<input aria-label.bind="" id="x">',
    '<input aria-label.bind>',
    '<input bad-name.bind="">',
    '<span>Never edit me 😀</span>',
    '<input bad-name.two-way>',
    '<input title.bind="badName">',
    '<input other.from-view="">',
    '<input value.bind="">',
  ].join('\r\n');
  const app = await openComponent(markup, "export class App { title = 'Hi'; ariaLabel = 'Input'; }");
  try {
    const missing = app.diagnostics().filter(row => row.diagnosticKind === 'missing-expression-member');
    expect(missing.map(row => [row.source!.start, markup.slice(row.source!.start!, row.source!.end!)])).toEqual([
      [markup.indexOf('bad-name'), 'bad-name'],
      [markup.lastIndexOf('bad-name'), 'bad-name'],
      [markup.indexOf('badName'), 'badName'],
      [markup.indexOf('other'), 'other'],
      [markup.indexOf('value'), 'value'],
    ]);
  } finally { app.dispose(); }
});

test.each(['ts', 'js'])('an open %s call receiver is not a missing declaration', async (extension) => {
  const markup = [
    '<button disabled.bind="!canSave()" click.trigger="save()">Save</button>',
    '<p>${save} ${save?.()} ${title()} ${savee()}</p>',
  ].join('\n');
  const app = await openComponent(markup, `export class App {
    ${extension === 'ts' ? 'save: () => string; canSave: () => boolean; title: string;' : ''}
    constructor() {
      this.title = 'Report';
      this.canSave = () => true;
      this.save = () => this.title;
    }
  }`, extension === 'js');
  try {
    const rows = app.diagnostics();
    const missing = rows.filter(row => row.diagnosticKind === 'missing-expression-member');
    expect(missing.map(row => markup.slice(row.source!.start!, row.source!.end!))).toEqual(['savee']);
    expect(rows.some(row => row.frameworkErrorCode === 'AUR0111')).toBe(true);
    expect(app.info('save()').selectedCall?.status).toBe('open');
    expect(app.actions('save()').filter(row => row.title.startsWith('Declare member'))).toEqual([]);
  } finally { app.dispose(); }
});

test('interface and optional callbacks stay open without falling through to a parent method', async () => {
  const markup = [
    '<section with.bind="menu"><p>${save()}</p><button click.trigger="save()">Save</button></section>',
    '<p>${preview?.()} ${savee?.()}</p>',
  ].join('\n');
  const app = await openComponent(markup, `interface Menu { save(): string }
  export class App {
    menu: Menu = { save: () => 'child' };
    save() { return 'parent'; }
    preview?: () => string;
  }`);
  try {
    const missing = app.diagnostics().filter(row => row.diagnosticKind === 'missing-expression-member');
    expect(missing.map(row => markup.slice(row.source!.start!, row.source!.end!))).toEqual(['savee']);
    expect(app.info('save()').selectedMember).toBeNull();
    expect(app.info('save()').missingInputs).toContain('scope-named-lookup:open');
  } finally { app.dispose(); }
});
