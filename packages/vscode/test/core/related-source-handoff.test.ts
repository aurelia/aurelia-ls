import { describe, expect, test, vi } from "vitest";
import { CancellationTokenSource, LSPErrorCodes, ResponseError } from "vscode-languageserver-protocol";
import { createMiddleware } from "../../out/client-middleware.js";
import { ActiveTemplateOwnership } from "../../out/core/active-template-ownership.js";
import { EditorRequestTimings } from "../../out/core/editor-request-timing.js";
import { EditorReadWindow, withDiscoveryDeadline } from "../../out/core/editor-read-window.js";
import { LspFacade } from "../../out/core/lsp-facade.js";
import { createVscodeApi } from "../helpers/vscode-stub.js";

const owner = "aurelia/sourceOwnership";
const keys = "aurelia/getRelatedFileSources";
const uri = "file:///app/panel.html";
const paired = { resultId: "result", uris: [uri, "file:///app/panel.ts"] };
const fallback = { resultId: "fallback", uris: [uri] };
const answer = { templateOwned: true, sourceUri: uri, owners: [{ role: "template" }] };

function fixture(languageId = "html") {
  const { vscode, recorded } = createVscodeApi();
  const doc = { uri: vscode.Uri.parse(uri), version: 1, languageId, isClosed: false, text: "", getText: () => "" };
  recorded.fireDocumentOpened(doc);
  vscode.window.activeTextEditor = { document: doc } as never;
  const calls: { method: string; hoverVersion?: number; requested?: { documentVersion: number; previousResultId?: string } }[] = [];
  let reply = async (): Promise<unknown> => ({ ...answer, relatedSources: { ...paired, documentVersion: 1 } });
  let release!: () => void;
  const busy = new Promise<void>(resolve => { release = resolve; });
  const primary = new CancellationTokenSource(), secondary = new CancellationTokenSource();
  const timings = new EditorRequestTimings();
  const raw = {
    sendRequest: (method: string, params: unknown, token = secondary.token) =>
      send(method, params, token, async (_method, actual) => {
        calls.push({ method, requested: (actual as { relatedSources?: never })?.relatedSources });
        if (method === "textDocument/diagnostic") return busy;
        return method === owner ? reply() : fallback;
      }),
  };
  const session = { workspace: { key: "app", uri: "file:///app" }, incarnation: 1, client: raw };
  const manager = {
    client: raw, sessions: [session], currentIncarnation: () => session.incarnation, sessionForUri: () => session,
    onDidChangeSessions: () => ({ dispose() {} }),
  };
  const logger = { child: () => ({ debug() {}, warn() {} }) };
  const facade = new LspFacade(manager as never, logger as never, timings);
  const middleware = createMiddleware(vscode as never, logger as never, manager as never);
  const provider = timings.wrap(session.workspace.uri, middleware);
  const send = provider.sendRequest!;
  const hover = (keys?: unknown, convert: () => boolean | Promise<boolean> = () => true) =>
    provider.provideHover!(doc as never, { line: 0, character: 1 } as never, primary.token, async (_, position, token) => {
      await send("textDocument/hover", { textDocument: { uri }, position }, token, async (_method, params) => {
        calls.push({ method: "textDocument/hover", hoverVersion: (params as { aureliaRelatedVersion?: number }).aureliaRelatedVersion });
        return { contents: "real", aureliaRelatedSources: keys };
      });
      return await convert() ? { contents: ["real"] } : null;
    });
  const block = raw.sendRequest("textDocument/diagnostic", { textDocument: { uri } }, new CancellationTokenSource().token);
  const snapshot = () => timings.snapshot(() => "app").recent;
  return {
    calls, doc, primary, secondary, release, snapshot, hover, session,
    change: (send = async () => {}) => {
      doc.version++;
      return Promise.resolve(middleware.didChange!({ document: doc, contentChanges: [{ text: "new" }] } as never, send));
    },
    close: () => middleware.didClose!(doc as never, async () => {}),
    blur: () => { vscode.window.activeTextEditor = undefined; },
    respond: (read: typeof reply) => { reply = read; },
    current: (active = new ActiveTemplateOwnership(doc as never, primary.token)) =>
      active.run(() => facade.getSourceOwnership(uri, active.token)),
    ordinary: () => facade.getSourceOwnership(uri, primary.token),
    read: (sourceUris = [uri], previous?: string) =>
      facade.getRelatedFileSources(session as never, secondary.token, previous, sourceUris),
    dispose: async () => {
      release();
      await block;
      facade.dispose();
      primary.dispose();
      secondary.dispose();
    },
  };
}

describe("visible Related sources at active ownership handoff", () => {
  test.each(["owner", "hover"] as const)("a fresh %s can answer a parked URI question after synchronization", async method => {
    const h = fixture();
    try {
      const queued = h.read();
      await h.change();
      await h.change();
      await h.change();
      const offered = { ...paired, documentVersion: 4 };
      if (method === "owner") {
        h.respond(async () => ({ ...answer, relatedSources: offered }));
        await h.current();
      } else {
        await h.hover(offered);
      }
      h.release();
      expect(await queued).toEqual(paired);
      expect(h.calls.map(c => c.method)).toEqual([
        "textDocument/diagnostic", method === "owner" ? owner : "textDocument/hover",
      ]);
      expect(h.snapshot().find(r => r.method === keys)).toMatchObject({ servedBy: expect.any(Number), attempts: [] });
    } finally { await h.dispose(); }
  });

  test("a declined earlier owner doesn't strand a later generation behind other work", async () => {
    const h = fixture();
    try {
      const queued = h.read();
      h.respond(async () => answer);
      await h.current();
      await h.change();
      h.respond(async () => ({ ...answer, relatedSources: { ...paired, documentVersion: 2 } }));
      await h.current();
      h.release();
      expect(await queued).toEqual(paired);
      expect(h.calls.filter(c => c.method === owner).map(c => c.requested?.documentVersion)).toEqual([1, 2]);
      expect(h.calls.some(c => c.method === keys)).toBe(false);
    } finally { await h.dispose(); }
  });

  test("a refresh cancels ownership while typing but the new owner answers the same URI request", async () => {
    const h = fixture();
    const replacement = new CancellationTokenSource();
    let finish!: () => void;
    const delayed = new Promise<void>(resolve => { finish = resolve; });
    try {
      const queued = h.read();
      await h.change();
      h.respond(async () => {
        await delayed;
        return { ...answer, relatedSources: { ...paired, resultId: "obsolete", documentVersion: 2 } };
      });
      const old = expect(h.current()).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
      h.primary.cancel();
      h.respond(async () => ({ ...answer, relatedSources: { ...paired, documentVersion: 2 } }));
      await h.current(new ActiveTemplateOwnership(h.doc as never, replacement.token));
      finish();
      await old;
      h.release();
      expect(await queued).toEqual(paired);
      expect(h.calls.filter(c => c.method === owner).map(c => c.requested?.documentVersion)).toEqual([2, 2]);
      expect(h.calls.some(c => c.method === keys)).toBe(false);
    } finally { finish(); replacement.dispose(); await h.dispose(); }
  });

  test("following a synchronized change cannot extend the key request's own deadline", async () => {
    vi.useFakeTimers();
    const h = fixture();
    try {
      const queued = h.read();
      await vi.advanceTimersByTimeAsync(59_995);
      await h.change();
      expect(h.calls.map(c => c.method)).toEqual(["textDocument/diagnostic"]);
      await vi.advanceTimersByTimeAsync(5);
      h.respond(async () => ({ ...answer, relatedSources: { ...paired, documentVersion: 2 } }));
      await h.current();
      expect(await queued).toEqual(fallback);
      expect(h.calls.map(c => c.method)).toEqual(["textDocument/diagnostic", keys, owner]);
      expect(h.calls.at(-1)?.requested).toBeUndefined();
    } finally { await h.dispose(); vi.useRealTimers(); }
  });

  test.each(["close", "restart", "failed", "in-flight", "prior-version", "during-conversion"] as const)(
    "a change never makes obsolete or unconfirmed evidence current: %s", async kind => {
      vi.useFakeTimers();
      const h = fixture();
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      try {
        const queued = h.read();
        if (kind === "close") await h.close(); // same object + later version is still a different presentation
        if (kind === "restart") h.session.incarnation++;
        if (kind === "during-conversion") {
          await h.hover({ ...paired, documentVersion: 1 }, async () => { await h.change(); return true; });
        } else {
          const sent = h.change(async () => {
            if (kind === "failed") throw new Error("failed change");
            if (kind === "in-flight") await gate;
          });
          if (kind === "failed") await expect(sent).rejects.toThrow("failed change");
          else if (kind !== "in-flight") await sent;
          h.respond(async () => ({ ...answer, relatedSources: { ...paired, documentVersion: kind === "prior-version" ? 1 : 2 } }));
          if (kind === "in-flight" || kind === "failed") {
            const stale = expect(h.current()).rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
            await vi.advanceTimersByTimeAsync(4_000);
            await stale;
          } else expect(await h.current()).toMatchObject(answer);
          release();
          await sent?.catch(() => undefined);
        }
        h.release();
        expect(await queued).toEqual(fallback);
        expect(h.calls.filter(c => c.method === keys)).toHaveLength(1);
        expect(h.snapshot().find(r => r.method === keys)?.servedBy).toBeUndefined();
      } finally { release(); await h.dispose(); vi.useRealTimers(); }
    },
  );

  test.each(["same", "other", "edit", "expired"] as const)(
    "only the exact startup replacement can carry a still parked key: %s", async kind => {
      vi.useFakeTimers();
      const h = fixture();
      const replacement = new CancellationTokenSource();
      let finish!: () => void;
      const first = new Promise<void>(resolve => { finish = resolve; });
      try {
        const queued = h.read([uri], "previous");
        const prior = new ActiveTemplateOwnership(h.doc as never, h.primary.token, true);
        h.respond(async () => { await first; return { ...answer, relatedSources: { resultId: "obsolete", uris: [], documentVersion: 1 } }; });
        const old = expect(h.current(prior)).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
        h.primary.cancel(); // Startup timer expired; Worker response not yet delivered.
        if (kind === "edit") h.doc.version++;
        if (kind === "expired") await vi.advanceTimersByTimeAsync(60_000);
        const next = new ActiveTemplateOwnership(h.doc as never, replacement.token, false,
          kind === "other" ? Symbol() : prior.turn);
        h.respond(async () => ({ ...answer, relatedSources: { ...paired, documentVersion: 1 } }));
        expect(await h.current(next)).toMatchObject(answer);
        finish();
        await old;
        h.release();
        expect(await queued).toEqual(kind === "same" ? paired : fallback);
        const offers = h.calls.filter(c => c.method === owner).map(c => c.requested?.previousResultId);
        expect(offers).toEqual(["previous", kind === "same" ? "previous" : undefined]);
      } finally {
        finish();
        replacement.dispose();
        await h.dispose();
        vi.useRealTimers();
      }
    },
  );

  test("answers both real readers in one owner turn without inventing a second attempt", async () => {
    const h = fixture();
    try {
      const queued = h.read();
      expect(await h.current()).toMatchObject(answer);
      expect(h.calls.map(x => x.method)).toEqual(["textDocument/diagnostic", owner]);
      expect(h.calls[1].requested?.documentVersion).toBe(1);
      expect(await queued).toEqual(paired);
      const trace = h.snapshot(), served = trace.find(r => r.method === owner)!;
      expect(trace.find(r => r.method === keys)).toMatchObject({
        servedBy: served.logicalRequest, attempts: [], outcome: "returned",
      });
      expect(served.attempts).toHaveLength(1);
    } finally { await h.dispose(); }
  });

  test("the accepted active hover can serve keys before ownership reaches the worker", async () => {
    const h = fixture();
    try {
      const queued = h.read();
      const offered = { ...paired, uris: ["file:///app/%70anel.html", paired.uris[1]], documentVersion: 1 };
      expect(await h.hover(offered)).toEqual({ contents: ["real"] });
      expect(h.calls.map(x => x.method)).toEqual(["textDocument/diagnostic", "textDocument/hover"]);
      expect(h.calls[1].hoverVersion).toBe(1);
      expect(await queued).toEqual({ resultId: offered.resultId, uris: offered.uris });
      const trace = h.snapshot(), served = trace.find(r => r.method === "textDocument/hover")!;
      expect(trace.find(r => r.method === keys)).toMatchObject({
        servedBy: served.logicalRequest, attempts: [], outcome: "returned",
      });
    } finally { await h.dispose(); }
  });

  test("a later ownership answer can win during conversion without an old hover replacing its keys", async () => {
    const h = fixture();
    try {
      const queued = h.read();
      await h.hover({ ...paired, resultId: "older", documentVersion: 1 }, async () => {
        await h.current();
        return true;
      });
      expect(await queued).toEqual(paired);
      const trace = h.snapshot();
      expect(trace.find(r => r.method === keys)?.servedBy).toBe(trace.find(r => r.method === owner)?.logicalRequest);
    } finally { await h.dispose(); }
  });

  test.each(["script", "unpaired", "elsewhere", "edited", "cancelled", "inactive", "empty", "wrong-version", "declined", "old-server"])(
    "the hover cannot claim the shortcut: %s", async kind => {
      const h = fixture(kind === "script" ? "typescript" : "html");
      try {
        const queued = h.read();
        const offered = kind === "old-server" ? undefined : {
          ...paired, documentVersion: kind === "wrong-version" ? 2 : 1,
          uris: kind === "unpaired" ? [] : kind === "elsewhere" ? [paired.uris[1]] : paired.uris,
          entrypointSelectionRequired: kind === "declined" ? ["other"] : undefined,
        };
        await h.hover(offered, () => {
          if (kind === "edited") h.doc.version++;
          if (kind === "cancelled") h.primary.cancel();
          if (kind === "inactive") h.blur();
          return kind !== "empty";
        });
        if (kind === "script") expect(h.calls[1].hoverVersion).toBeUndefined();
        h.release();
        expect(await queued).toEqual(fallback);
        expect(h.calls.filter(c => c.method === keys)).toHaveLength(1);
      } finally { await h.dispose(); }
    },
  );

  test("preserves an unchanged result id only for its own request", async () => {
    const h = fixture();
    try {
      const known = h.read([uri], "previous");
      h.respond(async () => ({ ...answer, relatedSources: { documentVersion: 1, resultId: "previous", uris: null } }));
      await h.current();
      expect(h.calls[1].requested?.previousResultId).toBe("previous");
      expect(await known).toEqual({ resultId: "previous", uris: null });
    } finally { await h.dispose(); }
  });

  test.each(["old server", "wrong version", "mismatched result id", "wrong URI", "unknown keys", "malformed", "throwing getter"])(
    "leaves the live key request intact: %s", async kind => {
      const h = fixture();
      try {
        const queued = h.read();
        const result = {
          ...answer, sourceUri: kind === "wrong URI" ? "file:///app/other.html" : uri,
          relatedSources: kind === "old server" ? undefined : {
            ...paired, documentVersion: kind === "wrong version" ? 2 : 1,
            uris: kind === "mismatched result id" ? null : kind === "malformed" ? [17] : kind === "unknown keys" ? undefined : paired.uris,
          },
        };
        if (kind === "throwing getter") Object.defineProperty(result.relatedSources!, "uris", {
          get: () => { throw new Error("malformed"); },
        });
        h.respond(async () => result);
        expect((await h.current())?.templateOwned).toBe(true);
        h.release();
        expect(await queued).toEqual(fallback);
        expect(h.calls.filter(c => c.method === keys)).toHaveLength(1);
      } finally { await h.dispose(); }
    },
  );

  test.each(["solo", "multiple", "different", "edited", "discovery"])("no extra proof for %s", async kind => {
    const h = fixture();
    try {
      const peer = "file:///app/second.html";
      const wait = kind === "solo" ? null : h.read(kind === "multiple" ? [uri, peer] : kind === "different" ? [peer] : [uri]);
      if (kind === "edited") h.doc.version++;
      const primary = kind === "discovery" ? h.ordinary() : h.current();
      if (kind === "discovery") h.release();
      await primary;
      h.release();
      if (wait) expect(await wait).toEqual(fallback);
      expect(h.calls.find(x => x.method === owner)?.requested).toBeUndefined();
    } finally { await h.dispose(); }
  });

  test("a stale active attempt does not claim keys on its retry", async () => {
    const h = fixture();
    let attempts = 0;
    h.respond(async () => {
      if (!attempts++) throw new ResponseError(LSPErrorCodes.ContentModified, "stale");
      return { ...answer, relatedSources: { ...paired, documentVersion: 1 } };
    });
    try {
      const queued = h.read();
      expect(await h.current()).toMatchObject(answer);
      expect(h.calls.filter(c => c.method === owner).map(c => c.requested?.documentVersion)).toEqual([1, undefined]);
      h.release();
      expect(await queued).toEqual(fallback);
    } finally { await h.dispose(); }
  });

  test("cancelling the parked request does not revoke the active response or release withdrawn keys", async () => {
    const h = fixture();
    try {
      const queued = expect(h.read()).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
      h.respond(async () => { h.secondary.cancel(); return { ...answer, relatedSources: { ...paired, documentVersion: 1 } }; });
      expect(await h.current()).toMatchObject(answer);
      await queued;
      expect(h.calls.some(c => c.method === keys)).toBe(false);
      expect(h.snapshot().find(r => r.method === keys)?.servedBy).toBeUndefined();
    } finally { await h.dispose(); }
  });

  test("cancelling the owner leaves the parked reader its own operation", async () => {
    const h = fixture();
    try {
      const queued = h.read();
      h.respond(async () => { h.primary.cancel(); return { ...answer, relatedSources: { ...paired, documentVersion: 1 } }; });
      await expect(h.current()).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
      h.release();
      expect(await queued).toEqual(fallback);
      expect(h.snapshot().find(r => r.method === keys)?.servedBy).toBeUndefined();
    } finally { await h.dispose(); }
  });

  test("an offer made during registration still releases the observer exactly once", async () => {
    const window = new EditorReadWindow();
    let disposed = 0;
    const predecessor = window.run(async () => {});
    const queued = withDiscoveryDeadline(() =>
      window.background(undefined, () => true, async () => "wire", complete => {
        expect(complete("already proved")).toBe(true);
        return () => { disposed++; };
      }));
    await predecessor;
    expect(await queued).toBe("already proved");
    expect(disposed).toBe(1);
  });
});
