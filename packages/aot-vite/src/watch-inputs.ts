import { lstatSync, mkdtempSync, realpathSync, rmdirSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { AotViteError } from "./aot-vite-error.js";
import { conventionsEntry } from "./compiler-target.js";
import { sourcePathKey } from "./framework-links.js";
import type { AotConventionOptions } from "./contracts.js";

const fromAdapter = createRequire(import.meta.url);

/** Only earlier candidates of an admitted relative edge can supersede its file.
 * The selected target also matters when resolution fails before Vite loads it. */
export function watchResourceResolution(
  importer: string,
  specifier: string,
  resolved: string,
  extensions: readonly string[],
  add: (file: string) => void,
): void {
  if (!/^\.{1,2}\//u.test(specifier) || /[?#\0]/u.test(specifier)) return;
  const stem = resolve(dirname(importer), specifier);
  const target = sourcePathKey(resolved);
  const candidates = [stem, ...extensions.map(extension => stem + extension)];
  // Vite can serve ./keys.ts for an explicit ./keys.js.
  if (/\.[cm]?jsx?$/iu.test(stem)) candidates.splice(1, 0, stem.replace(/j(sx?)$/iu, "t$1"));
  const selected = candidates.findIndex(file => sourcePathKey(file) === target);
  if (selected < 0) return; // A custom resolver, alias or barrel is not extension selection.
  for (const [index, candidate] of candidates.slice(0, selected + 1).entries()) {
    add(candidate);
    // Vite can keep returning the old cached target on the next watch cycle
    // even though a clean build will take the newly created file instead.
    if (index < selected && inputKind(candidate) === "file") {
      throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY",
        `Cannot verify resource '${specifier}' from '${importer}' in watch mode. Vite resolved '${resolved}' despite earlier candidate '${candidate}'. Use an explicit source extension or remove the ambiguity.`,
        importer);
    }
  }
}

/** Match the official HTML loader's file-pair search, including earlier candidates that are absent today. */
export function runtimeStyleInputs(html: string, options?: AotConventionOptions): readonly string[] {
  const { preprocessOptions } = fromAdapter(conventionsEntry) as {
    readonly preprocessOptions: (options?: AotConventionOptions) => Required<Pick<AotConventionOptions,
      "enableConventions" | "cssExtensions" | "templateExtensions" | "useProcessedFilePairFilename">>;
  };
  const effective = preprocessOptions(options);
  const extension = extname(html);
  if (!effective.enableConventions || !effective.templateExtensions.includes(extension)) return [];
  const stem = html.slice(0, -extension.length);
  const files = new Set<string>();
  for (const suffix of effective.cssExtensions) {
    if (/[/\\\0]/u.test(suffix)) {
      throw new AotViteError("AOT_VITE_UNSUPPORTED_BUILD", "conventions.cssExtensions must be file suffixes, not paths.");
    }
    for (const file of [stem + ".module" + suffix, stem + suffix]) {
      files.add(file);
      if (inputKind(file) !== "file") continue;
      if (effective.useProcessedFilePairFilename) {
        files.add(join(dirname(file), basename(file, extname(file)) + ".css"));
      }
      return [...files];
    }
  }
  return [...files];
}

/**
 * Vite 8 / Rolldown observes edits to existing addWatchFile inputs, even after a
 * buildStart error, but cannot subscribe to a path that has never existed. Track
 * those exact negative reads until they materialize. A resolved source also
 * needs its logical package link: the old physical file may remain untouched
 * after switching a junction to a different package. A single private file wakes
 * the ordinary Vite watcher; it is not an import, output file or compiler input.
 */
export class WatchInputs {
  readonly #files = new Set<string>();
  readonly #missing = new Map<string, "absent" | "directory">();
  readonly #links = new Map<string, string | undefined>();
  readonly #active = new Set<string>();
  readonly #parents = new Map<string, { watcher: FSWatcher; names: Set<string> }>();
  #addWatchFile?: (file: string) => void;
  #timer?: ReturnType<typeof setTimeout>;
  #signal?: string;
  #armed = false;
  #revision = 0;

  constructor(private readonly root: string) {}

  begin(addWatchFile: (file: string) => void): void {
    this.#reset();
    this.#addWatchFile = addWatchFile;
    // Removing a package may make the next semantic session fail before
    // handing back any watch files. Observe its return on that same watcher.
    for (const link of this.#links.keys()) this.#observeLink(link);
  }

  /** Only a validated graph can retire selectors from a prior build. */
  admitted(): void {
    for (const link of this.#links.keys()) {
      if (!this.#active.has(link)) this.#links.delete(link);
    }
  }

  add(file: string): void {
    if (this.#addWatchFile == null || file.includes("\0")) return;
    const absolute = resolve(this.root, file);
    if (this.#files.has(absolute)) return;
    this.#files.add(absolute);
    const locator = /^(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//u.exec(absolute.replaceAll("\\", "/"))?.[1];
    if (locator && lstatSync(locator, { throwIfNoEntry: false })?.isSymbolicLink()) {
      this.#active.add(locator);
      if (!this.#links.has(locator)) this.#observeLink(locator);
    }
    const kind = inputKind(absolute);
    if (kind !== "file") {
      this.#observeMissing(absolute, kind);
      return;
    }
    this.#addWatchFile(absolute);

    // A convention counterpart may have no import (and no module id) until created.
    // Do not infer companions for installed packages, external inputs or declarations.
    const local = relative(this.root, absolute);
    if (isAbsolute(local) || local.startsWith(".." + sep) || local.split(sep).includes("node_modules")
      || /\.d\.[cm]?ts$/iu.test(local)) return;
    const companions = /\.html$/iu.test(local) ? [".ts", ".js"] : /\.[jt]sx?$/iu.test(local) ? [".html"] : [];
    for (const extension of companions) {
      const candidate = absolute.slice(0, absolute.lastIndexOf(".")) + extension;
      const companion = inputKind(candidate);
      if (companion !== "file") this.#observeMissing(candidate, companion);
    }
  }

  #armSignal(): void {
    if (!this.#armed) {
      if (this.#signal == null) {
        this.#signal = join(mkdtempSync(join(tmpdir(), "aurelia-aot-watch-")), "revision");
        writeFileSync(this.#signal, "0");
      }
      this.#addWatchFile!(this.#signal);
      this.#armed = true;
    }
  }

  #observeLink(link: string): void {
    this.#armSignal();
    this.#links.set(link, targetOf(link));
    this.#observeParent(link);
    if (this.#links.get(link) !== targetOf(link)) this.#changed();
  }

  #observeMissing(file: string, kind: "absent" | "directory"): void {
    if (this.#missing.has(file)) return;
    this.#armSignal();
    this.#missing.set(file, kind);
    this.#observeParent(file);
    // A directory can also occupy a manifest or configuration locator.
    // Close the gap between the initial stat and installing fs.watch().
    if (inputKind(file) !== kind) this.#changed();
  }

  #observeParent(file: string): void {
    // When multiple ancestors are absent, move the subscription down as they appear.
    let child = file;
    let parent = dirname(child);
    while (!statSync(parent, { throwIfNoEntry: false })?.isDirectory()) {
      const next = dirname(parent);
      if (next === parent) return;
      child = parent;
      parent = next;
    }
    this.#subscribe(parent, basename(child).toLowerCase());
    if (child !== file && statSync(child, { throwIfNoEntry: false })?.isDirectory()) this.#changed();
  }

  #subscribe(parent: string, name: string): void {
    const current = this.#parents.get(parent);
    if (current != null) {
      current.names.add(name);
      return;
    }
    const names = new Set([name]);
    const watcher = watch(parent, { persistent: false }, (_event, fileName) => {
      if (this.#parents.get(parent)?.watcher !== watcher) return;
      if (fileName == null || names.has(fileName.toLowerCase()) || fileName === basename(parent)) this.#changed();
    });
    this.#parents.set(parent, { watcher, names });
    watcher.on("error", () => {
      if (this.#parents.get(parent)?.watcher !== watcher) return;
      this.#parents.delete(parent);
      watcher.close();
      this.#changed();
    });
  }

  #changed(): void {
    // A previously *present* file can still be known by Rolldown on recreation.
    // The corresponding native buildStart cancels this pending notification.
    if (this.#timer != null) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#releaseParents();
      let wake = false;
      try {
        for (const [link, target] of this.#links) {
          this.#observeParent(link);
          if (target !== targetOf(link)) wake = true;
        }
        for (const [file, kind] of this.#missing) {
          this.#observeParent(file);
          if (inputKind(file) !== kind) {
            wake = true;
            break;
          }
        }
      } catch {
        // A disappearing parent or fs.watch failure here is outside Vite's
        // hooks. Retry in a normal build where persistent failures are reported.
        wake = true;
      }
      if (wake) {
        writeFileSync(this.#signal!, String(++this.#revision));
        this.#reset();
      }
    }, 100).unref();
  }

  #releaseParents(): void {
    for (const { watcher } of this.#parents.values()) watcher.close();
    this.#parents.clear();
  }

  #reset(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#releaseParents();
    this.#files.clear();
    this.#missing.clear();
    this.#active.clear();
    this.#armed = false;
    this.#addWatchFile = undefined;
  }

  close(): void {
    this.#reset();
    this.#links.clear();
    if (this.#signal != null) {
      rmSync(this.#signal, { force: true });
      rmdirSync(dirname(this.#signal));
      this.#signal = undefined;
    }
  }
}

function targetOf(link: string): string | undefined {
  try {
    return sourcePathKey(realpathSync.native(link));
  } catch (error) {
    if (error != null && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

function inputKind(path: string): "file" | "directory" | "absent" {
  const entry = statSync(path, { throwIfNoEntry: false });
  return entry?.isFile() ? "file" : entry?.isDirectory() ? "directory" : "absent";
}
