import ts from 'typescript';
import { semanticSourceReferenceHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import type { SemanticSourceReference } from './source-reference.js';

/** Dependency evidence before project editability, overlap and source text checks. */
export interface DependencyOccurrence {
  readonly kind: 'computed' | 'observation';
  readonly source: SemanticSourceReference;
  /** A receiver alone can reserve prepare-rename until the destination is known, but is never a reference. */
  readonly state: 'exact' | 'uncertain' | 'capture' | 'receiver';
  readonly reason?: string;
}

export type DependencyOwner = 'selected' | 'unrelated' | 'ambiguous' | 'unknown';

/**
 * Ask who declares the old member on the actual receiver, including inherited properties. A mixed union
 * isn't edit authority. A wholly opaque value isn't evidence against every other member in the project.
 */
export function memberDependencyOwner(
  emission: AureliaAppWorldProjectEmission, target: SemanticSourceReference,
  family: TypeSystemRelatedMemberFamily | null | undefined, oldName: string,
) {
  const key = (file: string, start: number, end: number) => `${canonicalTypeSystemPath(file)}:${start}:${end}`;
  const selected = new Set<string>();
  const host = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, target);
  if (host && target.start != null && target.end != null) selected.add(key(host, target.start, target.end));
  for (const site of family?.references ?? []) {
    if (site.isDeclaration && site.text === oldName) selected.add(key(site.fileName, site.start, site.end));
  }
  return (receiver: ts.Type, checker = emission.typeSystem.checker): DependencyOwner => {
    let found = false;
    let other = false;
    let unknown = false;
    for (const type of receiver.isUnion() ? receiver.types : [receiver]) {
      if (type.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Never)) continue;
      if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) { unknown = true; continue; }
      const property = checkerPropertySymbol(checker, type, oldName);
      if (property == null) { other = true; continue; }
      const declarations = property.declarations;
      if (!declarations?.length) { unknown = true; continue; }
      for (const declaration of declarations) {
        const name = ts.getNameOfDeclaration(declaration);
        if (!name) { unknown = true; continue; }
        const file = name.getSourceFile().fileName;
        const start = name.getStart();
        if (selected.has(key(file, start, name.end))
          || ts.isStringLiteralLike(name) && selected.has(key(file, start + 1, name.end - 1))) found = true;
        else other = true;
      }
    }
    return found ? other || unknown ? 'ambiguous' : 'selected' : unknown ? 'unknown' : 'unrelated';
  };
}
