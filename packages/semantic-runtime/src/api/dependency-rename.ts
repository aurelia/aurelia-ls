import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import {
  SemanticTemplateReferenceCandidateReason, SemanticTemplateReferenceKind, SemanticTemplateRenameEditKind,
  type SemanticTemplateReferenceRow, type SemanticTemplateRenameEditRow,
} from './contracts.js';
import type { SemanticSourceReference } from './source-reference.js';
import { computedRename } from './computed-rename.js';
import { observationRename } from './observation-rename.js';
import type { DependencyOccurrence } from './dependency-occurrence.js';

/** The dependency owner decides what a key means; the client must not
 * rediscover this by treating every string in a script as a reference. */
export function dependencyRename(
  emission: AureliaAppWorldProjectEmission, target: SemanticSourceReference,
  family: TypeSystemRelatedMemberFamily | null | undefined, oldName: string, newName: string | null,
) {
  const rows: SemanticTemplateReferenceRow[] = [];
  const candidates: SemanticTemplateReferenceRow[] = [];
  const edits: SemanticTemplateRenameEditRow[] = [];
  let blocker: DependencyOccurrence | undefined;
  let receiver = false;
  const occurrences = [
    ...computedRename(emission, target, family, oldName, newName),
    ...observationRename(emission, target, family, oldName, newName),
  ];
  for (const occurrence of occurrences) {
    const { state, kind, source } = occurrence;
    if (state === 'receiver') {
      receiver = true;
      continue;
    }
    if (state === 'capture') {
      blocker = occurrence;
      continue;
    }
    const computed = kind === 'computed';
    const row: SemanticTemplateReferenceRow = {
      referenceKind: computed ? SemanticTemplateReferenceKind.ComputedDependency : SemanticTemplateReferenceKind.ObservationDependency,
      name: oldName, source, targetSource: target, definitionName: null, bindingKind: null, dependencyKinds: [],
    };
    if (state === 'uncertain') {
      blocker ??= occurrence;
      candidates.push({ ...row, candidateReason: SemanticTemplateReferenceCandidateReason.ObservationTargetUnverified });
      continue;
    }
    rows.push(row);
    if (newName != null) {
      edits.push({
        editKind: computed ? SemanticTemplateRenameEditKind.ComputedDependency : SemanticTemplateRenameEditKind.ObservationDependency,
        source, oldText: oldName, newText: newName,
      });
    }
  }
  return { rows, candidates, blocker, edits, receiver };
}

export function dependencyRefusal(occurrence: DependencyOccurrence, name: string, newName: string | null): string {
  const kind = occurrence.kind === 'computed' ? '@computed' : 'observation';
  const site = occurrence.source.label;
  const message = occurrence.state === 'capture' && newName != null
    ? `Renaming '${name}' to '${newName}' would capture an existing ${kind} dependency at ${site}.`
    : `Cannot safely change the ${kind} dependency for '${name}' at ${site}.`;
  return message + ' ' + (occurrence.reason ?? (occurrence.state === 'capture' ? 'Choose a different name.'
    : 'Make the observed property explicit and verify the receiver before renaming.'));
}
