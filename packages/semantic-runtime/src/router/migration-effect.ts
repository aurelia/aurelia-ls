import type { SemanticRouterMigrationOutcome as Outcome, SemanticRouterMigrationDestination as Destination } from '../api/router-migration.js';
import type { ImperativeNavigationValue as Value } from './imperative-types.js';
import { routerInterpretation } from './interpretation.js';
import { FREEZE_PROFILE, publishedFrameworkTarget } from '../framework/versions.js';
import { joinRoutePath, rootOf, type Placement } from './migration-context.js';
import type { MigrationInput } from './migration-input.js';
import { type NavigationResolver, joinedEndpoints, legacyPath, open, type Attempt, type Match } from './migration-resolution.js';
import { parseRouteExpression, RouteExpressionParseFailure } from './route-expression-parser.js';
import {
  deploymentPrefix, normalizeBrowserPath, normalizeRouterStringNavigationInstructionPrefix, routerLocationInput, RouterStringNavigationInstructionPrefixKind,
} from './router-string-navigation-instruction.js';

export type Reading = 'active' | 'proposal' | 'legacy';

/** The initial dispatch, before matching, child traversal or URL re-entry.
 * The selected table and rendered href are independent of this starting point. */
export interface NavigationLookup {
  readonly scope: Placement;
  readonly mode: 'path' | 'id' | 'component' | 'id-or-path';
  readonly prefix: 'relative' | 'absolute' | 'parent';
  readonly parentSteps: number;
}
type ObserveLookup = (lookup: NavigationLookup) => void;

function localLookup(scope: Placement, mode: NavigationLookup['mode']): NavigationLookup {
  return { scope, mode, prefix: 'relative', parentSteps: 0 };
}

function pathLookup(
  input: { scope: Placement; absolute: boolean; parentSteps: number }, mode: NavigationLookup['mode'],
): NavigationLookup {
  return {
    scope: input.scope, mode, parentSteps: input.parentSteps,
    prefix: input.absolute ? 'absolute' : input.parentSteps ? 'parent' : 'relative',
  };
}

export function navigationOrigin(input: MigrationInput): Placement | null {
  const { placement, context } = input;
  if (!placement || context === 'unknown') return null;
  return context === 'root' ? rootOf(placement) : context === 'parent' ? placement.parent ?? placement : placement;
}

export interface Effect {
  readonly outcome: Outcome;
  readonly attempt: Attempt;
  readonly uncertain: string | null;
  readonly mutatesArray?: boolean;
  /** The resolved instruction's query; not parsed from an href or browser address. */
  readonly query?: string;
  /** Reopen a URL under this exact interpretation, independently of dispatch.
   * Only a navigation can supply URL evidence, never a generator or native link. */
  readonly enter?: (address: string | null) => Match | null;
  /** A closed negative is not the same thing as unproved deployment or activation. */
  readonly misses?: (address: string) => boolean;
}

function effect(attempt: Attempt, disposition: string, summary: string, fields: Partial<Outcome> = {}): Effect {
  return {
    attempt,
    uncertain: attempt.kind === 'unknown' ? attempt.reason : null,
    outcome: { destination: attempt.kind === 'match' ? attempt.destination : null, disposition, summary,
      address: null, href: null, reload: null, copied: null, saved: null, ...fields },
  };
}

function unknown(reason: string): Effect {
  return effect(open(reason), 'unknown', reason);
}

function prefixed(scope: Placement, raw: string) {
  const prefix = normalizeRouterStringNavigationInstructionPrefix(raw);
  if (prefix.prefixKind === RouterStringNavigationInstructionPrefixKind.Root) scope = rootOf(scope);
  for (let i = 0; i < prefix.parentContextTraversalCount; i++) scope = scope.parent ?? scope;
  return { scope, text: prefix.routeExpressionInput, parentSteps: prefix.parentContextTraversalCount,
    absolute: prefix.prefixKind === RouterStringNavigationInstructionPrefixKind.Root };
}

function location(scope: Placement, raw: string, preview = true) {
  const { deployment, useUrlFragmentHash, activeProfile } = scope.options;
  const rules = preview ? null : routerInterpretation(activeProfile);
  const normalized = routerLocationInput(raw, deployment.pathname, !!useUrlFragmentHash, rules?.normalizedPaths !== false, preview);
  const result = prefixed(scope, normalized);
  // RC.0 looks at an absolute path only at dispatch, after rendering
  // the link relative to its owner. Older releases also leave excess
  // "../" in the href, even when dispatch clamps traversal at the root.
  const display = rules?.contextRouter === false && normalized.startsWith('/') ? scope : result.scope;
  const remainder = rules?.normalizedPaths === false && !normalized.startsWith('/')
    ? componentPrefix(scope, normalized).text : result.text;
  return { ...result, display, prefix: remainder.slice(0, remainder.length - result.text.length) };
}

/** Object components and eager generation bypass LocationManager. */
function componentPrefix(scope: Placement, text: string) {
  const rules = routerInterpretation(scope.options.activeProfile);
  if (rules?.normalizedPaths !== false) return prefixed(scope, text);
  if (rules.contextRouter && (text.startsWith('/') || text.startsWith('./'))) return prefixed(scope, text);
  let parentSteps = 0;
  while (scope.parent && text.startsWith('../')) {
    scope = scope.parent;
    text = text.slice(3);
    parentSteps++;
  }
  return { scope, text, parentSteps, absolute: false };
}

interface Intent {
  readonly attempt: Attempt;
  readonly scope: Placement;
  /** Value before the click-time id retry. Null means no address was generated. */
  readonly rendered: string | null;
  readonly suffix: string;
  /** Lookup can start elsewhere than either the author or rendered link. */
  readonly origin?: Placement;
}

function failed(scope: Placement, attempt: Attempt): Intent {
  return { scope, attempt, rendered: null, suffix: '' };
}

function querySuffix(query: string, fragment: string | null = null): string {
  return (query ? '?' + query : '') + (fragment == null ? '' : '#' + fragment);
}

function identity(
  resolver: NavigationResolver, scope: Placement, token: string, params: Readonly<Record<string, string>>,
  viewport: string | null, preview: boolean, local = false,
): Attempt {
  const result = resolver.identity(scope, token, params, viewport, preview, false, preview && !local);
  if (!preview || local || result.kind !== 'no-id' || !/^(?:\.\.?\/)+[^/]+$/u.test(token)) return result;
  // #2595 tries an exact id, including punctuation, before interpreting a deprecated prefix.
  const rest = token.replace(/^(?:\.\.?\/)+/u, '');
  if (rest === '.' || rest === '..') return result;
  for (const prefix of token.slice(0, -rest.length).split('/')) {
    if (prefix === '..') scope = scope.parent ?? scope;
  }
  return resolver.identity(scope, rest, params, viewport, true);
}

/** Child and array strings enter RC as individual viewport instructions.
 * Without eager params, path recognition precedes the local id retry. */
function itemPath(resolver: NavigationResolver, scope: Placement, text: string, viewport: string | null): Attempt {
  const path = resolver.path(scope, text, viewport, false, false, false);
  return path.kind === 'no-path' ? resolver.path(scope, text, viewport, false, true) : path;
}

/** #2595 RouteContext.fillPath. Accept simple closed segments only; the
 * configured endpoint still decides recognition, independently of generation. */
function fillPath(
  resolver: NavigationResolver, scope: Placement, pattern: string,
  params: Readonly<Record<string, string>>, viewport: string | null, legacy: boolean, observe?: ObserveLookup,
): Intent {
  const segments: string[] = [];
  const query = new URLSearchParams(Object.entries(params));
  for (const part of pattern.split('/')) {
    if (/^[\w.-]*$/u.test(part)) {
      segments.push(part);
      continue;
    }
    const match = /^([:*])([\w-]+)(\?)?$/u.exec(part);
    if (!match) return failed(scope, open('Check path constraints, query or fragment during parameter substitution.'));
    const name = match[2]!;
    const value = Object.hasOwn(params, name) ? params[name] : null;
    if (!value && (match[1] === '*' || match[3] != null)) continue;
    if (!value || value === '.' || value === '..') {
      return failed(scope, { kind: 'parameters', failureCode: 'AUR3166', reason: `The path requires a URL-safe value for “${name}” (AUR3166).` });
    }
    query.delete(name);
    segments.push(encodeURIComponent(value));
  }
  const path = segments.join('/');
  const selected = location(scope, legacy ? legacyPath(pattern, path) : path);
  if (selected.text.split('/').some(part => part === '.' || part === '..')) {
    return failed(scope, open('Check context traversal inside the parameterized path.'));
  }
  observe?.(pathLookup(selected, 'path'));
  const result = scalar(resolver, selected.scope, selected.text, true, viewport);
  return { ...result, suffix: querySuffix(query.toString()) };
}

function structured(
  resolver: NavigationResolver, input: MigrationInput, scope: Placement,
  value: Extract<Value, { kind: 'component' | 'object' }>, reading: Reading, position: 'top' | 'array' | 'child',
  observe?: ObserveLookup,
): Intent {
  const preview = reading !== 'active';
  const local = position === 'child';
  const params = value.params ?? {};
  const viewport = value.viewport ?? null;
  let attempt: Attempt;
  if (value.kind === 'component') {
    if (value.identity == null) return failed(scope, open('The component identity is unresolved.'));
    observe?.(localLookup(scope, 'component'));
    attempt = resolver.identity(scope, value.identity, params, viewport, preview, true, preview && !local);
  } else {
    if (!preview && value.slot !== 'component') {
      return failed(scope, { kind: 'invalid', failureCode: generator(input) ? 'AUR3404' : 'AUR3400', reason: generator(input)
        ? 'The original path generator requires an eager component instruction (AUR3404).'
        : 'RC requires component on an instruction object (AUR3400).' });
    }
    if (value.slot === 'path') {
      if (value.hasChildren || value.children.length > 0) return failed(scope,
        { kind: 'invalid', failureCode: 'AUR3400', reason: 'A path target cannot also carry child instructions (AUR3400: path-children).' });
      // A child path cannot leave the route selected by its parent.
      // Its query belongs to the whole tree, not the matched child endpoint.
      if (local) {
        if (/^(?:\/|\.\.(?:\/|$))/u.test(value.value)) return failed(scope,
          { kind: 'invalid', failureCode: 'AUR3408', reason: 'A child path cannot select the root or a parent context (AUR3408).' });
        if (value.value.includes('..') || value.hasParams) return failed(scope,
          open('Review child path traversal and substitution on the whole navigation.'));
      }
      if (value.hasParams || Object.keys(params).length > 0) return fillPath(resolver, scope, value.value, params, viewport, reading === 'legacy', observe);
      const selected = location(scope, value.value);
      if (position === 'top' && viewport && /^[?#]/u.test(value.value) && !scope.options.useUrlFragmentHash) {
        return failed(scope, { kind: 'invalid', failureCode: 'AUR3400', reason: 'A standalone query or fragment cannot target a viewport (AUR3400: query-viewport).' });
      }
      if (!selected.text || /^[?#]/u.test(selected.text)
        || selected.text.split(/[?#]/u, 1)[0]!.split('/').some(part => part === '.' || part === '..')) {
        return failed(scope, open('Check the displayed page, path traversal and query or fragment navigation.'));
      }
      observe?.(pathLookup(selected, 'path'));
      return scalar(resolver, selected.scope, selected.text, true, viewport);
    }
    if (!preview && !local) {
      // RC processes a partial viewport instruction's string component for
      // context prefixes too, but doesn't strip a deployment base from it.
      const selected = componentPrefix(scope, value.value);
      if (!generator(input) && /^(?:\/|\.\.?\/)/u.test(selected.text)) {
        return failed(scope, open('Check object component prefixes under this router; they are not normalized like a string URL.'));
      }
      observe?.(pathLookup(selected, 'id-or-path'));
      scope = selected.scope;
      value = { ...value, value: selected.text };
    } else {
      observe?.(localLookup(scope, 'id'));
    }
    const eager = preview || generator(input) || position === 'top' || value.hasParams || Object.keys(params).length > 0
      || routerInterpretation(scope.options.activeProfile)?.nestedIdentityWithoutParams;
    attempt = eager ? identity(resolver, scope, value.value, params, viewport, preview, local)
      : itemPath(resolver, scope, value.value, viewport);
    if (!preview && (attempt.kind === 'no-id' || attempt.kind === 'parameters')) {
      if (local && generator(input)) return failed(scope, open('The child identity was not generated. Check for an asynchronous path generation failure.'));
      if (Object.keys(params).length > 0) return failed(scope, open('Check the RC fallback of a parameterized component that failed generation.'));
      // A generator can return the literal even when there is no viewport
      // or navigable path here. Fallback and activation are not attempted.
      if (generator(input)) return { attempt, scope, rendered: value.value, suffix: '' };
      const path = resolver.path(scope, value.value, viewport, false, false);
      return { attempt: path, scope, rendered: value.value, suffix: '' };
    }
  }
  if (attempt.kind !== 'match') return failed(scope, attempt);
  const children = value.children ?? [];
  let childSuffix = '';
  if (children.length > 1) return failed(scope, open('Sibling children require the active viewport order.'));
  if (children.length === 1) {
    const child = resolver.child(attempt);
    if (child == null) return failed(scope, open('Child navigation needs one resolved parent placement.'));
    if (viewport && viewport !== 'default') return failed(scope,
      open('Generating a qualified parent segment requires the complete viewport tree.'));
    const target = children[0]!;
    let nested: Attempt;
    if (target.kind === 'string') {
      nested = preview || generator(input)
        ? identity(resolver, child, target.value, {}, null, preview, true)
        : itemPath(resolver, child, target.value, null);
    } else if (target.kind === 'component' || target.kind === 'object') {
      const result = structured(resolver, input, child, target, reading, 'child');
      if (target.viewport && target.viewport !== 'default' && reading !== 'proposal') return failed(scope,
        open('Check the child viewport qualifier on the whole navigation.'));
      nested = result.attempt;
      if (nested.kind === 'match' && result.suffix !== querySuffix(nested.query)) {
        if (attempt.query || nested.query) return failed(scope, open('Verify query merging across the instruction tree.'));
        childSuffix = result.suffix;
      }
    } else nested = open('The child target shape is not static.');
    if (nested.kind !== 'match') return failed(scope, generator(input) && !preview
      ? open('A child could not be generated eagerly. Check the original promise rejection before comparing the proposed throw.') : nested);
    attempt = { ...nested, ...joinedEndpoints(attempt, nested), scope: attempt.scope, guarded: resolver.guarded(attempt) || resolver.guarded(nested), path: joinRoutePath(attempt.path, nested.path),
      legacyPath: joinRoutePath(attempt.legacyPath, nested.legacyPath),
      // In an RC contextual load the child's unused values are merged
      // into a different instruction tree (#2589). A query supplied on
      // the parent survives. Generation alone has no such transition.
      query: !preview && scope.parent && !generator(input) ? attempt.query
        : [attempt.query, nested.query].filter(Boolean).join('&') };
  }
  // Legacy syntax writes explicit viewport names during generation. A
  // completed navigation instead serializes the final, returnable tree.
  const path = reading === 'legacy' ? attempt.legacyPath : attempt.path;
  const qualifier = reading !== 'proposal' && viewport && viewport !== 'default' && path
    ? '@' + (reading === 'legacy' ? encodeURIComponent(viewport) : viewport) : '';
  return { attempt, scope: attempt.scope, rendered: path + qualifier, suffix: childSuffix || querySuffix(attempt.query) };
}

function scalar(
  resolver: NavigationResolver, scope: Placement, text: string, preview: boolean, viewport: string | null = null,
  options: { browserLegacy?: boolean; fallback?: boolean; queryParams?: MigrationInput['queryParams'] } = {},
): Intent {
  let path = text;
  const { browserLegacy = false, fallback = true, queryParams } = options;
  const old = !preview || browserLegacy;
  if (!preview && !scope.options.useUrlFragmentHash && /\/#.*\?/u.test(text)) {
    return failed(scope, { kind: 'invalid', failureCode: 'AUR3500', reason: 'The original URL parser leaves a trailing path separator before the fragment (AUR3500).' });
  }
  const query = text.search(/[?#]/u);
  const tail = query < 0 ? '' : text.slice(query);
  const fragment = tail.indexOf('#');
  const search = fragment < 0 ? tail : tail.slice(0, fragment);
  if (fragment >= 0 && scope.options.useUrlFragmentHash) {
    // fragmentUrlParser discards the pre-hash path and query before
    // recognizing the hash as a path. Don't guess context traversal.
    const path = decodeURIComponent(tail.slice(fragment + 1));
    if (scope.parent || !/^[\w-]+(?:\/[\w-]+)*$/u.test(path)) {
      return failed(scope, open('In hash mode an embedded # can change the path and its routing context.'));
    }
    return scalar(resolver, scope, path, preview, viewport, options);
  }
  const hash = fragment < 0 ? '' : decodeURIComponent(tail.slice(fragment + 1));
  // Both URL parsers remove the delimiter *before* URLSearchParams parses
  // the remainder (including a second '?'). Options append, never replace.
  const parameters = new URLSearchParams(search.slice(1));
  if (queryParams) {
    for (const [key, value] of Object.entries(queryParams)) parameters.append(key, value);
  }
  const suffix = querySuffix(parameters.toString(), hash ? encodeURIComponent(hash) : null);
  let rendered = query < 0 ? text : text.slice(0, query);
  if (/[^\x21-\x7e]|[\\{}<>"`]/u.test(rendered)) return failed(scope,
    open('Check browser path encoding and normalization of the authored URL.'));
  path = rendered;
  if (old) {
    const parsed = parseRouteExpression(text);
    if (parsed.instructions.length !== 1) return failed(scope, open('Composite navigation needs all sibling placements and their order.'));
    if (parsed.root.kind === 'Segment' && parsed.root.parameters != null) {
      const pairs = parsed.root.parameters;
      if (viewport != null || suffix || pairs.some(({ name, value }) =>
        !/^[a-zA-Z_][\w-]*$/u.test(name) || !/^[\w-]+$/u.test(value))
        || new Set(pairs.map(item => item.name)).size !== pairs.length) {
        return failed(scope, open('Check positional, encoded or repeated instruction parameters.'));
      }
      const params = Object.fromEntries(pairs.map(({ name, value }) => [name, value]));
      const attempt = identity(resolver, scope, parsed.root.component, params, parsed.root.viewport, preview, true);
      if (attempt.kind !== 'match' || attempt.query) {
        return failed(scope, open('Not all instruction parameters were consumed by a local route id.'));
      }
      return { attempt, scope, rendered, suffix };
    }
    const segments: string[] = [];
    let item = parsed.instructions[0];
    while (item != null) {
      if (item.parameterCount || item.open || item.close || item.children.length > 1) {
        return failed(scope, open('Review RC parameter, group or sibling syntax as separate targets.'));
      }
      if (item.viewport != null) {
        if (viewport != null || item.children.length !== 0) return failed(scope, open('Several viewport levels need live placement.'));
        viewport = item.viewport;
      }
      segments.push(item.component);
      item = item.children[0];
    }
    path = segments.join('/');
    if (viewport === 'default') rendered = path;
  }
  const attempt = resolver.path(scope, path, viewport, preview, old, fallback);
  return { scope, rendered, suffix, attempt };
}

function resolveInput(
  resolver: NavigationResolver, input: MigrationInput, scope: Placement, reading: Reading, observe?: ObserveLookup,
): Intent {
  const preview = reading !== 'active';
  let value = input.value;
  if (value.kind === 'unknown') return failed(scope, open(value.reason));
  if (value.kind === 'invalid') {
    if (preview || value.component == null) {
      const reason = !preview && generator(input) ? 'Generation requires a component instruction (AUR3404).'
        : preview ? `Invalid navigation instruction (AUR3400: ${value.fault}).`
          : 'RC requires component on an instruction object (AUR3400).';
      return failed(scope, { kind: 'invalid', reason, failureCode: !preview && generator(input) ? 'AUR3404' : 'AUR3400' });
    }
    // A conflicting path or route was ignored on the released component arm.
    value = { kind: 'object', slot: 'component', value: value.component, params: {}, viewport: null, children: [] };
  }
  if (value.kind === 'array') {
    if (value.items.length !== 1) return failed(scope, open('Multiple simultaneous targets require viewport and address order checks.'));
    const first = value.items[0]!;
    if (first.kind === 'string') {
      const selected = location(scope, first.value, preview);
      if (selected.prefix) return failed(scope, open('Review the unresolved context prefix inside this instruction array.'));
      if (!/^[\w-]+(?:\/[\w-]+)*$/u.test(selected.text)) {
        return failed(scope, open('Check punctuation and URL syntax inside the instruction array.'));
      }
      observe?.(pathLookup(selected, preview ? 'path' : 'id-or-path'));
      const attempt = preview ? resolver.path(selected.scope, selected.text, null, true, false)
        : itemPath(resolver, selected.scope, selected.text, null);
      return { scope: selected.scope, rendered: selected.text, suffix: '', attempt };
    }
    if (first.kind !== 'object' && first.kind !== 'component') return failed(scope, open('Cannot prove the array target.'));
    value = first;
  }
  if (value.kind !== 'string') {
    if (preview && input.slot === 'route' && !input.companionParams && value.kind === 'object') {
      return failed(scope, { kind: 'invalid', reason: 'Explicit route: accepts a route id or component, not an instruction object.' });
    }
    return structured(resolver, input, scope, value, reading, input.value.kind === 'array' ? 'array' : 'top', observe);
  }
  const raw = value.value;
  if (preview && input.slot === 'route') {
    observe?.(localLookup(scope, 'id'));
    const target = identity(resolver, scope, raw, {}, null, true);
    return target.kind === 'match' ? { scope: target.scope, rendered: target.path, suffix: querySuffix(target.query), attempt: target }
      : failed(scope, target);
  }
  const selected = location(scope, raw, preview);
  if (raw.startsWith('?') || raw.startsWith('#') || raw === '.' || raw === '..' || raw === '') {
    if (raw.startsWith('?') || raw.startsWith('#')) {
      if (input.kind === 'guard') return failed(scope, open('Guard redirects start at the root. Check the default route, not a query change on the displayed page.'));
      return failed(selected.scope, open(preview
        ? 'The proposal applies a query or fragment alone to the displayed page. Check its current path and history.'
        : 'The original instruction can navigate to a default route instead of retaining the displayed page. Test after leaving home.'));
    }
    return failed(selected.scope, open('This instruction depends on the displayed page and default child. Check which child remains mounted.'));
  }
  if (input.kind === 'guard' && selected.text !== raw) return failed(scope, open('Check guard prefix handling separately from an ordinary router call.'));
  const path = selected.text.split(/[?#]/u, 1)[0]!;
  if (path.split('/').some(part => part === '.' || part === '..')) {
    return failed(selected.scope, open('Check interior dot traversal and context rebasing.'));
  }
  // A scalar load's query does not change lookup. Active inspection can
  // explain the separate hook/helper inputs when the option is settled;
  // this does not establish migration equivalence or justify an edit.
  const projectQuery = resolver.purpose === 'inspection' && scope.options.treatQueryAsParameters === true
    && (scope.options.activeProfile === FREEZE_PROFILE || publishedFrameworkTarget(scope.options.activeProfile) != null);
  if (input.kind === 'imperative' && input.operation === 'load' && scope.options.treatQueryAsParameters !== false
    && (input.queryParams != null || (!projectQuery && selected.text[path.length] === '?'))) {
    return failed(selected.scope, open('Check treatQueryAsParameters: loading can receive query values as route parameters.'));
  }
  if (input.queryParams != null && (!/^[\w.-]+(?:\/[\w.-]+)*$/u.test(path)
    || (scope.options.useUrlFragmentHash && raw.includes('#')))) {
    return failed(selected.scope, open('Check queryParams with viewport, instruction syntax, or a hash that could change the path.'));
  }
  observe?.(pathLookup(selected, preview ? 'path' : 'id-or-path'));
  const result = scalar(resolver, selected.scope, selected.text, preview, null, { queryParams: input.queryParams });
  return { ...result, origin: selected.scope, scope: selected.display,
    rendered: result.rendered == null ? null : selected.prefix + result.rendered };
}

export function generator(input: MigrationInput): boolean {
  return input.operation === 'generatePath' || input.operation === 'generateRootedPath' || input.operation === 'generateRelativePath';
}

function generate(
  resolver: NavigationResolver, input: MigrationInput, start: Placement, reading: Reading, observe?: ObserveLookup,
): Effect {
  const preview = reading !== 'active';
  const array = input.operation === 'generatePath' && input.value.kind === 'array' && input.value.items.length === 1
    && input.value.items[0]?.kind === 'string';
  if (input.value.kind === 'array' && input.value.items.length === 1) {
    if (array && input.value.frozen && !preview) {
      return effect({ kind: 'invalid', reason: 'frozen array' }, 'throws',
        'Synchronous TypeError: the released path generator writes back to the frozen array.');
    }
    input = { ...input, value: input.value.items[0]! };
  }
  const raw = input.value.kind === 'string' ? input.value.value : null;
  let result: Intent;
  if (raw != null && !preview) {
    const selected = componentPrefix(start, raw);
    observe?.(pathLookup(selected, 'id'));
    const id = resolver.identity(selected.scope, selected.text, {}, null, false);
    if (id.kind === 'unknown') return unknown(id.reason);
    result = { scope: selected.scope, attempt: id, rendered: id.kind === 'match' ? id.path : selected.text, suffix: '' };
  } else result = resolveInput(resolver, input, start, reading, observe);
  if (result.attempt.kind === 'unknown') return unknown(result.attempt.reason);
  if (result.rendered == null) return effect(result.attempt, 'throws', 'Generation throws. ' +
    (result.attempt.kind === 'match' ? '' : result.attempt.reason));
  const rooted = input.operation === 'generateRootedPath';
  if (rooted && (result.scope.prefix == null || hasNamedAncestor(result.scope))) {
    return unknown('Generating the rooted address requires the active parent path and viewport.');
  }
  const written = (result.scope.options.useUrlFragmentHash && (rooted || result.scope.parent == null) ? '/#/' : '')
    + (rooted ? joinRoutePath(result.scope.prefix ?? '', result.rendered) : result.rendered) + result.suffix;
  const mutation = !array ? '' : preview ? ' The string array is preserved.' : ' The string array is rewritten in place.';
  return { ...effect(result.attempt, 'generated', `Generates "${written}" without navigating or validating a click.` + mutation,
    { address: written, destination: null }), mutatesArray: array && !preview };
}

function address(scope: Placement, path: string, suffix: string, preview: boolean): string | null {
  if (scope.prefix == null) return null;
  const base = deploymentPrefix(scope.options.deployment.pathname, preview);
  return base + (scope.options.useUrlFragmentHash ? '/#/' : '/') + joinRoutePath(scope.prefix, path) + suffix;
}

function renderedHref(scope: Placement, path: string, suffix: string, input: MigrationInput, preview: boolean) {
  const rules = routerInterpretation(scope.options.activeProfile);
  if (!preview && rules != null && scope.prefix != null) {
    // Managed href began applying the deployment base before hash-mode load.
    const hash = scope.options.useUrlFragmentHash === true;
    const includeBase = input.slot === 'href' ? rules.managedHrefBase : !hash || rules.hashLoadBase;
    // RC ViewportInstructionTree.toUrl(false) joins *instructions*, not
    // the normalized address from the last successful activation. Only
    // the first empty level is removed. A later empty layout can produce
    // /accounts/42//security, which does not reopen /accounts/42/security.
    const parents: string[] = [];
    for (let cursor = scope; cursor.parent; cursor = cursor.parent) parents.unshift(cursor.owner.paths[0]!);
    if (parents[0] === '') parents.shift();
    const prefix = parents.join('/');
    const rendered = (hash ? '/#/' : '') + (prefix ? prefix + '/' : '') + path + suffix;
    if (!includeBase) return rendered;
    return deploymentPrefix(scope.options.deployment.pathname, false) + '/' + rendered.replace(/^\//u, '');
  }
  return address(scope, path, suffix, preview);
}

function readAddress(resolver: NavigationResolver, root: Placement, value: string, preview: boolean, legacy: boolean): Match | 'no-path' | null {
  const prefix = deploymentPrefix(root.options.deployment.pathname, preview) + (root.options.useUrlFragmentHash ? '/#/' : '/');
  if (!value.startsWith(prefix)) return null;
  // getPath() already normalizes the route once on every version. RC
  // then passes that application path back through its public load().
  let raw = normalizeBrowserPath(value.slice(prefix.length), preview, root.options.useUrlFragmentHash === true);
  if (raw.split(/[?#]/u, 1)[0]!.split('/').some(part => part === '.' || part === '..')) return null;
  // On startup Router.load receives LocationManager.getPath(), not the
  // original address. With a non-root history base this result still has
  // a leading slash. Run the scalar location step just as for an app call.
  // E.g. /app/apple → /apple → le before #2443, not apple. A fragment
  // is parsed after base removal and must not itself lose another base.
  if (!preview && !root.options.useUrlFragmentHash) {
    raw = location(root, prefix === '/' ? raw : '/' + raw, false).text;
    if (!raw) return null;
  }
  try {
    let pick = scalar(resolver, root, raw, preview, null, { browserLegacy: legacy, fallback: !legacy }).attempt;
    if (legacy && pick.kind === 'no-path') pick = scalar(resolver, root, raw, true).attempt;
    pick = resolver.finish(pick, preview);
    if (pick.kind === 'no-path') return 'no-path';
    return pick.kind === 'match' && !resolver.guarded(pick) && !resolver.implicitChild(pick) ? pick : null;
  } catch (error) {
    if (error instanceof URIError || error instanceof RouteExpressionParseFailure) return null;
    throw error;
  }
}

/** Only cold entry starts from the root (all children share its options).
 * Keep copy, reload and historical roles separate, but recognize a spelling
 * once per captured root and interpretation, including unresolved entries. */
function entries(resolver: NavigationResolver, scope: Placement, reading: Reading) {
  const root = rootOf(scope);
  const reads = resolver.entryReads.get(root) ?? new Map<string, Match | 'no-path' | null>();
  resolver.entryReads.set(root, reads);
  const lookup = (value: string | null) => {
    if (value == null) return null;
    const key = reading + ':' + value;
    const cached = reads.get(key);
    if (cached !== undefined) return cached;
    const match = readAddress(resolver, root, value, reading !== 'active', reading === 'legacy');
    reads.set(key, match);
    return match;
  };
  return {
    enter: (value: string | null) => {
      const match = lookup(value);
      return match === 'no-path' ? null : match;
    },
    misses: (value: string) => lookup(value) === 'no-path',
  };
}

/** #2591: on the released routers a browser event can be mistaken
 * for the last API instruction even though its query changed. Limit
 * this conditional review to one ordinary matching id/path at the root;
 * a call is not proof that the user ever took a second step or pressed Back. */
export function queryHistoryCase(input: MigrationInput, effect: Effect): boolean {
  const { outcome, attempt } = effect;
  if (input.kind !== 'imperative' || input.operation !== 'load' || input.context !== 'root'
    || input.options?.historyStrategy !== 'push' || input.options.useUrlFragmentHash !== false
    || input.value.kind !== 'string' || !outcome.address?.includes('?')
    || attempt.kind !== 'match' || attempt.selected.parent || attempt.implicit || attempt.redirected) return false;
  const name = input.value.value.split(/[?#]/u, 1)[0]!;
  return /^[\w-]+$/u.test(name) && name === attempt.path && name === attempt.destination.id;
}

export function previousEntries(effect: Effect, original: Outcome) {
  const previousHref = effect.enter?.(original.href)?.destination ?? null;
  const previousAddress = effect.enter?.(original.address)?.destination ?? null;
  const saved = original.href != null ? previousHref : previousAddress;
  const distinct = original.href != null && original.address != null && original.href !== original.address;
  const describe = (address: string, value: Destination | null) => value ? label(value)
    : effect.misses?.(address) ? 'no matching route' : 'unresolved';
  const address = original.href ?? original.address;
  const summary = [
    effect.outcome.summary,
    distinct ? `Prior href ${original.href} → ${describe(original.href, previousHref)}.` : '',
    distinct ? `Prior written URL ${original.address} → ${describe(original.address, previousAddress)}.`
      : address && (saved || effect.misses?.(address)) ? `Prior address → ${describe(address, saved)}.` : '',
  ].filter(Boolean).join(' ');
  return { previousHref, previousAddress, summary, saved, distinct };
}

export function withHistory(effect: Effect, original: Outcome): Outcome {
  const { previousHref, previousAddress, summary, saved, distinct } = previousEntries(effect, original);
  return { ...effect.outcome, saved, summary, ...(distinct ? { previousHref, previousAddress } : {}) };
}

function label(target: Destination): string {
  const params = Object.entries(target.parameters).map(([name, value]) => ` ${name}=${value}`).join('');
  return target.component + params;
}

function hasNamedAncestor(scope: Placement): boolean {
  for (let parent = scope.parent; parent; parent = parent.parent) {
    if (parent.viewports.some(view => view.name !== 'default')) return true;
  }
  return false;
}

/** URL after successful activation, not necessarily what was clicked or read. */
export function writtenAddress(pick: Match, reading: Reading, suffix = '') {
  const viewport = pick.destination.viewport;
  const qualifier = reading === 'active' && viewport != null && viewport !== 'default' ? '@' + viewport : '';
  return address(pick.scope, (reading === 'legacy' ? pick.legacyPath : pick.path) + qualifier, suffix, reading !== 'active');
}

function navigation(
  resolver: NavigationResolver, input: MigrationInput, scope: Placement, reading: Reading,
  enter: NonNullable<Effect['enter']>, plan: Intent,
): Effect {
  const preview = reading !== 'active';
  const legacy = reading === 'legacy';
  const pick = resolver.finish(plan.attempt, preview);
  if (pick.kind === 'unknown') return unknown(pick.reason);
  const link = input.kind === 'template' && input.native !== 'non-anchor' && !input.customAttribute;
  const href = !link || plan.rendered == null ? null : renderedHref(plan.scope, plan.rendered, plan.suffix, input, preview);
  if (input.customAttribute) {
    const output = plan.rendered == null ? null : address(plan.scope, plan.rendered, plan.suffix, preview);
    const reason = 'A custom output attribute is not a generated href. Check its value and consumer separately.';
    const summary = output == null ? reason : `Custom output: ${output}. ${reason}`;
    return { ...effect(pick, 'custom-attribute', summary), uncertain: reason };
  }
  const copied = enter(href)?.destination ?? null;
  if (pick.kind !== 'match') {
    const disposition = link && plan.rendered == null ? 'no-href' : pick.kind === 'no-path' ? 'no-match'
      : (pick.kind === 'invalid' || pick.kind === 'decoding') && !preview ? 'throws' : 'rejected';
    const effectText = disposition === 'no-href' ? 'No generated href; click not inferred.'
      : disposition === 'no-match' ? 'Unmatched path (AUR3401).' : disposition === 'throws' ? 'Throws synchronously.' : 'Navigation rejected.';
    return effect(pick, disposition, effectText + ' ' + pick.reason, { href, copied });
  }
  const multiple = (placement: Placement | null): boolean => placement != null
    && (placement.viewports.length > 1 || multiple(placement.parent));
  const limitation = resolver.guarded(pick)
    ? 'A canLoad guard may redirect or cancel. Check the guard outcome before relying on an address.'
    : scope.options.historyStrategy !== 'push' && scope.options.historyStrategy !== 'replace'
      ? 'History writes are disabled or dynamic. Check the URL that remains after navigation.'
    : pick.config.viewport != null && pick.config.viewport !== 'default' && pick.config.viewport !== pick.destination.viewport
      ? 'The configured viewport differs from the selected host. Check if this route survives URL generation.'
    : resolver.implicitChild(pick)
      ? 'A default viewport or empty child can add another destination. Inspect the complete navigation.'
    : multiple(pick.selected)
      ? 'Multiple viewports affect URL order and which destinations survive reload. Test the complete layout.'
    : hasNamedAncestor(pick.selected)
      ? 'A named ancestor viewport can add a qualifier to a parent segment of the written URL. Check the entire address, not just the link.'
      : pick.scope.prefix == null ? 'A parent alias or parameter determines the written address and reload.' : null;
  if (limitation != null) {
    const rendered = legacy && input.value.kind !== 'string' ? null : href;
    return {
      ...effect(pick, 'conditional', `Planned target: ${label(pick.destination)}. ${limitation}`, {
        href: rendered, copied: rendered == null ? null : copied,
      }),
      uncertain: limitation,
    };
  }
  const written = writtenAddress(pick, reading, plan.suffix);
  const reload = enter(written)?.destination ?? null;
  const verb = input.kind === 'guard' ? 'Redirect' : input.kind === 'template' ? 'Click' : 'Load';
  const summary = [
    href == null ? '' : `href ${href}.`,
    pick.implicit ? `${verb} → ${pick.implicit} then default child ${label(pick.destination)} by empty id.`
      : `${verb} → ${label(pick.destination)} via ${pick.destination.match} in ${pick.selected.label}.`,
    written == null ? 'Address depends on the parent.' : `Address ${written}.`,
    reload == null ? '' : `Reload → ${label(reload)}.`,
    copied == null ? '' : `Copy → ${label(copied)}.`,
  ].filter(Boolean).join(' ');
  return effect(pick, 'planned', summary, { href, address: written, reload, copied });
}

/** The source owner does not necessarily own the call. A leading slash
 * can rebase a path, and a route id can be found above the starting table.
 * Describe the resolver's actual result rather than counting URL segments. */
function withLookup(input: MigrationInput, base: Placement, start: Placement, navigation: Effect): Effect {
  const match = navigation.attempt;
  if (match.kind === 'unknown') return navigation;
  const receiver = input.kind === 'guard' ? 'Guard redirect'
    : input.call?.receiver ? input.call.receiver + '.' + input.operation : input.operation;
  const why = base !== start ? 'path from ' + base.label
    : input.context === 'root' ? 'root context' : input.context === 'parent' ? 'parent context'
    : input.kind === 'template' ? 'template context'
    : input.call?.receiver === 'IRouter' ? 'explicit context' : 'injected context';
  const initial = `${receiver} starts at ${start.label} (${why}).`;
  if (match.kind !== 'match') return { ...navigation, outcome: { ...navigation.outcome, lookup: initial } };
  const { selected, destination } = match;
  const where = selected === start ? 'here' : 'in ' + selected.label;
  const upward = destination.match === 'id' && start !== selected && input.options?.activeProfile === FREEZE_PROFILE;
  // Do not call a nested child or an explicit context switch an ancestor lookup.
  let ancestor = false;
  if (upward) {
    for (let cursor = start.parent; cursor; cursor = cursor.parent) {
      if (cursor === selected) ancestor = true;
    }
  }
  const lookup = `${initial} Matched by ${destination.match} ${where}`
    + (ancestor ? ' (ancestor).' : '.');
  return { ...navigation, outcome: { ...navigation.outcome, lookup } };
}

export function evaluate(
  resolver: NavigationResolver, input: MigrationInput, reading: Reading, observe?: ObserveLookup,
): Effect {
  const preview = reading !== 'active';
  const scope = navigationOrigin(input);
  if (!scope) return unknown('No single routing context is proved for this source.');
  const options = scope.options;
  const rules = routerInterpretation(options.activeProfile);
  if (options.activeProfile === FREEZE_PROFILE && resolver.index.target != null && resolver.index.target !== FREEZE_PROFILE) {
    return unknown('The Aurelia 2.0 preview is active. The historical router-only overlays require the earlier compiler surface. Compare a release under its original registration.');
  }
  const syntax = resolver.index.entrySyntax(options);
  if (syntax.problem) return unknown(syntax.problem);
  if (options.deployment.basis === 'open') return unknown('Verify the document base URL and the configured router base before comparing destinations.');
  if (syntax.legacy && reading === 'proposal') reading = 'legacy';
  // A framework comparison evaluates two independent, committed interpretations.
  // Only an inventory overlays the historical redesign on one active app.
  const inventory = resolver.index.target != null && options.activeProfile !== FREEZE_PROFILE;
  if (input.native === 'disabled-href' && rules != null && options.linkOptionsClosed
    && options.registrationProblem == null && (!inventory || !rules.splitPathAndIdentity)) {
    const active = preview && inventory ? routerInterpretation(resolver.index.target) : rules;
    const literal = active?.disabledHrefLiteral === true;
    const value = input.value;
    let href: string | null;
    if (value.kind === 'string' && /^\/?[\w-]+(?:\/[\w-]+)*$/u.test(value.value)) {
      const selected = location(scope, value.value, preview);
      href = literal ? value.value : renderedHref(selected.display, selected.prefix + selected.text, '', input, preview);
    } else if (value.kind === 'object' && literal) {
      href = '[object Object]';
    } else if (value.kind === 'object') {
      const result = structured(resolver, input, scope, value, reading, 'top');
      if (result.rendered == null) return unknown('Inspect the href produced from the disabled object binding.');
      href = renderedHref(result.scope, result.rendered, result.suffix, input, preview);
    } else return unknown('Inspect the raw href and possible object stringification with useHref disabled.');
    if (href == null) return unknown('A rewritten href requires the mounted parent path.');
    const summary = literal
      ? `useHref: false leaves "${href}" literal for the browser. No router click.`
      : `useHref: false still writes ${href}, but lets the browser handle the click.`;
    return { outcome: { destination: null, href, address: null, copied: null, reload: null,
      disposition: literal ? 'native-literal' : 'native-rewritten', summary }, attempt: open(summary), uncertain: null };
  }
  if (!rules || (inventory && rules.splitPathAndIdentity)) return unknown(rules?.splitPathAndIdentity
    ? 'The redesign is already active. For a release baseline, review the original source with published RC packages and the installed profile.'
    : 'No supported router version is proved at this registration.');
  if (options.registrationProblem != null) return unknown(options.registrationProblem);
  if (input.bindingError) {
    return effect({ kind: 'invalid', reason: input.bindingError, failureCode: 'AUR0707' }, 'compile-error', input.bindingError);
  }
  const unsupportedEager = options.useEagerLoading && (inventory || preview || scope.parent || generator(input)
    || input.slot === 'route' || input.queryParams || input.value.kind !== 'string'
    || !/^[\w-]+(?:\/[\w-]+)+$/u.test(input.value.value));
  if (!options.linkOptionsClosed || unsupportedEager || options.useUrlFragmentHash == null) {
    return unknown('Check dynamic router options or the application-wide eager recognizer.');
  }
  if (input.queryParams != null && (input.contract || input.value.kind !== 'string'
    || (options.activeProfile !== FREEZE_PROFILE && publishedFrameworkTarget(options.activeProfile) == null)
    || (inventory && options.installedRouterVersion !== options.activeProfile))) {
    return unknown('Review queryParams separately. Only string loads on a registered router from a release or the 2.0 preview are supported.');
  }
  if (input.operation === 'isActive') return unknown(preview
    ? 'Check the proposed active match against the displayed page, including its parameters and nested children. A planned destination is not proof of an active link.'
    : 'Test the current instruction tree with aliases, parameters and fallback. An active check is not the id-first dispatch used by load.');
  if (input.operation === 'createViewportInstructions') return unknown('Instruction construction alone does not establish a destination. Inspect the consumer.');
  if (input.native === 'native-href' || input.native === 'document-href') {
    const value = input.value;
    if (value.kind !== 'string') return unknown('Inspect the href produced on this non-HTML anchor host. No router click is inferred.');
    const fragment = input.native === 'document-href' && /^#[\w.-]+$/u.test(value.value);
    let href: string | null;
    if (fragment && preview) href = value.value;
    else if (fragment && !options.useUrlFragmentHash) href = renderedHref(scope, '', value.value, input, preview);
    else if (/^\/?[\w-]+(?:\/[\w-]+)*$/u.test(value.value)) {
      const selected = location(scope, value.value, preview);
      href = renderedHref(selected.display, selected.text, '', input, preview);
    } else return unknown('No router click on this host. Inspect the written href and document base.');
    if (href == null) return unknown('No router click on this host. Check the rendered element and address.');
    const summary = fragment ? `Document reference: ${href}. No router click.` : `Native href: ${href}. No router click.`;
    return { outcome: { destination: null, href, address: null, copied: null, reload: null, disposition: 'native', summary },
      attempt: open(summary), uncertain: null };
  }
  if (input.native === 'download' || input.native === 'new-window') {
    const browser = preview || (input.native === 'new-window' && input.slot === 'href');
    return unknown(browser
      ? 'This markup hands the click to the browser. Inspect the rewritten URL, download or window target.'
      : 'The original router can intercept even with this markup. Compare download or new-window handling on the proposal.');
  }
  if (input.native === 'browser') return unknown('The external marker leaves the click to the browser. Check any attribute written by load.');
  // Entry belongs to the routing context, not to the result of dispatch.
  // A guard can veto this click while a previously issued URL (or a copy
  // under LegacyUrlSyntax) independently selects a different, unguarded page.
  const entry = generator(input) ? undefined : entries(resolver, scope, reading);
  try {
    if (!entry) return generate(resolver, input, scope, reading, observe);
    const plan = resolveInput(resolver, input, scope, reading, observe);
    const result = {
      ...navigation(resolver, input, scope, reading, entry.enter, plan), ...entry,
      ...(observe && { query: plan.suffix.startsWith('?') ? plan.suffix.slice(1).split('#', 1)[0]! : '' }),
    };
    if (syntax.late && reading === 'proposal' && options.activeProfile === FREEZE_PROFILE) {
      result.outcome = { ...result.outcome, summary: result.outcome.summary + ' LegacyUrlSyntax was registered after app() created the router.' };
    }
    if (syntax.legacy) {
      result.outcome = { ...result.outcome, summary: result.outcome.summary + ' LegacyUrlSyntax is registered for URL entry.' };
    }
    return resolver.index.target === FREEZE_PROFILE ? withLookup(input, scope, plan.origin ?? scope, result) : result;
  } catch (error) {
    if (error instanceof URIError || error instanceof RouteExpressionParseFailure) {
      return { ...unknown('Malformed or unsupported route expression. Compare the original input at runtime.'), ...entry };
    }
    throw error;
  }
}
