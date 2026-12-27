import { accessSync, constants, opendirSync, readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import path from "node:path";
import type { SemanticRuntimeProjectInputHost, SemanticRuntimeSourceTextOverlay } from "./project-input.js";

/** Match TypeScript's file lookup, including following links. A directory
 * named like a module must not hide a later resolution candidate. */
export function diskFileExists(file: string): boolean {
  try {
    return statSync(file, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

export function diskDirectoryExists(directory: string): boolean {
  try {
    return statSync(directory, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch {
    return false;
  }
}

export function diskRealpath(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    return path.resolve(file).replace(/\\/g, "/");
  }
}

/** Evidence for one synchronous validation only. A listing is not a
 * source-membership decision. Keep links, non-ordinary names and uncertain
 * filesystems on the normal path; an editor overlay always takes precedence. */
export class DirectoryEvidence {
  readonly #listings = new Map<string, Listing | null>();

  read(directory: string): readonly string[] | undefined {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      // A type lookup may fail even when listing just the names would work.
      this.#listings.set(directory, null);
      return undefined;
    }
    const names: string[] = [];
    this.index(directory, entries, names);
    return names.sort((left, right) => left.localeCompare(right));
  }

  /** A large directory must not turn a few existence checks into an
   * unbounded walk. Never reuse this listing outside the current run. */
  static siblings(directory: string, count: number, resolvePaths = false): DirectoryEvidence | undefined {
    if (isUncPath(directory)) return undefined;
    const limit = Math.min(512, 4 * count);
    const entries: Dirent[] = [];
    let physicalParent: string | undefined;
    try {
      // Pin the physical path for this observation only. A junction can
      // switch and return while a stream is open; do not sample its
      // temporary target between two matching parent observations.
      const target = realpathSync.native(directory);
      if (isUncPath(target)) return undefined;
      const before = statSync(target, { bigint: true });
      if (!before.isDirectory() || before.ino === 0n) return undefined;
      const stream = opendirSync(target, { bufferSize: limit + 1 });
      try {
        for (;;) {
          const entry = stream.readSync();
          if (!entry) break;
          if (entries.length >= limit) return undefined;
          entries.push(entry);
        }
      } finally {
        stream.closeSync();
      }
      if (resolvePaths) {
        // Even a stable directory inode cannot prove the spelling of an
        // ancestor or the location of a renamed parent.
        if (realpathSync.native(directory) !== target) return undefined;
        physicalParent = target;
      }
      // Ordinary directory identity changes can veto the observation.
      // Metadata is never positive or negative evidence for a child.
      const after = statSync(directory, { bigint: true });
      if (before.dev !== after.dev || before.ino !== after.ino
        || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) return undefined;
    } catch {
      return undefined;
    }
    const evidence = new DirectoryEvidence();
    evidence.index(directory, entries, undefined, physicalParent);
    return evidence;
  }

  private index(directory: string, entries: readonly Dirent[], names?: string[], physicalParent?: string): void {
    const present = new Set<string>();
    const kinds = new Map<string, "file" | "directory">();
    let complete = !isUncPath(directory);
    for (const entry of entries) {
      names?.push(entry.name);
      if (!ordinaryName(entry.name)) complete = false;
      present.add(entry.name.toLowerCase());
      if (entry.isFile()) kinds.set(entry.name, "file");
      // Only a new sibling sample (no names sink) can attest to the
      // directory kind. An earlier directory-entries read cannot.
      else if (!names && entry.isDirectory()) kinds.set(entry.name, "directory");
    }
    this.#listings.set(directory, complete ? {
      present, kinds, physicalParent: present.size === entries.length ? physicalParent : undefined,
    } : null);
  }

  /** Existence only, never evidence of readability or a particular real path. */
  fileExists(file: string): boolean | undefined {
    return this.lookup(file, "file");
  }

  /** Only a fresh sibling sample can supply a positive directory answer.
   * Never infer that a folder still exists from an earlier walk through it. */
  directoryExists(directory: string): boolean | undefined {
    return this.lookup(directory, "directory");
  }

  /** Compose only an exact regular leaf with its freshly resolved parent.
   * Never infer the path of a link, a miss, or a differently spelled file. */
  realpath(file: string): string | undefined {
    const parent = this.#listings.get(path.dirname(file))?.physicalParent;
    if (!parent || !this.fileExists(file)) return undefined;
    const resolved = path.join(parent, path.basename(file));
    if (process.permission && !process.permission.has("fs.read", resolved)) return undefined;
    if (process.platform === "win32") {
      if (file.length >= 260 || resolved.length >= 260 || !/^[a-z]:\\/i.test(resolved)) return undefined;
    } else if (Buffer.byteLength(file) >= 1024 || Buffer.byteLength(resolved) >= 1024) return undefined;
    return resolved;
  }

  private lookup(file: string, kind: "file" | "directory"): boolean | undefined {
    const parent = path.dirname(file);
    const listing = this.#listings.get(parent);
    if (!listing) return undefined;
    const leaf = path.basename(file);
    if (!ordinaryName(leaf) || (process.permission && !process.permission.has("fs.read", file))) return undefined;
    const type = listing.kinds.get(leaf);
    if (type !== undefined) {
      if (type !== kind) return false;
      // POSIX directory read permission does not imply search permission.
      // A Windows reparse point is deliberately not treated as a file.
      listing.searchable ??= canSearch(parent);
      return listing.searchable ? true : undefined;
    }
    if (listing.present.has(leaf.toLowerCase())) return undefined;
    // Alternate names are not enumerated on Windows. Do not infer the
    // absence of any name which could be an 8.3 alias.
    if (process.platform === "win32" && /^[^.]{1,8}(?:\.[^.]{1,3})?$/.test(leaf)) return undefined;
    return false;
  }

  isOrdinaryFile(file: string): boolean {
    return (!process.permission || process.permission.has("fs.read", file))
      && this.#listings.get(path.dirname(file))?.kinds.get(path.basename(file)) === "file";
  }
}

interface Listing {
  readonly present: ReadonlySet<string>;
  readonly kinds: ReadonlyMap<string, "file" | "directory">;
  readonly physicalParent: string | undefined;
  searchable?: boolean;
}

function isUncPath(directory: string): boolean {
  return directory.startsWith("\\\\") || directory.startsWith("//");
}

function canSearch(directory: string): boolean {
  try {
    accessSync(directory, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Case folding of non-ASCII names, device/stream syntax, trailing dot or
// space and generated DOS aliases need the OS lookup, not a string guess.
function ordinaryName(name: string): boolean {
  return /^[a-z0-9._@ -]+$/i.test(name)
    && !/[. ]$/.test(name)
    && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name);
}

/** A short-lived physical sample for the default disk host or a host explicitly
 * opting in. Use the owning host for every fallback and watcher observation. */
export function directoryInputView(
  host: SemanticRuntimeProjectInputHost,
  use: "discovery" | "validation",
  overlay: SemanticRuntimeSourceTextOverlay | null,
  checkpoint: (() => void) | null,
  prototype: SemanticRuntimeProjectInputHost,
  observeExistence: (file: string, found: boolean) => boolean,
  observeRealpath: (file: string, resolved: string) => string,
): SemanticRuntimeProjectInputHost {
  const directories = new DirectoryEvidence();
  const scalar = (file: string) => {
    const found = directories.fileExists(file);
    if (found === undefined) return host.fileExists(file);
    checkpoint?.();
    return observeExistence(file, overlay?.fileExists(file) ?? found);
  };
  const scalarDirectory = (directory: string) => {
    if (!directories.isOrdinaryFile(directory)) return host.directoryExists(directory);
    checkpoint?.();
    return false;
  };
  const scalarRealpath = (file: string) => host.realpath(file);
  const view: SemanticRuntimeProjectInputHost = {
    readDirectory: directory => {
      checkpoint?.();
      return directories.read(directory) ?? host.readDirectory(directory);
    },
    directoryExists: scalarDirectory,
    fileExists: scalar,
    readFile: file => host.readFile(file),
    realpath: scalarRealpath,
    matchFiles: (...args) => host.matchFiles(...args),
  };
  if (use === "discovery") return view;
  view.sampleSiblingRealpath = (directory, files, check) => {
    if (scalarRealpath !== view.realpath || host.realpath !== prototype.realpath) return null;
    const evidence = checkRun(files, check) ? DirectoryEvidence.siblings(directory, files.length, true) : undefined;
    const targets = files.map(file => evidence?.realpath(file) ?? diskRealpath(file));
    return targets.map((target, i) => observeRealpath(files[i]!, target));
  };
  view.sampleDirectoryExistence = (paths, check) => {
    if (scalarDirectory !== view.directoryExists || host.directoryExists !== prototype.directoryExists) return null;
    // Sorted receipts interleave children of each folder with its siblings.
    // Keep the walk's existing ordinary-file negatives; only count paths
    // that would otherwise each require a stat.
    const groups = new Map<string, { count: number; sample?: DirectoryEvidence | null }>();
    let useful = false;
    for (const file of paths) {
      if (directories.isOrdinaryFile(file)) continue;
      const parent = path.dirname(file);
      const group = groups.get(parent);
      if (!group) groups.set(parent, { count: 1 });
      else if (++group.count >= 10) useful = true;
    }
    if (!useful) return null;
    const eligible = checkRun(paths, check);
    return paths.map(file => {
      if (!eligible) return diskDirectoryExists(file);
      const parent = path.dirname(file);
      const group = groups.get(parent);
      if (!group || group.count < 10) {
        return !directories.isOrdinaryFile(file) && diskDirectoryExists(file);
      }
      // The fresh sample supersedes even earlier file-type negatives at
      // this parent. A failed sample must fall back to a live stat.
      if (group.sample === undefined) group.sample = DirectoryEvidence.siblings(parent, group.count) ?? null;
      return group.sample?.directoryExists(file) ?? diskDirectoryExists(file);
    });
  };
  view.sampleSiblingExistence = (directory, files, check) => {
    if (scalar !== view.fileExists || host.fileExists !== prototype.fileExists) return null;
    const eligible = checkRun(files, check);
    const overlays = files.map(file => overlay?.fileExists(file));
    const evidence = eligible && overlays.every(value => value === undefined)
      ? DirectoryEvidence.siblings(directory, files.length) : undefined;
    return files.map((file, i) => observeExistence(
      file, overlays[i] ?? evidence?.fileExists(file) ?? diskFileExists(file),
    ));
  };
  return view;

  // A late change at even the last checkpoint precedes the physical sample.
  function checkRun(files: readonly string[], check: (index: number) => boolean): boolean {
    let eligible = true;
    for (let index = 0; index < files.length; index++) {
      if (!check(index)) eligible = false;
      checkpoint?.();
    }
    return eligible;
  }
}
