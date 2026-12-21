import { watch, type FSWatcher } from "node:fs";
import { realpath } from "node:fs/promises";
import path from "node:path";
import type { Disposable } from "vscode";
import type { FrameworkReview } from "@aurelia-ls/language-server/protocol";
import type { ClientContext } from "../../core/context.js";
import type { AureliaLanguageClientSession } from "../../client-core.js";
import { canonicalWorkspaceHostPath as canonical } from "../../core/uri-identity.js";

/** Watch only the paths the semantic owner actually compared. An alternate
 * file belongs to this package, not the workspace or current editor. */
export function* frameworkEntryFiles(packages: FrameworkReview["active"]["packages"]) {
  for (const { manifest, runtimeFile, resolvedFile, build, declarationIssues, freezeDifferences, candidateDifferences } of packages) {
    if (runtimeFile) yield runtimeFile;
    if (resolvedFile && resolvedFile !== runtimeFile) yield resolvedFile;
    if (!manifest || !path.isAbsolute(manifest)) continue;
    yield manifest;
    const root = path.dirname(manifest);
    for (const file of [...(build?.variantFiles ?? []), ...(declarationIssues ?? []),
      ...(freezeDifferences ?? []), ...(candidateDifferences ?? [])]) {
      if (!file || path.isAbsolute(file) || file.split(/[\\/]/u).includes("..")) continue;
      yield path.join(root, file);
    }
  }
}

export function watchReviewEntries(
  ctx: ClientContext, owner: AureliaLanguageClientSession, files: Iterable<string>, invalidate: () => void,
) {
  const root = owner.folder.uri;
  if (root.scheme !== "file") return { ready: Promise.resolve(), dispose() {} };
  return watchFrameworkEntries(root.fsPath, files, file => {
    const session = ctx.languageClient.sessionForUri(ctx.vscode.Uri.file(file));
    return session?.client === owner.client && session.incarnation === owner.incarnation;
  }, invalidate);
}

/**
 * VS Code can omit changes inside node_modules, including replacements
 * under an unchanged package.json. Watch the selected entries' immediate
 * parents only, for one open snapshot. No reads of the entries here:
 * the semantic owner, not a notification, establishes their identity.
 */
export function watchFrameworkEntries(
  root: string, files: Iterable<string | null>, owns: (file: string) => boolean, invalidate: () => void,
): Disposable & { ready: Promise<void> } {
  const groups = new Map<string, Set<string>>();
  for (const file of files) {
    if (!file || !path.isAbsolute(file)) continue;
    const directory = path.dirname(file);
    const relative = path.relative(root, directory);
    if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep)
      || !owns(file) || !owns(directory)) continue;
    const names = groups.get(directory) ?? new Set<string>();
    names.add(canonical(path.basename(file)));
    groups.set(directory, names);
  }

  let closed = false;
  const watchers: FSWatcher[] = [];
  const dispose = () => {
    closed = true;
    for (const watcher of watchers.splice(0)) watcher.close();
  };
  const changed = () => {
    if (closed) return;
    dispose();
    invalidate();
  };
  async function start() {
    const base = await realpath(root);
    for (const [directory, names] of groups) {
      if (closed) return;
      try {
        const physical = await realpath(directory);
        if (closed) return;
        // A linked workspace is fine. Never follow a nested redirection
        // outside this session to watch an unrelated package directory.
        if (canonical(physical) !== canonical(path.join(base, path.relative(root, directory)))) continue;
        const watcher = watch(physical, { persistent: false }, (_event, file) => {
          if (!file || names.has(canonical(file))) changed();
        });
        watcher.on("error", changed);
        watchers.push(watcher);
      } catch {
        // An unavailable or disappearing directory cannot provide a
        // notification guarantee. Every selection still replays the report.
      }
    }
  }
  const ready = groups.size ? start().catch(() => { /* no local watch available */ }) : Promise.resolve();
  return { dispose, ready };
}
