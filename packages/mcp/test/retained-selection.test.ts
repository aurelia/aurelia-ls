import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import type { SemanticRuntimeAnswer, SemanticAppDiagnosticsResult } from '@aurelia-ls/semantic-runtime';
import { createAureliaToolSession } from '../src/surface.js';
import { cli } from './support/entries.js';

const workspaceRoot = fileURLToPath(new URL('../../semantic-runtime/fixtures/pressure/template-compiler-errors/', import.meta.url));
const file = (name: string) => path.join(workspaceRoot, 'src', name + '-probe.html');
const first = file('local-bindable'), second = file('local-nested');
const query = { workspaceRoot, queryKind: 'template-diagnostics', sourceFile: { filePath: second },
  authoringTemplateLimit: 1, page: { size: 4 } };
const both = { ...query, authoringTemplateSourceFiles: [first, second] };
const narrow = { ...query, authoringTemplateSourceFiles: [second] };

function checkSecond(answer: SemanticRuntimeAnswer<SemanticAppDiagnosticsResult>) {
  expect(answer).toMatchObject({
    result: 'answered', coverage: 'complete', templateAnalysisBreadth: 'resource-local',
    page: { returnedRows: 1, totalRows: 1 },
    value: { rows: [{ diagnosticKind: 'template-compiler-error', frameworkErrorCode: 'AUR0709',
      source: { path: 'src/local-nested-probe.html' } }] },
  });
  expect(answer.diagnosticOmissions).toBeUndefined();
}

test('expert retained single and mixed-batch views recover a requested owner omitted by the old cap', async () => {
  const session = createAureliaToolSession('expert');
  const op = (name: string) => session.operations.find(t => t.name === 'aurelia_' + name)!;
  try {
    const limited = await op('app_query').invoke(both);
    expect(limited.structuredContent.value).toMatchObject({
      coverage: 'truncated', diagnosticOmissions: ['authoring-template-limit'], page: { totalRows: 0 },
    });
    const queried = await op('app_query_batch').invoke({
      workspaceRoot, authoringTemplateSourceFiles: [second], authoringTemplateLimit: 1,
      queries: [{ kind: query.queryKind, sourceFile: query.sourceFile, page: query.page },
        { kind: 'template-compilations', page: query.page }],
    });
    const rows = (queried.structuredContent.value as {
      value: { rows: { answer: SemanticRuntimeAnswer<SemanticAppDiagnosticsResult> }[] };
    }).value.rows;
    checkSecond(rows[0]!.answer);
    expect(rows[1]!.answer).toMatchObject({ result: 'answered', value: { rows: expect.arrayContaining([
      expect.objectContaining({ compilationLane: 'authoring', source: expect.objectContaining({ path: 'src/local-nested-probe.html' }) }),
    ]) } });
    const again = await op('app_query').invoke(query);
    checkSecond(again.structuredContent.value as SemanticRuntimeAnswer<SemanticAppDiagnosticsResult>);
    expect(again.content).toContainEqual({ type: 'text', text: expect.stringContaining('AUR0709') });
    const disabled = await op('app_query').invoke({
      workspaceRoot, queryKind: 'template-compilations', includeAuthoringTemplates: false, page: { size: 10 },
    });
    expect(disabled.structuredContent.value).toMatchObject({
      result: 'answered', page: { totalRows: 1 }, value: { rows: [{ compilationLane: 'app-runtime' }] },
    });
  } finally { await session.dispose(); }
}, 90_000);

test('expert line CLI: an implicit or explicit single-file request after A+B agrees with the cold owner', () => {
  const input = [both, query, narrow].map(args => JSON.stringify({ name: 'app-query', arguments: args })).join('\n');
  const answers = execFileSync(process.execPath, [cli, '--expert', '--jsonl'], {
    input, encoding: 'utf8', windowsHide: true,
  }).trimEnd().split(/\r?\n/).map(line => JSON.parse(line).value);
  expect(answers).toHaveLength(3);
  expect(answers[0]).toMatchObject({ coverage: 'truncated', page: { totalRows: 0 } });
  const cold = JSON.parse(execFileSync(process.execPath, [cli, '--expert', 'app-query', '--input', JSON.stringify(query), '--json'], {
    encoding: 'utf8', windowsHide: true,
  })).value;
  checkSecond(cold);
  for (const answer of answers.slice(1)) {
    checkSecond(answer);
    expect(answer.value.rows).toEqual(cold.value.rows);
  }
}, 120_000);
