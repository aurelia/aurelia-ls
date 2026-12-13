import type { SemanticRouterMigrationOutcome as Outcome, SemanticRouterMigrationDestination as Destination } from '../api/router-migration.js';
import type { IdentityHandle } from '../kernel/handles.js';
import type { ImperativeNavigationValue as Value } from './imperative-types.js';
import { routerInterpretation } from './interpretation.js';
import { joinRoutePath, rootOf, type Placement } from './migration-context.js';
import type { MigrationInput } from './migration-input.js';
import { type NavigationResolver, open, type Attempt, type Match } from './migration-resolution.js';
import { parseRouteExpression, RouteExpressionParseFailure } from './route-expression-parser.js';
import { normalizeRouterStringNavigationInstructionPrefix, RouterStringNavigationInstructionPrefixKind } from './router-string-navigation-instruction.js';

export interface Effect {
  readonly outcome: Outcome;
  readonly attempt: Attempt;
  readonly uncertain: string | null;
  /** Same component can be mounted repeatedly, even at the same source. */
  readonly reentry?: readonly (IdentityHandle | undefined)[];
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
  return { scope, text: prefix.routeExpressionInput };
}

interface Intent {
  readonly attempt: Attempt;
  readonly scope: Placement;
  /** Value before the click-time id retry. Null means no address was generated. */
  readonly rendered: string | null;
  readonly suffix: string;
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
  const selected = prefixed(scope, token);
  return resolver.identity(selected.scope, selected.text, params, viewport, true);
}

/** Child and array strings enter RC as individual viewport instructions.
 * Without eager params, path recognition precedes the local id retry. */
function itemPath(resolver: NavigationResolver, scope: Placement, text: string, viewport: string | null): Attempt {
  const path = resolver.path(scope, text, viewport, false, false, false);
  return path.kind === 'no-path' ? resolver.path(scope, text, viewport, false, true) : path;
}

function structured(
  resolver: NavigationResolver, input: MigrationInput, scope: Placement,
  value: Extract<Value, { kind: 'component' | 'object' }>, preview: boolean, local: boolean, nested = local,
): Intent {
  const params = value.params ?? {};
  const viewport = value.viewport ?? null;
  let attempt: Attempt;
  if (value.kind === 'component') {
    if (value.identity == null) return failed(scope, open('The component identity is unresolved.'));
    attempt = resolver.identity(scope, value.identity, params, viewport, preview, true, preview && !local);
  } else {
    if (!preview && value.slot !== 'component') {
      return failed(scope, { kind: 'invalid', reason: 'RC requires component on an instruction object (AUR3400).' });
    }
    if (value.slot === 'path') {
      if (value.hasChildren || value.children.length > 0) return failed(scope,
        { kind: 'invalid', reason: 'A path target cannot also carry child instructions (AUR3408).' });
      if (value.hasParams || Object.keys(params).length > 0) return failed(scope, open('Parameter substitution needs a closed path pattern.'));
      const selected = prefixed(scope, value.value);
      return scalar(resolver, selected.scope, selected.text, true, viewport);
    }
    const eager = preview || generator(input) || !nested || value.hasParams || Object.keys(params).length > 0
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
  if (children.length > 1) return failed(scope, open('Sibling children require the active viewport order.'));
  if (children.length === 1) {
    const child = resolver.child(attempt);
    if (child == null) return failed(scope, open('Child navigation needs one resolved parent placement.'));
    const target = children[0]!;
    const nested = target.kind === 'string'
      ? preview || generator(input)
        ? identity(resolver, child, target.value, {}, null, preview, true)
        : itemPath(resolver, child, target.value, null)
      : target.kind === 'component' || target.kind === 'object'
        ? structured(resolver, input, child, target, preview, true).attempt
        : open('The child target shape is not static.');
    if (nested.kind !== 'match') return failed(scope, generator(input) && !preview
      ? open('A child could not be generated eagerly. Check the original promise rejection before comparing the proposed throw.') : nested);
    attempt = { ...nested, scope: attempt.scope, guarded: resolver.guarded(attempt) || resolver.guarded(nested), path: joinRoutePath(attempt.path, nested.path),
      query: [attempt.query, nested.query].filter(Boolean).join('&') };
  }
  const qualifier = !preview && viewport && viewport !== 'default' ? '@' + viewport : '';
  return { attempt, scope: attempt.scope, rendered: attempt.path + qualifier, suffix: querySuffix(attempt.query) };
}

function scalar(
  resolver: NavigationResolver, scope: Placement, text: string, preview: boolean, viewport: string | null = null,
  browserLegacy = false, fallback = true,
): Intent {
  let path = text;
  const old = !preview || browserLegacy;
  const query = text.search(/[?#]/u);
  const tail = query < 0 ? '' : text.slice(query);
  const fragment = tail.indexOf('#');
  const search = fragment < 0 ? tail : tail.slice(0, fragment);
  const suffix = querySuffix(new URLSearchParams(search).toString(), fragment < 0 ? null : tail.slice(fragment + 1));
  let rendered = query < 0 ? text : text.slice(0, query);
  if (/[^\x21-\x7e]|[\\{}<>"`]/u.test(rendered)) return failed(scope,
    open('Check browser path encoding and normalization of the authored URL.'));
  path = rendered;
  if (old) {
    const parsed = parseRouteExpression(text);
    if (parsed.instructions.length !== 1) return failed(scope, open('Composite navigation needs all sibling placements and their order.'));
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

function resolveInput(resolver: NavigationResolver, input: MigrationInput, scope: Placement, preview: boolean): Intent {
  let value = input.value;
  if (value.kind === 'unknown') return failed(scope, open(value.reason));
  if (value.kind === 'array') {
    if (value.items.length !== 1) return failed(scope, open('Multiple simultaneous targets require viewport and address order checks.'));
    const first = value.items[0]!;
    if (first.kind === 'string') {
      const attempt = preview ? resolver.path(scope, first.value, null, true, false)
        : itemPath(resolver, scope, first.value, null);
      return { scope, rendered: first.value, suffix: '', attempt };
    }
    if (first.kind !== 'object' && first.kind !== 'component') return failed(scope, open('Cannot prove the array target.'));
    value = first;
  }
  if (value.kind !== 'string') {
    if (preview && input.slot === 'route' && !input.companionParams && value.kind === 'object') {
      return failed(scope, { kind: 'invalid', reason: 'Explicit route: accepts a route id or component, not an instruction object.' });
    }
    return structured(resolver, input, scope, value, preview, false, input.value.kind === 'array');
  }
  const raw = value.value;
  if (preview && input.slot === 'route') {
    const target = identity(resolver, scope, raw, {}, null, true);
    return target.kind === 'match' ? { scope: target.scope, rendered: target.path, suffix: querySuffix(target.query), attempt: target }
      : failed(scope, target);
  }
  const selected = prefixed(scope, raw);
  if (raw.startsWith('?') || raw.startsWith('#') || raw === '.' || raw === '..' || raw === '') {
    return failed(selected.scope, open('This instruction depends on the currently shown page, default child, query or fragment.'));
  }
  if (input.kind === 'guard' && selected.text !== raw) return failed(scope, open('Check guard prefix handling separately from an ordinary router call.'));
  if (selected.text.split('/').some(part => part === '.' || part === '..')) {
    return failed(selected.scope, open('Check interior dot traversal and context rebasing.'));
  }
  return scalar(resolver, selected.scope, selected.text, preview);
}

export function generator(input: MigrationInput): boolean {
  return input.operation === 'generatePath' || input.operation === 'generateRootedPath' || input.operation === 'generateRelativePath';
}

function generate(resolver: NavigationResolver, input: MigrationInput, start: Placement, preview: boolean): Effect {
  if (input.value.kind === 'array' && input.value.items.length === 1) {
    input = { ...input, value: input.value.items[0]! };
  }
  const raw = input.value.kind === 'string' ? input.value.value : null;
  let result: Intent;
  if (raw != null && !preview) {
    const selected = prefixed(start, raw);
    const id = resolver.identity(selected.scope, selected.text, {}, null, false);
    if (id.kind === 'unknown') return unknown(id.reason);
    result = { scope: selected.scope, attempt: id, rendered: id.kind === 'match' ? id.path : selected.text, suffix: '' };
  } else {
    result = resolveInput(resolver, input, start, preview);
    if (preview && raw != null && result.rendered?.endsWith('/')) {
      result = { ...result, rendered: result.rendered.replace(/\/+$/u, '') };
    }
  }
  if (result.attempt.kind === 'unknown') return unknown(result.attempt.reason);
  if (result.rendered == null) return effect(result.attempt, 'throws', 'Generation throws. ' +
    (result.attempt.kind === 'match' ? '' : result.attempt.reason));
  const rooted = input.operation === 'generateRootedPath';
  if (rooted && result.scope.prefix == null) return unknown('Generating the rooted address requires the active parent path.');
  const written = (result.scope.options.useUrlFragmentHash && (rooted || result.scope.parent == null) ? '/#/' : '')
    + (rooted ? joinRoutePath(result.scope.prefix ?? '', result.rendered) : result.rendered) + result.suffix;
  return effect(result.attempt, 'generated', `Generates "${written}" without navigating or validating a click.`,
    { address: written, destination: null });
}

function address(scope: Placement, path: string, suffix: string): string | null {
  if (scope.prefix == null) return null;
  const base = (scope.options.basePath ?? '').replace(/\/$/u, '');
  return base + (scope.options.useUrlFragmentHash ? '/#/' : '/') + joinRoutePath(scope.prefix, path) + suffix;
}

function readAddress(resolver: NavigationResolver, origin: Placement, value: string | null, preview: boolean, legacy: boolean): Match | null {
  if (value == null) return null;
  const prefix = (origin.options.basePath ?? '').replace(/\/$/u, '') + (origin.options.useUrlFragmentHash ? '/#/' : '/');
  if (!value.startsWith(prefix)) return null;
  const raw = value.slice(prefix.length);
  const root = rootOf(origin);
  try {
    let pick = scalar(resolver, root, raw, preview, null, legacy, !legacy).attempt;
    if (legacy && pick.kind === 'no-path') pick = scalar(resolver, root, raw, true).attempt;
    return pick.kind === 'match' && !resolver.guarded(pick) ? pick : null;
  } catch (error) {
    if (error instanceof URIError || error instanceof RouteExpressionParseFailure) return null;
    throw error;
  }
}

function label(target: Destination): string {
  const params = Object.entries(target.parameters).map(([name, value]) => ` ${name}=${value}`).join('');
  return target.component + params;
}

function navigation(
  resolver: NavigationResolver, input: MigrationInput, scope: Placement, preview: boolean,
  legacy: boolean, oldAddress: string | null,
): Effect {
  const plan = resolveInput(resolver, input, scope, preview);
  const pick = plan.attempt;
  if (pick.kind === 'unknown') return unknown(pick.reason);
  const link = input.kind === 'template' && input.native !== 'non-anchor' && !input.customAttribute;
  const href = !link || plan.rendered == null ? null : address(plan.scope, plan.rendered, plan.suffix);
  if (input.customAttribute) {
    const output = plan.rendered == null ? null : address(plan.scope, plan.rendered, plan.suffix);
    const reason = 'A custom output attribute is not a generated href. Check its value and consumer separately.';
    const summary = output == null ? reason : `Custom output: ${output}. ${reason}`;
    return { ...effect(pick, 'custom-attribute', summary), uncertain: reason };
  }
  const copy = readAddress(resolver, scope, href, preview, legacy);
  const copied = copy?.destination ?? null;
  const saved = readAddress(resolver, scope, oldAddress, preview, legacy)?.destination ?? null;
  if (pick.kind !== 'match') {
    const disposition = link && plan.rendered == null ? 'no-href' : pick.kind === 'no-path' ? 'no-match'
      : pick.kind === 'invalid' && !preview ? 'throws' : 'rejected';
    const effectText = disposition === 'no-href' ? 'No generated href; click not inferred.'
      : disposition === 'no-match' ? 'Unmatched path (AUR3401).' : disposition === 'throws' ? 'Throws synchronously.' : 'Navigation rejected.';
    return effect(pick, disposition, effectText + ' ' + pick.reason, { href, copied, saved });
  }
  const multiple = (placement: Placement | null): boolean => placement != null
    && (placement.viewports.length > 1 || multiple(placement.parent));
  const limitation = resolver.guarded(pick)
    ? 'A canLoad guard may redirect or cancel. Check the guard outcome before relying on an address.'
    : multiple(pick.selected)
      ? 'Multiple viewports affect URL order and which destinations survive reload. Test the complete layout.'
      : pick.scope.prefix == null ? 'A parent alias or parameter determines the written address and reload.' : null;
  if (limitation != null) {
    return { ...effect(pick, 'conditional', `Planned target: ${label(pick.destination)}. ${limitation}`, { href: legacy && input.value.kind !== 'string' ? null : href }),
      uncertain: limitation };
  }
  const qualifier = !preview && pick.destination.viewport !== 'default' && pick.destination.viewport != null
    ? '@' + pick.destination.viewport : '';
  const path = legacy ? pick.path.replaceAll('@', '%40') : pick.path;
  const written = address(pick.scope, path + qualifier, plan.suffix);
  const reloaded = readAddress(resolver, scope, written, preview, legacy);
  const reload = reloaded?.destination ?? null;
  const verb = input.kind === 'guard' ? 'Redirect' : input.kind === 'template' ? 'Click' : 'Load';
  const summary = [
    href == null ? '' : `href ${href}.`,
    `${verb} → ${label(pick.destination)} via ${pick.destination.match} in ${pick.selected.label}.`,
    written == null ? 'Address depends on the parent.' : `Address ${written}.`,
    reload == null ? '' : `Reload → ${label(reload)}.`,
    copied == null ? '' : `Copy → ${label(copied)}.`,
    saved == null ? '' : `Prior address → ${label(saved)}.`,
  ].filter(Boolean).join(' ');
  return { ...effect(pick, 'planned', summary, { href, address: written, reload, copied, saved }),
    reentry: [copy?.config.identityHandle, reloaded?.config.identityHandle] };
}

export function evaluate(
  resolver: NavigationResolver, input: MigrationInput, preview: boolean,
  legacy = false, oldAddress: string | null = null,
): Effect {
  if (input.placement == null || input.context === 'unknown') return unknown('No single routing context is proved for this source.');
  const scope = input.context === 'root' ? rootOf(input.placement)
    : input.context === 'parent' ? input.placement.parent ?? input.placement : input.placement;
  const options = scope.options;
  const rules = routerInterpretation(options.activeProfile);
  if (input.native === 'disabled-href' && rules != null && options.linkOptionsClosed
    && options.registrationProblem == null && !rules.splitPathAndIdentity) {
    const active = preview ? routerInterpretation(resolver.index.target) : rules;
    const literal = active?.disabledHrefLiteral === true;
    const value = input.value;
    let href: string | null;
    if (value.kind === 'string' && /^\/?[\w-]+(?:\/[\w-]+)*$/u.test(value.value)) {
      const selected = prefixed(scope, value.value);
      href = literal ? value.value : address(selected.scope, selected.text, '');
    } else if (value.kind === 'object' && literal) {
      href = '[object Object]';
    } else if (value.kind === 'object') {
      const result = structured(resolver, input, scope, value, preview, false);
      if (result.rendered == null) return unknown('Inspect the href produced from the disabled object binding.');
      href = address(result.scope, result.rendered, result.suffix);
    } else return unknown('Inspect the raw href and possible object stringification with useHref disabled.');
    if (href == null) return unknown('A rewritten href requires the mounted parent path.');
    const summary = literal
      ? `useHref: false leaves "${href}" literal for the browser. No router click.`
      : `useHref: false still writes ${href}, but lets the browser handle the click.`;
    return { outcome: { destination: null, href, address: null, copied: null, reload: null,
      disposition: literal ? 'native-literal' : 'native-rewritten', summary }, attempt: open(summary), uncertain: null };
  }
  if (!rules || rules.splitPathAndIdentity) return unknown(rules?.splitPathAndIdentity
    ? 'The redesign is already active. Select installed RC rules to establish the migration baseline.'
    : 'No supported router version is proved at this registration.');
  if (options.registrationProblem != null) return unknown(options.registrationProblem);
  if (!options.linkOptionsClosed || options.useEagerLoading || options.useUrlFragmentHash == null) {
    return unknown('Check dynamic router options or the application-wide eager recognizer.');
  }
  if (input.operation === 'isActive') return unknown('isActive compares the shown route tree. Check aliases, parameters and fallback with the requested page active.');
  if (input.operation === 'createViewportInstructions') return unknown('Instruction construction alone does not establish a destination. Inspect the consumer.');
  if (input.native != null && input.native !== 'non-anchor') return unknown('The browser can own this interaction even when the router rewrites href. Test native click, copy and reload.');
  try {
    return generator(input) ? generate(resolver, input, scope, preview)
      : navigation(resolver, input, scope, preview, legacy, oldAddress);
  } catch (error) {
    if (error instanceof URIError || error instanceof RouteExpressionParseFailure) {
      return unknown('Malformed or unsupported route expression. Compare the original input at runtime.');
    }
    throw error;
  }
}
