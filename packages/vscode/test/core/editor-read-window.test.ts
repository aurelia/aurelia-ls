import { afterEach, describe, expect, test, vi } from "vitest";
import { CancellationTokenSource, CodeActionTriggerKind, LSPErrorCodes } from "vscode-languageserver-protocol";
import { createMiddleware } from "../../out/client-middleware.js";

function fixture(initialConfirmation?: Promise<boolean>) {
  const uri = "file:///workspace/view.html";
  const doc = { uri: { toString: () => uri }, languageId: "html", version: 1, isClosed: false };
  const documents = [doc];
  const client = {};
  let incarnation: number | null = 1;
  const middleware = createMiddleware(
    { workspace: { textDocuments: documents } } as never,
    { warn: vi.fn() } as never,
    { client, currentIncarnation: () => incarnation, initialConfirmation } as never,
  );
  const send = middleware.sendRequest!;
  const calls: string[] = [];
  const ask = (method: string, respond: () => Promise<unknown>, token?: CancellationTokenSource["token"], explicit = false) =>
    send(method, {
      textDocument: { uri }, position: { line: 0, character: 2 },
      context: { triggerKind: explicit ? CodeActionTriggerKind.Invoked : CodeActionTriggerKind.Automatic },
    }, token, () => {
      calls.push(method);
      return respond() as never;
    });
  return { calls, ask, send, doc, documents, replace: (value: number | null) => { incarnation = value; } };
}

function held() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { release, read: () => promise };
}

const highlight = "textDocument/documentHighlight";
const hover = "textDocument/hover";
const fold = "textDocument/foldingRange";
const automatic = "textDocument/codeAction";
const answer = async () => "answer";

describe("passive editor reads", () => {
  afterEach(() => vi.useRealTimers());

  test("a synchronous refusal rejects the request and hands off its slot", async () => {
    const { ask } = fixture();
    const failure = new Error("no connection");
    const request = ask(fold, () => { throw failure; });
    await expect(request).rejects.toBe(failure);
    await expect(ask(highlight, answer)).resolves.toBe("answer");
  });

  test("holds cold decorations behind admission and diagnostics without holding a hover", async () => {
    vi.useFakeTimers();
    const admission = held(), diagnostics = held();
    const { ask, calls } = fixture(admission.read().then(() => true));
    const tokens = "textDocument/semanticTokens/full";
    const queued = ask(tokens, answer);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([]);
    admission.release();
    const pull = ask("textDocument/diagnostic", diagnostics.read);
    await vi.advanceTimersByTimeAsync(5);
    expect(await ask(hover, answer)).toBe("answer");
    expect(calls).toEqual(["textDocument/diagnostic", hover]);
    diagnostics.release();
    await pull;
    expect(await queued).toBe("answer");
    expect(calls.at(-1)).toBe(tokens);
  });

  test.each(["reject", "edit"])("withdraws early decoration work after %s during admission", async outcome => {
    const admission = held();
    const { ask, calls, doc } = fixture(admission.read().then(() => outcome !== "reject"));
    const read = ask(fold, answer);
    if (outcome === "edit") doc.version++;
    admission.release();
    await expect(read).rejects.toMatchObject({
      code: outcome === "edit" ? LSPErrorCodes.ContentModified : LSPErrorCodes.RequestCancelled,
    });
    expect(calls).toEqual([]);
  });

  test("cancels a superseded highlight without waiting for or canceling admission", async () => {
    const admission = held(), cancel = new CancellationTokenSource();
    const { ask, calls } = fixture(admission.read().then(() => true));
    const early = ask(highlight, answer, cancel.token);
    const live = ask(fold, answer);
    cancel.cancel();
    await expect(early).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
    expect(calls).toEqual([]);
    admission.release();
    expect(await live).toBe("answer");
    expect(calls).toEqual([fold]);
    cancel.dispose();
  });

  test("lets a hover pass waiting work and keeps the slot through its single stale retry", async () => {
    vi.useFakeTimers();
    const { ask, calls } = fixture();
    const first = held(), retry = held();
    const running = ask(fold, first.read);
    const queued = ask(highlight, answer);
    const last = ask(automatic, answer);
    let count = 0;
    const point = ask(hover, async () => {
      if (++count === 1) throw { code: LSPErrorCodes.ContentModified };
      await retry.read();
      return "fresh";
    });
    first.release();
    await running;
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual([fold, hover, hover]);
    retry.release();
    expect(await point).toBe("fresh");
    expect(await Promise.all([queued, last])).toEqual(["answer", "answer"]);
    expect(calls).toEqual([fold, hover, hover, highlight, automatic]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("does not serialize explicit fixes, workspace checks, diagnostics or another client", async () => {
    const { ask, calls } = fixture();
    const first = held();
    const running = ask("textDocument/semanticTokens/full", first.read);
    const queued = ask("aurelia/getRelatedFileSources", answer);
    for (const method of [automatic, "textDocument/diagnostic", "aurelia/workspaceStatus",
      "aurelia/supportSnapshot", "textDocument/completion", "textDocument/definition"]) {
      expect(await ask(method, answer, undefined, true)).toBe("answer");
    }
    expect(await fixture().ask(highlight, answer)).toBe("answer");
    expect(calls).not.toContain("aurelia/getRelatedFileSources");
    first.release();
    await running;
    expect(await queued).toBe("answer");
  });

  test("does not hold a pending HTML language switch behind a slow decoration", async () => {
    const { ask, send } = fixture();
    const first = held();
    const running = ask(fold, first.read);
    const mode = vi.fn(answer);
    const context = vi.fn(answer);
    const uri = "file:///workspace/view.html";
    const plain = send("aurelia/sourceOwnership", { uri }, undefined, context);
    const changing = send("aurelia/sourceOwnership", { uri, embeddedValidation: { revision: "draft" } }, undefined, mode);
    expect(mode).toHaveBeenCalledOnce();
    expect(context).not.toHaveBeenCalled();
    first.release();
    await Promise.all([running, plain, changing]);
    expect(context).toHaveBeenCalledOnce();
  });

  test.each(["edit", "reopen", "mode", "restart", "retirement"])("never sends an old position after %s", async change => {
    const { ask, calls, doc, documents, replace } = fixture();
    const first = held();
    const running = ask(fold, first.read);
    const queued = ask(highlight, answer);
    if (change === "restart") replace(2);
    if (change === "retirement") replace(null);
    if (change === "edit") doc.version++;
    if (change === "reopen") documents[0] = { ...doc };
    if (change === "mode") doc.languageId = "aurelia-html";
    const next = ask(automatic, answer);
    first.release();
    await running;
    await expect(queued).rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
    expect(await next).toBe("answer");
    expect(calls).toEqual([fold, automatic]);
  });

  test("cancels a waiter immediately; an error on the active read still releases the next", async () => {
    const { ask, calls } = fixture();
    const first = held(), cancel = new CancellationTokenSource();
    const running = ask(automatic, async () => { await first.read(); throw new Error("failed"); });
    const queued = ask(highlight, answer, cancel.token);
    const next = ask(fold, answer);
    cancel.cancel();
    await expect(queued).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
    expect(calls).toEqual([automatic]);
    first.release();
    await expect(running).rejects.toThrow("failed");
    expect(await next).toBe("answer");
    expect(calls).toEqual([automatic, fold]);
    cancel.dispose();
  });

  test("bounds queueing behind a stalled request without inventing a response", async () => {
    vi.useFakeTimers();
    const { ask, calls } = fixture();
    const first = held();
    const running = ask(fold, first.read);
    const queued = ask(highlight, answer);
    expect(calls).toEqual([fold]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await queued).toBe("answer");
    expect(calls).toEqual([fold, highlight]);
    first.release();
    await running;
    expect(vi.getTimerCount()).toBe(0);
  });
});
