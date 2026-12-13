import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { routerReviewApp } from './support/router-review-app.js';

const request = {
  inquiryProfile: 'lsp-cursor', analysisDepth: 'binding-observation', includeAuthoringTemplates: true, appRetention: 'retain-app',
} as const;
const ts = 'template-rename-from-typescript';
const template = 'template-rename';
const field = (filePath: string, text: string, token: string) => {
  expect(text.indexOf(token)).toBeGreaterThanOrEqual(0);
  return { filePath, line: 0, character: 0, offset: text.indexOf(token) + 1 };
};
const unavailable = { value: { status: 'not-available', edits: [] } };

test('only a conventional callback follows a property rename, including when a configured string equals the default', async () => {
  const root = path.resolve(import.meta.dirname, '../fixtures/pressure/aliased-bindable-surfaces');
  const script = path.join(root, 'src/product-card.ts'), view = path.join(root, 'src/product-card.html');
  const original = readFileSync(script, 'utf8');
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    for (const [option, conventional] of [
      ['', true], ["'titleChanged'", false], ["'title' + 'Changed'", false], ['named', false], ['undefined', true], ['', true],
    ] as const) {
      const code = "const named = 'titleChanged';\n" + original.replace("@bindable title = '';",
        `@bindable${option === '' ? '' : '({callback:' + option + '})'} title = ''; titleChanged() {}`);
      overlay.write(script, code);
      for (const [kind, cursor] of [
        [ts, field(script, code, 'title =')], [template, field(view, readFileSync(view, 'utf8'), 'title')],
      ] as const) {
        const answer = await runtime.answerAppQuery({ ...request, kind, cursor, newName: 'headline' });
        const plan = answer.value as SemanticTemplateRenameResult;
        expect(plan.status).toBe('available');
        expect(plan.edits.filter(edit => edit.oldText === 'titleChanged').map(edit => edit.newText), option)
          .toEqual(conventional ? ['headlineChanged'] : []);
      }
      // Selecting the handler itself is not a TypeScript-only operation.
      const method = await runtime.answerAppQuery({ ...request, kind: ts,
        cursor: field(script, code, 'titleChanged()'), newName: 'notify' });
      expect(method).toMatchObject(unavailable);
      expect((method.value as SemanticTemplateRenameResult).reason).not.toBe('no-aurelia-references');
    }
    const dynamic = 'declare function resolveName(): string;\n' + original.replace('@bindable title', '@bindable({ callback: resolveName() }) title');
    overlay.write(script, dynamic);
    const open = await runtime.answerAppQuery({ ...request, kind: ts, cursor: field(script, dynamic, 'title ='), newName: 'headline' });
    expect(open).toMatchObject({ ...unavailable, coverage: 'open' });
    expect(open.summary).toContain('callback');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('a shared inherited handler cannot be independently renamed for one of two owners', async () => {
  const { root, save, dispose } = routerReviewApp('installed');
  const base = `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import shared from './shared.html';
    const callback = 'labelTextChanged';
    export class Base { labelText = ''; labelTextChanged() {} }
    @customElement({name:'left-card',template:shared,bindables:['labelText']}) export class Left extends Base {}
    @customElement({name:'right-card',template:shared,bindables:['labelText']}) export class Right extends Base {}
    @customElement({name:'main-app',template:'<left-card></left-card><right-card></right-card>', dependencies:[Left,Right]}) export class App {}
    new Aurelia().register(StandardConfiguration).app({component:App,host:document.body}).start();`;
  save('app.ts', base);
  save('shared.html', '<p>${labelText}</p>');
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const script = path.join(root, 'app.ts');
  const cursor = field(script, base, 'labelText =');
  const plan = () => runtime.answerAppQuery({ ...request, cursor, kind: ts, newName: 'headlineText' });
  try {
    const initial = await plan();
    expect(initial.value).toMatchObject({ status: 'available', edits: expect.arrayContaining([
      expect.objectContaining({ oldText: 'labelTextChanged', newText: 'headlineTextChanged' }),
    ]) });
    const mixed = base.replace("bindables:['labelText']", 'bindables:{labelText:{callback}}');
    overlay.write(script, mixed);
    expect(receipt(initial)!.isCurrent()).toBe(false);
    expect(await plan()).toMatchObject(unavailable);
    const fromTemplate = await runtime.answerAppQuery({
      ...request, kind: template, cursor: field('shared.html', '<p>${labelText}</p>', 'labelText'), newName: 'headlineText',
    });
    expect(fromTemplate).toMatchObject(unavailable);
    overlay.write(script, mixed.replace("bindables:['labelText']", 'bindables:{labelText:{callback}}'));
    const fixed = (await plan()).value as SemanticTemplateRenameResult;
    expect(fixed.status).toBe('available');
    expect(fixed.edits.some(edit => edit.oldText === 'labelTextChanged')).toBe(false);
    overlay.write(script, base);
    expect((await plan()).value).toEqual(initial.value);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);
