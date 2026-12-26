import type { CancellationToken } from "vscode";
import { CodeActionTriggerKind, LSPErrorCodes, ResponseError } from "vscode-languageserver-protocol";
import { AureliaProtocolRequest } from "@aurelia-ls/language-server/protocol";
import { beginReadWait } from "./editor-request-timing.js";

const MAX_QUEUE_WAIT_MS = 60_000;

/**
 * Do not put an entire window's decoration work on the server's single
 * execution thread in front of the next hover. A user request can go straight
 * through. Its configuration round trip and any fresh read share the same turn.
 * Never queue notifications, replies, diagnostics or lifecycle traffic.
 */
export class EditorReadWindow {
  #running = 0;
  readonly #waiting = new Set<() => void>();

  run<T>(request: () => Promise<T>): Promise<T> {
    this.#running++;
    const release = () => {
      if (--this.#running === 0) this.#waiting.values().next().value?.();
    };
    try {
      // Observe settlement without another async return between the
      // provider's final presentation check and the SDK.
      const result = Promise.resolve(request());
      void result.then(release, release);
      return result;
    } catch (error) {
      release();
      // Preserve direct throws as rejections, including protocol refusal data.
      return Promise.resolve().then(() => { throw error; });
    }
  }

  background<T>(
    token: CancellationToken | undefined,
    current: () => boolean,
    request: () => Promise<T>,
  ): Promise<T> {
    if (!this.#running) return this.run(request);

    const stop = beginReadWait("passive");
    return new Promise<T>(resolve => {
      const resume = () => {
        if (!this.#waiting.delete(resume)) return;
        stop?.();
        clearTimeout(deadline);
        cancellation?.dispose();
        // Even a withdrawn read must hand its slot to the next waiter.
        resolve(this.run(async () => {
          if (token?.isCancellationRequested) {
            throw new ResponseError(LSPErrorCodes.RequestCancelled, "Cancelled before dispatch.");
          }
          if (!current()) {
            throw new ResponseError(LSPErrorCodes.ContentModified, "Editor changed before dispatch.");
          }
          return request();
        }));
      };
      // Fail open to the normal transport for a *current* read if another
      // request stops responding. This is a queue bound, not an RPC timeout.
      const deadline = setTimeout(resume, MAX_QUEUE_WAIT_MS);
      this.#waiting.add(resume);
      // Registration may itself observe cancellation. Dispose only once
      // the subscription has been returned, even for a synchronous listener.
      const cancellation = token?.onCancellationRequested(() => queueMicrotask(resume));
      if (token?.isCancellationRequested) resume();
    });
  }
}

export function isBackgroundRead(method: string, params: unknown): boolean {
  switch (method) {
    case "textDocument/codeAction":
      return (params as { context?: { triggerKind?: number } } | undefined)
        ?.context?.triggerKind === CodeActionTriggerKind.Automatic;
    case AureliaProtocolRequest.SourceOwnership:
      // Embedded validation decides whether VS Code must reopen the document
      // in Aurelia HTML. Do not postpone that identity change behind decorations:
      // it can revoke a refactoring already being reviewed in another editor.
      return (params as { embeddedValidation?: unknown } | undefined)?.embeddedValidation == null;
    case "textDocument/documentHighlight":
    case "textDocument/foldingRange":
    case "textDocument/semanticTokens/full":
    case AureliaProtocolRequest.RelatedFileSources:
      return true;
    default:
      return false;
  }
}
