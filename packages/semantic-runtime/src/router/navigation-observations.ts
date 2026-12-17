import { createHash } from 'node:crypto';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { configurationOptionContributionsForAdmission } from '../configuration/configuration-option-ownership.js';
import type { SemanticFrameworkObservation, SemanticFrameworkPlacement } from '../framework/versions.js';
import type { KernelStore } from '../kernel/store.js';
import type { SemanticRouterMigrationDestination, SemanticRouterMigrationSource } from '../api/router-migration.js';
import { imperativeContractObservation } from './imperative-contract-observations.js';
import { imperativeServiceProblem } from './imperative.js';
import { routerInterpretation } from './interpretation.js';
import { imperativeInputs, navigationProviderProblem } from './migration.js';
import { MigrationContexts, type Placement } from './migration-context.js';
import { evaluate, type Effect } from './migration-effect.js';
import type { MigrationInput } from './migration-input.js';
import { NavigationResolver } from './migration-resolution.js';
import { templateMigrationInputs } from './migration-templates.js';
import type { RouterOptionsModel } from './model.js';

type Fact = { value: string } | string;

/** Match placements by their authored registration and complete chain of
 * mount declarations. Labels, table order and kernel handles can all change
 * between independently materialized app worlds. */
function placementReader(index: MigrationContexts) {
  const cache = new Map<Placement, SemanticFrameworkPlacement | null>();
  return (placement: Placement | null) => {
    if (!placement) return null;
    const cached = cache.get(placement);
    if (cached !== undefined) return cached;
    const registration = index.source(placement.options.registrationSourceAddressHandle);
    if (!registration) return null;
    const chain = [registration];
    for (let cursor: Placement | null = placement; cursor; cursor = cursor.parent) {
      const mount = index.source(cursor.owner.sourceAddressHandle);
      if (mount) chain.push(mount);
      else if (cursor.parent) {
        cache.set(placement, null);
        return null;
      }
    }
    const key = createHash('sha256').update(JSON.stringify(chain)).digest('base64url');
    const result = { ...(chain[1] ?? registration), label: placement.label, key };
    cache.set(placement, result);
    return result;
  };
}

function destination(target: SemanticRouterMigrationDestination): string {
  const values = Object.entries(target.parameters).map(([name, value]) => name + '=' + value);
  return [target.component, ...values].join(' ') + (target.viewport && target.viewport !== 'default' ? '@' + target.viewport : '');
}

/** One endpoint, not a comparison or an edit trial. Keep the rendered URL,
 * action and independently entered URLs separate even if two are identical. */
function describe(input: MigrationInput, effect: Effect): Fact {
  const { outcome, attempt, uncertain } = effect;
  if (uncertain) return uncertain;
  if (outcome.disposition === 'no-href') return { value: 'No matching route id; no generated href. Click not inferred.' };
  if (attempt.kind !== 'match' || !outcome.destination) return { value: outcome.summary };
  const rendered = outcome.href == null ? '' : 'href ' + outcome.href + '; ';
  const action = input.kind === 'template' ? 'click' : input.kind === 'guard' ? 'redirect' : 'load';
  const empty = attempt.scope !== attempt.selected && attempt.selected.owner.paths.includes('') ? 'empty parent and ' : '';
  const route = destination(outcome.destination) + ' via ' + empty + outcome.destination.match;
  const written = outcome.address == null ? '' : '; writes ' + outcome.address + ' if navigation succeeds';
  const reload = outcome.address == null ? '' : outcome.reload ? '; reload → ' + destination(outcome.reload) : '; verify reload';
  const copied = outcome.href == null ? '' : outcome.copied ? '; copy → ' + destination(outcome.copied) : '; verify copied link';
  return { value: rendered + action + ' ' + route + written + reload + copied + '.' };
}

/** Consume the same admitted inputs, registrations, contexts and resolver as the
 * project review. No proposed router is overlaid on this app. Each side of the
 * framework report gets its own materialized tables and calls, from one capture. */
export function navigationObservations(
  store: KernelStore, app: AureliaAppWorldProjectEmission, signal?: AbortSignal,
): readonly SemanticFrameworkObservation[] {
  const options = app.routerOptions.readRouterOptions();
  if (options.length === 0) return [];
  const index = new MigrationContexts(store, app, null, signal);
  const resolver = new NavigationResolver(index);
  const context = placementReader(index);
  const observations: SemanticFrameworkObservation[] = [];
  function record(rule: string, source: SemanticRouterMigrationSource, registration: RouterOptionsModel, fact: Fact, mount?: Placement | null) {
    const rules = routerInterpretation(registration.activeProfile);
    const problem = registration.registrationProblem ?? (!rules ? 'No supported router version at this registration.'
      : typeof fact === 'string' ? fact : null);
    const placement = context(mount ?? null);
    const value = problem ?? (typeof fact === 'string' ? fact : fact.value);
    observations.push({
      rule, ...source, state: problem == null ? 'known' : 'unknown', value,
      ...(placement && { placement }),
      message: (rules?.label ?? 'Unresolved router') + ': ' + (mount?.parent ? mount.label + ': ' : '') + value,
    });
  }

  for (const registration of options) {
    // RC.0 ignores the contribution, so the effective field alone loses
    // both the source and the distinction between absent and unsupported.
    const operation = app.appWorld.diWorld.registrationOperations.find(row =>
      row.productHandle === registration.registrationProductHandle);
    if (!operation) continue;
    const contributions = configurationOptionContributionsForAdmission(app.appWorld.configuration, operation.admission);
    const rules = routerInterpretation(registration.activeProfile);
    const hash = contributions.findLast(option => option.optionPath[0] === 'useUrlFragmentHash');
    const hashSite = index.source(hash?.value.addressHandle ?? hash?.sourceAddressHandle);
    if (hashSite && registration.useUrlFragmentHash && registration.basePath && registration.basePath !== '/'
      && index.roots.some(root => root.options === registration && root.children.some(route => route.paths.includes('')))) {
      record('router.hash-root', hashSite, registration, index.providerProblem(registration)
        ?? (!registration.linkOptionsClosed ? 'Check the base and hash history options at startup.' : { value: rules?.hashRoot
          ? 'Back to the empty hash under the deployment base recognizes the root route.'
          : 'Back can restore the root hash but leave the previous page visible (AUR3500). Check the displayed page.' }));
    }
    const contribution = contributions.findLast(option => option.optionPath[0] === 'useEagerLoading');
    const source = index.source(contribution?.value.addressHandle ?? contribution?.sourceAddressHandle);
    if (!source) continue;
    record('router.eager-loading', source, registration, index.providerProblem(registration)
      ?? (!rules?.eagerLoading ? { value: 'useEagerLoading is unsupported; recognition remains local to each route context.' }
        : !registration.linkOptionsClosed ? 'Check the effective useEagerLoading option at runtime.'
        : { value: registration.useEagerLoading
          ? 'Eager recognition uses one table. Check ambiguous child paths, parent parameters and startup.'
          : 'useEagerLoading is supported and off; recognition remains local to each route context.' }));
  }

  // Imperative collection also establishes guard ownership for template links.
  for (const group of [imperativeInputs(index), templateMigrationInputs(index)]) {
    for (const input of group) {
      signal?.throwIfAborted();
      const { options: registration, source, call, placement } = input;
      if (!registration || input.excluded === 'not-ours') continue;
      const rules = routerInterpretation(registration.activeProfile);
      const provider = navigationProviderProblem(index, input);
      if (call && (call.callContract || call.receiver === 'IContextRouter')) {
        const problem = provider ?? imperativeServiceProblem(app, call, registration, null);
        const reason = problem ?? (input.contract ? 'Verify the caller supplies the registered service.' : null);
        const contract = imperativeContractObservation(call, registration);
        if (contract != null) {
          const rule = call.operation === 'createViewportInstructions' ? 'router.eager-loading' : 'router.context';
          record(rule, source, registration, reason ?? contract, placement);
          if (call.operation === 'createViewportInstructions') continue;
        }
        if (call.receiver === 'IContextRouter' && contract == null) {
          record('router.context', source, registration, reason ?? { value: rules?.contextRouter
            ? 'The router supplies IContextRouter in a routed component.'
            : 'No IContextRouter export. Use IRouter with an explicit context, then verify the destination.' }, placement);
        }
      }
      if (input.customReceiver) {
        record('router.load-receiver', source, registration, provider ?? { value: rules?.loadReceiverUrl
          ? 'load writes a URL string to the custom element. Check the property and its rendered link.'
          : 'load writes an instruction tree, not a URL string, to the custom element.' }, placement);
      }
      const problem = provider ?? input.reason ?? (input.excluded ? 'No supported navigation is proved.'
        : input.contract ? 'Verify which router the caller supplies.'
        : input.customReceiver ? 'Check the link rendered by the custom element.' : null);
      const rule = input.kind === 'template' ? 'router.link' : 'router.path-normalization';
      if (problem != null) {
        record(rule, source, registration, problem, placement);
        continue;
      }
      const effect = evaluate(resolver, input, rules?.splitPathAndIdentity ? 'proposal' : 'active');
      if (effect.attempt.kind === 'match' && effect.attempt.encodedResidue) {
        record('router.encoded-residue', source, registration, { value: rules?.encodedResidue
          ? 'The recognizer passes the encoded child path through without decoding it at the parent.'
          : 'The recognizer decodes the child path at the parent. The written URL can be corrupted even if the click works.' }, placement);
      }
      record(rule, source, registration, describe(input, effect), placement);
    }
  }
  return observations;
}
