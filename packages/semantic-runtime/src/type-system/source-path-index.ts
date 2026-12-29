import path from 'node:path';
import type ts from 'typescript';

import type { ProjectBootFrame, SourceFileAdmission } from '../boot/frames.js';
import type { StaticProjectEvaluationResult } from '../evaluation/project-evaluation.js';
import { normalizeHostPath, type SourceSpanSite } from '../kernel/source-address.js';
import type { TypeSystemProject } from './project.js';
import { canonicalTypeSystemPath } from './source-file-path.js';
import { canonicalTypeSystemRelativePath } from './source-file-path.js';

/** Index exact boot admissions by their canonical project-relative host identity. */
export function typeSystemBootSourceAdmissionIndex(
  project: ProjectBootFrame,
): ReadonlyMap<string, SourceFileAdmission> {
  return project.sourceOwnership.readAdmissionsByCanonicalHostPath();
}

/**
 * Index every evaluator-known admission for checker identity and role projection.
 *
 * Boot admissions remain the authored ownership authority. This broader index exists only so a physical dependency
 * already admitted by the evaluator reuses that project-qualified address when the checker later projects it.
 */
export function typeSystemEvaluationSourceAdmissionIndex(
  project: ProjectBootFrame,
  evaluation: StaticProjectEvaluationResult,
): ReadonlyMap<string, SourceFileAdmission> {
  const admissions = new Map(typeSystemBootSourceAdmissionIndex(project));
  for (const source of evaluation.sources) {
    indexTypeSystemSourceAdmission(admissions, project, source.admission);
    if (source.sourceFile != null) {
      admissions.set(canonicalTypeSystemPath(source.sourceFile.fileName), source.admission);
    }
  }
  return admissions;
}

function indexTypeSystemSourceAdmission(
  admissions: Map<string, SourceFileAdmission>,
  project: ProjectBootFrame,
  source: SourceFileAdmission,
): void {
  admissions.set(canonicalTypeSystemPath(path.resolve(project.rootDir, source.path)), source);
}

/** The boot-admission join belongs to one exact Program, including its misses. */
export interface AdmittedProgramSources {
  readonly lookup: (projectPath: string) => ts.SourceFile | null | undefined;
  readonly byProgramPath: ReadonlyMap<string, string>;
}

/** Build a project-source lookup for TypeScript Program source files in the current checker epoch. */
export function typeSystemSourcePathIndex(
  project: ProjectBootFrame,
  typeSystem: TypeSystemProject,
): ReadonlyMap<string, string> {
  return typeSystem.readAdmittedProgramSources(project.sourceFiles).byProgramPath;
}

/** Normalize a TypeScript source-file name for checker-epoch path maps. */
export function normalizeTypeSystemSourceFileName(fileName: string): string {
  const normalized = normalizeHostPath(fileName);
  return path.isAbsolute(normalized)
    ? canonicalTypeSystemPath(normalized)
    : canonicalTypeSystemRelativePath(normalized);
}

/**
 * Keep a checker-only source scan for the lifetime of the exact Program and its
 * admitted files. Not suitable for evaluator nodes, configuration, framework
 * selection, or published values. A fresh overlay has a distinct checker.
 */
export function checkerSourceSites<T extends SourceSpanSite>(
  read: (
    source: SourceFileAdmission,
    file: ts.SourceFile,
    typeSystem: TypeSystemProject,
    paths: ReadonlyMap<string, string>,
  ) => readonly T[],
): (project: ProjectBootFrame, typeSystem: TypeSystemProject) => readonly T[] {
  const cache = new WeakMap<AdmittedProgramSources, readonly T[]>();
  return (project, typeSystem) => {
    const admitted = typeSystem.readAdmittedProgramSources(project.sourceFiles);
    const prior = cache.get(admitted);
    if (prior) return prior;
    const sites = project.sourceFiles.flatMap(source => {
      const file = admitted.lookup(source.path);
      return file == null ? [] : read(source, file, typeSystem, admitted.byProgramPath);
    });
    // The scanner seals any nested owned data. Never freeze Program nodes.
    for (const site of sites) Object.freeze(site);
    cache.set(admitted, Object.freeze(sites));
    return sites;
  };
}
