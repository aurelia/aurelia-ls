import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticTemplateReferencesResult, SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { routerReviewApp } from './support/router-review-app.js';

function setup(statement: string, withDraft = false) {
  const fixture = routerReviewApp();
  const { root, save } = fixture;
  const member = 'caption';
  const base = "export class Ledger { caption = 'posted'; }";
  const invoice = '<b>📦 ${caption}</b>';
  const draft = '<em>${caption}</em>';
  save('ledger.ts', base);
  save('app.ts', [
    "import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';",
    "import template from './app.html';",
    "import { Invoice } from './invoice';",
    "import { Statement } from './statement';",
    "@customElement({ name: 'desk-app', dependencies: [Invoice, Statement], template }) export class Desk {}",
    "new Aurelia().register(StandardConfiguration).app({ host: document.body, component: Desk }).start();",
  ].join('\n'));
  save('app.html', '<invoice-row></invoice-row><statement-row></statement-row>');
  function component(name: string, html: string) {
    const file = name.toLowerCase();
    save(file + '.ts', [
      "import { customElement } from '@aurelia/runtime-html';",
      "import { Ledger } from './ledger';",
      `import template from './${file}.html';`,
      `@customElement({ name: '${file}-row', template }) export class ${name} extends Ledger {}`,
    ].join('\n'));
    save(file + '.html', html);
  }
  component('Invoice', invoice);
  component('Statement', statement);
  if (withDraft) component('Draft', draft);

  const filePath = path.join(root, 'invoice.html');
  const position = invoice.indexOf(member) + 1;
  const query = {
    analysisDepth: 'binding-observation', appRetention: 'retain-app', includeAuthoringTemplates: true,
    sourceFilePath: filePath, inquiryProfile: 'lsp-cursor', diagnosticProjection: 'type-projection',
  } as const;
  const cursor = { filePath, line: 0, character: position, offset: position };
  const expected = (file: string, text: string) => {
    const start = text.indexOf(member);
    return { path: file, start, end: start + member.length };
  };
  return {
    ...fixture, query, cursor,
    uses: [
      ...(withDraft ? [expected('draft.html', draft)] : []),
      expected('invoice.html', invoice), expected('ledger.ts', base), expected('statement.html', statement),
    ],
  };
}

test('renaming from a diagnosed template refuses capture by a sibling repeat local', async () => {
  const { root, query, cursor, uses, dispose } = setup(
    '<template repeat.for="summary of [1,2]"><p>${caption} ${summary}</p></template>',
  );
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    expect(await runtime.answerAppQuery({
      ...query, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics',
      sourceFile: { filePath: cursor.filePath }, page: { size: 200 },
    })).toMatchObject({ result: 'answered', value: { rows: [] } });
    const rename = (newName: string) => runtime.answerAppQuery({ ...query, kind: 'template-rename', cursor, newName });
    expect(await rename('summary')).toMatchObject({
      result: 'answered', value: { status: 'not-available', reason: 'name-conflict', edits: [] },
    });
    const safe = (await rename('heading')).value as SemanticTemplateRenameResult;
    expect(safe.status).toBe('available');
    expect(safe.edits.map(edit => ({ source: edit.source, from: edit.oldText, to: edit.newText })))
      .toMatchObject(uses.map(source => ({ source, from: 'caption', to: 'heading' })));
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('references after a member hover include both another active consumer and a dormant one', async () => {
  const { root, query, cursor, uses, dispose } = setup('<p>${caption}</p>', true);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    expect(await runtime.answerAppQuery({ ...query, kind: 'template-cursor-info', cursor }))
      .toMatchObject({ result: 'answered', value: { selectedMember: { name: 'caption' } } });
    const local = async () => runtime.answerAppQuery({
      ...query, kind: 'template-references', cursor, includeDeclaration: true, originDocumentOnly: true, page: { size: 200 },
    });
    const checkLocal = async () => {
      const current = await local();
      expect(current.result).toBe('answered');
      expect((current.value as SemanticTemplateReferencesResult).rows.map(row => row.source)).toMatchObject([uses[1]!]);
    };
    await checkLocal();
    const answer = await runtime.answerAppQuery({
      ...query, kind: 'template-references', cursor, includeDeclaration: true, page: { size: 200 },
    });
    expect(answer).toMatchObject({ result: 'answered', coverage: 'complete', value: { candidateRows: [] } });
    const result = answer.value as SemanticTemplateReferencesResult;
    expect(result.rows.map(row => row.source)).toMatchObject(uses);
    await checkLocal();
    expect((await runtime.answerAppQuery({
      ...query, kind: 'template-rename', cursor, originDocumentOnly: true,
    })).result).toBe('unsupported');
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('file-local references in script keep script uses but never borrow the template list', async () => {
  const { root, save, query, dispose } = setup('<p>${caption}</p>');
  const source = "export class Ledger { caption = 'posted'; read() { return this.caption; } }";
  save('ledger.ts', source);
  const file = path.join(root, 'ledger.ts');
  const at = source.indexOf('caption') + 1;
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const local = await runtime.answerAppQuery({
      ...query, kind: 'template-references', sourceFilePath: file, includeDeclaration: true,
      originDocumentOnly: true, cursor: { filePath: file, line: 0, character: at, offset: at },
    });
    expect(local.result).toBe('answered');
    const rows = (local.value as SemanticTemplateReferencesResult).rows;
    expect(rows.map(row => row.source)).toMatchObject([
      { path: 'ledger.ts', start: source.indexOf('caption') },
      { path: 'ledger.ts', start: source.lastIndexOf('caption') },
    ]);
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
