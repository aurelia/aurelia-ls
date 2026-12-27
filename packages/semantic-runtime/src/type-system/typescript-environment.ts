import path from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
import type { SemanticRuntimeProjectInputHost } from '../kernel/project-input.js';
import { hostPathExists } from '../boot/host-files.js';

const requireFromThisModule = createRequire(import.meta.url);

/** Relationship between the TypeScript module used by semantic-runtime and the app workspace's visible TypeScript package. */
export enum TypeSystemTypeScriptVersionRelation {
  /** The workspace manifest matches both the loaded compiler version and the package location. */
  SamePackage = 'same-package',
  /** The analyzer and workspace resolve different TypeScript packages with the same version. */
  SameVersionDifferentPackage = 'same-version-different-package',
  /** The workspace TypeScript package was found but has a different version from the analyzer module. */
  DifferentVersion = 'different-version',
  /** No workspace TypeScript package was found by walking upward from the project/workspace roots. */
  WorkspaceNotFound = 'workspace-not-found',
}

export interface TypeSystemTypeScriptPackageSummary {
  readonly version: string;
  readonly packageJsonPath: string | null;
}

export interface TypeSystemTypeScriptEnvironment {
  readonly analyzer: TypeSystemTypeScriptPackageSummary;
  readonly workspace: TypeSystemTypeScriptPackageSummary | null;
  readonly versionRelation: TypeSystemTypeScriptVersionRelation;
}

/** Read the TypeScript compiler environment for this checker epoch without changing module resolution. */
export function readTypeSystemTypeScriptEnvironment(
  projectRootDir: string,
  workspaceRootDir: string,
  host: SemanticRuntimeProjectInputHost,
): TypeSystemTypeScriptEnvironment {
  // The compiler is the loaded module. Only the workspace side is mutable
  // project input, including a nearer package appearing or a junction moving.
  const analyzer = { version: ts.version, packageJsonPath: resolveAnalyzerTypeScriptPackageJsonPath() };
  const workspace = readWorkspaceTypeScriptPackage(host, projectRootDir)
    ?? readWorkspaceTypeScriptPackage(host, workspaceRootDir);
  return {
    analyzer,
    workspace,
    versionRelation: typeScriptVersionRelation(host, analyzer, workspace),
  };
}

function typeScriptVersionRelation(
  host: SemanticRuntimeProjectInputHost,
  analyzer: TypeSystemTypeScriptPackageSummary,
  workspace: TypeSystemTypeScriptPackageSummary | null,
): TypeSystemTypeScriptVersionRelation {
  if (workspace == null) {
    return TypeSystemTypeScriptVersionRelation.WorkspaceNotFound;
  }
  const sameLocation = analyzer.packageJsonPath != null
    && workspace.packageJsonPath != null
    && normalizeComparablePackagePath(analyzer.packageJsonPath) === normalizeComparablePackagePath(host.realpath(workspace.packageJsonPath));
  // Reinstalling at the same path does not replace the module already in memory.
  if (workspace.version !== analyzer.version) return TypeSystemTypeScriptVersionRelation.DifferentVersion;
  return sameLocation
    ? TypeSystemTypeScriptVersionRelation.SamePackage
    : TypeSystemTypeScriptVersionRelation.SameVersionDifferentPackage;
}

function normalizeComparablePackagePath(packageJsonPath: string): string {
  const normalized = path.resolve(packageJsonPath);
  return ts.sys.useCaseSensitiveFileNames ? normalized : normalized.toLowerCase();
}

function resolveAnalyzerTypeScriptPackageJsonPath(): string | null {
  try {
    return requireFromThisModule.resolve('typescript/package.json');
  } catch {
    return null;
  }
}

function readWorkspaceTypeScriptPackage(
  host: SemanticRuntimeProjectInputHost,
  rootDir: string,
): TypeSystemTypeScriptPackageSummary | null {
  const packageJsonPath = findAncestorPackageJson(host, rootDir, path.join('node_modules', 'typescript', 'package.json'));
  if (packageJsonPath == null) {
    return null;
  }
  const version = readPackageJsonVersion(host.readFile(packageJsonPath));
  return version == null
    ? null
    : {
      version,
      packageJsonPath,
    };
}

function findAncestorPackageJson(
  host: SemanticRuntimeProjectInputHost,
  rootDir: string,
  relativePackageJsonPath: string,
): string | null {
  let current = path.resolve(rootDir);
  while (true) {
    const candidate = path.join(current, relativePackageJsonPath);
    if (hostPathExists(host, candidate)) {
      return candidate;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

function readPackageJsonVersion(text: string | undefined): string | null {
  if (text == null) return null;
  try {
    const parsed = JSON.parse(text) as { readonly version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.length > 0
      ? parsed.version
      : null;
  } catch {
    return null;
  }
}
