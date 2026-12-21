import ts from 'typescript';

import { configurationOptionContributionsForAdmission } from '../configuration/configuration-option-ownership.js';
import { isNestedExecutionBoundary, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { RegistrationStrategy, ResolverRegistrationAdmission } from '../registration/registration-admission.js';
import { imperativeServiceProblem } from './imperative.js';
import { completeCall } from './imperative-context.js';
import { NavigationImports } from './imperative-imports.js';
import { createImperativeOwnerReader, imperativeSource, type NavigationProgram } from './imperative-owners.js';
import { createRouterServiceReader } from './imperative-receivers.js';
import type { ImperativeNavigationSource } from './imperative-types.js';
import { routerInterpretation } from './interpretation.js';
import type { MigrationContexts } from './migration-context.js';
import type { RouterOptionsModel } from './model.js';

type Site = 'error' | 'cancel' | 'redirect' | 'start' | 'waiting' | 'retry' | 'restore' | 'manual';

/** #2605 and #2627 change the router's contract, not whether an application's
 * particular handler runs, load fails or two requests overlap. */
function describe(site: Site, ordered: boolean): string {
  switch (site) {
    case 'error': return ordered
      ? 'During navigation-error for the current failed navigation, isNavigating is true. A synchronous load waits for error handling and any restore. Check idle-only retries.'
      : 'The router starts publishing navigation-error with isNavigating false. A synchronous load can start before error handling and any restore finish.';
    case 'cancel': return ordered
      ? 'During navigation-cancel after a failure or route miss, isNavigating stays true; a synchronous load waits. A guard refusal still reports false.'
      : 'The router starts publishing navigation-cancel after a failure or route miss with isNavigating false, as for a guard refusal. A synchronous load can race a restore.';
    case 'redirect': return ordered
      ? 'If a guard redirects and this navigation-cancel handler starts a load synchronously, the redirect waits for the running navigation.'
      : 'If a guard redirects and this navigation-cancel handler starts a load synchronously, the redirect can overtake it while the page is still loading.';
    case 'start': return ordered
      ? 'If this navigation-start handler synchronously replaces the starting navigation, the displaced load resolves false without a navigation-cancel event.'
      : 'If this navigation-start handler synchronously replaces the starting navigation, the displaced load can remain pending.';
    case 'waiting': return ordered
      ? 'If this load is still queued when the next request replaces it, its promise resolves false without a navigation-cancel event. Check callers awaiting it.'
      : 'If this load is still queued when the next request replaces it, its promise can remain pending.';
    case 'retry': return ordered
      ? 'After a hook failure rejects load, the next request waits for cleanup and any restore. Test the fallback page and a second navigation.'
      : 'After a hook failure rejects load, a retry can race viewport cleanup (AUR3352 or AUR3174). Check async detaching and unbinding.';
    case 'restore': return ordered
      ? 'With restorePreviousRouteTreeOnError enabled, a load queued during a hook failure waits for the restore attempt. A later request can still replace it.'
      : 'With restorePreviousRouteTreeOnError enabled, automatic restore after a hook failure can undo a load started by the error subscriber.';
    case 'manual': return ordered
      ? 'With restorePreviousRouteTreeOnError disabled, the next navigation cleans up failed viewport work before continuing. Test the page shown after a failed hook and retry.'
      : 'With restorePreviousRouteTreeOnError disabled, a failed hook can leave viewport work that blocks the next navigation. Test a retry.';
  }
}

// A different IRouterEvents provider need not receive events from this
// router. Do not let a custom bus veto unrelated, direct load observations.
function eventOverride(index: MigrationContexts, options: RouterOptionsModel): boolean {
  const { app } = index;
  const bindings = app.appWorld.configuration.evaluationBindings;
  const imports = new NavigationImports(app.typeSystem);
  return app.appWorld.diWorld.registrationOperations.some(operation => {
    if (operation.container.productHandle !== options.container.productHandle
      || !(operation.admission instanceof ResolverRegistrationAdmission)) return false;
    const source = bindings.sourceNodeForProduct(operation.admission.productHandle);
    if (!source || !ts.isCallExpression(source)) return false;
    const target = source.arguments[operation.admission.strategy === RegistrationStrategy.AliasTo ? 1 : 0];
    return target != null && imports.value(target)?.name === 'IRouterEvents';
  });
}

/** Keep an awaited failure, a request issued immediately by its handler
 * and adjacent unawaited requests distinct. Do not follow control flow. */
function request(node: ts.Node | undefined, kind: 'awaited' | 'retry' | 'unawaited'): ts.CallExpression | null {
  if (!node) return null;
  const value = ts.isExpression(node) ? node
    : ts.isExpressionStatement(node) || ts.isReturnStatement(node) ? node.expression
    : ts.isVariableStatement(node) && node.declarationList.declarations.length === 1
      ? node.declarationList.declarations[0]!.initializer : null;
  if (!value || (kind === 'unawaited' && ts.isReturnStatement(node))) return null;
  let expression = unwrapExpression(value);
  if (ts.isAwaitExpression(expression)) {
    if (kind === 'unawaited') return null;
    expression = unwrapExpression(expression.expression);
  } else if (kind === 'awaited') return null;
  else if (ts.isVoidExpression(expression)) expression = unwrapExpression(expression.expression);
  return ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)
    && expression.expression.name.text === 'load' ? expression : null;
}

export function routerRecoveryObservations(
  index: MigrationContexts, program: NavigationProgram,
): readonly SemanticFrameworkObservation[] {
  const { app, signal } = index;
  const observations: SemanticFrameworkObservation[] = [];
  const overrides = new Map<RouterOptionsModel, boolean>();
  const read = createRouterServiceReader(app, signal, program.sources);
  let owners: ReturnType<typeof createImperativeOwnerReader> | undefined;
  type Service = NonNullable<ReturnType<typeof read>>;

  function record(source: ImperativeNavigationSource, options: RouterOptionsModel | null, site: Site, reason?: string | null) {
    const rules = routerInterpretation(options?.activeProfile);
    const subscriber = site === 'redirect';
    const ordered = subscriber ? rules?.redirectWaitsForSubscriber : rules?.recovery;
    const problem = options?.registrationProblem ?? reason ?? (options && ordered != null ? index.providerProblem(options)
      : 'Check the registered router and the component that owns this operation.');
    observations.push({
      rule: subscriber ? 'router.cancel-subscriber' : 'router.navigation-recovery', ...source,
      state: problem == null ? 'known' : 'unknown',
      value: problem ?? site + (ordered ? ':ordered' : ':legacy'),
      message: (rules?.label ?? 'Unresolved router') + ': ' + (problem ?? describe(site, ordered === true)),
    });
  }

  for (const options of app.routerOptions.readRouterOptions()) {
    signal?.throwIfAborted();
    const operation = app.appWorld.diWorld.registrationOperations.find(row =>
      row.productHandle === options.registrationProductHandle);
    if (!operation) continue;
    const field = 'restorePreviousRouteTreeOnError';
    const settings = configurationOptionContributionsForAdmission(app.appWorld.configuration, operation.admission)
      .filter(option => option.optionPath[0] === field);
    const setting = settings.at(-1);
    const source = index.source(setting?.value.addressHandle ?? setting?.sourceAddressHandle);
    if (!setting || !source) continue;
    // The materializer can fall back to the default when an authored
    // value is not a boolean. That is not proof of an explicit true.
    const exact = settings.length === 1 && options.linkOptionsClosed && options[field] != null
      && options.fieldStates.some(row => row.field === field && row.winningContributionProductHandle === setting.productHandle);
    record(source, options, options[field] ? 'restore' : 'manual',
      exact ? null : 'Check the effective restorePreviousRouteTreeOnError setting before relying on failure recovery.');
  }

  function observe(node: ts.Node, site: Site, services: readonly Service[], problem?: string) {
    signal?.throwIfAborted();
    owners ??= createImperativeOwnerReader(app, program.classes);
    // This is a registration-wide policy. Several mounts can share it, but
    // every applicable owner must agree on the service and registration.
    let options: RouterOptionsModel | null = null;
    let reason: string | null = problem ?? null;
    for (const owner of owners(node)) {
      const placements = owner.ownerIdentity != null && index.owners.get(owner.ownerIdentity);
      if (!placements || !placements.size || owner.receiverOverride) {
        reason ??= 'Check which component and service own this handler or request.';
        continue;
      }
      for (const placement of placements) {
        if ((options && options !== placement.options) || index.hasLocalRegistry(placement, owner.ownerIdentity)) {
          reason ??= 'Check the router service at each registration and local component provider.';
        }
        options = placement.options;
        for (const service of services) {
          reason ??= index.compositionProblem(owner.ownerIdentity, options)
            ?? index.serviceInputProblem(placement, owner.ownerIdentity, service.serviceMembers);
          reason ??= service.reason ?? (service.contract ? 'The caller supplies the router; verify the active service.' : null);
          if (service.receiver === 'IRouterEvents') {
            if (!overrides.has(options)) overrides.set(options, eventOverride(index, options));
            if (overrides.get(options)) reason ??= 'Check the explicit IRouterEvents provider before relying on router event delivery.';
          }
          if (service.receiver === 'IContextRouter' && !routerInterpretation(options.activeProfile)?.contextRouter) {
            reason ??= 'This router does not establish an IContextRouter service.';
          }
          reason ??= imperativeServiceProblem(app, {
            kind: 'imperative', ownerIdentity: owner.ownerIdentity, routerManifest: service.routerManifest,
            kernelManifest: service.kernelManifest,
            needsHydratedContext: service.receiver === 'IContextRouter' && !service.deferred ? true : undefined,
          }, options, index.providerProblem(options));
        }
      }
    }
    record(imperativeSource(node), options, site, reason);
  }

  function load(call: ts.CallExpression) {
    if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'load'
      || !call.arguments.length || !completeCall(call)) return null;
    const service = read(call.expression.expression);
    return service?.receiver === 'IRouter' || service?.receiver === 'IContextRouter' ? service : null;
  }

  function replacement(node: ts.Node): Service | 'suspended' | undefined {
    if (isNestedExecutionBoundary(node)) return;
    // await router.load(...) calls load before waiting; router.load(await
    // choose()) suspends before the call. Don't follow later continuations.
    const first = ts.forEachChild(node, replacement);
    if (first) return first;
    if (ts.isAwaitExpression(node) || ts.isYieldExpression(node)) return 'suspended';
    if (ts.isCallExpression(node)) return load(node) ?? undefined;
  }

  function retry(anchor: ts.Node, attempt: ts.CallExpression | null, handler: ts.Node) {
    if (!attempt) return;
    const next = request(ts.isBlock(handler) ? handler.statements[0] : handler, 'retry');
    if (!next) return;
    const first = load(attempt);
    const second = first && load(next);
    if (first && second) observe(anchor, 'retry', [first, second]);
  }

  function subscription(call: ts.CallExpression, receiver: ts.Expression) {
    if (call.arguments.length !== 2 || !completeCall(call)) return;
    const event = unwrapExpression(call.arguments[0]!);
    const name = ts.isStringLiteralLike(event) ? event.text : null;
    if (name != null && name !== 'au:router:navigation-error' && name !== 'au:router:navigation-cancel'
      && name !== 'au:router:navigation-start') return;
    const bus = read(receiver);
    if (bus?.receiver !== 'IRouterEvents') return;
    if (name == null) {
      observe(event, 'error', [bus], 'Check the subscribed router event and whether recovery runs during error or cancellation handling.');
      return;
    }
    if (name === 'au:router:navigation-error') return observe(event, 'error', [bus]);
    // A miss or failure and a guard redirect both publish navigation-cancel.
    // Only the latter needs a competing load for #2627 to matter.
    const cancel = name === 'au:router:navigation-cancel';
    if (cancel) observe(event, 'cancel', [bus]);
    const callback = unwrapExpression(call.arguments[1]!);
    if (!ts.isArrowFunction(callback) && !(ts.isFunctionExpression(callback) && !callback.asteriskToken)) return;
    const router = replacement(callback.body);
    if (router && router !== 'suspended') observe(event, cancel ? 'redirect' : 'start', [bus, router]);
  }

  function visit(node: ts.Node): void {
    if (ts.isBlock(node) && node.statements.length >= 2) {
      let previous: ts.CallExpression | null = null;
      for (const statement of node.statements) {
        const current = request(statement, 'unawaited');
        if (previous && current && ts.isPropertyAccessExpression(previous.expression)) {
          const first = load(previous);
          const second = first && load(current);
          if (first && second) observe(previous.expression.name, 'waiting', [first, second]);
        }
        previous = current;
      }
    } else if (ts.isTryStatement(node) && node.catchClause && node.tryBlock.statements.length === 1) {
      retry(node.catchClause.getFirstToken() ?? node.catchClause,
        request(node.tryBlock.statements[0], 'awaited'), node.catchClause.block);
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const { name, expression } = node.expression;
      if (name.text === 'subscribe') subscription(node, expression);
      if (name.text === 'catch' && node.arguments.length === 1 && completeCall(node)) {
        const handler = unwrapExpression(node.arguments[0]!);
        if (ts.isArrowFunction(handler) || (ts.isFunctionExpression(handler) && !handler.asteriskToken)) {
          retry(name, request(expression, 'unawaited'), handler.body);
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  for (const script of program.sources) {
    signal?.throwIfAborted();
    visit(script);
  }
  return observations;
}
