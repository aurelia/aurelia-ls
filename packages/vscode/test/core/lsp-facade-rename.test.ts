import { CancellationToken, ResponseError } from "vscode-jsonrpc/node";
import { LSPErrorCodes } from "vscode-languageserver-protocol";
import { expect, test, vi } from "vitest";
import { AureliaProtocolRequest } from "@aurelia-ls/language-server/protocol";
import { LspFacade } from "../../out/core/lsp-facade.js";
import { ClientLogger } from "../../out/log.js";

const uri = "file:///PRIVATE_workspace/PRIVATE_source.html";
const position = { line: 2, character: 5 };
const proposed = "PRIVATE_proposal";
const detail = {
  reason: "name-conflict", selectedMemberName: "PRIVATE_subject",
  candidates: [{ uri: "file:///PRIVATE_candidate.ts" }], mappingFailures: ["PRIVATE_detail"],
};

function harness() {
  const channel = { debug: vi.fn(), warn: vi.fn() };
  const sendRequest = vi.fn();
  const session = {
    client: { sendRequest }, incarnation: 1,
    workspace: { key: "PRIVATE_key", uri: "file:///PRIVATE_workspace", name: "PRIVATE_name" },
  };
  const facade = new LspFacade({
    sessions: [session], sessionForUri: () => session, onDidChangeSessions: () => ({ dispose() {} }),
  } as never, new ClientLogger(channel as never));
  const checkLogs = (method: string) => {
    expect(channel.debug).toHaveBeenCalled();
    for (const args of [...channel.debug.mock.calls, ...channel.warn.mock.calls]) {
      // Check every output-channel argument, not just the formatted first line:
      // the logger forwards a supplied error object separately.
      expect(args).toHaveLength(1);
      expect(args[0]).toContain(`method=${method}`);
      expect(args[0]).not.toContain("PRIVATE_");
    }
  };
  return { facade, sendRequest, channel, checkLogs };
}

test.each(["textDocument/prepareRename", "textDocument/rename"])(
  "keeps the original %s refusal for the UI, not the output channel", async method => {
    const { facade, sendRequest, channel, checkLogs } = harness();
    const error = new ResponseError(LSPErrorCodes.RequestFailed, "PRIVATE_message", detail);
    sendRequest.mockRejectedValueOnce(error);
    try {
      const request = method === "textDocument/prepareRename"
        ? facade.prepareTemplateRename(uri, position, CancellationToken.None)
        : facade.renameTemplate(uri, position, proposed, CancellationToken.None);
      await expect(request).rejects.toBe(error);
      expect(error.data).toEqual(detail);
      expect(channel.warn).toHaveBeenCalledOnce();
      checkLogs(method);
      expect(channel.warn.mock.calls[0]![0]).toContain("request.failed");
      expect(channel.warn.mock.calls[0]![0]).toContain("request-failed");
    } finally { facade.dispose(); }
  },
);

test("keeps script refusal and transport detail for display without logging either", async () => {
  const { facade, sendRequest, channel, checkLogs } = harness();
  const refusal = { ...detail, status: "refused", message: "PRIVATE_reason" };
  const error = Object.assign(new Error("PRIVATE_transport"), { code: "PRIVATE_code", data: detail });
  sendRequest.mockResolvedValueOnce(refusal).mockRejectedValueOnce(error);
  try {
    await expect(facade.renameFromTs(uri, position, proposed)).resolves.toBe(refusal);
    expect(channel.warn).not.toHaveBeenCalled();
    await expect(facade.renameFromTs(uri, position, proposed)).resolves.toMatchObject({
      status: "blocked", reason: "request-failed", message: expect.stringContaining(error.message),
    });
    expect(channel.warn).toHaveBeenCalledOnce();
    checkLogs(AureliaProtocolRequest.RenameFromTypeScript);
    expect(channel.warn.mock.calls[0]![0]).toContain("reason=other");
  } finally { facade.dispose(); }
});

test("a cancelled rename logs only request metadata", async () => {
  const { facade, sendRequest, channel, checkLogs } = harness();
  const error = new ResponseError(LSPErrorCodes.RequestCancelled, "PRIVATE_cancellation", detail);
  sendRequest.mockRejectedValueOnce(error);
  try {
    await expect(facade.renameTemplate(uri, position, proposed, CancellationToken.Cancelled)).rejects.toBe(error);
    expect(channel.warn).not.toHaveBeenCalled();
    expect(channel.debug).toHaveBeenCalledWith(expect.stringContaining("request.cancelled"));
    checkLogs("textDocument/rename");
  } finally { facade.dispose(); }
});

test("non-rename transport failures retain their existing diagnostics", async () => {
  const { facade, sendRequest, channel } = harness();
  const error = new Error("transport failure");
  sendRequest.mockRejectedValueOnce(error);
  try {
    await expect(facade.getRelatedFiles(uri)).rejects.toBe(error);
    expect(channel.warn).toHaveBeenCalledWith(expect.stringContaining("request.failed"), error);
  } finally { facade.dispose(); }
});
