import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import {
  frameworkRevision,
  isRouterRedesignProfile,
  publishedFrameworkTarget,
  semanticFrameworkProfileLabel,
  type SemanticFrameworkPackage,
  type SemanticFrameworkProfile,
  type SemanticFrameworkRule,
  type SemanticFrameworkSelection,
  type SemanticFrameworkTarget,
} from './versions.js';

const compiler = '@aurelia/template-compiler';
const parser = '@aurelia/expression-parser';
const html = '@aurelia/runtime-html';
const runtime = '@aurelia/runtime';
const conventions = ['@aurelia/vite-plugin', '@aurelia/plugin-conventions'];
const router = ['@aurelia/router', '@aurelia/route-recognizer', html];
const translation = ['@aurelia/i18n'];

// Evidence cells, not a version ordering. Do not assign a change to an untested later release.
// One package can select a spelling; an instruction consumed by another package needs the pair.
const rules = {
  'let-underscores': [[compiler], 'Preserve underscores in let targets (#2446).'],
  'repeat-object-pattern': [[parser], 'Validate reserved names in repeat object patterns (#2448).'],
  'repeat-object-reactivity': [[parser, runtime, html], 'Expose reactive repeat object properties (#2448).'],
  'conventions-static-au': [conventions, 'Recognize static $au metadata structurally (#2450).'],
  'conventions-export': [conventions, 'Require an exported class for in-file convention discovery (#2455).'],
  'linked-else': [[compiler, html], 'Continue a conditional chain through a linked else and if (#2453).'],
  'native-text': [[compiler, html], 'Bind interpolated native textarea and title content as text (#2563).'],
  'repeat-array-adjacent-of': [[parser], 'Assign array repeat locals even without spaces around of.'],
  'constructor-terminator': [[parser], 'Accept a bare constructor before the end of an argument list.'],
  'optional-ancestor': [[parser, runtime], 'Guard the optional ancestor at its authored depth (#2471).'],
  'keyboard-z': [[html], 'Include z, 90 and 122 in the default key map (#2445).'],
  'array-result-reconnect': [[html], 'Reconnect unchanged arrays on content refresh (#2469).'],
  'i18n-text': [translation, 'Render text translations literally instead of parsing HTML (#2424).'],
  'router.convention-id': [router, 'Apply the revised convention route identity.'],
  'router.lazy-factory': [router, 'Recognize lazy route factories (#2556).'],
  'router.link': [router, 'Separate path and identity in the router redesign (#2595).'],
  'router.disabled-href-literal': [router, 'Leave href values as written when useHref is false (#2595, 00469d984e).'],
} as const;
type RuleId = keyof typeof rules;
type Release = Readonly<Partial<Record<RuleId, boolean>>>;

const legacy = {
  'let-underscores': false,
  'conventions-static-au': false,
  'conventions-export': false,
  'repeat-object-pattern': false,
  'repeat-object-reactivity': false,
  'linked-else': false,
  'native-text': false,
  'repeat-array-adjacent-of': false,
  'constructor-terminator': false,
  'optional-ancestor': false,
  'keyboard-z': false,
  'array-result-reconnect': false,
  'i18n-text': false,
  'router.convention-id': false,
  'router.lazy-factory': false,
  'router.link': false,
  'router.disabled-href-literal': false,
};
const rc2 = {
  ...legacy,
  'keyboard-z': true,
  'let-underscores': true,
  'conventions-static-au': true,
  'repeat-object-pattern': true,
  'repeat-object-reactivity': true,
  'router.convention-id': true,
};
const master = {
  ...rc2,
  'conventions-export': true,
  'linked-else': true,
  'native-text': true,
  'repeat-array-adjacent-of': true,
  'constructor-terminator': true,
  'optional-ancestor': true,
  'array-result-reconnect': true,
  'router.lazy-factory': true,
  'i18n-text': true,
};
const originalRedesign = {
  'router.convention-id': true, 'router.lazy-factory': true, 'router.link': true,
  'router.disabled-href-literal': false,
};
const releases: Readonly<Record<SemanticFrameworkTarget, Release>> = {
  '2.0.0-rc.0': legacy,
  '2.0.0-rc.1': legacy,
  '2.0.0-rc.2': rc2,
  'master-af62886741': master,
  'redesign-2595': originalRedesign,
  'redesign-2595-a46dfd2565': { ...originalRedesign, 'router.disabled-href-literal': true },
};

export function frameworkTargetRule(target: SemanticFrameworkTarget, id: RuleId): boolean | undefined {
  return releases[target][id];
}

const ruleIds = Object.keys(rules) as RuleId[];

/** A profile cannot supply shared transform reach when command providers disagree. */
export function conventionRules(
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  base: SemanticFrameworkProfile,
): readonly SemanticFrameworkRule[] {
  if (packages.length === 0) return [];
  return ruleIds.filter(id => rules[id][0] === conventions)
    .map(id => selectRule(id, profile, packages, publishedRules, base));
}

/** Pure selection seam for testing a prospective *partial* rollover without adding a fake public release. */
export function frameworkRules(
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  published: ReadonlyMap<string, Release> = publishedRules,
  base: SemanticFrameworkProfile = 'installed',
  tooling?: readonly SemanticFrameworkRule[],
): readonly SemanticFrameworkRule[] {
  // Don't report a missing optional translation provider for apps that never request it.
  const relevant = ruleIds.filter(id => id !== 'i18n-text'
    || packages.some(row => row.kind !== 'type' && (row.name === '@aurelia/i18n' || row.specifier === '@aurelia/i18n')));
  return relevant.map(id => {
    if (rules[id][0] === conventions && tooling != null) {
      // Reuse the convention transform's exact decision. A dormant install
      // must neither override it nor close a missing active provider.
      return tooling.find(rule => rule.id === id) ?? selectRule(id, profile, [], published, base);
    }
    return selectRule(id, profile, packages, published, base);
  });
}

function selectRule(
  id: RuleId,
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  published: ReadonlyMap<string, Release>,
  base: SemanticFrameworkProfile,
): SemanticFrameworkRule {
  const [owners] = rules[id];
  const role = owners === router ? 'router' : owners === conventions ? 'tooling'
    : owners === translation ? 'other' : 'compiler';
  const effective = isRouterRedesignProfile(profile) && role !== 'router'
    ? isRouterRedesignProfile(base) ? 'installed' : base : profile;
  let enabled: boolean | undefined;
  let basis: string;
  if (effective !== 'installed') {
    enabled = releases[effective][id];
    basis = semanticFrameworkProfileLabel(effective) + ' (explicit)';
  } else if (owners === router) {
    // The compiler worlds precede DI. Neither a router decorator nor an
    // arbitrary combination of package edges establishes a registration.
    basis = 'no verified RouterConfiguration registration';
  } else {
    const rows = packages.filter(row => row.role === role && row.kind !== 'type');
    const matched = owners.flatMap(name => rows.filter(row => row.name === name || row.specifier === name));
    // At the implementing import only: an explicit PR build may advertise
    // a published version without implementing that release's behavior.
    const preview = matched.some(row => row.previewRequest);
    const versions = new Set(matched.map(row => row.version));
    const version = matched[0]?.version;
    const complete = owners.every(name => matched.some(row => row.name === name))
      && (role !== 'tooling' || matched.every(row => row.runtimeFile != null))
      && matched.every(row => row.status === 'resolved' || row.status === 'unsupported');
    if (!preview && complete && versions.size === 1 && version != null) {
      enabled = published.get(version)?.[id];
    }
    basis = preview ? 'preview dependency requested; the advertised version does not establish release behavior'
      : !complete ? 'missing or unresolved package evidence'
      : versions.size !== 1 ? 'mixed installed versions'
      : enabled == null ? 'unverified installed version' : 'installed ' + version;
  }
  return describeRule(id, enabled, effective, basis);
}

function describeRule(
  id: RuleId,
  enabled: boolean | undefined,
  effective: SemanticFrameworkProfile,
  basis: string,
): SemanticFrameworkRule {
  const [owners, description] = rules[id];
  const state = enabled == null ? 'unknown' : enabled ? 'enabled' : 'disabled';
  return Object.freeze({
    id, state, basis: effective === 'installed' ? 'installed' : 'explicit',
    explanation: description + ' ' + owners.join(' + ') + ': ' + basis + (basis.endsWith('.') ? '' : '.'),
  });
}

const publishedRules = new Map<string, Release>(
  Object.entries(releases).filter(([id]) => publishedFrameworkTarget(id) != null),
);

export function selectFramework(
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  base?: SemanticFrameworkProfile,
  tooling?: readonly SemanticFrameworkRule[],
): SemanticFrameworkSelection {
  return summarize(profile, packages, frameworkRules(profile, packages, publishedRules, base, tooling));
}

/** Finalize only the installed router cells after DI, never the active compiler's rules. */
export function withRegisteredRouter(
  selection: SemanticFrameworkSelection,
  version: string | null,
  problem: string | null,
): SemanticFrameworkSelection {
  const release = problem == null && version != null ? publishedRules.get(version) : undefined;
  const basis = problem ?? (release == null ? 'unverified router version at registration' : 'registered router ' + version);
  const registered = new Map<string, SemanticFrameworkRule>();
  for (const id of ruleIds) {
    if (rules[id][0] === router) registered.set(id, describeRule(id, release?.[id], 'installed', basis));
  }
  return summarize(selection.profile, selection.packages, selection.rules.map(row => registered.get(row.id) ?? row));
}

function summarize(
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  selected: readonly SemanticFrameworkRule[],
): SemanticFrameworkSelection {
  const unknown = selected.filter(row => row.state === 'unknown').length;
  const label = semanticFrameworkProfileLabel(profile);
  const preview = packages.some(row => row.kind !== 'type' && row.previewRequest);
  const versions = new Set<string>();
  const manifests = new Map<string, string>();
  let duplicate: string | null = null;
  for (const row of packages) {
    if (row.kind === 'type' || row.status === 'mismatch') continue;
    if (row.version != null) versions.add(row.version);
    if (duplicate != null || row.manifest == null || row.name == null) continue;
    const previous = manifests.get(row.name);
    if (previous == null) manifests.set(row.name, row.manifest);
    else if (previous !== row.manifest && canonicalTypeSystemPath(previous) !== canonicalTypeSystemPath(row.manifest)) {
      duplicate = row.name;
    }
  }
  const installed = versions.size > 1 ? 'Mixed installed versions' : versions.size === 0
    ? 'No established installed version' : (preview ? 'Advertised version ' : 'Installed ') + [...versions][0];
  return Object.freeze({
    profile, label, revision: frameworkRevision(profile), packages, rules: Object.freeze(selected),
    observations: Object.freeze([]),
    summary: label + '. ' + installed + '; ' + unknown + ' of ' + selected.length + ' rules unresolved.'
      + (preview ? ' A dependency requests a PR build. Check the actual revision; the manifest version may describe an older release.' : '')
      + (duplicate == null ? '' : ' Found multiple physical copies of ' + duplicate + '. Check which modules the build loads.')
      + (profile === 'installed' ? '' : ' Explicit interpretation; installation unchanged.')
      + ' Resolution alone does not prove registration or runtime module identity.',
  });
}
