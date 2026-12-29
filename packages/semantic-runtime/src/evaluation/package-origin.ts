import path from 'node:path';
import type ts from 'typescript';

import { isHostPathWithin } from '../boot/host-files.js';
import { projectModuleHostPathKey } from '../project-analysis/package-identity.js';
import type { ResolvedPackageInstance } from '../project-analysis/package-identity.js';
import { normalizeModuleKey } from './module-graph.js';

export { ResolvedPackageInstance, ResolvedPackageOwner } from '../project-analysis/package-identity.js';

/** Relationship of one resolved package module to the current semantic project source world. */
export const enum ResolvedEvaluationModuleSourceScope {
  AuthoredProject = 'authored-project',
  ExternalDependency = 'external-dependency',
}

/** Exact package export-condition bridge retained when declaration, authored source, and runtime modules diverge. */
export class ResolvedEvaluationModuleBuildLink {
  constructor(
    readonly containingFile: string,
    readonly moduleSpecifier: string,
    readonly resolutionMode: ts.ResolutionMode | null,
    readonly logicalDeclarationPath: string,
    readonly physicalDeclarationPath: string,
    readonly logicalSourcePath: string,
    readonly physicalSourcePath: string,
    readonly logicalRuntimePath: string,
    readonly physicalRuntimePath: string,
  ) {}
}

type DirectImport = Pick<ResolvedEvaluationModuleBuildLink, 'containingFile' | 'moduleSpecifier' | 'logicalRuntimePath'>;

/** Package provenance for one evaluator module, independent from exact boot ownership/editability. */
export class ResolvedEvaluationModuleOrigin {
  constructor(
    readonly packageInstance: ResolvedPackageInstance,
    readonly packageRelativePath: string,
    readonly sourceScope: ResolvedEvaluationModuleSourceScope,
    readonly buildLinks: readonly ResolvedEvaluationModuleBuildLink[] = [],
    /** Bare imports resolved straight to JS; they have no declaration/build bridge. */
    readonly directImports: readonly DirectImport[] = [],
  ) {}
}

/** Case-aware absolute host key shared by evaluator origin production and downstream lookup. */
export function evaluationModuleHostPathKey(fileName: string): string {
  return projectModuleHostPathKey(fileName);
}

export function evaluationModuleKey(rootDir: string, modulePath: string): string {
  const absolute = path.isAbsolute(modulePath) ? modulePath : path.resolve(rootDir, modulePath);
  return evaluationModuleHostPathKey(absolute);
}

/** Identity-mode-aware origins scoped to one exact module-resolution proof. */
export class EvaluationPackageOriginIndex {
  private readonly importKeys = new WeakMap<readonly unknown[], Set<string>>();
  private readonly originsByModulePath = new Map<string, ResolvedEvaluationModuleOrigin>();

  constructor(
    private readonly rootDir: string,
    private readonly preserveSymlinks: boolean,
  ) {}

  read(modulePath: string): ResolvedEvaluationModuleOrigin | null {
    return this.originsByModulePath.get(evaluationModuleKey(this.rootDir, modulePath)) ?? null;
  }

  /** Follow registrations during this build, but don't retain the
   * transient import membership sets when a later graph reuses its links. */
  readView(): Pick<EvaluationPackageOriginIndex, 'read'> {
    const root = this.rootDir;
    const origins = this.originsByModulePath;
    return { read: key => origins.get(evaluationModuleKey(root, key)) ?? null };
  }

  remember(
    moduleFileName: string,
    physicalFileName: string,
    packageInstance: ResolvedPackageInstance,
    sourceScope: ResolvedEvaluationModuleSourceScope,
    buildLink: ResolvedEvaluationModuleBuildLink | null = null,
    directImport: DirectImport | null = null,
  ): ResolvedEvaluationModuleOrigin {
    if (!isHostPathWithin(physicalFileName, packageInstance.physicalRootDir)) {
      throw new Error(
        `Resolved package module '${physicalFileName}' is outside package root '${packageInstance.physicalRootDir}'.`,
      );
    }
    const moduleKey = evaluationModuleKey(this.rootDir, moduleFileName);
    const physicalKey = evaluationModuleKey(this.rootDir, physicalFileName);
    const existing = this.originsByModulePath.get(moduleKey)
      ?? (this.preserveSymlinks ? undefined : this.originsByModulePath.get(physicalKey));
    if (existing != null) {
      if (existing.packageInstance.instanceKey !== packageInstance.instanceKey) {
        throw new Error(
          `Evaluation module '${moduleFileName}' resolved through conflicting package instances `
          + `'${existing.packageInstance.instanceKey}' and '${packageInstance.instanceKey}'.`,
        );
      }
      if (existing.sourceScope !== sourceScope) {
        throw new Error(
          `Evaluation module '${moduleFileName}' resolved with conflicting package source scopes `
          + `'${existing.sourceScope}' and '${sourceScope}'.`,
        );
      }
      const buildLinks = this.retainImport(existing.buildLinks, buildLink, evaluationModuleBuildLinkKey);
      const directImports = this.retainImport(existing.directImports, directImport, directImportKey);
      const retained = buildLinks === existing.buildLinks && directImports === existing.directImports
        ? existing
        : new ResolvedEvaluationModuleOrigin(
            existing.packageInstance,
            existing.packageRelativePath,
            existing.sourceScope,
            buildLinks,
            directImports,
          );
      this.originsByModulePath.set(moduleKey, retained);
      if (!this.preserveSymlinks) {
        this.originsByModulePath.set(physicalKey, retained);
      }
      return retained;
    }
    const origin = new ResolvedEvaluationModuleOrigin(
      packageInstance,
      normalizeModuleKey(path.relative(packageInstance.physicalRootDir, physicalFileName)),
      sourceScope,
      buildLink == null ? [] : [buildLink],
      directImport == null ? [] : [directImport],
    );
    this.originsByModulePath.set(moduleKey, origin);
    if (!this.preserveSymlinks) {
      this.originsByModulePath.set(physicalKey, origin);
    }
    return origin;
  }

  /** Preserve every published array. Move its membership index to the
   * successor; a second branch off the old origin builds its own index. */
  private retainImport<T>(prior: readonly T[], candidate: T | null, identify: (edge: T) => string): readonly T[] {
    if (candidate == null) return prior;
    const keys = this.importKeys.get(prior) ?? new Set(prior.map(identify));
    const key = identify(candidate);
    if (keys.has(key)) return prior;
    const next = [...prior, candidate];
    this.importKeys.delete(prior);
    keys.add(key);
    this.importKeys.set(next, keys);
    return next;
  }
}

function directImportKey(edge: DirectImport): string {
  return JSON.stringify([edge.moduleSpecifier, projectModuleHostPathKey(edge.containingFile)]);
}

function evaluationModuleBuildLinkKey(link: ResolvedEvaluationModuleBuildLink): string {
  return [
    projectModuleHostPathKey(link.containingFile),
    link.moduleSpecifier,
    link.resolutionMode ?? 'none',
    projectModuleHostPathKey(link.logicalDeclarationPath),
    projectModuleHostPathKey(link.physicalDeclarationPath),
    projectModuleHostPathKey(link.logicalSourcePath),
    projectModuleHostPathKey(link.physicalSourcePath),
    projectModuleHostPathKey(link.logicalRuntimePath),
    projectModuleHostPathKey(link.physicalRuntimePath),
  ].join('\0');
}
