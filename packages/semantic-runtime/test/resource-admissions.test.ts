import path from 'node:path';
import { utimesSync } from 'node:fs';
import ts from 'typescript';
import { expect, test } from 'vitest';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { SourceFileAdmission } from '../src/boot/frames.js';
import { StaticEvaluator } from '../src/evaluation/evaluator.js';
import { SourceFileRole, SourceLanguage } from '../src/kernel/address.js';
import { KernelStore } from '../src/kernel/store.js';
import { readConventionalTemplateAdmission } from '../src/resources/resource-convention.js';
import { ResourceRecognitionContext, ResourceRecognitionContextIndex } from '../src/resources/resource-recognition-context.js';
import { routerReviewApp } from './support/router-review-app.js';

function sources() {
  const handles = new KernelStore('resource-files').handles;
  let next = 0;
  return (file: string, role = SourceFileRole.Template, language = SourceLanguage.Html) => {
    const id = String(next++);
    return new SourceFileAdmission('app', file, language, role,
      handles.address(id), handles.evidence(id), handles.provenance(id));
  };
}

test('recognition shares ordered admissions within a pass, not template contents or previous roots', () => {
  const admit = sources();
  const root = path.resolve('admitted');
  const first = admit('tile.html', SourceFileRole.RootDocument);
  const same = admit('./tile.html');
  const nested = admit('shared/title.html');
  const files = [first, same, nested];
  const pass = new ResourceRecognitionContextIndex();
  const lookup = pass.forAdmissions(root, files);
  expect(pass.forAdmissions(root, files)).toBe(lookup);
  // A later search advances the prefix; it must not change the first winner.
  const title = path.join(root, 'shared/title.html');
  const tile = path.join(root, 'tile.html');
  const importer = path.join(root, 'owner.ts');
  expect(lookup.imported(tile, importer)).toBe(first);
  expect(lookup.imported(title, importer)).toBe(nested);
  expect(lookup.imported(path.join(root, 'absent.html'), importer)).toBeNull();
  expect(lookup.imported(tile, importer)).toBe(first);
  expect(lookup.imported(path.join(root, 'Tile.html'), importer)).toBe(process.platform === 'win32' ? first : null);
  expect(pass.forAdmissions(root, [same, first]).imported(tile, importer)).toBe(same);
  expect(pass.forAdmissions(path.join(root, 'other'), files).imported(tile, importer)).toBeNull();
  const standalone = pass.forAdmissions(null, files);
  expect(standalone.imported(title, importer)).toBe(nested);
  expect(standalone.imported(title, path.join(root, 'peer/owner.ts'))).toBeNull();

  const index = pass.forAdmissions(root, [admit('./a\\part/index.ts'), admit('a/part.ts')]);
  expect(index.moduleKey(new Set(['a/part.ts', 'a/part/index.ts']))).toBe('./a\\part/index.ts');
  expect(index.moduleKey(new Set(['a/Part.ts']))).toBeNull();
});

test('indexed convention pairing keeps declaration order, role filters and live competitor probes', () => {
  const admit = sources();
  const earlier = admit('card.html');
  const primary = admit('./card.html');
  const view = admit('card-view.html');
  const files = [admit('card.html', SourceFileRole.RootDocument),
    admit('card.html', SourceFileRole.Template, SourceLanguage.Unknown), earlier, primary, view];
  const source = ts.createSourceFile('card.ts', 'export class Card {}', ts.ScriptTarget.Latest, true);
  const card = source.statements.find(ts.isClassDeclaration)!;
  const evaluation = new StaticEvaluator().evaluateSourceFile(source);
  const contexts = new ResourceRecognitionContextIndex();
  let shadow = false;
  function context(versioned: boolean) {
    return new ResourceRecognitionContext(
      source, 'card.ts', admit('card.ts').addressHandle, 'app', evaluation, null, path.resolve('app'),
      files, [], contexts, undefined, false,
      versioned ? [{ id: 'conventions-export', state: 'enabled', explanation: 'fixture' }] : [],
      undefined, undefined, { fileExists: file => shadow && file.endsWith('card-view.haml') },
    );
  }
  expect(readConventionalTemplateAdmission(context(false), card)).toBe(earlier);
  const versioned = context(true);
  expect(readConventionalTemplateAdmission(versioned, card)).toBe(view);
  shadow = true;
  expect(readConventionalTemplateAdmission(versioned, card)).toBeNull();
  shadow = false;
  expect(readConventionalTemplateAdmission(versioned, card)).toBe(view);
});

test('an imported HTML value can change a registered name independently of its rendered template', async () => {
  const { root, save, dispose } = routerReviewApp();
  const choose = (value: string) => {
    save('choice.html', value);
    utimesSync(path.join(root, 'choice.html'), 1700000000, 1700000000);
  };
  choose('one');
  save('card.html', '<b>${title}</b>');
  save('views.ts', "export { default as content } from './card.html';");
  save('app.html', '<first-card></first-card>');
  save('app.ts', `import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
    import template from './app.html';
    import choice from './choice.html';
    import { content } from './views';
    @customElement({ name: choice === 'one' ? 'first-card' : 'other-card', template: content })
    class Card { title = 'Tea'; }
    @customElement({ name: 'shop-root', template, dependencies: [Card] }) class Shop {}
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Shop }).start();`);
  const workspace = new ManagedSemanticWorkspaceSession({ workspaceRoot: root });
  const point = (name: string, offset: number) => {
    const filePath = path.join(root, name);
    return {
      kind: 'template-cursor-info', sourceFilePath: filePath, cursor: { filePath, offset, line: 0, character: offset },
      analysisDepth: 'binding-observation', appRetention: 'retain-app', inquiryProfile: 'lsp-cursor',
      diagnosticProjection: 'type-projection', includeAuthoringTemplates: true,
    } as const;
  };
  const tag = point('app.html', 3);
  try {
    const issued = await workspace.runWithReceipt(({ runtime }) => runtime.templateHover(tag));
    try {
      expect(issued.value.value).toMatchObject({ selectedDefinition: { name: 'first-card' } });
      const field = await workspace.run(({ runtime }) => runtime.templateHover(point('card.html', 7)));
      expect(field.value).toMatchObject({ selectedMember: { name: 'title', typeDisplay: 'string' } });
      choose('two');
      const changed = await workspace.run(({ runtime }) => runtime.templateHover(tag));
      expect(changed.value).toMatchObject({ selectedDefinition: null });
      expect(workspace.isCurrentForDelivery(issued.receipt)).toBe(false);
      choose('one');
      expect((await workspace.run(({ runtime }) => runtime.templateHover(tag))).value).toEqual(issued.value.value);
    } finally { issued.receipt.dispose(); }
  } finally { await workspace.dispose(); dispose(); }
}, 60_000);

test('sparse queries do not spend an untouched suffix and later misses extend the same index', () => {
  const admit = sources();
  const first = admit('tile.html');
  const later = admit('tile-view.html');
  const tail = admit('unused.html');
  let visits = 0;
  Object.defineProperty(tail, 'path', { get() { visits++; return 'unused.html'; } });
  const root = path.resolve('project');
  const index = new ResourceRecognitionContextIndex().forAdmissions(root, [first, later, tail]);
  const pair = () => index.pairCandidates(index.pairKey('tile.html'), index.pairKey('tile-view.html'));
  for (const match of pair()) {
    expect(match).toBe(first);
    break;
  }
  expect(index.moduleKey(new Set(['tile.html']))).toBe(first.path);
  expect(index.imported(path.join(root, 'tile.html'), 'owner.ts')).toBe(first);
  expect(visits).toBe(0);
  expect([...pair()]).toEqual([first, later]);
  expect(index.moduleKey(new Set(['missing']))).toBeNull();
  expect(index.imported(path.join(root, 'missing.html'), 'owner.ts')).toBeNull();
  expect(visits).toBe(3);
  expect([...pair()]).toEqual([first, later]);
  expect(index.moduleKey(new Set(['unused.html', 'tile-view.html']))).toBe(later.path);
  expect(index.imported(path.join(root, 'unused.html'), 'owner.ts')).toBe(tail);
  expect(visits).toBe(3);
});
