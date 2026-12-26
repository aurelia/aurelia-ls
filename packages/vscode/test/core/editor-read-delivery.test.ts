import { afterEach, describe, expect, test, vi } from "vitest";
import { CancellationTokenSource, LSPErrorCodes } from "vscode-languageserver-protocol";
import { createMiddleware } from "../../out/client-middleware.js";
import { EditorReadDelivery } from "../../out/core/editor-read-delivery.js";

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
    request, hover, view, owner, peer, token,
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

describe("editor read delivery", () => {
  afterEach(() => vi.useRealTimers());
  const old = { contents: "count: number" };
  const fresh = { contents: "count: string" };
  const failed = async () => { throw new Error("not sent"); };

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
