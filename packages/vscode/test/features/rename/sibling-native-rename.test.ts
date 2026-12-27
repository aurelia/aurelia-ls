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
test.each(["alias", "peer-only"] as const)("a closed sibling view vetoes only the TS-only rename it needs (%s)", async sharing => {
  const files = siblingRenameFiles("south", sharing);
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
  const targets: readonly [name: string, word: string, shared: boolean][] = [
    ["details.ts", "bay", true],
    sharing === "alias" ? ["queue.ts", "shipments", true] : ["details.ts", "serial", false],
    ["app.ts", "debugCount", false],
  ];
  const names = [...new Set(targets.map(([name]) => name))];
  const openDocuments = names.map(name => {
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
  const session = { client: connection, incarnation: 1, fileEvents: [], workspace: { key: rootUri, uri: rootUri, name: "dispatch" } };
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
    const opened = new Set<string>();
    for (const [name, word, shared] of targets) {
      const index = names.indexOf(name);
      const { uri, text, languageId } = openDocuments[index];
      if (!opened.has(uri)) {
        await connection.sendNotification("textDocument/didOpen", { textDocument: { uri, languageId, text, version: 1 } });
        opened.add(uri);
      }
      const lines = text.slice(0, text.indexOf(word)).split("\n");
      const position = new vscode.Position(lines.length - 1, lines.at(-1)!.length) as Position;
      const range = new vscode.Range(position, new vscode.Position(position.line, position.character + word.length));
      const document = Object.assign(vscode.workspace.textDocuments[index], {
        version: 1, isClosed: false, isDirty: false, getWordRangeAtPosition: () => range,
        lineAt: (line: number) => ({ text: text.split("\n")[line] }),
      }) as unknown as TextDocument;
      const request = { params: { textDocument: { uri }, position } };
      const location = { range, placeholder: word };
      const partial = { changes: { [uri]: [{ range, newText: "updated" }] } };
      const nativePrepare = await handlers.get("textDocument/prepareRename")!(location, request);
      const submit = handlers.get("textDocument/rename")!;
      const nativeEdit = await submit(partial, { params: { ...request.params, newName: "updated" } });
      expect(claims).toHaveBeenCalledTimes(2);
      if (shared) {
        expect(nativeEdit).toBeNull();
        expect(nativePrepare).toEqual({ defaultBehavior: true });
      } else {
        if (word === "serial") expect(nativePrepare).toEqual({ defaultBehavior: true });
        else expect(nativePrepare).toBe(location);
        expect(nativeEdit).toBe(partial);
      }
      for (const result of claims.mock.results) {
        expect(await result.value).toMatchObject(shared
          ? { status: "refused", reason: "shared-template-targets" }
          : { status: "not-applicable", reason: "no-aurelia-references" });
      }
      claims.mockClear();
      if (word === "serial") {
        // Stock F2 submits from the first provider that prepared. The LS
        // must retain this receiver even without the optional native hook.
        const stock = async (newName: string) => {
          expect(await provider!.prepareRename!(document, position, CancellationToken.None)).toMatchObject(location);
          return provider!.provideRenameEdits(document, position, newName, CancellationToken.None);
        };
        expect(await stock("updated")).toBeNull();
        expect(await stock("discount")).toBeInstanceOf(EmptyEdit);
        expect(claims.mock.calls.map(args => args[2])).toEqual([undefined, "updated", undefined, "discount"]);
        const edit = { changes: { [uri]: [{ range, newText: "discount" }] } };
        const rename = () => submit(edit, { params: { ...request.params, newName: "discount" } });
        expect(await rename()).toBeNull();
        expect(await claims.mock.results.at(-1)?.value).toMatchObject({
          status: "blocked", reason: "incomplete-template-coverage",
        });
        // Without the outer lookup the same rename is safe; Undo restores the veto.
        const reader = source("north", "queue.html"), peer = pathToFileURL(path.join(root, reader)).href;
        const draft = files[reader].replace('<span with.bind="item">${discount}</span>', "");
        expect(draft).not.toBe(files[reader]);
        await connection.sendNotification("textDocument/didOpen", {
          textDocument: { uri: peer, languageId: "html", version: 1, text: draft },
        });
        expect(await rename()).toBe(edit);
        await connection.sendNotification("textDocument/didChange", {
          textDocument: { uri: peer, version: 2 }, contentChanges: [{ text: files[reader] }],
        });
        expect(await rename()).toBeNull();
        claims.mockClear();
      }
      if (shared) {
        expect(await provider!.prepareRename!(document, position, CancellationToken.None)).toBe(range);
        const consumed = await provider!.provideRenameEdits(document, position, "updated", CancellationToken.None);
        expect(consumed).toBeInstanceOf(EmptyEdit);
        expect(consumed!.entries()).toEqual([]);
        claims.mockClear();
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
