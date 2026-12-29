import { afterEach, describe, expect, test, vi } from "vitest";
import { CancellationTokenSource, LSPErrorCodes, ResponseError } from "vscode-languageserver-protocol";
import { createMiddleware } from "../../out/client-middleware.js";
import { EditorRequestTimings } from "../../out/core/editor-request-timing.js";
import { EditorReadDelivery } from "../../out/core/editor-read-delivery.js";

class Cancelled extends Error {}

function gate() {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { wait: () => pending, release };
}

function fixture() {
  const uri = (path: string) => ({ path, toString: () => "file://" + path });
  const view = { languageId: "html", uri: uri("/app/view.html"), version: 1, isDirty: false, isClosed: false };
  const owner = { ...view, uri: uri("/app/view.ts"), languageId: "typescript" };
  const peer = { ...owner, uri: uri("/peer/view.ts") };
  const docs = [view, owner, peer];
  const client = {};
  let incarnation = 1;
  const middleware = createMiddleware({
    CancellationError: Cancelled,
    Uri: { parse: (value: string) => uri(new URL(value).pathname) },
    workspace: { textDocuments: docs, workspaceFolders: [], getConfiguration: () => ({ get: () => "auto" }) },
  } as never, {} as never, {
    client,
    currentIncarnation: (_: unknown, key?: string) => key?.startsWith("file:///peer/") ? null : incarnation,
  } as never);
  const token = new CancellationTokenSource();
  const request = (read: () => Promise<unknown>) => middleware.sendRequest!("textDocument/hover", {
    textDocument: { uri: view.uri.toString() }, position: { line: 1, character: 9 },
  }, token.token, () => read() as never);
  const hover = (read: () => Promise<unknown>) =>
    middleware.provideHover!(view as never, { line: 1, character: 9 } as never, token.token, () => read() as never);
  const forward = async () => {};
  return {
    request, hover, view, owner, peer, token, middleware,
    tokens: (read: () => Promise<unknown>) =>
      middleware.provideDocumentSemanticTokens!(view as never, token.token, () => read() as never),
    folding: (read: () => Promise<unknown>) =>
      middleware.provideFoldingRanges!(view as never, {}, token.token, () => read() as never),
    replace: () => incarnation++,
    change: (send = forward, document = owner) => middleware.didChange!({
      document, contentChanges: [{ text: "title" }],
    } as never, send),
    open: (document = owner, send = forward) => middleware.didOpen!(document as never, send),
    close: (document = owner, send = forward) => middleware.didClose!(document as never, send),
    watch: (send = forward) => middleware.workspace!.didChangeWatchedFile!({
      uri: "file:///app/dist/generated.ts", type: 2,
    }, send),
  };
}

describe("interrupting obsolete diagnostic work", () => {
  function pending(f: ReturnType<typeof fixture>, doc = f.view) {
    const stop = gate();
    const uri = doc.uri.toString();
    let interrupted = 0;
    const report = { kind: "full", resultId: "checked", items: [] };
    const request = f.middleware.sendRequest!("textDocument/diagnostic", { textDocument: { uri } }, f.token.token,
      (_method, _params, wire) => {
        wire!.onCancellationRequested(() => interrupted++);
        return stop.wait().then(() => report) as never;
      });
    return { interrupted: () => interrupted, release: stop.release, request, report };
  }

  test.each(["interrupted", "failure", "caller"])("the wire and provider outcomes remain distinct: %s", async kind => {
    const f = fixture();
    const timings = new EditorRequestTimings();
    const middleware = timings.wrap("workspace", f.middleware);
    const stop = gate();
    const error = new ResponseError(kind === "failure" ? -32603 : LSPErrorCodes.RequestCancelled, "not delivered");
    const result = middleware.provideDiagnostics!(f.view as never, undefined, f.token.token, (_doc, _prior, token) =>
      middleware.sendRequest!("textDocument/diagnostic", { textDocument: { uri: f.view.uri.toString() } }, token,
        () => stop.wait().then(() => { throw error; })) as never);
    if (kind === "caller") f.token.cancel();
    else await f.change();
    stop.release();
    await expect(result).rejects.toBe(error);
    const read = timings.snapshot(() => "app").recent[0];
    expect(read).toMatchObject({
      outcome: kind === "caller" ? "cancelled" : kind === "failure" ? "rejected" : "withdrawn",
      attempts: [{ rpcOutcome: "rejected" }],
    });
    expect(read?.withdrawal).toBe(kind === "interrupted" ? "input-changed" : undefined);
  });

  test("an acknowledged edit retires only the wire attempts it crossed, including the hidden companion", async () => {
    const f = fixture();
    const view = pending(f), owner = pending(f, f.owner);
    const send = gate();
    const change = f.change(send.wait);
    expect(view.interrupted()).toBe(0);
    const newer = pending(f);
    send.release();
    await change;
    expect([view.interrupted(), owner.interrupted(), newer.interrupted()]).toEqual([1, 1, 0]);
    expect(f.token.token.isCancellationRequested).toBe(false);
    for (const item of [view, owner, newer]) item.release();
    await Promise.all([view.request, owner.request, newer.request]);
    await f.change();
    expect(newer.interrupted()).toBe(0);
  });

  test("a Worker that returned too late cannot clear Problems, but the SDK can pull again", async () => {
    const f = fixture();
    const provided = (item: ReturnType<typeof pending>) =>
      f.middleware.provideDiagnostics!(f.view as never, "prior", f.token.token, () => item.request as never);
    const old = pending(f);
    const first = provided(old);
    await f.change();
    old.release();
    await expect(first).rejects.toBeInstanceOf(Cancelled);
    expect(old.interrupted()).toBe(1);
    const next = pending(f);
    const second = provided(next);
    next.release();
    expect(await second).toBe(next.report);
  });

  test.each(["failed", "empty", "child", "replaced", "open", "close", "watch"] as const)(
    "do not signal interruption across %s", async kind => {
      const f = fixture(), old = pending(f);
      if (kind === "failed") {
        await expect(f.change(async () => { throw new Error("not posted"); })).rejects.toThrow("not posted");
      } else if (kind === "empty") {
        await f.middleware.didChange!({ document: f.view, contentChanges: [] } as never, async () => {});
      } else if (kind === "child") await f.change(undefined, f.peer);
      else if (kind === "replaced") { f.replace(); await f.change(); }
      else if (kind === "open") await f.open();
      else if (kind === "close") await f.close();
      else await f.watch();
      expect(old.interrupted()).toBe(0);
      f.token.cancel();
      expect(old.interrupted()).toBe(1);
      old.release();
      await old.request;
    },
  );
});

describe("passive dispatch across a synchronized edit", () => {
  const tokens = "textDocument/semanticTokens/full";
  const fold = "textDocument/foldingRange";
  const highlights = "textDocument/documentHighlight";
  function queue() {
    const f = fixture();
    const m = f.middleware;
    const source = { textDocument: { uri: f.view.uri.toString() } };
    const calls: string[] = [];
    const send = async (method: string) => {
      try {
        return await m.sendRequest!(method, source, f.token.token, () => {
          calls.push(method);
          return Promise.resolve("accepted") as never;
        });
      } catch (error) {
        // Mirror the SDK's cancellation for tokens vs non-participation
        // for folding and highlights. No empty successful token response.
        if ((error as { code?: number }).code !== LSPErrorCodes.ContentModified) throw error;
        if (method === tokens) throw new Cancelled();
        return null;
      }
    };
    const ask = (method: string) => {
      const read = () => send(method) as never;
      if (method === tokens) return f.tokens(read);
      if (method === fold) return f.folding(read);
      return m.provideDocumentHighlights!(f.view as never, {} as never, f.token.token, read);
    };
    const busy = gate();
    const leader = m.sendRequest!(highlights, source, f.token.token, () => busy.wait() as never);
    return { ...f, calls, ask, send, leader, resume: busy.release };
  }

  test.each([tokens, fold, highlights])("a changed script withdraws parked %s before it rebuilds the template", async method => {
    const h = queue();
    const old = h.ask(method);
    await h.change();
    const next = h.ask(method);
    expect(h.calls).toEqual([]);
    h.resume();
    await h.leader;
    if (method === tokens) await expect(old).rejects.toBeInstanceOf(Cancelled);
    else expect(await old).toBeNull();
    expect(await next).toBe("accepted");
    expect(h.calls).toEqual([method]);
  });

  test("a repair in the companion never loses the other queued action or claims a raw read", async () => {
    const h = queue();
    const old = expect(h.ask(tokens)).rejects.toBeInstanceOf(Cancelled);
    const raw = h.send(tokens);
    await h.change();
    const action = h.middleware.sendRequest!("textDocument/codeAction", {
      textDocument: { uri: h.view.uri.toString() }, context: { triggerKind: 2 },
    }, h.token.token, () => { h.calls.push("actions"); return Promise.resolve(["fresh"]) as never; });
    h.resume();
    await old;
    expect(await raw).toBe("accepted");
    expect(await action).toEqual(["fresh"]);
    expect(h.calls).toEqual([tokens, "actions"]);
  });

  test("a change routed to a different root cannot revoke this provider", async () => {
    const h = queue();
    const pending = h.ask(tokens);
    await h.change(undefined, h.peer);
    h.resume();
    expect(await pending).toBe("accepted");
    expect(h.calls).toEqual([tokens]);
  });
});

describe("resource-scoped hover policy", () => {
  const schema = "aurelia-hover-policy/1";
  const target = "candidate-5e3888dfe6";
  const answer = { contents: "current" };
  const position = { line: 2, character: 4 };
  const uri = (key: string) => ({ toString: () => key });
  const app = "file:///app/view.html", peer = "file:///peer/view.html";
  function setup() {
    const docs = [app, peer].map(key => ({ uri: uri(key), version: 1, languageId: "html" }));
    const policies = new Map<string, unknown>([[app, "off"], [peer, target]]);
    const listeners = new Set<(event: unknown) => void>();
    const change = (key: string) => {
      for (const listener of listeners) listener({
        affectsConfiguration: (section: string, scope: ReturnType<typeof uri>) =>
          section === "aurelia.routerComparison" && scope.toString() === key,
      });
    };
    const workspace = {
      textDocuments: docs,
      getConfiguration: (section: string, scope: ReturnType<typeof uri>) => ({
        get: (name: string) => section === "aurelia" && name === "routerComparison"
          ? policies.get(scope.toString()) : undefined,
      }),
      onDidChangeConfiguration(listener: (event: unknown) => void) {
        listeners.add(listener);
        return { dispose() { listeners.delete(listener); } };
      },
    };
    const capabilities = { experimental: { aureliaHoverPolicy: { schema, routerComparisons: [target] } } };
    const client = { initializeResult: { capabilities }, protocol2CodeConverter: { asUri: uri } };
    const m = createMiddleware({ workspace } as never, {} as never, { client, currentIncarnation: () => 1 } as never);
    const token = new CancellationTokenSource();
    const sent: unknown[] = [];
    function read(key: string, afterWire?: () => Promise<void>) {
      const doc = docs.find(d => d.uri.toString() === key)!;
      const params = Object.freeze({ textDocument: { uri: key }, position });
      return m.provideHover!(doc as never, position as never, token.token, (async () => {
        const reply = await m.sendRequest!("textDocument/hover", params, token.token, (_type, values) => {
          sent.push(values);
          return Promise.resolve(answer) as never;
        });
        await afterWire?.();
        return reply;
      }) as never);
    }
    return { change, read, policies, sent, listeners, token, capabilities, client };
  }

  test("two open resources cannot borrow policy or survive their own setting changing and changing back", async () => {
    const h = setup(), tail = gate(), converted = gate();
    const stale = h.read(peer, async () => { converted.release(); await tail.wait(); });
    await converted.wait();
    expect(await h.read(app)).toBe(answer);
    expect(h.sent).toMatchObject([
      { aureliaHoverPolicy: { schema, scopeUri: peer, routerComparison: target } },
      { aureliaHoverPolicy: { schema, scopeUri: app, routerComparison: "off" } },
    ]);
    expect(h.listeners.size).toBe(1);
    h.policies.set(peer, "off");
    h.change(peer);
    h.policies.set(peer, target);
    h.change(peer);
    tail.release();
    expect(await stale).toBeNull();
    expect(h.listeners.size).toBe(0);
    expect(await h.read(peer, async () => h.change(app))).toBe(answer);
    expect(await h.read(peer, async () => { h.policies.set(peer, "off"); })).toBeNull();
    expect(await h.read(peer)).toBe(answer);
    expect(h.sent.at(-1)).toMatchObject({ aureliaHoverPolicy: { scopeUri: peer, routerComparison: "off" } });
    expect(await h.read(app, async () => h.token.cancel())).toBeNull();
    expect(h.listeners.size).toBe(0);
  });

  test("absent or malformed values, unsupported clients and nonmatching resources keep the original pull", async () => {
    const h = setup();
    for (const invalid of [false, null, {}, "latest", undefined]) {
      h.policies.set(app, invalid);
      expect(await h.read(app)).toBe(answer);
    }
    h.capabilities.experimental.aureliaHoverPolicy.schema = "unsupported";
    expect(await h.read(peer)).toBe(answer);
    h.capabilities.experimental.aureliaHoverPolicy.schema = schema;
    h.client.protocol2CodeConverter.asUri = () => uri(app);
    expect(await h.read(peer)).toBe(answer);
    h.client.protocol2CodeConverter.asUri = () => { throw new Error("not available"); };
    expect(await h.read(peer)).toBe(answer);
    expect(h.sent).toHaveLength(8);
    for (const packet of h.sent) expect(packet).not.toHaveProperty("aureliaHoverPolicy");
    expect(h.listeners.size).toBe(0);
  });
});

describe("editor read delivery", () => {
  afterEach(() => vi.useRealTimers());
  const old = { contents: "count: number" };
  const fresh = { contents: "count: string" };
  const failed = async () => { throw new Error("not sent"); };

  test.each(["tokens", "folding"] as const)("a withdrawn %s conversion is not a successful empty result", async method => {
    const h = fixture();
    const empty = method === "tokens" ? { data: new Uint32Array() } : [];
    const next = vi.fn(async () => {
      await h.close(h.view);
      await h.open(h.view);
      return old;
    });
    const result = h[method](next);
    if (method === "tokens") await expect(result).rejects.toBeInstanceOf(Cancelled);
    else expect(await result).toBeNull();
    expect(next).toHaveBeenCalledOnce();
    expect(await h[method](async () => empty)).toBe(empty);
    await expect(h[method](failed)).rejects.toThrow("not sent");
    const pending = h[method](async () => fresh);
    h.token.cancel();
    expect(await pending).toBeNull();
  });

  test("an intervening topology withdrawal wins over a successful reply even at the same target", async () => {
    const delivery = new EditorReadDelivery(() => 0);
    const target = { key: "file:///app/view.html", language: "html", current: () => true };
    const held = gate();
    const answer = vi.fn(async () => { await held.wait(); return old; });
    const first = delivery.read("textDocument/hover", target, undefined, answer);
    delivery.invalidate();
    held.release();
    await expect(first).resolves.toBeNull();
    expect(answer).toHaveBeenCalledOnce();
    expect(await delivery.read("textDocument/hover", target, undefined, () => fresh)).toBe(fresh);
  });

  test("waits for the pending owner send before the one re-read, not just for its revision", async () => {
    const h = fixture(), send = gate();
    let update: Promise<void>;
    let ordered = false;
    const read = vi.fn().mockImplementationOnce(async () => {
      update = h.change(async () => { await send.wait(); ordered = true; });
      return old;
    }).mockImplementation(async () => ordered ? fresh : old);
    const answer = h.hover(() => h.request(read));
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    await new Promise(resolve => setImmediate(resolve));
    expect(read).toHaveBeenCalledOnce();
    send.release();
    await update!;
    expect(await answer).toBe(fresh);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("does not dispatch through a replacement that arrived while an update was pending", async () => {
    const h = fixture(), send = gate();
    const pending = h.change(send.wait);
    const next = vi.fn(async () => fresh);
    const read = h.hover(next);
    h.replace();
    send.release();
    await pending;
    expect(await read).toBeNull();
    expect(next).not.toHaveBeenCalled();
    expect(await h.hover(next)).toBe(fresh);
  });

  test.each(["release", "cancel", "timeout"] as const)("a read entering during a held send: %s", async outcome => {
    vi.useFakeTimers();
    const h = fixture(), send = gate();
    const pending = h.change(send.wait);
    const next = vi.fn(async () => fresh);
    const result = h.hover(next);
    expect(next).not.toHaveBeenCalled();
    if (outcome === "release") send.release();
    if (outcome === "cancel") h.token.cancel();
    if (outcome === "timeout") await vi.advanceTimersByTimeAsync(1_000);
    expect(await result).toBe(outcome === "release" ? fresh : null);
    expect(next).toHaveBeenCalledTimes(outcome === "release" ? 1 : 0);
    expect(vi.getTimerCount()).toBe(0);
    send.release();
    await pending;
    if (outcome !== "cancel") expect(await h.hover(next)).toBe(fresh);
  });

  test.each(["close", "open", "restart"] as const)("a failed base cannot be healed by another delta; recover via %s", async recovery => {
    const h = fixture();
    const read = vi.fn(async () => fresh);
    await expect(h.change(failed)).rejects.toThrow("not sent");
    await h.change();
    expect(await h.hover(read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    if (recovery === "open") await h.open();
    if (recovery === "close") await h.close();
    if (recovery === "restart") h.replace();
    expect(await h.hover(read)).toBe(fresh);
  });

  test("older delayed open cannot clear a later failed send, nor can a different client veto a healthy read", async () => {
    const h = fixture(), send = gate();
    h.owner.isDirty = true;
    const opening = h.open(h.owner, send.wait);
    await expect(h.change(failed)).rejects.toThrow("not sent");
    send.release();
    await opening;
    expect(await h.hover(async () => old)).toBeNull();
    await h.close();
    await expect(h.change(failed, h.peer)).rejects.toThrow("not sent");
    expect(await h.hover(async () => fresh)).toBe(fresh);
  });

  test("never reuses the same editor object after a close and reopen at the same version", async () => {
    const h = fixture();
    const read = vi.fn(async () => {
      await h.close(h.view);
      await h.open(h.view);
      return old;
    });
    expect(await h.hover(read)).toBeNull();
    expect(read).toHaveBeenCalledOnce();
    expect(await h.hover(async () => fresh)).toBe(fresh);
  });

  test("an ordinary answer survives an independent folder's edit and watcher events", async () => {
    const h = fixture(), watch = gate();
    const events: Promise<void>[] = [];
    const read = vi.fn(async () => {
      for (let i = 0; i < 10; i++) events.push(h.watch(watch.wait));
      await h.change(async () => {}, h.peer);
      await h.open(h.peer);
      return fresh;
    });
    expect(await h.hover(() => h.request(read))).toBe(fresh);
    expect(read).toHaveBeenCalledOnce();
    watch.release();
    await Promise.all(events);
  });

  test("a clean new owner may carry a newer disk value even without watcher delivery", async () => {
    const h = fixture();
    const read = vi.fn().mockImplementationOnce(async () => {
      await h.open();
      return old;
    }).mockResolvedValue(fresh);
    expect(await h.hover(() => h.request(read))).toBe(fresh);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("a clean presentation that can displace an open dirty alias is not a silent open", async () => {
    const h = fixture();
    h.owner.isDirty = true;
    const alias = { ...h.owner, uri: { path: "/app/alias/view.ts", toString: () => "file:///app/alias/view.ts" }, isDirty: false };
    const read = vi.fn().mockImplementationOnce(async () => {
      await h.open(alias);
      return old;
    }).mockResolvedValue(fresh);
    expect(await h.hover(() => h.request(read))).toBe(fresh);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("a typed contextual answer stays subject to its stronger guard even after conversion", async () => {
    const h = fixture();
    const read = vi.fn(async () => {
      await h.request(async () => ({ ...old, aureliaNavigation: true }));
      await h.watch();
      return old;
    });
    expect(await h.hover(read)).toBeNull();
    expect(read).toHaveBeenCalledOnce();
  });

  test("server refusal and a late owner change share one replay budget through conversion", async () => {
    vi.useFakeTimers();
    const h = fixture();
    const read = vi.fn().mockRejectedValueOnce({ code: LSPErrorCodes.ContentModified }).mockResolvedValue(old);
    const result = h.hover(async () => {
      const wire = await h.request(read).catch(() => null);
      if (wire != null) await h.change();
      return wire;
    });
    await vi.runAllTimersAsync();
    expect(await result).toBeNull();
    expect(read).toHaveBeenCalledTimes(2);
  });
});

describe("a modifier preview splits the two halves of one hover retry", () => {
  afterEach(() => vi.useRealTimers());

  function preview() {
    vi.useFakeTimers();
    const delivery = new EditorReadDelivery(() => 0);
    const caller = new CancellationTokenSource();
    const interest = new CancellationTokenSource();
    const script = {};
    const forward = (kind: "open" | "close") => delivery.forward("owner.ts", kind, async () => {}, script);
    const read = vi.fn(async () => "fresh").mockImplementationOnce(async () => {
      await forward("open");
      return "before reveal";
    });
    const run = () => delivery.read("textDocument/hover", {
      key: "owner.html", language: "html", current: () => true, hoverInterest: interest.token,
    }, caller.token, read);
    return { delivery, caller, interest, read, run, forward };
  }

  test("a clean definition closes after the first result but before the only retry", async () => {
    const h = preview();
    const pending = h.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.read).toHaveBeenCalledOnce();
    await h.forward("close");
    expect(await pending).toBe("fresh");
    expect(h.read).toHaveBeenCalledTimes(2);
  });

  test("an opener that stays gets one fresh answer, not an indefinite wait", async () => {
    const h = preview();
    const pending = h.run();
    await vi.runAllTimersAsync();
    expect(await pending).toBe("fresh");
    expect(h.read).toHaveBeenCalledTimes(2);
  });

  test.each(["editor", "caller", "invalidated"] as const)("withdraw on %s during preview", async mode => {
    const h = preview();
    const pending = h.run();
    await vi.advanceTimersByTimeAsync(0);
    if (mode === "editor") h.interest.cancel();
    if (mode === "caller") h.caller.cancel();
    if (mode === "invalidated") h.delivery.invalidate();
    expect(await pending).toBeNull();
    expect(h.read).toHaveBeenCalledOnce();
  });

  test("another open during recovery cannot purchase a third request", async () => {
    const h = preview();
    h.read.mockImplementationOnce(async () => {
      await h.forward("open");
      return "second stale answer";
    });
    const pending = h.run();
    await vi.advanceTimersByTimeAsync(0);
    await h.forward("close");
    expect(await pending).toBeNull();
    expect(h.read).toHaveBeenCalledTimes(2);
  });
});
