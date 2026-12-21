import path from 'node:path';
import type ts from 'typescript';

import type { SemanticBuildDiagnostic, SemanticBuildSource } from '../api/build-profile.js';
import { closedStaticValueMemberValue, readStaticValueProperty } from '../evaluation/property-access.js';
import { EvaluationValueKind, type EvaluationObjectValue, type EvaluationValue } from '../evaluation/values.js';
import { entryLayouts } from '../framework/build-catalog.js';
import type { SemanticFrameworkPackage } from '../framework/versions.js';

type Command = NonNullable<SemanticFrameworkPackage['viteRemap']>;

/** Match the import as written, not the name of the package the checker found.
 * Never follow or publish the replacement. Identity entries matter because the
 * first matching alias wins, even when it leaves the spelling alone. */
interface ViteAlias {
  readonly source: SemanticBuildSource;
  readonly find: string;
  readonly match: 'package' | 'exact' | 'prefix' | 'longer' | 'possible-prefix';
  readonly ignoreCase: boolean;
  readonly identity: boolean;
}

/** The exported policy for one command. A possible root lookup isn't an
 * alias, and a link's identity is independent of where the search starts. */
export interface ViteRemap {
  readonly command: Command;
  readonly root: string;
  readonly aliases: readonly ViteAlias[];
  readonly unresolved?: SemanticBuildSource;
  readonly dedupe: ReadonlySet<string>;
  readonly openDedupe: boolean;
  readonly preserveSymlinks: boolean | null;
}

function member(object: EvaluationObjectValue, key: string): EvaluationValue | null {
  return closedStaticValueMemberValue(readStaticValueProperty(object, key, object.node));
}

// For *selection* the delimiter may be consumed, captured, or tested
// without consumption. All three match the bare name and subpaths, not
// a longer package name. Replacement behavior is intentionally unknown.
function literalMatch(tail: string): ViteAlias['match'] | undefined {
  if (!tail) return 'prefix';
  if (tail === '$') return 'exact';
  if (/^\((?:\?[:=])?(?:\/\|\$|\$\|\/)\)$/u.test(tail)) return 'package';
  if (/^(?:\(\.[*+]\)|\.[*+])\$?$/u.test(tail)) return tail.includes('+') ? 'longer' : 'prefix';
  return undefined;
}

// Risk hints only, never a proof of matching or non-matching. Consider
// separately anchored alternatives as well as a leading literal group.
// In particular ^other$|^@aurelia/... must not be dismissed at ^other.
function possiblePrefixes(pattern: string) {
  const prefixes = new Set<string>();
  const add = (value: string) => {
    if (/\w/u.test(value)) prefixes.add(value);
  };
  for (const arm of pattern.matchAll(/(?:^|\|)\^([@\w/-]*)/gu)) {
    const literal = arm[1]!;
    const rest = pattern.slice(arm.index + arm[0].length);
    // Keep literal choices separate: ^@aurelia/(router|route-recognizer)
    // does not put every package in the namespace in doubt.
    const group = /^\((?:\?:)?([@\w/-]+(?:\|[@\w/-]+)*)\)(?![*?{])/u.exec(rest);
    if (group) {
      for (const choice of group[1]!.split('|')) add(literal + choice);
    } else {
      // A quantifier can make the final character optional.
      add(/^[?*{]/u.test(rest) ? literal.slice(0, -1) : literal);
    }
  }
  return prefixes;
}

/** Read the selected export on the command's existing evaluator fork. An
 * object property or an ordered alias entry is evidence, an arbitrary
 * occurrence of a package name in a helper or a config file is not. */
export function viteResolutionForCommand(config: EvaluationObjectValue, root: string, command: Command): ViteRemap {
  const aliases: ViteAlias[] = [];
  const dedupe = new Set<string>();
  let openDedupe = false;
  let unresolved: SemanticBuildSource | undefined;
  const at = (node: ts.Node): SemanticBuildSource => ({
    filePath: path.resolve(root, node.getSourceFile().fileName),
    start: node.getStart(), end: node.end,
  });
  const resolve = member(config, 'resolve');
  if (resolve?.kind !== EvaluationValueKind.Object) {
    return { command, root, aliases, dedupe, openDedupe, preserveSymlinks: config.properties.has('resolve') ? null : false };
  }
  const link = member(resolve, 'preserveSymlinks');
  const preserveSymlinks = link?.kind === EvaluationValueKind.Boolean ? link.value
    : resolve.properties.has('preserveSymlinks') || resolve.mayHaveUnknownProperties ? null : false;
  const list = member(resolve, 'dedupe');
  if (resolve.properties.has('dedupe') && list?.kind !== EvaluationValueKind.Undefined && list?.kind !== EvaluationValueKind.Null) {
    openDedupe = list?.kind !== EvaluationValueKind.Array || !list.hasExactElementPositions;
    if (list?.kind === EvaluationValueKind.Array) {
      for (const { value } of list.elements) {
        if (value.kind === EvaluationValueKind.String) dedupe.add(value.value);
        else openDedupe = true;
      }
    }
  }
  const site = resolve.properties.get('alias')?.node;
  const table = member(resolve, 'alias');

  function add(
    find: string | EvaluationValue | null, replacement: EvaluationValue | null,
    node: ts.Node | null | undefined, custom = false,
  ) {
    if (!node) return;
    const source = at(node);
    if (typeof find !== 'string' && find?.kind === EvaluationValueKind.String) find = find.value;
    if (typeof find === 'string') {
      const value = replacement?.kind === EvaluationValueKind.String ? replacement.value : null;
      // Vite strips one trailing slash only when both sides end in one.
      const key = find.endsWith('/') && value?.endsWith('/') ? find.slice(0, -1) : find;
      aliases.push({ source, find: key, match: 'package', ignoreCase: false, identity: !custom && find === value });
      return;
    }
    if (find?.kind === EvaluationValueKind.RegularExpression) {
      // Recognize anchored literal names and prefixes without running
      // project-supplied regular expressions in the language service.
      const pattern = find.pattern.replaceAll('\\/', '/');
      const literal = /^\^([@\w/-]+)(.*)$/u.exec(pattern);
      const match = literal && literalMatch(literal[2]!);
      if (literal && match) {
        aliases.push({ source, find: literal[1]!, match, ignoreCase: find.flags.includes('i'), identity: false });
        return;
      }
      // Don't turn an opaque pattern or an unanchored expression into a
      // project-wide veto. Keep the candidate imports distinct from matches.
      for (const prefix of possiblePrefixes(pattern)) {
        aliases.push({
          source, find: prefix, match: 'possible-prefix',
          ignoreCase: find.flags.includes('i'), identity: false,
        });
      }
    }
    unresolved ??= source;
  }

  if (table?.kind === EvaluationValueKind.Object) {
    for (const [key, property] of table.properties) {
      add(key, member(table, key), property.node ?? site);
    }
    if (table.mayHaveUnknownProperties && site) unresolved ??= at(site);
  } else if (table?.kind === EvaluationValueKind.Array) {
    for (const { value, expression } of table.elements) {
      if (value.kind !== EvaluationValueKind.Object) {
        if (expression) unresolved ??= at(expression);
        continue;
      }
      const resolver = member(value, 'customResolver');
      add(member(value, 'find'), member(value, 'replacement'), value.node ?? expression ?? site,
        resolver?.kind !== EvaluationValueKind.Undefined && resolver?.kind !== EvaluationValueKind.Null);
    }
    if (!table.hasExactElementPositions && site) unresolved ??= at(site);
  } else if (site && table?.kind !== EvaluationValueKind.Undefined && table?.kind !== EvaluationValueKind.Null) {
    unresolved = at(site);
  }
  return { command, root, aliases, dedupe, openDedupe, preserveSymlinks, ...(unresolved ? { unresolved } : {}) };
}

function matches(rule: ViteAlias, id: string): boolean {
  const name = rule.ignoreCase ? id.toLowerCase() : id;
  const find = rule.ignoreCase ? rule.find.toLowerCase() : rule.find;
  if (name === find) return rule.match !== 'longer';
  if (rule.match === 'package') return name.startsWith(find + '/');
  return rule.match !== 'exact' && name.startsWith(find);
}

/** First matching alias wins, including identity aliases. A known list
 * member fixes the anchor even if the rest of the list is opaque. */
export function viteLookup(policy: ViteRemap, specifier: string) {
  const winner = policy.aliases.find(rule => matches(rule, specifier));
  const alias = !winner || winner.identity ? undefined
    : winner.match === 'possible-prefix' ? 'possible' : 'redirect';
  const name = specifier.split('/', specifier.startsWith('@') ? 2 : 1).join('/');
  const roots = policy.dedupe.has(name) ? [policy.root] : policy.openDedupe ? [policy.root, undefined] : [undefined];
  return { alias, roots };
}

// A build profile has no application import graph. Explain only aliases for
// published names, once per winning entry. The app itself uses the actual
// requested specifiers (including npm aliases) rather than this sample.
const publishedNames = new Set(entryLayouts.flatMap(layout => layout.packages.map(id => id.slice(0, id.lastIndexOf('@')))));

export function viteRemapDiagnostics(
  config: EvaluationObjectValue, root: string, command: 'build' | 'serve',
): SemanticBuildDiagnostic[] {
  const { aliases, unresolved } = viteResolutionForCommand(config, root, command);
  const affected = new Map<ViteAlias, string[]>();
  if (aliases.length) for (const name of publishedNames) {
    const winner = aliases.find(rule => matches(rule, name));
    if (!winner || winner.identity || winner.match === 'possible-prefix') continue;
    const names = affected.get(winner) ?? [];
    names.push(name);
    affected.set(winner, names);
  }
  const diagnostics: SemanticBuildDiagnostic[] = [];
  for (const [entry, names] of affected) {
    diagnostics.push({
      code: 'AURELIA_RESOLUTION_REVIEW', severity: 'warning', source: entry.source,
      message: 'A Vite ' + command + ' alias may redirect ' + (names.length === 1 ? names[0] : 'Aurelia imports')
        + '. Check the actual modules loaded by this command against the reported package candidates '
        + 'before relying on version-specific behavior or renaming a binding.',
    });
  }
  if (unresolved) diagnostics.push({
    code: 'VITE_ALIASES_UNRESOLVED', severity: 'info', source: unresolved,
    message: 'Not all Vite aliases could be checked. Verify the module paths used by this command.',
  });
  return diagnostics;
}
