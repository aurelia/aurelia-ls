import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Disposable, Position, RenameProvider, TextDocument } from "vscode";
import { CancellationToken, createMessageConnection } from "vscode-jsonrpc/node";
import { expect, test, vi } from "vitest";
import { siblingRenameFiles, source } from "../../../../language-server/test/fixtures/sibling-rename.js";
import type { ClientContext } from "../../../out/core/context.js";
import { LspFacade } from "../../../out/core/lsp-facade.js";
import { RenameFeature } from "../../../out/features/rename/rename-feature.js";
import { ClientLogger } from "../../../out/log.js";
import { createWorkerMessageTransports } from "../../../out/worker-transport.js";
import { createVscodeApi } from "../../helpers/vscode-stub.js";

type Transform = (result: unknown, request: unknown) => Promise<unknown>;

// Only the editor API and the native extension's public interception hook are
// doubles. The TypeScript claim crosses the real facade and Worker in both directions.
test("a sibling's closed template prevents a TS-only rename without capturing unrelated symbols", async () => {
  const files = siblingRenameFiles("south", "alias");
  const root = mkdtempSync(path.join(tmpdir(), "dispatch-editor-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const server = process.env.AURELIA_LS_TEST_SERVER
    ? path.resolve(process.env.AURELIA_LS_TEST_SERVER)
    : path.resolve(import.meta.dirname, "../../../../language-server/out/main.js");
  const transports = createWorkerMessageTransports(server);
  const connection = createMessageConnection(transports.reader, transports.writer);
  const rootUri = pathToFileURL(root).href;
  const targets = [
    ["details.ts", "bay", true],
    ["queue.ts", "shipments", true],
    ["app.ts", "debugCount", false],
  ] as const;
  const openDocuments = targets.map(([name]) => {
    const file = source("south", name);
    return { uri: pathToFileURL(path.join(root, file)).href, languageId: "typescript", text: files[file] };
  });
  const { vscode } = createVscodeApi({ openDocuments });
  const handlers = new Map<string, Transform>();
  const api = {
    registerLspMiddleware(method: string, handler: Transform) {
      handlers.set(method, handler);
      return { dispose() { handlers.delete(method); } };
    },
  };
  class EmptyEdit { entries() { return []; } }
  Object.assign(vscode, {
    extensions: { getExtension: (id: string) => id === "TypeScriptTeam.native-preview" ? { isActive: true, exports: api } : undefined },
    WorkspaceEdit: EmptyEdit,
  });
  let provider: RenameProvider;
  Object.assign(vscode.languages, {
    registerRenameProvider(_selector: unknown, registered: RenameProvider) {
      provider = registered;
      return { dispose() {} };
    },
  });
  const session = { client: connection, incarnation: 1, workspace: { key: rootUri, uri: rootUri, name: "dispatch" } };
  const languageClient = {
    sessions: [session], sessionForUri: () => session, semanticSessionStateForUri: () => "active",
    onDidChangeSessions: () => ({ dispose() {} }),
  };
  const logger = new ClientLogger({ debug: vi.fn(), warn: vi.fn() } as never);
  const lsp = new LspFacade(languageClient as never, logger);
  const claims = vi.spyOn(lsp, "renameFromTs");
  const disposables: Disposable[] = [];
  connection.listen();
  try {
    await connection.sendRequest("initialize", { processId: process.pid, rootUri, capabilities: {} });
    await connection.sendNotification("initialized", {});
    await RenameFeature.activate({ vscode, logger, languageClient, lsp } as unknown as ClientContext, item => {
      disposables.push(item);
      return item;
    });
    for (const [index, [, word, shared]] of targets.entries()) {
      const { uri, text, languageId } = openDocuments[index];
      await connection.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId, text, version: 1 } });
      const lines = text.slice(0, text.indexOf(word)).split("\n");
      const position = new vscode.Position(lines.length - 1, lines.at(-1)!.length) as Position;
      const range = new vscode.Range(position, new vscode.Position(position.line, position.character + word.length));
      const document = Object.assign(vscode.workspace.textDocuments[index], {
        version: 1, isClosed: false, isDirty: false, getWordRangeAtPosition: () => range,
      }) as unknown as TextDocument;
      const request = { params: { textDocument: { uri }, position } };
      const location = { range, placeholder: word };
      const partial = { changes: { [uri]: [{ range, newText: "updated" }] } };
      const nativePrepare = await handlers.get("textDocument/prepareRename")!(location, request);
      const nativeEdit = await handlers.get("textDocument/rename")!(partial, request);
      expect(claims).toHaveBeenCalledTimes(2);
      for (const result of claims.mock.results) {
        expect(await result.value).toMatchObject(shared
          ? { status: "refused", reason: "shared-template-targets" }
          : { status: "not-applicable", reason: "no-aurelia-references" });
      }
      claims.mockClear();
      if (shared) {
        expect(nativePrepare).toEqual({ defaultBehavior: true });
        expect(nativeEdit).toBeNull();
        expect(await provider!.prepareRename!(document, position, CancellationToken.None)).toBe(range);
        const consumed = await provider!.provideRenameEdits(document, position, "updated", CancellationToken.None);
        expect(consumed).toBeInstanceOf(EmptyEdit);
        expect(consumed!.entries()).toEqual([]);
        claims.mockClear();
      } else {
        expect(nativePrepare).toBe(location);
        expect(nativeEdit).toBe(partial);
      }
    }
    for (const [file, text] of Object.entries(files)) expect(readFileSync(path.join(root, file), "utf8")).toBe(text);
    await connection.sendRequest("shutdown");
  } finally {
    for (const item of disposables.reverse()) item.dispose();
    lsp.dispose();
    connection.dispose();
    await transports.terminate();
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
