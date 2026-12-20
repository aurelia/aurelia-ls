import path from 'node:path';

import { frameworkRules } from '../framework/release-rules.js';
import type { SemanticFrameworkPackage, SemanticFrameworkRule, SemanticFrameworkSelection } from '../framework/versions.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';

type DeclarationRule = (id: string) => SemanticFrameworkRule | undefined;

/** A project can contain multiple releases while the checker has a single
 * declaration for a particular site. Never use these local readings as
 * compiler or runtime admission. A Vite alias does not redirect TS types. */
export function declarationOwners(
  selection: SemanticFrameworkSelection,
  name: string,
  stem: string,
): ReadonlyMap<string, DeclarationRule> {
  const groups = new Map<string, SemanticFrameworkPackage[]>();
  for (const edge of selection.packages) {
    if (edge.name !== name || !edge.manifest || (edge.role !== 'compiler' && edge.role !== 'other'
      && !(edge.role === 'router' && name === '@aurelia/router'))) continue;
    const root = canonicalTypeSystemPath(path.dirname(edge.manifest));
    const edges = groups.get(root);
    if (edges) edges.push(edge);
    else groups.set(root, [edge]);
  }
  const owners = new Map<string, DeclarationRule>();
  for (const [root, edges] of groups) {
    let local: readonly SemanticFrameworkRule[] | undefined;
    const read: DeclarationRule = id => {
      const rule = selection.rules.find(row => row.id === id);
      if (rule?.basis !== 'installed' || rule.state !== 'unknown') return rule;
      if (!local) {
        const types = edges.filter(edge => edge.kind === 'type');
        local = frameworkRules('installed', types.length ? types : edges);
      }
      return local.find(row => row.id === id);
    };
    owners.set(canonicalTypeSystemPath(path.join(root, 'dist/types', stem + '.d.ts')), read);
    owners.set(canonicalTypeSystemPath(path.join(root, 'src', stem + '.ts')), read);
  }
  return owners;
}
