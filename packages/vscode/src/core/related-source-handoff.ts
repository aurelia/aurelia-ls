import type { CancellationToken, TextDocument } from "vscode";
import type { RelatedFileSourcesParams, RelatedFileSourcesResponse, SourceOwnershipResponse } from "@aurelia-ls/language-server/protocol";
import { TEMPLATE_LANGUAGE_IDS } from "../client-languages.js";
import type { VscodeApi } from "../vscode-api.js";
import type { ActiveTemplateOwnership } from "./active-template-ownership.js";
import { observeRelatedSourceHandoff } from "./editor-request-timing.js";
import { onAcceptedHover } from "./editor-read-delivery.js";
import { sameDocumentUri } from "./uri-identity.js";

interface WaitingSources {
  readonly document: TextDocument;
  readonly previousResultId?: string;
  readonly current: () => boolean;
  readonly accept: (result: RelatedFileSourcesResponse) => boolean;
  readonly observe: ReturnType<typeof observeRelatedSourceHandoff>;
  version: number;
  offered?: { readonly turn: symbol; readonly token: CancellationToken };
}

/**
 * RelatedFileContext has one visible-origin request per session. A later
 * active context may already be about to prove its exact template. Ask for
 * both projections then, never wait for a match or store a result for later.
 */
export class RelatedSourceHandoff {
  #pending?: WaitingSources;

  constructor(private readonly vscode: VscodeApi) {}

  park(
    params: unknown, token: CancellationToken | undefined,
    capture: (document: TextDocument) => () => boolean,
  ) {
    const request = params as RelatedFileSourcesParams | undefined;
    const uris = request?.sourceUris;
    if (!token || !Array.isArray(uris) || uris.length !== 1) return;
    const document = this.vscode.workspace.textDocuments.find(d => d.uri.toString() === uris[0]);
    if (!document || !TEMPLATE_LANGUAGE_IDS.has(document.languageId)) return;
    const current = capture(document);
    const version = document.version;
    if (!current()) return;
    return <T>(accept: (answer: T) => boolean) => {
      const read: WaitingSources = {
        document, version, previousResultId: request?.previousResultId,
        current: () => this.#pending === read && !token.isCancellationRequested && current() && read.version === document.version,
        // The SDK's generic middleware doesn't narrow T by request method.
        accept: result => accept(result as T),
        observe: observeRelatedSourceHandoff(),
      };
      this.#pending = read;
      return () => { if (this.#pending === read) this.#pending = undefined; };
    };
  }

  /** The parked question is about a URI, not a cursor. While it waits, a
   * newly synchronized version can supply its *own* checked proof. Never
   * revalidate an earlier offer, extend the deadline or change the issuer. */
  follow(document: TextDocument, sent: Promise<void>): void {
    const read = this.#pending;
    if (!read || read.document !== document || read.version >= document.version) return;
    const version = document.version;
    void sent.then(() => {
      if (this.#pending !== read || document.version !== version || version <= read.version) return;
      read.version = version;
      read.offered = undefined;
    }, () => {});
  }

  /** A regular, already validated server hover can carry the parked
   * key. A temporary presentation has no role in this handoff. */
  hover<P, R>(params: P, token: CancellationToken | undefined, send: (params: P) => Promise<R>): Promise<R> {
    const read = this.#pending;
    const uri = (params as { textDocument?: { uri?: string } } | undefined)?.textDocument?.uri;
    if (!read || !token || token.isCancellationRequested || !read.current()
      || read.document.uri.toString() !== uri || this.vscode.window.activeTextEditor?.document !== read.document) return send(params);
    const version = read.document.version;
    let ready: RelatedFileSourcesResponse | undefined;
    if (!onAcceptedHover(uri, token, () => {
      if (ready && read.version === version && !token.isCancellationRequested && read.current() && this.vscode.window.activeTextEditor?.document === read.document
        && read.accept(ready)) read.observe("textDocument/hover");
    })) return send(params);
    const response = send({ ...params, aureliaRelatedVersion: version });
    void response.then(reply => {
      const result = (reply as { aureliaRelatedSources?: SourceOwnershipResponse["relatedSources"] } | null)?.aureliaRelatedSources;
      if (!result || result.entrypointSelectionRequired != null || result.documentVersion !== version || !result.resultId || typeof result.resultId !== "string"
        || !Array.isArray(result.uris) || !result.uris.every(u => typeof u === "string")
        || !result.uris.some(candidate => sameDocumentUri(this.vscode, candidate, read.document.uri))
        || token.isCancellationRequested || !read.current() || this.vscode.window.activeTextEditor?.document !== read.document) return;
      ready = { uris: result.uris, resultId: result.resultId };
    }).catch(() => {});
    return response;
  }

  send<P, R>(active: ActiveTemplateOwnership, params: P, send: (params: P) => Promise<R>): Promise<R> {
    const read = this.#pending;
    // A refresh may withdraw the owner and start a new one *before* the
    // Worker sees cancellation. Don't borrow again on the same turn's
    // stale retry. An explicit startup replacement must name its predecessor.
    const prior = read?.offered;
    if (prior && prior.turn !== active.replaces && (active.replaces != null || !prior.token.isCancellationRequested)) {
      return send(params);
    }
    if (!read || active.document !== read.document || !read.current()
      || active.token.isCancellationRequested || this.vscode.window.activeTextEditor?.document !== active.document) {
      return send(params);
    }
    read.offered = { turn: active.turn, token: active.token };
    const documentVersion = read.document.version;
    const response = send({ ...params, relatedSources: { documentVersion, previousResultId: read.previousResultId } });
    // Observe the guarded answer before release of the active turn can send
    // the queued request. Failure, cancellation or an older server leaves
    // that request on its existing path with its original deadline.
    void response.then(value => {
      const owner = value as SourceOwnershipResponse | null;
      const result = owner?.relatedSources;
      if (read.version !== documentVersion || read.offered?.turn !== active.turn
        || owner?.templateOwned !== true || owner.owners?.length !== 1 || owner.owners[0]?.role !== "template"
        || result?.documentVersion !== documentVersion || typeof result.resultId !== "string" || !result.resultId
        || (result.uris === null ? result.resultId !== read.previousResultId
          : !Array.isArray(result.uris) || result.uris.some(uri => typeof uri !== "string"))
        || result.entrypointSelectionRequired != null
        || !sameDocumentUri(this.vscode, owner.sourceUri, read.document.uri)
        || !read.current() || active.token.isCancellationRequested || active.superseded) return;
      const { documentVersion: _, ...keys } = result;
      if (read.accept(keys)) read.observe("aurelia/sourceOwnership");
    }).catch(() => {
      // Only this optional observer is detached. Its failure must not
      // replace the primary result (or the original request's rejection).
    });
    return response;
  }
}
