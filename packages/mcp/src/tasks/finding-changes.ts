import { semanticSourceReferenceKey, type SemanticAppDiagnosticRow } from '@aurelia-ls/semantic-runtime';

export type CheckedFinding = Pick<SemanticAppDiagnosticRow,
  'diagnosticDomain' | 'diagnosticKind' | 'diagnosticAuthority' | 'severity' | 'phase'
  | 'frameworkErrorCode' | 'typeScriptDiagnosticCode' | 'summary' | 'missingInputs' | 'source'>;

export interface FindingChange {
  readonly kind: 'added' | 'absent' | 'relocated';
  readonly finding: CheckedFinding;
  readonly previousSource?: CheckedFinding['source'];
  readonly ambiguous?: true;
}

interface Group {
  readonly before: Map<string, CheckedFinding[]>;
  readonly after: CheckedFinding[];
}

function signature(row: CheckedFinding): string {
  const { source } = row;
  // Exact source labels can include the offsets themselves. Without an
  // authored range, preserve the entire carrier rather than inferring a move.
  const carrier = source?.path && source.start != null && source.end != null
    ? { ...source, start: undefined, end: undefined, label: '' }
    : source;
  return JSON.stringify([
    semanticSourceReferenceKey(carrier), row.diagnosticDomain, row.diagnosticKind, row.diagnosticAuthority,
    row.severity, row.phase, row.frameworkErrorCode, row.typeScriptDiagnosticCode, row.summary, row.missingInputs.toSorted(),
  ]);
}

/** Compare complete, like-scoped reports. A changed location is not proof
 * of a move, nor is an absent finding proof of a fix. Handles are answer-local. */
export function findingChanges(before: readonly CheckedFinding[], after: readonly CheckedFinding[]) {
  const groups = new Map<string, Group>();
  const locate = (row: CheckedFinding) => {
    const key = signature(row);
    let group = groups.get(key);
    if (!group) {
      group = { before: new Map(), after: [] };
      groups.set(key, group);
    }
    return { group, range: JSON.stringify([row.source?.start, row.source?.end]) };
  };
  for (const row of before) {
    const { group, range } = locate(row);
    const copies = group.before.get(range);
    if (copies) copies.push(row);
    else group.before.set(range, [row]);
  }
  let unchanged = 0;
  for (const row of after) {
    const { group, range } = locate(row);
    if (group.before.get(range)?.pop()) unchanged++;
    else group.after.push(row);
  }

  const added: FindingChange[] = [];
  const absent: FindingChange[] = [];
  const relocated: FindingChange[] = [];
  for (const group of groups.values()) {
    const prior = [...group.before.values()].flat();
    const current = group.after;
    if (prior.length === current.length) {
      if (!current.length) continue;
      const location = prior.length === 1 ? { previousSource: prior[0]!.source } : { ambiguous: true as const };
      for (const finding of current) relocated.push({ kind: 'relocated', finding, ...location });
    } else {
      // When both sides have unmatched copies, picking which one disappeared
      // would be arbitrary. Report changed locations, not individual pairings.
      const uncertain = prior.length && current.length ? { ambiguous: true as const } : {};
      for (const finding of current) added.push({ kind: 'added', finding, ...uncertain });
      for (const finding of prior) absent.push({ kind: 'absent', finding, ...uncertain });
    }
  }
  const rows: readonly FindingChange[] = added.concat(relocated, absent);
  return { rows, unchanged, added: added.length, absent: absent.length, relocated: relocated.length };
}
