import type { CancellationToken, CancellationTokenSource, Disposable } from "vscode";
import { AureliaProtocolRequest } from "@aurelia-ls/language-server/protocol";
import type { VscodeApi } from "../vscode-api.js";
import { TEMPLATE_LANGUAGE_IDS } from "../client-languages.js";
import type { ActiveTemplateOwnership } from "./active-template-ownership.js";
import { untilContextCancellation } from "./context-readiness.js";
import { beginReadWait, markReadWithdrawal } from "./editor-request-timing.js";
import { isRequestCancelledError } from "./lsp-facade.js";

interface Opening {
  uri: string;
  caller: CancellationToken;
  active?: ActiveTemplateOwnership;
  current: () => boolean;
  wire: CancellationTokenSource;
  authoring?: { kind: "diagnostic" | "hover"; caller?: CancellationToken; settled: Promise<void> };
}

/** A compact ownership check is useful on its own. If the editor has
 * actually asked to analyze the same template, let that work go first.
 * The owner must still ask and validate its own question afterwards. */
export class StartupOwnership {
  #primed = false;
  #opening?: Opening;
  readonly #earlier = new Set<{ token?: CancellationToken }>();

  issued(method: string, params: unknown, token: CancellationToken | undefined, reply: Promise<unknown>): void {
    if (this.#primed || token?.isCancellationRequested) return;
    if (method === AureliaProtocolRequest.ResourceInventory || method === AureliaProtocolRequest.AnalysisLimitations) {
      // These demands already precede the owner. This is only a reason
      // not to interrupt work; never a cache hit or proof of ownership.
      this.#primed = true;
      return;
    }
    if (method !== "textDocument/diagnostic" && method !== "textDocument/hover") return;
    const opening = this.#opening;
    if (!opening) {
      const read = { token };
      this.#earlier.add(read);
      void reply.then(value => {
        this.#earlier.delete(read);
        if (value != null && !token?.isCancellationRequested) this.#primed = true;
      }, () => this.#earlier.delete(read));
      return;
    }
    const uri = (params as { textDocument?: { uri?: string } } | undefined)?.textDocument?.uri;
    if (opening.authoring || uri !== opening.uri || opening.caller.isCancellationRequested || !opening.current()) return;
    // VS Code can cancel its first focus pull and offer its replacement
    // behind the owner. A still-live earlier pull is already in front.
    for (const prior of this.#earlier) if (!prior.token?.isCancellationRequested) return;
    opening.authoring = {
      kind: method === "textDocument/hover" ? "hover" : "diagnostic",
      caller: token, settled: reply.then(() => {}, () => {}),
    };
    opening.wire.cancel();
  }

  run<T>(vscode: VscodeApi, uri: string, caller: CancellationToken, current: () => boolean,
    send: (token: CancellationToken) => Promise<T>, active?: ActiveTemplateOwnership): Promise<T> {
    if (this.#primed || this.#opening || caller.isCancellationRequested || !current()
      || (active && (!active.startup || !TEMPLATE_LANGUAGE_IDS.has(active.document.languageId)))) {
      return send(caller);
    }
    return this.#run({ active, uri, caller, current, wire: new vscode.CancellationTokenSource() }, send);
  }

  async #run<T>(opening: Opening, send: (token: CancellationToken) => Promise<T>): Promise<T> {
    const { active, current, wire, caller } = opening;
    let revoke: Disposable | undefined;
    this.#opening = opening;
    try {
      revoke = caller.onCancellationRequested(() => wire.cancel());
      if (caller.isCancellationRequested) wire.cancel();
      return await send(wire.token);
    } catch (error) {
      if (!opening.authoring || !isRequestCancelledError(error) || caller.isCancellationRequested || !current()) throw error;
      markReadWithdrawal("authoring");
      // An independently dispatched keys query already has a passive retry
      // path with its own deadline. Let the facade re-admit it there.
      if (!active) throw error;
      // Keep the parked Related File offer and the original startup deadline.
      // No packet behind a long-running analysis just to cancel it at 15s.
      const stop = beginReadWait("authoring");
      let cancelled: Disposable | undefined;
      try {
        const peer = opening.authoring;
        if (!peer.caller?.isCancellationRequested) {
          active.waitingFor = peer.kind;
          // Either reader can lose interest independently. A superseded
          // pull need not wait for the Worker to acknowledge its cancellation.
          const done = new Promise<void>(resolve => {
            cancelled = peer.caller?.onCancellationRequested(() => resolve());
            void peer.settled.then(resolve);
          });
          await untilContextCancellation(done, active.token);
        }
      } catch {
        throw error;
      } finally {
        active.waitingFor = undefined;
        cancelled?.dispose();
        stop?.();
      }
      if (active.token.isCancellationRequested || !current()) throw error;
      active.yielded = true;
      return send(active.token);
    } finally {
      this.#primed = true;
      this.#opening = undefined;
      revoke?.dispose();
      wire.dispose();
    }
  }
}
