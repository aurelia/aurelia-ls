import { expect, test } from 'vitest';
import { findingChanges, type CheckedFinding } from '../src/tasks/finding-changes.js';

function finding(start: number, patch: Partial<CheckedFinding> = {}): CheckedFinding {
  return {
    diagnosticDomain: 'typescript', diagnosticKind: 'TS2339', diagnosticAuthority: 'typescript',
    severity: 'error', phase: 'semantic', frameworkErrorCode: null, typeScriptDiagnosticCode: 2339,
    summary: "Property 'count' does not exist on type 'Parcel'.", missingInputs: [],
    source: { kind: 'typescript-node', path: 'src/desk.ts', start, end: start + 5, label: `src/desk.ts@${start}..${start + 5}` },
    ...patch,
  };
}

test('matches exact copies before considering a changed range, independent of input order', () => {
  const first = finding(7);
  const last = finding(23);
  const shifted = finding(23 + '📦'.length);
  const current = [shifted, first, first];
  for (const before of [[first, last, first], [last, first, first]]) {
    expect(findingChanges(before, current)).toEqual({
      unchanged: 2, relocated: 1, added: 0, absent: 0,
      rows: [{ kind: 'relocated', finding: shifted, previousSource: last.source }],
    });
  }
  expect(findingChanges([first, first], [first]).rows).toEqual([{ kind: 'absent', finding: first }]);
  expect(findingChanges([first], [first, first]).rows).toEqual([{ kind: 'added', finding: first }]);
});

test('does not pair ambiguous residuals by order or nearest distance', () => {
  const prior = [finding(4), finding(40)];
  const current = [finding(5), finding(41)];
  expect(findingChanges(prior, current)).toEqual({
    unchanged: 0, relocated: 2, added: 0, absent: 0,
    rows: current.map(row => ({ kind: 'relocated', finding: row, ambiguous: true })),
  });
  const next = finding(41);
  expect(findingChanges(prior, [next])).toEqual({
    unchanged: 0, relocated: 0, added: 1, absent: 2,
    rows: [
      { kind: 'added', finding: next, ambiguous: true },
      ...prior.map(row => ({ kind: 'absent', finding: row, ambiguous: true })),
    ],
  });
});

test('distinguishes changes to finding evidence even at the same offsets', () => {
  const base = finding(0);
  const changes: Partial<CheckedFinding>[] = [
    { diagnosticDomain: 'template' }, { diagnosticKind: 'TS2322' }, { diagnosticAuthority: 'semantic-runtime-product' },
    { severity: 'warning' }, { phase: 'declaration' }, { frameworkErrorCode: 'AUR0001' },
    { typeScriptDiagnosticCode: 2322 }, { summary: "Property 'name' does not exist on type 'Parcel'." },
    { missingInputs: ['template-resource'] },
    { source: { ...base.source!, path: 'src/other.ts' } },
    { source: { ...base.source!, sourceWorkspaceKey: 'peer' } },
  ];
  for (const patch of changes) {
    const updated = finding(0, patch);
    expect(findingChanges([base], [updated]).rows).toEqual([
      { kind: 'added', finding: updated }, { kind: 'absent', finding: base },
    ]);
  }
  const inputs = Object.freeze(['owner', 'component']);
  const reordered = finding(0, { missingInputs: ['component', 'owner'] });
  expect(findingChanges([finding(0, { missingInputs: inputs })], [reordered]).unchanged).toBe(1);
});

test('keeps unranged and missing carriers distinct without inventing relocations', () => {
  const unknown = finding(0, { source: null });
  for (const path of ['src/desk.ts', undefined]) {
    const left = finding(0, { source: { kind: 'context', path, label: 'Left' } });
    const right = finding(0, { source: { kind: 'context', path, label: 'Right' } });
    expect(findingChanges([left, unknown], [unknown, right])).toEqual({
      unchanged: 1, relocated: 0, added: 1, absent: 1,
      rows: [{ kind: 'added', finding: right }, { kind: 'absent', finding: left }],
    });
  }
});

test('accounts for both complete reports and leads with additions even beyond the first display page', () => {
  const noise = Array.from({ length: 60 }, (_, i) => finding(i * 16));
  const removed = finding(7, { summary: 'Parcel lacks a code.' });
  const moved = finding(1010);
  const added = finding(1016, { summary: 'Parcel lacks a status.' });
  const before = [removed, ...noise, finding(1000)];
  const after = [...noise, moved, added];
  const changes = findingChanges(before, after);
  expect(changes.rows.map(row => row.finding)).toEqual([added, moved, removed]);
  expect(changes.unchanged + changes.absent + changes.relocated).toBe(before.length);
  expect(changes.unchanged + changes.added + changes.relocated).toBe(after.length);
});
