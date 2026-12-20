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
interface ViteImportRemap {
  readonly command: Command;
  readonly source: SemanticBuildSource;
  readonly find: string;
  readonly match: 'package' | 'exact' | 'prefix' | 'longer' | 'possible-prefix';
  readonly ignoreCase: boolean;
  readonly identity: boolean;
  /** Vite resolves a listed package from the configured root, not its importer. */
  readonly dedupeRoot?: string;
}

/** No setting means Vite follows links. A dynamic setting requires
 * contrasting both anchors, not guessing which command selected one. */
export interface ViteLinkPolicy {
  readonly command: Command;
  readonly preserveSymlinks: boolean | null;
}

export type ViteRemap = ViteImportRemap | ViteLinkPolicy;

export function viteLinkPolicy(config: EvaluationObjectValue, command: Command): ViteLinkPolicy {
  const resolve = member(config, 'resolve');
  if (resolve?.kind !== EvaluationValueKind.Object) {
    return { command, preserveSymlinks: config.properties.has('resolve') ? null : false };
  }
  const value = member(resolve, 'preserveSymlinks');
  return { command, preserveSymlinks: value?.kind === EvaluationValueKind.Boolean ? value.value
    : resolve.properties.has('preserveSymlinks') || resolve.mayHaveUnknownProperties ? null : false };
}

function member(object: EvaluationObjectValue, key: string): EvaluationValue | null {
  return closedStaticValueMemberValue(readStaticValueProperty(object, key, object.node));
}

// For *selection* the delimiter may be consumed, captured, or tested
// without consumption. All three match the bare name and subpaths, not
// a longer package name. Replacement behavior is intentionally unknown.
function literalMatch(tail: string): ViteImportRemap['match'] | undefined {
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
export function viteRemaps(config: EvaluationObjectValue, root: string, command: Command) {
  const entries: ViteImportRemap[] = [];
  let unresolved: SemanticBuildSource | undefined;
  const at = (node: ts.Node): SemanticBuildSource => ({
    filePath: path.resolve(root, node.getSourceFile().fileName),
    start: node.getStart(), end: node.end,
  });
  const resolve = member(config, 'resolve');
  if (resolve?.kind !== EvaluationValueKind.Object) return { entries, unresolved };
  const dedupe = member(resolve, 'dedupe');
  const dedupeSite = resolve.properties.get('dedupe')?.node;
  if (dedupeSite && dedupe?.kind !== EvaluationValueKind.Undefined && dedupe?.kind !== EvaluationValueKind.Null) {
    const names = new Set<string>();
    let open = dedupe?.kind !== EvaluationValueKind.Array || !dedupe.hasExactElementPositions;
    if (dedupe?.kind === EvaluationValueKind.Array) {
      for (const { value } of dedupe.elements) {
        if (value.kind === EvaluationValueKind.String) names.add(value.value);
        else open = true;
      }
    }
    // Unknown lists need a contrast only when root resolution could
    // actually change the current import. They aren't an alias match.
    if (open) names.add('');
    for (const find of names) entries.push({
      command, source: at(dedupeSite), find, match: find ? 'package' : 'prefix',
      ignoreCase: false, identity: false, dedupeRoot: root,
    });
  }
  const site = resolve.properties.get('alias')?.node;
  const aliases = member(resolve, 'alias');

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
      entries.push({ command, source, find: key, match: 'package', ignoreCase: false, identity: !custom && find === value });
      return;
    }
    if (find?.kind === EvaluationValueKind.RegularExpression) {
      // Recognize anchored literal names and prefixes without running
      // project-supplied regular expressions in the language service.
      const pattern = find.pattern.replaceAll('\\/', '/');
      const literal = /^\^([@\w/-]+)(.*)$/u.exec(pattern);
      const match = literal && literalMatch(literal[2]!);
      if (literal && match) {
        entries.push({ command, source, find: literal[1]!, match, ignoreCase: find.flags.includes('i'), identity: false });
        return;
      }
      // Don't turn an opaque pattern or an unanchored expression into a
      // project-wide veto. Keep the candidate imports distinct from matches.
      for (const prefix of possiblePrefixes(pattern)) {
        entries.push({
          command, source, find: prefix, match: 'possible-prefix',
          ignoreCase: find.flags.includes('i'), identity: false,
        });
      }
    }
    unresolved ??= source;
  }

  if (aliases?.kind === EvaluationValueKind.Object) {
    for (const [key, property] of aliases.properties) {
      add(key, member(aliases, key), property.node ?? site);
    }
    if (aliases.mayHaveUnknownProperties && site) unresolved ??= at(site);
  } else if (aliases?.kind === EvaluationValueKind.Array) {
    for (const { value, expression } of aliases.elements) {
      if (value.kind !== EvaluationValueKind.Object) {
        if (expression) unresolved ??= at(expression);
        continue;
      }
      const resolver = member(value, 'customResolver');
      add(member(value, 'find'), member(value, 'replacement'), value.node ?? expression ?? site,
        resolver?.kind !== EvaluationValueKind.Undefined && resolver?.kind !== EvaluationValueKind.Null);
    }
    if (!aliases.hasExactElementPositions && site) unresolved ??= at(site);
  } else if (site && aliases?.kind !== EvaluationValueKind.Undefined && aliases?.kind !== EvaluationValueKind.Null) {
    unresolved = at(site);
  }
  return { entries, unresolved };
}

function matches(rule: ViteImportRemap, id: string): boolean {
  const name = rule.ignoreCase ? id.toLowerCase() : id;
  const find = rule.ignoreCase ? rule.find.toLowerCase() : rule.find;
  if (name === find) return rule.match !== 'longer';
  if (rule.match === 'package') return name.startsWith(find + '/');
  return rule.match !== 'exact' && name.startsWith(find);
}

export function viteDedupeFor(rules: readonly ViteImportRemap[], specifier: string, command: Command) {
  const entries = rules.filter(rule => rule.dedupeRoot && (rule.command === command || rule.command === 'both')
    && matches(rule, specifier));
  // An opaque list MAY redirect this request. A named entry (even in a
  // partially known list) is sufficient to move the lookup to the root.
  return entries.find(rule => rule.match === 'package') ?? entries[0];
}

export function viteRemapFor(
  rules: readonly ViteImportRemap[], specifier: string, divergent?: (root: string) => boolean,
  linkChange?: (command: 'build' | 'serve') => boolean,
) {
  function winner(command: 'build' | 'serve') {
    const applies = (rule: ViteImportRemap) => (rule.command === command || rule.command === 'both') && matches(rule, specifier);
    const alias = rules.find(rule => !rule.dedupeRoot && applies(rule));
    if (alias && !alias.identity && alias.match !== 'possible-prefix') return alias;
    const dedupe = viteDedupeFor(rules, specifier, command);
    // Dedupe replaces the lookup anchor with the project root.
    if (dedupe?.dedupeRoot && divergent?.(dedupe.dedupeRoot)) return dedupe;
    return linkChange?.(command) ? { identity: false, match: 'package' as const } : alias;
  }
  const build = winner('build'), serve = winner('serve');
  const command = (possible: boolean): Command | undefined => {
    const applies = (entry?: ReturnType<typeof winner>) => entry && !entry.identity && (entry.match === 'possible-prefix') === possible;
    const building = applies(build), serving = applies(serve);
    return building && serving ? 'both' : building ? 'build' : serving ? 'serve' : undefined;
  };
  const viteRemap = command(false), viteAliasRisk = command(true);
  return !viteRemap && !viteAliasRisk ? undefined : {
    ...(viteRemap ? { viteRemap } : {}),
    ...(viteAliasRisk ? { viteAliasRisk } : {}),
  };
}

// A build profile has no application import graph. Explain only aliases for
// published names, once per winning entry. The app itself uses the actual
// requested specifiers (including npm aliases) rather than this sample.
const publishedNames = new Set(entryLayouts.flatMap(layout => layout.packages.map(id => id.slice(0, id.lastIndexOf('@')))));

export function viteRemapDiagnostics(
  config: EvaluationObjectValue, root: string, command: 'build' | 'serve',
): SemanticBuildDiagnostic[] {
  const { entries, unresolved } = viteRemaps(config, root, command);
  const affected = new Map<ViteImportRemap, string[]>();
  if (entries.length) for (const name of publishedNames) {
    const winner = entries.find(rule => !rule.dedupeRoot && matches(rule, name));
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
