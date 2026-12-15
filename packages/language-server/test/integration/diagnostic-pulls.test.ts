import { ChildProcess } from "node:child_process";
import { describe, expect, test, vi } from "vitest";
import { LSPErrorCodes, ResponseError } from "vscode-languageserver/node";
import { createDiagnosticPulls } from "./helpers/diagnostic-pulls.js";
import { observeDiagnosticRefreshes } from "./helpers/lsp-harness.js";

const uri = "file:///test/component.html";
const peer = "file:///test/other.html";
const marker = {
  message: "sentinel",
  range: { start: { line: 0, character: 1 }, end: { line: 0, character: 9 } },
};
const full = { kind: "full", resultId: "one", items: [marker] };
const empty = { kind: "full", resultId: "two", items: [] };
const reuse = { kind: "unchanged", resultId: "one" };

function client() {
  const child = new ChildProcess(); // event source only; no process is spawned
  const sendRequest = vi.fn();
  const pulls = createDiagnosticPulls({ sendRequest }, child, () => "test stderr");
  return { ...pulls, sendRequest, child };
}

describe("stdio diagnostic evidence", () => {
  test("observing a refresh requests nothing; only a deliberate pull samples the document", async () => {
    const { sendRequest, pullDiagnostics } = client();
    const observer = observeDiagnosticRefreshes();
    observer.onRefresh();
    const cursor = observer.events.length;
    const pending = observer.waitForRefreshAfter(cursor);
    observer.onAnalysisChanged({ fingerprint: "a" });
    observer.onRefresh();
    expect(await pending).toEqual([
      { kind: "analysisChanged", params: { fingerprint: "a" } },
      { kind: "diagnosticRefresh" },
    ]);
    expect(sendRequest).not.toHaveBeenCalled();

    sendRequest.mockResolvedValueOnce({ kind: "full", items: [] }).mockResolvedValueOnce(full);
    expect(await pullDiagnostics(uri)).toEqual([]);
    expect(await pullDiagnostics(uri)).toEqual([marker]);
    expect(sendRequest).toHaveBeenCalledTimes(2);
    for (const [method, params] of sendRequest.mock.calls) {
      expect(method).toBe("textDocument/diagnostic");
      expect(params).toEqual({ identifier: "aurelia", textDocument: { uri } });
    }
  });

  test.each([
    null, undefined, [], false, {}, { items: [] }, { kind: "full" },
    { kind: "full", items: null }, { ...empty, items: {} }, { ...empty, resultId: 7 },
    { ...empty, relatedDocuments: {} }, { ...empty, kind: "other" },
    { ...empty, error: { code: -32603 } }, reuse, { ...reuse, items: [] },
  ])("rejects malformed or unsolicited fresh reply %#, never substituting []", async reply => {
    const { child, sendRequest, pullDiagnostics, pullDiagnosticReport } = client();
    sendRequest.mockResolvedValue(reply);
    await expect(pullDiagnostics(uri)).rejects.toThrow(/Invalid diagnostic reply/);
    await expect(pullDiagnosticReport(uri)).rejects.toThrow(/Invalid diagnostic reply/);
    expect(sendRequest).toHaveBeenCalledTimes(2);
    expect(child.listenerCount("exit")).toBe(0);
  });

  test.each([
    null, {}, { message: "missing range" }, { ...marker, message: null },
    { ...marker, message: { kind: "plaintext", value: "not negotiated" } },
    { ...marker, severity: 0 }, { ...marker, tags: [3] },
    { ...marker, range: { ...marker.range, start: { line: 0, character: -1 } } },
    { ...marker, range: { ...marker.range, end: { line: 0, character: 0 } } },
    { ...marker, range: { ...marker.range, end: { line: 0, character: 3.5 } } },
  ])("rejects the entire report if even one item is malformed: %#", async invalid => {
    const { sendRequest, pullDiagnostics } = client();
    sendRequest.mockResolvedValue({ ...full, items: [marker, invalid] });
    await expect(pullDiagnostics(uri)).rejects.toThrow(/malformed diagnostic at index 1/);
  });

  test("reuse preserves the actual prior rows, including a later explicit empty report", async () => {
    const { sendRequest, pullDiagnosticReport } = client();
    sendRequest.mockResolvedValueOnce(structuredClone(full)).mockResolvedValueOnce(reuse)
      .mockResolvedValueOnce(reuse).mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({ kind: "unchanged", resultId: "two" });

    const first = await pullDiagnosticReport(uri);
    expect(first).toEqual(full);
    if (first.kind !== "full") throw new Error("Missing initial report");
    first.items.length = 0;
    const second = await pullDiagnosticReport(uri, first.resultId);
    expect(second).toEqual({ ...reuse, retainedItems: [marker] });
    expect(sendRequest.mock.calls[1][1]).toEqual({
      textDocument: { uri }, identifier: "aurelia", previousResultId: "one",
    });
    if (second.kind !== "unchanged") throw new Error("Missing reuse");
    second.retainedItems[0].range.end.character = 2;
    expect(await pullDiagnosticReport(uri, "one")).toEqual({ ...reuse, retainedItems: [marker] });
    expect(await pullDiagnosticReport(uri, "one")).toEqual(empty);
    expect(await pullDiagnosticReport(uri, "two")).toEqual({
      kind: "unchanged", resultId: "two", retainedItems: [],
    });
    await expect(pullDiagnosticReport(uri, "one")).rejects.toThrow(/No matching prior/);
    expect(sendRequest).toHaveBeenCalledTimes(5);
  });

  test("a result ID is not a prior report for another document, connection, or fresh query", async () => {
    const a = client(), b = client();
    a.sendRequest.mockResolvedValueOnce(full).mockResolvedValueOnce(reuse);
    await expect(a.pullDiagnosticReport(uri, "one")).rejects.toThrow(/No matching prior/);
    await a.pullDiagnosticReport(uri);
    await expect(a.pullDiagnosticReport(peer, "one")).rejects.toThrow(/No matching prior/);
    await expect(b.pullDiagnosticReport(uri, "one")).rejects.toThrow(/No matching prior/);
    await expect(a.pullDiagnostics(uri)).rejects.toThrow(/previousResultId/);
    expect(a.sendRequest).toHaveBeenCalledTimes(2);
    expect(b.sendRequest).not.toHaveBeenCalled();
  });

  test("a late empty reuse cannot override a newer report on the same connection", async () => {
    const { sendRequest, pullDiagnosticReport } = client();
    let release: () => void;
    sendRequest.mockResolvedValueOnce(empty)
      .mockImplementationOnce(() => new Promise(resolve => {
        release = () => resolve({ kind: "unchanged", resultId: "two" });
      }))
      .mockResolvedValueOnce(full).mockResolvedValueOnce(reuse);
    await pullDiagnosticReport(uri);
    const late = pullDiagnosticReport(uri, "two");
    expect(await pullDiagnosticReport(uri, "two")).toEqual(full);
    release();
    await expect(late).rejects.toThrow(/superseded/);
    expect(await pullDiagnosticReport(uri, "one")).toEqual({ ...reuse, retainedItems: [marker] });
  });

  test("a failed sample cannot establish result history; a fresh query ends the cycle", async () => {
    const { sendRequest, pullDiagnosticReport, pullDiagnostics } = client();
    sendRequest.mockResolvedValueOnce({ ...empty, items: null })
      .mockResolvedValueOnce(full).mockResolvedValueOnce(empty);
    await expect(pullDiagnosticReport(uri)).rejects.toThrow(/items must be an array/);
    await expect(pullDiagnosticReport(uri, "two")).rejects.toThrow(/No matching prior/);
    expect(await pullDiagnosticReport(uri)).toEqual(full);
    expect(await pullDiagnostics(uri)).toEqual([]);
    await expect(pullDiagnosticReport(uri, "one")).rejects.toThrow(/No matching prior/);
    expect(sendRequest).toHaveBeenCalledTimes(3);
  });

  test.each([
    { kind: "unchanged" }, { ...reuse, resultId: null }, { ...reuse, resultId: "other" },
    { ...reuse, relatedDocuments: {} }, { ...reuse, items: [] }, { ...reuse, items: [marker] },
  ])("rejects malformed reuse %# even after a valid full result", async invalid => {
    const { sendRequest, pullDiagnosticReport } = client();
    sendRequest.mockResolvedValueOnce(full).mockResolvedValueOnce(invalid);
    await pullDiagnosticReport(uri);
    await expect(pullDiagnosticReport(uri, "one")).rejects.toThrow(/Invalid diagnostic reply/);
  });

  test.each([{ kind: "full", items: [] }, { ...empty, resultId: "" }])(
    "the reuse cycle requires a usable ID, not just an empty row array: %#", async invalid => {
      const { sendRequest, pullDiagnosticReport } = client();
      sendRequest.mockResolvedValue(invalid);
      await expect(pullDiagnosticReport(uri)).rejects.toThrow(/non-empty resultId/);
    },
  );

  test("rejections and synchronous transport failures survive intact and clean up", async () => {
    const { sendRequest, child, pullDiagnostics } = client();
    const failure = new Error("planted failure");
    sendRequest.mockRejectedValueOnce(failure).mockImplementationOnce(() => { throw failure; });
    await expect(pullDiagnostics(uri)).rejects.toBe(failure);
    await expect(pullDiagnostics(uri)).rejects.toBe(failure);
    expect(child.listenerCount("exit")).toBe(0);
  });

  test("exit and timeout are not negative evidence and late replies cannot seed reuse", async () => {
    vi.useFakeTimers();
    try {
      const { sendRequest, child, pullDiagnosticReport } = client();
      let resolveLate: (reply: unknown) => void;
      sendRequest.mockImplementation(() => new Promise(resolve => { resolveLate = resolve; }));
      const timed = expect(pullDiagnosticReport(uri, undefined, { timeoutMs: 20 })).rejects.toThrow(/timed out/);
      await vi.advanceTimersByTimeAsync(20);
      await timed;
      expect(sendRequest.mock.calls[0][2].isCancellationRequested).toBe(true);
      expect(child.listenerCount("exit")).toBe(0);
      resolveLate(full);
      await expect(pullDiagnosticReport(uri, "one")).rejects.toThrow(/No matching prior/);
      const exited = pullDiagnosticReport(uri);
      child.emit("exit", 1, null);
      await expect(exited).rejects.toThrow(/Server exited.*test stderr/);
      expect(child.listenerCount("exit")).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test("only the explicit server retrigger retries and only when requested by the caller", async () => {
    const { sendRequest, pullDiagnosticReport } = client();
    const retry = new ResponseError(LSPErrorCodes.ServerCancelled, "stale", { retriggerRequest: true });
    const cancel = new ResponseError(LSPErrorCodes.RequestCancelled, "cancel", { retriggerRequest: true });
    const stop = new ResponseError(LSPErrorCodes.ServerCancelled, "stop", { retriggerRequest: false });
    const impostor = { code: LSPErrorCodes.ServerCancelled, data: { retriggerRequest: true } };
    sendRequest.mockRejectedValueOnce(retry).mockRejectedValueOnce(cancel).mockRejectedValueOnce(stop)
      .mockRejectedValueOnce(impostor).mockRejectedValueOnce(retry).mockResolvedValueOnce(full);
    await expect(pullDiagnosticReport(uri)).rejects.toBe(retry);
    await expect(pullDiagnosticReport(uri, undefined, { retrigger: true })).rejects.toBe(cancel);
    await expect(pullDiagnosticReport(uri, undefined, { retrigger: true })).rejects.toBe(stop);
    await expect(pullDiagnosticReport(uri, undefined, { retrigger: true })).rejects.toBe(impostor);
    expect(await pullDiagnosticReport(uri, undefined, { retrigger: true })).toEqual(full);
    expect(sendRequest).toHaveBeenCalledTimes(6);
  });

  test("retry exhaustion preserves the last server cancellation, never a successful empty sample", async () => {
    const { child, sendRequest, pullDiagnosticReport } = client();
    const retry = new ResponseError(LSPErrorCodes.ServerCancelled, "stale", { retriggerRequest: true });
    sendRequest.mockRejectedValue(retry);
    await expect(pullDiagnosticReport(uri, undefined, { retrigger: true })).rejects.toBe(retry);
    expect(sendRequest).toHaveBeenCalledTimes(8);
    expect(child.listenerCount("exit")).toBe(0);
  });
});
