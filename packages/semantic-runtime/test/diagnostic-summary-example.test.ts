import { expect, test } from 'vitest';
import { appDiagnosticSummaryRows } from '../src/api/app-diagnostics.js';
import type { SemanticAppDiagnosticRow } from '../src/api/contracts.js';

function row(summary: string, path?: string): SemanticAppDiagnosticRow {
  return {
    projectKey: 'example', phase: null, diagnosticDomain: 'typescript', severity: 'error',
    diagnosticKind: 'TS2322', diagnosticAuthority: 'typescript', typeScriptDiagnosticCode: 2322,
    frameworkErrorCode: null, frameworkRawErrorAuthority: null, missingInput: null, missingInputs: [],
    summary, source: path == null ? null : { kind: 'source-file-address', path, label: path },
    diagnosticIdentityHandle: null, sourceRole: null, subject: null, relatedInformation: [], suggestion: null,
    relatedQueryKind: 'typescript-diagnostics',
  };
}

test('a diagnostic example describes the first sampled source, or the first row if none has a source', () => {
  const first = row('No location');
  const next = row('Another unlocated row');
  const located = row('Number to string', 'app.ts');
  const second = row('Boolean to number', 'other.ts');
  expect(appDiagnosticSummaryRows([first, next, located, row('Different error', 'app.ts'), second]))
    .toMatchObject([{
      count: 5, sourceFileCount: 2, sampleSources: [located.source, second.source], sampleSummary: located.summary,
    }]);
  expect(appDiagnosticSummaryRows([first, next])).toMatchObject([{
    count: 2, sourceFileCount: 0, sampleSources: [], sampleSummary: first.summary,
  }]);
});
