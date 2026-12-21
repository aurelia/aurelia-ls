import { isAbsolute, relative, sep } from "node:path";
import { realpathSync } from "node:fs";
import {
  isCSSRequest, isFileLoadingAllowed, type DevEnvironment, type ErrorPayload,
  type HotUpdateOptions, type NormalizedHotChannelClient, type ViteDevServer,
} from "vite";
import { AotViteError } from "./aot-vite-error.js";
import type { AotBuildSession } from "./contracts.js";
import { sourcePathKey } from "./framework-links.js";

/** Replaces the environment's previous session, including on refusal. */
type Open = (watch: (file: string) => void, removed?: string) => Promise<AotBuildSession>;
type Change = Pick<HotUpdateOptions, "file" | "type" | "modules">;

/** Project-relative diagnostics, not the compiler's internal call stack or input inventory. */
export function developmentError(server: ViteDevServer, error: unknown, removed?: string): Error {
  const root = server.config.root;
  const detail = (error instanceof Error ? error.message : String(error))
    .replaceAll(root + "/", "").replaceAll(root.replaceAll("/", "\\") + "\\", "");
  const prefix = removed && local(root, removed)
    ? `Removed '${relative(root, removed).replaceAll("\\", "/")}'. Restore it or update the reference.\n`
    : "";
  const result = new Error(prefix + detail);
  result.stack = "";
  return result;
}

function local(root: string, file: string): boolean {
  const name = relative(root, file);
  return !isAbsolute(name) && name !== ".." && !name.startsWith(".." + sep) && !name.split(sep).includes("node_modules");
}

// Disposition is a compiler decision, not an authorization to read an arbitrary file.
// Check the actual HTML behind the official .$au.ts loader (including symlinks).
export function checkDevelopmentTemplate(server: ViteDevServer, file: string): void {
  if (isAbsolute(file) && file.endsWith(".html") && !file.includes("\0") && !/[?#]/u.test(file)
    && local(server.config.root, file) && isFileLoadingAllowed(server.config, file.replaceAll("\\", "/"))) {
    const real = realpathSync(file).replaceAll("\\", "/");
    if (local(realpathSync(server.config.root), real) && isFileLoadingAllowed(server.config, real)) return;
  }
  throw new AotViteError("AOT_VITE_SOURCE_AUTHORITY", "AOT development requires an allowed project HTML source.");
}

function independent({ modules, type, file }: Change, session: AotBuildSession): boolean {
  if (type !== "update" || session.ownsSource?.({ sourcePath: file }) !== false || modules.length === 0) return false;
  // An existing stylesheet with the ordinary Vite CSS pipeline is not template markup.
  // Creation/deletion may change a convention's imports and still needs a fresh reload.
  // CSS imported from a script is a self-accepting JS wrapper, unlike a direct CSS request.
  if (isCSSRequest(file) && modules.every(module => module.type === "css" || module.isSelfAccepting)) return true;
  // A self-accepting sibling script with no importers cannot change a bootstrap import.
  // Never apply that shortcut to an admitted carrier/registration or a helper it imports.
  return /\.[cm]?[jt]sx?$/iu.test(file)
    && modules.every(module => module.isSelfAccepting && module.importers.size === 0);
}

/** One active detached generation per Vite client environment. No file or RPC endpoint. */
export class Development {
  #files = new Set<string>();
  #external = new Set<string>();
  #active: AotBuildSession | undefined;
  #epoch = 0;
  #failure: ErrorPayload | undefined;
  #closed = false;
  #pending: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly server: ViteDevServer,
    private readonly environment: DevEnvironment,
    private readonly open: Open,
    private readonly discard: () => void,
  ) {
    // Vite buffers a broadcast error only while there are no clients. With
    // another tab open a new page can fail all its module requests before
    // connecting, leaving it blank. Replay only to that newly joined client.
    environment.hot.on("vite:client:connect", this.#replayFailure);
  }

  readonly #replayFailure = (_data: unknown, client: NormalizedHotChannelClient): void => {
    if (this.#failure && this.server.config.server.hmr !== false) client.send(this.#failure);
  };

  #failureFor(error: unknown): ErrorPayload {
    const { message } = developmentError(this.server, error);
    return { type: "error", err: { message, stack: "", plugin: "aurelia-aot" } };
  }

  start(): Promise<void> {
    const opening = this.#compile().then(session => {
      if (!this.#closed) this.#active = session;
    }, error => {
      // Keep listening. The same rejected session is observed by the requesting module,
      // so Vite can display its overlay even on an invalid first boot.
      if (!this.#closed) this.#failure = this.#failureFor(error);
    });
    this.#pending = opening;
    return opening;
  }

  async #compile(removed?: string): Promise<AotBuildSession> {
    const next = new Set<string>();
    const external = new Set<string>();
    const watch = (file: string): void => {
      if (this.#closed || file.includes("\0")) return;
      const key = sourcePathKey(file);
      if (next.has(key)) return;
      next.add(key);
      this.#files.add(key);
      // Vite already watches the project recursively. Do not retain per-edit subscriptions
      // or relay its private input inventory to any connected browser.
      if (!local(this.server.config.root, file) && !key.includes("/node_modules/")) {
        external.add(file);
        if (!this.#external.has(file)) this.server.watcher.add(file);
      }
    };
    try {
      const session = await this.open(watch, removed);
      for (const file of session.watchFiles ?? []) watch(file);
      return session;
    } finally {
      // While opening, accept invalidations from the previous AND next dependency sets.
      // Retire missing external subscriptions once their replacements are established.
      for (const file of this.#external) {
        if (!external.has(file) && !this.environment.moduleGraph.getModulesByFile(file)?.size) {
          this.server.watcher.unwatch(file);
        }
      }
      this.#external = external;
      this.#files = next;
    }
  }

  update(event: Change, notify = true): Promise<[] | void> | undefined {
    const { file, type } = event;
    if (this.#closed) return;
    if (!this.#files.has(sourcePathKey(file))
      && !(local(this.server.config.root, file) && (this.#failure || type !== "update")
        && /\.(?:[cm]?[jt]sx?|html|json)$/iu.test(file))) return;

    const epoch = ++this.#epoch;
    const run = async (): Promise<[] | void> => {
      if (this.#closed || epoch !== this.#epoch) return [];
      const before = this.#active;
      const normal = before != null && !this.#failure && independent(event, before);
      if (normal && isCSSRequest(file) && before.isCurrent?.() === true) return;
      const old = before?.hotTemplateFor?.({ sourcePath: file });
      this.#active = undefined;
      this.environment.moduleGraph.invalidateAll();
      try {
        const removed = type === "delete" && this.#files.has(sourcePathKey(file)) ? file : undefined;
        const session = await this.#compile(removed);
        if (this.#closed || epoch !== this.#epoch) return [];
        const updated = session.hotTemplateFor?.({ sourcePath: file });
        // All generated ids and their importers must be fresh before either a hot message
        // or a reload. This does not execute HMR against the old module graph.
        this.environment.moduleGraph.invalidateAll();
        this.#active = session;
        if (!notify) {
          this.#failure = undefined;
          return;
        }
        // A style or independent widget event can arrive first in a multi-file
        // save. If this compile also consumed the template edit, its own event
        // will see equal revisions, although the mounted client is still old.
        if (normal && session.ownsSource?.({ sourcePath: file }) === false
          && session.sameInputsExceptTextOf?.(before, { sourcePath: file })) return;
        if (!this.#failure && old && updated && old.key === updated.key && old.signature === updated.signature) {
          if (old.revision !== updated.revision) {
            this.environment.hot.send("aurelia-aot:text", {
              key: old.key, from: old.revision, to: updated.revision, fields: updated.fields,
            });
          }
        } else {
          this.#failure = undefined;
          this.environment.hot.send({ type: "full-reload", path: "*" });
        }
      } catch (error) {
        if (this.#closed || epoch !== this.#epoch) return [];
        this.#failure = this.#failureFor(error);
        this.environment.moduleGraph.invalidateAll();
        if (notify) this.environment.hot.send(this.#failure);
        else this.environment.logger.error(this.#failure.err.message);
      }
      return [];
    };
    const next = this.#pending.then(run, run);
    this.#pending = next;
    return next;
  }

  close(): void {
    this.#closed = true;
    this.environment.hot.off("vite:client:connect", this.#replayFailure);
    this.#failure = undefined;
    this.#active = undefined;
    this.#files.clear();
    this.discard();
  }
}
