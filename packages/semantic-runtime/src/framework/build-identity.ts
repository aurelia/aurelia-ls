import path from 'node:path';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import type { SemanticRuntimeInputReadScope } from '../kernel/project-input.js';
import type { ProjectPackageEdge } from '../project-analysis/project-module-resolution.js';
import { declarationBuilds, entryLayouts, frameworkBuilds } from './build-catalog.js';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, isFullPreview, type FullPreview, type SemanticFrameworkBuild, type SemanticFrameworkPackage, type SemanticFrameworkSelection } from './versions.js';

type Entry = (typeof frameworkBuilds)[string];
function indexByPackage(catalog: typeof frameworkBuilds) {
  const index = new Map<string, Map<string, Entry>>();
  for (const [file, entries] of Object.entries(catalog)) {
    const offset = file.indexOf('/dist/');
    const name = file.slice(0, offset);
    if (!index.has(name)) index.set(name, new Map());
    index.get(name)!.set(file.slice(offset + 1), entries);
  }
  return index;
}
const byPackage = indexByPackage(frameworkBuilds);
const typesByPackage = indexByPackage(declarationBuilds);
const noMatches: readonly string[] = Object.freeze([]);

// Shape-checked consumers can use declarations absent from the published
// digest ledger. When TS redirects a second package ID to the first tree,
// compare just those physical leaves. Equality is not a version detector.
const consumerLeaves = new Map([
  ['@aurelia/runtime-html', ['binding/property-binding', 'resources/custom-attribute', 'resources/template-controllers/repeat']],
  ['@aurelia/kernel', ['utilities']],
  ['@aurelia/router', ['instructions']],
  ['@aurelia/route-recognizer', ['index']],
]);

export function divergentConsumerDeclarations(
  packages: readonly SemanticFrameworkPackage[],
  inputs: SemanticRuntimeInputReadScope,
): ReadonlySet<string> {
  const groups = new Map<string, Set<string>>();
  const different = new Set<string>();
  for (const edge of packages) {
    if (!edge.name || !edge.manifest || !edge.version || !consumerLeaves.has(edge.name)) continue;
    const id = edge.name + '@' + edge.version;
    const roots = groups.get(id) ?? new Set<string>();
    roots.add(path.dirname(edge.manifest));
    groups.set(id, roots);
  }
  for (const [id, roots] of groups) {
    if (roots.size < 2) continue;
    const name = id.slice(0, id.lastIndexOf('@'));
    for (const stem of consumerLeaves.get(name)!) {
      const files = [...roots].map(root => path.join(root, 'dist/types', stem + '.d.ts'));
      const digests = new Set(files.map(file => inputs.readFileContentDigest(file)));
      if (digests.size > 1) for (const file of files) different.add(canonicalTypeSystemPath(file));
    }
  }
  return different;
}

function unavailable(reason: string): SemanticFrameworkBuild {
  return Object.freeze({ state: 'unavailable', matches: noMatches, reason });
}

/** Only an entry belonging to the selected owner can corroborate that edge.
 * Conditional variants are independent. Never probe a different copy just
 * because it is present, and never run an installed package to identify it. */
export function frameworkBuild(
  edge: Pick<ProjectPackageEdge, 'name' | 'runtimeFile' | 'locator' | 'manifest'>,
  version: string | null,
  inputs: Pick<SemanticRuntimeInputReadScope, 'readFileContentDigest'>,
): SemanticFrameworkBuild | undefined {
  const { name, runtimeFile, locator, manifest } = edge;
  const entries = name == null ? undefined : byPackage.get(name);
  if (!entries) return undefined;
  if (!runtimeFile || !manifest) return unavailable('No JavaScript entry was resolved for this package.');

  // With preserveSymlinks the resolved file can use the importer's logical
  // locator while the manifest still names the physical package instance.
  const owner = path.dirname(manifest);
  const relative = (root: string) => path.relative(root, runtimeFile).split(path.sep).join('/');
  const candidates = entries.get(relative(owner)) ?? (locator == null ? undefined : entries.get(relative(locator)));

  const digest = inputs.readFileContentDigest(runtimeFile);
  if (digest == null) return unavailable('The selected JavaScript entry could not be read.');
  // Changing the export path must not confer more authority than using
  // an altered file in place. A renamed file can still be byte-identical.
  const matches = candidates ? candidates[digest]
    : [...new Set([...entries.values()].flatMap(entry => entry[digest] ?? []))];
  if (version == null || !layouts.has(name + '@' + version)) {
    // A future release can legitimately reuse a file. Without its reference
    // entry there is no way to establish either a match or a contradiction.
    return Object.freeze({
      state: 'unavailable', matches: Object.freeze(matches ?? []),
      reason: 'No reference files for the advertised version.'
        + (matches?.length ? ' The same entry occurs in ' + matches.join(', ') + '.' : ''),
    });
  }
  if (!matches?.length) {
    return Object.freeze({
      state: 'unrecognized', matches: noMatches,
      reason: 'The selected entry differs from every catalogued build. Check for a preview, local build or patch.',
    });
  }
  if (!matches.includes(version)) {
    return Object.freeze({
      state: 'conflict', matches: Object.freeze(matches),
      reason: matches.some(isFullPreview)
        ? 'The entry matches ' + matches.join(', ') + ', not the advertised release. This does not identify the rest of the install.'
        : 'The entry matches ' + matches.join(', ') + ', not the advertised version. Verify the installed build.',
    });
  }
  return Object.freeze({
    state: 'matched', matches: Object.freeze(matches),
    reason: !candidates ? 'This custom path has the same implementation text as a reference entry in ' + matches.join(', ') + '.'
      : matches.length === 1 ? 'The selected entry matches the published ' + version + ' file.'
        : 'This entry is identical in ' + matches.join(', ') + '. It cannot distinguish those builds.',
  });
}

const layouts = new Map<string, string>();
for (const layout of entryLayouts) {
  const shape = JSON.stringify(layout.fields);
  for (const entry of layout.packages) layouts.set(entry, shape);
}

function referenceEntryLayout(manifest: string | undefined, name: string, version: string): boolean {
  if (!manifest) return false;
  try {
    const value: unknown = JSON.parse(manifest);
    if (value == null || typeof value !== 'object' || Array.isArray(value)) return false;
    const { main, module, browser, exports } = value as Record<string, unknown>;
    return layouts.get(name + '@' + version) === JSON.stringify([main, module, browser, exports]);
  } catch {
    return false;
  }
}

/** Only inspect the fixed catalog below the resolved physical package.
 * Don't follow unexpected redirects or installed custom export paths. */
function inspectFiles(
  inputs: SemanticRuntimeInputReadScope,
  manifest: string,
  entries: ReadonlyMap<string, Entry> | undefined,
  reference: string,
  signal?: AbortSignal,
  except?: string,
) {
  const files: string[] = [];
  const issues: string[] = [];
  if (!entries) return { files, issues };
  const owner = path.dirname(manifest);
  for (const [file, hashes] of entries) {
    signal?.throwIfAborted();
    const candidate = path.join(owner, file);
    if (!Object.values(hashes).some(versions => versions.includes(reference))) continue;
    const local = path.normalize(inputs.host.realpath(candidate)) === candidate;
    if (candidate === except && local) continue;
    files.push(file);
    const digest = local ? inputs.readFileContentDigest(candidate) : undefined;
    if (!digest || !hashes[digest]?.includes(reference)) issues.push(file);
  }
  return { files, issues };
}

/** Declaration contracts are independent of JS ownership. Never use a
 * declaration import to promote a compiler or infer preview activation.
 * Check only catalogued files in the exact resolved package. */
export function frameworkDeclarationInspector(inputs: SemanticRuntimeInputReadScope) {
  const inspected = new Map<string, readonly string[]>();
  return (row: SemanticFrameworkPackage): SemanticFrameworkPackage => {
    const { name, version, manifest, status } = row;
    if (!name || !version || !manifest || status !== 'resolved') return row;
    const entries = typesByPackage.get(name);
    if (!entries) return row;
    let issues = inspected.get(manifest);
    if (!issues) {
      issues = Object.freeze(inspectFiles(inputs, manifest, entries, version).issues);
      inspected.set(manifest, issues);
    }
    return issues.length === 0 ? row : Object.freeze({ ...row, declarationIssues: issues });
  };
}

/** A conditional export can select a different development file even when
 * the analyzer resolves the published production entry. Inspect entries
 * within a single package instance, never execute a resolver or bundler. */
export function frameworkEntryInspector(
  inputs: SemanticRuntimeInputReadScope, signal?: AbortSignal, defer?: Set<SemanticFrameworkBuild>,
) {
  const inspected = new Map<string, SemanticFrameworkBuild>();
  return (row: SemanticFrameworkPackage): SemanticFrameworkPackage => {
    const { name, version, build, manifest, runtimeFile } = row;
    if (!name || !version || !manifest || !runtimeFile || !build || build.variantFiles || build.variantIssues) return row;
    // A freeze-only file contradicts RC.2 but can still be checked for a
    // mixed development build. Never check it against the RC.2 layout.
    const reference = build.state === 'matched' ? version
      : build.state === 'conflict' ? build.matches.find(isFullPreview) : null;
    if (!reference) return row;
    if (defer) {
      defer.add(build);
      return row;
    }
    // Importer edges stay separate. Identical entry evidence for this
    // concrete file and interpretation can be retained once per review.
    const key = JSON.stringify([manifest, runtimeFile, reference, build.state, build.reason]);
    let result = inspected.get(key);
    if (!result) {
      const { files, issues: found } = inspectFiles(inputs, manifest, byPackage.get(name), reference, signal, runtimeFile);
      if (!referenceEntryLayout(inputs.host.readFile(manifest), name, reference)) found.unshift('package.json');
      result = Object.freeze({
        ...build, variantFiles: Object.freeze(files),
        ...(found.length ? {
          variantIssues: Object.freeze(found),
          reason: build.reason + ' Entry settings or other files missing or different from '
            + reference + ': ' + found.join(', ') + '. Check the files selected by the build and dev server.',
        } : {}),
      });
      inspected.set(key, result);
    }
    return Object.freeze({ ...row, build: result });
  };
}

/** Outside the spelling owner, inspect alternate distributions only in an
 * explicit review. Drift is not proof the application loaded that file. */
export function frameworkBuildReview(inputs: SemanticRuntimeInputReadScope, signal?: AbortSignal) {
  const inspect = frameworkEntryInspector(inputs, signal);
  // One rollback can repair the agreement with the published files yet
  // break the preview. Check that baseline separately, only when relevant
  // to the current installation. A proposed target is not an install.
  const compared = new Map<string, readonly string[]>();
  function comparePreview(row: SemanticFrameworkPackage, profile: FullPreview): SemanticFrameworkPackage {
    const { manifest, name, kind, status } = row;
    if (!manifest || !name || status === 'mismatch' || !layouts.has(name + '@' + profile)) return row;
    const typesOnly = kind === 'type';
    const key = JSON.stringify([manifest, typesOnly, profile]);
    let differences = compared.get(key);
    if (!differences) {
      const { issues } = inspectFiles(inputs, manifest, typesByPackage.get(name), profile, signal);
      if (!typesOnly) {
        if (!referenceEntryLayout(inputs.host.readFile(manifest), name, profile)) issues.unshift('package.json');
        issues.push(...inspectFiles(inputs, manifest, byPackage.get(name), profile, signal).issues);
      }
      differences = Object.freeze(issues);
      compared.set(key, differences);
    }
    if (!differences.length) return row;
    return profile === FREEZE_PROFILE ? Object.freeze({ ...row, freezeDifferences: differences })
      : Object.freeze({ ...row, candidateDifferences: differences });
  }
  return (selection: SemanticFrameworkSelection, active = true): SemanticFrameworkSelection => {
    const references = new Set<FullPreview>();
    if (active && isFullPreview(selection.profile)) references.add(selection.profile);
    else if (active) for (const row of selection.packages) {
      const matches = row.build?.matches;
      if (matches?.length === 1 && isFullPreview(matches[0])) references.add(matches[0]);
    }
    const packages = selection.packages.map(row => {
      let result = inspect(row);
      for (const profile of references) result = comparePreview(result, profile);
      return result;
    });
    let summary = selection.summary;
    if (packages.some(row => row.build?.variantIssues?.length)) {
      summary += ' Entry settings or alternative files differ. Check which entries actually run.';
    }
    if (packages.some(row => row.freezeDifferences)) summary += ' Some package files differ from ' + FREEZE_PROFILE + '.';
    if (packages.some(row => row.candidateDifferences)) summary += ' Some package files differ from ' + CANDIDATE_PROFILE + '.';
    return { ...selection, packages, summary };
  };
}
