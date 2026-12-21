import type { SemanticNavigationContext, SemanticNavigationContextRow, SemanticNavigationLevel } from '../api/navigation-context.js';
import type { SemanticRouterMigrationSource as Source } from '../api/router-migration.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import type { ExpressionAstNode } from '../expression/ast.js';
import type { AddressHandle, ProductHandle } from '../kernel/handles.js';
import { decodedSubspanSite, sourceSpanAddressForAddress } from '../kernel/source-address.js';
import type { KernelStore } from '../kernel/store.js';
import { TemplateProductDetails } from '../template/product-details.js';
import type { TemplateResourceRuntimeAnalysisEmission } from '../template/template-compilation-project-pass.js';
import { imperativeRegistrationProblem } from './imperative.js';
import { collectGuardNavigation } from './imperative-guards.js';
import { maybeImperativeNavigationTarget } from './imperative-selection.js';
import { routerInterpretation } from './interpretation.js';
import { imperativeInputs, navigationProviderProblem, navigationSite } from './migration.js';
import { MigrationContexts, navigationSource, type Placement } from './migration-context.js';
import { evaluate, navigationOrigin, type Effect, type NavigationLookup } from './migration-effect.js';
import type { MigrationInput } from './migration-input.js';
import { NavigationResolver } from './migration-resolution.js';
import { templateMigrationInputs } from './migration-templates.js';

interface Location {
  readonly filePath: string;
  readonly offset: number;
}

interface TemplateTarget {
  readonly resource: TemplateResourceRuntimeAnalysisEmission;
  readonly attribute: ProductHandle;
  readonly selection: Source;
  readonly explicitContext: boolean;
}

interface SelectedInput {
  readonly input: MigrationInput;
  readonly selection: Source;
  readonly explicitContext: boolean;
}

function absent(reason: string | null = null): SemanticNavigationContext {
  return { source: null, selection: null, text: null, kind: null, operation: null, rows: [], reason };
}

function contains(source: Source | null | undefined, at: Location): source is Source {
  return source != null && source.filePath === at.filePath && source.start <= at.offset && at.offset < source.end;
}

/** A scalar link's suffix is not the path hover, even when the installed
 * provider cannot be verified. Keep hash routing and leading fragments
 * intact. Resolve the whole instruction later for actual address evidence. */
function pathSelection(
  store: KernelStore, app: AureliaAppWorldProjectEmission, resource: TemplateResourceRuntimeAnalysisEmission,
  value: Source, address: AddressHandle | null, decoded: string,
): Source | null {
  let end = decoded.search(/[?#]/u);
  if (end < 0 || decoded.includes('${')) return value;
  if (decoded[end] === '#') {
    const root = resource.compilation.compilerWorld.world.appRoot;
    const hash = root == null ? null : app.routerOptions.readRouterOptionsForAppRoot(root)?.useUrlFragmentHash;
    if (hash || (hash == null && decoded.startsWith('/#'))) end = decoded.indexOf('?', end + 1);
  }
  if (end <= 0) return value;
  const span = sourceSpanAddressForAddress(store, address);
  const path = span && decodedSubspanSite(span, 0, end);
  return path && path.start === value.start && path.end <= value.end ? { ...value, end: path.end } : null;
}

/** Cheap negative path. The syntax only nominates an attribute; the
 * compiler-selected router resource has to own it before we report it. */
function templateTarget(
  store: KernelStore, app: AureliaAppWorldProjectEmission, resource: TemplateResourceRuntimeAnalysisEmission,
  at: Location, selected?: ProductHandle,
): TemplateTarget | null {
  const { attributeSyntax, bindingCommandLowering } = resource.compilation;
  for (const syntax of attributeSyntax.syntaxes) {
    const handle = syntax.attribute.productHandle;
    if (handle == null || (selected != null && handle !== selected)) continue;
    if (syntax.target !== 'load' && syntax.target !== 'href') continue;
    const attr = store.readProductDetail(TemplateProductDetails.HtmlAttribute, handle);
    if (!attr) continue;
    const value = navigationSource(store, app, attr.valueAddressHandle);
    if (!contains(value, at)) continue;
    const segments = bindingCommandLowering.multiBindingSegments.filter(s => s.attribute.productHandle === attr.productHandle);
    if (!segments.length) {
      const selection = syntax.command == null ? pathSelection(store, app, resource, value, attr.valueAddressHandle, attr.value) : value;
      if (contains(selection, at)) return { resource, attribute: handle, selection, explicitContext: false };
      continue;
    }
    const explicitContext = segments.some(s => s.bindable?.reference.name === 'context');
    for (const segment of segments) {
      const field = segment.bindable?.reference.name;
      if (field !== 'route' && field !== 'path' && !(field == null && /^path(?:\.|$)/u.test(segment.rawName))) continue;
      const source = navigationSource(store, app, segment.sourceAddressHandle);
      if (!contains(source, at)) continue;
      const selection = field === 'path' && segment.command == null
        ? pathSelection(store, app, resource, source, segment.sourceAddressHandle, segment.rawValue) : source;
      if (contains(selection, at)) return { resource, attribute: handle, selection, explicitContext };
    }
  }
  return null;
}

/** Bound objects carry several independent strings. The parser supplies
 * authored spans (including any entity decoding); never search raw text
 * for the first occurrence of a decoded route or a parameter value. */
function boundSelection(value: Source, expression?: ExpressionAstNode): Source | null {
  if (!expression) return value;
  let target = expression;
  if (target.$kind === 'ObjectLiteral') {
    const { keys, values } = target;
    const operands = values.filter((_, n) => keys[n] === 'route' || keys[n] === 'path' || keys[n] === 'component');
    if (operands.length !== 1) return null;
    target = operands[0]!;
  }
  const span = target.$kind === 'AccessMember' || target.$kind === 'AccessScope' ? target.name.span
    : target.$kind === 'PrimitiveLiteral' ? target.span : null;
  if (span == null || span.start < value.start || span.end > value.end) return null;
  return { filePath: value.filePath, start: span.start, end: span.end };
}

/** Reuse the cursor query's already selected owner. If more than one
 * owner is eligible, use navigationContextAt to keep the complete set. */
export function templateNavigationContextAt(
  store: KernelStore, app: AureliaAppWorldProjectEmission, resource: TemplateResourceRuntimeAnalysisEmission,
  attribute: ProductHandle, at: Location, signal?: AbortSignal,
): SemanticNavigationContext {
  signal?.throwIfAborted();
  const target = templateTarget(store, app, resource, at, attribute);
  return target ? inspect(store, app, at, [target], false, signal) : absent();
}

export function navigationContextAt(
  store: KernelStore, app: AureliaAppWorldProjectEmission, at: Location, signal?: AbortSignal, _incoming = false,
): SemanticNavigationContext {
  signal?.throwIfAborted();
  // A real script argument is not an embedded template. In particular,
  // skip the template inventory on the normal script-to-router path.
  const script = /\.(?:[cm]?[jt]s|[jt]sx)$/iu.test(at.filePath)
    && app.project.sourceOwnership.admissionForHostPath(at.filePath) != null
    && maybeImperativeNavigationTarget(at.filePath, app.project.inputGeneration.host.readFile(at.filePath) ?? '', at.offset);
  if (script) return inspect(store, app, at, [], true, signal);
  const targets: TemplateTarget[] = [];
  for (const resource of [...app.templates.resources, ...app.templates.authoringResources]) {
    signal?.throwIfAborted();
    const document = navigationSource(store, app, resource.compilation.html.document.sourceAddressHandle);
    if (document && !contains(document, at)) continue;
    const target = templateTarget(store, app, resource, at);
    if (target) targets.push(target);
  }
  return targets.length ? inspect(store, app, at, targets, false, signal) : absent();
}

function inspect(
  store: KernelStore, app: AureliaAppWorldProjectEmission, at: Location, targets: readonly TemplateTarget[],
  script: boolean, signal?: AbortSignal,
): SemanticNavigationContext {
  if (!app.routerOptions.readRouterOptions().length) return absent();
  const index = new MigrationContexts(store, app, null, signal, { filePath: at.filePath, start: at.offset, end: at.offset + 1 });
  const selected: SelectedInput[] = [];
  if (script) {
    for (const input of imperativeInputs(index)) {
      const selection = input.call?.selection;
      if (input.call?.ownership === 'router' && contains(selection, at)) {
        selected.push({ input, selection, explicitContext: input.call.explicitContext === true });
      }
    }
  } else {
    for (const target of targets) {
      for (const input of templateMigrationInputs(index, target)) {
        const selection = boundSelection(target.selection, input.targetExpression);
        if (contains(selection, at)) selected.push({ input, selection, explicitContext: target.explicitContext });
      }
    }
    if (!selected.some(s => s.input.excluded !== 'not-ours')) return absent();
    collectGuardNavigation(store, app, signal, index.guardOwners);
  }

  const first = selected[0];
  if (!first) return absent();
  const { selection, input: { source, text, kind, operation } } = first;
  if (selection.start < source.start || selection.end > source.end || !contains(source, at)
    || selected.some(s => s.input.operation !== operation || s.input.kind !== kind || s.input.text !== text
      || s.input.source.start !== source.start || s.input.source.end !== source.end
      || s.selection.start !== selection.start || s.selection.end !== selection.end)) {
    return absent('Overlapping sources do not establish one navigation token.');
  }
  if (app.project.inputGeneration.host.readFile(source.filePath)?.slice(source.start, source.end) !== text) {
    return absent('The navigation source no longer matches the authored text.');
  }
  const resolver = new NavigationResolver(index);
  const rows = selected.map(row => {
    signal?.throwIfAborted();
    return readPlacement(resolver, row);
  });
  return { source, selection, text, kind, operation, rows, reason: null };
}

function level(index: MigrationContexts, placement: Placement | null): SemanticNavigationLevel | null {
  if (!placement) return null;
  let depth = 0;
  for (let cursor = placement.parent; cursor; cursor = cursor.parent) depth++;
  return {
    depth, label: placement.label,
    component: placement.owner.component?.localName ?? placement.owner.component?.resolvedName ?? null,
    source: index.source(placement.owner.sourceAddressHandle),
  };
}

function statusOf({ outcome, uncertain }: Effect): SemanticNavigationContextRow['status'] {
  if (uncertain) return 'unknown';
  if (outcome.disposition.startsWith('native')) return 'native';
  if (outcome.disposition === 'generated') return 'generated';
  return outcome.disposition === 'planned' ? 'planned' : 'failure';
}

function readPlacement(resolver: NavigationResolver, { input, explicitContext }: SelectedInput): SemanticNavigationContextRow {
  const { index } = resolver;
  const site = navigationSite(input, index);
  const chain: SemanticNavigationLevel[] = [];
  for (let cursor = input.placement; cursor; cursor = cursor.parent) chain.unshift(level(index, cursor)!);
  const receiver = input.kind === 'template' ? 'template' as const : input.call?.receiver ?? null;
  const base = {
    owner: site.owner, ownerSource: site.ownerSource, placement: site.placement, placementSource: site.placementSource,
    installedVersion: site.installedVersion, activeProfile: site.activeProfile, registration: site.registration,
    chain, receiver, explicitContext,
  };
  // Collection can stop on the value before it checks service provenance.
  // A dynamic target needn't obscure its receiver, but must never promote
  // a type-only contract or a replaced service into an active context.
  const dynamic = input.call?.dynamicTargetOnly ? input.call : null;
  const provider = navigationProviderProblem(index, input);
  const problem = provider ?? (dynamic
    ? imperativeRegistrationProblem(index.app, dynamic, input.options)
    : input.reason)
    ?? (input.excluded && !dynamic ? 'The router does not have confirmed control of this input.'
      : input.contract ? 'Verify which router the caller supplies.'
      : input.customReceiver ? 'Check the link rendered by the custom element.' : null);
  const rules = routerInterpretation(site.activeProfile);
  if (problem || !rules) {
    return {
      ...base, status: 'unknown', reason: problem ?? 'No supported router version is proved at this registration.',
      context: 'unknown', origin: null, start: null, prefix: null, parentSteps: null, mode: null, matched: null,
      ancestor: false, outcome: null, failureCode: null,
    };
  }
  const observed: NavigationLookup[] = [];
  const effect = evaluate(resolver, input, rules.splitPathAndIdentity ? 'proposal' : 'active', lookup => observed.push(lookup));
  const { attempt, outcome } = effect;
  const lookup = observed[0];
  const matched = attempt.kind === 'match' ? attempt.selected : null;
  let ancestor = false;
  if (matched && attempt.kind === 'match' && attempt.destination.match === 'id') {
    for (let cursor = lookup?.scope.parent; cursor; cursor = cursor.parent) {
      if (cursor === matched) ancestor = true;
    }
  }
  const status = statusOf(effect);
  return {
    ...base, context: input.context, origin: level(index, navigationOrigin(input)), status,
    start: level(index, lookup?.scope ?? null), prefix: lookup?.prefix ?? null,
    parentSteps: lookup?.parentSteps ?? null, mode: lookup?.mode ?? null, matched: level(index, matched), ancestor,
    reason: effect.uncertain ?? (status === 'failure' ? outcome.summary : null), outcome,
    failureCode: status !== 'failure' || attempt.kind === 'match' ? null
      : outcome.disposition === 'no-match' ? 'AUR3401' : attempt.failureCode ?? null,
  };
}
