import { isDeepStrictEqual } from "node:util";
import type { CancellationToken, CompletionItemProvider, Disposable, HoverProvider, Position, TextDocument } from "vscode";
import { initialCompletionOptions } from "@aurelia-ls/language-server/protocol";
import type { VscodeApi } from "../vscode-api.js";
import type {
  DynamicFeature, LanguageClient, TextDocumentProviderFeature, TextDocumentRegistrationOptions,
} from "vscode-languageclient/node";

type Feature = Parameters<LanguageClient["registerFeature"]>[0];
type Provider = DynamicFeature<TextDocumentRegistrationOptions> & TextDocumentProviderFeature<HoverProvider | CompletionItemProvider>;

interface Registration {
  starting: boolean;
  readonly pending: Set<() => void>;
  retire(): void;
}

// Close the early selector to new calls in the same turn in which the
// packaged SDK provider becomes available, not when initialize completes.
const initialHover = new WeakMap<LanguageClient, () => void>();

export function onInitialHoverRegistration(client: LanguageClient, registered: () => void): Disposable {
  initialHover.set(client, registered);
  return { dispose() { initialHover.delete(client); } };
}

const registrations = new WeakMap<object, Map<string, Registration>>();
const retired = new WeakSet<object>();
export function startupRegistration(client: object, method: string): Registration | undefined {
  return registrations.get(client)?.get(method);
}

/** A timed-out start may still finish after its manager has retired it. */
export function retireStartupProviders(client: object): void {
  retired.add(client);
  for (const registration of registrations.get(client)?.values() ?? []) registration.retire();
}

/** Only decide whether to wait, never what a binding means. Before the
 * server responds don't stall native HTML, attributes, Emmet or script
 * completion. Restrict the opportunity to an interpolation member dot. */
export function startupMember(document: TextDocument, position: Position | undefined): boolean {
  if (!position || document.isClosed || position.character < 3 || position.line < 0 || position.line >= document.lineCount) return false;
  const line = document.lineAt(position.line).text;
  return position.character <= line.length && /\$\{[^{}<>]*\.$/u.test(line.slice(0, position.character));
}

/** The SDK's document hooks may not be installed yet. Bind the real
 * gesture to this open lifetime even if a mode switch reuses the same
 * document object and version. Keep observing through SDK conversion. */
export function watchStartupGesture(
  vscode: VscodeApi, registration: Registration | undefined, document: TextDocument,
  caller: CancellationToken, interest: CancellationToken | undefined,
) {
  const source = new vscode.CancellationTokenSource();
  const revoke = () => source.cancel();
  const matches = (d: TextDocument) => d === document || d.uri.toString() === document.uri.toString();
  const listeners: Disposable[] = [];
  const dispose = () => {
    registration?.pending.delete(revoke);
    for (const listener of listeners) listener.dispose();
    source.dispose();
  };
  try {
    registration?.pending.add(revoke);
    listeners.push(caller.onCancellationRequested(revoke));
    if (interest) listeners.push(interest.onCancellationRequested(revoke));
    else if (vscode.window.activeTextEditor?.document === document) {
      listeners.push(vscode.window.onDidChangeActiveTextEditor(revoke));
    }
    listeners.push(vscode.workspace.onDidOpenTextDocument(d => { if (matches(d)) revoke(); }));
    listeners.push(vscode.workspace.onDidCloseTextDocument(d => { if (matches(d)) revoke(); }));
    listeners.push(vscode.workspace.onDidChangeTextDocument(e => {
      if (matches(e.document) && e.contentChanges?.length !== 0) revoke();
    }));
    if (caller.isCancellationRequested || interest?.isCancellationRequested) revoke();
    return {
      token: source.token,
      current: () => !registration?.starting && !source.token.isCancellationRequested,
      cancel: revoke,
      dispose,
    };
  } catch {
    dispose();
    return undefined;
  }
}

/** Adapt the built-in feature, not the wire. Our packaged server advertises
 * static capabilities. Use the SDK's own provider, selector, request
 * and converter once, while initialize is still pending. No new provider is
 * installed when that exact capability arrives. */
export function registerStartupProvider(client: LanguageClient, feature: Feature): Feature {
  if (!("registrationType" in feature) || !("getProvider" in feature) || typeof feature.getProvider !== "function") return feature;
  const method = feature.registrationType.method;
  if (method !== "textDocument/hover" && method !== "textDocument/completion") return feature;
  return earlierProvider(client, feature as Provider, method);
}

function earlierProvider(client: LanguageClient, feature: Provider, method: string): Provider {
  const hover = method === "textDocument/hover";
  const id = "aurelia.initial-" + method;
  let first = true;
  let selected: TextDocumentRegistrationOptions["documentSelector"] | undefined;
  const release = () => {
    if (startupRegistration(client, method) !== lease) return;
    registrations.get(client)?.delete(method);
    for (const cancel of lease.pending) cancel();
    feature.unregister(id);
  };
  const lease: Registration = {
    starting: true,
    pending: new Set(),
    retire: release,
  };
  return {
    registrationType: feature.registrationType,
    fillClientCapabilities: capabilities => feature.fillClientCapabilities(capabilities),
    fillInitializeParams(params) {
      feature.fillInitializeParams?.(params);
      if (!first || retired.has(client)) return;
      first = false; // Restarts after clear() use ordinary SDK registration.
      const documentSelector = client.clientOptions.documentSelector;
      if (!documentSelector?.length) return;
      try {
        feature.register({ id, registerOptions: { documentSelector, ...(hover ? {} : initialCompletionOptions()) } });
      } catch {
        // An early registration is optional. Leave the regular feature
        // responsible for activation and for reporting registration errors.
        feature.unregister(id);
        return;
      }
      selected = documentSelector;
      const current = registrations.get(client) ?? new Map<string, Registration>();
      current.set(method, lease);
      registrations.set(client, current);
      if (hover) initialHover.get(client)?.();
    },
    preInitialize: (capabilities, selector) => feature.preInitialize?.(capabilities, selector),
    initialize(capabilities, selector) {
      if (retired.has(client)) return;
      const matches = hover ? capabilities.hoverProvider === true
        : isDeepStrictEqual(capabilities.completionProvider, initialCompletionOptions());
      if (startupRegistration(client, method) === lease && matches && selector === selected) {
        lease.starting = false;
        return;
      }
      release();
      feature.initialize(capabilities, selector);
    },
    register(data) {
      if (retired.has(client)) return;
      release();
      feature.register(data);
    },
    unregister(key) {
      if (key === id && startupRegistration(client, method) === lease) release();
      else feature.unregister(key);
    },
    clear() {
      release();
      feature.clear();
    },
    getState: () => feature.getState(),
    getProvider: document => feature.getProvider(document),
  };
}
