import path from 'node:path';

import ts from 'typescript';

import type { ProjectBootFrame } from '../boot/frames.js';
import { SourceFileRole } from '../kernel/address.js';
import type { AuthoredSourceBoundary } from '../boot/source-boundary.js';
import { isHostPathWithin, sameHostPath } from '../boot/host-files.js';
import {
  type ProjectModuleResolution,
  type ProjectModuleResolver,
  isDeclarationFilePath,
  resolvedModuleLocatorPath,
  simplePackageImportTarget,
} from '../project-analysis/project-module-resolution.js';
import {
  externalPackageRootForPath,
  packageNameForBareModuleSpecifier,
} from '../project-analysis/package-topology.js';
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

/**
 * Per-evaluation source admission and provenance. The receipt-local project resolver owns package
 * selection; an evaluator can decline a selected instance, but cannot select another in its place.
 */
export class EvaluationPackageSourceResolver {
  private readonly originIndex: EvaluationPackageOriginIndex;
  private readonly sourceLayout: EvaluationPackageSourceLayout;

  constructor(
    private readonly rootDir: string,
    private readonly fileSystem: EvaluationPackageSourceFileSystem,
    private readonly preserveSymlinks: boolean,
    admitSourceShippedPackageEntrypoints: boolean,
    private readonly authoredSources: AuthoredSourceBoundary | null,
    private readonly projectModules: ProjectModuleResolver,
    private readonly externalPackageEntrypoints: readonly string[] = [],
    private readonly workspacePackageSource?: ProjectBootFrame['workspacePackageSource'],
  ) {
    this.originIndex = new EvaluationPackageOriginIndex(rootDir, preserveSymlinks);
    this.sourceLayout = new EvaluationPackageSourceLayout(
      fileSystem,
      admitSourceShippedPackageEntrypoints,
    );
  }

  resolveTypeScriptModule(
    resolution: ProjectModuleResolution,
    fromAbsolute: string,
    moduleSpecifier: string,
    authoredCompilerPathSource: boolean,
    resolutionMode: ts.ResolutionMode | undefined = undefined,
  ): EvaluationModuleSourceResolution {
    const resolved = resolution.resolvedModule;
    if (resolved == null) {
      return unresolvedEvaluationModuleSourceResolution();
    }
    const resolvedFileName = path.resolve(resolved.resolvedFileName);
    const logicalFile = resolution.sourceLink?.logicalSourcePath ?? resolvedModuleLocatorPath(resolved);
    const physicalFileName = resolution.sourceLink?.physicalSourcePath ?? this.fileSystem.realpath(resolvedFileName);
    const fromPackageOrigin = this.originForModulePath(fromAbsolute);
    const external = resolved.isExternalLibraryImport === true || externalPackageRootForPath(logicalFile) != null;
    const expectsPackageIdentity = external || resolved.packageId != null || resolution.sourceLink != null
      || (logicalFile !== resolvedFileName && externalPackageRootForPath(resolvedFileName) != null);
    const selection = expectsPackageIdentity ? this.projectModules.packageSelection(resolution, fromAbsolute) : null;
    if (selection?.instance === null) return packageBoundaryEvaluationModuleSourceResolution();
    const packageInstance = selection?.instance
      ?? this.inheritedOrigin(fromPackageOrigin, moduleSpecifier, logicalFile, physicalFileName)?.packageInstance ?? null;
    const packageSourceScope = packageInstance == null
      ? null
      : this.packageSourceScope(external, packageInstance, fromPackageOrigin);

    // Apply this boundary after resolving the actual import, before following
    // linked declarations into the implementation. Local TS paths still win.
    if (packageSourceScope === ResolvedEvaluationModuleSourceScope.ExternalDependency
      && !authoredCompilerPathSource && packageInstance?.name === moduleSpecifier
      && this.externalPackageEntrypoints.includes(moduleSpecifier)) {
      return packageBoundaryEvaluationModuleSourceResolution();
    }

    if (isDeclarationFilePath(physicalFileName)) {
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
      const locator = selection?.locator ?? packageInstance.locatorRootDir;
      const runtime = this.projectModules.resolvePackageRuntimeModuleName(
        moduleSpecifier, fromAbsolute, packageInstance, locator, resolutionMode,
      );
      const buildLink = runtime == null ? null : new ResolvedEvaluationModuleBuildLink(
        fromAbsolute,
        moduleSpecifier,
        resolutionMode ?? null,
        logicalFile,
        physicalFileName,
        locator == null ? sourcePath : path.resolve(locator, path.relative(packageInstance.physicalRootDir, sourcePath)),
        sourcePath,
        resolvedModuleLocatorPath(runtime),
        this.fileSystem.realpath(runtime.resolvedFileName),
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

    if (packageInstance && this.projectModules.contradictsImportTarget(resolved, moduleSpecifier, resolutionMode)) {
      return packageBoundaryEvaluationModuleSourceResolution();
    }

    // The checkout folder may be linked under the old package name. Verify
    // the actual ES entry first; a TS path, subpath or declaration alone
    // cannot substitute the new name for the old import.
    const alias = packageInstance != null
      && packageSourceScope === ResolvedEvaluationModuleSourceScope.ExternalDependency
      && !authoredCompilerPathSource && resolutionMode === ts.ModuleKind.ESNext
      && moduleSpecifier !== packageInstance.name
      && packageNameForBareModuleSpecifier(moduleSpecifier) === moduleSpecifier
      && selection?.linked === true && selection.locator != null
      && this.projectModules.isBarePackageLocator(fromAbsolute, moduleSpecifier, selection.locator)
      && this.isWorkspacePackageSource(null, packageInstance, packageInstance.name, physicalFileName, resolutionMode,
        { root: selection.locator, file: logicalFile });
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
      : this.projectModules.moduleIdentityPath(physicalFileName);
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
      // An asset path probe can stay within a known package, not establish a new package edge.
      const origin = this.inheritedOrigin(fromPackageOrigin, moduleSpecifier, candidate, physicalFileName);
      if (origin == null && (externalPackageRootForPath(candidate) != null
        || externalPackageRootForPath(physicalFileName) != null)) continue;
      if (!this.shouldAdmitResolvedSource(
        fromPackageOrigin,
        physicalFileName,
        moduleSpecifier,
        origin?.packageInstance ?? null,
        origin?.sourceScope ?? null,
        false,
      )) {
        continue;
      }
      const modulePath = this.preserveSymlinks
        ? path.resolve(candidate)
        : this.projectModules.moduleIdentityPath(physicalFileName);
      if (origin != null) {
        this.originIndex.remember(modulePath, physicalFileName, origin.packageInstance, origin.sourceScope);
      }
      return modulePath;
    }
    return null;
  }

  /** Only the completed index, never the resolver or its host caches. */
  get origins(): Pick<EvaluationPackageOriginIndex, 'read'> {
    return this.originIndex.readView();
  }

  originForModulePath(modulePath: string): ResolvedEvaluationModuleOrigin | null {
    return this.originIndex.read(modulePath);
  }

  snapshotProfile(): EvaluationPackageSourceResolverProfile {
    return this.sourceLayout.snapshotProfile();
  }

  /** Files without their own TS packageId may inherit a confined import. The project itself
   * can be open through a link: its visible node_modules root need not be the physical root. */
  private inheritedOrigin(
    from: ResolvedEvaluationModuleOrigin | null,
    specifier: string,
    logicalFile: string,
    physicalFile: string,
  ): ResolvedEvaluationModuleOrigin | null {
    const instance = from?.packageInstance;
    if (!instance || !isHostPathWithin(physicalFile, instance.physicalRootDir)) return null;
    const physicalPackage = externalPackageRootForPath(physicalFile);
    if (physicalPackage != null && !sameHostPath(physicalPackage, instance.physicalRootDir)) return null;
    const locator = externalPackageRootForPath(logicalFile);
    if (locator != null && !sameHostPath(locator, instance.physicalRootDir)) {
      const visible = instance.locatorRootDir ?? this.projectModules.moduleIdentityPath(instance.physicalRootDir);
      if (!sameHostPath(locator, visible)) return null;
    }
    return isPackageConfinedPathSpecifier(specifier) || specifier.startsWith('#')
      || isPackageSelfReferenceSpecifier(specifier, instance.name) ? from : null;
  }

  private packageSourceScope(
    external: boolean,
    packageInstance: ResolvedPackageInstance,
    fromPackageOrigin: ResolvedEvaluationModuleOrigin | null,
  ): ResolvedEvaluationModuleSourceScope {
    if (external || fromPackageOrigin?.sourceScope === ResolvedEvaluationModuleSourceScope.ExternalDependency) {
      return ResolvedEvaluationModuleSourceScope.ExternalDependency;
    }
    return this.sourceIsAuthored(packageInstance.physicalRootDir)
      ? ResolvedEvaluationModuleSourceScope.AuthoredProject
      : ResolvedEvaluationModuleSourceScope.ExternalDependency;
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
    if (!/\.[cm]?js$/u.test(sourcePath) || packageNameForBareModuleSpecifier(specifier) == null) return false;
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
    const conventionalSource = isAuthoredPackageSourceModule(resolvedFileName, root)
      && (authoredCompilerPathSource || this.sourceLayout.shouldAdmitExternalSource(root));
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

  /** A linked workspace can ship JS and templates outside src/. Require exact
   * boot evidence for each reached file without granting the caller ownership
   * or teaching declaration recovery to guess implementations beside types. */
  private isWorkspacePackageSource(
    from: ResolvedEvaluationModuleOrigin | null,
    instance: ResolvedPackageInstance,
    specifier: string,
    file: string,
    mode?: ts.ResolutionMode,
    alias?: { readonly root: string; readonly file: string },
  ): boolean {
    const root = instance.physicalRootDir;
    if (!this.workspacePackageSource || externalPackageRootForPath(file) != null || packageSourceRelativePath(file, root) == null) {
      return false;
    }
    const role = this.workspacePackageSource(this.projectModules.moduleIdentityPath(root), this.projectModules.moduleIdentityPath(file))?.role;
    if (isRelativeModuleSpecifier(specifier)) {
      return from?.packageInstance.instanceKey === instance.instanceKey
        && (role === SourceFileRole.AppSource || role === SourceFileRole.Template || role === SourceFileRole.Style);
    }
    if (role !== SourceFileRole.AppSource || mode === ts.ModuleKind.CommonJS
      || packageNameForBareModuleSpecifier(specifier) !== instance.name) return false;
    // A TS substitution for a "types" condition is not a runtime export.
    const manifest = this.sourceLayout.readPackageManifest(root);
    if (!manifest || manifest.name !== instance.name) return false;
    const target = alias == null && manifest.exports == null && specifier === instance.name
      ? manifest.module ?? manifest.main ?? './index.js'
      : simplePackageImportTarget(manifest, specifier);
    return typeof target === 'string' && !path.isAbsolute(target) && /\.[cm]?js$/u.test(target)
      && evaluationModuleHostPathKey(path.resolve(root, target)) === evaluationModuleHostPathKey(file)
      && (alias == null || (target.startsWith('./')
        && evaluationModuleHostPathKey(path.resolve(alias.root, target)) === evaluationModuleHostPathKey(alias.file)));
  }

  private sourceIsAuthored(fileName: string): boolean {
    const moduleIdentityFileName = this.projectModules.moduleIdentityPath(fileName);
    return this.authoredSources == null
      ? isHostPathWithin(moduleIdentityFileName, this.rootDir)
      : this.authoredSources.contains(moduleIdentityFileName);
  }

  private packageSourceModuleIdentityPath(
    physicalFileName: string,
    packageInstance: ResolvedPackageInstance,
  ): string {
    if (!this.preserveSymlinks) {
      return this.projectModules.moduleIdentityPath(physicalFileName);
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
