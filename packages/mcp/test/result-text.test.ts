import { describe, expect, test } from 'vitest';

import { aureliaMcpResultText } from '../src/result-text.js';

describe('MCP result text', () => {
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
