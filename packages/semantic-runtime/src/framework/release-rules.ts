import { frameworkInstallation } from './installation.js';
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
const kernel = ['@aurelia/kernel'];
const observation = [runtime];
const vite = ['@aurelia/vite-plugin'];
const validation = ['@aurelia/validation'];
const dialog = ['@aurelia/dialog'];
const virtual = ['@aurelia/ui-virtualization'];
const compatibility = ['@aurelia/compat-v1'];

// Evidence cells, not a version ordering. Do not assign a change to an untested later release.
// One package can select a spelling; an instruction consumed by another package needs the pair.
const rules = {
  'vite-convention-decorators': [conventions, 'Handle convention-generated decorators before Vite 8 Oxc (#2449).'],
  'vite-hmr-controllers': [conventions, 'Retain existing controllers across consecutive hot updates (#2378).'],
  'vite-drive-casing': [vite, 'Normalize same-drive Windows module IDs before filtering (#2420).'],
  'collection-count-resubscribe': [observation, 'A detached count observer can miss the first change back after a gap (#2439, #2584).'],
  'array-index-resubscribe': [observation, 'Refresh array indexes when observation starts or resumes (#2610).'],
  'array-assignment-growth': [observation, 'Grow arrays for index and length assignments through Aurelia (#2558).'],
  'batch-notifications': [observation, 'Preserve collection and value changes across batch boundaries (#2541).'],
  'observable-field-initializer': [observation, 'Keep observable field initializers per instance (#2548).'],
  'computed-getter-options': [observation, 'Normalize empty and function-valued getter dependency options (#2456).'],
  'computed-nullable-deep': [observation, 'Allow a deep computed dependency to be null or undefined (#2476).'],
  'observed-array-arguments': [observation, 'Preserve array method arguments in proxy-observed getters (#2611).'],
  'observed-record-keys': [observation, 'Track record fields named __raw__, constructor or __proto__ in computed getters (#2608).'],
  'keyed-method-receiver': [observation, 'Keep keyed method receivers, tracking and listener callbacks (#2472).'],
  'promise-after-detach': [[html], 'Ignore late promise settlements after detaching the view (#2572).'],
  'if-dispose-uncached': [[html], 'Dispose uncached if views after deactivation (#2464).'],
  'hydrate-lifecycle': [[html], 'Start hydrated applications through the ordinary lifecycle (#2561).'],
  'hydration-nested-targets': [[html], 'Exclude nested binding targets while hydrating the outer view (#2613).'],
  'portal-callback-types': [[html], 'Declare a resolved Element for portal lifecycle callbacks (#2569).'],
  'portal-deactivation-target': [[html], 'Serialize portal moves and pass the previous target to leaving callbacks (#2569).'],
  'with-view-reattach': [[html], 'Reuse the with view on reattachment (#2603).'],
  'repeat-row-reattach': [[html], 'Reuse retained repeat rows on owner restart (#2570).'],
  'compat-computed-from-types': [compatibility, 'Declare the computedFrom getter decorator result as any instead of void.'],
  'computed-decorator-types': [observation, 'Return any from the computed decorator factory (#2382).'],
  'computed-universal-types': [observation, 'Declare both getter and method decorator signatures on the computed factory result (#2412).'],
  'watch-method-types': [[html], 'Type the watch callback against observed values and the component (#2412).'],
  'element-define-types': [[html], 'Remove obsolete define from custom element view-model types (#2444).'],
  'compose-flush-mode': [[html], 'Consume flush-mode on au-compose instead of forwarding it (#2376).'],
  'self-reference-warning': [[compiler], 'Warn on a direct self-reference in the development compiler (#2361).'],
  'computed-method': [observation, 'Support method observation with @computed and @astTrack (#2382).'],
  'computed-empty-deps': [observation, 'Treat an explicit empty computed dependency list as an override (#2374).'],
  'observation-watch-immediate': [observation, 'Subscribe without invoking the initial callback when immediate is false (#2377).'],
  'computed-deep-cycle': [observation, 'Handle cyclic values during deep observation (#2442).'],
  'queue-configuration': [observation, 'Expose task queue configuration APIs (#2421).'],
  'show-detach-guard': [[html], 'Avoid applying a queued show update after detachment (#2421).'],
  'di-class-local': [kernel, 'Isolate dependency caches and injection metadata between classes (#2440).'],
  'di-interface-error': [kernel, 'Report an unregistered DI interface distinctly (#2438).'],
  'vite-explicit-html': [conventions, 'Rewrite explicit default HTML imports via the template hook (#2386).'],
  'vite-command-html': [vite, 'Choose virtual HTML specifiers by Vite command rather than mode (#2417).'],
  'vite-dev-resolution': [vite, 'Scope development resolution to bare Aurelia imports (#2419).'],
  'vite-standard-decorators': [vite, 'Offer a separate standard decorator transform before Oxc (#2449).'],
  'validation-typed-rules': [validation, 'Retain stronger property and object types in validation rules (#2389).'],
  'validation-email-deprecated': [validation, 'Deprecate PropertyRule.email() (#2387).'],
  'dialog-when-closed': [dialog, 'Preserve dialog result types through whenClosed overloads (#2412).'],
  'virtual-repeat-gap': [virtual, 'Account for static gaps in virtual-repeat (#2409).'],
  'virtual-repeat-observation': [virtual, 'Use a dedicated virtual repeater and observe inner collection changes (#2410).'],
  'router.context': [router, 'Support IContextRouter and explicit current-context paths (#2368, #2369).'],
  'router.eager-loading': [router, 'Support eager route loading (#2355).'],
  'router.load-receiver': [router, 'Set a string on the custom element\'s load target (#2391).'],
  'router.path-normalization': [router, 'Preserve rooted paths before context selection and normalize base paths (#2443).'],
  'router.containerless-viewport': [router, 'Render containerless viewports (#2413).'],
  'router.encoded-residue': [router, 'Keep child path residue encoded in the route recognizer (#2401).'],
  'router.empty-parent': [router, 'Delegate full paths through empty parents (#2418).'],
  'router.hash-root': [router, 'Recover the empty hash route on Back (#2396).'],
  'router.cancel-context': [router, 'Restore context after a canUnload veto (#2431).'],
  'router.node-title': [router, 'Allow assigning RouteNode.title in TypeScript (#2427).'],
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

const rc0 = {
  'vite-convention-decorators': false,
  'vite-hmr-controllers': false,
  'vite-drive-casing': false,
  'collection-count-resubscribe': false,
  'array-index-resubscribe': false,
  'array-assignment-growth': false,
  'batch-notifications': false,
  'observable-field-initializer': false,
  'computed-getter-options': false,
  'computed-nullable-deep': false,
  'observed-array-arguments': false,
  'observed-record-keys': false,
  'keyed-method-receiver': false,
  'promise-after-detach': false,
  'if-dispose-uncached': false,
  'hydrate-lifecycle': false,
  'hydration-nested-targets': false,
  'portal-callback-types': false,
  'portal-deactivation-target': false,
  'with-view-reattach': false,
  'repeat-row-reattach': false,
  'compat-computed-from-types': false,
  'computed-decorator-types': false,
  'computed-universal-types': false,
  'watch-method-types': false,
  'element-define-types': false,
  'compose-flush-mode': false,
  'self-reference-warning': false,
  'computed-method': false,
  'computed-empty-deps': false,
  'observation-watch-immediate': false,
  'computed-deep-cycle': false,
  'queue-configuration': false,
  'show-detach-guard': false,
  'di-class-local': false,
  'di-interface-error': false,
  'vite-explicit-html': false,
  'vite-command-html': false,
  'vite-dev-resolution': false,
  'vite-standard-decorators': false,
  'validation-typed-rules': false,
  'validation-email-deprecated': false,
  'dialog-when-closed': false,
  'virtual-repeat-gap': false,
  'virtual-repeat-observation': false,
  'router.context': false,
  'router.eager-loading': false,
  'router.load-receiver': false,
  'router.path-normalization': false,
  'router.containerless-viewport': false,
  'router.encoded-residue': false,
  'router.empty-parent': false,
  'router.hash-root': false,
  'router.cancel-context': false,
  'router.node-title': false,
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
} satisfies Record<RuleId, boolean>;
const rc1 = {
  ...rc0,
  'vite-hmr-controllers': true,
  'compat-computed-from-types': true,
  'computed-decorator-types': true,
  'compose-flush-mode': true,
  'self-reference-warning': true,
  'computed-method': true,
  'computed-empty-deps': true,
  'observation-watch-immediate': true,
  'vite-explicit-html': true,
  'validation-typed-rules': true,
  'router.context': true,
  'router.eager-loading': true,
  'router.load-receiver': true,
};
const rc2 = {
  ...rc1,
  'vite-convention-decorators': true,
  'vite-drive-casing': true,
  'collection-count-resubscribe': true,
  'compat-computed-from-types': false,
  'computed-decorator-types': false,
  'computed-universal-types': true,
  'watch-method-types': true,
  'element-define-types': true,
  'computed-deep-cycle': true,
  'queue-configuration': true,
  'show-detach-guard': true,
  'di-class-local': true,
  'di-interface-error': true,
  'vite-command-html': true,
  'vite-dev-resolution': true,
  'vite-standard-decorators': true,
  'validation-email-deprecated': true,
  'dialog-when-closed': true,
  'virtual-repeat-gap': true,
  'virtual-repeat-observation': true,
  'router.path-normalization': true,
  'router.containerless-viewport': true,
  'router.encoded-residue': true,
  'router.empty-parent': true,
  'router.hash-root': true,
  'router.cancel-context': true,
  'router.node-title': true,
  'keyboard-z': true,
  'let-underscores': true,
  'conventions-static-au': true,
  'repeat-object-pattern': true,
  'repeat-object-reactivity': true,
  'router.convention-id': true,
};
const master = {
  ...rc2,
  // #2584 restores delivery without retaining an owner subscription as RC.0/.1 did.
  'collection-count-resubscribe': false,
  'array-assignment-growth': true,
  'batch-notifications': true,
  'observable-field-initializer': true,
  'computed-getter-options': true,
  'computed-nullable-deep': true,
  'keyed-method-receiver': true,
  'promise-after-detach': true,
  'if-dispose-uncached': true,
  'hydrate-lifecycle': true,
  'portal-callback-types': true,
  'portal-deactivation-target': true,
  'repeat-row-reattach': true,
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
  'router.context': true,
  'router.eager-loading': true,
  'router.load-receiver': true,
  'router.path-normalization': true,
  'router.containerless-viewport': true,
  'router.encoded-residue': true,
  'router.empty-parent': true,
  'router.hash-root': true,
  'router.cancel-context': true,
  'router.node-title': true,
  'router.convention-id': true, 'router.lazy-factory': true, 'router.link': true,
  'router.disabled-href-literal': false,
};
const releases: Readonly<Record<SemanticFrameworkTarget, Release>> = {
  '2.0.0-rc.0': rc0,
  '2.0.0-rc.1': rc1,
  '2.0.0-rc.2': rc2,
  'master-af62886741': master,
  'freeze-5ca34bb1f0': {
    ...master, ...originalRedesign, 'router.disabled-href-literal': true,
    'array-index-resubscribe': true,
    'observed-array-arguments': true,
    'observed-record-keys': true,
    'hydration-nested-targets': true,
    'with-view-reattach': true,
  },
  'redesign-2595': originalRedesign,
  'redesign-2595-a46dfd2565': { ...originalRedesign, 'router.disabled-href-literal': true },
};

export function frameworkTargetRule(target: SemanticFrameworkTarget, id: RuleId): boolean | undefined {
  return releases[target][id];
}

const ruleIds = Object.keys(rules) as RuleId[];

function toolingRule(id: RuleId): boolean {
  const [owners] = rules[id];
  return owners === conventions || owners === vite;
}

function declarationRule(id: RuleId): boolean {
  return id === 'compat-computed-from-types' || id === 'computed-decorator-types' || id === 'computed-universal-types'
    || id === 'portal-callback-types' || id === 'element-define-types' || id === 'watch-method-types' || id === 'dialog-when-closed'
    || id === 'validation-typed-rules' || id === 'validation-email-deprecated';
}

// Keep optional package gaps out of unrelated projects. An unresolved
// request is still evidence of demand, even if its owner cannot be proved.
function relevantRule(id: RuleId, packages: readonly SemanticFrameworkPackage[]): boolean {
  const [owners] = rules[id];
  if (owners !== translation && owners !== validation && owners !== dialog && owners !== virtual && owners !== compatibility
    && owners !== kernel && !id.startsWith('vite-')) return true;
  return owners.some(name => packages.some(row => (row.kind !== 'type' || declarationRule(id))
    && (row.name === name || row.specifier === name)));
}

/** A profile cannot supply shared transform reach when command providers disagree. */
export function conventionRules(
  profile: SemanticFrameworkProfile,
  packages: readonly SemanticFrameworkPackage[],
  base: SemanticFrameworkProfile,
): readonly SemanticFrameworkRule[] {
  if (packages.length === 0) return [];
  return ruleIds.filter(toolingRule)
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
  const relevant = ruleIds.filter(id => relevantRule(id, packages));
  return relevant.map(id => {
    if (toolingRule(id) && tooling != null) {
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
  const role = owners === router ? 'router' : toolingRule(id) ? 'tooling'
    : owners === translation || owners === validation || owners === dialog || owners === virtual || owners === compatibility ? 'other'
    : owners === kernel || owners === observation || declarationRule(id) ? 'service' : 'compiler';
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
    // Framework services can come directly from a package API or via the
    // app runtime. Neither a router-only dependency nor tooling proves one.
    const rows = packages.filter(row => (role === 'service'
      ? row.role === 'other' || row.role === 'compiler' : row.role === role)
      && (row.kind !== 'type' || declarationRule(id)));
    const matched = owners.flatMap(name => rows.filter(row => row.name === name || row.specifier === name));
    // At the implementing import only: an explicit PR build may advertise
    // a published version without implementing that release's behavior.
    const preview = matched.some(row => row.previewRequest);
    const changed = (row: SemanticFrameworkPackage) =>
      row.build?.state === 'unrecognized' || row.build?.state === 'conflict';
    const conflict = matched.some(changed);
    // The legacy compiler delegates local spelling to kernel.camelCase.
    // Probe the compiler's own edge, not any unrelated kernel in the app.
    const kernels = id === 'let-underscores'
      ? rows.filter(row => row.kind === 'dependency' && row.specifier === '@aurelia/kernel'
        && matched.some(parent => parent.runtimeFile === row.importer))
      : [];
    const alteredKernel = kernels.some(row => row.previewRequest || changed(row)
      || (row.status !== 'resolved' && matched.some(parent =>
        parent.runtimeFile === row.importer && parent.build?.state === 'matched')));
    // A configured bundler alias can divert either the implementation or
    // the import that selected it. Never borrow remaps from another root.
    const selectors = role === 'compiler' ? rows.filter(row => row.name === 'aurelia' || row.name === html) : [];
    const remapped = [...matched, ...kernels, ...selectors].find(row => row.viteRemap);
    const versions = new Set(matched.map(row => row.version));
    const version = matched[0]?.version;
    const complete = owners.every(name => matched.some(row => row.name === name))
      && (role !== 'tooling' || matched.every(row => row.runtimeFile != null))
      && matched.every(row => row.status === 'resolved' || row.status === 'unsupported');
    if (!preview && !conflict && !alteredKernel && !remapped && complete && versions.size === 1 && version != null) {
      enabled = published.get(version)?.[id];
    }
    basis = remapped ? 'Vite can redirect ' + remapped.specifier + '; verify the build and dev server'
      : preview ? 'preview dependency requested; the advertised version does not establish release behavior'
      : conflict ? 'implementation does not match the advertised release; verify the installed build'
      : alteredKernel ? 'the compiler uses an unverified kernel implementation'
      : !complete ? 'missing or unresolved package evidence'
      : versions.size !== 1 ? 'mixed installed versions'
      : enabled == null ? 'unverified installed version' : 'installed ' + version;
    if (enabled != null && id === 'let-underscores') {
      const risk = [...matched, ...kernels, ...selectors].find(row => row.viteAliasRisk);
      if (risk || [...matched, ...kernels].some(row => row.status !== 'resolved'
        || row.build?.state === 'unavailable' || row.build?.variantIssues?.length)) {
        if (risk) basis += '. Cannot rule out a Vite alias for ' + risk.specifier + '; verify the loaded compiler before editing';
        return Object.freeze({
          ...describeRule(id, enabled, effective, basis),
          unverifiedTarget: true,
        });
      }
    }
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
  const { versions, preview, multipleCopies, conflicts, unverified } = frameworkInstallation({ packages });
  const installed = versions.length > 1 ? 'Mixed installed versions' : versions.length === 0
    ? 'No established installed version' : (preview || conflicts || unverified ? 'Advertised version ' : 'Installed ') + versions[0];
  return Object.freeze({
    profile, label, revision: frameworkRevision(profile), packages, rules: Object.freeze(selected),
    observations: Object.freeze([]),
    summary: label + '. ' + installed + '; ' + unknown + ' of ' + selected.length + ' rules unresolved.'
      + (packages.some(row => row.viteRemap) ? ' Vite aliases may redirect imports. Check the build and dev server.' : '')
      + (preview ? ' A dependency requests a PR build. Check the actual revision; the manifest version may describe an older release.' : '')
      + (conflicts ? ' Some implementations differ from the advertised release. Check the owning importers.' : '')
      + (multipleCopies.length === 0 ? '' : ' Found multiple physical copies of ' + multipleCopies.join(', ') + '. Check which modules the build loads.')
      + (profile === 'installed' ? '' : ' Explicit interpretation; installation unchanged.')
      + ' Resolution alone does not prove registration or runtime module identity.',
  });
}
