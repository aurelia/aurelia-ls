import { accessSync, constants, readdirSync } from "node:fs";
import path from "node:path";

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
    const present = new Set<string>();
    const files = new Set<string>();
    let complete = !directory.startsWith("\\\\") && !directory.startsWith("//");
    for (const entry of entries) {
      names.push(entry.name);
      if (!ordinaryName(entry.name)) complete = false;
      present.add(entry.name.toLowerCase());
      if (entry.isFile()) files.add(entry.name);
    }
    this.#listings.set(directory, complete ? { present, files } : null);
    return names.sort((left, right) => left.localeCompare(right));
  }

  /** Existence only, never evidence of readability or a particular real path. */
  fileExists(file: string): boolean | undefined {
    const parent = path.dirname(file);
    const listing = this.#listings.get(parent);
    if (!listing) return undefined;
    const leaf = path.basename(file);
    if (!ordinaryName(leaf) || (process.permission && !process.permission.has("fs.read", file))) return undefined;
    if (listing.files.has(leaf)) {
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
      && this.#listings.get(path.dirname(file))?.files.has(path.basename(file)) === true;
  }
}

interface Listing {
  readonly present: ReadonlySet<string>;
  readonly files: ReadonlySet<string>;
  searchable?: boolean;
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
