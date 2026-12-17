import path from 'node:path';
import type { SemanticRuntimeInputReadScope } from '../kernel/project-input.js';
import type { ProjectPackageEdge } from '../project-analysis/project-module-resolution.js';
import { frameworkBuilds } from './build-catalog.js';
import type { SemanticFrameworkBuild } from './versions.js';

const inCatalog = new Set(Object.keys(frameworkBuilds).map(key => key.slice(0, key.indexOf('/dist/'))));
const noMatches: readonly string[] = Object.freeze([]);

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
  if (!name || !inCatalog.has(name)) return undefined;
  if (!runtimeFile || !manifest) return unavailable('No JavaScript entry was resolved for this package.');

  // With preserveSymlinks the resolved file can use the importer's logical
  // locator while the manifest still names the physical package instance.
  const owner = path.dirname(manifest);
  const relative = (root: string) => path.relative(root, runtimeFile).split(path.sep).join('/');
  const candidates = frameworkBuilds[name + '/' + relative(owner)]
    ?? (locator != null ? frameworkBuilds[name + '/' + relative(locator)] : undefined);
  if (!candidates) return unavailable('This entry path is not in the published build catalog.');

  const digest = inputs.readFileContentDigest(runtimeFile);
  if (digest == null) return unavailable('The selected JavaScript entry could not be read.');
  const matches = candidates[digest];
  if (!matches) {
    return Object.freeze({
      state: 'unrecognized', matches: noMatches,
      reason: 'The selected entry differs from every catalogued release. Check for a preview, local build or patch.',
    });
  }
  if (version == null || !matches.includes(version)) {
    return Object.freeze({
      state: 'conflict', matches: Object.freeze(matches),
      reason: 'The entry matches ' + matches.join(', ') + ', not the advertised version. Verify the installed build.',
    });
  }
  return Object.freeze({
    state: 'matched', matches: Object.freeze(matches),
    reason: matches.length === 1 ? 'The selected entry matches the published ' + version + ' file.'
      : 'This entry is identical in ' + matches.join(', ') + '. It cannot distinguish those releases.',
  });
}
