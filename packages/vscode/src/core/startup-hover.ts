import type { CancellationToken, Disposable, HoverProvider, TextDocument } from "vscode";
import type { VscodeApi } from "../vscode-api.js";
import type {
  DynamicFeature, LanguageClient, TextDocumentProviderFeature, TextDocumentRegistrationOptions,
} from "vscode-languageclient/node";

type Feature = Parameters<LanguageClient["registerFeature"]>[0];
type Hover = DynamicFeature<TextDocumentRegistrationOptions> & TextDocumentProviderFeature<HoverProvider>;

interface Registration {
  starting: boolean;
  readonly pending: Set<() => void>;
  retire(): void;
}

const registrations = new WeakMap<object, Registration>();
const retired = new WeakSet<object>();
export function startupHoverRegistration(client: object): Registration | undefined {
  return registrations.get(client);
}

/** A timed-out start may still finish after its manager has retired it. */
export function retireStartupHover(client: object): void {
  retired.add(client);
  registrations.get(client)?.retire();
}

/** The SDK's document hooks may not be installed yet. Bind the real
 * gesture to this open lifetime even if a mode switch reuses the same
 * document object and version. Keep observing through SDK conversion. */
export function watchStartupGesture(
  vscode: VscodeApi, registration: Registration, document: TextDocument,
  caller: CancellationToken, interest: CancellationToken | undefined,
) {
  const source = new vscode.CancellationTokenSource();
  const revoke = () => source.cancel();
  const matches = (d: TextDocument) => d === document || d.uri.toString() === document.uri.toString();
  const listeners: Disposable[] = [];
  const dispose = () => {
    registration.pending.delete(revoke);
    for (const listener of listeners) listener.dispose();
    source.dispose();
  };
  try {
    registration.pending.add(revoke);
    listeners.push(caller.onCancellationRequested(revoke));
    if (interest) listeners.push(interest.onCancellationRequested(revoke));
    listeners.push(vscode.workspace.onDidOpenTextDocument(d => { if (matches(d)) revoke(); }));
    listeners.push(vscode.workspace.onDidCloseTextDocument(d => { if (matches(d)) revoke(); }));
    listeners.push(vscode.workspace.onDidChangeTextDocument(e => {
      if (matches(e.document) && e.contentChanges?.length !== 0) revoke();
    }));
    if (caller.isCancellationRequested || interest?.isCancellationRequested) revoke();
    return { token: source.token, current: () => !registration.starting && !source.token.isCancellationRequested, dispose };
  } catch {
    dispose();
    return undefined;
  }
}

/** Adapt the built-in feature, not the wire. Our packaged server advertises
 * static hoverProvider: true. Use the SDK's own provider, selector, request
 * and converter once, while initialize is still pending. No new provider is
 * installed when that exact capability arrives. */
export function registerStartupHover(client: LanguageClient, feature: Feature): Feature {
  if (!("registrationType" in feature) || feature.registrationType.method !== "textDocument/hover"
    || !("getProvider" in feature) || typeof feature.getProvider !== "function") return feature;
  return earlierHover(client, feature as Hover);
}

function earlierHover(client: LanguageClient, feature: Hover): Hover {
  const id = "aurelia.initial-hover";
  let first = true;
  let selected: TextDocumentRegistrationOptions["documentSelector"] | undefined;
  const release = () => {
    if (registrations.get(client) !== lease) return;
    registrations.delete(client);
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
        feature.register({ id, registerOptions: { documentSelector } });
      } catch {
        // An early registration is optional. Leave the regular feature
        // responsible for activation and for reporting registration errors.
        feature.unregister(id);
        return;
      }
      selected = documentSelector;
      registrations.set(client, lease);
    },
    preInitialize: (capabilities, selector) => feature.preInitialize?.(capabilities, selector),
    initialize(capabilities, selector) {
      if (retired.has(client)) return;
      if (registrations.get(client) === lease && capabilities.hoverProvider === true && selector === selected) {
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
      if (key === id && registrations.get(client) === lease) release();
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
