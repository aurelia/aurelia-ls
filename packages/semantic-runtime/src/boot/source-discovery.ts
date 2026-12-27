import {
  extname,
  join,
  relative,
} from 'node:path';
import type { SemanticRuntimeProjectInputHost } from '../kernel/project-input.js';
import {
  inferSourceFileRole,
  inferSourceLanguage,
} from '../kernel/source-classification.js';
import {
  SourceDiscoveryResult,
  type BootSourceFileInput,
} from './frames.js';
import type { AuthoredSourceBoundary } from './source-boundary.js';
import { canonicalTypeSystemPath, isTypeSystemPathAtOrUnder } from '../type-system/source-file-path.js';
import { configuredViteOutputRoot } from './generated-output.js';
import { DiscoveryDirectory } from './host-files.js';
import type { ProjectCompilerOptionsResult } from './project-compiler-options.js';

const DEFAULT_SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.html',
  '.css',
  '.json',
]);

const DEFAULT_OUTPUT_DIRECTORIES = new Set([
  'coverage',
  'dist',
  'out',
]);

const DEFAULT_EXCLUDED_DIRECTORIES = new Set([...DEFAULT_OUTPUT_DIRECTORIES, 'node_modules']);

export interface SourceDiscoveryOptions {
  /** File extensions to admit during boot source discovery. */
  readonly extensions?: ReadonlySet<string>;
  /** Directory names to skip without interpreting config yet. */
  readonly excludedDirectories?: ReadonlySet<string>;
  /** Optional maximum admitted source files before discovery stops. */
  readonly maxFiles?: number | null;
}

interface SourceDiscoveryFrame {
  readonly host: SemanticRuntimeProjectInputHost;
  readonly rootDir: string;
  readonly boundary: AuthoredSourceBoundary;
  readonly extensions: ReadonlySet<string>;
  readonly excludedDirectories: ReadonlySet<string> | undefined;
  readonly outputRoots: ReadonlySet<string>;
  readonly explicitFileNames: ReadonlySet<string>;
  readonly maxFiles: number | null;
  readonly admitted: BootSourceFileInput[];
  truncated: boolean;
  skippedDirectoryCycle: boolean;
}

/** Filesystem source discovery used only to admit candidate inputs into the kernel. */
export function discoverSourceFiles(
  host: SemanticRuntimeProjectInputHost,
  rootDir: string,
  boundary: AuthoredSourceBoundary,
  options: SourceDiscoveryOptions = {},
  compilerOptions?: ProjectCompilerOptionsResult,
): SourceDiscoveryResult {
  if (!host.directoryExists(rootDir)) {
    return new SourceDiscoveryResult(rootDir, [], false, false, options.maxFiles ?? null);
  }
  const configured = compilerOptions?.configuredProjects ?? [];
  const outputRoots = new Set([
    configuredViteOutputRoot(host, rootDir),
    ...configured.flatMap(project => [project.options.outDir, project.options.declarationDir]),
  ].filter((root): root is string => root != null).map(canonicalTypeSystemPath));
  const frame: SourceDiscoveryFrame = {
    host,
    rootDir,
    boundary,
    extensions: options.extensions ?? DEFAULT_SOURCE_EXTENSIONS,
    excludedDirectories: options.excludedDirectories,
    outputRoots,
    explicitFileNames: new Set(configured.flatMap(project => project.explicitFileNames)),
    maxFiles: options.maxFiles ?? null,
    admitted: [],
    truncated: false,
    skippedDirectoryCycle: false,
  };
  visitSourceDiscoveryDirectory(frame, rootDir);
  return new SourceDiscoveryResult(
    rootDir, frame.admitted, true, frame.truncated || frame.skippedDirectoryCycle, frame.maxFiles, frame.skippedDirectoryCycle,
  );
}

function visitSourceDiscoveryDirectory(frame: SourceDiscoveryFrame, directory: string, parent?: DiscoveryDirectory): void {
  if (sourceDiscoveryShouldStop(frame, directory)) {
    return;
  }

  const entries = [...frame.host.readDirectory(directory)]
    .sort((left, right) => left.localeCompare(right));
  const here = new DiscoveryDirectory(directory, entries, parent);
  if (here.revisitsAncestor(frame.host)) {
    // Keep checking siblings, but never offer complete edit coverage for
    // an omitted alias: it can carry its own overlay or resolution context.
    frame.skippedDirectoryCycle = true;
    return;
  }

  for (const entryName of entries) {
    if (sourceDiscoveryShouldStop(frame)) {
      return;
    }
    const entryPath = join(directory, entryName);
    if (frame.host.directoryExists(entryPath)) {
      visitChildSourceDirectory(frame, here, entryName);
    } else {
      admitSourceFileEntry(frame, entryPath);
    }
  }
}

function sourceDiscoveryShouldStop(frame: SourceDiscoveryFrame, directory: string | null = null): boolean {
  if (directory != null && !frame.boundary.contains(directory)) {
    return true;
  }
  if (frame.maxFiles != null && frame.admitted.length >= frame.maxFiles) {
    frame.truncated = true;
    return true;
  }
  return false;
}

function visitChildSourceDirectory(
  frame: SourceDiscoveryFrame,
  directory: DiscoveryDirectory,
  entryName: string,
): void {
  const child = join(directory.path, entryName);
  if (frame.outputRoots.size) {
    const childKey = canonicalTypeSystemPath(child);
    if (frame.outputRoots.has(childKey)) {
      return admitExplicitOutputFiles(frame, [childKey]);
    }
    // The default prune can precede a declared output (e.g. dist/client).
    // Probe only named files in that output, never its siblings or the whole tree.
    if (frame.excludedDirectories == null && DEFAULT_OUTPUT_DIRECTORIES.has(entryName)) {
      const nested = [...frame.outputRoots].filter(root => isTypeSystemPathAtOrUnder(root, childKey));
      if (nested.length) admitExplicitOutputFiles(frame, nested);
      return;
    }
  }
  const excluded = frame.excludedDirectories ?? DEFAULT_EXCLUDED_DIRECTORIES;
  if (!entryName.startsWith('.') && !excluded.has(entryName)) {
    visitSourceDiscoveryDirectory(frame, child, directory);
  }
}

function admitExplicitOutputFiles(frame: SourceDiscoveryFrame, roots: readonly string[]): void {
  // Walk the names once: compiler and Vite outputs can overlap.
  for (const fileName of frame.explicitFileNames) {
    const key = canonicalTypeSystemPath(fileName);
    if (!roots.some(root => isTypeSystemPathAtOrUnder(key, root)) || !frame.boundary.contains(fileName)) continue;
    if (sourceDiscoveryShouldStop(frame)) return;
    admitSourceFileEntry(frame, fileName);
  }
}

function admitSourceFileEntry(
  frame: SourceDiscoveryFrame,
  absolutePath: string,
): void {
  // Only capture existence as a workspace input if it can change admission.
  if (!frame.extensions.has(extname(absolutePath).toLowerCase()) || !frame.host.fileExists(absolutePath)) {
    return;
  }
  const projectPath = relative(frame.rootDir, absolutePath).replace(/\\/g, '/');
  frame.admitted.push({
    path: projectPath,
    language: inferSourceLanguage(projectPath),
    role: inferSourceFileRole(projectPath),
    note: 'Admitted by boot source discovery.',
  });
}
