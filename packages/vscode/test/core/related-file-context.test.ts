import { setImmediate as drain } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import type { ClientContext } from "../../src/core/context.js";
import { RelatedFileContext } from "../../src/related-file-context.js";
import { createVscodeApi } from "../helpers/vscode-stub.js";

const app = "vscode-remote://ssh-remote+one/project";
const html = app + "/card.html";
const script = app + "/card.ts";
const excluded = app + "/excluded/other.ts";
const session = { workspace: { key: app }, client: {}, incarnation: 1 };
type Answer = { resultId: string; uris: readonly string[] | null };

function harness(initial: readonly string[] = [html]) {
  const { vscode, recorded } = createVscodeApi();
  const editor = (uri: string) => ({
    document: { uri: vscode.Uri.parse(uri), languageId: uri.endsWith(".html") ? "html" : "typescript" },
  });
  const show = (...uris: string[]) => recorded.fireVisibleTextEditorsChanged(uris.map(editor));
  show(...initial);
  let sessions = [session];
  const changed = new vscode.EventEmitter<void>();
  const analysis = new vscode.EventEmitter<{ workspace: { key: string }; changeKind: "topology" }>();
  const read = vi.fn(async (_session: typeof session, _token: unknown, previous?: string, _uris?: readonly string[]): Promise<Answer> =>
    previous ? { resultId: previous, uris: null } : { resultId: "first", uris: [html, script] });
  const runCommand = vscode.commands.executeCommand;
  const execute = vi.spyOn(vscode.commands, "executeCommand");
  const ctx = {
    vscode,
    logger: { warn: vi.fn() },
    languageClient: {
      get sessions() { return sessions; },
      sessionForUri: (uri: { toString(): string }) => sessions.find(s =>
        uri.toString().startsWith(s.workspace.key + "/") && uri.toString() !== excluded),
      onDidChangeSessions: changed.event,
    },
    lsp: { getRelatedFileSources: read, onAnalysisChanged: analysis.event },
  };
  return {
    read, execute, runCommand, warn: ctx.logger.warn,
    show,
    focus: (uri?: string) => recorded.fireActiveTextEditorChanged(uri ? editor(uri) : undefined),
    start: () => new RelatedFileContext(ctx as unknown as ClientContext),
    value: () => recorded.contextValues.get("aurelia.relatedFileUris"),
    refresh: () => analysis.fire({ workspace: session.workspace, changeKind: "topology" }),
    replace(next: typeof sessions) { sessions = next; changed.fire(); },
  };
}

test("does not open a project on startup without eligible editors; requests the visible group once", async () => {
  const h = harness([]);
  const context = h.start();
  try {
    await context.waitForInitialSources();
    h.refresh();
    h.show(excluded);
    expect(h.read).not.toHaveBeenCalled();
    h.show(script, html, script, excluded);
    await drain();
    expect(h.read).toHaveBeenCalledExactlyOnceWith(session, expect.anything(), undefined, [html, script]);
    h.focus(script);
    h.focus(html);
    h.show(html, script);
    expect(h.read).toHaveBeenCalledTimes(1);
    h.show();
    expect(h.value()).toEqual({ [html]: true, [script]: true });
    h.focus();
    await drain();
    expect(h.value()).toEqual({});
    h.refresh();
    expect(h.read).toHaveBeenCalledTimes(1);
  } finally {
    context.dispose();
  }
});

test("discards a late superseded selection even when the same workspace and Worker stay live", async () => {
  const h = harness();
  let release!: (answer: Answer) => void;
  h.read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const context = h.start();
  const ready = vi.fn();
  const waiting = context.waitForInitialSources().then(ready);
  const next = app + "/other.html";
  try {
    h.read.mockResolvedValueOnce({ resultId: "next", uris: [next] });
    h.show(next);
    await drain();
    expect(ready).toHaveBeenCalledOnce();
    expect(h.read.mock.calls[0]?.[1]).toMatchObject({ isCancellationRequested: true });
    expect(h.value()).toEqual({ [next]: true });
    release({ resultId: "stale", uris: [script] });
    await waiting;
    await drain();
    expect(h.value()).toEqual({ [next]: true });
  } finally {
    context.dispose();
  }
});

test("withdraws a nested folder from its old parent and waits for a new proof when it returns", async () => {
  const child = { workspace: { key: app + "/nested" }, client: {}, incarnation: 1 };
  const nested = child.workspace.key + "/part.html";
  const h = harness([html, nested]);
  h.read.mockResolvedValueOnce({ resultId: "both", uris: [html, nested] });
  const context = h.start();
  try {
    await context.waitForInitialSources();
    expect(h.value()).toEqual({ [html]: true, [nested]: true });
    h.read.mockImplementation(async s => s.client === child.client
      ? { resultId: "no child pair", uris: [] } : { resultId: "parent", uris: [html] });
    h.replace([child, session]);
    await drain();
    expect(h.value()).toEqual({ [html]: true });
    expect(h.read).toHaveBeenCalledWith(child, expect.anything(), undefined, [nested]);
    h.replace([session]);
    await drain();
    expect(h.value()).toEqual({ [html]: true });
    expect(h.read.mock.calls.at(-1)?.[3]).toEqual([html, nested]);
  } finally {
    context.dispose();
  }
});

test("keys Open Related to exact resource URIs across focus changes, reproof and workspace withdrawal", async () => {
  const otherAuthority = html.replace("ssh-remote+one", "ssh-remote+two");
  const { start, read, value, refresh, replace } = harness();
  let finishRead!: (answer: Answer) => void;
  read.mockImplementation(() => new Promise(resolve => { finishRead = resolve; }));
  const context = start();
  try {
    let ready = false;
    const initial = context.waitForInitialSources().then(() => { ready = true; });
    await Promise.resolve();
    expect(ready).toBe(false);
    finishRead({ resultId: "first", uris: [html, script, excluded, otherAuthority] });
    await initial;
    expect(value()).toEqual({ [html]: true, [script]: true });
    // The native workbench can now test either editor's resource URI without waiting for an extension-host round trip.
    expect(read).toHaveBeenCalledTimes(1);
    refresh();
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[1]?.[2]).toBeUndefined();
    expect(value()).toEqual({ [html]: true, [script]: true });
    replace([]);
    expect(value()).toEqual({});
    finishRead({ resultId: "second", uris: [html, script] });
    await drain();
    expect(value()).toEqual({});
  } finally {
    context.dispose();
  }
});

test("does not reset context on disposal; the next activation clears prior URIs even without a session", async () => {
  const h = harness();
  const first = h.start();
  await first.waitForInitialSources();
  expect(h.value()).toEqual({ [html]: true, [script]: true });
  h.execute.mockClear();
  first.dispose();
  h.refresh();
  h.replace([]);
  await drain();
  expect(h.execute).not.toHaveBeenCalled();
  expect(h.read).toHaveBeenCalledTimes(1);
  const next = h.start();
  await next.waitForInitialSources();
  expect(h.value()).toEqual({});
  expect(h.execute).toHaveBeenCalledExactlyOnceWith("setContext", "aurelia.relatedFileUris", {});
  next.dispose();
});

test("retries a rejected live publication on an unchanged proof, not on a failed read or after success", async () => {
  const h = harness();
  const context = h.start();
  const rejected = new Error("Canceled");
  h.execute.mockClear().mockRejectedValueOnce(rejected);
  await context.waitForInitialSources();
  expect(h.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Could not publish"), undefined, rejected);
  const unavailable = new Error("source read failed");
  h.read.mockRejectedValueOnce(unavailable);
  h.refresh();
  await drain();
  expect(h.warn).toHaveBeenLastCalledWith(expect.stringContaining("Could not refresh"), undefined, unavailable);
  expect(h.execute).toHaveBeenCalledTimes(1);
  h.refresh();
  await drain();
  expect(h.read).toHaveBeenLastCalledWith(session, expect.anything(), "first", [html]);
  expect(h.value()).toEqual({ [html]: true, [script]: true });
  h.refresh();
  await drain();
  expect(h.execute).toHaveBeenCalledTimes(2);
  expect(h.warn).toHaveBeenCalledTimes(2);
  context.dispose();
});

test("retries a failed live withdrawal from the surviving workspace without reviving the withdrawn one", async () => {
  const h = harness();
  const other = { workspace: { key: "file:///elsewhere" }, client: {}, incarnation: 1 };
  const foreign = other.workspace.key + "/other.ts";
  h.show(html, foreign);
  h.replace([session, other]);
  h.read.mockResolvedValueOnce({ resultId: "first", uris: [html] })
    .mockResolvedValueOnce({ resultId: "other", uris: [foreign] });
  const context = h.start();
  await context.waitForInitialSources();
  expect(h.value()).toEqual({ [html]: true, [foreign]: true });
  const error = new Error("setContext unavailable");
  h.execute.mockClear().mockRejectedValueOnce(error);
  h.replace([session]);
  await drain();
  expect(h.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Could not publish"), undefined, error);
  expect(h.execute).toHaveBeenCalledExactlyOnceWith("setContext", "aurelia.relatedFileUris", { [html]: true });
  h.refresh();
  await drain();
  expect(h.value()).toEqual({ [html]: true });
  expect(h.execute).toHaveBeenCalledTimes(2);
  context.dispose();
});

test("warns when the live clear itself is canceled, even after the last workspace leaves", async () => {
  const h = harness();
  const context = h.start();
  await context.waitForInitialSources();
  const error = new Error("Canceled");
  h.execute.mockClear().mockRejectedValueOnce(error);
  h.replace([]);
  await drain();
  expect(h.execute).toHaveBeenCalledExactlyOnceWith("setContext", "aurelia.relatedFileUris", {});
  expect(h.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Could not publish"), undefined, error);
  context.dispose();
});

test("serializes the activation clear before the latest proof and coalesces intervening results", async () => {
  const h = harness();
  let release!: () => void;
  h.execute.mockImplementationOnce(async (...args) => {
    await new Promise<void>(resolve => { release = resolve; });
    return h.runCommand(...args);
  });
  const context = h.start();
  const ready = context.waitForInitialSources();
  await drain();
  h.read.mockResolvedValueOnce({ resultId: "next", uris: [script] });
  h.refresh();
  await drain();
  expect(h.execute).toHaveBeenCalledExactlyOnceWith("setContext", "aurelia.relatedFileUris", {});
  release();
  await ready;
  expect(h.value()).toEqual({ [script]: true });
  expect(h.execute).toHaveBeenCalledTimes(2);
  context.dispose();
});

test.each(["accepted", "rejected"])(
  "coalesces unchanged proofs during an in-flight write that is later %s",
  async outcome => {
    const h = harness();
    const context = h.start();
    let release!: () => void;
    h.execute.mockClear().mockImplementationOnce(async (...args) => {
      await new Promise<void>(resolve => { release = resolve; });
      if (outcome === "rejected") throw new Error("Canceled");
      return h.runCommand(...args);
    });
    const ready = context.waitForInitialSources();
    await drain();
    h.refresh();
    await drain();
    h.refresh();
    await drain();
    expect(h.read.mock.calls.map(args => args[2])).toEqual([undefined, "first", "first"]);
    expect(h.execute).toHaveBeenCalledTimes(1);
    release();
    await ready;
    await drain();
    expect(h.value()).toEqual({ [html]: true, [script]: true });
    expect(h.execute).toHaveBeenCalledTimes(outcome === "rejected" ? 2 : 1);
    expect(h.warn).toHaveBeenCalledTimes(outcome === "rejected" ? 1 : 0);
    context.dispose();
  },
);

test.each(["dispose", "withdraw", "unexpected error"])(
  "handles a rejected in-flight publication on %s without publishing stale URIs",
  async mode => {
    const h = harness();
    const context = h.start();
    let reject!: (error: Error) => void;
    h.execute.mockClear().mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    const ready = context.waitForInitialSources();
    await drain();
    h.replace([]);
    if (mode === "dispose") context.dispose();
    const error = new Error(mode === "unexpected error" ? "renderer unavailable" : "Canceled");
    reject(error);
    await ready;
    await drain();
    expect(h.value()).toEqual({});
    expect(h.execute).toHaveBeenCalledTimes(mode === "dispose" ? 1 : 2);
    if (mode === "unexpected error") {
      expect(h.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Could not publish"), undefined, error);
    } else {
      expect(h.warn).not.toHaveBeenCalled();
    }
    context.dispose();
  },
);
