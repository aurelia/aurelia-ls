import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import path from "node:path";
import * as aureliaPluginModule from "@aurelia/vite-plugin";
import type { AureliaPluginOptions } from "@aurelia/vite-plugin";
import type { Plugin, ResolvedConfig, ViteDevServer } from "vite";
import { Development, checkDevelopmentTemplate, developmentError } from "./development.js";
import { appendHotClient } from "./hot-client.js";
import { AotViteError } from "./aot-vite-error.js";
import { createTemplateAssetResolver } from "./template-assets.js";
import { checkCompilerPackages } from "./compiler-target.js";
import { WatchInputs, runtimeStyleInputs, watchResourceResolution } from "./watch-inputs.js";
import { ResourceImports } from "./resource-imports.js";
import {
  isAotTemplateId,
  runtimeModuleId,
  sourcePathFromAotTemplateId,
  toAotTemplateSpecifier,
} from "./aot-template-query.js";
import { createAotBuildReceipt, type ReceiptChunkInput } from "./build-receipt.js";
import { buildDecision } from "./build-decision.js";
import {
  FrameworkLinkCoordinator,
  normalizeFrameworkLinksOptions,
  sourcePathKey,
} from "./framework-links.js";
import type {
  AotBuildSession,
  AotTemplateDisposition,
  AotConventionOptions,
  AotConventionTransformAdmission,
  AotReceiptArtifact,
  AotSourceTransformArtifact,
  AotTemplateArtifact,
  AotTemplatePayloadReference,
  AotTemplateResourceIdentity,
  AotTransformedBrowserFacade,
  AotTransformedConfiguration,
  AotTransformedResource,
  AotVirtualModuleArtifact,
  AureliaAotOptions,
} from "./contracts.js";

export { AotViteError, type AotViteErrorCode } from "./aot-vite-error.js";
export {
  AOT_TEMPLATE_QUERY,
  isAotTemplateId,
  sourcePathFromAotTemplateId,
  toAotTemplateSpecifier,
} from "./aot-template-query.js";
export { createAotBuildReceipt } from "./build-receipt.js";
export { formatAotBuildDecision } from "./build-decision.js";
export type {
  AotHotTemplate,
  AotArtifactProvider,
  AotTemplateAssetResolver,
  AotBuildAdvisory,
  AotBuildDecision,
  AotCompilationPlan,
  AotBuildReceipt,
  AotBuildRequest,
  AotCompilationMode,
  AotBuildSession,
  AotConventionTransformAdmission,
  AotConventionTransformSourcePattern,
  AotConventionOptions,
  AotFrameworkLinkMapPosture,
  AotFrameworkLinkModuleInput,
  AotFrameworkLinkModuleRole,
  AotFrameworkLinkPackageInput,
  AotFrameworkLinkPackageModuleArtifact,
  AotFrameworkLinkPolicy,
  AotFrameworkLinksC0FallbackReason,
  AotFrameworkLinksC0FallbackReasonKind,
  AotFrameworkLinksOptions,
  AotFrameworkLinksReceipt,
  AotLinkedFrameworkModuleArtifact,
  AotLinkedFrameworkPackageArtifact,
  AotObservedFrameworkLinkModule,
  AotPrepareFrameworkLinksRequest,
  AotPreparedFrameworkLinksApplied,
  AotPreparedFrameworkLinksC0Fallback,
  AotPreparedFrameworkLinksResult,
  AotReceiptArtifact,
  AotReceiptChunk,
  AotReceiptGraphModule,
  AotReceiptFrameworkLinkModule,
  AotReceiptFrameworkLinkModuleDisposition,
  AotReceiptFrameworkLinkPackage,
  AotReceiptOptions,
  AotReceiptRenderedModule,
  AotResourceImportPlan,
  AotRuntimeConfigurationMode,
  AotExistingRawSourceMap,
  AotNominatedEntry,
  AotNominatedEntryArgument,
  AotNominatedEntryCallable,
  AotSourceMapInput,
  AotSourceTransformArtifact,
  AotSourceTransformRequest,
  AotTemplateArtifact,
  AotTemplatePayloadReference,
  AotTemplateResourceIdentity,
  AotTemplateRequest,
  AotTemplateDisposition,
  AotTransformedBrowserFacade,
  AotTransformedConfiguration,
  AotTransformedResource,
  AotVirtualModuleArtifact,
  AotVirtualModuleRequest,
  AureliaAotOptions,
} from "./contracts.js";

export const AOT_RECEIPT_FILE = "aurelia-aot-receipt.json";

type AureliaPluginFactory = (options: AureliaPluginOptions) => Plugin[];

const officialAureliaPlugin = (
  aureliaPluginModule as unknown as { readonly default: AureliaPluginFactory }
).default;

const AOT_RESOLVED_VIRTUAL_PREFIX = "\0aurelia-aot:";
// Rolldown treats NUL-prefixed ids as source-less, dropping even an explicit load map.
// Payloads are compiled from authored HTML/TS; only generated helpers are source-less.
const AOT_RESOLVED_PAYLOAD_PREFIX = "aurelia-aot:";
const authoredModuleExtension = /\.[cm]?[jt]sx?$/iu;
const DEFAULT_CONVENTION_INCLUDE = "src/**/*.{ts,js,html}";

interface VirtualModuleClaim {
  readonly specifier: string;
  readonly sourcePath: string;
  readonly kind: "runtime" | "payload" | "configuration";
  readonly expectedDigest: string | undefined;
  readonly compilerVariantKey: string | undefined;
}

interface EnvironmentState {
  readonly resourceImports: ResourceImports;
  readonly templateValueImports: Map<string, string>;
  devIds?: Map<string, VirtualModuleClaim>;
  readonly runtimeTemplates: Map<string, string>;
  readonly dependencies: Set<string>;
  watchFile?: (file: string) => void;
  closed?: boolean;
  readonly assetWarnings: { id: string; message: string }[];
  sessionPromise: Promise<AotBuildSession> | undefined;
  readonly artifacts: Map<string, AotReceiptArtifact>;
  readonly sourceTransformDigests: Map<string, string>;
  readonly virtualClaims: Map<string, VirtualModuleClaim>;
  readonly virtualDigests: Map<string, string>;
}

class EnvironmentBuildRegistry {
  readonly #states = new WeakMap<object, EnvironmentState>();

  public for(environment: object): EnvironmentState {
    let state = this.#states.get(environment);
    if (state === undefined) {
      state = {
        resourceImports: new ResourceImports(),
        templateValueImports: new Map(),
        runtimeTemplates: new Map(),
        dependencies: new Set(),
        assetWarnings: [],
        sessionPromise: undefined,
        artifacts: new Map(),
        sourceTransformDigests: new Map(),
        virtualClaims: new Map(),
        virtualDigests: new Map(),
      };
      this.#states.set(environment, state);
    }
    return state;
  }

  public discard(environment: object): void {
    const state = this.#states.get(environment);
    if (state == null) return;
    state.closed = true;
    this.#states.delete(environment);
    void state.sessionPromise?.then(session => session.close?.(), () => {});
  }
}

/**
 * Creates a client build or development Vite 8 preset for Aurelia AOT.
 *
 * Semantic disposition precedes module claiming. Explicit runtime definitions use the
 * official JIT loader; failure after an AOT claim always terminates the build.
 */
export function aureliaAot(options: AureliaAotOptions): Plugin[] {
  assertPresetOptions(options);
  if (options.conventions != null && "transformHtml" in options.conventions && options.conventions.transformHtml != null) {
    throw unsupported("A custom transformHtml cannot be applied after AOT has compiled the HTML. Provide the transformed template as source.");
  }
  const registry = new EnvironmentBuildRegistry();
  const watchers = new WeakMap<object, WatchInputs>();
  const frameworkLinks = options.frameworkLinks == null
    ? undefined
    : normalizeFrameworkLinksOptions(options.frameworkLinks);
  const frameworkLinkCoordinator = frameworkLinks === undefined
    ? undefined
    : new FrameworkLinkCoordinator(frameworkLinks);
  const effectiveOptions = { ...options, frameworkLinks,
    ...(options.runtimeTemplates == null ? {} : { runtimeTemplates: [...options.runtimeTemplates] }),
  };
  const conventionAdmission = conventionTransformAdmission(effectiveOptions);
  let config: ResolvedConfig | undefined;
  let server: ViteDevServer | undefined;
  let development: Development | undefined;
  let reserved = false;

  const guard: Plugin = {
    name: "aurelia-aot:guard",
    enforce: "pre",
    // Vite calls both preview and development "serve". Preview consumes the last build,
    // not the current source, and must not require a compilation or a client environment.
    apply: (_config, env) => !env.isPreview,
    config(userConfig, environment) {
      // The official decorator plugin binds its filter to a single config.root.
      // Refuse overlap *before* another configResolved could replace this filter.
      if (reserved) {
        throw unsupported("This Aurelia AOT preset is in use. Create a fresh aureliaAot() preset per concurrent Vite host; the provider may be shared.");
      }
      if (environment.command === "serve") {
        if (frameworkLinks) throw unsupported("Remove frameworkLinks for Vite development.");
        if (userConfig.server?.watch === null) throw unsupported("Enable Vite server.watch to invalidate the AOT compiler when sources change.");
        const packages = developmentPackages(path.resolve(userConfig.root ?? "."));
        checkCompilerPackages(packages.values(), options.compilerTarget);
        reserved = true;
        // Generated imports aren't visible to the initial dependency scan. Include
        // them before first paint instead of forcing an optimizer reload on startup.
        return { optimizeDeps: { include: [...packages.keys()] } };
      }
      if (userConfig.build?.watch) reserved = true;
      if (userConfig.build?.watch && userConfig.build.watch.buildDelay == null) {
        return { build: { watch: { buildDelay: 50 } } };
      }
      return undefined;
    },
    configResolved(resolved) {
      assertSupportedConfig(resolved);
      if (resolved.build.watch && frameworkLinks != null) {
        throw unsupported("Framework linking is one-shot only. Remove frameworkLinks for Vite watch builds.");
      }
      config = resolved;
    },
    configureServer(host) {
      server = host;
      const client = host.environments.client;
      development = new Development(host, client, (watch, removed) => {
        const state = registry.for(client);
        state.devIds = new Map();
        state.watchFile = file => { if (!state.closed) watch(file); };
        const started = startBuildSession(registry, effectiveOptions, conventionAdmission, config, client);
        return state.sessionPromise = started.then(session => {
          for (const warning of state.assetWarnings) host.config.logger.warn(warning.message);
          for (const advisory of session.advisories ?? []) host.config.logger.warn(advisory.code + ": " + advisory.message);
          try {
            for (const html of session.runtimeTemplates ?? []) {
              checkDevelopmentTemplate(host, html);
              for (const file of runtimeStyleInputs(html, effectiveOptions.conventions)) state.watchFile?.(file);
            }
            if (session.isCurrent?.() === false) {
              throw new Error("An Aurelia compiler input changed while updating. Save again to retry.");
            }
          } catch (error) {
            session.close?.();
            throw developmentError(host, error);
          }
          return session;
        }, error => { throw developmentError(host, error, removed); });
      }, () => registry.discard(client));
    },
    hotUpdate(event) {
      if (this.environment.name === "client") return development?.update(event);
      return undefined;
    },
    async watchChange(file, { event }) {
      // Vite skips hotUpdate when HMR is off. A manual browser refresh must
      // nevertheless consume the edited compiler inputs.
      if (server?.config.server.hmr === false && this.environment.name === "client") {
        await development?.update({ file, type: event, modules: [] }, false);
      }
    },
    buildStart: {
      order: "pre",
      sequential: true,
      handler() {
        if (development) return;
        // Rolldown reuses the environment across watch cycles, including after an error.
        // Replace the entire set of claims before any hook can open the next session.
        registry.discard(this.environment);
        if (!this.environment.config.build.watch) return;
        const state = registry.for(this.environment);
        const inputs = watchers.get(this.environment) ?? new WatchInputs(this.environment.config.root);
        watchers.set(this.environment, inputs);
        inputs.begin(file => this.addWatchFile(file));
        state.watchFile = file => {
          if (state.closed || state.dependencies.has(file)) return;
          state.dependencies.add(file);
          inputs.add(file);
        };
      },
    },
    buildEnd(error) {
      if (error != null) registry.discard(this.environment);
    },
    renderError() {
      registry.discard(this.environment);
    },
    closeBundle() {
      if (development && this.environment.name === "client") {
        development.close();
        development = undefined;
        server = undefined;
        config = undefined;
        reserved = false;
      }
    },
    closeWatcher() {
      reserved = false;
      config = undefined;
      registry.discard(this.environment);
      watchers.get(this.environment)?.close();
      watchers.delete(this.environment);
    },
    async generateBundle(_outputOptions, bundle) {
      // buildEnd runs before output hooks. A rejected output must not publish provider evidence.
      try {
        const state = registry.for(this.environment);
        if (effectiveOptions.compilationMode === "hybrid") {
          const session = await requireBuildSession(state, "hybrid");
          for (const file of session.runtimeTemplates ?? []) {
            if (!state.runtimeTemplates.has(sourcePathKey(file))) {
              throw new AotViteError("AOT_VITE_SESSION_CONTRACT",
                `Selected runtime template '${file}' was not reached by Vite. Check the template import and conventions filter.`, file);
            }
            await assertRuntimeSource(session, file);
          }
        }
        if (state.watchFile != null) {
          const session = await requireBuildSession(state, "watch");
          if (session.isCurrent?.() === false) {
            registry.discard(this.environment);
            throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY",
              "An AOT input changed during compilation; refusing to publish a stale watch build.");
          }
        } else {
          const changed = (await state.sessionPromise)?.staleCompilerInput?.();
          if (changed != null) {
            throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY",
              `Compiler input '${changed}' changed during compilation. Restart the build with current sources.`, changed);
          }
        }
        const resourceSource = state.resourceImports.assertGraph(id => this.getModuleInfo(id));
        if (state.artifacts.size > 0 || state.sourceTransformDigests.size > 0) {
          checkCompilerPackages(this.getModuleIds(), effectiveOptions.compilerTarget, {
            bundle, read: id => this.getModuleInfo(id), resourceSource,
          });
        }
        watchers.get(this.environment)?.admitted();
      } catch (error) {
        registry.discard(this.environment);
        throw error;
      }
    },
  };

  const officialPlugins = officialAureliaPlugin({
    ...effectiveOptions.conventions,
    pre: true,
    useDev: false,
    hmr: false,
    getHmrCode: undefined,
    transformHtmlImportSpecifier: toAotTemplateSpecifier,
  });

  const sources: Plugin = {
    name: "aurelia-aot:sources",
    enforce: "pre",
    async buildStart() {
      if (development) {
        if (this.environment.name === "client") await development.start();
        return;
      }
      const session = await startBuildSession(registry, effectiveOptions, conventionAdmission, config, this.environment);
      const state = registry.for(this.environment);
      if (state.watchFile != null) for (const file of session.watchFiles ?? []) state.watchFile(file);
      for (const warning of registry.for(this.environment).assetWarnings) {
        this.warn({ code: "AOT_VITE_TEMPLATE_ASSET_MISSING", ...warning });
      }
      for (const advisory of session.advisories ?? []) {
        this.warn({
          code: advisory.code, message: advisory.message, id: advisory.loc?.file ?? advisory.sourcePath ?? undefined,
          ...(advisory.loc == null ? {} : { loc: advisory.loc }),
        });
      }
    },
    async transform(code, id, transformOptions) {
      if (server && (!path.isAbsolute(id) || id.includes("/node_modules/") || id.endsWith(".$au.ts"))) return null;
      rejectSsr(transformOptions?.ssr);
      const sourcePath = authoredSourcePath(id);
      if (sourcePath == null) {
        return null;
      }

      const state = registry.for(this.environment);
      const session = await requireBuildSession(state, sourcePath);
      await state.resourceImports.verify(session, sourcePath, id, server != null, async specifier => {
        const target = await this.resolve(specifier, id, { skipSelf: true });
        if (state.watchFile && target && !target.external) {
          watchResourceResolution(sourcePath, specifier, target.id, this.environment.config.resolve.extensions, state.watchFile);
        }
        return target;
      });
      if (session.transformSource == null) {
        return null;
      }

      let artifact: AotSourceTransformArtifact | null;
      try {
        artifact = await session.transformSource({ sourcePath, code });
        if (!server && session.packageImportsFor && session.ownsSource?.({ sourcePath })) {
          state.resourceImports.recordValidatedSource(id);
        }
      } catch (cause) {
        throw new AotViteError(
          "AOT_VITE_ARTIFACT_FAILED",
          `AOT authored-source transformation failed for '${sourcePath}'.`,
          sourcePath,
          cause,
        );
      }
      if (artifact == null) {
        return null;
      }

      validateSourceTransformArtifact(artifact, sourcePath);
      if (session.virtualModuleFor == null) {
        throw new AotViteError(
          "AOT_VITE_SESSION_CONTRACT",
          `AOT source transformation for '${sourcePath}' returned virtual modules, but the build session does not implement virtualModuleFor().`,
          sourcePath,
        );
      }
      recordSourceTransform(state, artifact);
      if (artifact.runtimeModuleSpecifier != null) {
        claimVirtualModule(state, {
          specifier: artifact.runtimeModuleSpecifier,
          sourcePath,
          kind: "runtime",
          expectedDigest: undefined,
          compilerVariantKey: undefined,
        });
      }
      for (const resource of artifact.resources) {
        claimTransformedResource(state, artifact, resource);
      }
      for (const configuration of artifact.configurations) {
        claimTransformedConfiguration(state, artifact, configuration);
      }
      for (const browserFacade of artifact.browserFacades) {
        claimTransformedBrowserFacade(state, artifact, browserFacade);
      }

      return {
        code: artifact.code,
        map: artifact.map,
      };
    },
    resolveId(source, importer, resolveOptions) {
      rejectSsr(resolveOptions.ssr);
      if (effectiveOptions.compilationMode === "hybrid" && source.endsWith(".$au.ts")) {
        // The official loader rewrites nested HTML imports to its own virtual suffix. Re-enter
        // the disposition decision for the child; a JIT parent must not silently widen its island.
        return this.resolve(toAotTemplateSpecifier(source.slice(0, -".$au.ts".length) + ".html"),
          importer, { ...resolveOptions, skipSelf: true });
      }
      const state = registry.for(this.environment);
      const claim = state.virtualClaims.get(source);
      if (claim == null) {
        return null;
      }
      return {
        id: state.devIds == null ? resolvedVirtualId(source, claim.kind) : developmentId(state.devIds, claim),
        moduleSideEffects: false,
      };
    },
    async load(id, loadOptions) {
      rejectSsr(loadOptions?.ssr);
      if (server && id.endsWith(".$au.ts")) {
        const file = id.slice(0, -".$au.ts".length) + ".html";
        const state = registry.for(this.environment);
        if (!state.runtimeTemplates.has(sourcePathKey(file))) {
          throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY", "No runtime template was selected for this development request.");
        }
        checkDevelopmentTemplate(server, file);
      }
      if (effectiveOptions.compilationMode === "hybrid" && id.endsWith(".$au.ts")) {
        const source = id.slice(0, -".$au.ts".length) + ".html";
        const state = registry.for(this.environment);
        const session = await requireBuildSession(state, source);
        await assertRuntimeSource(session, source);
        return null; // Only the official loader may produce the runtime module.
      }
      const specifier = specifierFromResolvedVirtualId(id);
      if (specifier == null) {
        return null;
      }

      const state = registry.for(this.environment);
      const claim = state.devIds?.get(id) ?? state.virtualClaims.get(specifier);
      if (claim == null || (state.devIds != null ? !state.devIds.has(id) : resolvedVirtualId(specifier, claim.kind) !== id)) {
        return null;
      }
      const session = await requireBuildSession(state, claim.sourcePath);
      if (session.virtualModuleFor == null) {
        throw new AotViteError(
          "AOT_VITE_SESSION_CONTRACT",
          `AOT build session cannot load claimed virtual module '${specifier}'.`,
          claim.sourcePath,
        );
      }

      let artifact: AotVirtualModuleArtifact | null;
      try {
        artifact = await session.virtualModuleFor({ specifier: claim.specifier });
      } catch (cause) {
        throw new AotViteError(
          "AOT_VITE_ARTIFACT_FAILED",
          `AOT virtual module production failed for '${specifier}'.`,
          claim.sourcePath,
          cause,
        );
      }
      if (artifact == null) {
        throw new AotViteError(
          "AOT_VITE_SESSION_CONTRACT",
          `AOT build session did not recognize claimed virtual module '${specifier}'.`,
          claim.sourcePath,
        );
      }
      validateVirtualModuleArtifact(artifact, claim);
      recordVirtualDigest(state, artifact, claim);
      return {
        code: server ? appendHotClient(artifact.code, artifact.hotTemplate) : artifact.code,
        map: artifact.map,
      };
    },
  };

  const artifacts: Plugin = {
    name: "aurelia-aot:artifacts",
    enforce: "pre",
    async buildStart() {
      if (development) return;
      await startBuildSession(registry, effectiveOptions, conventionAdmission, config, this.environment);
    },
    async resolveId(source, importer, resolveOptions) {
      if (!isAotTemplateId(source)) {
        return null;
      }
      rejectSsr(resolveOptions.ssr);

      const unmarkedSource = sourcePathFromAotTemplateId(source);
      const resolved = await this.resolve(unmarkedSource, importer, {
        ...resolveOptions,
        skipSelf: true,
      });
      if (resolved == null || resolved.external) {
        throw new AotViteError(
          "AOT_VITE_RESOLUTION_FAILED",
          `Cannot resolve claimed AOT template '${unmarkedSource}'.`,
          unmarkedSource,
        );
      }

      const state = registry.for(this.environment);
      if (server) checkDevelopmentTemplate(server, resolved.id);
      const session = await requireBuildSession(state, resolved.id);
      const disposition: AotTemplateDisposition = await session.templateDispositionFor?.({ sourcePath: resolved.id })
        ?? 'compiled';
      if (disposition === 'runtime') {
        if (effectiveOptions.compilerTarget !== 'post-rc2-preview' && effectiveOptions.conventions?.templateAssets) {
          throw unsupported(
            "The RC.2 JIT loader cannot process templateAssets during application fallback. Disable templateAssets or use the paired post-RC.2 preview.",
          );
        }
        if (effectiveOptions.compilationMode === 'hybrid') {
          await assertRuntimeSource(session, resolved.id);
        } else if (effectiveOptions.compilationMode !== 'compatible') {
          throw new AotViteError(
            'AOT_VITE_SESSION_CONTRACT',
            `The provider requested runtime compilation for '${resolved.id}' in a strict build.`,
            resolved.id,
          );
        }
        if (!resolved.id.endsWith('.html')) {
          throw new AotViteError(
            'AOT_VITE_SESSION_CONTRACT',
            `The official JIT template loader cannot preserve '${resolved.id}'.`,
            resolved.id,
          );
        }
        state.runtimeTemplates.set(sourcePathKey(resolved.id), resolved.id);
        if (state.watchFile) {
          state.watchFile(resolved.id);
          for (const file of runtimeStyleInputs(resolved.id, effectiveOptions.conventions)) state.watchFile(file);
        }
        return {
          id: runtimeModuleId(resolved.id),
          moduleSideEffects: resolved.moduleSideEffects,
        };
      }
      if (disposition !== 'compiled') {
        throw new AotViteError(
          'AOT_VITE_SESSION_CONTRACT',
          `The provider returned an invalid compilation disposition for '${resolved.id}'.`,
          resolved.id,
        );
      }

      if (importer != null && session.templateDispositionFor != null) {
        // A runtime <import> consumes a resource namespace. A decorator's template-value
        // bridge exports only template/default, even when it points at a compiled payload.
        // Check the relationship at resolution, including when Vite already loaded the child.
        const child = await templateArtifact(session, resolved.id);
        if (child.payload != null && importer.endsWith(".$au.ts")) {
          throw new AotViteError("AOT_VITE_SESSION_CONTRACT",
            `A runtime template import requires a registerable HTML definition. '${resolved.id}' supplies only a template value. Import its component class instead.`,
            resolved.id);
        }
        if (child.payload != null && sourcePathKey(child.payload.carrierSourcePath) !== sourcePathKey(importer)) {
          throw new AotViteError("AOT_VITE_SESSION_CONTRACT",
            `The compiled template value belongs to '${child.payload.carrierSourcePath}'. '${importer}' cannot consume '${resolved.id}' as a string. Use an explicit ?raw import for independent text.`,
            resolved.id);
        }
        if (child.payload != null) {
          // A second path may converge on the same DOM bridge only after
          // Vite resolves aliases. The carrier check sees authored paths,
          // not this late resolution. Repeated lookups of one edge are fine.
          const key = sourcePathKey(resolved.id);
          const previous = state.templateValueImports.get(key);
          if (previous != null && previous !== unmarkedSource) {
            throw new AotViteError("AOT_VITE_SESSION_CONTRACT",
              `Two imports in '${importer}' resolve to the compiled template '${resolved.id}'. `
              + "Use a single import for the template and an explicit ?raw import for independent text.",
              resolved.id);
          }
          state.templateValueImports.set(key, unmarkedSource);
        }
      }

      return {
        id: toAotTemplateSpecifier(resolved.id),
        moduleSideEffects: resolved.moduleSideEffects,
      };
    },
    async load(id, loadOptions) {
      if (!isAotTemplateId(id)) {
        return null;
      }
      rejectSsr(loadOptions?.ssr);

      const state = registry.for(this.environment);

      const sourcePath = sourcePathFromAotTemplateId(id);
      if (server) checkDevelopmentTemplate(server, sourcePath);
      const session = await requireBuildSession(state, id);
      const artifact = await templateArtifact(session, sourcePath);
      await state.resourceImports.verify(session, sourcePath, id, server != null,
        specifier => this.resolve(specifier, id, { skipSelf: true }), artifact.code);
      if (artifact.payload != null) {
        claimResourcePayload(state, artifact.payload);
      }
      recordTemplateArtifact(state, artifact, sourcePath, id);

      return {
        code: server ? appendHotClient(artifact.code, artifact.hotTemplate) : artifact.code,
        map: artifact.map,
      };
    },
  };

  const preset = [
    guard,
    ...(frameworkLinkCoordinator === undefined
      ? []
      : [frameworkLinkCoordinator.createPlugin({
          startBuildSession: (environment) => {
            // The coordinator awaits this same promise through requireBuildSession while preparing its link graph.
            void startBuildSession(registry, effectiveOptions, conventionAdmission, config, environment as AotViteEnvironment);
          },
          requireBuildSession: async (environment) => requireBuildSession(
            registry.for(environment),
            "framework-link-plan",
          ),
          rejectSsr,
        })]),
    sources,
    ...officialPlugins,
    artifacts,
  ];
  if (effectiveOptions.receipt != null) {
    preset.push(createReceiptPlugin(registry, effectiveOptions, frameworkLinkCoordinator));
  }
  return preset;
}

function createReceiptPlugin(
  registry: EnvironmentBuildRegistry,
  options: AureliaAotOptions,
  frameworkLinkCoordinator: FrameworkLinkCoordinator | undefined,
): Plugin {
  return {
    name: "aurelia-aot:receipt",
    enforce: "post",
    async generateBundle(_outputOptions, bundle) {
      // buildEnd runs before output hooks. A rejected output must not publish provider evidence.
      try {
        assertSupportedEnvironment(this.environment.name, this.environment.config.consumer);
        const state = registry.for(this.environment);
        const graph = Array.from(this.getModuleIds(), (id) => {
          const module = this.getModuleInfo(id);
          return {
            id,
            isEntry: module?.isEntry ?? false,
            importedIds: module?.importedIds ?? [],
            dynamicallyImportedIds: module?.dynamicallyImportedIds ?? [],
            importers: module?.importers ?? [],
            dynamicImporters: module?.dynamicImporters ?? [],
          };
        });
        const chunks: ReceiptChunkInput[] = [];
        for (const output of Object.values(bundle)) {
          if (output.type !== "chunk") {
            continue;
          }
          chunks.push({
            fileName: output.fileName,
            isEntry: output.isEntry,
            imports: output.imports,
            dynamicImports: output.dynamicImports,
            modules: Object.entries(output.modules).map(([id, module]) => ({
              id,
              renderedLength: module.renderedLength,
              renderedExports: module.renderedExports,
            })),
          });
        }

        const frameworkLinks = frameworkLinkCoordinator?.receipt(this.environment);
        const receipt = createAotBuildReceipt({
          environmentName: this.environment.name,
          runtimeTemplates: state.runtimeTemplates.values(),
          artifacts: state.artifacts.values(),
          graph,
          chunks,
          ...(frameworkLinks === undefined
            ? {}
            : { frameworkLinks }),
        });
        const fileName = options.receipt?.fileName ?? AOT_RECEIPT_FILE;
        if (fileName !== false) {
          this.emitFile({
            type: "asset",
            fileName,
            source: `${JSON.stringify(receipt, null, 2)}\n`,
          });
        }
        if (options.receipt?.onReceipt) {
          const session = await state.sessionPromise;
          await options.receipt.onReceipt(receipt, buildDecision(receipt, {
            root: this.environment.config.root,
            mode: this.environment.config.mode,
            compilerTarget: options.compilerTarget ?? "rc2",
            compilationMode: options.compilationMode ?? "strict",
            runtimeConfiguration: options.runtimeConfiguration ?? "preserve",
          }, session));
        }
      } catch (error) {
        registry.discard(this.environment);
        throw error;
      }
    },
  };
}

// A bridge check can demand emission before load. Keep the same authored
// location and underlying compiler refusal whichever hook asks first.
async function templateArtifact(session: AotBuildSession, sourcePath: string): Promise<AotTemplateArtifact> {
  let artifact: AotTemplateArtifact;
  try {
    artifact = await session.artifactFor({ sourcePath });
  } catch (cause) {
    throw new AotViteError(
      "AOT_VITE_ARTIFACT_FAILED",
      `AOT artifact production failed for '${sourcePath}'.`,
      sourcePath,
      cause,
    );
  }
  validateArtifact(artifact, sourcePath);
  return artifact;
}

async function assertRuntimeSource(session: AotBuildSession, sourcePath: string): Promise<void> {
  const expected = session.runtimeTemplateSourceFor?.({ sourcePath });
  if (expected == null || !session.runtimeTemplates?.some(file => sourcePathKey(file) === sourcePathKey(sourcePath))) {
    throw new AotViteError("AOT_VITE_SESSION_CONTRACT",
      `The provider requested runtime compilation without a matching hybrid selection for '${sourcePath}'.`, sourcePath);
  }
  if (await readFile(sourcePath, "utf8") !== expected) {
    throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY",
      `Runtime template '${sourcePath}' differs from the admitted AOT build input. Restart the build.`, sourcePath);
  }
}

interface AotViteEnvironment {
  readonly name: string;
  readonly config: {
    readonly root?: string;
    readonly mode?: string;
    readonly consumer: "client" | "server";
    readonly build: {
      readonly sourcemap: boolean | "inline" | "hidden";
      readonly outDir?: string;
      readonly write?: boolean;
      readonly emptyOutDir?: boolean | null;
      readonly rolldownOptions?: ResolvedConfig["build"]["rolldownOptions"];
    };
  };
}

/** Mirror Vite's output.dir overrides and emptyOutDir default. In a shared
 * destination even a script under the directory may be an authored input. */
function dedicatedOutputDirectories(root: string, build: AotViteEnvironment["config"]["build"]): string[] {
  const { outDir } = build;
  if (build.write === false || build.emptyOutDir === false || !outDir) return [];
  const output = build.rolldownOptions?.output;
  const outputs = Array.isArray(output) ? output : [output];
  const dirs = new Set(outputs.map(entry => path.resolve(root, entry?.dir || outDir)));
  const children: string[] = [];
  for (const dir of dirs) {
    const local = path.relative(root, dir);
    if (local && local !== ".." && !local.startsWith(".." + path.sep) && !path.isAbsolute(local)) children.push(dir);
  }
  // With mixed roots Vite disables automatic clearing for the entire build.
  return build.emptyOutDir || children.length === dirs.size ? children : [];
}

function startBuildSession(
  registry: EnvironmentBuildRegistry,
  options: AureliaAotOptions,
  conventionAdmission: AotConventionTransformAdmission | null,
  config: ResolvedConfig | undefined,
  environment: AotViteEnvironment,
): Promise<AotBuildSession> {
  const resolved = requireResolvedConfig(config);
  assertSupportedEnvironment(environment.name, environment.config.consumer);
  const state = registry.for(environment);
  if (state.sessionPromise != null) return state.sessionPromise;
  const resolveTemplateAssets = createTemplateAssetResolver(
    options, (id, message) => state.assetWarnings.push({ id, message }), state.watchFile,
  );
  const root = environment.config.root ?? resolved.root;
  const outputDirectories = state.devIds ? [] : dedicatedOutputDirectories(root, environment.config.build);
  return state.sessionPromise = options.provider.openBuild({
    ...(outputDirectories.length ? { outputDirectories } : {}),
    ...(state.devIds ? { development: true as const } : {}),
    ...(state.watchFile == null ? {} : { onWatchFile: state.watchFile }),
    ...(resolveTemplateAssets == null ? {} : { resolveTemplateAssets }),
    root,
    ...(options.compilerTarget === undefined ? {} : { compilerTarget: options.compilerTarget }),
    mode: environment.config.mode ?? resolved.mode,
    environmentName: environment.name,
    sourcemap: state.devIds ? true : environment.config.build.sourcemap,
    ...(options.nominatedEntry === undefined ? {} : { nominatedEntry: options.nominatedEntry }),
    runtimeConfiguration: options.runtimeConfiguration ?? "preserve",
    ...(options.compilationMode === undefined ? {} : { compilationMode: options.compilationMode }),
    ...(options.runtimeTemplates === undefined ? {} : { runtimeTemplates: [...options.runtimeTemplates] }),
    conventionTransformAdmission: conventionAdmission,
    ...(options.frameworkLinks === undefined ? {} : { frameworkLinks: options.frameworkLinks }),
  }).then(session => {
    if (options.compilationMode === "hybrid") {
      const selected = new Set(options.runtimeTemplates!.map(file => sourcePathKey(path.resolve(root, file.replaceAll('\\', '/')))));
      const matched = new Set(session.runtimeTemplates?.map(sourcePathKey));
      if (matched.size !== selected.size || [...selected].some(key => !matched.has(key))) {
        session.close?.();
        throw new AotViteError("AOT_VITE_SESSION_CONTRACT", "The provider did not preserve the exact runtimeTemplates selection.");
      }
    }
    return session;
  });
}

function conventionTransformAdmission(
  { conventions: options, compilerTarget }: AureliaAotOptions,
): AotConventionTransformAdmission | null {
  if (options?.enableConventions === false) {
    return null;
  }
  return {
    providerModuleSpecifier: "@aurelia-ls/aot-vite",
    ...(compilerTarget === "post-rc2-preview" && { exportedClassesOnly: true }),
    patternResolutionBase: process.cwd(),
    include: conventionTransformSourcePatterns(options?.include, [DEFAULT_CONVENTION_INCLUDE]),
    exclude: conventionTransformSourcePatterns(options?.exclude, []),
  };
}

function conventionTransformSourcePatterns(
  value: AotConventionOptions['include'],
  defaults: readonly (string | RegExp)[],
): readonly (string | RegExp)[] {
  if (value === undefined) {
    return defaults;
  }
  if (value === null) {
    return [];
  }
  const patterns = typeof value === "string" || value instanceof RegExp ? [value] : value;
  return patterns.map((pattern) => typeof pattern === "string"
    ? pattern
    : new RegExp(pattern.source, pattern.flags));
}

function requireBuildSession(
  state: EnvironmentState,
  sourcePath: string,
): Promise<AotBuildSession> {
  if (state.sessionPromise === undefined) {
    throw new AotViteError(
      "AOT_VITE_SESSION_NOT_STARTED",
      `The AOT build session was not started before processing '${sourcePath}'.`,
      sourcePath,
    );
  }
  return state.sessionPromise;
}

function authoredSourcePath(id: string): string | null {
  if (id.startsWith("\0") || isAotTemplateId(id)) {
    return null;
  }
  const queryAt = id.search(/[?#]/u);
  if (queryAt >= 0) {
    return null;
  }
  return authoredModuleExtension.test(id) ? id : null;
}

function resolvedVirtualId(specifier: string, kind: VirtualModuleClaim["kind"]): string {
  return (kind === "payload" ? AOT_RESOLVED_PAYLOAD_PREFIX : AOT_RESOLVED_VIRTUAL_PREFIX) + specifier;
}

// Keep Vite's long-lived module graph keyed by the carrier slot, not the current
// artifact digest. Only this generation's exact claims can resolve through that id.
function developmentId(ids: Map<string, VirtualModuleClaim>, claim: VirtualModuleClaim): string {
  const key = createHash("sha256").update(sourcePathKey(claim.sourcePath)).digest("hex");
  const prefix = AOT_RESOLVED_VIRTUAL_PREFIX + "development/" + claim.kind + "/" + key + "/";
  let slot = 0;
  while (ids.has(prefix + slot) && ids.get(prefix + slot) !== claim) slot++;
  ids.set(prefix + slot, claim);
  return prefix + slot;
}

function developmentPackages(root: string): Map<string, string> {
  const fromApp = createRequire(path.join(root, "package.json"));
  const packages = new Map<string, string>();
  for (const name of ["aurelia", "@aurelia/kernel", "@aurelia/metadata", "@aurelia/expression-parser",
    "@aurelia/runtime", "@aurelia/runtime-html", "@aurelia/platform", "@aurelia/platform-browser", "@aurelia/template-compiler"]) {
    try { packages.set(name, fromApp.resolve(name)); }
    catch { /* Not every project imports each optional entry. Vite resolves actual imports. */ }
  }
  return packages;
}

function specifierFromResolvedVirtualId(id: string): string | null {
  if (id.startsWith(AOT_RESOLVED_PAYLOAD_PREFIX)) return id.slice(AOT_RESOLVED_PAYLOAD_PREFIX.length);
  return id.startsWith(AOT_RESOLVED_VIRTUAL_PREFIX)
    ? id.slice(AOT_RESOLVED_VIRTUAL_PREFIX.length)
    : null;
}

function recordSourceTransform(
  state: EnvironmentState,
  artifact: AotSourceTransformArtifact,
): void {
  const previous = state.sourceTransformDigests.get(artifact.sourcePath);
  if (previous != null && previous !== artifact.digest) {
    throw invalidArtifact(
      artifact.sourcePath,
      "returned two authored-source transform digests in one build session",
    );
  }
  state.sourceTransformDigests.set(artifact.sourcePath, artifact.digest);
}

function claimTransformedResource(
  state: EnvironmentState,
  artifact: AotSourceTransformArtifact,
  resource: AotTransformedResource,
): void {
  claimResourcePayload(state, {
    carrierSourcePath: artifact.sourcePath,
    resourceKey: resource.resourceKey,
    compilerVariantKey: resource.compilerVariantKey,
    definitionName: resource.definitionName,
    payloadSpecifier: resource.payloadSpecifier,
    payloadDigest: resource.payloadDigest,
  });
}

function claimResourcePayload(
  state: EnvironmentState,
  payload: AotTemplatePayloadReference,
): void {
  const carrierSourcePath = payload.carrierSourcePath.replaceAll("\\", "/");
  claimVirtualModule(state, {
    specifier: payload.payloadSpecifier,
    sourcePath: carrierSourcePath,
    kind: "payload",
    expectedDigest: payload.payloadDigest,
    compilerVariantKey: payload.compilerVariantKey,
  });

  const receipt: AotReceiptArtifact = {
    sourcePath: carrierSourcePath,
    virtualId: resolvedVirtualId(payload.payloadSpecifier, "payload"),
    digest: payload.payloadDigest,
    resourceKey: payload.resourceKey,
    compilerVariantKey: payload.compilerVariantKey,
    definitionName: payload.definitionName,
  };
  const key = `resource:${payload.compilerVariantKey}`;
  const previous = state.artifacts.get(key);
  if (previous != null && !sameReceiptArtifact(previous, receipt)) {
    throw invalidArtifact(
      carrierSourcePath,
      `returned conflicting resource artifact '${payload.compilerVariantKey}' in one build session`,
    );
  }
  state.artifacts.set(key, receipt);
}

function recordTemplateArtifact(
  state: EnvironmentState,
  artifact: AotTemplateArtifact,
  templateSourcePath: string,
  virtualId: string,
): void {
  const resource = artifact.resource;
  const receipt: AotReceiptArtifact = resource == null
    ? {
        sourcePath: templateSourcePath,
        virtualId,
        digest: artifact.digest,
      }
    : {
        sourcePath: resource.carrierSourcePath.replaceAll("\\", "/"),
        virtualId,
        digest: artifact.digest,
        resourceKey: resource.resourceKey,
        compilerVariantKey: resource.compilerVariantKey,
        definitionName: resource.definitionName,
      };
  const key = resource == null
    ? `template:${templateSourcePath}`
    : `resource:${resource.compilerVariantKey}`;
  const previous = state.artifacts.get(key);
  if (previous != null && !sameReceiptArtifact(previous, receipt)) {
    throw invalidArtifact(
      templateSourcePath,
      resource == null
        ? "returned two template artifacts for one source in one build session"
        : `returned conflicting resource artifact '${resource.compilerVariantKey}' in one build session`,
    );
  }
  state.artifacts.set(key, receipt);
}

function claimTransformedConfiguration(
  state: EnvironmentState,
  artifact: AotSourceTransformArtifact,
  configuration: AotTransformedConfiguration,
): void {
  claimVirtualModule(state, {
    specifier: configuration.moduleSpecifier,
    sourcePath: artifact.sourcePath,
    kind: "configuration",
    expectedDigest: configuration.expectedDigest,
    compilerVariantKey: undefined,
  });
}

function claimTransformedBrowserFacade(
  state: EnvironmentState,
  artifact: AotSourceTransformArtifact,
  browserFacade: AotTransformedBrowserFacade,
): void {
  claimVirtualModule(state, {
    specifier: browserFacade.moduleSpecifier,
    sourcePath: artifact.sourcePath,
    kind: "configuration",
    expectedDigest: browserFacade.expectedDigest,
    compilerVariantKey: undefined,
  });
}

function claimVirtualModule(state: EnvironmentState, claim: VirtualModuleClaim): void {
  const previous = state.virtualClaims.get(claim.specifier);
  if (previous == null) {
    state.virtualClaims.set(claim.specifier, claim);
    return;
  }
  const compatible = previous.kind === claim.kind
    && previous.expectedDigest === claim.expectedDigest
    && previous.compilerVariantKey === claim.compilerVariantKey;
  if (!compatible) {
    throw invalidArtifact(
      claim.sourcePath,
      `returned conflicting claims for virtual module '${claim.specifier}'`,
    );
  }
}

function recordVirtualDigest(
  state: EnvironmentState,
  artifact: AotVirtualModuleArtifact,
  claim: VirtualModuleClaim,
): void {
  const previous = state.virtualDigests.get(artifact.specifier);
  if (previous != null && previous !== artifact.digest) {
    throw invalidArtifact(
      claim.sourcePath,
      `returned two digests for virtual module '${artifact.specifier}' in one build session`,
    );
  }
  state.virtualDigests.set(artifact.specifier, artifact.digest);
}

function sameReceiptArtifact(left: AotReceiptArtifact, right: AotReceiptArtifact): boolean {
  return sourcePathKey(left.sourcePath) === sourcePathKey(right.sourcePath)
    && left.virtualId === right.virtualId
    && left.digest === right.digest
    && left.resourceKey === right.resourceKey
    && left.compilerVariantKey === right.compilerVariantKey
    && left.definitionName === right.definitionName;
}

function assertPresetOptions(options: AureliaAotOptions): void {
  if (typeof options?.provider?.openBuild !== "function") {
    throw unsupported("Provide a SemanticAotArtifactProvider or an AOT provider implementing openBuild().");
  }
  if (options.receipt?.fileName === false && typeof options.receipt.onReceipt !== "function") {
    throw unsupported("When receipt.fileName is false, provide a receipt.onReceipt callback or omit receipt.");
  }
  for (const [field, allowed] of [
    ["compilationMode", ["strict", "compatible", "hybrid"]],
    ["runtimeConfiguration", ["preserve", "replace-explicit", "require-replaceable"]],
    ["compilerTarget", ["rc2", "post-rc2-preview"]],
  ] as const) {
    const value = options[field];
    if (value !== undefined && !allowed.some(choice => choice === value)) {
      throw unsupported(`Invalid ${field}. Expected one of: ${allowed.join(", ")}.`);
    }
  }
  if (options.compilationMode === "hybrid") {
    if (options.conventions?.defaultShadowOptions != null) {
      throw unsupported("Remove conventions.defaultShadowOptions for hybrid compilation. It can change light DOM projection across a runtime template boundary.");
    }
    if (!Array.isArray(options.runtimeTemplates) || !options.runtimeTemplates.length
      || Array.from(options.runtimeTemplates).some(file => typeof file !== "string")) {
      throw unsupported("Hybrid compilation requires at least one root-relative .html path in runtimeTemplates.");
    }
    if ((options.runtimeConfiguration ?? "preserve") !== "preserve" || options.frameworkLinks != null) {
      throw unsupported('Hybrid compilation requires runtimeConfiguration: "preserve" and no frameworkLinks. Runtime templates need the original template compiler and expression parser.');
    }
  } else if (options.runtimeTemplates !== undefined) {
    throw unsupported('runtimeTemplates requires compilationMode: "hybrid".');
  }
}

function assertSupportedConfig(config: ResolvedConfig): void {
  if (config.build.ssr !== false) {
    throw unsupported("Aurelia AOT does not yet support SSR builds.");
  }
  if (config.isWorker) {
    throw unsupported("Aurelia AOT does not yet support worker builds.");
  }
}

function assertSupportedEnvironment(name: string, consumer: "client" | "server"): void {
  if (name !== "client" || consumer !== "client") {
    throw unsupported(`Aurelia AOT does not yet support the '${name}' Vite environment.`);
  }
}

function rejectSsr(ssr: boolean | undefined): void {
  if (ssr === true) {
    throw unsupported("Aurelia AOT does not yet support SSR module resolution.");
  }
}

function requireResolvedConfig(config: ResolvedConfig | undefined): ResolvedConfig {
  if (config === undefined) {
    throw new AotViteError(
      "AOT_VITE_UNSUPPORTED_BUILD",
      "Vite configResolved must run before the Aurelia AOT build starts.",
    );
  }
  return config;
}

function validateArtifact(
  artifact: AotTemplateArtifact,
  sourcePath: string,
): void {
  if (artifact == null || typeof artifact !== "object") {
    throw invalidArtifact(sourcePath, "returned no artifact object");
  }
  if (artifact.sourcePath !== sourcePath) {
    throw new AotViteError(
      "AOT_VITE_SOURCE_AUTHORITY",
      `AOT artifact source '${artifact.sourcePath}' does not match requested source '${sourcePath}'.`,
      sourcePath,
    );
  }
  if (typeof artifact.code !== "string") {
    throw invalidArtifact(sourcePath, "returned non-string module code");
  }
  if (typeof artifact.digest !== "string" || artifact.digest.trim().length === 0) {
    throw invalidArtifact(sourcePath, "returned a blank digest");
  }
  if (artifact.map === undefined) {
    throw invalidArtifact(sourcePath, "omitted the source-map result");
  }
  if (artifact.resource != null && artifact.payload != null) {
    throw invalidArtifact(sourcePath, "returned both a complete resource identity and a template payload claim");
  }
  if (artifact.resource != null) validateTemplateResourceIdentity(artifact.resource, sourcePath);
  if (artifact.payload != null) validateTemplatePayloadReference(artifact.payload, sourcePath);
}

function validateTemplateResourceIdentity(
  resource: AotTemplateResourceIdentity,
  templateSourcePath: string,
): void {
  if (typeof resource !== "object") {
    throw invalidArtifact(templateSourcePath, "returned a non-object complete template resource identity");
  }
  assertNonBlank(resource.carrierSourcePath, templateSourcePath, "complete template carrier source path");
  assertNonBlank(resource.resourceKey, templateSourcePath, "complete template resource key");
  assertNonBlank(resource.compilerVariantKey, templateSourcePath, "complete template compiler variant key");
  assertNonBlank(resource.definitionName, templateSourcePath, "complete template definition name");
}

function validateTemplatePayloadReference(
  payload: AotTemplatePayloadReference,
  templateSourcePath: string,
): void {
  if (typeof payload !== "object") {
    throw invalidArtifact(templateSourcePath, "returned a non-object template payload reference");
  }
  assertNonBlank(payload.carrierSourcePath, templateSourcePath, "template payload carrier source path");
  assertNonBlank(payload.resourceKey, templateSourcePath, "template payload resource key");
  assertNonBlank(payload.compilerVariantKey, templateSourcePath, "template payload compiler variant key");
  assertNonBlank(payload.definitionName, templateSourcePath, "template payload definition name");
  assertVirtualSpecifier(payload.payloadSpecifier, templateSourcePath, "template payload");
  assertDigest(payload.payloadDigest, templateSourcePath, "template payload");
}

function validateSourceTransformArtifact(
  artifact: AotSourceTransformArtifact,
  sourcePath: string,
): void {
  if (artifact == null || typeof artifact !== "object") {
    throw invalidArtifact(sourcePath, "returned no authored-source transform object");
  }
  if (artifact.sourcePath !== sourcePath) {
    throw new AotViteError(
      "AOT_VITE_SOURCE_AUTHORITY",
      `AOT source transform '${artifact.sourcePath}' does not match requested source '${sourcePath}'.`,
      sourcePath,
    );
  }
  if (typeof artifact.code !== "string") {
    throw invalidArtifact(sourcePath, "returned non-string authored-source code");
  }
  assertDigest(artifact.digest, sourcePath, "authored-source transform");
  if (artifact.map === undefined) {
    throw invalidArtifact(sourcePath, "omitted the authored-source transform map");
  }
  if (
    !isArrayValue(artifact.resources)
    || !isArrayValue(artifact.configurations)
    || !isArrayValue(artifact.browserFacades)
  ) {
    throw invalidArtifact(sourcePath, "omitted authored-source transform evidence");
  }
  if (artifact.resources.length === 0 && artifact.configurations.length === 0 && artifact.browserFacades.length === 0) {
    throw invalidArtifact(sourcePath, "returned an authored-source transform without resources, configurations, or browser facades");
  }
  if (artifact.resources.length === 0) {
    if (artifact.runtimeModuleSpecifier !== null) {
      throw invalidArtifact(sourcePath, "returned a compiler-patch runtime for a configuration-only transform");
    }
  } else {
    if (artifact.runtimeModuleSpecifier == null) {
      throw invalidArtifact(sourcePath, "omitted the compiler-patch runtime for transformed resources");
    }
    assertVirtualSpecifier(artifact.runtimeModuleSpecifier, sourcePath, "runtime");
  }

  const resourceKeys = new Set<string>();
  const compilerVariantKeys = new Set<string>();
  const payloadSpecifiers = new Set<string>();
  for (const resource of artifact.resources) {
    validateTransformedResource(resource, sourcePath);
    if (resourceKeys.has(resource.resourceKey)) {
      throw invalidArtifact(sourcePath, `returned duplicate resource key '${resource.resourceKey}'`);
    }
    if (compilerVariantKeys.has(resource.compilerVariantKey)) {
      throw invalidArtifact(sourcePath, `returned duplicate compiler variant '${resource.compilerVariantKey}'`);
    }
    if (payloadSpecifiers.has(resource.payloadSpecifier)) {
      throw invalidArtifact(sourcePath, `returned duplicate payload module '${resource.payloadSpecifier}'`);
    }
    if (resource.payloadSpecifier === artifact.runtimeModuleSpecifier) {
      throw invalidArtifact(sourcePath, "used the runtime module specifier for a resource payload");
    }
    resourceKeys.add(resource.resourceKey);
    compilerVariantKeys.add(resource.compilerVariantKey);
    payloadSpecifiers.add(resource.payloadSpecifier);
  }

  for (const configuration of artifact.configurations) {
    validateTransformedConfiguration(configuration, sourcePath);
  }
  for (const browserFacade of artifact.browserFacades) {
    validateTransformedBrowserFacade(browserFacade, sourcePath);
  }
}

function validateTransformedResource(resource: AotTransformedResource, sourcePath: string): void {
  if (resource == null || typeof resource !== "object") {
    throw invalidArtifact(sourcePath, "returned a non-object transformed resource");
  }
  assertNonBlank(resource.resourceKey, sourcePath, "resource key");
  assertNonBlank(resource.compilerVariantKey, sourcePath, "compiler variant key");
  assertNonBlank(resource.definitionName, sourcePath, "definition name");
  assertNonBlank(resource.carrierKind, sourcePath, "carrier kind");
  assertDigest(resource.payloadDigest, sourcePath, "resource payload");
  assertVirtualSpecifier(resource.payloadSpecifier, sourcePath, "payload");
  if (
    !Number.isInteger(resource.carrierStart)
    || !Number.isInteger(resource.carrierEnd)
    || resource.carrierStart < 0
    || resource.carrierEnd < resource.carrierStart
  ) {
    throw invalidArtifact(sourcePath, `returned invalid carrier offsets for '${resource.resourceKey}'`);
  }
}

function validateTransformedConfiguration(
  configuration: AotTransformedConfiguration,
  sourcePath: string,
): void {
  if (configuration == null || typeof configuration !== "object") {
    throw invalidArtifact(sourcePath, "returned a non-object transformed configuration");
  }
  assertVirtualSpecifier(configuration.moduleSpecifier, sourcePath, "configuration");
  assertDigest(configuration.expectedDigest, sourcePath, "configuration module");
  assertNonBlank(configuration.exportName, sourcePath, "configuration export name");
  assertNonBlank(configuration.localName, sourcePath, "configuration local name");
  if (
    !Number.isInteger(configuration.valueStart)
    || !Number.isInteger(configuration.valueEnd)
    || configuration.valueStart < 0
    || configuration.valueEnd < configuration.valueStart
  ) {
    throw invalidArtifact(sourcePath, "returned invalid configuration value offsets");
  }
}

function validateTransformedBrowserFacade(
  browserFacade: AotTransformedBrowserFacade,
  sourcePath: string,
): void {
  if (browserFacade == null || typeof browserFacade !== "object") {
    throw invalidArtifact(sourcePath, "returned a non-object transformed browser facade");
  }
  assertVirtualSpecifier(browserFacade.moduleSpecifier, sourcePath, "browser facade configuration");
  assertDigest(browserFacade.expectedDigest, sourcePath, "browser facade configuration module");
  assertNonBlank(browserFacade.exportName, sourcePath, "browser facade export name");
  assertNonBlank(browserFacade.localName, sourcePath, "browser facade local name");
  if (
    !Number.isInteger(browserFacade.referenceStart)
    || !Number.isInteger(browserFacade.referenceEnd)
    || browserFacade.referenceStart < 0
    || browserFacade.referenceEnd < browserFacade.referenceStart
  ) {
    throw invalidArtifact(sourcePath, "returned invalid browser facade reference offsets");
  }
}

function validateVirtualModuleArtifact(
  artifact: AotVirtualModuleArtifact,
  claim: VirtualModuleClaim,
): void {
  if (artifact == null || typeof artifact !== "object") {
    throw invalidArtifact(claim.sourcePath, `returned no virtual module object for '${claim.specifier}'`);
  }
  if (artifact.specifier !== claim.specifier) {
    throw new AotViteError(
      "AOT_VITE_SOURCE_AUTHORITY",
      `AOT virtual module '${artifact.specifier}' does not match claimed specifier '${claim.specifier}'.`,
      claim.sourcePath,
    );
  }
  if (typeof artifact.code !== "string") {
    throw invalidArtifact(claim.sourcePath, `returned non-string code for virtual module '${claim.specifier}'`);
  }
  assertDigest(artifact.digest, claim.sourcePath, `virtual module '${claim.specifier}'`);
  if (claim.expectedDigest != null && artifact.digest !== claim.expectedDigest) {
    throw invalidArtifact(
      claim.sourcePath,
      `returned digest '${artifact.digest}' for claimed module '${claim.specifier}', expected '${claim.expectedDigest}'`,
    );
  }
  if (artifact.map === undefined) {
    throw invalidArtifact(claim.sourcePath, `omitted the map for virtual module '${claim.specifier}'`);
  }
}

function assertVirtualSpecifier(value: string, sourcePath: string, label: string): void {
  assertNonBlank(value, sourcePath, `${label} virtual module specifier`);
  if (!value.startsWith("virtual:") || value.startsWith(AOT_RESOLVED_VIRTUAL_PREFIX)) {
    throw invalidArtifact(sourcePath, `returned non-virtual ${label} module specifier '${value}'`);
  }
}

function assertDigest(value: string, sourcePath: string, label: string): void {
  assertNonBlank(value, sourcePath, `${label} digest`);
}

function assertNonBlank(value: string, sourcePath: string, label: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalidArtifact(sourcePath, `returned a blank ${label}`);
  }
}

function isArrayValue(value: unknown): boolean {
  return Array.isArray(value);
}

function invalidArtifact(sourcePath: string, reason: string): AotViteError {
  return new AotViteError(
    "AOT_VITE_INVALID_ARTIFACT",
    `AOT provider ${reason} for '${sourcePath}'.`,
    sourcePath,
  );
}

function unsupported(message: string): AotViteError {
  return new AotViteError("AOT_VITE_UNSUPPORTED_BUILD", message);
}
