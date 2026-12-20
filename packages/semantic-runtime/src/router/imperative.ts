import path from 'node:path';
import ts from 'typescript';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { AppTaskSlot } from '../configuration/app-task.js';
import { ContainerResolverSlot } from '../di/container-slot.js';
import { ResolverStrategy } from '../di/resolver.js';
import { RegistrationStrategy, ResolverRegistrationAdmission } from '../registration/registration-admission.js';
import { NavigationImports } from './imperative-imports.js';
import { routerInterpretation } from './interpretation.js';
import type { IdentityHandle, ProductHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import { bindNavigationCall, navigationCall, navigationEscape, projectNavigationCall } from './imperative-calls.js';
import { collectGuardNavigation } from './imperative-guards.js';
import { createImperativeOwnerReader, navigationProgram } from './imperative-owners.js';
import { createImperativeReceiverReader } from './imperative-receivers.js';
import type { ImperativeNavigationInput, ImperativeNavigationSource } from './imperative-types.js';
import type { RouterOptionsModel } from './model.js';
import { registeredRouterForOptions } from './router-package.js';

export type * from './imperative-types.js';

/**
 * RouterConfiguration spends a keyed creating task and installs the default
 * singleton. Compare resolver *identity*, not the local spelling of IRouter:
 * an earlier Registration.instance(Alias, ...) can win even on this exact package.
 */
export function routerProviderProblem(
  app: AureliaAppWorldProjectEmission,
  options: RouterOptionsModel,
): string | null {
  const world = app.appWorld.diWorld;
  const container = world.containers.find(row => row.productHandle === options.container.productHandle);
  const key = world.registeredAppTasks.find(({ operation, task }) =>
    operation.productHandle === options.registrationProductHandle && task.slot === AppTaskSlot.Creating
  )?.task.key?.identityHandle;
  if (key == null || container == null) return 'Cannot establish the router service used by this application.';
  const resolvers = container.readResolverSlots(key);
  if (resolvers.length !== 1 || !(resolvers[0] instanceof ContainerResolverSlot)
    || resolvers[0].strategy !== ResolverStrategy.singleton) {
    return options.installedRouterVersion == null
      ? 'Cannot resolve the installed @aurelia/router provider. Check the package entry and dependencies at the registration.'
      : 'The registered router does not have a unique default IRouter provider. Check custom DI registrations.';
  }
  // An app-root context registered ahead of RouteContext.setRoot prevents startup.
  const bindings = app.appWorld.configuration.evaluationBindings;
  let imports: NavigationImports | undefined;
  for (const operation of world.registrationOperations) {
    if (operation.container.productHandle !== options.container.productHandle
      || !(operation.admission instanceof ResolverRegistrationAdmission)) continue;
    const source = bindings.sourceNodeForProduct(operation.admission.productHandle);
    if (source == null || !ts.isCallExpression(source)) continue;
    const target = source.arguments[operation.admission.strategy === RegistrationStrategy.AliasTo ? 1 : 0];
    if (target == null) continue;
    const token = (imports ??= new NavigationImports(app.typeSystem)).value(target);
    if (token?.name === 'IRouteContext' || token?.name === 'IContextRouter') {
      return 'Check the application’s explicit ' + token.name + ' provider against the context installed by RouterConfiguration.';
    }
  }
  return null;
}

/** The same routed declaration can be mounted under different registration histories.
 * Check the selected instance *after* placement, even for equal version strings. */
export function imperativeRegistrationProblem(
  app: AureliaAppWorldProjectEmission,
  input: ImperativeNavigationInput,
  options: RouterOptionsModel | null,
  provider = options && routerProviderProblem(app, options),
): string | null {
  const problem = imperativeServiceProblem(app, input, options, provider);
  if (problem != null) return problem;
  return input.receiver === 'IContextRouter' && routerInterpretation(options?.activeProfile)?.contextRouter === false
    ? 'The registered RC.0 router does not supply IContextRouter.' : null;
}

/** Distinguish an unavailable API from an unverified registration. */
export function imperativeServiceProblem(
  app: AureliaAppWorldProjectEmission,
  input: Pick<ImperativeNavigationInput, 'kind' | 'needsHydratedContext' | 'ownerIdentity' | 'kernelManifest' | 'routerManifest'>,
  options: RouterOptionsModel | null,
  provider: string | null,
): string | null {
  if (options == null) return 'No single active RouterConfiguration registration was established for this app.';
  if (options.registrationProblem != null) return options.registrationProblem;
  if (provider != null || input.kind === 'guard') return provider;
  const root = app.appWorld.configuration.appRoots.find(row => row.productHandle === options.appRoot.productHandle);
  if (input.needsHydratedContext && input.ownerIdentity != null && root?.component?.identityHandle === input.ownerIdentity) {
    return 'The root routing context is installed after root construction. Check immediate context injection; use a deferred lookup.';
  }
  // resolve() consults a module-local current container. A second kernel,
  // even with the same version, cannot share the activating app's ambient state.
  if (root != null && input.kernelManifest != null) {
    for (const edge of app.appWorld.framework?.packagesByRoot.get(root) ?? []) {
      if (edge.role !== 'compiler' || edge.name !== '@aurelia/runtime-html' || edge.runtimeFile == null) continue;
      const kernel = app.typeSystem.readImplementationPackageEdge(edge.runtimeFile, '@aurelia/kernel');
      if (kernel.manifest != null && canonicalTypeSystemPath(kernel.manifest) !== canonicalTypeSystemPath(input.kernelManifest)) {
        return 'The resolve helper and the app’s runtime-html use different kernel instances. Check the dependency graph.';
      }
    }
  }
  const manifest = registeredRouterManifest(app, options);
  if (input.routerManifest == null || manifest == null) {
    return 'Cannot verify that the injected router comes from the registered package instance.';
  }
  if (canonicalTypeSystemPath(input.routerManifest) !== canonicalTypeSystemPath(manifest)) {
    return 'The injected router and RouterConfiguration resolve to different package instances. Check the dependency graph.';
  }
  return null;
}

/** A direct LegacyUrlSyntax registration affects cold entry, not authored
 * navigation. An unused import or an unrelated registry of the same name
 * cannot enable it. Caller-supplied runtime registries remain unmodeled. */
export function registeredLegacySyntax(app: AureliaAppWorldProjectEmission, options: RouterOptionsModel) {
  const { configuration, diWorld } = app.appWorld;
  const imports = new NavigationImports(app.typeSystem);
  let legacy = false;
  for (const operation of diWorld.registrationOperations) {
    if (operation.container.productHandle !== options.container.productHandle) continue;
    const source = configuration.evaluationBindings.runtimeValueSourceNodeForProduct(operation.admission.productHandle);
    if (!source || !(ts.isIdentifier(source) || ts.isPropertyAccessExpression(source)
      || ts.isElementAccessExpression(source))) continue;
    const token = imports.value(source);
    if (token?.name !== 'LegacyUrlSyntax') continue;
    if (!routerInterpretation(options.activeProfile)?.splitPathAndIdentity) {
      return { legacy: false, problem: 'This router does not export the registered LegacyUrlSyntax. Check startup before relying on links.' };
    }
    const manifest = registeredRouterManifest(app, options);
    if (token.reason || !manifest || !token.manifest
      || canonicalTypeSystemPath(token.manifest) !== canonicalTypeSystemPath(manifest)) {
      return { legacy: false, problem: 'Verify the registered LegacyUrlSyntax export and router instance before testing saved URLs.' };
    }
    legacy = true;
  }
  return { legacy, problem: null };
}

export function registeredRouterManifest(app: AureliaAppWorldProjectEmission, options: RouterOptionsModel): string | null {
  return registeredRouterForOptions(app, options)?.manifest ?? null;
}

export function collectImperativeNavigation(
  store: KernelStore,
  app: AureliaAppWorldProjectEmission,
  signal?: AbortSignal,
  guardOwners?: Map<IdentityHandle, Set<ProductHandle>>,
  selected?: ImperativeNavigationSource,
  program = navigationProgram(app, signal),
): readonly ImperativeNavigationInput[] {
  signal?.throwIfAborted();
  const { sources, classes } = program;
  const inputs = [...collectGuardNavigation(store, app, signal, guardOwners, classes)];
  // A template-only file can have no overlapping TypeScript calls, but still
  // needs guard evidence above. A script needs all declarations and writes.
  if (selected && !sources.some(script => path.resolve(script.fileName) === selected.filePath)) return inputs;
  const readReceiver = createImperativeReceiverReader(app, signal, sources);
  const owners = createImperativeOwnerReader(app, classes);
  const imports = new Set(app.preTemplate.framework.packages
    .filter(row => row.role === 'router' && row.kind !== 'dependency')
    .map(row => canonicalTypeSystemPath(row.importer)));
  for (const script of sources) {
    const selectedFile = !selected || path.resolve(script.fileName) === selected.filePath;
    signal?.throwIfAborted();
    const localRouterImport = imports.has(canonicalTypeSystemPath(script.fileName));
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        signal?.throwIfAborted();
        const candidates = owners(node);
        const shape = navigationCall(app, node, readReceiver,
          localRouterImport || candidates.some(owner => owner.ownerIdentity != null));
        if (shape != null) {
          for (const owner of candidates) {
            // Alias depth and receiver evidence depend on earlier reads. Bind
            // in inventory order; only project arguments in overlapping calls.
            const binding = bindNavigationCall(app, node, shape, owner, readReceiver);
            if (selectedFile && (!selected || (node.end > selected.start && node.pos < selected.end))) {
              inputs.push(projectNavigationCall(app, node, shape, owner, binding));
            }
          }
        }
      } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const escape = navigationEscape(node, readReceiver);
        if (escape != null && selectedFile) {
          for (const owner of owners(node)) inputs.push({ ...owner, ...escape });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(script);
  }
  return inputs;
}
