import path from 'node:path';
import { expect, test } from 'vitest';
import type { SemanticRuntimeAnswer, SemanticRuntimeAppQueryBatchResult } from '@aurelia-ls/semantic-runtime';
import { routerReviewApp } from '../../semantic-runtime/test/support/router-review-app.js';
import { AureliaMcpSemanticRuntimeAdapter } from '../src/runtime-adapter.js';
import { aureliaToolOperations } from '../src/tools.js';
import { expertBatch } from '../src/query-guidance.js';

const markup = '<em>${title}</em> <b>${count}</b>';
const budgetNotice = /Diagnostic coverage: truncated\..*authoring template limit/i;
const partial = {
  coverage: 'truncated', diagnosticOmissions: ['authoring-template-limit'],
  value: { displayText: expect.stringMatching(budgetNotice) },
};

test('diagnostic coverage follows the compiled owners, not page fullness, a batch envelope or the requested cap', async () => {
  const app = routerReviewApp();
  const adapter = new AureliaMcpSemanticRuntimeAdapter();
  const tools = aureliaToolOperations(adapter);
  const scope = {
    workspaceRoot: app.root, analysisDepth: 'binding-observation', appRetention: 'retain-app',
    includeAuthoringTemplates: true, authoringTemplateLimit: 1,
  };
  const sourceFile = { filePath: path.join(app.root, 'tiles.html') };
  const selected = { sourceFile, sourceFilePath: sourceFile.filePath };
  const page = { size: 0 };
  const member = (name: string) => expect.objectContaining({
    diagnosticKind: 'missing-expression-member',
    source: expect.objectContaining({ path: 'tiles.html', start: markup.indexOf(name), end: markup.indexOf(name) + name.length }),
  });
  async function ask(name: string, input: object) {
    const tool = tools.find(t => t.name === 'aurelia_' + name)!;
    const result = await tool.invoke({ ...scope, ...input });
    const text = result.content.filter(row => row.type === 'text').map(row => row.text).join('\n');
    const answer = result.structuredContent.value as SemanticRuntimeAnswer<unknown>;
    expect(answer.result, text).toBe('answered');
    return { answer, text };
  }
  try {
    // Two standalone owners in one TS file share one HTML file. Each is
    // missing a different member; counting visited files cannot prove coverage.
    app.save('app.ts', `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
import template from './app.html';
import './tiles';
@customElement({ name: 'tiles-app', template }) export class App {}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
    app.save('app.html', '<main>Home</main>');
    app.save('tiles.ts', `import { customElement } from '@aurelia/runtime-html';
import template from './tiles.html';
@customElement({ name: 'alpha-tile', template }) export class Alpha { title='Hi'; }
@customElement({ name: 'beta-tile', template }) export class Beta { count=1; }`);
    app.save('tiles.html', markup);

    const none = await ask('app_diagnostics', { ...selected, authoringTemplateLimit: 0 });
    expect(none.answer).toMatchObject({
      page: { totalRows: 0 }, value: { rows: [], presentation: { complete: true } },
    });
    expect(none.text).toContain('Page: returned 0 of 0');
    expect(none.text).not.toContain('Pressure: no app diagnostics');

    const limited = await ask('app_diagnostics', selected);
    expect(limited.answer).toMatchObject({
      coverage: 'truncated', page: { totalRows: 1 },
      value: { rows: [member('count')], presentation: { complete: true } },
    });
    const emptyPage = await ask('app_query', { queryKind: 'app-diagnostics', ...selected, page });
    expect(emptyPage.answer).toMatchObject({ value: { presentation: { complete: false } } });
    const summary = await ask('diagnostic_overview', { ...selected, page });
    expect(summary.answer).toMatchObject({ value: { totalDiagnosticRows: 1 } });
    const template = await ask('template_diagnostics', { sourceFile, page });
    for (const result of [emptyPage, summary, template]) {
      expect(result.answer).toMatchObject({ page: { totalRows: 1, returnedRows: 0 }, value: { rows: [] } });
      expect(result.text).toContain('Page: returned 0 of 1');
    }
    const overview = await ask('app_overview', {});
    expect(overview.answer).toMatchObject({ value: { diagnostics: partial } });
    for (const { answer, text } of [none, limited, emptyPage, summary, template, overview]) {
      expect(answer).toMatchObject(partial);
      expect(text).toContain('coverage=truncated');
      expect(text).toMatch(budgetNotice);
      expect(text).not.toContain('Source discovery stopped');
    }

    const batch = await ask('app_query_batch', { queries: [
      { kind: 'app-diagnostics', sourceFile, page },
      { kind: 'app-diagnostic-summary', sourceFile, page },
      { kind: 'template-diagnostics', sourceFile, page },
      { kind: 'app-overview' },
      { kind: 'app-diagnostics', sourceFile: { filePath: 'app.html' }, page },
    ] });
    expect(batch.answer).toMatchObject({
      coverage: 'complete',
      value: { rows: [
        { answer: partial }, { answer: partial }, { answer: partial }, { answer: partial },
        { answer: { coverage: 'complete', page: { totalRows: 0 } } },
      ] },
    });
    expect(batch.text).toContain('Child exceptions (4)');
    const warnings = batch.text.split('\n').filter(line => budgetNotice.test(line));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('#1 app-diagnostics, #2 app-diagnostic-summary, #3 template-diagnostics, #4 app-overview');
    expect(warnings[0]).not.toContain('#5');

    // Neither the eight preview rows nor eight earlier exceptions may hide a
    // real omission. A cursor refusal isn't another partial diagnostic.
    const invalid = { kind: 'app-diagnostics', sourceFile, page: { cursor: 'not-a-cursor' } };
    const late = await ask('app_query_batch', { queries: [
      ...Array.from({ length: 8 }, () => invalid),
      ...Array.from({ length: 9 }, () => ({ kind: 'app-diagnostics', sourceFile, page })),
    ] });
    const issued = late.answer.value as SemanticRuntimeAppQueryBatchResult;
    for (const { answer } of issued.rows.slice(0, 8)) {
      expect(answer).toMatchObject({ result: 'invalid', coverage: 'not-applicable' });
      expect(answer).not.toHaveProperty('diagnosticOmissions');
      expect(answer.value).not.toMatchObject({ displayText: expect.stringMatching(budgetNotice) });
    }
    for (const { answer } of issued.rows.slice(8)) expect(answer).toMatchObject(partial);
    expect(issued.displayText).not.toContain('Diagnostics: returned');
    expect(issued.displayText).toContain('#9 app-diagnostics');
    expect(issued.displayText).toContain('#16 app-diagnostics, +1 more: Diagnostic coverage: truncated.');
    expect(late.text.match(/authoring template limit/gi)).toHaveLength(1);
    expect(expertBatch({ ...late.answer, value: issued }).value).toBe(issued);

    // Reusing the wider graph is valid. Even an empty page of that graph
    // covers both owners; presentation.complete still describes the page.
    const all = await ask('app_diagnostics', { ...selected, authoringTemplateLimit: undefined });
    expect(all.answer).toMatchObject({
      coverage: 'complete', page: { totalRows: 2 },
      value: { rows: expect.arrayContaining([member('title'), member('count')]) },
    });
    const warm = await ask('app_diagnostics', { ...selected, page });
    expect(warm.answer).toMatchObject({
      coverage: 'complete', page: { returnedRows: 0, totalRows: 2 },
      value: { rows: [], presentation: { complete: false } },
    });
    expect(warm.text).toContain('Page: returned 0 of 2');
    expect(warm.text).not.toContain('coverage=truncated');
    expect(warm.text).not.toMatch(budgetNotice);
    expect(warm.answer).not.toHaveProperty('diagnosticOmissions');
  } finally {
    await adapter.dispose();
    app.dispose();
  }
}, 90_000);
