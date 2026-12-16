import { semanticSourceReferenceHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { KernelStore } from '../kernel/store.js';
import { RuntimeExpressionAccessForm, RuntimeExpressionAccessTargetResolution } from '../runtime-expression/runtime-expression-access-use.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { runtimeWatcherProjectionControllers } from './controller-projections.js';
import { describeAddress, semanticExactSourceReference, type SemanticSourceReference } from './source-reference.js';

/**
 * A watcher on A may read B's member. Controller access uses retain that
 * declaration link, unlike a check of decorators only on B. A projected
 * read must already be covered by an exact key edit or the checker family.
 * Never turn a runtime expression span into an edit here.
 */
export function watcherRenameEvidence(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, family: TypeSystemRelatedMemberFamily | null | undefined,
  target: SemanticSourceReference, oldName: string, newName: string | null,
) {
  const key = (file: string, start: number, end: number) => `${canonicalTypeSystemPath(file)}:${start}:${end}`;
  const host = (source: SemanticSourceReference | null) =>
    semanticSourceReferenceHostPath(emission.project.workspaceRootDir, source);
  const position = (source: SemanticSourceReference | null) => {
    const file = host(source);
    return file && source?.start != null && source.end != null ? key(file, source.start, source.end) : null;
  };
  const declared = new Set<string>();
  const selected = position(target);
  if (selected) declared.add(selected);
  const covered = new Set<string>();
  for (const site of family?.references ?? []) {
    if (site.isDeclaration) declared.add(key(site.fileName, site.start, site.end));
  }
  for (const site of (newName == null ? family?.references : family?.rename.sites) ?? []) {
    covered.add(key(site.fileName, site.start, site.end));
  }

  const other = new Set<string>();
  const touched = new Set<string>();
  const missing = new Set<string>();
  for (const { controller } of runtimeWatcherProjectionControllers(emission)) {
    for (const watcher of controller.readWatchers()) {
      const expression = position(semanticExactSourceReference(describeAddress(store, watcher.sourceAddressHandle)));
      for (const use of watcher.accessUses) {
        const name = semanticExactSourceReference(describeAddress(store, use.nameSourceAddressHandle));
        const path = host(name);
        if (!path || name?.start == null || name.end == null) continue;
        const text = emission.typeSystem.readProgramSourceFileByHostPath(path)?.text.slice(name.start, name.end);
        const exact = use.targetResolution === RuntimeExpressionAccessTargetResolution.Exact;
        const nested = use.accessForm === RuntimeExpressionAccessForm.Member
          || use.accessForm === RuntimeExpressionAccessForm.MemberCall;
        const spot = key(path, name.start, name.end);
        if (!exact && nested && text === newName && newName !== oldName) {
          // A previously unresolved nested lookup may start reading the
          // proposed spelling. A root watch is checked on its owner instead.
          missing.add(spot);
          continue;
        }
        const destinations = use.targetLinks.map(link =>
          position(semanticExactSourceReference(describeAddress(store, link.declarationSourceAddressHandle)))
        );
        const related = destinations.some(site => site != null && declared.has(site));
        if (!related && text !== oldName) continue;
        const exactOther = exact && !related && destinations.length > 0 && destinations.every(site => site != null);
        if (exactOther) {
          if (expression) other.add(expression);
        } else {
          if (expression) touched.add(expression);
          if (!covered.has(spot)) missing.add(spot);
        }
      }
    }
  }
  return {
    /** Don't block A.station just because A also watches B.station. */
    unrelated(source: SemanticSourceReference | null): boolean {
      const site = position(source);
      return site != null && other.has(site) && !touched.has(site);
    },
    complete(keys: readonly SemanticSourceReference[]): boolean {
      if (!missing.size) return true;
      const edits = new Set(keys.map(position));
      for (const site of missing) if (!edits.has(site)) return false;
      return true;
    },
  };
}
