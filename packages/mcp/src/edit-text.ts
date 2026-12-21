import type {
  SemanticSourceReference,
  SemanticTemplateBindingUncertainty,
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

// A row count alone cannot describe references withheld by the issuer.
// The message explains a typed fact; its wording never determines that fact.
export function editNotice(
  coverage: unknown, summary: unknown, value: { readonly reason?: unknown; readonly editBlocker?: unknown; readonly displayText?: unknown },
) {
  // Complete references can still identify a key supplied at runtime.
  if (value.reason == null && value.editBlocker == null && coverage !== 'open' && coverage !== 'truncated') return null;
  const message = value.displayText ?? summary;
  return typeof message === 'string' ? message : null;
}

// Other unresolved candidates (including dynamic resource ownership)
// are not necessarily compiler-version questions.
export function needsCompilerReview(editBlocker: unknown): editBlocker is SemanticTemplateBindingUncertainty {
  return editBlocker === 'let-target-unverified' || editBlocker === 'listener-target-unverified';
}

export function renameLines(result: SemanticTemplateRenameResult & CandidatePreview, maxEdits = 20): string[] {
  const { status, reason, targetSource, edits, preservedAliases } = result;
  const lines = [
    `Rename: ${status}${reason ? ' (' + reason + ')' : ''}${targetSource ? '; target ' + sourceLocation(targetSource) : ''}.`,
  ];
  if (status !== 'available') {
    lines.push('No edit plan. Do not treat unresolved candidates as references.');
    if (result.blockingSource) lines.push('Blocked at ' + sourceLocation(result.blockingSource)
      + (reason === 'name-conflict' ? '. Choose a name that will not capture this use.' : '.'));
  } else if (edits.length === 0) lines.push('No edits returned. Supply newName for an edit plan.');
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
  readonly editBlocker?: SemanticTemplateRenameResult['editBlocker'];
}

function candidateLines({ candidateRows, candidateCount = candidateRows.length, editBlocker }: CandidatePreview): string[] {
  const review = editBlocker === 'observation-target-unverified'
    ? ['Verify which object and path this dependency observes. Check every consumer before changing a shared key.'] : [];
  if (!candidateCount) return review;
  const preview = candidateRows.slice(0, 5);
  return [
    ...review,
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
