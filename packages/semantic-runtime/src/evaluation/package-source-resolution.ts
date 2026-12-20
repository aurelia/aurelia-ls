import path from 'node:path';

import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import { SourceFileRole } from '../kernel/address.js';
import type { AuthoredSourceBoundary } from '../boot/source-boundary.js';
import {
  isHostPathWithin,
} from '../boot/host-files.js';
import { createResolvedPackageInstance } from '../project-analysis/package-identity.js';
import { simplePackageImportTarget } from '../project-analysis/project-module-resolution.js';
import {
  externalPackageRootForPath,
  packageNameForBareModuleSpecifier,
  ProjectPackageLocator,
} from '../project-analysis/package-topology.js';
import { normalizeModuleKey } from './module-graph.js';
import { isRelativeModuleSpecifier } from './module-specifier.js';
import {
  EvaluationPackageOriginIndex,
  evaluationModuleHostPathKey,
  ResolvedEvaluationModuleBuildLink,
  ResolvedEvaluationModuleSourceScope,
} from './package-origin.js';
import type {
  ResolvedEvaluationModuleOrigin,
  ResolvedPackageInstance,
} from './package-origin.js';
import {
  candidateEvaluationModulePaths,
  EvaluationPackageSourceLayout,
  type EvaluationPackageSourceFileSystem,
  type EvaluationPackageSourceLayoutProfile,
  isAuthoredPackageSourceModule,
  isEvaluationModulePath,
  packageSourceRelativePath,
} from './package-source-layout.js';

export {
  evaluationModuleHostPathKey,
  evaluationModuleKey,
  ResolvedEvaluationModuleOrigin,
  ResolvedEvaluationModuleSourceScope,
  ResolvedPackageInstance,
  ResolvedPackageOwner,
} from './package-origin.js';

export type { EvaluationPackageSourceFileSystem } from './package-source-layout.js';

export type EvaluationPackageSourceResolverProfile = EvaluationPackageSourceLayoutProfile;

export const enum EvaluationModuleSourceResolutionKind {
  Source = 'source',
  PackageBoundary = 'package-boundary',
  Unresolved = 'unresolved',
}

export interface EvaluationModuleSourceResolution {
  readonly kind: EvaluationModuleSourceResolutionKind;
  readonly sourcePath: string | null;
}

interface PackageRootCandidate {
  readonly rootDir: string;
  readonly locatorRootDir: string | null;
}

/**
 * Per-evaluation authority for package ownership, source mapping, containment, and logical module identity.
 *
 * This deliberately remains inside one exact project-input generation. Sharing it across sessions would require an
 * independent computation receipt/currentness contract.
 */
export class EvaluationPackageSourceResolver {
  private readonly originIndex: EvaluationPackageOriginIndex;
  private readonly packageLocator: ProjectPackageLocator;
  private readonly sourceLayout: EvaluationPackageSourceLayout;

  constructor(
    private readonly rootDir: string,
    private readonly fileSystem: EvaluationPackageSourceFileSystem,
    private readonly preserveSymlinks: boolean,
    admitSourceShippedPackageEntrypoints: boolean,
    private readonly authoredSources: AuthoredSourceBoundary | null,
    /** Keep source graph identity in the boot-selected project locator space while preserving external physical owners. */
    private readonly moduleIdentityPath: (fileName: string) => string,
    private readonly externalPackageEntrypoints: readonly string[] = [],
    private readonly workspacePackageSource?: ProjectBootFrame['workspacePackageSource'],
  ) {
    this.originIndex = new EvaluationPackageOriginIndex(rootDir, preserveSymlinks);
    this.packageLocator = new ProjectPackageLocator(fileSystem);
    this.sourceLayout = new EvaluationPackageSourceLayout(
      fileSystem,
      admitSourceShippedPackageEntrypoints,
    );
  }

  resolveTypeScriptModule(
    resolved: ts.ResolvedModuleFull | undefined,
    fromAbsolute: string,
    moduleSpecifier: string,
    authoredCompilerPathSource: boolean,
    resolutionMode: ts.ResolutionMode | undefined = undefined,
    resolveRuntimeModule: ((packageRoots: readonly string[]) => ts.ResolvedModuleFull | null) | null = null,
  ): EvaluationModuleSourceResolution {
    if (resolved == null) {
      return unresolvedEvaluationModuleSourceResolution();
    }
    const resolvedFileName = path.resolve(resolved.resolvedFileName);
    const physicalFileName = this.fileSystem.realpath(resolvedFileName);
    const fromPackageOrigin = this.originForModulePath(fromAbsolute);
    const expectsPackageIdentity = this.expectsPackageIdentity(resolved, resolvedFileName);
    const packageContext = expectsPackageIdentity || fromPackageOrigin != null;
    const packageInstance = packageContext
      ? this.resolvedPackageInstance(
          resolved,
          physicalFileName,
          fromAbsolute,
          moduleSpecifier,
          fromPackageOrigin,
        )
      : null;
    const packageSourceScope = packageInstance == null
      ? null
      : this.packageSourceScope(
          resolved,
          resolvedFileName,
          packageInstance,
          fromPackageOrigin,
        );

    if (expectsPackageIdentity && packageInstance == null) {
      return packageBoundaryEvaluationModuleSourceResolution();
    }

    // Apply this boundary after resolving the actual import, before following
    // linked declarations into the implementation. Local TS paths still win.
    if (packageSourceScope === ResolvedEvaluationModuleSourceScope.ExternalDependency
      && !authoredCompilerPathSource && packageInstance?.name === moduleSpecifier
      && this.externalPackageEntrypoints.includes(moduleSpecifier)) {
      return packageBoundaryEvaluationModuleSourceResolution();
    }

    if (isDeclarationFile(physicalFileName)) {
      if (packageInstance == null) {
        return unresolvedEvaluationModuleSourceResolution();
      }
      if (
        packageSourceScope === ResolvedEvaluationModuleSourceScope.ExternalDependency
        && !this.sourceLayout.shouldAdmitExternalSource(packageInstance.physicalRootDir)
      ) {
        return packageBoundaryEvaluationModuleSourceResolution();
      }
      const sourcePath = this.sourceLayout.sourceForLegacyDeclaration(
        physicalFileName,
        packageInstance.physicalRootDir,
      );
      if (
        sourcePath == null
        || !this.shouldAdmitResolvedSource(
          fromPackageOrigin,
          sourcePath,
          moduleSpecifier,
          packageInstance,
          packageSourceScope,
          false,
        )
      ) {
        return packageBoundaryEvaluationModuleSourceResolution();
      }
      if (packageSourceScope === ResolvedEvaluationModuleSourceScope.ExternalDependency
        && resolutionMode === ts.ModuleKind.ESNext
        && this.conflictsWithShippedJavaScript(packageInstance, moduleSpecifier, sourcePath, physicalFileName)) {
        return packageBoundaryEvaluationModuleSourceResolution();
      }
      const modulePath = this.packageSourceModuleIdentityPath(sourcePath, packageInstance);
      const runtimeResolved = resolveRuntimeModule?.([
        packageInstance.physicalRootDir,
        ...(packageInstance.locatorRootDir == null ? [] : [packageInstance.locatorRootDir]),
        ...nullablePackageRoot(resolved.resolvedFileName),
        ...nullablePackageRoot(resolvedModuleOriginalPath(resolved) ?? ''),
      ]) ?? null;
      const runtimePhysicalPath = runtimeResolved == null
        ? null
        : this.fileSystem.realpath(runtimeResolved.resolvedFileName);
      const buildLink = runtimeResolved == null
        || runtimePhysicalPath == null
        || !resolvedModuleMatchesPackageIdentity(runtimeResolved, packageInstance)
        || !isHostPathWithin(runtimePhysicalPath, packageInstance.physicalRootDir)
          ? null
          : new ResolvedEvaluationModuleBuildLink(
              fromAbsolute,
              moduleSpecifier,
              resolutionMode ?? null,
              path.resolve(resolved.resolvedFileName),
              physicalFileName,
              modulePath,
              sourcePath,
              path.resolve(runtimeResolved.resolvedFileName),
              runtimePhysicalPath,
            );
      this.originIndex.remember(
        modulePath,
        sourcePath,
        packageInstance,
        packageSourceScope!,
        buildLink,
      );
      return resolvedEvaluationModuleSourceResolution(modulePath);
    }

    if (!isEvaluationModulePath(physicalFileName)) {
      return packageInstance == null
        ? unresolvedEvaluationModuleSourceResolution()
        : packageBoundaryEvaluationModuleSourceResolution();
    }

    const logicalFile = path.resolve(resolvedModuleOriginalPath(resolved) ?? resolvedFileName);
    // The checkout folder may be linked under the old package name. Verify
    // the actual ES entry first; a TS path, subpath or declaration alone
    // cannot substitute the new name for the old import.
    const alias = packageInstance != null
      && packageSourceScope === ResolvedEvaluationModuleSourceScope.ExternalDependency
      && !authoredCompilerPathSource && resolutionMode === ts.ModuleKind.ESNext
      && moduleSpecifier !== packageInstance.name
      && packageNameForBareModuleSpecifier(moduleSpecifier) === moduleSpecifier
      && this.isLinkedWorkspaceEntry(fromAbsolute, moduleSpecifier, packageInstance, logicalFile, physicalFileName);
    if (!this.shouldAdmitResolvedSource(
      fromPackageOrigin,
      physicalFileName,
      moduleSpecifier,
      packageInstance,
      packageSourceScope,
      authoredCompilerPathSource,
      resolutionMode,
      alias,
    )) {
      return fromPackageOrigin != null || packageInstance != null
        ? packageBoundaryEvaluationModuleSourceResolution()
        : unresolvedEvaluationModuleSourceResolution();
    }
    const modulePath = this.preserveSymlinks
      ? resolvedFileName
      : this.moduleIdentityPath(physicalFileName);
    if (packageInstance != null) {
      const directImport = packageSourceScope === ResolvedEvaluationModuleSourceScope.ExternalDependency
        && resolutionMode === ts.ModuleKind.ESNext
        && (alias || packageNameForBareModuleSpecifier(moduleSpecifier) === packageInstance.name)
        && /\.[cm]?js$/u.test(physicalFileName)
        ? {
          containingFile: fromAbsolute, moduleSpecifier,
          logicalRuntimePath: logicalFile,
        }
        : null;
      this.originIndex.remember(modulePath, physicalFileName, packageInstance, packageSourceScope!, null, directImport);
    }
    return resolvedEvaluationModuleSourceResolution(modulePath);
  }

  probeRelativeModule(fromAbsolute: string, moduleSpecifier: string): string | null {
    const fromPackageOrigin = this.originForModulePath(fromAbsolute);
    const base = path.resolve(path.dirname(fromAbsolute), moduleSpecifier);
    for (const candidate of candidateEvaluationModulePaths(base)) {
      if (!isEvaluationModulePath(candidate) || !this.fileSystem.fileExists(candidate)) {
        continue;
      }
      const physicalFileName = this.fileSystem.realpath(candidate);
      const packageInstance = fromPackageOrigin != null
        && isHostPathWithin(physicalFileName, fromPackageOrigin.packageInstance.physicalRootDir)
        && moduleLocatorPathBelongsToPackageInstance(candidate, fromPackageOrigin.packageInstance)
        ? fromPackageOrigin.packageInstance
        : this.packageInstanceForPaths(candidate, physicalFileName, null);
      const packageSourceScope = packageInstance == null
        ? null
        : fromPackageOrigin?.packageInstance.instanceKey === packageInstance.instanceKey
          ? fromPackageOrigin.sourceScope
          : this.packageSourceScopeForPath(candidate, packageInstance, fromPackageOrigin);
      if (!this.shouldAdmitResolvedSource(
        fromPackageOrigin,
        physicalFileName,
        moduleSpecifier,
        packageInstance,
        packageSourceScope,
        false,
      )) {
        continue;
      }
      const modulePath = this.preserveSymlinks
        ? path.resolve(candidate)
        : this.moduleIdentityPath(physicalFileName);
      if (packageInstance != null) {
        this.originIndex.remember(modulePath, physicalFileName, packageInstance, packageSourceScope!);
      }
      return modulePath;
    }
    return null;
  }

  /** Read resolver-owned provenance without performing new host reads. */
  originForModulePath(modulePath: string): ResolvedEvaluationModuleOrigin | null {
    return this.originIndex.read(modulePath);
  }

  snapshotProfile(): EvaluationPackageSourceResolverProfile {
    return this.sourceLayout.snapshotProfile();
  }

  private expectsPackageIdentity(
    resolved: ts.ResolvedModuleFull,
    resolvedFileName: string,
  ): boolean {
    if (resolved.isExternalLibraryImport) {
      return true;
    }
    const originalPath = resolvedModuleOriginalPath(resolved);
    if (
      (originalPath != null && externalPackageRootForPath(originalPath) != null)
      || externalPackageRootForPath(resolvedFileName) != null
    ) {
      return true;
    }
    return resolved.packageId != null;
  }

  private packageSourceScope(
    resolved: ts.ResolvedModuleFull,
    resolvedFileName: string,
    packageInstance: ResolvedPackageInstance,
    fromPackageOrigin: ResolvedEvaluationModuleOrigin | null,
  ): ResolvedEvaluationModuleSourceScope {
    if (
      fromPackageOrigin?.sourceScope === ResolvedEvaluationModuleSourceScope.ExternalDependency
      || resolved.isExternalLibraryImport
      || externalPackageRootForPath(resolvedModuleOriginalPath(resolved) ?? resolvedFileName) != null
    ) {
      return ResolvedEvaluationModuleSourceScope.ExternalDependency;
    }
    return this.packageRootIsAuthored(packageInstance.physicalRootDir)
      ? ResolvedEvaluationModuleSourceScope.AuthoredProject
      : ResolvedEvaluationModuleSourceScope.ExternalDependency;
  }

  private packageSourceScopeForPath(
    locatorPath: string,
    packageInstance: ResolvedPackageInstance,
    fromPackageOrigin: ResolvedEvaluationModuleOrigin | null,
  ): ResolvedEvaluationModuleSourceScope {
    if (
      fromPackageOrigin?.sourceScope === ResolvedEvaluationModuleSourceScope.ExternalDependency
      || externalPackageRootForPath(locatorPath) != null
    ) {
      return ResolvedEvaluationModuleSourceScope.ExternalDependency;
    }
    return this.packageRootIsAuthored(packageInstance.physicalRootDir)
      ? ResolvedEvaluationModuleSourceScope.AuthoredProject
      : ResolvedEvaluationModuleSourceScope.ExternalDependency;
  }

  private packageRootIsAuthored(packageRoot: string): boolean {
    const moduleIdentityRoot = this.moduleIdentityPath(packageRoot);
    return this.authoredSources == null
      ? isHostPathWithin(moduleIdentityRoot, this.rootDir)
      : this.authoredSources.contains(moduleIdentityRoot);
  }

  private resolvedPackageInstance(
    resolved: ts.ResolvedModuleFull,
    physicalFileName: string,
    fromAbsolute: string,
    moduleSpecifier: string,
    fromPackageOrigin: ResolvedEvaluationModuleOrigin | null,
  ): ResolvedPackageInstance | null {
    if (
      fromPackageOrigin != null
      && isHostPathWithin(physicalFileName, fromPackageOrigin.packageInstance.physicalRootDir)
      && resolvedModuleBelongsToPackageInstance(resolved, fromPackageOrigin.packageInstance)
      && (
        isPackageConfinedPathSpecifier(moduleSpecifier)
        || moduleSpecifier.startsWith('#')
        || isPackageSelfReferenceSpecifier(moduleSpecifier, fromPackageOrigin.packageInstance.name)
      )
    ) {
      return fromPackageOrigin.packageInstance;
    }

    const packageId = resolved.packageId ?? null;
    const originalPath = resolvedModuleOriginalPath(resolved);
    const candidates: PackageRootCandidate[] = [];
    if (originalPath != null) {
      addPackageRootCandidatesForPath(candidates, originalPath, packageId, true);
    }
    addPackageRootCandidatesForPath(candidates, resolved.resolvedFileName, packageId, true);
    addPackageRootCandidatesForPath(candidates, physicalFileName, packageId, false);
    if (resolved.isExternalLibraryImport && !isPackageConfinedPathSpecifier(moduleSpecifier)) {
      const locatedRoot = this.externalPackageRootForBareSpecifier(fromAbsolute, moduleSpecifier);
      if (locatedRoot != null) {
        addPackageRootCandidate(candidates, locatedRoot, locatedRoot);
      }
    }
    return this.packageInstanceForCandidates(candidates, physicalFileName, packageId);
  }

  private packageInstanceForPaths(
    locatorPath: string,
    physicalFileName: string,
    packageId: ts.PackageId | null,
  ): ResolvedPackageInstance | null {
    const candidates: PackageRootCandidate[] = [];
    addPackageRootCandidatesForPath(candidates, locatorPath, packageId, true);
    addPackageRootCandidatesForPath(candidates, physicalFileName, packageId, false);
    return this.packageInstanceForCandidates(candidates, physicalFileName, packageId);
  }

  private packageInstanceForCandidates(
    candidates: readonly PackageRootCandidate[],
    physicalFileName: string,
    packageId: ts.PackageId | null,
  ): ResolvedPackageInstance | null {
    for (const candidate of candidates) {
      const manifest = this.sourceLayout.readPackageManifest(candidate.rootDir);
      const physicalRootDir = this.fileSystem.realpath(candidate.rootDir);
      if (!isHostPathWithin(physicalFileName, physicalRootDir)) {
        continue;
      }
      const packageInstance = createResolvedPackageInstance(
        manifest,
        packageId,
        physicalRootDir,
        candidate.locatorRootDir,
        this.preserveSymlinks,
      );
      if (packageInstance != null) {
        return packageInstance;
      }
    }
    return null;
  }

  private externalPackageRootForBareSpecifier(
    fromAbsolute: string,
    moduleSpecifier: string,
  ): string | null {
    return this.packageLocator.findBarePackageRoot(fromAbsolute, moduleSpecifier);
  }

  /** TS can substitute a sibling .js even when "types" selects an
   * explicit .d.ts. Do not resurrect code the package's import target no
   * longer names. Build-output bridges and TS mappings remain separate. */
  private conflictsWithShippedJavaScript(
    instance: ResolvedPackageInstance,
    specifier: string,
    sourcePath: string,
    declarationPath: string,
  ): boolean {
    if (!/\.[cm]?js$/u.test(sourcePath) || packageNameForBareModuleSpecifier(specifier) !== instance.name) return false;
    const root = instance.physicalRootDir;
    const manifest = this.sourceLayout.readPackageManifest(root);
    const target = manifest && simplePackageImportTarget(manifest, specifier);
    // A JS sibling of an authored declaration is not a dist/source-map
    // bridge. A different or ambiguous export cannot authorize this file.
    const adjacent = isAuthoredPackageSourceModule(declarationPath, root)
      && evaluationModuleHostPathKey(declarationPath.replace(/\.d\.[cm]?ts$/u, ''))
        === evaluationModuleHostPathKey(sourcePath.replace(/\.[cm]?js$/u, ''));
    if (!target?.startsWith('./') || !/\.[cm]?js$/u.test(target)) return adjacent && manifest?.exports != null;
    const advertised = path.resolve(root, target);
    if (!adjacent && !isAuthoredPackageSourceModule(advertised, root)) return false;
    return !this.fileSystem.fileExists(advertised)
      || evaluationModuleHostPathKey(this.fileSystem.realpath(advertised)) !== evaluationModuleHostPathKey(sourcePath);
  }

  private shouldAdmitResolvedSource(
    fromPackageOrigin: ResolvedEvaluationModuleOrigin | null,
    resolvedFileName: string,
    moduleSpecifier: string,
    packageInstance: ResolvedPackageInstance | null,
    packageSourceScope: ResolvedEvaluationModuleSourceScope | null,
    authoredCompilerPathSource: boolean,
    resolutionMode?: ts.ResolutionMode,
    linkedEntry = false,
  ): boolean {
    const confinedPathSpecifier = isPackageConfinedPathSpecifier(moduleSpecifier);
    const packageImportSpecifier = moduleSpecifier.startsWith('#');
    const selfReferenceSpecifier = fromPackageOrigin != null
      && isPackageSelfReferenceSpecifier(moduleSpecifier, fromPackageOrigin.packageInstance.name);
    if (packageInstance == null) {
      if (fromPackageOrigin == null) {
        return true;
      }
      if (
        fromPackageOrigin.sourceScope === ResolvedEvaluationModuleSourceScope.AuthoredProject
        && this.sourceIsAuthored(resolvedFileName)
      ) {
        return true;
      }
      return authoredCompilerPathSource
        && !confinedPathSpecifier
        && !packageImportSpecifier
        && !selfReferenceSpecifier;
    }
    if (packageSourceScope === ResolvedEvaluationModuleSourceScope.AuthoredProject) {
      return this.sourceIsAuthored(resolvedFileName);
    }
    // An exact workspace JS export is itself evidence of shipped source
    // under the app profile, even for a dependency-free static $au class.
    const root = packageInstance.physicalRootDir;
    const conventionalSource = (authoredCompilerPathSource || this.sourceLayout.shouldAdmitExternalSource(root))
      && isAuthoredPackageSourceModule(resolvedFileName, root);
    if (!conventionalSource && !linkedEntry
      && !this.isWorkspacePackageSource(fromPackageOrigin, packageInstance, moduleSpecifier, resolvedFileName, resolutionMode)) {
      return false;
    }
    if (fromPackageOrigin == null) {
      return !confinedPathSpecifier;
    }
    if (fromPackageOrigin.packageInstance.instanceKey === packageInstance.instanceKey) {
      return true;
    }
    if (selfReferenceSpecifier) {
      return false;
    }
    return !confinedPathSpecifier;
  }

  private isLinkedWorkspaceEntry(
    from: string,
    specifier: string,
    instance: ResolvedPackageInstance,
    logicalFile: string,
    physicalFile: string,
  ): boolean {
    if (!this.workspacePackageSource || !/\.[cm]?js$/u.test(physicalFile)) return false;
    const root = instance.physicalRootDir;
    const locator = this.externalPackageRootForBareSpecifier(from, specifier);
    if (locator == null || !isHostPathWithin(logicalFile, locator)
      || evaluationModuleHostPathKey(locator) === evaluationModuleHostPathKey(root)
      || evaluationModuleHostPathKey(this.fileSystem.realpath(locator)) !== evaluationModuleHostPathKey(root)) return false;
    const manifest = this.sourceLayout.readPackageManifest(root);
    if (!manifest || manifest.name !== instance.name || !instance.name) return false;
    const target = simplePackageImportTarget(manifest, instance.name);
    if (!target?.startsWith('./') || !/\.[cm]?js$/u.test(target)
      || evaluationModuleHostPathKey(path.resolve(locator, target)) !== evaluationModuleHostPathKey(logicalFile)
      || evaluationModuleHostPathKey(path.resolve(root, target)) !== evaluationModuleHostPathKey(physicalFile)) return false;
    return this.isWorkspacePackageSource(null, instance, instance.name, physicalFile, ts.ModuleKind.ESNext);
  }

  /** A linked workspace can ship JS and templates outside src/. Require exact
   * boot evidence for each reached file without granting the caller ownership
   * or teaching declaration recovery to guess implementations beside types. */
  private isWorkspacePackageSource(
    from: ResolvedEvaluationModuleOrigin | null,
    instance: ResolvedPackageInstance,
    specifier: string,
    file: string,
    mode?: ts.ResolutionMode,
  ): boolean {
    const root = instance.physicalRootDir;
    if (!this.workspacePackageSource || externalPackageRootForPath(file) != null || packageSourceRelativePath(file, root) == null) {
      return false;
    }
    const role = this.workspacePackageSource(this.moduleIdentityPath(root), this.moduleIdentityPath(file))?.role;
    if (isRelativeModuleSpecifier(specifier)) {
      return from?.packageInstance.instanceKey === instance.instanceKey
        && (role === SourceFileRole.AppSource || role === SourceFileRole.Template || role === SourceFileRole.Style);
    }
    if (role !== SourceFileRole.AppSource || mode === ts.ModuleKind.CommonJS
      || packageNameForBareModuleSpecifier(specifier) !== instance.name) return false;
    // A TS substitution for a "types" condition is not a runtime export.
    const manifest = this.sourceLayout.readPackageManifest(root);
    if (!manifest || manifest.name !== instance.name) return false;
    const target = manifest.exports == null && specifier === instance.name
      ? manifest.module ?? manifest.main ?? './index.js'
      : simplePackageImportTarget(manifest, specifier);
    return typeof target === 'string' && !path.isAbsolute(target) && /\.[cm]?js$/u.test(target)
      && evaluationModuleHostPathKey(path.resolve(root, target)) === evaluationModuleHostPathKey(file);
  }

  private sourceIsAuthored(fileName: string): boolean {
    const moduleIdentityFileName = this.moduleIdentityPath(fileName);
    return this.authoredSources == null
      ? isHostPathWithin(moduleIdentityFileName, this.rootDir)
      : this.authoredSources.contains(moduleIdentityFileName);
  }

  private packageSourceModuleIdentityPath(
    physicalFileName: string,
    packageInstance: ResolvedPackageInstance,
  ): string {
    if (!this.preserveSymlinks) {
      return this.moduleIdentityPath(physicalFileName);
    }
    if (packageInstance.locatorRootDir == null) {
      return physicalFileName;
    }
    return path.resolve(
      packageInstance.locatorRootDir,
      path.relative(packageInstance.physicalRootDir, physicalFileName),
    );
  }

}

export function compilerOptionsPathsCanResolve(
  compilerOptions: ts.CompilerOptions,
  moduleSpecifier: string,
): boolean {
  const paths = compilerOptions.paths;
  return paths != null
    && Object.keys(paths).some((pattern) => pathPatternMatchesSpecifier(pattern, moduleSpecifier));
}

function resolvedEvaluationModuleSourceResolution(sourcePath: string): EvaluationModuleSourceResolution {
  return { kind: EvaluationModuleSourceResolutionKind.Source, sourcePath };
}

function packageBoundaryEvaluationModuleSourceResolution(): EvaluationModuleSourceResolution {
  return { kind: EvaluationModuleSourceResolutionKind.PackageBoundary, sourcePath: null };
}

function unresolvedEvaluationModuleSourceResolution(): EvaluationModuleSourceResolution {
  return { kind: EvaluationModuleSourceResolutionKind.Unresolved, sourcePath: null };
}

function resolvedModuleOriginalPath(resolved: ts.ResolvedModuleFull): string | null {
  const originalPath = (resolved as ts.ResolvedModuleFull & { readonly originalPath?: unknown }).originalPath;
  return typeof originalPath === 'string' && originalPath.length > 0 ? originalPath : null;
}

function nullablePackageRoot(fileName: string): readonly string[] {
  const root = externalPackageRootForPath(fileName);
  return root == null ? [] : [root];
}

function resolvedModuleBelongsToPackageInstance(
  resolved: ts.ResolvedModuleFull,
  packageInstance: ResolvedPackageInstance,
): boolean {
  const packageId = resolved.packageId;
  if (
    packageId != null
    && (
      packageId.name !== packageInstance.name
      || (packageInstance.version != null && packageId.version !== packageInstance.version)
    )
  ) {
    return false;
  }
  const locatorFileName = resolvedModuleOriginalPath(resolved) ?? resolved.resolvedFileName;
  return moduleLocatorPathBelongsToPackageInstance(locatorFileName, packageInstance);
}

function resolvedModuleMatchesPackageIdentity(
  resolved: ts.ResolvedModuleFull,
  packageInstance: ResolvedPackageInstance,
): boolean {
  const packageId = resolved.packageId;
  return packageId == null
    || (
      packageId.name === packageInstance.name
      && (packageInstance.version == null || packageId.version === packageInstance.version)
    );
}

function moduleLocatorPathBelongsToPackageInstance(
  locatorFileName: string,
  packageInstance: ResolvedPackageInstance,
): boolean {
  const selectedLocatorRoot = externalPackageRootForPath(locatorFileName);
  if (selectedLocatorRoot == null) {
    return true;
  }
  const selectedLocatorKey = evaluationModuleHostPathKey(selectedLocatorRoot);
  return [packageInstance.locatorRootDir, packageInstance.physicalRootDir].some((candidateRoot) =>
    candidateRoot != null && evaluationModuleHostPathKey(candidateRoot) === selectedLocatorKey
  );
}

function addPackageRootCandidatesForPath(
  candidates: PackageRootCandidate[],
  fileName: string,
  packageId: ts.PackageId | null,
  locator: boolean,
): void {
  const absoluteFileName = path.resolve(fileName);
  const nodeModulesRoot = externalPackageRootForPath(absoluteFileName);
  if (nodeModulesRoot != null) {
    addPackageRootCandidate(candidates, nodeModulesRoot, locator ? nodeModulesRoot : null);
  }
  const submoduleRoot = packageId == null
    ? null
    : packageRootForSubmodulePath(absoluteFileName, packageId.subModuleName);
  if (submoduleRoot != null) {
    addPackageRootCandidate(candidates, submoduleRoot, locator ? submoduleRoot : null);
  }
}

function addPackageRootCandidate(
  candidates: PackageRootCandidate[],
  rootDir: string,
  locatorRootDir: string | null,
): void {
  const normalizedRoot = path.resolve(rootDir);
  const normalizedLocator = locatorRootDir == null ? null : path.resolve(locatorRootDir);
  if (candidates.some((candidate) =>
    evaluationModuleHostPathKey(candidate.rootDir) === evaluationModuleHostPathKey(normalizedRoot)
    && (
      candidate.locatorRootDir == null
        ? normalizedLocator == null
        : normalizedLocator != null
          && evaluationModuleHostPathKey(candidate.locatorRootDir) === evaluationModuleHostPathKey(normalizedLocator)
    )
  )) {
    return;
  }
  candidates.push({ rootDir: normalizedRoot, locatorRootDir: normalizedLocator });
}

function packageRootForSubmodulePath(fileName: string, subModuleName: string): string | null {
  const normalizedFileName = normalizeModuleKey(path.resolve(fileName));
  const normalizedSubmodule = normalizeModuleKey(subModuleName).replace(/^\.\//, '');
  if (normalizedSubmodule.length === 0) {
    return null;
  }
  const suffix = `/${normalizedSubmodule}`;
  const comparableFileName = comparableHostPath(normalizedFileName);
  const comparableSuffix = comparableHostPath(suffix);
  return comparableFileName.endsWith(comparableSuffix)
    ? normalizedFileName.slice(0, -suffix.length)
    : null;
}

function isPackageConfinedPathSpecifier(moduleSpecifier: string): boolean {
  return isRelativeModuleSpecifier(moduleSpecifier)
    || moduleSpecifier.startsWith('/')
    || path.isAbsolute(moduleSpecifier);
}

function isPackageSelfReferenceSpecifier(moduleSpecifier: string, packageName: string): boolean {
  return moduleSpecifier === packageName || moduleSpecifier.startsWith(`${packageName}/`);
}

function pathPatternMatchesSpecifier(pattern: string, moduleSpecifier: string): boolean {
  const starIndex = pattern.indexOf('*');
  if (starIndex < 0) {
    return pattern === moduleSpecifier;
  }
  const prefix = pattern.slice(0, starIndex);
  const suffix = pattern.slice(starIndex + 1);
  return moduleSpecifier.startsWith(prefix) && moduleSpecifier.endsWith(suffix);
}

function isDeclarationFile(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts');
}

function comparableHostPath(value: string): string {
  return ts.sys.useCaseSensitiveFileNames ? value : value.toLowerCase();
}
