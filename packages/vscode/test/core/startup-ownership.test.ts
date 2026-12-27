import { afterEach, expect, test, vi } from "vitest";
import { CancellationTokenSource, LSPErrorCodes, ResponseError, type CancellationToken } from "vscode-languageserver-protocol";
import { createMiddleware } from "../../out/client-middleware.js";
import { ActiveTemplateOwnership } from "../../out/core/active-template-ownership.js";
import { EditorRequestTimings } from "../../out/core/editor-request-timing.js";
import { LspFacade } from "../../out/core/lsp-facade.js";
import { createVscodeApi } from "../helpers/vscode-stub.js";

const uri = "file:///app/view.html";
const owner = "aurelia/sourceOwnership";
const keys = "aurelia/getRelatedFileSources";
const diagnostic = "textDocument/diagnostic";
const hover = "textDocument/hover";
const proof = { sourceUri: uri, templateOwned: true, owners: [{ role: "template" }] };
const pair = { resultId: "paired", uris: [uri, "file:///app/view.ts"] };
const cancelled = () => new ResponseError(LSPErrorCodes.RequestCancelled, "cancelled");
afterEach(() => vi.useRealTimers());

function fixture() {
  const { vscode, recorded } = createVscodeApi();
  const document = { uri: vscode.Uri.parse(uri), version: 1, languageId: "html", text: "", getText: () => "" };
  recorded.fireDocumentOpened(document);
  vscode.window.activeTextEditor = { document } as never;
  const primary = new CancellationTokenSource(), peer = new CancellationTokenSource();
  const timing = new EditorRequestTimings();
  const calls: { method: string; token: CancellationToken }[] = [];
  let release!: () => void;
  const reply = new Promise<void>(resolve => { release = resolve; });
  let finish!: () => void, reject!: (reason: unknown) => void;
  const first = new Promise<void>((resolve, refused) => { finish = resolve; reject = refused; });
  let probes = 0;
  const raw = {
    sendRequest: (method: string, params: unknown, token = primary.token) =>
      send(method, params, token, async (_method, _params, wire) => {
        calls.push({ method, token: wire! });
        if (method === owner || method === keys) {
          if (!probes++) await first;
          if (failLater) throw new ResponseError(LSPErrorCodes.ContentModified, "stale");
          return (method === owner ? proof : pair) as never;
        }
        await reply;
        return "authoring" as never;
      }),
  };
  const session = { workspace: { key: "app", uri: "file:///app" }, incarnation: 1, client: raw };
  const manager = {
    client: raw, sessions: [session], currentIncarnation: () => session.incarnation, sessionForUri: () => session,
    onDidChangeSessions: () => ({ dispose() {} }),
  };
  const logger = { child: () => ({ debug() {}, warn() {} }) };
  const facade = new LspFacade(manager as never, logger as never, timing);
  const middleware = createMiddleware(vscode as never, logger as never, manager as never);
  const send = timing.wrap(session.workspace.uri, middleware).sendRequest!;
  let failLater = false;
  return {
    calls, primary, peer, release, finish, reject, session, document,
    declineRetries() { failLater = true; },
    context: (startup = true) => new ActiveTemplateOwnership(document as never, primary.token, startup)
      .run(() => facade.getSourceOwnership(uri, primary.token)),
    discovery: (sourceUris = [uri]) => facade.getRelatedFileSources(session as never, primary.token, undefined, sourceUris),
    ask: (method = diagnostic, key = uri) => raw.sendRequest(method, { textDocument: { uri: key } }, peer.token),
    history: () => timing.snapshot(() => "workspace").recent,
  };
}

test.each([diagnostic, hover])("the opening owner yields once to a live %s and keeps its caller", async method => {
  const h = fixture();
  const active = h.context();
  expect(h.calls).toHaveLength(1);
  const issued = h.ask(method);
  expect(h.calls[0]!.token.isCancellationRequested).toBe(true);
  expect(h.primary.token.isCancellationRequested).toBe(false);
  h.reject(cancelled());
  await vi.waitFor(() => expect(h.history()[0]!.waiting?.reason).toBe("authoring"));
  expect(h.calls.map(v => v.method)).toEqual([owner, method]);
  h.release();
  expect(await issued).toBe("authoring");
  expect(await active).toMatchObject(proof);
  expect(h.calls.map(v => v.method)).toEqual([owner, method, owner]);
  expect(h.history()[0]).toMatchObject({ outcome: "returned", attempts: [
    { withdrawnBeforeRetry: "authoring", rpcOutcome: "rejected" }, { rpcOutcome: "resolved" },
  ] });
});

test.each(["earlier", "other", "warm", "cancelled", "inventory", "completed"] as const)(
  "never interrupts the owner for a noncompeting demand: %s", async kind => {
    const h = fixture();
    const before = kind === "earlier" || kind === "completed" ? h.ask()
      : kind === "inventory" ? h.ask("aurelia/resourceInventory") : undefined;
    if (kind === "completed") { h.release(); await before; }
    const active = h.context(kind !== "warm");
    if (kind === "cancelled") h.peer.cancel();
    const issued = h.ask(diagnostic, kind === "other" ? uri + ".second" : uri);
    expect(h.calls.find(c => c.method === owner)?.token.isCancellationRequested).toBe(false);
    h.finish();
    expect(await active).toMatchObject(proof);
    h.release();
    await Promise.all([before, issued]);
  },
);

test.each(["owner", "peer", "lost race", "request failed", "retry budget"] as const)(
  "an opening transfer has independent outcomes: %s", async kind => {
    const h = fixture(), active = h.context(), peer = h.ask();
    if (kind === "retry budget") h.declineRetries();
    if (kind === "lost race") h.finish(); // Worker already produced an independently valid response.
    else if (kind === "request failed") h.reject(new Error("broken owner"));
    else h.reject(cancelled());
    if (kind === "owner") {
      h.primary.cancel();
      await expect(active).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
      expect(h.peer.token.isCancellationRequested).toBe(false);
    } else if (kind === "request failed") await expect(active).rejects.toThrow("broken owner");
    else if (kind === "retry budget") {
      h.release();
      await expect(active).rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
    } else {
      if (kind === "peer") h.peer.cancel();
      expect(await active).toMatchObject(proof); // neither case needs the peer reply
    }
    expect(h.calls.filter(c => c.method === owner)).toHaveLength(kind === "peer" ? 2 : kind === "retry budget" ? 3 : 1);
    h.release();
    await peer;
  },
);

test("a standalone visible keys read gets one shared turn and keeps its absolute queue deadline", async () => {
  vi.useFakeTimers();
  const h = fixture();
  const keysRead = h.discovery();
  await vi.advanceTimersByTimeAsync(40_000);
  const full = h.ask();
  expect(h.calls[0]!.token.isCancellationRequested).toBe(true);
  h.reject(cancelled());
  await vi.advanceTimersByTimeAsync(19_999);
  expect(h.calls.map(c => c.method)).toEqual([keys, diagnostic]);
  await vi.advanceTimersByTimeAsync(1);
  expect(await keysRead).toEqual(pair);
  expect(h.calls.map(c => c.method)).toEqual([keys, diagnostic, keys]);
  h.release();
  await full;
  expect(vi.getTimerCount()).toBe(0);
});
