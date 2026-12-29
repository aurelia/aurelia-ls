import path from 'node:path';

import ts from 'typescript';

import {
  hostPathExists,
  isHostPathWithin,
  readPackageManifest,
  sameHostPath,
  type BootPackageManifest,
} from '../boot/host-files.js';
import { stableKernelLocalHash } from '../kernel/handles.js';
import type { SemanticRuntimeProjectInputHost } from '../kernel/project-input.js';
import {
  createResolvedPackageInstance,
  projectModuleHostPathKey,
  type ResolvedPackageInstance,
} from './package-identity.js';
import {
  externalPackageRootForPath,
  packageNameForBareModuleSpecifier,
  ProjectPackageLocator,
} from './package-topology.js';

const SOURCE_EXTENSIONS_BY_DECLARATION_EXTENSION = new Map<string, readonly string[]>([
  ['.d.ts', ['.ts', '.tsx']],
  ['.d.mts', ['.mts']],
  ['.d.cts', ['.cts']],
]);

export const enum ProjectModuleResolutionKind {
  TypeScript = 'typescript',
  LinkedSource = 'linked-source',
  Unresolved = 'unresolved',
}

export const enum ProjectModuleResolutionOpeningKind {
  ManifestIdentityMismatch = 'manifest-identity-mismatch',
  MissingAdvertisedDeclaration = 'missing-advertised-declaration',
  AdvertisedDeclarationPresent = 'advertised-declaration-present',
  DeclarationSelectionUnavailable = 'declaration-selection-unavailable',
  PackageConfigUnavailable = 'package-config-unavailable',
  PackageConfigUnsupported = 'package-config-unsupported',
  DeclarationOutsideOutput = 'declaration-outside-output',
  SourceUnavailable = 'source-unavailable',
  SourceAmbiguous = 'source-ambiguous',
}

/** One exact linked-package declaration-to-source decision, independent from consumer admission policy. */
export class ResolvedProjectModuleSourceLink {
  readonly revision: string;

  constructor(
    readonly containingFile: string,
    readonly moduleSpecifier: string,
    readonly resolutionMode: ts.ResolutionMode | null,
    readonly packageInstance: ResolvedPackageInstance,
    readonly logicalPackageRoot: string,
    readonly physicalPackageRoot: string,
    readonly packageConfigPath: string,
    readonly logicalDeclarationPath: string,
    readonly physicalDeclarationPath: string,
    readonly logicalSourcePath: string,
    readonly physicalSourcePath: string,
  ) {
    this.revision = stableKernelLocalHash(JSON.stringify({
      containingFile: projectModuleHostPathKey(containingFile),
      moduleSpecifier,
      resolutionMode,
      packageInstanceKey: packageInstance.instanceKey,
      logicalPackageRoot: projectModuleHostPathKey(logicalPackageRoot),
      physicalPackageRoot: projectModuleHostPathKey(physicalPackageRoot),
      packageConfigPath: projectModuleHostPathKey(packageConfigPath),
      logicalDeclarationPath: projectModuleHostPathKey(logicalDeclarationPath),
      physicalDeclarationPath: projectModuleHostPathKey(physicalDeclarationPath),
      logicalSourcePath: projectModuleHostPathKey(logicalSourcePath),
      physicalSourcePath: projectModuleHostPathKey(physicalSourcePath),
    }));
  }
}

/** Typed reason an exact linked package could not yield one source counterpart. */
export class ProjectModuleResolutionOpening {
  constructor(
    readonly openingKind: ProjectModuleResolutionOpeningKind,
    readonly moduleSpecifier: string,
    readonly logicalPackageRoot: string,
    readonly physicalPackageRoot: string,
    readonly declarationPath: string | null,
    readonly sourceCandidates: readonly string[] = [],
  ) {}
}

/** One normalized TypeScript or linked-source module-resolution result. */
export class ProjectModuleResolution {
  constructor(
    readonly kind: ProjectModuleResolutionKind,
    readonly typescript: ts.ResolvedModuleWithFailedLookupLocations,
    readonly sourceLink: ResolvedProjectModuleSourceLink | null = null,
    readonly opening: ProjectModuleResolutionOpening | null = null,
  ) {}

  get resolvedModule(): ts.ResolvedModuleFull | undefined {
    return this.typescript.resolvedModule;
  }
}

/**
 * Importer-local package evidence, before TypeScript can redirect equal package IDs to one declaration.
 * Paths and dependency requests here are internal host inputs, not safe public display strings.
 */
export interface ProjectPackageEdge {
  readonly importer: string;
  readonly specifier: string;
  readonly mode: 'import' | 'require' | null;
  readonly importerManifest: string | null;
  /** One unambiguous declaration in the importing package, not the selected version. */
  readonly requested: string | null;
  readonly resolution: ProjectModuleResolutionKind;
  readonly opening: ProjectModuleResolutionOpeningKind | 'manifest-unavailable'
    | 'runtime-owner-mismatch' | 'runtime-unavailable' | null;
  readonly resolvedFile: string | null;
  /** Independent JS target in this package under the same conditions, not proof it ran. */
  readonly runtimeFile: string | null;
  /** JS entry before following links. The declaration's locator need not be its importer. */
  readonly logicalRuntimeFile: string | null;
  /** Logical root retained for provenance even when preserveSymlinks is off. */
  readonly locator: string | null;
  /** The package crosses a link, discounting the booted project's own locator alias. */
  readonly linked: boolean;
  /** Physical manifest of the verified package owner. */
  readonly manifest: string | null;
  readonly instance: ResolvedPackageInstance | null;
  readonly name: string | null;
  readonly version: string | null;
}

/** Decide after the ordinary resolution but before the independent JS lookup.
 * A declined edge supplies no evidence. The default callers always resolve both. */
export type ProjectPackageSelector = (owner: Pick<ProjectPackageEdge, 'specifier' | 'name' | 'requested'>) => boolean;

interface PackageOutputLayout {
  readonly configPath: string;
  readonly rootDir: string;
  readonly declarationDir: string;
}

interface MutablePackageOutputLayout {
  configPath: string;
  rootDir: string | null;
  declarationDir: string | null;
}

const enum PackageOutputLayoutReadKind {
  Available = 'available',
  Unavailable = 'unavailable',
  Unsupported = 'unsupported',
}

type PackageOutputLayoutReadResult =
  | { readonly kind: PackageOutputLayoutReadKind.Available; readonly layout: PackageOutputLayout }
  | { readonly kind: PackageOutputLayoutReadKind.Unavailable | PackageOutputLayoutReadKind.Unsupported };

interface KnownLinkedPackage {
  readonly packageInstance: ResolvedPackageInstance;
  readonly logicalPackageRoot: string;
  readonly physicalPackageRoot: string;
}

interface LinkedPackageResolutionContext {
  readonly packageName: string;
  readonly logicalPackageRoot: string;
  readonly physicalPackageRoot: string;
  readonly knownPackage: KnownLinkedPackage | null;
}

/**
 * Receipt-local project module-resolution authority shared by checker and evaluator implementations.
 *
 * Instances must not cross computation read scopes: their caches intentionally replay no host reads. Consumers create
 * one instance over their own captured project-input host and may compare deterministic source-link revisions.
 */
export class ProjectModuleResolver {
  private readonly moduleResolutionHost: ts.ModuleResolutionHost;
  private readonly moduleResolutionCaches = new Map<ts.CompilerOptions, ts.ModuleResolutionCache>();
  private readonly packageLocator: ProjectPackageLocator;
  private readonly resolutions = new Map<string, ProjectModuleResolution>();
  private readonly knownLinkedPackages = new Map<string, KnownLinkedPackage>();
  private readonly runtimeResolutionCaches = new Map<string, ts.ModuleResolutionCache>();
  private readonly implementationResolvers = new Map<ts.CompilerOptions, ProjectModuleResolver>();

  constructor(
    private readonly rootDir: string,
    private readonly compilerOptions: ts.CompilerOptions,
    private readonly inputHost: SemanticRuntimeProjectInputHost,
    private readonly sourceOptions?: (fileName: string) => ts.CompilerOptions,
  ) {
    this.moduleResolutionHost = projectModuleResolutionHost(rootDir, inputHost);
    // An unreadable manifest can rule out a package, never authorize
    // borrowing an ancestor's identity at the same specifier.
    this.packageLocator = new ProjectPackageLocator({ fileExists: file => hostPathExists(inputHost, file) });
  }

  getModuleResolutionCache(options = this.compilerOptions): ts.ModuleResolutionCache {
    let cache = this.moduleResolutionCaches.get(options);
    if (cache == null) {
      cache = ts.createModuleResolutionCache(this.rootDir, projectModuleHostPathKey, options);
      this.moduleResolutionCaches.set(options, cache);
    }
    return cache;
  }

  optionsForFile(fileName: string): ts.CompilerOptions {
    return this.sourceOptions?.(fileName) ?? this.compilerOptions;
  }

  /** Resolve physical dependencies while retaining the authored locator space inside this project root. */
  moduleIdentityPath(fileName: string): string {
    return this.moduleResolutionHost.realpath?.(fileName) ?? path.resolve(fileName);
  }

  getImpliedNodeFormatForFile(fileName: string): ts.ResolutionMode {
    const options = this.optionsForFile(fileName);
    return ts.getImpliedNodeFormatForFile(
      path.resolve(fileName),
      this.getModuleResolutionCache(options).getPackageJsonInfoCache(),
      this.moduleResolutionHost,
      options,
    );
  }

  resolveModuleName(
    moduleSpecifier: string,
    containingFile: string,
    redirectedReference?: ts.ResolvedProjectReference,
    resolutionMode?: ts.ResolutionMode,
  ): ProjectModuleResolution {
    const absoluteContainingFile = path.resolve(containingFile);
    const cacheKey = projectModuleResolutionCacheKey(
      absoluteContainingFile,
      moduleSpecifier,
      redirectedReference,
      resolutionMode,
    );
    const cached = this.resolutions.get(cacheKey);
    if (cached != null) {
      return cached;
    }
    const options = this.optionsForFile(absoluteContainingFile);
    const ordinary = ts.resolveModuleName(
      moduleSpecifier,
      absoluteContainingFile,
      options,
      this.moduleResolutionHost,
      this.getModuleResolutionCache(options),
      redirectedReference,
      resolutionMode,
    );
    const resolution = ordinary.resolvedModule != null
      ? new ProjectModuleResolution(ProjectModuleResolutionKind.TypeScript, ordinary)
      : this.resolveLinkedPackageSource(
          ordinary,
          moduleSpecifier,
          absoluteContainingFile,
          redirectedReference,
          resolutionMode,
        );
    this.resolutions.set(cacheKey, resolution);
    return resolution;
  }

  /**
   * Recover the package behind this specific import, not the declaration chosen after checker package merging.
   * A paths mapping can select a declaration without a TypeScript packageId. Only its actual owning manifest
   * can supply a version; do not retry an unrelated node_modules package from the workspace root. Where
   * conditions positively select a different JS owner, the edge retains the declaration owner and the
   * contradiction. Its instance alone cannot speak for this import.
   */
  resolveImportPackageEdge(specifier: ts.StringLiteralLike): ProjectPackageEdge;
  resolveImportPackageEdge(specifier: ts.StringLiteralLike, select: ProjectPackageSelector | undefined): ProjectPackageEdge | null;
  resolveImportPackageEdge(specifier: ts.StringLiteralLike, select?: ProjectPackageSelector): ProjectPackageEdge | null {
    const source = specifier.getSourceFile();
    const importer = path.resolve(this.rootDir, source.fileName);
    const options = this.optionsForFile(importer);
    // A standalone tooling parse (e.g. vite.config.ts outside tsconfig) may have no Program-supplied format.
    // Supply that context without mutating the caller's tree or overriding an explicit require/import mode.
    const impliedNodeFormat = source.impliedNodeFormat ?? this.getImpliedNodeFormatForFile(importer);
    const modeSource = impliedNodeFormat === source.impliedNodeFormat ? source
      : Object.create(source, { impliedNodeFormat: { value: impliedNodeFormat } }) as ts.SourceFile;
    return this.resolvePackageEdge(
      importer,
      specifier.text,
      ts.getModeForUsageLocation(modeSource, specifier, options),
      select,
    );
  }

  /**
   * Probe a dependency of the selected implementation, not another import in the user's program.
   * Consumer paths/baseUrl can describe the checker surface but cannot rewrite a shipped JS import.
   * Keep source builds on their own TS lane and never grant this probe evaluator admission.
   */
  resolveImplementationPackageEdge(
    containingFile: string,
    specifier: string,
    inheritedMode?: ts.ResolutionMode,
    dedupeRoot?: string,
  ): ProjectPackageEdge {
    const importer = path.resolve(this.rootDir, containingFile);
    const javascript = runtimeJavaScriptExtensions.has(path.extname(importer).toLowerCase());
    if (dedupeRoot == null && !javascript && !isDeclarationFilePath(importer)) {
      return this.resolvePackageEdge(importer, specifier, inheritedMode ?? this.getImpliedNodeFormatForFile(importer));
    }

    const resolver = this.implementationResolver(this.optionsForFile(importer));
    // A dedupe contrast replays a known usage mode when supplied. If absent, the importer's
    // .mjs/.cjs format still applies, not the format of the synthetic root lookup.
    const mode = javascript && (dedupeRoot == null || inheritedMode == null)
      ? resolver.getImpliedNodeFormatForFile(importer) ?? inheritedMode : inheritedMode;
    const anchor = dedupeRoot == null ? importer : path.join(dedupeRoot, 'package.json');
    const edge = resolver.resolvePackageEdge(anchor, specifier, mode);
    return javascript && edge.instance != null && edge.runtimeFile == null && edge.opening == null
      ? { ...edge, opening: 'runtime-unavailable' }
      : edge;
  }

  private implementationResolver(options: ts.CompilerOptions): ProjectModuleResolver {
    let resolver = this.implementationResolvers.get(options);
    if (resolver == null) {
      const bundler = options.moduleResolution === ts.ModuleResolutionKind.Bundler;
      resolver = new ProjectModuleResolver(this.rootDir, {
        allowJs: true,
        module: bundler ? ts.ModuleKind.ESNext : ts.ModuleKind.NodeNext,
        moduleResolution: bundler ? ts.ModuleResolutionKind.Bundler : ts.ModuleResolutionKind.NodeNext,
        customConditions: options.customConditions,
        preserveSymlinks: options.preserveSymlinks,
      }, this.inputHost);
      this.implementationResolvers.set(options, resolver);
    }
    return resolver;
  }

  /** Contrast a TS remap with bare JS at the same importer and under the same conditions. */
  disagreesWithBareImport(
    edge: Pick<ProjectPackageEdge, 'importer' | 'specifier' | 'mode' | 'runtimeFile'>,
  ): boolean {
    const options = this.optionsForFile(edge.importer);
    if (!options.paths && !options.baseUrl) return false;
    const mode = edge.mode === 'require' ? ts.ModuleKind.CommonJS : edge.mode === 'import' ? ts.ModuleKind.ESNext : undefined;
    const bare = this.implementationResolver(options).runtimeCandidate(edge.specifier, edge.importer, mode);
    if (!bare || !edge.runtimeFile) return !!bare || !!edge.runtimeFile;
    if (this.contradictsImportTarget(bare, edge.specifier, mode)) return true;
    const identity = (file: string) => options.preserveSymlinks ? file : this.inputHost.realpath(file);
    return !sameHostPath(identity(bare.resolvedFileName), identity(edge.runtimeFile));
  }

  /**
   * Recover the owner of the actual selection, without a second module lookup. A linked-source
   * proof already has its owner; a native selection has one locator, even when TS followed
   * the link. A disagreeing manifest is not permission to retry at another root.
   */
  packageSelection(
    resolution: ProjectModuleResolution,
    importer: string,
  ): Pick<ProjectPackageEdge, 'locator' | 'linked' | 'instance'> {
    const resolved = resolution.resolvedModule;
    if (resolution.sourceLink != null) {
      return { locator: resolution.sourceLink.logicalPackageRoot, linked: true, instance: resolution.sourceLink.packageInstance };
    }
    const locator = resolution.opening?.logicalPackageRoot
      ?? (resolved == null ? null : this.packageRootForFile(resolvedModuleLocatorPath(resolved)));
    if (locator == null) return { locator, linked: false, instance: null };
    const physicalRoot = path.resolve(this.inputHost.realpath(locator));
    // Opening a project through a junction must not turn every ordinary install below it into a linked build.
    const linked = !sameHostPath(locator, physicalRoot) && !sameHostPath(locator, this.moduleIdentityPath(locator));
    const instance = resolved == null ? null
      : this.selectedPackageInstance(resolved, locator, physicalRoot, this.optionsForFile(importer));
    return { locator, linked, instance };
  }

  isBarePackageLocator(importer: string, specifier: string, locator: string): boolean {
    const root = this.packageLocator.findBarePackageRoot(importer, specifier);
    return root != null && sameHostPath(root, locator);
  }

  /**
   * TS can select index.js for a "types": "./index.d.ts" condition even if there is no
   * declaration on disk. A second TS lookup with declarations hidden repeats that choice.
   * An explicit different ES target vetoes that witness; it does not select a replacement.
   * Do not reinterpret local TS mappings or guess what custom conditions will do.
   */
  contradictsImportTarget(candidate: ts.ResolvedModuleFull, specifier: string, mode: ts.ResolutionMode): boolean {
    if (mode !== ts.ModuleKind.ESNext || !candidate.isExternalLibraryImport || !isRuntimeJavaScriptResolution(candidate)) {
      return false;
    }
    const entry = resolvedModuleLocatorPath(candidate);
    const locator = externalPackageRootForPath(entry);
    if (locator == null) return false;
    const manifest = readPackageManifest(this.inputHost, this.inputHost.realpath(locator));
    const target = manifest && simplePackageImportTarget(manifest, specifier);
    return !!target?.startsWith('./') && /\.[cm]?js$/u.test(target) && !sameHostPath(path.resolve(locator, target), entry);
  }

  /** Resolve from this importer, including non-syntax probes such as a package's own dependencies. */
  resolvePackageEdge(containingFile: string, specifier: string, resolutionMode: ts.ResolutionMode): ProjectPackageEdge;
  resolvePackageEdge(
    containingFile: string, specifier: string, resolutionMode: ts.ResolutionMode, select: ProjectPackageSelector | undefined,
  ): ProjectPackageEdge | null;
  resolvePackageEdge(
    containingFile: string, specifier: string, resolutionMode: ts.ResolutionMode, select?: ProjectPackageSelector,
  ): ProjectPackageEdge | null {
    const importer = path.resolve(this.rootDir, containingFile);
    const importerRoot = this.packageRootForFile(importer);
    const request = importerRoot == null ? null : readPackageManifest(this.inputHost, importerRoot);
    const resolution = this.resolveModuleName(specifier, importer, undefined, resolutionMode);
    const resolved = resolution.resolvedModule;
    const options = this.optionsForFile(importer);
    const { locator, linked, instance } = this.packageSelection(resolution, importer);
    const requested = declaredPackageRequest(request, specifier);
    if (select && !select({ specifier, name: instance?.name ?? null, requested })) return null;
    const candidate = instance == null ? null : this.runtimeCandidate(specifier, importer, resolutionMode);
    const runtimeMismatch = candidate != null && instance != null && !this.matchesPackage(candidate, instance, options);
    const runtime = candidate != null && !runtimeMismatch && !this.contradictsImportTarget(candidate, specifier, resolutionMode)
      ? candidate : null;
    return {
      importer,
      specifier,
      mode: resolutionMode === ts.ModuleKind.CommonJS ? 'require'
        : resolutionMode === ts.ModuleKind.ESNext ? 'import' : null,
      importerManifest: importerRoot != null && request != null ? path.join(importerRoot, 'package.json') : null,
      requested,
      resolution: resolution.kind,
      opening: resolved == null ? resolution.opening?.openingKind ?? null
        : locator == null ? 'manifest-unavailable'
        : instance == null ? ProjectModuleResolutionOpeningKind.ManifestIdentityMismatch
        : runtimeMismatch ? 'runtime-owner-mismatch'
        : candidate && !runtime ? 'runtime-unavailable' : null,
      resolvedFile: resolved == null ? null : path.resolve(resolved.resolvedFileName),
      runtimeFile: runtime == null ? null : path.resolve(runtime.resolvedFileName),
      logicalRuntimeFile: runtime == null ? null : resolvedModuleLocatorPath(runtime),
      locator,
      linked,
      manifest: instance == null ? null : path.join(instance.physicalRootDir, 'package.json'),
      instance,
      name: instance?.name ?? null,
      version: instance?.version ?? null,
    };
  }

  private matchesPackage(
    candidate: ts.ResolvedModuleFull,
    instance: ResolvedPackageInstance,
    options: ts.CompilerOptions,
  ): boolean {
    const root = this.packageRootForFile(resolvedModuleLocatorPath(candidate));
    if (root == null) return false;
    const physicalRoot = path.resolve(this.inputHost.realpath(root));
    return this.selectedPackageInstance(candidate, root, physicalRoot, options)?.instanceKey === instance.instanceKey;
  }

  private packageRootForFile(fileName: string): string | null {
    const external = externalPackageRootForPath(fileName);
    if (external != null) {
      // Never let a manifest-less dependency borrow the enclosing application or scope directory's identity.
      return this.inputHost.fileExists(path.join(external, 'package.json')) ? path.resolve(external) : null;
    }
    let root = path.dirname(path.resolve(fileName));
    while (true) {
      if (hostPathExists(this.inputHost, path.join(root, 'package.json'))) return root;
      const parent = path.dirname(root);
      if (parent === root || projectModuleHostPathKey(root) === projectModuleHostPathKey(this.rootDir)) return null;
      root = parent;
    }
  }

  private selectedPackageInstance(
    resolved: ts.ResolvedModuleFull,
    root: string,
    physicalRoot: string,
    options: ts.CompilerOptions,
  ): ResolvedPackageInstance | null {
    if (!isHostPathWithin(this.inputHost.realpath(resolved.resolvedFileName), physicalRoot)) return null;
    const manifest = readPackageManifest(this.inputHost, root);
    if (typeof manifest?.name !== 'string'
      || !sameLinkedPackageManifestIdentity(manifest, readPackageManifest(this.inputHost, physicalRoot), manifest.name)) {
      return null;
    }
    return createResolvedPackageInstance(manifest, resolved.packageId ?? null, physicalRoot, root, options.preserveSymlinks === true);
  }

  /**
   * Resolve the condition-selected JavaScript package target independently from the declaration/source lane.
   *
   * Declaration files under the already-selected package instance are hidden only for this second resolution. A
   * separate cache prevents TypeScript from replaying the declaration result from the ordinary resolution.
   */
  resolvePackageRuntimeModuleName(
    moduleSpecifier: string,
    containingFile: string,
    instance: ResolvedPackageInstance,
    locator: string | null,
    resolutionMode?: ts.ResolutionMode,
  ): ts.ResolvedModuleFull | null {
    const roots = [instance.physicalRootDir];
    if (locator != null && !sameHostPath(locator, instance.physicalRootDir)) roots.push(locator);
    const resolved = this.runtimeCandidate(moduleSpecifier, containingFile, resolutionMode, roots);
    return resolved != null && this.matchesPackage(resolved, instance, this.optionsForFile(containingFile))
      && !this.contradictsImportTarget(resolved, moduleSpecifier, resolutionMode) ? resolved : null;
  }

  /**
   * Only the evidence probe hides declarations everywhere: TS searches all ancestor declarations before
   * trying the nearest JS. A hoisted declaration must not obscure a nested JS candidate (or its disagreement).
   * Evaluator admission keeps its existing narrower declaration suppression and root confinement.
   */
  private runtimeCandidate(
    moduleSpecifier: string,
    containingFile: string,
    resolutionMode: ts.ResolutionMode,
    hideDeclarationsUnder?: readonly string[],
  ): ts.ResolvedModuleFull | null {
    const options = this.optionsForFile(containingFile);
    const cacheKey = JSON.stringify([
      options.configFilePath ?? null,
      hideDeclarationsUnder?.map(projectModuleHostPathKey).sort() ?? null,
      // TS can replay an ancestor JS fallback while still searching for preferred declarations. Keep
      // evidence local to the importing directory, even when both importers share one compiler config.
      hideDeclarationsUnder == null ? projectModuleHostPathKey(path.dirname(containingFile)) : null,
      resolutionMode ?? null,
    ]);
    let cache = this.runtimeResolutionCaches.get(cacheKey);
    if (cache == null) {
      cache = ts.createModuleResolutionCache(
        this.rootDir,
        projectModuleHostPathKey,
        options,
      );
      this.runtimeResolutionCaches.set(cacheKey, cache);
    }
    const host: ts.ModuleResolutionHost = {
      ...this.moduleResolutionHost,
      fileExists: (fileName) =>
        !(isDeclarationFilePath(fileName)
          && (hideDeclarationsUnder == null || hideDeclarationsUnder.some((root) => isHostPathWithin(fileName, root))))
        && this.moduleResolutionHost.fileExists(fileName),
    };
    const resolved = ts.resolveModuleName(
      moduleSpecifier,
      path.resolve(containingFile),
      options,
      host,
      cache,
      undefined,
      resolutionMode,
    ).resolvedModule;
    return resolved != null && isRuntimeJavaScriptResolution(resolved) ? resolved : null;
  }

  readSourceLinks(): readonly ResolvedProjectModuleSourceLink[] {
    return [...this.resolutions.values()]
      .flatMap((resolution) => resolution.sourceLink == null ? [] : [resolution.sourceLink]);
  }

  readOpenings(): readonly ProjectModuleResolutionOpening[] {
    return [...this.resolutions.values()]
      .flatMap((resolution) => resolution.opening == null ? [] : [resolution.opening]);
  }

  private resolveLinkedPackageSource(
    ordinary: ts.ResolvedModuleWithFailedLookupLocations,
    moduleSpecifier: string,
    containingFile: string,
    redirectedReference: ts.ResolvedProjectReference | undefined,
    resolutionMode: ts.ResolutionMode | undefined,
  ): ProjectModuleResolution {
    const options = this.optionsForFile(containingFile);
    const context = this.linkedPackageResolutionContext(moduleSpecifier, containingFile);
    if (context == null) {
      return new ProjectModuleResolution(ProjectModuleResolutionKind.Unresolved, ordinary);
    }
    const {
      packageName,
      logicalPackageRoot,
      physicalPackageRoot,
      knownPackage,
    } = context;
    const resolutionContainingFile = knownPackage != null
      && options.preserveSymlinks !== true
      ? canonicalPhysicalModulePath(this.inputHost, containingFile)
      : containingFile;
    if (
      knownPackage == null
      && (
        projectModuleHostPathKey(logicalPackageRoot) === projectModuleHostPathKey(physicalPackageRoot)
        || externalPackageRootForPath(physicalPackageRoot) != null
      )
    ) {
      return new ProjectModuleResolution(ProjectModuleResolutionKind.Unresolved, ordinary);
    }
    const logicalManifest = readPackageManifest(this.inputHost, logicalPackageRoot);
    const physicalManifest = readPackageManifest(this.inputHost, physicalPackageRoot);
    if (!sameLinkedPackageManifestIdentity(logicalManifest, physicalManifest, packageName)) {
      return unresolvedProjectModuleResolution(
        ordinary,
        ProjectModuleResolutionOpeningKind.ManifestIdentityMismatch,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
      );
    }
    const advertisedTargets = moduleSpecifier.startsWith('#')
      ? advertisedPackageImportDeclarationTargets(logicalManifest!, moduleSpecifier)
      : advertisedDeclarationTargets(
          logicalManifest!,
          packageSubpathForSpecifier(moduleSpecifier, packageName),
        );
    if (advertisedTargets.length === 0) {
      return unresolvedProjectModuleResolution(
        ordinary,
        ProjectModuleResolutionOpeningKind.MissingAdvertisedDeclaration,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
      );
    }
    const declarationTargets = advertisedTargets
      .map((target) => linkedDeclarationTarget(logicalPackageRoot, physicalPackageRoot, target))
      .filter((target): target is NonNullable<typeof target> => target != null);
    if (declarationTargets.length === 0) {
      return unresolvedProjectModuleResolution(
        ordinary,
        ProjectModuleResolutionOpeningKind.DeclarationSelectionUnavailable,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
      );
    }
    const syntheticHost = linkedDeclarationSelectionHost(
      this.moduleResolutionHost,
      declarationTargets,
    );
    const selected = ts.resolveModuleName(
      moduleSpecifier,
      resolutionContainingFile,
      options,
      syntheticHost,
      undefined,
      redirectedReference,
      resolutionMode,
    ).resolvedModule;
    const selectedTarget = selected == null
      ? null
      : declarationTargetForResolvedModule(declarationTargets, selected);
    if (selected == null || selectedTarget == null) {
      return unresolvedProjectModuleResolution(
        ordinary,
        ProjectModuleResolutionOpeningKind.DeclarationSelectionUnavailable,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
      );
    }
    // Synthetic resolution is evidence of a missing build only when both
    // declaration locators are vacant, not when an output is the wrong kind.
    if (hostPathExists(this.inputHost, selectedTarget.logicalPath)
      || hostPathExists(this.inputHost, selectedTarget.physicalPath)) {
      return unresolvedProjectModuleResolution(
        ordinary,
        ProjectModuleResolutionOpeningKind.AdvertisedDeclarationPresent,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
        selectedTarget.physicalPath,
      );
    }
    const layoutRead = readPackageOutputLayout(this.inputHost, physicalPackageRoot);
    if (layoutRead.kind !== PackageOutputLayoutReadKind.Available) {
      return unresolvedProjectModuleResolution(
        ordinary,
        layoutRead.kind === PackageOutputLayoutReadKind.Unsupported
          ? ProjectModuleResolutionOpeningKind.PackageConfigUnsupported
          : ProjectModuleResolutionOpeningKind.PackageConfigUnavailable,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
        selectedTarget.physicalPath,
      );
    }
    const layout = layoutRead.layout;
    if (!isHostPathWithin(selectedTarget.physicalPath, layout.declarationDir)) {
      return unresolvedProjectModuleResolution(
        ordinary,
        ProjectModuleResolutionOpeningKind.DeclarationOutsideOutput,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
        selectedTarget.physicalPath,
      );
    }
    const sourceCandidates = sourceCandidatesForDeclaration(
      layout,
      selectedTarget.physicalPath,
    );
    if (sourceCandidates == null) {
      return unresolvedProjectModuleResolution(
        ordinary,
        ProjectModuleResolutionOpeningKind.PackageConfigUnsupported,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
        selectedTarget.physicalPath,
      );
    }
    const existingSourceCandidates = sourceCandidates
      .filter((candidate) => this.inputHost.fileExists(candidate))
      .map((candidate) => path.resolve(this.inputHost.realpath(candidate)))
      .sort((left, right) => projectModuleHostPathKey(left).localeCompare(projectModuleHostPathKey(right)));
    if (existingSourceCandidates.length !== 1) {
      return unresolvedProjectModuleResolution(
        ordinary,
        existingSourceCandidates.length === 0
          ? ProjectModuleResolutionOpeningKind.SourceUnavailable
          : ProjectModuleResolutionOpeningKind.SourceAmbiguous,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
        selectedTarget.physicalPath,
        existingSourceCandidates,
      );
    }
    const physicalSourcePath = existingSourceCandidates[0]!;
    if (
      !isHostPathWithin(physicalSourcePath, physicalPackageRoot)
      || !isHostPathWithin(physicalSourcePath, layout.rootDir)
    ) {
      return unresolvedProjectModuleResolution(
        ordinary,
        ProjectModuleResolutionOpeningKind.SourceUnavailable,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
        selectedTarget.physicalPath,
        existingSourceCandidates,
      );
    }
    const logicalSourcePath = path.resolve(
      logicalPackageRoot,
      path.relative(physicalPackageRoot, physicalSourcePath),
    );
    const packageInstance = createResolvedPackageInstance(
      physicalManifest,
      selected.packageId ?? null,
      physicalPackageRoot,
      logicalPackageRoot,
      options.preserveSymlinks === true,
    );
    if (
      packageInstance == null
      || (
        knownPackage != null
        && packageInstance.instanceKey !== knownPackage.packageInstance.instanceKey
      )
    ) {
      return unresolvedProjectModuleResolution(
        ordinary,
        ProjectModuleResolutionOpeningKind.ManifestIdentityMismatch,
        moduleSpecifier,
        logicalPackageRoot,
        physicalPackageRoot,
        selectedTarget.physicalPath,
      );
    }
    const sourceLink = new ResolvedProjectModuleSourceLink(
      resolutionContainingFile,
      moduleSpecifier,
      resolutionMode ?? null,
      packageInstance,
      logicalPackageRoot,
      physicalPackageRoot,
      layout.configPath,
      selectedTarget.logicalPath,
      selectedTarget.physicalPath,
      logicalSourcePath,
      physicalSourcePath,
    );
    this.registerKnownLinkedPackage(sourceLink, options.preserveSymlinks === true);
    const resolvedFileName = options.preserveSymlinks === true
      ? logicalSourcePath
      : physicalSourcePath;
    const resolvedModule: ts.ResolvedModuleFull = {
      ...selected,
      resolvedFileName,
      extension: sourceModuleExtension(physicalSourcePath),
    };
    return new ProjectModuleResolution(
      ProjectModuleResolutionKind.LinkedSource,
      { ...ordinary, resolvedModule },
      sourceLink,
    );
  }

  private linkedPackageResolutionContext(
    moduleSpecifier: string,
    containingFile: string,
  ): LinkedPackageResolutionContext | null {
    // Only imports and self-references can use the containing package.
    // Avoid acquiring the importer's physical ancestry for unrelated misses.
    // A possible self name is not an owner: nesting and ties still require
    // selection across every known link before testing the actual winner.
    const addresses = (link: KnownLinkedPackage) => moduleSpecifier.startsWith('#')
      || moduleSpecifier === link.packageInstance.name
      || moduleSpecifier.startsWith(link.packageInstance.name + '/');
    let knownPackage: KnownLinkedPackage | null = null;
    for (const link of this.knownLinkedPackages.values()) {
      if (!addresses(link)) continue;
      knownPackage = this.knownLinkedPackageContaining(containingFile);
      break;
    }
    if (knownPackage && addresses(knownPackage)) {
      return {
        packageName: knownPackage.packageInstance.name,
        logicalPackageRoot: knownPackage.logicalPackageRoot,
        physicalPackageRoot: knownPackage.physicalPackageRoot,
        knownPackage,
      };
    }
    const packageName = packageNameForBareModuleSpecifier(moduleSpecifier);
    const logicalPackageRoot = packageName == null
      ? null
      : this.packageLocator.findBarePackageRoot(containingFile, moduleSpecifier);
    if (packageName == null || logicalPackageRoot == null) {
      return null;
    }
    return {
      packageName,
      logicalPackageRoot,
      physicalPackageRoot: path.resolve(this.inputHost.realpath(logicalPackageRoot)),
      knownPackage: null,
    };
  }

  private knownLinkedPackageContaining(containingFile: string): KnownLinkedPackage | null {
    if (this.knownLinkedPackages.size === 0) {
      return null;
    }
    const absoluteContainingFile = path.resolve(containingFile);
    const packageIdentityContainingFile = this.optionsForFile(absoluteContainingFile).preserveSymlinks === true
      ? absoluteContainingFile
      : canonicalPhysicalModulePath(this.inputHost, absoluteContainingFile);
    const nestedPackageRoot = externalPackageRootForPath(packageIdentityContainingFile);
    const candidates = [...this.knownLinkedPackages.values()]
      .map((candidate) => ({
        candidate,
        matchingRoot: [candidate.logicalPackageRoot, candidate.physicalPackageRoot]
          .filter((root) => isHostPathWithin(packageIdentityContainingFile, root))
          .sort((left, right) => right.length - left.length)[0] ?? null,
      }))
      .filter((entry): entry is typeof entry & { readonly matchingRoot: string } =>
        entry.matchingRoot != null
        && (
          nestedPackageRoot == null
          || projectModuleHostPathKey(nestedPackageRoot) === projectModuleHostPathKey(entry.matchingRoot)
        )
      )
      .sort((left, right) =>
        right.matchingRoot.length - left.matchingRoot.length
        || left.candidate.packageInstance.instanceKey.localeCompare(right.candidate.packageInstance.instanceKey)
      );
    const selected = candidates[0] ?? null;
    if (
      selected == null
      || (
        candidates[1] != null
        && candidates[1].matchingRoot.length === selected.matchingRoot.length
        && candidates[1].candidate.packageInstance.instanceKey
          !== selected.candidate.packageInstance.instanceKey
      )
    ) {
      return null;
    }
    return selected.candidate;
  }

  private registerKnownLinkedPackage(sourceLink: ResolvedProjectModuleSourceLink, preserveLogicalIdentity: boolean): void {
    const knownPackage = {
      packageInstance: sourceLink.packageInstance,
      logicalPackageRoot: preserveLogicalIdentity
        ? sourceLink.logicalPackageRoot
        : sourceLink.physicalPackageRoot,
      physicalPackageRoot: sourceLink.physicalPackageRoot,
    };
    const existing = this.knownLinkedPackages.get(sourceLink.packageInstance.instanceKey);
    if (
      existing != null
      && projectModuleHostPathKey(existing.logicalPackageRoot)
        === projectModuleHostPathKey(knownPackage.logicalPackageRoot)
      && projectModuleHostPathKey(existing.physicalPackageRoot)
        === projectModuleHostPathKey(knownPackage.physicalPackageRoot)
    ) {
      return;
    }
    this.knownLinkedPackages.set(sourceLink.packageInstance.instanceKey, knownPackage);
    // A self export or #imports request may have been probed before its owning link was established. Those fail closed,
    // but must not remain order-dependent after this receipt gains exact owner evidence.
    for (const [cacheKey, resolution] of this.resolutions) {
      if (resolution.kind === ProjectModuleResolutionKind.Unresolved) {
        this.resolutions.delete(cacheKey);
      }
    }
  }
}

function declaredPackageRequest(manifest: BootPackageManifest | null, specifier: string): string | null {
  const name = packageNameForBareModuleSpecifier(specifier);
  if (name == null || manifest == null) return null;
  const requests = new Set<string>();
  for (const section of [manifest.dependencies, manifest.devDependencies, manifest.peerDependencies, manifest.optionalDependencies]) {
    if (section == null || typeof section !== 'object' || Array.isArray(section) || !Object.hasOwn(section, name)) continue;
    const value = (section as Record<string, unknown>)[name];
    if (typeof value === 'string' && value.length > 0) requests.add(value);
  }
  return requests.size === 1 ? [...requests][0]! : null;
}

function canonicalPhysicalModulePath(
  inputHost: SemanticRuntimeProjectInputHost,
  fileName: string,
): string {
  const absolute = path.resolve(fileName);
  const direct = path.resolve(inputHost.realpath(absolute));
  if (projectModuleHostPathKey(direct) !== projectModuleHostPathKey(absolute)) {
    return direct;
  }
  const suffix = [path.basename(absolute)];
  let ancestor = path.dirname(absolute);
  while (ancestor !== path.dirname(ancestor)) {
    if (inputHost.directoryExists(ancestor)) {
      return path.resolve(inputHost.realpath(ancestor), ...suffix);
    }
    suffix.unshift(path.basename(ancestor));
    ancestor = path.dirname(ancestor);
  }
  return direct;
}

function projectModuleResolutionHost(
  rootDir: string,
  inputHost: SemanticRuntimeProjectInputHost,
): ts.ModuleResolutionHost {
  const logicalRootDir = path.resolve(rootDir);
  const physicalRootDir = path.resolve(inputHost.realpath(logicalRootDir));
  return {
    fileExists: (fileName) => inputHost.fileExists(fileName),
    readFile: (fileName) => inputHost.readFile(fileName),
    directoryExists: (directoryName) => inputHost.directoryExists(directoryName),
    getCurrentDirectory: () => rootDir,
    getDirectories: (directoryName) => inputHost.readDirectory(directoryName)
      .map((entry) => path.join(directoryName, entry))
      .filter((entry) => inputHost.directoryExists(entry)),
    realpath: (fileName) => {
      const physicalFileName = path.resolve(inputHost.realpath(fileName));
      return isHostPathWithin(physicalFileName, physicalRootDir)
        ? path.resolve(logicalRootDir, path.relative(physicalRootDir, physicalFileName))
        : physicalFileName;
    },
  };
}

function projectModuleResolutionCacheKey(
  containingFile: string,
  moduleSpecifier: string,
  redirectedReference: ts.ResolvedProjectReference | undefined,
  resolutionMode: ts.ResolutionMode | undefined,
): string {
  return JSON.stringify([
    projectModuleHostPathKey(containingFile),
    moduleSpecifier,
    resolutionMode ?? null,
    redirectedReference?.sourceFile.fileName == null
      ? null
      : projectModuleHostPathKey(redirectedReference.sourceFile.fileName),
  ]);
}

export function isDeclarationFilePath(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts');
}

function isRuntimeJavaScriptResolution(resolved: ts.ResolvedModuleFull): boolean {
  return runtimeJavaScriptExtensions.has(resolved.extension);
}

const runtimeJavaScriptExtensions = new Set<string>([
  ts.Extension.Js,
  ts.Extension.Jsx,
  ts.Extension.Mjs,
  ts.Extension.Cjs,
]);

function sameLinkedPackageManifestIdentity(
  logical: BootPackageManifest | null,
  physical: BootPackageManifest | null,
  expectedName: string,
): boolean {
  const logicalName = typeof logical?.name === 'string' ? logical.name : null;
  const physicalName = typeof physical?.name === 'string' ? physical.name : null;
  const logicalVersion = typeof logical?.version === 'string' ? logical.version : null;
  const physicalVersion = typeof physical?.version === 'string' ? physical.version : null;
  return logicalName === expectedName
    && physicalName === expectedName
    && logicalVersion === physicalVersion;
}

function packageSubpathForSpecifier(moduleSpecifier: string, packageName: string): string {
  return moduleSpecifier === packageName ? '.' : `.${moduleSpecifier.slice(packageName.length)}`;
}

/** The selected package's unambiguous ES target. Parse the subpath from the
 * requested spelling, not the length of a possibly different manifest name.
 * The caller still owns alias policy. TS can substitute index.js even for
 * a "types": "./index.d.ts" target, so lookup alone isn't proof. */
export function simplePackageImportTarget(manifest: BootPackageManifest, specifier: string): string | null {
  const requested = packageNameForBareModuleSpecifier(specifier);
  if (!requested || typeof manifest.name !== 'string') return null;
  let entry = packageExportsEntry(manifest.exports, packageSubpathForSpecifier(specifier, requested));
  while (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    const branch = Object.entries(entry).find(([condition]) => condition !== 'types' && condition !== 'require');
    if (branch == null || (branch[0] !== 'import' && branch[0] !== 'default')) return null;
    entry = branch[1];
  }
  return typeof entry === 'string' ? entry : null;
}

function advertisedDeclarationTargets(
  manifest: BootPackageManifest,
  packageSubpath: string,
): readonly string[] {
  const targets: string[] = [];
  const exportsEntry = packageExportsEntry(manifest.exports, packageSubpath);
  collectAdvertisedDeclarationTargets(exportsEntry, false, targets);
  if (packageSubpath === '.') {
    addPackageTypesTarget(targets, manifest.types);
    addPackageTypesTarget(targets, manifest.typings);
  }
  return [...new Set(targets)];
}

function advertisedPackageImportDeclarationTargets(
  manifest: BootPackageManifest,
  moduleSpecifier: string,
): readonly string[] {
  const targets: string[] = [];
  collectAdvertisedDeclarationTargets(
    packageImportsEntry(manifest.imports, moduleSpecifier),
    false,
    targets,
  );
  return [...new Set(targets)];
}

function packageExportsEntry(exportsValue: unknown, packageSubpath: string): unknown {
  if (exportsValue == null || typeof exportsValue !== 'object' || Array.isArray(exportsValue)) {
    return packageSubpath === '.' ? exportsValue : null;
  }
  const exportsRecord = exportsValue as Record<string, unknown>;
  const entries = Object.entries(exportsRecord);
  const hasSubpaths = entries.some(([key]) => key.startsWith('.'));
  if (!hasSubpaths) {
    return packageSubpath === '.' ? exportsValue : null;
  }
  const exact = exportsRecord[packageSubpath];
  if (exact !== undefined) {
    return exact;
  }
  const wildcard = entries
    .filter(([key]) => key.includes('*'))
    .map(([key, value]) => ({ key, value, match: matchPackageSubpathPattern(key, packageSubpath) }))
    .filter((entry): entry is typeof entry & { readonly match: string } => entry.match != null)
    .sort((left, right) => comparePackagePatternKeys(left.key, right.key))[0];
  return wildcard == null ? null : substitutePackageTargetPattern(wildcard.value, wildcard.match);
}

function packageImportsEntry(importsValue: unknown, moduleSpecifier: string): unknown {
  if (importsValue == null || typeof importsValue !== 'object' || Array.isArray(importsValue)) {
    return null;
  }
  const importsRecord = importsValue as Record<string, unknown>;
  const exact = importsRecord[moduleSpecifier];
  if (exact !== undefined) {
    return exact;
  }
  const wildcard = Object.entries(importsRecord)
    .filter(([key]) => key.startsWith('#') && key.includes('*'))
    .map(([key, value]) => ({ key, value, match: matchPackageSubpathPattern(key, moduleSpecifier) }))
    .filter((entry): entry is typeof entry & { readonly match: string } => entry.match != null)
    .sort((left, right) => comparePackagePatternKeys(left.key, right.key))[0];
  return wildcard == null ? null : substitutePackageTargetPattern(wildcard.value, wildcard.match);
}

/** Match TypeScript/Node package-export pattern precedence without depending on a private TypeScript helper. */
function comparePackagePatternKeys(left: string, right: string): number {
  const leftStar = left.indexOf('*');
  const rightStar = right.indexOf('*');
  const leftBaseLength = leftStar < 0 ? left.length : leftStar + 1;
  const rightBaseLength = rightStar < 0 ? right.length : rightStar + 1;
  if (leftBaseLength !== rightBaseLength) {
    return rightBaseLength - leftBaseLength;
  }
  if (leftStar < 0) {
    return 1;
  }
  if (rightStar < 0) {
    return -1;
  }
  return right.length - left.length;
}

function collectAdvertisedDeclarationTargets(value: unknown, insideTypes: boolean, targets: string[]): void {
  if (typeof value === 'string') {
    if (insideTypes || isDeclarationTarget(value)) {
      addStringTarget(targets, value);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectAdvertisedDeclarationTargets(entry, insideTypes, targets);
    }
    return;
  }
  if (value == null || typeof value !== 'object') {
    return;
  }
  for (const [condition, target] of Object.entries(value)) {
    collectAdvertisedDeclarationTargets(
      target,
      insideTypes || condition === 'types' || condition.startsWith('types@'),
      targets,
    );
  }
}

function isDeclarationTarget(value: string): boolean {
  const lower = value.toLowerCase();
  return lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts');
}

function addStringTarget(targets: string[], value: unknown): void {
  if (typeof value === 'string' && value.length > 0) {
    targets.push(value);
  }
}

function addPackageTypesTarget(targets: string[], value: unknown): void {
  if (typeof value !== 'string' || value.length === 0) {
    return;
  }
  addStringTarget(targets, value.startsWith('./') ? value : `./${value}`);
}

function matchPackageSubpathPattern(pattern: string, packageSubpath: string): string | null {
  const star = pattern.indexOf('*');
  if (star < 0 || pattern.indexOf('*', star + 1) >= 0) {
    return null;
  }
  const prefix = pattern.slice(0, star);
  const suffix = pattern.slice(star + 1);
  return packageSubpath.startsWith(prefix) && packageSubpath.endsWith(suffix)
    // TypeScript intentionally uses substring here. Preserve its swapped-bound behavior when prefix and suffix
    // overlap so the declarations we expose to the synthetic host match the target TypeScript will select.
    ? packageSubpath.substring(prefix.length, packageSubpath.length - suffix.length)
    : null;
}

function substitutePackageTargetPattern(value: unknown, match: string): unknown {
  if (typeof value === 'string') {
    return value.replaceAll('*', match);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => substitutePackageTargetPattern(entry, match));
  }
  if (value != null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
      key,
      substitutePackageTargetPattern(entry, match),
    ]));
  }
  return value;
}

interface LinkedDeclarationTarget {
  readonly logicalPath: string;
  readonly physicalPath: string;
}

function linkedDeclarationTarget(
  logicalPackageRoot: string,
  physicalPackageRoot: string,
  target: string,
): LinkedDeclarationTarget | null {
  if (!target.startsWith('./') || target.includes('?') || target.includes('#')) {
    return null;
  }
  const logicalPath = path.resolve(logicalPackageRoot, target);
  const physicalPath = path.resolve(physicalPackageRoot, target);
  return isHostPathWithin(logicalPath, logicalPackageRoot) && isHostPathWithin(physicalPath, physicalPackageRoot)
    ? { logicalPath, physicalPath }
    : null;
}

function linkedDeclarationSelectionHost(
  host: ts.ModuleResolutionHost,
  targets: readonly LinkedDeclarationTarget[],
): ts.ModuleResolutionHost {
  const targetByKey = new Map<string, LinkedDeclarationTarget>();
  const syntheticDirectoryKeys = new Set<string>();
  for (const target of targets) {
    targetByKey.set(projectModuleHostPathKey(target.logicalPath), target);
    targetByKey.set(projectModuleHostPathKey(target.physicalPath), target);
    for (const targetPath of [target.logicalPath, target.physicalPath]) {
      let directory = path.dirname(targetPath);
      while (true) {
        syntheticDirectoryKeys.add(projectModuleHostPathKey(directory));
        const parent = path.dirname(directory);
        if (parent === directory) {
          break;
        }
        directory = parent;
      }
    }
  }
  return {
    ...host,
    fileExists: (fileName) => targetByKey.has(projectModuleHostPathKey(fileName)) || host.fileExists(fileName),
    directoryExists: (directoryName) => syntheticDirectoryKeys.has(projectModuleHostPathKey(directoryName))
      || host.directoryExists?.(directoryName)
      || false,
    realpath: (fileName) => targetByKey.get(projectModuleHostPathKey(fileName))?.physicalPath
      ?? host.realpath?.(fileName)
      ?? fileName,
  };
}

function declarationTargetForResolvedModule(
  targets: readonly LinkedDeclarationTarget[],
  resolved: ts.ResolvedModuleFull,
): LinkedDeclarationTarget | null {
  const keys = new Set([
    projectModuleHostPathKey(resolved.resolvedFileName),
    projectModuleHostPathKey(resolvedModuleLocatorPath(resolved)),
  ]);
  return targets.find((target) =>
    keys.has(projectModuleHostPathKey(target.logicalPath))
    || keys.has(projectModuleHostPathKey(target.physicalPath))
  ) ?? null;
}

/** Before TS realpath canonicalization; distinct from the evaluator's module identity. */
export function resolvedModuleLocatorPath(resolved: ts.ResolvedModuleFull): string {
  const originalPath = (resolved as ts.ResolvedModuleFull & { readonly originalPath?: unknown }).originalPath;
  return path.resolve(typeof originalPath === 'string' && originalPath.length ? originalPath : resolved.resolvedFileName);
}

function readPackageOutputLayout(
  host: SemanticRuntimeProjectInputHost,
  packageRoot: string,
): PackageOutputLayoutReadResult {
  const configPath = path.join(packageRoot, 'tsconfig.json');
  if (!host.fileExists(configPath)) {
    return { kind: PackageOutputLayoutReadKind.Unavailable };
  }
  const layout: MutablePackageOutputLayout = {
    configPath,
    rootDir: null,
    declarationDir: null,
  };
  const configRead = readPackageOutputLayoutConfig(host, configPath, layout, new Set());
  if (configRead !== PackageOutputLayoutReadKind.Available) {
    return { kind: configRead };
  }
  if (layout.rootDir == null || layout.declarationDir == null) {
    return { kind: PackageOutputLayoutReadKind.Unsupported };
  }
  return {
    kind: PackageOutputLayoutReadKind.Available,
    layout: {
      configPath,
      rootDir: layout.rootDir,
      declarationDir: layout.declarationDir,
    },
  };
}

function readPackageOutputLayoutConfig(
  host: SemanticRuntimeProjectInputHost,
  configPath: string,
  layout: MutablePackageOutputLayout,
  active: Set<string>,
): PackageOutputLayoutReadKind {
  const configKey = projectModuleHostPathKey(configPath);
  if (active.has(configKey)) {
    return PackageOutputLayoutReadKind.Unsupported;
  }
  active.add(configKey);
  try {
    const text = host.readFile(configPath);
    if (text == null) {
      return PackageOutputLayoutReadKind.Unavailable;
    }
    const parsed = ts.parseConfigFileTextToJson(configPath, text);
    if (parsed.error != null || parsed.config == null || typeof parsed.config !== 'object') {
      return PackageOutputLayoutReadKind.Unavailable;
    }
    const config = parsed.config as Record<string, unknown>;
    const extendedConfigs = packageConfigExtendsPaths(config.extends, path.dirname(configPath));
    if (extendedConfigs == null) {
      return PackageOutputLayoutReadKind.Unsupported;
    }
    for (const extendedConfig of extendedConfigs) {
      if (!host.fileExists(extendedConfig)) {
        return PackageOutputLayoutReadKind.Unavailable;
      }
      const extendedRead = readPackageOutputLayoutConfig(host, extendedConfig, layout, active);
      if (extendedRead !== PackageOutputLayoutReadKind.Available) {
        return extendedRead;
      }
    }
    const compilerOptions = config.compilerOptions;
    if (compilerOptions != null && typeof compilerOptions === 'object' && !Array.isArray(compilerOptions)) {
      const options = compilerOptions as Record<string, unknown>;
      if (options.rootDirs != null || options.outFile != null) {
        return PackageOutputLayoutReadKind.Unsupported;
      }
      if (typeof options.rootDir === 'string') {
        layout.rootDir = path.resolve(path.dirname(configPath), options.rootDir);
      } else if (options.rootDir != null) {
        return PackageOutputLayoutReadKind.Unsupported;
      }
      if (typeof options.declarationDir === 'string') {
        layout.declarationDir = path.resolve(path.dirname(configPath), options.declarationDir);
      } else if (options.declarationDir != null) {
        return PackageOutputLayoutReadKind.Unsupported;
      }
    }
    return PackageOutputLayoutReadKind.Available;
  } finally {
    active.delete(configKey);
  }
}

function packageConfigExtendsPaths(value: unknown, configDirectory: string): readonly string[] | null {
  const values = value == null ? [] : Array.isArray(value) ? value : [value];
  const paths: string[] = [];
  for (const entry of values) {
    if (typeof entry !== 'string' || (!entry.startsWith('.') && !path.isAbsolute(entry))) {
      return null;
    }
    const resolved = path.resolve(configDirectory, entry);
    paths.push(path.extname(resolved).length === 0 ? `${resolved}.json` : resolved);
  }
  return paths;
}

function sourceCandidatesForDeclaration(
  layout: PackageOutputLayout,
  declarationPath: string,
): readonly string[] | null {
  const relativeDeclaration = path.relative(layout.declarationDir, declarationPath);
  if (relativeDeclaration.startsWith('..') || path.isAbsolute(relativeDeclaration)) {
    return null;
  }
  const declarationExtension = declarationFileExtension(relativeDeclaration);
  if (declarationExtension == null) {
    return null;
  }
  const sourceExtensions = SOURCE_EXTENSIONS_BY_DECLARATION_EXTENSION.get(declarationExtension);
  if (sourceExtensions == null) {
    return null;
  }
  const sourceBase = path.resolve(
    layout.rootDir,
    relativeDeclaration.slice(0, -declarationExtension.length),
  );
  return sourceExtensions.map((extension) => `${sourceBase}${extension}`);
}

function declarationFileExtension(fileName: string): string | null {
  const lower = fileName.toLowerCase();
  return [...SOURCE_EXTENSIONS_BY_DECLARATION_EXTENSION.keys()].find((extension) =>
    lower.endsWith(extension)
  ) ?? null;
}

function sourceModuleExtension(fileName: string): ts.Extension {
  const extension = path.extname(fileName).toLowerCase();
  switch (extension) {
    case '.ts': return ts.Extension.Ts;
    case '.tsx': return ts.Extension.Tsx;
    case '.mts': return ts.Extension.Mts;
    case '.cts': return ts.Extension.Cts;
    default: throw new Error(`Unsupported linked package source extension '${extension}'.`);
  }
}

function unresolvedProjectModuleResolution(
  ordinary: ts.ResolvedModuleWithFailedLookupLocations,
  openingKind: ProjectModuleResolutionOpeningKind,
  moduleSpecifier: string,
  logicalPackageRoot: string,
  physicalPackageRoot: string,
  declarationPath: string | null = null,
  sourceCandidates: readonly string[] = [],
): ProjectModuleResolution {
  return new ProjectModuleResolution(
    ProjectModuleResolutionKind.Unresolved,
    ordinary,
    null,
    new ProjectModuleResolutionOpening(
      openingKind,
      moduleSpecifier,
      logicalPackageRoot,
      physicalPackageRoot,
      declarationPath,
      sourceCandidates,
    ),
  );
}
