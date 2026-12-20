import type {
  SemanticSourceReference,
  SemanticTemplateReferenceRow,
  SemanticTemplateReferencesResult,
  SemanticTemplateRenameResult,
} from '@aurelia-ls/semantic-runtime';
import { oneLine } from './router-migration.js';

export function sourceLocation(source: SemanticSourceReference | null): string {
  if (!source) return 'location not established';
  return oneLine(source.path && source.start != null && source.end != null
    ? `${source.path}@${source.start}..${source.end}` : source.label);
}

export function referenceLine(row: SemanticTemplateReferenceRow): string {
  const alias = row.bindableAttributeSource == null ? '' : ' declared at ' + sourceLocation(row.bindableAttributeSource);
  const form = row.bindableAttributeSourceKind == null ? '' : ' (' + row.bindableAttributeSourceKind + alias + ')';
  const caveat = row.candidateReason == null ? '' : ': ' + row.candidateReason;
  return `${sourceLocation(row.source)} ${row.referenceKind} ${JSON.stringify(row.name)}${form}${caveat}`;
}

// Other unresolved candidates (including dynamic resource ownership)
// are not necessarily compiler-version questions.
export function needsCompilerReview(editBlocker: unknown) {
  return editBlocker === 'let-target-unverified' || editBlocker === 'listener-target-unverified';
}

export function renameLines(result: SemanticTemplateRenameResult & CandidatePreview, maxEdits = 20): string[] {
  const { status, reason, targetSource, edits, preservedAliases } = result;
  const lines = [
    `Rename: ${status}${reason ? ' (' + reason + ')' : ''}${targetSource ? '; target ' + sourceLocation(targetSource) : ''}.`,
  ];
  if (status !== 'available') lines.push('No edit plan. Do not treat unresolved candidates as references.');
  else if (edits.length === 0) lines.push('No edits returned. Supply newName for an edit plan.');
  else {
    lines.push('Proposed edits (half-open UTF-16 offsets; no writes):');
    for (const edit of edits.slice(0, maxEdits)) {
      lines.push(`  ${sourceLocation(edit.source)} [${edit.editKind}] ${JSON.stringify(edit.oldText)} → ${JSON.stringify(edit.newText)}`);
    }
    if (edits.length > maxEdits) lines.push(`Partial preview; read all ${edits.length} edits in structuredContent before editing.`);
  }
  if (preservedAliases?.total) {
    lines.push(`Preserve explicit public aliases (${preservedAliases.total} ${preservedAliases.total === 1 ? 'usage' : 'usages'}, not edits):`);
    for (const row of preservedAliases.rows) lines.push('  ' + referenceLine(row));
    if (preservedAliases.total > preservedAliases.rows.length) lines.push('More preserved usages: page references at the same cursor.');
  }
  return [...lines, ...candidateLines(result)];
}

interface CandidatePreview {
  readonly candidateRows: readonly SemanticTemplateReferenceRow[];
  readonly candidateCount?: number;
}

function candidateLines({ candidateRows, candidateCount = candidateRows.length }: CandidatePreview): string[] {
  if (!candidateCount) return [];
  const preview = candidateRows.slice(0, 5);
  return [
    `Unproven candidates: ${candidateCount}.`,
    ...preview.map(row => '  ' + referenceLine(row)),
    ...(candidateCount > preview.length ? [`Only the first ${preview.length} candidates shown.`] : []),
  ];
}

export function referenceLines(value: SemanticTemplateReferencesResult & CandidatePreview): string[] {
  return [
    ...(value.targetSource == null ? [] : ['Target: ' + sourceLocation(value.targetSource)]),
    ...value.rows.map(row => 'Reference: ' + referenceLine(row)),
    ...candidateLines(value),
  ];
}

/** Do not reconstruct alias semantics or edit candidates from names. */
export function editEvidence(value: unknown): string[] | null {
  if (value == null || typeof value !== 'object' || !('candidateRows' in value)
    || !Array.isArray(value.candidateRows) || !('selectedMemberName' in value)) return null;
  if ('edits' in value && Array.isArray(value.edits)) return renameLines(value as SemanticTemplateRenameResult);
  if ('rows' in value && Array.isArray(value.rows)) return referenceLines(value as SemanticTemplateReferencesResult);
  return null;
}
