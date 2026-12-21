import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  unlinkSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
  aureliaWorkspaceEditContentRevision,
  type ProtocolWorkspaceEdit,
} from "@aurelia-ls/language-server/protocol";
import { renameInputEvents } from "./features/rename/rename-input-events.js";
import { createRenameProvider } from "../out/features/rename/rename-feature.js";
import { createMiddleware } from "../out/client-middleware.js";
import { canonicalWorkspaceHostPath } from "../out/core/uri-identity.js";

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

class StubUri {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly fsPath: string;
  readonly query = "";
  readonly fragment = "";

  constructor(readonly value: string) {
    const parsed = new URL(value);
    this.scheme = parsed.protocol.slice(0, -1);
    this.authority = parsed.host;
    this.path = decodeURIComponent(parsed.pathname);
    this.fsPath = fileURLToPath(value);
  }

  toString(): string {
    return this.value;
  }
}

describe("rename transaction middleware", () => {
  test("returns one current open-and-closed workspace transaction", async () => {
    const harness = renameHarness();

    const edit = await harness.rename.provideRenameEdits(
      harness.originDocument as never,
      { line: 0, character: 3 } as never,
      "heading",
      harness.inputs.token as never,
    );

    expect(edit).toBe(harness.convertedEdit);
    expect(harness.rawClient.sendRequest).toHaveBeenCalledTimes(2);
    expect(harness.rawClient.sendRequest).toHaveBeenCalledWith(
      "textDocument/rename",
      {
        textDocument: { uri: harness.originUri },
        position: { line: 0, character: 3 },
        newName: "heading",
      },
      expect.anything(),
    );
  });

  test("retains a closed UTF-8 BOM in the transaction content revision", async () => {
    const harness = renameHarness({ targetText: "\uFEFFexport const title = true;\n" });

    await expect(harness.rename.provideRenameEdits(
      harness.originDocument as never,
      { line: 0, character: 3 } as never,
      "heading",
      harness.inputs.token as never,
    )).resolves.toBe(harness.convertedEdit);
  });

  test("refuses the whole rename when a closed target mutates after the response", async () => {
    const harness = renameHarness({
      afterConversion: ({ targetPath }) => writeFileSync(targetPath, "export const changed = true;\n", "utf8"),
    });

    await expect(harness.rename.provideRenameEdits(
      harness.originDocument as never,
      { line: 0, character: 3 } as never,
      "heading",
      harness.inputs.token as never,
    )).resolves.toEqual(harness.veto);
    expect(harness.showWarningMessage).toHaveBeenCalledWith(expect.stringMatching(/No edits.*target documents changed.*content changed/iu), "Details");

    expect(harness.originDocument.getText()).toBe("<p>title</p>\n");
    expect(readFileSync(harness.targetPath, "utf8")).toBe("export const changed = true;\n");
  });

  test("validates the closed target after the final semantic response, not before it", async () => {
    const harness = renameHarness();
    harness.rawClient.sendRequest.mockResolvedValueOnce(harness.protocolEdit).mockImplementationOnce(async () => {
      writeFileSync(harness.targetPath, "export const moved = 1;\n");
      return harness.protocolEdit;
    });
    await expect(harness.rename.provideRenameEdits(
      harness.originDocument as never,
      { line: 0, character: 3 } as never,
      "heading",
      harness.inputs.token as never,
    )).resolves.toEqual(harness.veto);
    expect(harness.showWarningMessage).toHaveBeenCalledWith(expect.stringMatching(/No edits.*target documents changed.*content changed/iu), "Details");
  });

  test("still observes a watcher-only dependency change during the final disk reads", async () => {
    const h = renameHarness();
    const read = h.vscode.workspace.fs.readFile;
    const disk = vi.spyOn(h.vscode.workspace.fs, "readFile").mockImplementationOnce(async uri => {
      const bytes = await read(uri);
      h.inputs.changed.fire(new StubUri(pathToFileURL(path.join(h.root, "package.json")).toString()));
      return bytes;
    });
    const result = await h.rename.provideRenameEdits(
      h.originDocument as never, { line: 0, character: 3 } as never, "heading", h.inputs.token as never,
    );
    expect(disk).toHaveBeenCalledOnce();
    expect(h.rawClient.sendRequest).toHaveBeenCalledTimes(2);
    expect(result).toEqual(h.veto);
    expect(h.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("changed"), "Details");
    expect(h.inputs.listening).toBe(0);
  });

  test.each(["transient target", "physical alias", "unrelated"])(
    "checks a clean JSON model against transaction identities: %s", async mode => {
      // Exercise the trust boundary with a synthetic JSON target, not a claim about supported rename kinds.
      const h = renameHarness({ jsonTarget: true, targetText: '{"caption": "title"}' });
      let uri = pathToFileURL(h.targetPath).toString().replace("app.json", "%61pp.json");
      if (mode === "physical alias") {
        const alias = path.join(h.root, "alias");
        symlinkDirectory(path.dirname(h.targetPath), alias);
        uri = pathToFileURL(path.join(alias, "app.json")).toString();
      } else if (mode === "unrelated") {
        const other = path.join(h.root, "package.json");
        writeFileSync(other, h.targetText);
        uri = pathToFileURL(other).toString();
      }
      const model = stubDocument(uri, "json", 1, h.targetText);
      h.rawClient.sendRequest.mockResolvedValueOnce(h.protocolEdit).mockImplementationOnce(async () => {
        h.vscode.workspace.textDocuments.push(model);
        h.inputs.opened.fire(model);
        if (mode === "transient target") {
          h.vscode.workspace.textDocuments.pop();
          model.isClosed = true;
          h.inputs.closed.fire(model);
        }
        return h.protocolEdit;
      });
      const result = await h.rename.provideRenameEdits(
        h.originDocument as never, { line: 0, character: 3 } as never, "heading", h.inputs.token as never,
      );
      if (mode === "unrelated") {
        expect(result).toBe(h.convertedEdit);
        expect(h.showWarningMessage).not.toHaveBeenCalled();
      } else {
        expect(result).toEqual(h.veto);
        expect(h.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining(
          mode === "physical alias" ? "aliases an open document" : "changed",
        ), "Details");
      }
      expect(h.inputs.listening).toBe(0);
    },
  );

  test("refuses the whole rename when an open target version mutates during conversion", async () => {
    const harness = renameHarness({ openTarget: true });
    harness.rawClient.protocol2CodeConverter.asWorkspaceEdit.mockImplementationOnce(async () => {
      harness.targetDocument!.version += 1;
      return harness.convertedEdit;
    });

    await expect(harness.rename.provideRenameEdits(
      harness.originDocument as never,
      { line: 0, character: 3 } as never,
      "heading",
      harness.inputs.token as never,
    )).resolves.toEqual(harness.veto);
    expect(harness.showWarningMessage).toHaveBeenCalledWith(expect.stringMatching(/No edits.*target documents changed.*expected version 1.*editor has 2/iu), "Details");
  });

  test("refuses the whole rename when its originating client retires during conversion", async () => {
    const harness = renameHarness({ retireDuringConversion: true });

    await expect(harness.rename.provideRenameEdits(
      harness.originDocument as never,
      { line: 0, character: 3 } as never,
      "heading",
      harness.inputs.token as never,
    )).resolves.toEqual(harness.veto);
    expect(harness.showWarningMessage).toHaveBeenCalledWith(expect.stringMatching(/No edits.*workspace session changed/iu), "Details");

    expect(harness.originDocument.getText()).toBe("<p>title</p>\n");
    expect(readFileSync(harness.targetPath, "utf8")).toBe(harness.targetText);
  });

  test("leaves a resolved quick fix unapplied when its closed target mutates", async () => {
    const harness = renameHarness();
    const action = {
      title: "Declare member",
      data: { semanticRuntime: { resolve: {
        schema: "aurelia.template-code-action-resolve/1",
        textDocument: { uri: harness.originUri },
      } } },
    };
    const resolved = { ...action, edit: harness.protocolEdit };
    // Both server answers agree. Only the closed target on disk changes.
    harness.rawClient.code2ProtocolConverter.asCodeActionSync.mockReturnValue(action);
    harness.rawClient.sendRequest.mockResolvedValue(resolved as never);
    harness.rawClient.protocol2CodeConverter.asCodeAction.mockImplementationOnce(async () => {
      writeFileSync(harness.targetPath, "export const changed = true;\n", "utf8");
      return { ...action, edit: harness.convertedEdit };
    });

    const result = await harness.middleware.resolveCodeAction?.(
      action as never,
      harness.inputs.token as never,
      vi.fn(),
    );

    expect(result).toBe(action);
    expect(harness.rawClient.protocol2CodeConverter.asCodeAction).toHaveBeenCalledOnce();
    expect(harness.rawClient.sendRequest).toHaveBeenCalledTimes(2);
    expect(harness.rawClient.sendRequest).toHaveBeenLastCalledWith("codeAction/resolve", action, harness.inputs.token);
    expect(readFileSync(harness.targetPath, "utf8")).toBe("export const changed = true;\n");
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.stringContaining("content changed"));
    expect(harness.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("Request the code action again"));
  });

  test("refuses a closed symlink target that retargets to identical text", async () => {
    const harness = renameHarness();
    const aliasRoot = path.join(harness.root, "alias-src");
    const replacementRoot = path.join(harness.root, "replacement-src");
    mkdirSync(replacementRoot, { recursive: true });
    writeFileSync(path.join(replacementRoot, path.basename(harness.targetPath)), harness.targetText, "utf8");
    symlinkDirectory(path.dirname(harness.targetPath), aliasRoot);
    const aliasPath = path.join(aliasRoot, path.basename(harness.targetPath));
    const aliasUri = pathToFileURL(aliasPath).toString();
    const targetChange = harness.protocolEdit.documentChanges?.[1];
    if (targetChange == null || !("textDocument" in targetChange)) throw new Error("Expected target edit.");
    (targetChange.textDocument as { uri: string }).uri = aliasUri;
    const targetSnapshot = harness.protocolEdit.aureliaWorkspaceEditTransaction?.documents[1];
    if (targetSnapshot == null) throw new Error("Expected target transaction snapshot.");
    (targetSnapshot as { uri: string }).uri = aliasUri;
    harness.rawClient.protocol2CodeConverter.asWorkspaceEdit.mockImplementationOnce(async () => {
      unlinkSync(aliasRoot);
      symlinkDirectory(replacementRoot, aliasRoot);
      return harness.convertedEdit;
    });

    await expect(harness.rename.provideRenameEdits(
      harness.originDocument as never,
      { line: 0, character: 3 } as never,
      "heading",
      harness.inputs.token as never,
    )).resolves.toEqual(harness.veto);
    expect(harness.showWarningMessage).toHaveBeenCalledWith(expect.stringMatching(/No edits.*target documents changed.*physical identity changed/iu), "Details");
  });
});

function renameHarness(options: {
  openTarget?: boolean;
  jsonTarget?: boolean;
  afterConversion?: (paths: { targetPath: string }) => void;
  targetText?: string;
  retireDuringConversion?: boolean;
} = {}) {
  let currentIncarnation: number | null = 1;
  const root = mkdtempSync(path.join(process.cwd(), ".rename-transaction-"));
  temporaryRoots.push(root);
  const sourceRoot = path.join(root, "src");
  mkdirSync(sourceRoot, { recursive: true });
  const originPath = path.join(sourceRoot, "app.html");
  const targetPath = path.join(sourceRoot, options.jsonTarget ? "app.json" : "app.ts");
  const originText = "<p>title</p>\n";
  const targetText = options.targetText ?? "export const title = true;\n";
  writeFileSync(originPath, originText, "utf8");
  writeFileSync(targetPath, targetText, "utf8");
  const originUri = pathToFileURL(originPath).toString();
  const targetUri = pathToFileURL(targetPath).toString();
  const originDocument = stubDocument(originUri, "html", 3, originText);
  const targetDocument = options.openTarget
    ? stubDocument(targetUri, "typescript", 1, targetText)
    : null;
  const protocolEdit: ProtocolWorkspaceEdit = {
    aureliaRename: { selectionKey: "title", planKey: "proof", preservedAliases: null },
    documentChanges: [
      textChange(originUri, 3, 3, 8),
      textChange(targetUri, options.openTarget ? 1 : null, 13, 18),
    ],
    aureliaWorkspaceEditTransaction: {
      schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
      documents: [
        transactionDocument(originUri, 3, originText, originPath),
        transactionDocument(targetUri, options.openTarget ? 1 : null, targetText, targetPath),
      ],
    },
  };
  const convertedEdit = {
    entries: () => protocolEdit.documentChanges!.map(change => {
      if (!("textDocument" in change)) throw new Error("Expected text edit");
      return [new StubUri(change.textDocument.uri), change.edits];
    }),
  };
  const inputs = renameInputEvents<ReturnType<typeof stubDocument>, StubUri>();
  const harness = {
    inputs,
    afterConversion: options.afterConversion ?? (() => {}),
    targetPath,
    targetText,
    root,
    originUri,
    originDocument,
    targetDocument,
    protocolEdit,
    convertedEdit,
  };
  const rawClient = {
    sendRequest: vi.fn(async () => protocolEdit),
    code2ProtocolConverter: { asCodeActionSync: vi.fn() },
    protocol2CodeConverter: {
      asCodeAction: vi.fn(),
      asWorkspaceEdit: vi.fn(async () => {
        harness.afterConversion({ targetPath });
        if (options.retireDuringConversion) currentIncarnation = null;
        return convertedEdit;
      }),
    },
  };
  const showWarningMessage = vi.fn();
  const logger = { debug: vi.fn(), warn: vi.fn() };
  const veto = { entries: [] };
  const vscode = {
    WorkspaceEdit: class { readonly entries = []; },
    Uri: { parse: (value: string) => new StubUri(value) },
    workspace: {
      ...inputs.workspace,
      textDocuments: [originDocument, ...(targetDocument == null ? [] : [targetDocument])],
      workspaceFolders: [],
      getConfiguration: () => ({ get: () => "auto" }),
      fs: { readFile: async (uri: StubUri) => readFile(uri.fsPath) },
    },
    window: { showWarningMessage },
  };
  return {
    ...harness,
    vscode,
    veto,
    rawClient,
    logger,
    showWarningMessage,
    rename: createRenameProvider({
      vscode, logger,
      languageClient: {
        onDidChangeSessions: inputs.sessions.subscribe,
        sessionForUri: () => currentIncarnation == null ? undefined
          : { client: rawClient, incarnation: currentIncarnation, fileEvents: inputs.fileEvents },
        semanticSessionStateForUri: () => "active",
      },
      lsp: {
        prepareTemplateRename: async () => ({ selectionKey: "title" }),
        renameTemplate: (uri: string, position: unknown, newName: string, token: unknown) =>
          (rawClient.sendRequest as (...args: unknown[]) => unknown)("textDocument/rename", {
            textDocument: { uri }, position, newName,
          }, token),
        convertWorkspaceEdit: () => rawClient.protocol2CodeConverter.asWorkspaceEdit(),
      },
    } as never),
    middleware: createMiddleware(
      vscode as never,
      logger as never,
      {
        client: rawClient,
        currentIncarnation: () => currentIncarnation,
      } as never,
    ),
  };
}

function symlinkDirectory(target: string, link: string): void {
  symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

function stubDocument(uri: string, languageId: string, version: number, text: string) {
  return {
    uri: new StubUri(uri),
    isClosed: false,
    isDirty: false,
    languageId,
    version,
    getText: () => text,
  };
}

function textChange(uri: string, version: number | null, start: number, end: number) {
  return {
    textDocument: { uri, version },
    edits: [{
      range: {
        start: { line: 0, character: start },
        end: { line: 0, character: end },
      },
      newText: "heading",
    }],
  };
}

function transactionDocument(
  uri: string,
  version: number | null,
  text: string,
  filePath: string,
) {
  return {
    uri,
    version,
    contentRevision: aureliaWorkspaceEditContentRevision(text),
    physicalPath: canonicalWorkspaceHostPath(
      path.normalize(realpathSync.native(filePath)).replace(/\\/gu, "/"),
    ),
  };
}
