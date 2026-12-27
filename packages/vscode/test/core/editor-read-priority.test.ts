import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { CancellationTokenSource, LSPErrorCodes, ResponseError } from "vscode-languageserver-protocol";
import { createMiddleware } from "../../out/client-middleware.js";
import { ActiveTemplateOwnership } from "../../out/core/active-template-ownership.js";
import { LspFacade } from "../../out/core/lsp-facade.js";

const hover = "textDocument/hover";
const pull = "textDocument/diagnostic";
const fold = "textDocument/foldingRange";
const owner = "aurelia/sourceOwnership";
const keys = "aurelia/getRelatedFileSources";

function document(name: string, languageId = "html") {
  return { uri: { toString: () => "file:///app/" + name }, version: 1, languageId, isClosed: false };
}

const answer = async () => "accepted";

function held() {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  return { release, respond: async () => { await gate; return "accepted"; } };
}

function fixture(initialConfirmation?: Promise<boolean>) {
  const active = document("app.html");
  const sibling = document("list.html");
  const other = document("card.html");
  const script = document("app.ts", "typescript");
  const textDocuments = [active, sibling, other, script];
  const visible = new Set<(editors: { document: typeof active }[]) => void>();
  const window = {
    activeTextEditor: { document: active },
    visibleTextEditors: [{ document: active }],
    onDidChangeVisibleTextEditors(listener: (editors: { document: typeof active }[]) => void) {
      visible.add(listener);
      return { dispose() { visible.delete(listener); } };
    },
  };
  const show = (doc: typeof active) => {
    window.visibleTextEditors.push({ document: doc });
    for (const listener of visible) listener(window.visibleTextEditors);
  };
  let interest = new CancellationTokenSource();
  const focus = (doc: typeof active) => {
    interest.cancel();
    interest.dispose();
    interest = new CancellationTokenSource();
    window.activeTextEditor = { document: doc };
    window.visibleTextEditors = [{ document: doc }];
    for (const listener of visible) listener(window.visibleTextEditors);
  };
  const manager = {
    client: {}, initialConfirmation, incarnation: 1,
    editorInterest: (doc: typeof active) => window.activeTextEditor.document === doc ? interest.token : undefined,
    currentIncarnation() { return this.incarnation; },
  };
  const middleware = createMiddleware({ window, workspace: { textDocuments } } as never, {} as never, manager as never);
  const calls: string[] = [];
  const ask = (method: string, doc = active, perform = answer, source = new CancellationTokenSource()) =>
    middleware.sendRequest!(method, method === owner ? { uri: doc.uri.toString() } : { textDocument: { uri: doc.uri.toString() } },
      source.token, () => {
        calls.push(method);
        return perform() as never;
      });
  const context = (source = new CancellationTokenSource()) =>
    new ActiveTemplateOwnership(active as never, source.token).run(() => ask(owner, active, answer, source));
  return { active, sibling, other, script, textDocuments, manager, window, calls, ask, context, show, focus, visible };
}

// The pull for the destination can be posted *before* that tab is shown.
// The SDK offers a replacement for the old tab after its cancellation.
async function crossedPulls(reason: "caller" | "server" | "failed" | "answered" = "caller") {
  const f = fixture();
  const left = held(), current = held(), source = new CancellationTokenSource(), lead = new CancellationTokenSource();
  const error = new ResponseError(reason === "server" ? LSPErrorCodes.RequestCancelled : -32603, "interrupted");
  f.focus(f.sibling);
  const initial = f.ask(pull, f.sibling, async () => {
    await left.respond();
    if (reason === "server" || reason === "failed") throw error;
    return "accepted";
  }, source);
  const running = f.ask(pull, f.active, current.respond, lead);
  f.focus(f.active);
  if (reason === "caller") source.cancel();
  left.release();
  if (reason === "server" || reason === "failed") await expect(initial).rejects.toBe(error);
  else await expect(initial).resolves.toBe("accepted");
  source.dispose();
  expect(f.calls).toEqual([pull, pull]);
  return { ...f, current, running, lead };
}

describe("active editor admission", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  test("keeps the initial diagnostic opportunity but not a whole backlog ahead of active ownership", async () => {
    const opening = held();
    const { ask, calls, active, context } = fixture(opening.respond().then(() => true));
    const discovery = ask(owner);
    const current = context();
    const gate = held();
    const diagnostic = ask(pull, active, gate.respond);
    expect(calls).toEqual([pull]);
    opening.release();
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([pull, owner]);
    expect(await current).toBe("accepted");
    gate.release();
    await Promise.all([diagnostic, discovery]);
    expect(calls).toEqual([pull, owner, owner]);
  });

  test("prioritizes only the live context token; one deadline spans all facade retries", async () => {
    const { ask, calls, active, context, manager } = fixture();
    const gate = held();
    const running = ask(hover, active, gate.respond);
    const source = new CancellationTokenSource();
    const discovery = new ActiveTemplateOwnership(active as never, source.token).run(() => ask(owner));
    const attempts: number[] = [];
    const client = Object.assign(manager.client, {
      sendRequest: () => ask(keys, active, async () => {
        attempts.push(performance.now());
        if (attempts.length === 1) throw new ResponseError(LSPErrorCodes.ContentModified, "stale");
        return "accepted";
      }, source),
    });
    const session = { client, workspace: { uri: "file:///app", key: "app" }, incarnation: 1 };
    const logger = { child: () => ({ debug() {}, warn() {} }) };
    const facade = new LspFacade({
      sessions: [session], onDidChangeSessions: () => ({ dispose() {} }),
    } as never, logger as never);
    try {
      const reading = facade.getRelatedFileSources(session as never, source.token, undefined, []);
      expect(await context(source)).toBe("accepted");
      expect(calls).toEqual([hover, owner]);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(attempts).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toEqual([60_000, 60_000]);
      expect(await reading).toBe("accepted");
      expect(await discovery).toBe("accepted");
    } finally {
      gate.release();
      await running;
      source.dispose();
      facade.dispose();
    }
  });

  test("a tab left behind cannot strand F12 or the following references command", async () => {
    const { ask, calls, active, sibling, other, visible } = fixture();
    const first = held(), jump = held(), one = held();
    const current = ask(hover, active, first.respond);
    const parked = ask(pull, sibling, one.respond);
    const second = ask(pull, other);
    const decoration = ask(fold);
    expect(visible.size).toBe(1);
    expect(calls).toEqual([hover]);
    first.release();
    await current;
    await vi.advanceTimersByTimeAsync(6);
    const definition = ask("textDocument/definition", active, jump.respond);
    await vi.advanceTimersByTimeAsync(25);
    expect(calls).toEqual([hover, "textDocument/definition"]);
    jump.release();
    await definition;
    await vi.advanceTimersByTimeAsync(6);
    await ask("textDocument/references");
    expect(calls).toEqual([hover, "textDocument/definition", "textDocument/references", pull]);
    one.release();
    await Promise.all([parked, second, decoration]);
    expect(calls.slice(-3)).toEqual([pull, pull, fold]);
    expect(visible.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(["caller", "server"] as const)("a %s cancellation can return just before the new tab offers hover", async reason => {
    const f = await crossedPulls(reason);
    const retry = f.ask(pull, f.sibling);
    const passive = f.ask(fold);
    expect(f.calls).toEqual([pull, pull]);
    const entered = held();
    const gesture = f.ask(hover, f.active, entered.respond);
    f.current.release();
    await f.running;
    await vi.advanceTimersByTimeAsync(30);
    expect(f.calls).toEqual([pull, pull, hover]);
    entered.release();
    await gesture;
    await f.ask("textDocument/definition");
    await f.ask("textDocument/references");
    await expect(retry).resolves.toBe("accepted");
    await passive;
    expect(f.calls).toEqual([pull, pull, hover, "textDocument/definition", "textDocument/references", pull, fold]);
    expect(f.visible.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(["answer", "cancel", "split", "switch", "deadline"] as const)(
    "without a gesture the hidden successor proceeds on %s", async release => {
      const f = await crossedPulls();
      const retry = f.ask(pull, f.sibling);
      expect(f.calls).toEqual([pull, pull]);
      if (release === "answer") f.current.release();
      if (release === "cancel") f.lead.cancel();
      if (release === "split") f.show(f.sibling);
      if (release === "switch") f.focus(f.other);
      if (release === "deadline") {
        await vi.advanceTimersByTimeAsync(59_999);
        expect(f.calls).toEqual([pull, pull]);
        await vi.advanceTimersByTimeAsync(1);
      }
      await expect(retry).resolves.toBe("accepted");
      expect(f.calls).toEqual([pull, pull, pull]);
      expect(f.visible.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
      f.current.release();
      await f.running;
    },
  );

  test.each(["answered", "failed", "fresh", "edit", "reopen", "returned", "later"] as const)(
    "no general background delay or inherited handoff after %s", async why => {
      const f = await crossedPulls(why === "answered" || why === "failed" ? why : "caller");
      const next = held();
      let replacement;
      if (why === "edit") f.sibling.version++;
      if (why === "reopen") f.textDocuments[1] = document("list.html");
      if (why === "returned") { f.focus(f.other); f.focus(f.active); }
      if (why === "later") {
        f.current.release();
        await f.running;
        replacement = f.ask(pull, f.active, next.respond);
      }
      const retry = f.ask(pull, why === "fresh" ? f.other : f.textDocuments[1]);
      expect(f.visible.size).toBe(0);
      await expect(retry).resolves.toBe("accepted");
      f.current.release();
      next.release();
      await Promise.all([f.running, replacement]);
    },
  );

  test("idle, visible, script and unconfirmed pulls do not queue; a split editor unblocks its own pull", async () => {
    const { ask, calls, active, sibling, other, script, show, manager, visible } = fixture();
    await ask(pull, sibling);
    const gate = held();
    const running = ask(hover, active, gate.respond);
    const parked = ask(pull, sibling);
    await ask(pull, active);
    await ask(pull, script);
    show(sibling);
    expect(await parked).toBe("accepted");
    await ask(pull, sibling);
    manager.incarnation = null;
    await ask(pull, other);
    expect(calls).toEqual([pull, hover, pull, pull, pull, pull, pull]);
    expect(visible.size).toBe(0);
    gate.release();
    await running;
  });

  test("withdrawal doesn't cancel a waiting peer or lose its handoff", async () => {
    const { ask, calls, active, sibling, other, visible } = fixture();
    const gate = held(), source = new CancellationTokenSource();
    const running = ask(hover, active, gate.respond);
    const first = ask(pull, sibling);
    const cancelled = ask(pull, other, answer, source);
    gate.release();
    await running;
    source.cancel();
    await expect(cancelled).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
    expect(calls).toEqual([hover]);
    await vi.advanceTimersByTimeAsync(30);
    expect(await first).toBe("accepted");
    expect(calls).toEqual([hover, pull]);
    expect(visible.size).toBe(0);
    source.dispose();
  });

  test.each(["edit", "same-version reopen", "session"])("retrigger instead of producing an empty diagnostic after %s", async change => {
    const { ask, calls, active, sibling, manager, textDocuments, visible } = fixture();
    const gate = held(), running = ask(hover, active, gate.respond);
    const delayed = ask(pull, sibling);
    const refusal = expect(delayed).rejects.toMatchObject({
      code: LSPErrorCodes.ServerCancelled, data: { retriggerRequest: true },
    });
    if (change === "edit") sibling.version++;
    if (change === "same-version reopen") textDocuments[1] = document("list.html");
    if (change === "session") manager.incarnation++;
    gate.release();
    await running;
    await vi.advanceTimersByTimeAsync(30);
    await refusal;
    expect(calls).toEqual([hover]);
    expect(await ask(pull, textDocuments[1])).toBe("accepted");
    expect(visible.size).toBe(0);
  });

  test("a stalled command cannot prevent a live hidden diagnostic from ever dispatching", async () => {
    const { ask, calls, active, sibling } = fixture();
    const gate = held();
    const blocked = ask("textDocument/definition", active, gate.respond);
    const delayed = ask(pull, sibling);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await delayed).toBe("accepted");
    expect(calls).toEqual(["textDocument/definition", pull]);
    gate.release();
    await blocked;
  });
});
