import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, type SemanticFrameworkSelection } from './versions.js';

export interface SemanticFrameworkInstallation {
  /** Advertised versions on non-type edges; these do not select an app-wide release. */
  readonly versions: readonly string[];
  readonly unresolved: number;
  /** Unresolved declaration-only demands, never service registrations. */
  readonly unresolvedTypes?: number;
  readonly linked: boolean;
  readonly preview: boolean;
  readonly multipleCopies: readonly string[];
  /** Distinct selected JS paths matching only the frozen preview. Not an install identity. */
  readonly freezeEntries?: number;
  /** Package names with observed differences from the frozen reference. */
  readonly differentFromFreeze?: readonly string[];
  /** Distinct JS paths matching only the candidate; not an installation identity. */
  readonly candidateEntries?: number;
  readonly differentFromCandidate?: readonly string[];
  /** Distinct selected runtime paths shared with another reference build. */
  readonly sharedEntries?: number;
  /** Requested package names Vite resolution can redirect. */
  readonly remapped?: readonly string[];
  /** Counts refer to importer edges, not unique files or rules. */
  readonly unverified: number;
  readonly conflicts: number;
  /** Distinct alternative entry files in the review, not confirmed loaded modules. */
  readonly variantIssues?: number;
  /** Distinct missing or divergent declarations, including type-only references. */
  readonly declarationIssues?: number;
  readonly summary: string;
}

/** One projection for active-only and comparison views. Never count a
 * declaration import as a runtime or borrow an explicit target's version. */
export function frameworkInstallation({ packages }: Pick<SemanticFrameworkSelection, 'packages'>): SemanticFrameworkInstallation {
  const versions = new Set<string>();
  const manifests = new Map<string, string>();
  const copies = new Set<string>();
  const shared = new Set<string>();
  const frozen = new Set<string>();
  const different = new Set<string>();
  const candidate = new Set<string>();
  const candidateDrift = new Set<string>();
  const aliases = new Set<string>();
  const mapped = new Set<string>();
  const risks = new Set<string>();
  const variants = new Set<string>();
  const declarations = new Set<string>();
  let unresolved = 0, unresolvedTypes = 0, unverified = 0, conflicts = 0;
  let linked = false, preview = false;
  for (const edge of packages) {
    if (edge.name && edge.freezeDifferences?.length) different.add(edge.name);
    if (edge.name && edge.candidateDifferences?.length) candidateDrift.add(edge.name);
    if (edge.manifest && edge.declarationIssues) {
      const owner = canonicalTypeSystemPath(edge.manifest);
      for (const file of edge.declarationIssues) declarations.add(JSON.stringify([owner, file]));
    }
    if (edge.kind === 'type') {
      if (edge.status !== 'resolved') ++unresolvedTypes;
      continue;
    }
    if (edge.status !== 'resolved') ++unresolved;
    linked ||= edge.linked;
    preview ||= edge.previewRequest === true;
    if (edge.viteRemap) aliases.add(edge.specifier);
    if (edge.tsRemap) mapped.add(edge.specifier);
    if (edge.viteAliasRisk) risks.add(edge.specifier);
    if (edge.status === 'mismatch') continue;
    if (edge.version != null) versions.add(edge.version);
    if (edge.runtimeFile && edge.build) {
      const { matches } = edge.build;
      const file = canonicalTypeSystemPath(edge.runtimeFile);
      if (matches.length > 1) shared.add(file);
      else if (matches[0] === FREEZE_PROFILE) frozen.add(file);
      else if (matches[0] === CANDIDATE_PROFILE) candidate.add(file);
    }
    if (edge.build?.state === 'unrecognized' || edge.build?.state === 'conflict') ++conflicts;
    else if (edge.build?.state !== 'matched') ++unverified;
    if (!edge.manifest || !edge.name) continue;
    const owner = canonicalTypeSystemPath(edge.manifest);
    for (const file of edge.build?.variantIssues ?? []) variants.add(JSON.stringify([owner, file]));
    const previous = manifests.get(edge.name);
    if (previous != null && previous !== owner) copies.add(edge.name);
    else manifests.set(edge.name, owner);
  }
  const sorted = [...versions].sort();
  const multipleCopies = [...copies].sort();
  const remapped = [...aliases].sort();
  const differentFromFreeze = [...different].sort();
  const differentFromCandidate = [...candidateDrift].sort();
  const summary = [
    sorted.length === 0 ? 'No established installed version.'
      : sorted.length > 1 ? 'Mixed installed versions: ' + sorted.join(', ') + '.'
      : 'Advertised version ' + sorted[0] + '.',
    ...(multipleCopies.length ? ['Multiple copies of ' + multipleCopies.join(', ') + '.'] : []),
    ...(preview ? ['A dependency requests a preview build.'] : []),
    ...(unresolved ? ['Unresolved package references: ' + unresolved + '.'] : []),
    ...(unresolvedTypes ? ['Unresolved type-only references: ' + unresolvedTypes + '.'] : []),
    ...(frozen.size ? ['Selected JS entries matching only ' + FREEZE_PROFILE + ': ' + frozen.size
      + '. The label alone cannot identify this preview.'] : []),
    ...(different.size ? ['Files missing or different from the Aurelia 2.0 preview in ' + differentFromFreeze.join(', ') + '.'] : []),
    ...(candidate.size ? ['Selected JS entries matching only ' + CANDIDATE_PROFILE + ': ' + candidate.size
      + '. The label alone cannot identify this candidate.'] : []),
    ...(candidateDrift.size ? ['Files missing or different from the Aurelia 2.0 candidate in ' + differentFromCandidate.join(', ') + '.'] : []),
    ...(conflicts ? [(frozen.size || candidate.size ? 'Imports differing from the advertised release: ' : 'Implementation conflicts: ') + conflicts + '.'] : []),
    ...(remapped.length ? ['Vite may redirect ' + remapped.join(', ') + '.'] : []),
    ...(mapped.size ? ['TypeScript and bare JavaScript resolution disagree for ' + [...mapped].sort().join(', ') + '.'] : []),
    ...(risks.size ? ['Unverified Vite alias match for ' + [...risks].sort().join(', ') + '.'] : []),
    ...(shared.size ? ['Selected JS entries shared across builds: ' + shared.size + '.'] : []),
    ...(declarations.size ? ['Declarations missing or different from the advertised release: ' + declarations.size + '.'] : []),
    ...(variants.size ? ['Entry settings or alternative files missing or changed: ' + variants.size + '.'] : []),
    ...(unverified ? ['Unverified implementation references: ' + unverified + '.'] : []),
  ].join(' ');
  return { versions: sorted, multipleCopies, unresolved, linked, preview, unverified, conflicts,
    ...(unresolvedTypes ? { unresolvedTypes } : {}),
    ...(different.size ? { differentFromFreeze } : {}),
    ...(candidateDrift.size ? { differentFromCandidate } : {}),
    ...(candidate.size ? { candidateEntries: candidate.size } : {}),
    ...(declarations.size ? { declarationIssues: declarations.size } : {}),
    ...(frozen.size ? { freezeEntries: frozen.size } : {}), sharedEntries: shared.size, remapped, variantIssues: variants.size, summary };
}
