import { createHash } from 'node:crypto';
import { SemanticProjectConfigurationApplicationState } from '../boot/project-configuration.js';
import type { ProjectBootFrame } from '../boot/frames.js';
import { SemanticRuntimeProjectInputAuthority } from '../kernel/project-input.js';
import { isRouterEditTarget } from '../framework/versions.js';
import type { MigrationEditDecision, MigrationEditProof, MigrationEditRefusal } from '../router/migration-edit.js';
import { sameTypeSystemSourcePath } from '../type-system/source-file-path.js';
import type { SemanticRuntimeAnswer } from './contracts.js';
import type {
  SemanticRouterMigrationEdit, SemanticRouterMigrationEditResult, SemanticRouterMigrationResult,
} from './router-migration.js';

export function migrationEditResult(
  review: SemanticRuntimeAnswer<SemanticRouterMigrationResult>, siteId: string, revision: string,
  reason: string, proof?: MigrationEditProof | MigrationEditRefusal, decision?: MigrationEditDecision,
): SemanticRouterMigrationEditResult {
  const { projectKey, projectRoot, activeProfile, totals, target, targetRevision, revision: current } = review.value;
  const stale = current !== revision || review.value.selectionProblem != null;
  const basis = { projectKey, projectRoot, activeProfile, totals, target, targetRevision, revision: current,
    inventoryBasisRevision: review.analysisBasis!.revision, siteId };
  if (!stale && decision && proof && 'edit' in proof) {
    const evidence = { ...basis, ...decision, edit: proof.edit, packageInputs: proof.packageInputs };
    const encoded = JSON.stringify(evidence);
    if (Buffer.byteLength(encoded) <= 128 * 1024) {
      return { ...evidence, status: 'proposed', proposalId: createHash('sha256').update(JSON.stringify(proof.physicalSource)).update(encoded).digest('base64url') };
    }
    reason = 'The complete placement comparison is too large for a single preview. No placements were dropped to authorize a change.';
  }
  // A filtered changed row can be vetoed by a different, unchanged
  // placement. Let the caller inspect the original comparison, never a
  // rejected candidate disguised as an executable edit.
  const placements = !stale && proof ? review.value.rows.map(entry => {
    const row = proof.placements.find(place => place.rowId === entry.id)!;
    return {
      rowId: entry.id, owner: entry.owner, placement: entry.placement ?? null,
      placementSource: entry.placementSource ?? null,
      before: row.before.outcome, after: row.after.outcome, legacy: row.legacy.outcome,
      editedBefore: null, editedAfter: null, editedLegacy: null,
    };
  }) : [];
  return {
    ...basis, status: stale ? 'stale' : 'refused', proposalId: null, reason, edit: null, preserves: [],
    tradeoffs: [], manualChecks: stale ? [] : ['Review every mount, rendered link, navigation and previous address separately.'],
    placements: Buffer.byteLength(JSON.stringify(placements)) <= 128 * 1024 ? placements : [],
  };
}

export function migrationEditProblem(
  review: SemanticRuntimeAnswer<SemanticRouterMigrationResult>, revision: string, project: ProjectBootFrame,
  projects: readonly ProjectBootFrame[],
): string | null {
  const { rows, target, selected, selectionProblem } = review.value;
  if (selectionProblem != null || revision !== review.value.revision) return 'This site or revision is stale. Refresh the router review.';
  if (!isRouterEditTarget(target)) return 'Edit review requires the corrected #2595 revision a46dfd2565 or an Aurelia 2.0 full preview (5ca34bb1f0 or 5e3888dfe6).';
  const config = project.projectConfiguration;
  if (config.exists && config.applicationState !== SemanticProjectConfigurationApplicationState.Applied) {
    return 'The selected aurelia.project.json was not fully applied. Resolve its configuration diagnostics and review again.';
  }
  if (project.sourceDiscovery?.truncated) return 'Source discovery stopped early. Review the complete project before changing a shared source.';
  if (selected.sites !== 1 || !rows.length) return 'No single authored operation was selected.';
  if (rows.length !== selected.rows) {
    const limit = review.page?.size;
    return limit != null && selected.rows > limit
      ? `This site has ${selected.rows} placements. One edit review supports at most ${limit}; inspect the full placement list manually.`
      : `Only ${rows.length} of ${selected.rows} placements fit the edit evidence budget. Review all placements before changing this site.`;
  }
  const omissions = [...new Set(rows.flatMap(row => row.omissions))];
  if (omissions.length) {
    return `The placement evidence omits or shortens ${omissions.join(', ')}. A change requires complete evidence at every mount.`;
  }
  const rejected = rows.find(row => row.status !== 'changed' && row.status !== 'unchanged');
  if (rejected) return rejected.reason;
  if (!selected.changed) return 'There is no changed navigation at this site.';
  const { filePath } = rows[0]!.source;
  const owners = projects.filter(item => item.sourceOwnership.resolvePath(filePath).kind !== 'absent');
  if (owners.length !== 1 || owners[0]!.projectKey !== project.projectKey
    || project.sourceOwnership.resolvePath(filePath).kind !== 'resolved') {
    return 'Only a source owned uniquely by this project can be changed. Check shared modules or external registrations.';
  }
  return null;
}

/** Never fall through to a fresh filesystem authority during a trial. The
 * overlay has its own input clock and private kernel. All other reads go
 * through the captured generation, whose original bytes are the live proof. */
export function migrationTrialProject(project: ProjectBootFrame, edit: SemanticRouterMigrationEdit, text: string) {
  const { host } = project.inputGeneration;
  const { source, newText } = edit;
  const edited = text.slice(0, source.start) + newText + text.slice(source.end);
  const authority = new SemanticRuntimeProjectInputAuthority({
    readFile: file => sameTypeSystemSourcePath(file, source.filePath) ? edited : host.readFile(file),
    fileExists: file => host.fileExists(file),
    directoryExists: dir => host.directoryExists(dir),
    readDirectory: dir => host.readDirectory(dir),
    realpath: file => host.realpath(file),
    matchFiles: (...args) => host.matchFiles(...args),
  });
  return project.forInputGeneration(authority.capture(project));
}
