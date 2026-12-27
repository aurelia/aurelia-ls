import { AsyncLocalStorage } from "node:async_hooks";
import type { CancellationToken, TextDocument } from "vscode";

const active = new AsyncLocalStorage<ActiveTemplateOwnership>();

/** Only the active editor's command-context read gets this priority, not a
 * discovery or embedded-language request that happens to use the same URI.
 * The SDK may flush documents and the facade may retry before handoff. */
export class ActiveTemplateOwnership {
  #reading = false;
  #current?: () => boolean;

  readonly turn = Symbol();
  yielded = false;
  waitingFor?: "diagnostic" | "hover";

  constructor(
    readonly document: TextDocument, readonly token: CancellationToken,
    readonly startup = false, readonly replaces?: symbol,
  ) {}

  async run<T>(send: () => Promise<T>): Promise<T> {
    this.#reading = true;
    try { return await active.run(this, send); }
    finally { this.#reading = false; }
  }

  static pending() {
    const read = active.getStore();
    return read && read.#reading ? read : undefined;
  }

  accept(current: () => boolean): void {
    this.#current = current;
  }

  /** Recheck immediately before and after the serialized setContext commands. */
  get superseded(): boolean {
    return this.#current != null && !this.#current();
  }
}

export function activeOwnershipRead(params: unknown, token: CancellationToken | undefined) {
  const active = ActiveTemplateOwnership.pending();
  const request = params as { uri?: string; embeddedValidation?: unknown } | undefined;
  return active && active.token === token && request?.uri === active.document.uri.toString()
    && request.embeddedValidation == null ? active : undefined;
}
