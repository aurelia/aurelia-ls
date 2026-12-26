import { afterEach, describe, expect, test, vi } from "vitest";
import { CancellationTokenSource } from "vscode-languageserver-protocol";
import { createMiddleware } from "../../out/client-middleware.js";
import { WatchImpact } from "../../out/core/watch-impact.js";
import { EditorReadDelivery } from "../../out/core/editor-read-delivery.js";

const schema = "aurelia-watch-impact/1";
const owner = { uri: "file:///app/model.ts", type: 2 as const };
const other = { uri: "file:///app/other.ts", type: 2 as const };
type Batch = {
  changes: typeof owner[];
  aureliaWatchImpact?: { schema: string; id: number };
};

function fixture(negotiated = true) {
  vi.useFakeTimers();
  const watches = new WatchImpact();
  let acknowledge!: (value: unknown) => void;
  const dispose = vi.fn();
  const send = vi.fn(async (_method: string, _batch: Batch) => {});
  const client = {
    initializeResult: { capabilities: { experimental: { aureliaWatchImpact: negotiated ? schema : "different" } } },
    onNotification(name: string, listener: typeof acknowledge) {
      expect(name).toBe("aurelia/watchImpact");
      acknowledge = listener;
      return { dispose };
    },
    sendNotification: send,
  };
  watches.attach(client as never);
  const fallback = vi.fn(async () => {});
  const change = (event = owner) => watches.observe(event, fallback);
  const token = new CancellationTokenSource();
  const delivery = new EditorReadDelivery(() => 0, watches);
  const read = (next: () => Promise<string>) => delivery.read("textDocument/hover", {
    key: "file:///app/view.html", language: "html", current: () => true,
  }, token.token, next);
  const marker = (i: number) => send.mock.calls[i]![1].aureliaWatchImpact!;
  return { acknowledge, dispose, watches, change, send, fallback, token, read, marker };
}

function held() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { open, wait: () => promise };
}

describe("activation-file handoff", () => {
  afterEach(() => vi.useRealTimers());
  const config = { uri: "file:///app/aurelia.project.json", type: 2 as const };

  test.each(["approved", "reset", "teardown", "caller", "registration"] as const)(
    "late ownership releases both listeners and its alarm on %s", async outcome => {
      const h = fixture(), approval = held();
      const delivery = new EditorReadDelivery(() => 0, h.watches);
      const until = performance.now() + 30_000;
      const caller = new Set<() => void>(), interest = new Set<() => void>();
      const token = (listeners: Set<() => void>) => ({
        isCancellationRequested: false,
        onCancellationRequested(listener: (event: unknown) => void) {
          if (outcome === "registration" && listeners === interest) throw new Error("could not subscribe");
          const fire = () => listener(undefined);
          listeners.add(fire);
          return { dispose() { listeners.delete(fire); } };
        },
      });
      const request = token(caller);
      const serve = vi.fn().mockImplementationOnce(async () => {
        h.watches.activation(config, approval.wait().then(() => true), undefined, () => until);
        return "prior";
      }).mockResolvedValue("fresh");
      const pending = delivery.read("textDocument/hover", {
        key: "file:///app/view.html", language: "html", current: () => true, hoverInterest: token(interest),
      }, request, serve);
      const result = outcome === "registration" ? expect(pending).rejects.toThrow("could not subscribe")
        : expect(pending).resolves.toBe(outcome === "approved" ? "fresh" : null);
      await vi.advanceTimersByTimeAsync(1_100);
      if (outcome !== "registration") {
        expect([caller.size, interest.size, vi.getTimerCount()]).toEqual([1, 1, 1]);
        if (outcome === "reset") h.watches.reset();
        if (outcome === "teardown") h.watches.dispose();
        if (outcome === "caller") {
          request.isCancellationRequested = true;
          for (const listener of caller) listener();
        }
      }
      approval.open();
      await result;
      expect([caller.size, interest.size, vi.getTimerCount()]).toEqual([0, 0, 0]);
      expect(serve).toHaveBeenCalledTimes(outcome === "approved" ? 2 : 1);
    },
  );

  test.each(["confirmed", "expired"] as const)(
    "late recovery borrows only the original admission window: %s", async outcome => {
      const h = fixture(), answer = held(), approval = held();
      const delivery = new EditorReadDelivery(() => 0, h.watches);
      const until = performance.now() + 30_000;
      const serve = vi.fn().mockImplementationOnce(async () => {
        h.watches.activation(config, approval.wait().then(() => true), undefined, () => until);
        await answer.wait();
        return "prior";
      }).mockResolvedValue("fresh");
      const candidate = delivery.read("textDocument/hover", {
        key: "file:///app/view.html", language: "html", current: () => true,
        hoverInterest: new CancellationTokenSource().token,
      }, h.token.token, serve);
      const done = vi.fn();
      void candidate.then(done);
      await vi.advanceTimersByTimeAsync(25_000);
      answer.open();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(done).not.toHaveBeenCalled();
      if (outcome === "confirmed") approval.open();
      await vi.advanceTimersByTimeAsync(1);
      if (outcome === "expired") {
        expect(done).toHaveBeenCalledWith(null);
        approval.open();
      }
      expect(await candidate).toBe(outcome === "confirmed" ? "fresh" : null);
      expect(serve).toHaveBeenCalledTimes(outcome === "confirmed" ? 2 : 1);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test.each(["missing-ack", "no-status", "no-interest", "definition", "contextual", "reset", "new-notice"] as const)(
    "a slow admission cannot substitute for %s", async why => {
      const h = fixture(), approval = held();
      const delivery = new EditorReadDelivery(() => 0, h.watches);
      const until = performance.now() + 30_000;
      const method = why === "definition" ? "textDocument/definition" : "textDocument/hover";
      const target = {
        key: "file:///app/view.html", language: "html", current: () => true,
        hoverInterest: why === "no-interest" ? undefined : new CancellationTokenSource().token,
      };
      const serve = vi.fn(async () => {
        h.watches.activation(config, approval.wait().then(() => true), () => true,
          () => why === "no-status" ? undefined : until);
        if (why === "missing-ack") void h.change();
        return "prior";
      });
      const pending = delivery.read(method, target, h.token.token, () =>
        delivery.request(method, target, h.token.token, serve, () => why === "contextual"));
      const finished = vi.fn();
      void pending.then(finished);
      await vi.advanceTimersByTimeAsync(1_000);
      if (why === "reset" || why === "new-notice") {
        expect(finished).not.toHaveBeenCalled();
        if (why === "reset") h.watches.reset();
        else h.watches.activation(config, Promise.resolve(true));
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(finished).toHaveBeenCalledWith(null);
      approval.open();
      expect(await pending).toBeNull();
      expect(serve).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test("a matching handoff permits a fresh hover, not re-use of the first or a second retry", async () => {
    const h = fixture();
    const serve = vi.fn(async () => {
      h.watches.activation(config, Promise.resolve(true));
      expect(h.watches.matchesActivation({ ...config, type: 3 })).toBe(false);
      expect(h.watches.matchesActivation(owner)).toBe(false);
      expect(h.watches.matchesActivation(config)).toBe(true);
      expect(h.watches.matchesActivation(config)).toBe(false);
      return "before";
    });
    expect(await h.read(serve)).toBeNull();
    expect(serve).toHaveBeenCalledTimes(2);
    expect(h.watches.matchesActivation(config)).toBe(false);
    expect(await h.read(async () => "now")).toBe("now");
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(["timeout", "replacement", "superseded", "rejection"] as const)(
    "%s cannot authorize a replay or retain the next reader", async why => {
      const h = fixture(), admission = held();
      const serve = vi.fn(async () => {
        h.watches.activation(config, why === "rejection"
          ? Promise.reject(new Error("not admitted")) : admission.wait().then(() => true));
        return "before";
      });
      const candidate = h.read(serve);
      await vi.advanceTimersByTimeAsync(0);
      if (why === "replacement") h.watches.reset();
      if (why === "superseded") h.watches.activation(config, Promise.resolve(true));
      if (why === "timeout") await vi.advanceTimersByTimeAsync(1000);
      expect(await candidate).toBeNull();
      expect(serve).toHaveBeenCalledOnce();
      expect(h.watches.matchesActivation(config)).toBe(false);
      expect(await h.read(async () => { admission.open(); return "now"; })).toBe("now");
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test("cancelling one observer does not revoke a waiting peer's independent admission", async () => {
    const h = fixture(), admission = held();
    const first = h.read(async () => {
      h.watches.activation(config, admission.wait().then(() => true));
      return "old";
    });
    await vi.advanceTimersByTimeAsync(0);
    const next = vi.fn(async () => "new");
    const peer = new EditorReadDelivery(() => 0, h.watches).read("textDocument/hover", {
      key: "file:///app/peer.html", language: "html", current: () => true,
    }, undefined, next);
    h.token.cancel();
    expect(await first).toBeNull();
    expect(next).not.toHaveBeenCalled();
    admission.open();
    expect(await peer).toBe("new");
    expect(next).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(["confirmed", "expired"] as const)("a repeated notification inherits the same delivery deadline: %s", async outcome => {
    const h = fixture(), first = held(), latest = held();
    const serve = vi.fn().mockImplementationOnce(async () => {
      h.watches.activation(config, first.wait().then(() => true), () => true);
      return "before";
    }).mockResolvedValue("fresh");
    const candidate = h.read(serve);
    await vi.advanceTimersByTimeAsync(800);
    h.watches.activation(config, latest.wait().then(() => true));
    // Both SDK duplicates may trail both lifecycle notifications.
    expect(h.watches.matchesActivation(config)).toBe(true);
    expect(h.watches.matchesActivation(config)).toBe(true);
    expect(h.watches.matchesActivation(config)).toBe(false);
    first.open();
    await vi.advanceTimersByTimeAsync(199);
    expect(serve).toHaveBeenCalledOnce();
    if (outcome === "confirmed") latest.open();
    else await vi.advanceTimersByTimeAsync(1);
    expect(await candidate).toBe(outcome === "confirmed" ? "fresh" : null);
    expect(serve).toHaveBeenCalledTimes(outcome === "confirmed" ? 2 : 1);
    latest.open();
    expect(vi.getTimerCount()).toBe(0);
  });
});

function diagnosticFixture() {
  const h = fixture();
  const parse = (s: string) => ({ path: new URL(s).pathname, toString: () => s });
  const doc = { uri: parse("file:///app/view.html"), languageId: "html", version: 1, isClosed: false };
  const dependency = { ...doc, uri: parse(owner.uri), languageId: "typescript" };
  const published = vi.fn();
  const middleware = createMiddleware({
    CancellationError: class extends Error { override readonly name = "Canceled"; },
    Uri: { parse },
    workspace: { textDocuments: [doc], workspaceFolders: [], getConfiguration: () => ({ get: () => "auto" }) },
  } as never, {} as never, {
    client: {}, watches: h.watches, currentIncarnation: () => 1,
  } as never, undefined, { acceptDiagnosticResult: published } as never);
  const watch = () => middleware.workspace!.didChangeWatchedFile!(owner, async () => {});
  const pull = (next: () => Promise<unknown>) => middleware.provideDiagnostics!(
    doc as never, "last", h.token.token, next as never,
  );
  const edit = () => middleware.didChange!({ document: dependency, contentChanges: [{}] } as never, async () => {});
  const open = () => middleware.didOpen!({ ...dependency, isDirty: false } as never, async () => {});
  return { ...h, doc, published, watch, pull, edit, open };
}

describe("diagnostic publication across watcher traffic", () => {
  afterEach(() => vi.useRealTimers());

  test.each([
    { kind: "full", resultId: "current", items: [{ message: "preserved" }] },
    { kind: "full", resultId: "repair", items: [] },
    { kind: "unChanged", resultId: "last" },
  ])("returns the exact SDK report after all overlapping batches prove no impact: %o", async report => {
    const h = diagnosticFixture();
    const next = vi.fn(async () => { void h.watch(); return report; });
    const answer = expect(h.pull(next)).resolves.toBe(report);
    await vi.advanceTimersByTimeAsync(0);
    void h.watch();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.published).not.toHaveBeenCalled();
    h.acknowledge({ ...h.marker(1), changed: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.published).not.toHaveBeenCalled();
    h.acknowledge({ ...h.marker(0), changed: false });
    await answer;
    expect(next).toHaveBeenCalledOnce();
    expect(h.published).toHaveBeenCalledOnce();
  });

  test.each(["changed", "edit", "clean open", "cancel", "lost", "fallback", "wrong id"])(
    "no-impact evidence cannot hide %s during diagnostic delivery", async why => {
      const h = diagnosticFixture();
      const report = why === "fallback" ? { kind: "full", items: [] }
        : why === "wrong id" ? { kind: "unChanged", resultId: "different" }
          : { kind: "full", resultId: "candidate", items: [] };
      // These two events can share a batch id, despite the second arriving *after* admission.
      void h.watch();
      const next = vi.fn(async () => { void h.watch(); return report; });
      const answer = expect(h.pull(next)).rejects.toMatchObject({ name: "Canceled" });
      await vi.advanceTimersByTimeAsync(250);
      if (why === "edit") await h.edit();
      if (why === "clean open") await h.open();
      if (why === "cancel") h.token.cancel();
      if (why === "lost") await vi.advanceTimersByTimeAsync(1_000);
      else h.acknowledge({ ...h.marker(0), changed: why === "changed" });
      await answer;
      expect(h.published).not.toHaveBeenCalled();
      expect(next).toHaveBeenCalledOnce();
      if (why !== "cancel") {
        const fresh = { kind: "full", resultId: "current", items: [] };
        expect(await h.pull(async () => fresh)).toBe(fresh);
      }
    },
  );
});

describe("file event ordering and delivery receipts", () => {
  afterEach(() => vi.useRealTimers());

  test("caps continuous debounce from the first event and preserves every event without marker traffic when idle", async () => {
    const h = fixture();
    const events = Array.from({ length: 10 }, (_, n) => ({ ...owner, uri: owner.uri + n }));
    const pending = [];
    for (const event of events) {
      pending.push(h.change(event));
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(h.send.mock.calls.map(([, p]) => p.changes.length)).toEqual([3, 3, 3]);
    await vi.runAllTimersAsync();
    await Promise.all(pending);
    expect(h.send.mock.calls.flatMap(([, p]) => p.changes)).toEqual(events);
    for (const [method, batch] of h.send.mock.calls) {
      expect(method).toBe("workspace/didChangeWatchedFiles");
      expect(batch.aureliaWatchImpact).toBeUndefined();
    }
    expect(h.fallback).not.toHaveBeenCalled();
  });

  test("flushes before a new read instead of allowing it to overtake a pending batch", async () => {
    const h = fixture(), blocked = held();
    h.send.mockImplementationOnce(blocked.wait);
    const posted = h.change();
    const next = vi.fn(async () => "fresh");
    const answer = h.read(next);
    expect(h.send).toHaveBeenCalledOnce();
    expect(next).not.toHaveBeenCalled();
    blocked.open();
    await posted;
    expect(await answer).toBe("fresh");
    expect(next).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("waiting for an older reply's receipt does not hold a later independent read", async () => {
    const h = fixture();
    const pending = h.read(async () => { void h.change(); return "candidate"; });
    await vi.advanceTimersByTimeAsync(0);
    expect(await h.read(async () => "later")).toBe("later");
    h.acknowledge({ ...h.marker(0), changed: false });
    expect(await pending).toBe("candidate");
  });

  test("a busy Worker has a delivery window after returning, not a deadline starting at send", async () => {
    const h = fixture(), response = held();
    const next = vi.fn(async () => { await response.wait(); return "candidate"; });
    const pending = h.read(next);
    const sent = h.change();
    await vi.advanceTimersByTimeAsync(2_000);
    await sent;
    response.open();
    await vi.advanceTimersByTimeAsync(500);
    h.acknowledge({ ...h.marker(0), changed: false });
    expect(await pending).toBe("candidate");
    expect(next).toHaveBeenCalledOnce();
  });

  test("uses each batch once, ignores malformed and out-of-order receipts, and does not lose a real change", async () => {
    const h = fixture(), response = held();
    const read = vi.fn().mockImplementationOnce(async () => { await response.wait(); return "old"; }).mockResolvedValue("fresh");
    const candidate = h.read(read);
    void h.change();
    await vi.advanceTimersByTimeAsync(260);
    void h.change(other);
    await vi.advanceTimersByTimeAsync(260);
    response.open();
    h.acknowledge({ ...h.marker(1), changed: false });
    h.acknowledge({ ...h.marker(1), changed: false });
    h.acknowledge({ ...h.marker(0), schema: "old", changed: false });
    h.acknowledge({ ...h.marker(0), changed: "false" });
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledOnce();
    h.acknowledge({ ...h.marker(0), changed: true });
    expect(await candidate).toBe("fresh");
    expect(read).toHaveBeenCalledTimes(2);
  });

  test.each(["missing", "stop", "cancel"])("withdraws on %s and a late receipt cannot authorize a successor", async why => {
    const h = fixture();
    const read = vi.fn(async () => { void h.change(); return "old"; });
    const candidate = h.read(read);
    await vi.advanceTimersByTimeAsync(0);
    if (why === "missing") await vi.advanceTimersByTimeAsync(1_000);
    if (why === "stop") h.watches.reset();
    if (why === "cancel") h.token.cancel();
    expect(await candidate).toBeNull();
    expect(read).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    if (why === "cancel") return;
    const next = vi.fn().mockImplementationOnce(async () => { void h.change(); return "wrong"; }).mockResolvedValue("new");
    const successor = h.read(next);
    await vi.advanceTimersByTimeAsync(0);
    expect(h.marker(1).id).toBeGreaterThan(h.marker(0).id);
    h.acknowledge({ ...h.marker(0), changed: false });
    h.acknowledge({ ...h.marker(1), changed: true });
    expect(await successor).toBe("new");
  });

  test.each([false, true])("restores a failed batch only for the same Worker (restart=%s)", async restart => {
    const h = fixture(), failed = held();
    h.send.mockImplementationOnce(async () => { await failed.wait(); throw new Error("could not post"); });
    const candidate = h.read(async () => "old");
    const first = expect(h.change()).rejects.toThrow("could not post");
    await vi.advanceTimersByTimeAsync(0);
    if (restart) h.watches.reset();
    failed.open();
    await first;
    expect(await candidate).toBeNull();
    const next = h.change(other);
    await vi.advanceTimersByTimeAsync(250);
    await next;
    expect(h.send.mock.calls[1]![1].changes).toEqual(restart ? [other] : [owner, other]);
    expect(await h.read(async () => "new")).toBe("new");
  });

  test("receipt overflow cannot turn lost evidence into a healthy no-op or poison later readers", async () => {
    const h = fixture(), blocked = held();
    const serve = vi.fn(async () => { await blocked.wait(); return "before"; });
    const earlier = h.read(serve);
    // Exceed the outstanding-receipt bound without a single acknowledgement.
    for (let index = 0; index < 129; index++) {
      const post = h.change();
      await vi.advanceTimersByTimeAsync(250);
      await post;
    }
    expect(h.send).toHaveBeenCalledTimes(129);
    expect(await h.read(async () => "independent")).toBe("independent");
    for (let index = 128; index >= 0; index--) {
      h.acknowledge({ ...h.marker(index), changed: false });
    }
    blocked.open();
    await expect(earlier).resolves.toBeNull();
    expect(serve).toHaveBeenCalledOnce();
    expect(await h.read(async () => "after")).toBe("after");
    expect(vi.getTimerCount()).toBe(0);
  });

  test("retirement clears queued work without duplicate delivery or a dangling listener", async () => {
    const h = fixture();
    const pending = h.change();
    h.watches.dispose();
    h.watches.dispose();
    await pending;
    await vi.runAllTimersAsync();
    expect(h.dispose).toHaveBeenCalledOnce();
    expect(h.send).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a server without the matching capability keeps SDK forwarding, not an assumed no-op", async () => {
    const h = fixture(false);
    const read = vi.fn().mockImplementationOnce(async () => { await h.change(); return "old"; }).mockResolvedValue("fresh");
    expect(await h.read(read)).toBe("fresh");
    expect(h.fallback).toHaveBeenCalledOnce();
    expect(h.send).not.toHaveBeenCalled();
  });
});
