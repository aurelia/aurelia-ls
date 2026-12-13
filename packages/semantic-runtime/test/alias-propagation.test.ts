import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BindableDefinition } from '@aurelia/runtime-html';
import { expect, test } from 'vitest';

import type { SemanticTemplateReferencesResult, SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { routerReviewApp } from './support/router-review-app.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/aliased-bindable-surfaces');
const view = path.resolve(workspaceRoot, 'src/app.html');
const script = path.resolve(workspaceRoot, 'src/product-card.ts');
const original = readFileSync(script, 'utf8');
const markup = readFileSync(view, 'utf8');
const request = { inquiryProfile: 'mcp-orientation', appRetention: 'retain-app' } as const;
const member = (text: string) => ({ filePath: script, line: 0, character: 0, offset: text.indexOf('labelText') + 1 });
const rename = { ...request, kind: 'template-rename-from-typescript', newName: 'headlineText' } as const;
const withOverlay = (overlay: MutableProjectSourceOverlay) =>
  new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay));

test('explain preserved attribute aliases from the selected declaration, retaining distinct uses and exact literal evidence', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const repeated = markup.repeat(5);
  overlay.write(view, repeated);
  const runtime = await createSemanticRuntime({ workspaceRoot, projectInputAuthority: withOverlay(overlay) });
  try {
    const cursor = member(original);
    const result = await runtime.answerAppQuery({ ...rename, cursor });
    const plan = result.value as SemanticTemplateRenameResult;
    expect(plan.status).toBe('available');
    expect(plan.edits.map(edit => edit.oldText)).toEqual(['labelText', 'labelText']);
    expect(plan.preservedAliases?.total).toBe(5);
    const examples = plan.preservedAliases!.rows;
    expect(examples).toHaveLength(3);
    for (const [i, row] of examples.entries()) {
      expect(row).toMatchObject({
        referenceKind: 'bindable-attribute', bindableAttributeSourceKind: 'explicit-alias',
        name: 'display-label', targetSource: plan.targetSource,
        source: { path: 'src/app.html', start: markup.length * i + markup.indexOf('display-label') },
        bindableAttributeSource: { path: 'src/product-card.ts' },
      });
      expect(original.slice(row.bindableAttributeSource!.start!, row.bindableAttributeSource!.end!)).toBe('display-label');
      expect(repeated.slice(row.source!.start!, row.source!.end!)).toBe('display-label');
    }
    // Same public spelling on the unrelated display-hint custom attribute does not join this family.
    const query = result.continuations!.find(c => c.targetQueryKind === 'template-references')!.targetQuery!;
    const references = (await runtime.answerAppQuery({ ...request, ...query, page: { size: 20 } })).value as SemanticTemplateReferencesResult;
    const publicRows = references.rows.filter(r => r.bindableAttributeSourceKind === 'explicit-alias');
    expect(publicRows).toHaveLength(5);
    expect(publicRows.slice(0, 3)).toEqual(examples);
    overlay.write(script, original.replace("'display-label'", "'display-other'"));
    expect(semanticRuntimeAnalysisReceiptFor(result)?.isCurrent()).toBe(false);
    const changed = await runtime.answerAppQuery({ ...rename, cursor });
    expect((changed.value as SemanticTemplateRenameResult).preservedAliases?.total ?? 0).toBe(0);
    overlay.write(script, original);
    expect((await runtime.answerAppQuery({ ...rename, cursor })).value).toEqual(plan);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 60_000);

test('distinguish evaluated aliases from derived spellings and withhold edits when the attribute option is open', async () => {
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({ workspaceRoot, projectInputAuthority: withOverlay(overlay) });
  try {
    for (const [expression, attribute] of [
      ["'display-' + 'label'", 'display-label'],
      ['publicName', 'display-label'],
      ['publicName', 'label-text'],
      [null, undefined],
    ] as const) {
      const code = `const publicName = '${attribute}';\n`
        + (expression == null ? original.replace("({ attribute: 'display-label' })", '') : original.replace("'display-label'", expression));
      const config = { attribute };
      const oldAttribute = BindableDefinition.create('labelText', config).attribute;
      const newAttribute = BindableDefinition.create(rename.newName, config).attribute;
      const html = markup.replace('display-label.bind', `${oldAttribute}.bind`);
      overlay.write(view, html);
      overlay.write(script, code);
      const result = await runtime.answerAppQuery({ ...rename, cursor: member(code) });
      const plan = result.value as SemanticTemplateRenameResult;
      expect(plan.status).toBe('available');
      const edits = plan.edits.filter(edit => edit.editKind === 'bindable-attribute');
      if (newAttribute === oldAttribute) {
        expect(edits).toHaveLength(0);
        expect(plan.preservedAliases).toMatchObject({ total: 1, rows: [{ name: oldAttribute, bindableAttributeSource: null }] });
        const fromAlias = await runtime.answerAppQuery({
          ...request, kind: 'template-rename', newName: 'changed',
          cursor: { filePath: view, line: 0, character: 0, offset: html.indexOf(oldAttribute) + 1 },
        });
        expect(fromAlias.value).toMatchObject({ status: 'not-available', edits: [] });
      } else {
        expect(edits).toMatchObject([{ oldText: oldAttribute, newText: newAttribute }]);
        expect(plan.preservedAliases?.total ?? 0).toBe(0);
      }
    }
    const code = 'declare function getName(): string;\n' + original.replace("'display-label'", 'getName()');
    overlay.write(script, code);
    const cursor = member(code);
    const open = await runtime.answerAppQuery({ ...rename, cursor });
    expect(open).toMatchObject({ coverage: 'open', value: { status: 'not-available', edits: [] } });
    const refs = await runtime.answerAppQuery({ ...request, kind: 'template-references', cursor });
    expect(refs).toMatchObject({ coverage: 'open', value: { candidateRows: [{ name: 'label-text' }] } });
    // Not even a matching fallback occurrence is available. Don't fabricate one
    // or conclude that no public attribute could be affected.
    overlay.write(view, markup);
    expect(await runtime.answerAppQuery({ ...rename, cursor })).toMatchObject({
      coverage: 'open', value: { status: 'not-available', edits: [], candidateRows: [] },
    });
    expect(await runtime.answerAppQuery({ ...request, kind: 'template-references', cursor })).toMatchObject({
      coverage: 'open', value: { candidateRows: [], displayText: expect.stringContaining('unresolved') },
    });
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('one inherited property cannot authorize a conflicting edit at a shared attribute token', async () => {
  const { root, save, dispose } = routerReviewApp('installed');
  const code = [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import shared from './shared.html';",
    "export class Base { labelText = ''; }",
    "@customElement({name:'shared-card',template:'${labelText}',bindables:['labelText']}) export class A extends Base {}",
    "@customElement({name:'shared-card',template:'${labelText}',bindables:{labelText:{attribute:'label-text'}}}) export class B extends Base {}",
    "@customElement({name:'left-host',template:shared,dependencies:[A]}) export class Left { value = ''; }",
    "@customElement({name:'right-host',template:shared,dependencies:[B]}) export class Right { value = ''; }",
    "@customElement({name:'app-root',template:'<left-host></left-host><right-host></right-host>',dependencies:[Left,Right]}) export class App {}",
    'new Aurelia().register(StandardConfiguration).app({ host:document.body, component:App }).start();',
  ].join('\n');
  save('app.ts', code);
  save('shared.html', '<shared-card label-text.bind="value"></shared-card>');
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({ workspaceRoot: root, projectInputAuthority: withOverlay(overlay) });
  const filePath = path.join(root, 'app.ts');
  const cursor = { ...member(code), filePath };
  try {
    for (const order of [code, code.replace('[Left,Right]', '[Right,Left]')]) {
      overlay.write(filePath, order);
      const mixed = await runtime.answerAppQuery({ ...rename, cursor });
      expect(mixed.value).toMatchObject({ status: 'not-available', edits: [] });
      const local = { ...cursor, offset: order.indexOf('${labelText}') + 3 };
      expect(await runtime.answerAppQuery({ ...rename, kind: 'template-rename', cursor: local })).toMatchObject({
        coverage: 'open', value: { status: 'not-available', edits: [] },
      });
    }
    overlay.write(filePath, code.replace("{labelText:{attribute:'label-text'}}", "['labelText']"));
    const derived = await runtime.answerAppQuery({ ...rename, cursor });
    const edits = (derived.value as SemanticTemplateRenameResult).edits;
    expect(edits.filter(e => e.editKind === 'bindable-attribute')).toMatchObject([{ newText: 'headline-text' }]);
    overlay.write(filePath, code.replace("['labelText']", "{labelText:{attribute:'label-text'}}"));
    const explicit = await runtime.answerAppQuery({ ...rename, cursor });
    expect(explicit.value).toMatchObject({
      status: 'available', preservedAliases: { total: 1, rows: [{ name: 'label-text', bindableAttributeSource: null }] },
    });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);
