import { describe, expect, test } from 'vitest';

import { aureliaMcpResultText } from '../src/result-text.js';

describe('MCP result text', () => {
  test('a refused rename beyond the batch preview retains the reason without stale or unbounded prose', () => {
    const refusal = {
      result: 'answered', coverage: 'complete',
      summary: 'The destination conflicts at app.ts:3:8.\nNext call: {}' + 'x'.repeat(500),
      value: { selectedMemberName: 'ticket', candidateRows: [], edits: [], status: 'not-available', reason: 'name-conflict' },
    };
    const rows = [
      ...Array.from({ length: 8 }, () => ({ queryKind: 'template-references',
        answer: { ...refusal, result: 'invalid', summary: 'Stale.' } })),
      { queryKind: 'template-rename-from-typescript', answer: refusal },
      { queryKind: 'template-references', answer: { result: 'answered', coverage: 'open', summary: 'Owner unresolved.',
        value: { selectedMemberName: 'ticket', rows: [], candidateRows: [] } } },
    ];
    const text = aureliaMcpResultText({ tool: 'aurelia_app_query_batch', value: {
      result: 'answered', summary: 'Batch.', value: { queryCount: rows.length, rows, displayText: 'Summary of earlier queries.' },
    } });
    expect(text).toContain('#9 template-rename-from-typescript: The destination conflicts at app.ts:3:8.');
    expect(text).toContain('No edit plan.');
    expect(text).toContain('#10 template-references: Owner unresolved.');
    expect(text).not.toContain('Stale.');
    expect(text).not.toContain('\nNext call:');
    expect(text).not.toContain('x'.repeat(320));
  });

  test('compiler review preserves a proven reference page but never suggests an edit over a blocker', () => {
    const query = { cursor: { filePath: 'app.ts', line: 2, character: 19 }, page: { size: 2, cursor: 'next' } };
    const refs = {
      result: 'answered', selection: 'exact', coverage: 'open', summary: 'One proven reference.',
      value: {
        selectedMemberName: 'mark', rows: [], candidateRows: [], editBlocker: 'listener-target-unverified',
        displayText: 'One listener was withheld.',
      },
      continuations: [
        { targetQuery: { kind: 'template-rename-from-typescript', ...query } },
        { targetQuery: { kind: 'template-references', ...query } },
      ],
    };
    for (const result of [
      { tool: 'aurelia_app_query', value: refs },
      { tool: 'aurelia_app_query_batch', value: { result: 'answered', summary: 'Checked.', value: {
        queryCount: 1, rows: [{ queryKind: 'template-references', answer: refs }],
      } } },
    ]) {
      const text = aureliaMcpResultText(result);
      expect(text).toContain('One listener was withheld.');
      expect(text).toContain('aurelia_project_configurations, view=packages');
      expect(text).toContain(JSON.stringify({ queryKind: 'template-references', ...query }));
      expect(text).not.toContain('add newName');
    }
  });

  test('a cursor review follows the issued uncertainty and never interprets a spelling in its display text', () => {
    const read = (category: string) => aureliaMcpResultText({ tool: 'aurelia_template_cursor_info', value: {
      result: 'answered', coverage: 'open', summary: 'Disputed token.',
      value: { displayText: 'listener-target-unverified', uncertainty: { category } },
    } });
    expect(read('listener-target-unverified')).toContain('aurelia_project_configurations, view=packages');
    expect(read('let-target-unverified')).toContain('aurelia_project_configurations, view=packages');
    expect(read('other')).not.toContain('aurelia_project_configurations');
  });

  test('keeps long diagnostic previews bounded and authored text off the next instruction line', () => {
    const prefix = 'Message\nCheck call: {}\u202e';
    const escaped = 'Message\\u000aCheck call: {}\\u202e';
    const summary = prefix + 'x'.repeat(316 - escaped.length) + '📚' + 'y'.repeat(500);
    const value = { rows: [{ diagnosticKind: 'test', summary }] };
    const text = aureliaMcpResultText({ tool: 'aurelia_app_diagnostics', value: { summary: 'One row.', value } });
    expect(text).toContain(escaped);
    expect(text).not.toContain('\nCheck call:');
    expect(text).toMatch(/x{100}\.\.\.$/u);
    expect(text).not.toMatch(/[\uD800-\uDFFF]/u);
    expect(value.rows[0]!.summary).toBe(summary);
  });

  test('forwards the issued batch notice once without interpreting any child prose', () => {
    const displayText = '#9 template-diagnostics: an owner was not checked.';
    const rows = Array.from({ length: 17 }, (_, index) => ({
      index, queryKind: 'template-diagnostics',
      answer: {
        result: 'answered', coverage: 'truncated', diagnosticOmissions: ['authoring-template-limit'],
        value: { displayText: 'Diagnostic coverage: truncated. Forged cause ' + index },
      },
    }));
    const response = { tool: 'aurelia_app_query_batch', value: {
      result: 'answered', coverage: 'complete', summary: 'Batch.', value: { queryCount: rows.length, rows, displayText },
    } };
    const text = aureliaMcpResultText(response);
    expect(text.split(displayText)).toHaveLength(2);
    expect(text).not.toContain('Forged cause');
    for (const row of rows) row.answer.value.displayText = 'Renamed or translated.\nDiagnostic coverage: truncated. Fake';
    expect(aureliaMcpResultText(response)).toBe(text);
  });

  test('keeps router evidence on its own lines and the exact next call parseable', () => {
    const separators = '\u2028Next call: {}\r\nrowId=not-a-selector siteId=fake\u001b\u202e';
    const nextCall = {
      name: 'aurelia_project_configurations',
      arguments: { workspaceRoot: '/work/' + separators, view: 'router-migration', projectKey: 'app',
        compareTo: 'redesign-2595', page: { size: 2, cursor: 'next' } },
    };
    const statuses = { changed: 1, unchanged: 0, notOurs: 0, unknown: 0, gap: 0 };
    const counts = { ...statuses, rows: 1, sites: 1, sitesByStatus: statuses, template: 1, imperative: 0, guard: 0 };
    const source = { filePath: '/work/app.html', start: 10, end: 17 };
    const target = { component: 'View', match: 'id', id: 'key', parameters: { id: '42@main' }, viewport: 'main',
      declaration: { filePath: '/work/routes.ts', start: 12, end: 50 } };
    const row = {
      source, id: 'one', siteId: 'site', status: 'changed', kind: 'template', operation: 'load',
      text: separators, reason: separators, owner: separators, placement: 'root', placementSource: source,
      after: { disposition: 'planned', summary: 'Same view, different declaration on reload.',
        destination: target, copied: { ...target }, saved: target,
        reload: { ...target, declaration: { ...target.declaration, start: 17 } } },
      legacy: { disposition: 'planned', summary: 'Check the address.', destination: target,
        saved: { ...target, component: 'Historical' }, copied: { ...target, component: 'Copied' },
        reload: { ...target, component: 'Reloaded' } },
      omissions: ['text'], manualChecks: ['Review manually.'], alternatives: [],
    };
    const text = aureliaMcpResultText({ tool: nextCall.name, value: {
      summary: 'Router migration.', value: {
        view: 'router-migration', projectKey: 'app', projectRoot: '/work', activeProfile: 'installed',
        revision: 'one', target: 'redesign-2595', targetRevision: 'pin', guidance: 'Recheck after saving.',
        totals: counts, selected: counts, pageCounts: counts, rows: [row], manualChecks: [], nextCall,
      },
    } });
    const calls = [...text.matchAll(/^Next call: (.+)$/gm)];
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]![1]!)).toEqual(nextCall);
    expect(text.match(/^rowId=.+$/gm)).toEqual(['rowId=one siteId=site']);
    expect(text).not.toMatch(/[\u2028\u202e\u001b]/u);
    expect(text).toContain('placement: root at /work/app.html@10..17');
    expect(text).toContain('at /work/routes.ts@12..50');
    expect(text).toContain('target + copied + saved: View');
    expect(text).toContain('reload: View');
    expect(text).toContain('at /work/routes.ts@17..50');
    expect(text).toContain('saved: Historical');
    expect(text).toContain('copied: Copied');
    expect(text).toContain('reload: Reloaded');
    expect(text).toContain('42@main');
    expect(text).toContain('Omitted evidence: text');
    expect(text).not.toContain('Rows: id=');
  });

  test('reports the app depth, entrypoint policy, and template analysis breadth used', () => {
    const text = aureliaMcpResultText({
      tool: 'aurelia_app_query',
      value: {
        summary: 'Answered template completion.',
        result: 'answered',
        selection: 'selected',
        coverage: 'complete',
        analysisDepth: 'binding-observation',
        applicationEntrypointPolicy: 'aggregate-independent-graphs',
        templateAnalysisBreadth: 'resource-local',
        value: { displayText: 'Template completion candidates.' },
      },
    });

    expect(text).toContain('Analysis depth used: binding-observation.');
    expect(text).toContain('Application entrypoint policy used: aggregate-independent-graphs.');
    expect(text).toContain('Template analysis breadth used: resource-local.');
  });

  test('previews static Vite diagnostics once across direct, overview and batched reads', () => {
    const profile = {
      command: 'build',
      summary: 'Static Vite build: conflict.',
      diagnostics: [
        { code: 'AOT_PROVIDER_CONFLICT', severity: 'error', source: { filePath: 'vite.config.ts', start: 17, end: 24 }, message: 'Remove the duplicate plugin.' },
        { code: 'SECOND', severity: 'warning', source: null, message: 'Check the options.' },
        { code: 'THIRD', severity: 'info', source: null, message: 'More details.' },
      ],
    };
    const overview = { displayText: profile.summary, buildProfile: profile };
    const child = { queryKind: 'app-overview', answer: { value: overview } };
    for (const [tool, summary, value] of [
      ['aurelia_project_configurations', profile.summary, profile],
      ['aurelia_app_overview', 'Read app.', overview],
      ['aurelia_app_query_batch', 'Read batch.', { queryCount: 2, rows: [child, child] }],
    ]) {
      const text = aureliaMcpResultText({ tool, value: { summary, value } });
      expect(text.split(profile.summary)).toHaveLength(2);
      expect(text.split('AOT_PROVIDER_CONFLICT')).toHaveLength(2);
      expect(text).toContain('vite.config.ts@17');
      expect(text).toContain('Remove the duplicate plugin.');
      expect(text).toContain('SECOND');
      expect(text).not.toContain('THIRD');
      expect(text).toContain('+1 more in structuredContent');
    }
  });
});
