import * as aureliaPluginModule from "@aurelia/vite-plugin";
import type { AureliaPluginOptions } from "@aurelia/vite-plugin";
import type { Plugin, ResolvedConfig } from "vite";
import { AotViteError } from "./aot-vite-error.js";
import { createTemplateAssetResolver } from "./template-assets.js";
import { checkCompilerPackages } from "./compiler-target.js";
import {
  isAotTemplateId,
  sourcePathFromAotTemplateId,
  toAotTemplateSpecifier,
} from "./aot-template-query.js";
import { createAotBuildReceipt, type ReceiptChunkInput } from "./build-receipt.js";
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
export type {
  AotArtifactProvider,
  AotTemplateAssetResolver,
  AotBuildAdvisory,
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
}

/**
 * Creates the build-only Vite 8 preset for Aurelia AOT.
 *
 * Semantic disposition precedes module claiming. Explicit runtime definitions use the
 * official JIT loader; failure after an AOT claim always terminates the build.
 */
export function aureliaAot(options: AureliaAotOptions): Plugin[] {
  if (options.conventions != null && "transformHtml" in options.conventions && options.conventions.transformHtml != null) {
    throw unsupported("A custom transformHtml cannot be applied after AOT has compiled the HTML. Provide the transformed template as source.");
  }
  const registry = new EnvironmentBuildRegistry();
  const frameworkLinks = options.frameworkLinks == null
    ? undefined
    : normalizeFrameworkLinksOptions(options.frameworkLinks);
  const frameworkLinkCoordinator = frameworkLinks === undefined
    ? undefined
    : new FrameworkLinkCoordinator(frameworkLinks);
  const effectiveOptions = frameworkLinks === undefined ? options : { ...options, frameworkLinks };
  const conventionAdmission = conventionTransformAdmission(effectiveOptions);
  let config: ResolvedConfig | undefined;

  const guard: Plugin = {
    name: "aurelia-aot:guard",
    enforce: "pre",
    // Vite calls both preview and development "serve". Preview consumes the last build,
    // not the current source, and must not require a compilation or a client environment.
    apply: (_config, env) => !env.isPreview,
    config(_userConfig, environment) {
      if (environment.command !== "build") {
        throw unsupported("Aurelia AOT currently accepts production builds only; Vite serve is unsupported.");
      }
    },
    configResolved(resolved) {
      assertSupportedConfig(resolved);
      config = resolved;
    },
    generateBundle() {
      const state = registry.for(this.environment);
      if (state.artifacts.size > 0 || state.sourceTransformDigests.size > 0) {
        checkCompilerPackages(this.getModuleIds(), effectiveOptions.compilerTarget);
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
      const session = await startBuildSession(registry, effectiveOptions, conventionAdmission, config, this.environment);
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
      rejectSsr(transformOptions?.ssr);
      const sourcePath = authoredSourcePath(id);
      if (sourcePath == null) {
        return null;
      }

      const state = registry.for(this.environment);
      const session = await requireBuildSession(state, sourcePath);
      if (session.transformSource == null) {
        return null;
      }

      let artifact: AotSourceTransformArtifact | null;
      try {
        artifact = await session.transformSource({ sourcePath, code });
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
    resolveId(source, _importer, resolveOptions) {
      rejectSsr(resolveOptions.ssr);
      const state = registry.for(this.environment);
      const claim = state.virtualClaims.get(source);
      if (claim == null) {
        return null;
      }
      return {
        id: resolvedVirtualId(source, claim.kind),
        moduleSideEffects: false,
      };
    },
    async load(id, loadOptions) {
      rejectSsr(loadOptions?.ssr);
      const specifier = specifierFromResolvedVirtualId(id);
      if (specifier == null) {
        return null;
      }

      const state = registry.for(this.environment);
      const claim = state.virtualClaims.get(specifier);
      if (claim == null || resolvedVirtualId(specifier, claim.kind) !== id) {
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
        artifact = await session.virtualModuleFor({ specifier });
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
        code: artifact.code,
        map: artifact.map,
      };
    },
  };

  const artifacts: Plugin = {
    name: "aurelia-aot:artifacts",
    enforce: "pre",
    async buildStart() {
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

      const session = await requireBuildSession(registry.for(this.environment), resolved.id);
      const disposition: AotTemplateDisposition = await session.templateDispositionFor?.({ sourcePath: resolved.id })
        ?? 'compiled';
      if (disposition === 'runtime') {
        if (effectiveOptions.compilerTarget !== 'post-rc2-preview' && effectiveOptions.conventions?.templateAssets) {
          throw unsupported(
            "The RC.2 JIT loader cannot process templateAssets during application fallback. Disable templateAssets or use the paired post-RC.2 preview.",
          );
        }
        if (effectiveOptions.compilationMode !== 'compatible') {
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
        return {
          id: resolved.id.slice(0, -'.html'.length) + '.$au.ts',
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
      let artifact;
      try {
        const session = await requireBuildSession(state, id);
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
      if (artifact.payload != null) {
        claimResourcePayload(state, artifact.payload);
      }
      recordTemplateArtifact(state, artifact, sourcePath, id);

      return {
        code: artifact.code,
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
        artifacts: state.artifacts.values(),
        graph,
        chunks,
        ...(frameworkLinks === undefined
          ? {}
          : { frameworkLinks }),
      });
      this.emitFile({
        type: "asset",
        fileName: options.receipt?.fileName ?? AOT_RECEIPT_FILE,
        source: `${JSON.stringify(receipt, null, 2)}\n`,
      });
      await options.receipt?.onReceipt?.(receipt);
    },
  };
}

interface AotViteEnvironment {
  readonly name: string;
  readonly config: {
    readonly consumer: "client" | "server";
    readonly build: {
      readonly sourcemap: boolean | "inline" | "hidden";
    };
  };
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
  const resolveTemplateAssets = createTemplateAssetResolver(options, (id, message) => state.assetWarnings.push({ id, message }));
  return state.sessionPromise = options.provider.openBuild({
    ...(resolveTemplateAssets == null ? {} : { resolveTemplateAssets }),
    root: resolved.root,
    ...(options.compilerTarget === undefined ? {} : { compilerTarget: options.compilerTarget }),
    mode: resolved.mode,
    environmentName: environment.name,
    sourcemap: environment.config.build.sourcemap,
    ...(options.nominatedEntry === undefined ? {} : { nominatedEntry: options.nominatedEntry }),
    runtimeConfiguration: options.runtimeConfiguration ?? "preserve",
    ...(options.compilationMode === undefined ? {} : { compilationMode: options.compilationMode }),
    conventionTransformAdmission: conventionAdmission,
    ...(options.frameworkLinks === undefined ? {} : { frameworkLinks: options.frameworkLinks }),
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

function assertSupportedConfig(config: ResolvedConfig): void {
  if (config.command !== "build") {
    throw unsupported("Aurelia AOT currently accepts production builds only; Vite serve is unsupported.");
  }
  if (config.build.watch != null) {
    throw unsupported("Aurelia AOT does not yet support Vite watch builds.");
  }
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
