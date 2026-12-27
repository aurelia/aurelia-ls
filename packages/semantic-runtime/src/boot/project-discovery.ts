import path from 'node:path';
import ts from 'typescript';
import type { SemanticRuntimeProjectInputHost } from '../kernel/project-input.js';
import { isViteConfigPath, isWebpackConfigPath } from '../kernel/source-classification.js';
import { readCompilerConfigInput } from './compiler-config-input.js';
import {
  BootProjectDiscoveryMode,
  type ResolvedBootProjectInput,
} from './frames.js';
import {
  DiscoveryDirectory,
  readPackageName,
  readPackageManifest,
  manifestWorkspacesIncludeProject,
  safeIsDirectory,
  safeReadDirectory,
  isHostPathWithin,
} from './host-files.js';
import { AURELIA_PROJECT_CONFIGURATION_FILE_NAME } from './project-configuration.js';
import { canonicalTypeSystemPath } from '../type-system/source-file-path.js';
import {
  AuthoredSourceBoundary,
  authoredSourceExclusionsWithin,
} from './source-boundary.js';
import {
  deterministicProjectRootAdmissionOrigins,
  ProjectRootAdmissionOriginKind,
  type ProjectRootAdmissionOrigin,
  type ProjectRootMarkerAdmissionOrigin,
} from './project-root-admission.js';

const DISCOVERY_EXCLUDED_DIRECTORIES = new Set([
  'coverage',
  'dist',
  'node_modules',
  'out',
]);

const MAX_PROJECT_DISCOVERY_DEPTH = 7;

const PROJECT_ROOT_MARKERS = [
  ['package.json', ProjectRootAdmissionOriginKind.PackageJsonMarker],
  ['tsconfig.json', ProjectRootAdmissionOriginKind.TsconfigJsonMarker],
  ['jsconfig.json', ProjectRootAdmissionOriginKind.JsconfigJsonMarker],
  [AURELIA_PROJECT_CONFIGURATION_FILE_NAME, ProjectRootAdmissionOriginKind.AureliaProjectJsonMarker],
] as const;

interface DiscoveredProjectRoot {
  readonly rootDir: string;
  readonly admissionOrigins: readonly ProjectRootAdmissionOrigin[];
}

/** Discover project boundaries and retain nested package/compiler scopes that belong to their enclosing app. */
export function discoverBootProjects(
  rootDir: string,
  host: SemanticRuntimeProjectInputHost,
  mode: BootProjectDiscoveryMode | `${BootProjectDiscoveryMode}` = BootProjectDiscoveryMode.ProjectMarkers,
  excludedWorkspaceRoots: readonly string[] = [],
  projectRootHints: readonly string[] = [],
): readonly ResolvedBootProjectInput[] {
  const absoluteRoot = path.resolve(rootDir);
  const workspaceBoundary = new AuthoredSourceBoundary(absoluteRoot, excludedWorkspaceRoots);
  if (mode === BootProjectDiscoveryMode.SingleRoot) {
    return [{
      rootDir: absoluteRoot,
      excludedSourceRoots: workspaceBoundary.excludedRootDirs,
      admissionOrigins: [{ kind: ProjectRootAdmissionOriginKind.SingleRoot }],
    }];
  }
  if (mode !== BootProjectDiscoveryMode.ProjectMarkers) {
    throw new Error(`Unknown boot project discovery mode '${String(mode)}'.`);
  }

  const hintedRoots = normalizeProjectRootHints(
    absoluteRoot,
    host,
    workspaceBoundary,
    projectRootHints,
  );
  const discovery = discoverProjectRoots(host, workspaceBoundary, hintedRoots);
  const markerRoots = mergeDiscoveredProjectRoots([
    ...(discovery.workspaceScanOrigins.length === 0
      ? [{
          rootDir: absoluteRoot,
          admissionOrigins: [{ kind: ProjectRootAdmissionOriginKind.WorkspaceRootFallback }],
        } satisfies DiscoveredProjectRoot]
      : discoveredProjectRootsForMarkerOrigins(discovery.workspaceScanOrigins)),
    ...hintedRoots.map((rootDir): DiscoveredProjectRoot => ({
      rootDir,
      admissionOrigins: [{ kind: ProjectRootAdmissionOriginKind.HostProjectRootHint }],
    })),
    ...discoveredProjectRootsForMarkerOrigins(discovery.hintedScanOrigins),
  ]);
  const scopedConfigs = new Map<string, string[]>();
  const retained = new Map<string, DiscoveredProjectRoot>();
  const configs = new Map<string, ts.ParsedCommandLine | null>();
  const readConfig = (file: string): ts.ParsedCommandLine | null => {
    if (!configs.has(file)) configs.set(file, readCompilerConfigInput(host, file).parsed);
    return configs.get(file) ?? null;
  };
  for (const candidate of markerRoots) {
    // Marker roots are sorted by canonical path, so their ancestors have already been resolved.
    const ancestors: DiscoveredProjectRoot[] = [];
    let dir = candidate.rootDir;
    while (dir !== path.dirname(dir)) {
      dir = path.dirname(dir);
      const root = retained.get(canonicalTypeSystemPath(dir));
      if (root) ancestors.push(root);
      if (dir === absoluteRoot) break;
    }
    const parent = ancestors[0];
    const config = compilerConfigMarker(candidate);
    if (parent && belongsToContainingProject(host, candidate, ancestors, config, readConfig)) {
      if (config) {
        const nested = scopedConfigs.get(parent.rootDir) ?? [];
        nested.push(config);
        scopedConfigs.set(parent.rootDir, nested);
      }
    } else {
      retained.set(canonicalTypeSystemPath(candidate.rootDir), candidate);
    }
  }
  const discoveredRoots = [...retained.values()];
  const keys = discoveredRoots.map(project => projectKeyForRoot(host, absoluteRoot, project.rootDir));
  // A local marker can itself be named "dispatch:2". Don't generate that
  // ordinal for a namesake, even if its owner sorts later in the workspace.
  const reserved = new Set(keys);
  const ordinals = new Map<string, number>();
  return discoveredRoots.map((project, index) => {
    const baseKey = keys[index]!;
    let ordinal = (ordinals.get(baseKey) ?? 0) + 1;
    while (ordinal > 1 && reserved.has(`${baseKey}:${ordinal}`)) ordinal++;
    ordinals.set(baseKey, ordinal);
    const projectKey = ordinal === 1 ? baseKey : `${baseKey}:${ordinal}`;
    const nestedProjectRoots = discoveredRoots
      .map((candidate) => candidate.rootDir)
      .filter((candidate) => candidate !== project.rootDir && isHostPathWithin(candidate, project.rootDir));
    return {
      rootDir: project.rootDir,
      projectKey,
      excludedSourceRoots: [
        ...authoredSourceExclusionsWithin(project.rootDir, workspaceBoundary.excludedRootDirs),
        ...nestedProjectRoots,
      ],
      admissionOrigins: project.admissionOrigins,
      nestedCompilerConfigPaths: scopedConfigs.get(project.rootDir),
    };
  });
}

function compilerConfigMarker(project: DiscoveredProjectRoot): string | null {
  for (const kind of [ProjectRootAdmissionOriginKind.TsconfigJsonMarker, ProjectRootAdmissionOriginKind.JsconfigJsonMarker] as const) {
    for (const origin of project.admissionOrigins) {
      if (origin.kind === kind) return origin.sourceFilePath;
    }
  }
  return null;
}

function belongsToContainingProject(
  host: SemanticRuntimeProjectInputHost,
  candidate: DiscoveredProjectRoot,
  ancestors: readonly DiscoveredProjectRoot[],
  config: string | null,
  readConfig: (file: string) => ts.ParsedCommandLine | null,
): boolean {
  if (candidate.admissionOrigins.some(origin =>
    origin.kind === ProjectRootAdmissionOriginKind.HostProjectRootHint
    || origin.kind === ProjectRootAdmissionOriginKind.AureliaProjectJsonMarker)) return false;
  const hasManifest = candidate.admissionOrigins.some(origin => origin.kind === ProjectRootAdmissionOriginKind.PackageJsonMarker);
  if (hasManifest) {
    // A package.json whose only directive is Node's module format scopes .js resolution.
    // A named package, one with its own dependencies, or an invalid manifest still owns its frame.
    const manifest = readPackageManifest(host, candidate.rootDir);
    if (!manifest || (manifest.type !== 'module' && manifest.type !== 'commonjs')
      || Object.keys(manifest).some(key => key !== 'type' && key !== '$schema')) return false;
  }
  if (ancestors.some(ancestor => {
    const manifest = readPackageManifest(host, ancestor.rootDir);
    return manifest && manifestWorkspacesIncludeProject(manifest, ancestor.rootDir, candidate.rootDir);
  }) || hasBuildConfig(host, candidate.rootDir)) return false;
  if (!config) return hasManifest;

  const owner = ancestors[0]!;
  const parentConfig = compilerConfigMarker(owner);
  // An umbrella tsconfig can typecheck several independently bootable projects. Its
  // file list only proves a shared application scope alongside a containing build.
  if (!parentConfig || !hasBuildConfig(host, owner.rootDir)) return false;
  const child = readConfig(config);
  if (!child || child.errors.length > 0) return false;
  const childSources = child.fileNames.filter(file => isHostPathWithin(file, candidate.rootDir));
  if (childSources.length === 0) return false;
  const pending = [parentConfig];
  const seen = new Set<string>();
  while (pending.length > 0) {
    const file = pending.pop()!;
    const key = canonicalTypeSystemPath(file);
    if (seen.has(key)) continue;
    seen.add(key);
    // A build rooted at a solution can own source selected by one of its referenced configs.
    if (key === canonicalTypeSystemPath(config)) return true;
    const parent = readConfig(file);
    if (!parent || parent.errors.length > 0) continue;
    const ownerSources = new Set(parent.fileNames.map(canonicalTypeSystemPath));
    if (childSources.every(source => ownerSources.has(canonicalTypeSystemPath(source)))) return true;
    for (const reference of parent.projectReferences ?? []) {
      const referenced = ts.resolveProjectReferencePath(reference);
      if (isHostPathWithin(referenced, owner.rootDir)) pending.push(referenced);
    }
  }
  return false;
}

function hasBuildConfig(host: SemanticRuntimeProjectInputHost, root: string): boolean {
  return host.readDirectory(root).some(entry => (isViteConfigPath(entry) || isWebpackConfigPath(entry))
    && !host.directoryExists(path.join(root, entry)));
}

function normalizeProjectRootHints(
  workspaceRoot: string,
  host: SemanticRuntimeProjectInputHost,
  boundary: AuthoredSourceBoundary,
  hints: readonly string[],
): readonly string[] {
  const result: string[] = [];
  for (const hint of hints) {
    const absoluteHint = path.resolve(workspaceRoot, hint);
    if (!isHostPathWithin(absoluteHint, workspaceRoot)) {
      throw new Error(
        `Project root hint '${absoluteHint}' must be inside semantic-runtime workspace '${workspaceRoot}'.`,
      );
    }
    if (!boundary.contains(absoluteHint)) {
      continue;
    }
    if (!safeIsDirectory(host, absoluteHint)) {
      throw new Error(`Project root hint '${absoluteHint}' does not exist or is not a directory.`);
    }
    result.push(absoluteHint);
  }
  return uniqueProjectRoots(result);
}

function uniqueProjectRoots(roots: readonly string[]): readonly string[] {
  const rootsByIdentity = new Map<string, string>();
  for (const root of roots) {
    const absoluteRoot = path.normalize(path.resolve(root));
    const identity = canonicalTypeSystemPath(absoluteRoot);
    const existing = rootsByIdentity.get(identity);
    if (existing == null || absoluteRoot.localeCompare(existing) < 0) {
      rootsByIdentity.set(identity, absoluteRoot);
    }
  }
  return [...rootsByIdentity.values()]
    .sort((left, right) => left.localeCompare(right));
}

function discoverProjectRoots(
  host: SemanticRuntimeProjectInputHost,
  boundary: AuthoredSourceBoundary,
  hintedRoots: readonly string[],
): {
  readonly workspaceScanOrigins: readonly ProjectRootMarkerAdmissionOrigin[];
  readonly hintedScanOrigins: readonly ProjectRootMarkerAdmissionOrigin[];
} {
  const workspaceScanOrigins: ProjectRootMarkerAdmissionOrigin[] = [];
  const hintedScanOrigins: ProjectRootMarkerAdmissionOrigin[] = [];
  const minimumVisitedDepth = new Map<string, number>();

  function visit(directory: string, depth: number, projectRootHintDir: string | null, parent?: DiscoveryDirectory): void {
    if (
      depth > MAX_PROJECT_DISCOVERY_DEPTH
      || !boundary.contains(directory)
      || !host.directoryExists(directory)
    ) {
      return;
    }
    const directoryIdentity = canonicalTypeSystemPath(directory);
    const previousDepth = minimumVisitedDepth.get(directoryIdentity);
    if (previousDepth != null && previousDepth <= depth) {
      return;
    }
    // A discovery host can prove ordinary child lookups from this listing.
    // Still ask for each marker: overlays and filesystem aliases can add one.
    const here = new DiscoveryDirectory(directory, safeReadDirectory(host, directory), parent);
    if (here.revisitsAncestor(host)) return;
    minimumVisitedDepth.set(directoryIdentity, depth);
    const markerOrigins = projectRootMarkerOrigins(host, directory, projectRootHintDir);
    (projectRootHintDir == null ? workspaceScanOrigins : hintedScanOrigins).push(...markerOrigins);

    for (const entry of here.entries) {
      if (
        entry.startsWith('.') ||
        DISCOVERY_EXCLUDED_DIRECTORIES.has(entry)
      ) {
        continue;
      }
      const child = path.join(directory, entry);
      if (safeIsDirectory(host, child)) {
        visit(child, depth + 1, projectRootHintDir, here);
      }
    }
  }

  visit(boundary.rootDir, 0, null);
  for (const hintedRoot of hintedRoots) {
    visit(hintedRoot, 0, hintedRoot);
  }
  return { workspaceScanOrigins, hintedScanOrigins };
}

function projectRootMarkerOrigins(
  host: SemanticRuntimeProjectInputHost,
  directory: string,
  projectRootHintDir: string | null,
): readonly ProjectRootMarkerAdmissionOrigin[] {
  return PROJECT_ROOT_MARKERS.flatMap(([fileName, kind]) => {
    const markerPath = path.join(directory, fileName);
    return host.fileExists(markerPath) && !host.directoryExists(markerPath)
      ? [{
          kind,
          sourceFilePath: path.normalize(markerPath),
          viaProjectRootHintDir: projectRootHintDir,
        }]
      : [];
  });
}

function discoveredProjectRootsForMarkerOrigins(
  origins: readonly ProjectRootMarkerAdmissionOrigin[],
): readonly DiscoveredProjectRoot[] {
  return origins.map((origin) => ({
    rootDir: path.dirname(origin.sourceFilePath),
    admissionOrigins: [origin],
  }));
}

function mergeDiscoveredProjectRoots(
  roots: readonly DiscoveredProjectRoot[],
): readonly DiscoveredProjectRoot[] {
  const rootsByIdentity = new Map<string, { rootDir: string; origins: ProjectRootAdmissionOrigin[] }>();
  for (const root of roots) {
    const absoluteRoot = path.normalize(path.resolve(root.rootDir));
    const identity = canonicalTypeSystemPath(absoluteRoot);
    const existing = rootsByIdentity.get(identity);
    if (existing == null) {
      rootsByIdentity.set(identity, { rootDir: absoluteRoot, origins: [...root.admissionOrigins] });
      continue;
    }
    if (absoluteRoot.localeCompare(existing.rootDir) < 0) {
      existing.rootDir = absoluteRoot;
    }
    existing.origins.push(...root.admissionOrigins);
  }
  return [...rootsByIdentity.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, root]) => ({
      rootDir: root.rootDir,
      admissionOrigins: deterministicProjectRootAdmissionOrigins(root.origins),
    }));
}

function projectKeyForRoot(host: SemanticRuntimeProjectInputHost, workspaceRoot: string, projectRoot: string): string {
  return sanitizeProjectKey(readPackageName(host, projectRoot) ?? relativeProjectPath(workspaceRoot, projectRoot));
}

function relativeProjectPath(workspaceRoot: string, projectRoot: string): string {
  const relative = path.relative(workspaceRoot, projectRoot).replace(/\\/g, '/');
  return relative.length === 0 ? path.basename(projectRoot) : relative;
}

function sanitizeProjectKey(value: string): string {
  const sanitized = value.replace(/[^a-zA-Z0-9_.:@/-]+/g, '-').replace(/^-+|-+$/g, '');
  return sanitized.length === 0 ? 'project' : sanitized;
}
