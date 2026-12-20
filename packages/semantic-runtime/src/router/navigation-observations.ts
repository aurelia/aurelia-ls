import path from 'node:path';
import ts from 'typescript';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { configurationOptionContributionsForAdmission } from '../configuration/configuration-option-ownership.js';
import { resolveValueAlias } from '../evaluation/import-bindings.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import type { KernelStore } from '../kernel/store.js';
import type { SemanticRouterMigrationDestination, SemanticRouterMigrationSource } from '../api/router-migration.js';
import { imperativeContractObservations } from './imperative-contract-observations.js';
import { imperativeServiceProblem, registeredRouterManifest } from './imperative.js';
import { imperativeSource, navigationProgram } from './imperative-owners.js';
import { routerRecoveryObservations } from './recovery-observations.js';
import { routerLifecycleObservations } from './lifecycle-observations.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath, isTypeSystemPathAtOrUnder } from '../type-system/source-file-path.js';
import { routerInterpretation } from './interpretation.js';
import { imperativeInputs, navigationProviderProblem } from './migration.js';
import { MigrationContexts, type Placement } from './migration-context.js';
import { evaluate, queryHistoryCase, type Effect } from './migration-effect.js';
import type { MigrationInput } from './migration-input.js';
import { NavigationResolver } from './migration-resolution.js';
import { templateMigrationInputs } from './migration-templates.js';
import type { RouterOptionsModel } from './model.js';

type Fact = { value: string } | string;

/** A missing named export is expected on RC.0. A missing module or a
 * broken alias does not establish that older API. */
function contextExport(types: TypeSystemProject, specifier: ts.StringLiteralLike, manifest: string, typeOnly: boolean) {
  const module = types.readProgramSymbolAtLocation(specifier);
  if (!module) return null;
  const offered = types.checker.getExportsOfModule(module).find(symbol => symbol.name === 'IContextRouter');
  if (!offered) return false;
  const selected = typeOnly && (offered.flags & ts.SymbolFlags.Alias)
    ? types.checker.getAliasedSymbol(offered) : resolveValueAlias(types.checker, offered);
  if (!selected || (selected.flags & (typeOnly ? ts.SymbolFlags.Type : ts.SymbolFlags.Value)) === 0) return null;
  const root = canonicalTypeSystemPath(path.dirname(manifest));
  const declarations = selected.getDeclarations();
  return declarations?.length && declarations.every(node =>
    isTypeSystemPathAtOrUnder(canonicalTypeSystemPath(node.getSourceFile().fileName), root)) ? true : null;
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
  const rendered = outcome.href == null ? '' : 'href ' + outcome.href + '; ';
  if (attempt.kind !== 'match' || !outcome.destination) return {
    value: (outcome.disposition === 'no-match' || attempt.kind === 'redirect-error' ? rendered : '') + outcome.summary,
  };
  const action = input.kind === 'template' ? 'click' : input.kind === 'guard' ? 'redirect' : 'load';
  const empty = attempt.scope !== attempt.selected && attempt.selected.owner.paths.includes('') ? 'empty parent and ' : '';
  const route = destination(outcome.destination) + ' via ' + empty + outcome.destination.match;
  const written = outcome.address == null ? '' : '; writes ' + outcome.address + ' if navigation succeeds';
  // A single class can represent several pages (e.g. distinct route data).
  // Compare config identity within this app, never two generation handles.
  const entry = (address: string, target: SemanticRouterMigrationDestination) => {
    const reopened = effect.enter?.(address);
    const distinct = reopened && reopened.config !== attempt.config
      && target.component === attempt.destination.component;
    return destination(target) + (distinct
      ? ' (different mount' + (target.id == null ? '' : ', id ' + JSON.stringify(target.id)) + ')'
      : '');
  };
  const reload = outcome.address == null ? '' : outcome.reload ? '; reload → ' + entry(outcome.address, outcome.reload)
    : effect.misses?.(outcome.address) ? '; reload → no matching route' : '; verify reload';
  const copied = outcome.href == null ? '' : outcome.copied ? '; copy → ' + entry(outcome.href, outcome.copied) : '; verify copied link';
  return { value: rendered + action + ' ' + route + written + reload + copied + '.' };
}

/** Consume the same admitted inputs, registrations, contexts and resolver as the
 * project review. No proposed router is overlaid on this app. Each side of the
 * framework report gets its own materialized tables and calls, from one capture. */
export function navigationObservations(
  store: KernelStore, app: AureliaAppWorldProjectEmission, signal?: AbortSignal,
  readEntry?: (row: SemanticFrameworkObservation, effect?: Effect) => void,
): readonly SemanticFrameworkObservation[] {
  const options = app.routerOptions.readRouterOptions();
  if (options.length === 0) return [];
  const index = new MigrationContexts(store, app, null, signal);
  const resolver = new NavigationResolver(index);
  const context = index.placement;
  const program = navigationProgram(app, signal);
  const observations = [...routerLifecycleObservations(store, app, program, signal)];
  observations.push(...routerRecoveryObservations(index, program));
  function record(rule: string, source: SemanticRouterMigrationSource, registration: RouterOptionsModel, fact: Fact, mount?: Placement | null) {
    const rules = routerInterpretation(registration.activeProfile);
    const problem = registration.registrationProblem ?? (!rules ? 'No supported router version at this registration.'
      : typeof fact === 'string' ? fact : null);
    const placement = context(mount ?? null);
    const value = problem ?? (typeof fact === 'string' ? fact : fact.value);
    const row: SemanticFrameworkObservation = {
      rule, ...source, state: problem == null ? 'known' : 'unknown', value,
      ...(placement && { placement }),
      message: (rules?.label ?? 'Unresolved router') + ': ' + (mount?.parent ? mount.label + ': ' : '') + value,
    };
    observations.push(row);
    return row;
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
    if (registration.useEagerLoading && registration.linkOptionsClosed) {
      record('router.parent-boundary', source, registration, index.providerProblem(registration)
        ?? { value: !rules?.eagerLoading ? 'No application-wide eager lookup.'
          : rules.parentBoundary
            ? 'A relative lookup rejects a parent-only match or a cached chain ending at the parent. Check alias overlaps and lazy parents separately.'
            : 'A relative miss can return the parent itself and recurse, or a cached parent-only path can throw a TypeError.' });
    }
  }

  // An installed RC.0 cannot even supply the value used to prove an
  // IContextRouter receiver. Check the named import itself, at its own
  // package edge, rather than losing that end of an upgrade.
  const imports = new Map<string, RouterOptionsModel[]>();
  for (const registration of options) {
    const manifest = registeredRouterManifest(app, registration);
    if (!manifest) continue;
    const key = canonicalTypeSystemPath(manifest);
    const registrations = imports.get(key) ?? [];
    registrations.push(registration);
    imports.set(key, registrations);
  }
  for (const script of program.sources) {
    signal?.throwIfAborted();
    for (const statement of script.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLike(statement.moduleSpecifier)) continue;
      const bindings = statement.importClause?.namedBindings;
      if (!bindings || !ts.isNamedImports(bindings)) continue;
      for (const binding of bindings.elements) {
        const name = binding.propertyName ?? binding.name;
        if (name.text !== 'IContextRouter') continue;
        const types = app.typeSystem.forSourceFile(script.fileName);
        const edge = types.readImportPackageEdge(statement.moduleSpecifier);
        if (edge.opening || edge.name !== '@aurelia/router' || !edge.manifest) continue;
        for (const registration of imports.get(canonicalTypeSystemPath(edge.manifest)) ?? []) {
          const available = routerInterpretation(registration.activeProfile)?.contextRouter;
          if (app.preTemplate.framework.profile === 'installed' && available != null && contextExport(
            types, statement.moduleSpecifier, edge.manifest, statement.importClause?.isTypeOnly === true || binding.isTypeOnly,
          ) !== available) {
            record('router.context', imperativeSource(name), registration,
              'The resolved declarations do not confirm the published IContextRouter export surface. Check the installed router types.');
            continue;
          }
          record('router.context', imperativeSource(name), registration, {
            value: available
              ? 'The router exports IContextRouter. Confirm the receiving component has a route context when it resolves the token.'
              : 'No IContextRouter export. Use IRouter with an explicit context instead and check the destination.',
          });
        }
      }
    }
  }

  // Imperative collection also establishes guard ownership for template links.
  for (const group of [imperativeInputs(index, program), templateMigrationInputs(index)]) {
    for (const input of group) {
      signal?.throwIfAborted();
      const { options: registration, source, call, placement } = input;
      if (input.excluded === 'not-ours') continue;
      if (!registration) {
        if (call && (call.ownership === 'router' || call.receiver)) {
          const value = input.reason ?? 'No registered routing context for this call.';
          observations.push({ rule: 'router.path-normalization', ...source, state: 'unknown', value, message: value });
        }
        continue;
      }
      const rules = routerInterpretation(registration.activeProfile);
      const provider = navigationProviderProblem(index, input);
      if (call && (call.callContract || call.receiver === 'IContextRouter')) {
        const problem = provider ?? imperativeServiceProblem(app, call, registration, null);
        const reason = problem ?? (input.contract ? 'Verify the caller supplies the registered service.' : null);
        const contracts = imperativeContractObservations(call, registration, app.preTemplate.framework.profile === 'installed', placement);
        for (const { rule, result } of contracts) record(rule, source, registration, reason ?? result, placement);
        if (call.operation === 'createViewportInstructions' && contracts.length) continue;
        if (call.receiver === 'IContextRouter' && !contracts.some(contract => contract.rule === 'router.context')) {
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
        const row = record(rule, source, registration, problem, placement);
        readEntry?.(row);
        continue;
      }
      if (input.native === 'download' || input.native === 'new-window') {
        const browser = rules?.nativeClick || (input.native === 'new-window' && input.slot === 'href');
        record('router.native-click', source, registration, { value: browser
          ? 'The browser handles the click. Verify the generated href and the native download or browsing target.'
          : 'The router can intercept even with this markup. Test the download or target with an unmodified click.' }, placement);
      }
      const token = input.value.kind === 'string' ? input.value.value : null;
      if (token && input.slot !== 'route' && !input.native && !input.companionParams
        && (input.operation === 'load' || input.operation === 'href')
        && input.kind !== 'guard' && registration.linkOptionsClosed && !registration.useUrlFragmentHash
        && /^[?#][\w=&-]+$/u.test(token)) {
        record('router.query-only', source, registration, { value: rules?.queryOnly
          ? 'A query or fragment alone keeps the displayed page. Check its current URL and history.'
          : 'A query or fragment alone can select the default route instead of retaining the displayed page.' }, placement);
      }
      const effect = evaluate(resolver, input, rules?.splitPathAndIdentity ? 'proposal' : 'active');
      if (queryHistoryCase(input, effect)) {
        record('router.navigation-state', source, registration, { value: rules?.navigationState
          ? 'On Back between two router entries differing only in query, the router checks the query as well as the instruction.'
          : 'Back can change the address but leave ICurrentRoute.query on the later value when only the query changes and id matches path.' }, placement);
      }
      if (effect.attempt.kind !== 'match' && effect.attempt.page) {
        record('router.page-no-fallback', source, registration, { value: effect.attempt.kind === 'page-fallback'
          ? 'The router tries the fallback on a page without a viewport. A navigation error can reach the error handler.'
          : 'An unmatched child on this page cancels with AUR3401. No fallback is installed.' }, placement);
      }
      if (effect.attempt.kind === 'match' && effect.attempt.encodedResidue) {
        record('router.encoded-residue', source, registration, { value: rules?.encodedResidue
          ? 'The recognizer passes the encoded child path through without decoding it at the parent.'
          : 'The recognizer decodes the child path at the parent. The written URL can be corrupted even if the click works.' }, placement);
      }
      const row = record(rule, source, registration, describe(input, effect), placement);
      readEntry?.(row, effect);
    }
  }
  return observations;
}
