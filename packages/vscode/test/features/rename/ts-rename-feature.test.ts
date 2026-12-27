import { describe, expect, test, vi } from "vitest";
import {
  AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
  aureliaWorkspaceEditContentRevision,
  type GuardedNativeRename,
} from "@aurelia-ls/language-server/protocol";
import type { ClientContext } from "../../../out/core/context.js";
import { RenameFeature } from "../../../out/features/rename/rename-feature.js";
import { renameInputEvents } from "./rename-input-events.js";

type StubDisposable = { dispose(): void };
type StubProvider = {
  prepareRename(document: StubDocument, position: StubPosition, token?: unknown): Promise<unknown>;
  provideRenameEdits(document: StubDocument, position: StubPosition, newName: string, token?: unknown): Promise<StubWorkspaceEdit | null | undefined>;
};

class StubPosition {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

class StubRange {
  constructor(
    readonly start: StubPosition,
    readonly end: StubPosition,
  ) {}
}

class StubUri {
  readonly scheme: string;
  readonly authority: string;
  readonly path: string;
  readonly query = "";
  readonly fragment = "";

  constructor(readonly value: string) {
    const parsed = new URL(value);
    this.scheme = parsed.protocol.slice(0, -1);
    this.authority = parsed.host;
    this.path = decodeURIComponent(parsed.pathname);
  }

  get fsPath(): string {
    return this.path;
  }

  toString(): string {
    return this.value;
  }
}

class StubWorkspaceEdit {
  readonly replacements: Array<{ uri: StubUri; range: StubRange; newText: string }> = [];

  replace(uri: StubUri, range: StubRange, newText: string): void {
    this.replacements.push({ uri, range, newText });
  }

  entries(): Array<[StubUri, unknown[]]> {
    const byUri = new Map<string, { uri: StubUri; edits: unknown[] }>();
    for (const replacement of this.replacements) {
      const key = replacement.uri.toString();
      const entry = byUri.get(key) ?? { uri: replacement.uri, edits: [] };
      entry.edits.push(replacement);
      byUri.set(key, entry);
    }
    return Array.from(byUri.values()).map((entry) => [entry.uri, entry.edits]);
  }
}

type ProtocolEdit = {
  aureliaRename?: { selectionKey: string; planKey: string; preservedAliases: null };
  documentChanges?: Array<{
    textDocument: { uri: string; version: number | null };
    edits: Array<{
      range: {
        start: { line: number; character: number };
        end: { line: number; character: number };
      };
      newText: string;
    }>;
  }>;
  aureliaWorkspaceEditTransaction?: {
    schema: typeof AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA;
    documents: Array<{
      uri: string;
      version: number | null;
      contentRevision: string;
      physicalPath: string | null;
    }>;
  };
};

type RenameResponse =
  | { status: "available"; range: ProtocolEditRange; placeholder: string; message: string; templateReferenceCount: number; typeScriptReferenceCount: number; candidateCount: number; candidates?: readonly RenameCandidate[] }
  | { status: "success"; workspaceEdit: ProtocolEdit; message: string; templateReferenceCount: number; typeScriptReferenceCount: number; candidateCount: number; candidates?: readonly RenameCandidate[] }
  | { status: "not-applicable"; reason: string; message: string; templateReferenceCount: number; typeScriptReferenceCount: number; candidateCount: number; candidates?: readonly RenameCandidate[]; guardedNativeRename?: GuardedNativeRename }
  | { status: "refused"; reason: string; selectedMemberName?: string; message: string; templateReferenceCount: number; typeScriptReferenceCount: number; candidateCount: number; candidates?: readonly RenameCandidate[] }
  | { status: "blocked"; reason: string; message: string; failures?: readonly string[]; templateReferenceCount?: number; typeScriptReferenceCount?: number; candidateCount?: number; candidates?: readonly RenameCandidate[] };

type RenameCandidate = {
  uri: string;
  range: ProtocolEditRange;
  name: string;
  reason: string;
};

type ProtocolEditRange = {
  start: { line: number; character: number };
  end: { line: number; character: number };
};

type StubDocument = {
  isDirty: boolean;
  isClosed: boolean;
  languageId: string;
  uri: StubUri;
  version: number;
  text: string;
  lineAt(line: number): { text: string };
  getText(): string;
  getWordRangeAtPosition(): StubRange | undefined;
};

const scriptText = "line 0\nline 1\nconst title = true;\n";
const templateText = "<p>title</p>\n";

function createContext(options: {
  renameResponse?: RenameResponse;
  textDocuments?: StubDocument[];
  ownsDocument?: boolean;
  sessionState?: "active" | "transitioning" | "unavailable" | "unowned";
} = {}) {
  const providers: StubProvider[] = [];
  const selectors: unknown[] = [];
  const registrations: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
  const warnings: string[] = [];
  const renameFromTs = vi.fn(async (_uri?: string, _position?: unknown, _name?: string) => options.renameResponse ?? notApplicableResponse());
  const registerRenameProvider = vi.fn((selector: unknown, provider: StubProvider): StubDisposable => {
    selectors.push(selector);
    providers.push(provider);
    const registration = { dispose: vi.fn() };
    registrations.push(registration);
    return registration;
  });
  const convertWorkspaceEdit = vi.fn(async (_uri: string, workspaceEdit: ProtocolEdit) => {
    const edit = new StubWorkspaceEdit();
    for (const change of workspaceEdit.documentChanges ?? []) {
      const uri = new StubUri(change.textDocument.uri);
      for (const row of change.edits) {
        edit.replace(
          uri,
          new StubRange(
            new StubPosition(row.range.start.line, row.range.start.character),
            new StubPosition(row.range.end.line, row.range.end.character),
          ),
          row.newText,
        );
      }
    }
    return edit;
  });

  const defaultDocuments = [
    createDocument(),
    createDocument("html", "file:///app.html", 7, templateText),
  ];
  const inputs = renameInputEvents<StubDocument, StubUri>();
  const applyEdit = vi.fn();
  const languageSession = {
    client: {},
    incarnation: 1,
    fileEvents: inputs.fileEvents,
  };
  const ctx = {
    vscode: {
      Position: StubPosition,
      Range: StubRange,
      Uri: { parse: (value: string) => new StubUri(value) },
      WorkspaceEdit: StubWorkspaceEdit,
      workspace: {
        ...inputs.workspace,
        asRelativePath: (uri: StubUri) => uri.path.slice(1),
        applyEdit,
        textDocuments: options.textDocuments ?? defaultDocuments,
        fs: {
          readFile: vi.fn(async (uri: StubUri) => new TextEncoder().encode(
            uri.toString() === "file:///app.html" ? templateText : scriptText,
          )),
        },
      },
      window: {
        showWarningMessage: vi.fn((message: string) => {
          warnings.push(message);
          return message;
        }),
      },
      languages: { registerRenameProvider },
    },
    lsp: { renameFromTs, convertWorkspaceEdit,
      prepareTemplateRename: vi.fn(async () => availableResponse()),
      renameTemplate: vi.fn(async () => {
        const answer = successResponse();
        return answer.status === "success" ? answer.workspaceEdit : null;
      }),
    },
    languageClient: {
      onDidChangeSessions: inputs.sessions.subscribe,
      sessionForUri: () => options.ownsDocument === false ? undefined : languageSession,
      semanticSessionStateForUri: () => options.sessionState
        ?? (options.ownsDocument === false ? "unowned" : "active"),
    },
    logger: { debug: vi.fn(), warn: vi.fn() },
  } as unknown as ClientContext;

  return {
    ctx,
    providers,
    selectors,
    registrations,
    renameFromTs,
    convertWorkspaceEdit,
    languageSession,
    inputs,
    applyEdit,
    warnings,
  };
}

function chooseDetails(h: ReturnType<typeof createContext>) {
  const info = vi.fn();
  Object.assign(h.ctx.vscode.window, { showInformationMessage: info });
  vi.mocked(h.ctx.vscode.window.showWarningMessage).mockImplementationOnce(async message => {
    h.warnings.push(message);
    return "Details" as never;
  });
  return info;
}

function createDocument(
  languageId = "typescript",
  uri = "file:///app.ts",
  version = 1,
  text = scriptText,
): StubDocument {
  return {
    isDirty: false,
    isClosed: false,
    languageId,
    uri: new StubUri(uri),
    version,
    text,
    lineAt(line: number) { return { text: this.text.split("\n")[line]! }; },
    getText() { return this.text; },
    getWordRangeAtPosition: () => new StubRange(new StubPosition(2, 6), new StubPosition(2, 11)),
  };
}

function availableResponse(): RenameResponse {
  return {
    status: "available",
    range: {
      start: { line: 2, character: 10 },
      end: { line: 2, character: 15 },
    },
    placeholder: "title",
    message: "Cross-domain rename is available.",
    templateReferenceCount: 1,
    typeScriptReferenceCount: 0,
    candidateCount: 0,
  };
}

function successResponse(): RenameResponse {
  return {
    status: "success",
    workspaceEdit: {
      aureliaRename: { selectionKey: "title", planKey: "proof", preservedAliases: null },
      documentChanges: [
        {
          textDocument: { uri: "file:///app.ts", version: 1 },
          edits: [{
            range: {
              start: { line: 2, character: 10 },
              end: { line: 2, character: 15 },
            },
            newText: "heading",
          }],
        },
        {
          textDocument: { uri: "file:///app.html", version: 7 },
          edits: [{
            range: {
              start: { line: 0, character: 3 },
              end: { line: 0, character: 8 },
            },
            newText: "heading",
          }],
        },
      ],
      aureliaWorkspaceEditTransaction: {
        schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
        documents: [
          {
            uri: "file:///app.ts",
            version: 1,
            contentRevision: aureliaWorkspaceEditContentRevision(scriptText),
            physicalPath: null,
          },
          {
            uri: "file:///app.html",
            version: 7,
            contentRevision: aureliaWorkspaceEditContentRevision(templateText),
            physicalPath: null,
          },
        ],
      },
    },
    message: "2 cross-domain edits.",
    templateReferenceCount: 1,
    typeScriptReferenceCount: 1,
    candidateCount: 0,
  };
}

function guardedResponse() {
  return {
    ...notApplicableResponse(),
    guardedNativeRename: {
      selectionKey: "selected-title", placeholder: "title",
      range: { start: { line: 2, character: 6 }, end: { line: 2, character: 11 } },
    },
  };
}

function notApplicableResponse(candidateCount = 0): Extract<RenameResponse, { status: "not-applicable" }> {
  return {
    status: "not-applicable",
    reason: candidateCount > 0 ? "unverified-candidates-only" : "no-aurelia-references",
    message: "No proven Aurelia references.",
    templateReferenceCount: 0,
    typeScriptReferenceCount: 0,
    candidateCount,
    candidates: candidateCount === 0
      ? []
      : [{
          uri: "file:///app.html",
          range: {
            start: { line: 0, character: 3 },
            end: { line: 0, character: 8 },
          },
          name: "title",
          reason: "target-open",
        }],
  };
}

async function activateFeature(ctx: ClientContext): Promise<StubDisposable> {
  const contributions: StubDisposable[] = [];
  await RenameFeature.activate(ctx, (contribution) => {
    contributions.push(contribution);
    return contribution;
  });
  return {
    dispose: () => {
      for (const contribution of contributions.reverse()) contribution.dispose();
    },
  };
}

describe("native TypeScript rename cooperation", () => {
  const position = new StubPosition(2, 11);
  const location = { range: { start: position, end: new StubPosition(2, 15) }, placeholder: "title" };
  const partial = { changes: { "file:///app.ts": [{ range: location.range, newText: "heading" }] } };

  function native(h: ReturnType<typeof createContext>, active = true) {
    type Transform = (result: unknown, context: unknown) => Promise<unknown>;
    const handlers = new Map<string, Transform>();
    const api = {
      registerLspMiddleware(method: string, handler: Transform) {
        handlers.set(method, handler);
        return { dispose() { handlers.delete(method); } };
      },
    };
    const activate = vi.fn(async () => api);
    const extension = { isActive: active, activate, exports: api as typeof api | undefined };
    const getExtension = vi.fn((id: string) => id === "TypeScriptTeam.native-preview" ? extension : undefined);
    Object.assign(h.ctx.vscode, { extensions: { getExtension } });
    const transform = (method: string, result: unknown, uri = "file:///app.ts") =>
      handlers.get("textDocument/" + method)!(result, {
        params: { textDocument: { uri }, position, ...(method === "rename" ? { newName: "heading" } : {}) },
      });
    return { handlers, transform, activate, extension };
  }

  test("a later native provider yields both the location and a partial edit to the single Aurelia provider", async () => {
    const h = createContext({ renameResponse: availableResponse() });
    const { transform, handlers } = native(h);
    const activation = await activateFeature(h.ctx);
    expect(await transform("prepareRename", location)).toEqual({ defaultBehavior: true });
    expect(await transform("rename", partial)).toBeNull();
    expect(h.renameFromTs).toHaveBeenCalledWith("file:///app.ts", position, undefined, undefined, 1);
    expect(h.renameFromTs).toHaveBeenLastCalledWith("file:///app.ts", position, "heading", undefined, 1);
    expect(h.convertWorkspaceEdit).not.toHaveBeenCalled();
    expect(h.providers).toHaveLength(1);
    const provider = h.providers[0]!;
    expect(await provider.prepareRename(createDocument(), position)).toMatchObject({ placeholder: "title" });
    expect(h.renameFromTs).toHaveBeenCalledTimes(3);
    activation.dispose();
    expect(handlers.size).toBe(0);
  });

  test("a dirty hidden use cannot be handed to the native TypeScript extension", async () => {
    const hidden = { ...createDocument("plaintext", "file:///summary.ts"), isDirty: true };
    const h = createContext({ textDocuments: [createDocument(), hidden] });
    const { transform } = native(h);
    await activateFeature(h.ctx);
    expect(await transform("prepareRename", location)).toEqual({ defaultBehavior: true });
    expect(await transform("rename", partial)).toBeNull();
    hidden.languageId = "typescript";
    expect(await transform("rename", partial)).toBe(partial);
  });

  test("an owned native submit needs its own destination, not a guess from the edits", async () => {
    const h = createContext();
    const { handlers } = native(h);
    const feature = await activateFeature(h.ctx);
    try {
      const submit = handlers.get("textDocument/rename")!;
      const target = { textDocument: { uri: "file:///app.ts" }, position };
      for (const extra of [{}, { newName: null }, { newName: 42 }, { newName: " " }]) {
        expect(await submit(partial, { params: { ...target, ...extra } })).toBeNull();
      }
      expect(h.renameFromTs).not.toHaveBeenCalled();
      Object.assign(h.ctx.languageClient, { semanticSessionStateForUri: () => "unowned" });
      expect(await submit(partial, { params: target })).toBe(partial);
    } finally { feature.dispose(); }
  });

  test("a conflicting repeat member cannot fall through to a TypeScript-only edit", async () => {
    const doc = createDocument();
    const h = createContext({
      textDocuments: [doc],
      renameResponse: {
        status: "refused", reason: "shared-template-targets", selectedMemberName: "title",
        message: "The binding reads 'title' from declarations that cannot all be renamed together.",
        templateReferenceCount: 0, typeScriptReferenceCount: 1, candidateCount: 0,
      },
    });
    const { transform } = native(h);
    const activation = await activateFeature(h.ctx);
    try {
      expect(await transform("prepareRename", location)).toEqual({ defaultBehavior: true });
      expect(await transform("rename", partial)).toBeNull();
      const provider = h.providers[0]!;
      expect(await provider.prepareRename(doc, position)).toBeDefined();
      // Undefined or an exception here allows VS Code to ask another provider.
      expect(await provider.provideRenameEdits(doc, position, "heading")).toEqual(new StubWorkspaceEdit());
      expect(h.convertWorkspaceEdit).not.toHaveBeenCalled();
      expect(h.applyEdit).not.toHaveBeenCalled();
      expect(h.warnings.some(warning => warning.includes("title"))).toBe(true);
    } finally {
      activation.dispose();
    }
  });

  test("passes through exact native-only ranges, edit metadata and unrelated files", async () => {
    const h = createContext();
    const { transform } = native(h);
    await activateFeature(h.ctx);
    expect(await transform("prepareRename", location)).toBe(location);
    expect(await transform("rename", partial)).toBe(partial);
    expect(await transform("rename", null)).toBeNull();
    expect(await transform("rename", partial, "file:///app.html")).toBe(partial);
    expect(await transform("rename", partial, "file:///closed.ts")).toBe(partial);
    Object.assign(h.ctx.languageClient, { semanticSessionStateForUri: () => "unowned" });
    expect(await transform("prepareRename", location)).toBe(location);
    expect(h.renameFromTs).toHaveBeenCalledTimes(2);
  });

  test.each(["error", "worker", "changed", "candidate", "ambiguous", "transition", "late transition"])(
    "does not reauthorize a native-only edit after %s", async reason => {
      const doc = createDocument();
      const h = createContext({ textDocuments: [doc] });
      const { transform } = native(h);
      await activateFeature(h.ctx);
      if (reason === "transition") {
        Object.assign(h.ctx.languageClient, { semanticSessionStateForUri: () => "transitioning" });
      }
      h.renameFromTs.mockImplementation(async () => {
        if (reason === "late transition") {
          Object.assign(h.ctx.languageClient, { semanticSessionStateForUri: () => "transitioning" });
        }
        if (reason === "error") throw new Error("transport lost");
        if (reason === "worker") h.languageSession.incarnation++;
        if (reason === "changed") doc.version++;
        if (reason === "ambiguous") return { ...notApplicableResponse(), reason: "source-project-ambiguous" };
        return notApplicableResponse(reason === "candidate" ? 1 : 0);
      });
      expect(await transform("prepareRename", location)).toEqual({ defaultBehavior: true });
      expect(await transform("rename", partial)).toBeNull();
      expect(h.convertWorkspaceEdit).not.toHaveBeenCalled();
    },
  );

  test("defers native activation until the first script and ignores an activation finishing after teardown", async () => {
    const html = createDocument("html", "file:///app.html", 7, templateText);
    const h = createContext({ textDocuments: [html] });
    const { handlers, activate } = native(h, false);
    let open!: (doc: StubDocument) => void;
    const dispose = vi.fn();
    Object.assign(h.ctx.vscode.workspace, {
      onDidOpenTextDocument(listener: typeof open) { open = listener; return { dispose }; },
    });
    const feature = await activateFeature(h.ctx);
    open(html);
    expect(activate).not.toHaveBeenCalled();
    open(createDocument());
    expect(dispose).toHaveBeenCalledOnce();
    feature.dispose();
    await Promise.resolve();
    expect(activate).toHaveBeenCalledOnce();
    expect(handlers.size).toBe(0);
  });

  test("a partially supported API retains the edit veto if preparation is unsupported", async () => {
    const h = createContext({ renameResponse: availableResponse() });
    const { extension, handlers, transform } = native(h);
    const api = extension.exports!;
    const register = api.registerLspMiddleware.bind(api);
    api.registerLspMiddleware = (method, transform) => {
      if (method === "textDocument/prepareRename") throw new Error("unsupported");
      return register(method, transform);
    };
    const feature = await activateFeature(h.ctx);
    expect(h.ctx.logger.warn).toHaveBeenCalledOnce();
    expect(await transform("rename", partial)).toBeNull();
    feature.dispose();
    expect(handlers.size).toBe(0);
  });

  test.each([true, false])("a guarded receiver must not skip the Aurelia provider on prepare (submit hook: %s)", async complete => {
    const h = createContext({ renameResponse: guardedResponse() });
    const { extension, transform } = native(h);
    if (!complete) {
      const api = extension.exports!;
      const register = api.registerLspMiddleware.bind(api);
      api.registerLspMiddleware = (method, callback) => {
        if (method === "textDocument/rename") throw new Error("unsupported");
        return register(method, callback);
      };
    }
    const feature = await activateFeature(h.ctx);
    try {
      expect(await transform("prepareRename", location)).toEqual({ defaultBehavior: true });
      if (complete) expect(await transform("rename", partial)).toBe(partial);
      h.renameFromTs.mockResolvedValue(notApplicableResponse());
      expect(await transform("prepareRename", location)).toBe(location);
    } finally { feature.dispose(); }
  });

  test("a native version without the optional API leaves the ordinary provider registered", async () => {
    const h = createContext();
    const { extension, handlers } = native(h);
    extension.exports = undefined;
    await activateFeature(h.ctx);
    expect(handlers.size).toBe(0);
    expect(h.providers).toHaveLength(1);
  });
});

describe("guarded TypeScript handoff", () => {
  const position = new StubPosition(2, 7);
  async function fixture() {
    const doc = createDocument();
    const h = createContext({ textDocuments: [doc], renameResponse: guardedResponse() });
    await activateFeature(h.ctx);
    const provider = h.providers[0]!;
    const prepare = () => provider.prepareRename(doc, position, h.inputs.token);
    const submit = (name = "heading") => provider.provideRenameEdits(doc, position, name, h.inputs.token);
    expect(await prepare()).toMatchObject({
      range: new StubRange(new StubPosition(2, 6), new StubPosition(2, 11)), placeholder: "title",
    });
    return { ...h, doc, prepare, submit };
  }

  test("asks about the exact destination, then leaves text and replacement semantics to TypeScript", async () => {
    const h = await fixture();
    expect(await h.submit("costUSD")).toBeNull();
    expect(h.renameFromTs.mock.calls.map(args => args[2])).toEqual([undefined, "costUSD"]);
    expect(h.warnings).toEqual([]);
    expect(h.convertWorkspaceEdit).not.toHaveBeenCalled();
    expect(h.applyEdit).not.toHaveBeenCalled();
    expect(h.inputs.listening).toBe(0);
    h.renameFromTs.mockResolvedValue(notApplicableResponse());
    expect(await h.prepare()).toBeUndefined();
    expect(await h.submit()).toBeUndefined();
  });

  test.each(["veto", "lost", "ordinary", "key", "range", "changed text", "candidate", "TS references", "template references", "wrong reason",
    "restart", "session", "transition", "language", "dependency", "hidden", "reopened", "empty name"])(
    "%s must consume the guarded request, never authorize native fallback", async why => {
      const h = await fixture();
      h.renameFromTs.mockImplementationOnce(async () => {
        if (why === "veto") return { status: "blocked", reason: "incomplete-template-coverage", message: "Captured binding" };
        if (why === "lost") throw new Error("Worker stopped");
        if (why === "ordinary") return notApplicableResponse();
        const answer = guardedResponse();
        if (why === "key") answer.guardedNativeRename.selectionKey = "other";
        if (why === "range") answer.guardedNativeRename.range.end.character++;
        if (why === "changed text") h.doc.text = h.doc.text.replace("title", "TOTAL");
        if (why === "candidate") answer.candidates = notApplicableResponse(1).candidates;
        if (why === "TS references") answer.typeScriptReferenceCount = 1;
        if (why === "template references") answer.templateReferenceCount = 1;
        if (why === "wrong reason") answer.reason = "no-source-backed-member";
        if (why === "restart") h.languageSession.incarnation++;
        if (why === "session") h.languageSession.client = {};
        if (why === "transition") Object.assign(h.ctx.languageClient, { semanticSessionStateForUri: () => "transitioning" });
        if (why === "language") h.doc.languageId = "javascript";
        if (why === "dependency") h.inputs.changed.fire(new StubUri("file:///other.html"));
        if (why === "hidden") {
          const hidden = { ...createDocument("plaintext", "file:///other.ts"), isDirty: true };
          Object.assign(h.ctx.vscode.workspace, { textDocuments: [h.doc, hidden] });
        }
        if (why === "reopened") Object.assign(h.ctx.vscode.workspace, { textDocuments: [createDocument()] });
        return answer;
      });
      expect(await h.submit(why === "empty name" ? " " : "heading")).toEqual(new StubWorkspaceEdit());
      expect(h.convertWorkspaceEdit).not.toHaveBeenCalled();
      expect(h.applyEdit).not.toHaveBeenCalled();
      expect(h.warnings.at(-1)).toMatch(/blocked/iu);
      expect(h.inputs.listening).toBe(0);
    },
  );

  test("a cancelled submit is silent, and cannot consume the next attempt's veto", async () => {
    const h = await fixture();
    h.renameFromTs.mockImplementationOnce(async () => { h.inputs.token.cancel(); return guardedResponse(); });
    expect(await h.submit()).toBeUndefined();
    expect(h.warnings).toEqual([]);
    expect(h.inputs.listening).toBe(0);
    h.renameFromTs.mockResolvedValue(notApplicableResponse());
    expect(await h.providers[0]!.provideRenameEdits(h.doc, position, "heading")).toEqual(new StubWorkspaceEdit());
  });

  test("a second prepare can replace the claim before a safe answer arrives", async () => {
    const h = await fixture();
    h.renameFromTs.mockImplementationOnce(async () => {
      h.renameFromTs.mockResolvedValueOnce({ status: "blocked", message: "Veto", reason: "shared-template-targets" });
      await h.prepare();
      return guardedResponse();
    });
    expect(await h.submit()).toEqual(new StubWorkspaceEdit());
    expect(await h.submit()).toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toMatch(/Veto/u);
    expect(h.inputs.listening).toBe(0);
  });
});

describe.each(["typescript", "html"])("final native rename inputs: %s", language => {
  test.each(["already dirty", "after prepare", "without prepare"])("vetoes an unseen dirty non-target: %s", async phase => {
    const ts = createDocument();
    const html = createDocument("html", "file:///app.html", 7, templateText);
    const hidden = { ...createDocument("plaintext", "file:///summary.ts"), isDirty: true };
    const docs = [ts, html];
    const h = createContext({ textDocuments: docs });
    const origin = language === "html" ? html : ts;
    const position = new StubPosition(0, 4);
    const prepare = { ...availableResponse(), selectionKey: "title" };
    h.renameFromTs.mockImplementation(async (_uri, _pos, name) => name == null ? prepare : successResponse());
    await activateFeature(h.ctx);
    const provider = h.providers[0]!;
    if (phase === "already dirty") docs.push(hidden);
    if (phase !== "without prepare") expect(await provider.prepareRename(origin, position, h.inputs.token)).toBeDefined();
    if (phase !== "already dirty") docs.push(hidden);
    expect(await provider.provideRenameEdits(origin, position, "heading", h.inputs.token)).toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toMatch(/summary\.ts.*language mode/iu);
    expect(h.applyEdit).not.toHaveBeenCalled();
    expect(h.inputs.listening).toBe(0);
    hidden.languageId = "typescript";
    await provider.prepareRename(origin, position, h.inputs.token);
    expect((await provider.provideRenameEdits(origin, position, "heading", h.inputs.token))?.replacements).toHaveLength(2);
  });

  async function pause(at: "conversion" | "replay", other?: StubDocument, separateSession = false) {
    const ts = createDocument();
    const html = createDocument("html", "file:///app.html", 7, templateText);
    const documents = [ts, html, ...(other ? [other] : [])];
    const h = createContext({ textDocuments: documents });
    if (separateSession) {
      const peer = { ...h.languageSession, client: {} };
      Object.assign(h.ctx.languageClient, { sessionForUri: (uri: StubUri | string) =>
        uri.toString() === other?.uri.toString() ? peer : h.languageSession });
    }
    const origin = language === "typescript" ? ts : html;
    const position = origin === ts ? new StubPosition(2, 11) : new StubPosition(0, 4);
    // Providers may be invoked against a document that isn't the focused editor.
    Object.assign(h.ctx.vscode.window, { activeTextEditor: { document: origin === ts ? html : ts } });
    const entered = deferred<void>();
    const release = deferred<void>();
    const wait = () => { entered.resolve(); return release.promise; };
    const response = successResponse();
    if (response.status !== "success") throw new Error("Missing stub edit");
    const planned = response.workspaceEdit;
    const prepared = { ...availableResponse(), selectionKey: "title",
      range: planned.documentChanges!.find(change => change.textDocument.uri === origin.uri.value)!.edits[0]!.range };
    const read = vi.fn(async () => {
      if (at === "replay" && read.mock.calls.length === 2) await wait();
      return planned;
    });
    h.renameFromTs.mockResolvedValueOnce(prepared)
      .mockImplementation(async () => ({ ...response, workspaceEdit: await read() }));
    Object.assign(h.ctx.lsp, { prepareTemplateRename: async () => prepared, renameTemplate: read });
    const convert = h.convertWorkspaceEdit.getMockImplementation()!;
    h.convertWorkspaceEdit.mockImplementation(async (...args) => {
      if (at === "conversion") await wait();
      return convert(...args);
    });
    await activateFeature(h.ctx);
    const provider = h.providers[0]!;
    const { token } = h.inputs;
    expect(await provider.prepareRename(origin, position, token)).toMatchObject({ placeholder: "title" });
    expect(h.inputs.listening).toBe(0);
    const result = provider.provideRenameEdits(origin, position, "heading", token);
    const settled = vi.fn();
    await Promise.race([entered.promise, result.then(settled)]);
    await new Promise(resolve => setImmediate(resolve));
    expect(settled).not.toHaveBeenCalled();
    const open = (doc: StubDocument) => {
      documents.push(doc);
      h.inputs.opened.fire(doc);
    };
    const close = (doc: StubDocument) => {
      expect(documents).toContain(doc);
      documents.splice(documents.indexOf(doc), 1);
      doc.isClosed = true;
      h.inputs.closed.fire(doc);
    };
    const finish = async () => {
      release.resolve();
      const edit = await result;
      expect(h.inputs.listening).toBe(0);
      expect(h.applyEdit).not.toHaveBeenCalled();
      expect(h.convertWorkspaceEdit).toHaveBeenCalledOnce();
      return edit;
    };
    return { ...h, documents, origin, read, open, close, finish };
  }

  test.each(["another session", "not a project input", "synchronized", "saved"] as const)(
    "an off-page buffer does not consume an unrelated edit: %s", async outcome => {
      const peer = createDocument(outcome === "synchronized" ? "typescript" : "plaintext",
        outcome === "not a project input" ? "file:///memo.txt" : "file:///second/app.ts");
      peer.isDirty = outcome !== "saved";
      const h = await pause("conversion", peer, outcome === "another session");
      expect((await h.finish())?.replacements).toHaveLength(2);
      expect(h.warnings).toEqual([]);
    },
  );

  test.each(["open", "close", "replace"])("permits clean unrelated JSON %s during replay", async action => {
    const pkg = createDocument("json", "file:///package.json", 1, "{}");
    const h = await pause("replay", action === "open" ? undefined : pkg);
    if (action !== "open") h.close(pkg);
    if (action !== "close") h.open({ ...pkg, isClosed: false });
    expect((await h.finish())?.replacements).toHaveLength(2);
    expect(h.warnings).toEqual([]);
    expect(h.read).toHaveBeenCalledTimes(2);
  });

  test.each(["conversion", "replay"] as const)("remembers a change, save and close during %s", async at => {
    const h = await pause(at);
    const config = createDocument("jsonc", "file:///tsconfig.json", 1, "{}");
    h.open(config);
    config.text = '{"strict":true}';
    config.version++;
    config.isDirty = true;
    h.inputs.edited.fire({ document: config });
    config.isDirty = false;
    h.inputs.edited.fire({ document: config });
    h.close(config);
    expect(await h.finish()).toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toMatch(/changed/i);
  });

  test.each(["dirty", "config", "source", "create", "change", "delete", "retirement", "replacement", "language"])(
    "vetoes %s even with identical target text and final versions", async event => {
      const h = await pause("replay");
      const file = createDocument("json", "file:///package.json", 1, "{}");
      switch (event) {
        case "dirty": {
          file.isDirty = true;
          h.open(file);
          h.close(file);
          break;
        }
        case "config":
        case "source": {
          const doc = event === "config"
            ? createDocument("jsonc", "file:///aurelia.project.json", 1, "{}")
            : createDocument("typescript", "file:///caller.ts");
          h.open(doc);
          h.close(doc);
          break;
        }
        case "create": h.inputs.created.fire(file.uri); break;
        case "change": h.inputs.changed.fire(file.uri); break;
        case "delete": h.inputs.deleted.fire(file.uri); break;
        case "retirement": {
          const original = h.languageSession.client;
          h.languageSession.client = {};
          h.inputs.sessions.fire();
          expect(h.inputs.listening).toBe(0);
          h.languageSession.client = original;
          h.inputs.sessions.fire();
          break;
        }
        case "replacement": {
          // The editor can replace an open model before publishing either event.
          h.documents[h.documents.indexOf(h.origin)] = { ...h.origin };
          break;
        }
        case "language": h.origin.languageId = "plaintext"; break;
      }
      expect(await h.finish()).toEqual(new StubWorkspaceEdit());
      expect(h.warnings.at(-1)).toContain("changed");
    },
  );

  test("ignores another client's model changes and an unrelated session refresh", async () => {
    const h = await pause("conversion");
    const other = createDocument("typescript", "file:///peer/other.ts");
    const peer = { client: {}, incarnation: h.languageSession.incarnation };
    Object.assign(h.ctx.languageClient, { sessionForUri: (uri: StubUri) => uri === other.uri ? peer : h.languageSession });
    h.inputs.sessions.fire();
    h.open(other);
    other.isDirty = true;
    other.version++;
    h.inputs.edited.fire({ document: other });
    expect((await h.finish())?.replacements).toHaveLength(2);
    expect(h.warnings).toEqual([]);
    expect(h.read).toHaveBeenCalledTimes(2);
  });

  test("does not mistake a JSON version change for clean model churn before event delivery", async () => {
    const file = createDocument("jsonc", "file:///tsconfig.json", 1, "{}");
    const h = await pause("conversion", file);
    file.version++;
    expect(await h.finish()).toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toContain("changed");
  });

  test("releases the watch immediately on cancellation, without consuming the request as a veto", async () => {
    const h = await pause("conversion");
    expect(h.inputs.listening).toBeGreaterThan(0);
    h.inputs.token.cancel();
    expect(h.inputs.listening).toBe(0);
    expect(await h.finish()).toBeUndefined();
    expect(h.read).toHaveBeenCalledOnce();
    expect(h.warnings).toEqual([]);
  });
});

describe("RenameFeature", () => {
  test("registers one stable provider for templates and scripts", async () => {
    const harness = createContext();
    const activation = await activateFeature(harness.ctx);

    expect(harness.selectors).toEqual([[
      "typescript", "typescriptreact", "javascript", "javascriptreact", "html", "aurelia-html",
    ]]);
    activation.dispose();
    expect(harness.registrations[0]?.dispose).toHaveBeenCalledTimes(1);
  });

  test("routes JavaScript origins through the same semantic rename plan", async () => {
    const harness = createContext({ renameResponse: availableResponse() });
    await activateFeature(harness.ctx);

    await harness.providers[0]?.prepareRename(
      createDocument("javascriptreact"),
      new StubPosition(2, 11),
    );

    expect(harness.renameFromTs).toHaveBeenCalledTimes(1);
  });

  test.each(["restart", "retirement", "language change", "new owner with same incarnation"])(
    "keeps the original template F2 claim and refuses %s", async outcome => {
      const h = createContext();
      await activateFeature(h.ctx);
      const provider = h.providers[0]!;
      const document = createDocument("html", "file:///app.html", 7, templateText);
      const position = new StubPosition(0, 4);
      expect(await provider.prepareRename(document, position)).toBeDefined();
      if (outcome === "restart") h.languageSession.incarnation++;
      if (outcome === "language change") document.languageId = "aurelia-html";
      if (outcome === "retirement") Object.assign(h.ctx.languageClient, { sessionForUri: () => undefined });
      if (outcome === "new owner with same incarnation") h.languageSession.client = {};
      expect(await provider.provideRenameEdits(document, position, "heading")).toEqual(new StubWorkspaceEdit());
      expect(h.ctx.lsp.renameTemplate).not.toHaveBeenCalled();
      expect(h.warnings.at(-1)).toContain("changed");

      Object.assign(h.ctx.languageClient, { sessionForUri: () => h.languageSession });
      expect(await provider.prepareRename(document, position)).toBeDefined();
      expect((await provider.provideRenameEdits(document, position, "heading"))?.replacements).toHaveLength(2);
    },
  );

  test("a second prepare on an ordinary tag cannot discard an active claim during retirement", async () => {
    const h = createContext();
    await activateFeature(h.ctx);
    const document = createDocument("html", "file:///app.html", 7, templateText);
    const position = new StubPosition(0, 4);
    const provider = h.providers[0]!;
    expect(await provider.prepareRename(document, position)).toBeDefined();
    vi.mocked(h.ctx.lsp.prepareTemplateRename).mockResolvedValueOnce(null);
    expect(await provider.prepareRename(document, new StubPosition(0, 1))).toBeUndefined();
    Object.assign(h.ctx.languageClient, { sessionForUri: () => undefined });
    expect(await provider.provideRenameEdits(document, position, "heading")).toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toContain("changed");
  });

  test("an unowned probe during retirement cannot release an F2 widget at the same coordinate", async () => {
    const h = createContext();
    await activateFeature(h.ctx);
    const document = createDocument("html", "file:///app.html", 7, templateText);
    const position = new StubPosition(0, 4);
    const provider = h.providers[0]!;
    expect(await provider.prepareRename(document, position)).toBeDefined();
    Object.assign(h.ctx.languageClient, { sessionForUri: () => undefined, semanticSessionStateForUri: () => "unowned" });
    expect(await provider.prepareRename(document, position)).toBeUndefined();
    expect(await provider.provideRenameEdits(document, position, "heading")).toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toContain("changed");
    // A genuinely new invocation after submission can fall through normally.
    expect(await provider.prepareRename(document, position)).toBeUndefined();
    expect(await provider.provideRenameEdits(document, position, "heading")).toBeUndefined();
  });

  test("a native HTML tag remains unclaimed before and after a previous refusal", async () => {
    const h = createContext();
    await activateFeature(h.ctx);
    const document = createDocument("html", "file:///app.html", 7, templateText);
    const position = new StubPosition(0, 1);
    const provider = h.providers[0]!;
    vi.mocked(h.ctx.lsp.prepareTemplateRename).mockRejectedValueOnce(new Error("Unsafe selection")).mockResolvedValue(null);
    expect(await provider.prepareRename(document, position)).toBeDefined();
    expect(await provider.provideRenameEdits(document, position, "span")).toEqual(new StubWorkspaceEdit());
    expect(await provider.prepareRename(document, position)).toBeUndefined();
    expect(await provider.provideRenameEdits(document, position, "span")).toBeUndefined();
    expect(h.ctx.lsp.renameTemplate).not.toHaveBeenCalled();
  });

  test("does not submit after an unedited open caller changes during final semantic replay", async () => {
    const caller = createDocument("typescript", "file:///consumer.ts");
    const h = createContext({ renameResponse: successResponse(),
      textDocuments: [createDocument(), createDocument("html", "file:///app.html", 7, templateText), caller] });
    await activateFeature(h.ctx);
    h.renameFromTs.mockResolvedValueOnce(successResponse()).mockImplementationOnce(async () => {
      caller.version++;
      return successResponse();
    });
    expect(await h.providers[0]!.provideRenameEdits(createDocument(), new StubPosition(2, 11), "heading"))
      .toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toContain("changed");
  });

  test("distinguishes an earlier let veto from a fresh refusal even while the old toast is visible", async () => {
    const h = createContext();
    await activateFeature(h.ctx);
    const provider = h.providers[0]!;
    const document = createDocument("html", "file:///app.html", 7, "<p>${gateCode}</p>");
    const position = new StubPosition(0, 7);
    const detail = "The compiler could bind <let> to 'gate_code' or 'gateCode'.";
    const failure = Object.assign(new Error(detail), { data: {
      reason: "unresolved-candidates", editBlocker: "let-target-unverified",
      selectedMemberName: "gateCode", candidates: [], mappingFailures: [],
    } });
    vi.mocked(h.ctx.lsp.prepareTemplateRename).mockRejectedValueOnce(failure);
    expect(await provider.prepareRename(document, position)).toBeDefined();
    expect(await provider.provideRenameEdits(document, position, "reserveGate")).toEqual(new StubWorkspaceEdit());
    expect(h.warnings[0]).toMatch(/^First check: uncertain <let>\. Rename blocked for “gateCode”/u);
    expect(h.warnings[0]).toContain(detail);
    expect(h.warnings.at(-1)).toMatch(/^No rename to “reserveGate”: uncertain <let> \(first check\)\./u);
    expect(h.warnings.at(-1)).toContain("“gateCode” in app.html");
    expect(h.warnings.at(-1)).toContain("Run Aurelia: Review Framework Version.");
    expect(h.ctx.lsp.renameTemplate).not.toHaveBeenCalled();

    vi.mocked(h.ctx.lsp.renameTemplate).mockRejectedValueOnce(failure);
    expect(await provider.provideRenameEdits(document, position, "otherGate")).toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toMatch(/^No rename to “otherGate”: uncertain <let>\. Source: “gateCode”/u);
    expect(h.warnings.at(-1)).toContain(detail);
  });

  test.each(["script", "template"])("vetoes a router key instead of yielding a partial %s rename", async origin => {
    const h = createContext();
    await activateFeature(h.ctx);
    const provider = h.providers[0]!;
    const script = origin === "script";
    const document = script
      ? createDocument("typescript", "file:///app.ts", 7, "type Request = { requestId: string }")
      : createDocument("html", "file:///app.html", 7, "${routeParams.requestId}");
    const position = new StubPosition(0, 17);
    const refusal = {
      status: "refused" as const, reason: "route-parameter-key", editBlocker: "route-parameter-key" as const,
      message: "The type cannot rename this key.", selectedMemberName: "requestId",
      review: {
        projectRootUri: "file:///", documentVersion: 7,
        source: { uri: "file:///app.ts", documentVersion: 7, contentRevision: "sha256:example",
          range: { start: { line: 0, character: 17 }, end: { line: 0, character: 26 } } },
      },
      candidates: [], candidateCount: 0, templateReferenceCount: 1, typeScriptReferenceCount: 1,
    };
    if (script) vi.mocked(h.ctx.lsp.renameFromTs).mockResolvedValueOnce(refusal);
    else vi.mocked(h.ctx.lsp.prepareTemplateRename).mockRejectedValueOnce(Object.assign(new Error(refusal.message), {
      data: { ...refusal, mappingFailures: [] },
    }));
    expect(await provider.prepareRename(document, position)).toBeDefined();
    expect(h.warnings[0]).toContain("Cannot rename “requestId” · app.ts:1:18");
    expect(h.warnings[0]).toContain("The router supplies this key.");
    expect(h.warnings[0]).toContain("Esc");
    expect(h.warnings[0]).not.toContain("No edits");
    const info = chooseDetails(h);
    expect(await provider.provideRenameEdits(document, position, "receiptCode")).toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toContain("No rename to “receiptCode” (first check)");
    expect(h.warnings.at(-1)).toContain("No edits");
    expect(h.warnings.at(-1)).not.toContain("Esc");
    expect(h.warnings.at(-1)).toContain("review the route and its callers");
    expect(info).toHaveBeenCalledWith(h.warnings.at(-1), {
      modal: true, detail: expect.stringMatching(/Made no edits.*Undo.*earlier/iu),
    });
    expect(h.applyEdit).not.toHaveBeenCalled();
    expect(h.ctx.lsp.renameTemplate).not.toHaveBeenCalled();
    expect(h.ctx.lsp.renameFromTs).toHaveBeenCalledTimes(script ? 1 : 0);
  });

  test.each(["script", "template"])("keeps a disputed listener off native fallback from %s", async origin => {
    const h = createContext();
    await activateFeature(h.ctx);
    const provider = h.providers[0]!;
    const script = origin === "script";
    const document = script
      ? createDocument("typescript", "file:///app.ts", 7, "class App { hold() {} }")
      : createDocument("html", "file:///app.html", 7, '<button click.trigger:left.stop="hold()">');
    const position = new StubPosition(0, script ? 13 : 34);
    const reason = "unresolved-candidates";
    const message = "A different compiler could activate this listener.";
    const refusal = { status: "refused" as const, reason, message, editBlocker: "listener-target-unverified" as const,
      selectedMemberName: "hold", candidates: [], candidateCount: 0, templateReferenceCount: 0, typeScriptReferenceCount: 1 };
    if (script) vi.mocked(h.ctx.lsp.renameFromTs).mockResolvedValueOnce(refusal);
    else vi.mocked(h.ctx.lsp.prepareTemplateRename).mockRejectedValueOnce(Object.assign(new Error(message), {
      data: { ...refusal, mappingFailures: [] },
    }));
    expect(await provider.prepareRename(document, position)).toBeDefined();
    expect(h.warnings[0]).toContain("First check: uncertain event listener");
    expect(await provider.provideRenameEdits(document, position, "pause")).toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toMatch(/^No rename to “pause”: uncertain event listener \(first check\)/u);
    expect(h.warnings.at(-1)).toContain(message);
    expect(h.warnings.at(-1)).not.toContain("<let>");
    expect(h.ctx.lsp.renameTemplate).not.toHaveBeenCalled();
    expect(h.ctx.lsp.renameFromTs).toHaveBeenCalledTimes(script ? 1 : 0);
  });

  test("attributes a declaration veto to its exact subject and remembers it only for that attempt", async () => {
    const h = createContext();
    await activateFeature(h.ctx);
    const provider = h.providers[0]!;
    const document = createDocument("html", "file:///app.html", 7, "<release-card></release-card>");
    const position = new StubPosition(0, 4);
    const detail = "The referenced declaration is readable, but outside this project’s edit scope.";
    const refusal = Object.assign(new Error(detail), { data: {
      reason: "source-not-editable", selectedMemberName: "release-card",
      editBlocker: "resource-declaration-not-editable", candidates: [], mappingFailures: [],
    } });
    vi.mocked(h.ctx.lsp.prepareTemplateRename).mockRejectedValueOnce(refusal).mockResolvedValueOnce(null);

    expect(await provider.prepareRename(document, position)).toBeDefined();
    expect(h.warnings[0]).toMatch(/^Cannot rename “release-card”: declaration outside edit scope\./u);
    expect(h.warnings[0]).toContain(detail);
    expect(await provider.provideRenameEdits(document, position, "cancelled", { isCancellationRequested: true }))
      .toBeUndefined();
    expect(h.warnings).toHaveLength(1);
    h.languageSession.incarnation++;
    expect(await provider.provideRenameEdits(document, position, "ferry-card")).toEqual(new StubWorkspaceEdit());
    expect(h.warnings[1]).toMatch(/^No rename to “ferry-card”: “release-card” blocked at first check\./u);
    expect(h.warnings[1]).toContain(`app.html: ${detail}`);
    expect(h.ctx.lsp.renameTemplate).not.toHaveBeenCalled();

    // A genuinely new, unclaimed request may fall through to a native provider.
    expect(await provider.prepareRename(document, position)).toBeUndefined();
    expect(h.warnings).toHaveLength(2);
  });

  test("does not invent a declaration veto from a broad reason, old peer, or fallback word", async () => {
    const h = createContext();
    await activateFeature(h.ctx);
    const provider = h.providers[0]!;
    const document = createDocument("html", "file:///app.html", 7, "<release-card></release-card>");
    const position = new StubPosition(0, 4);
    const detail = "Resource name 'release-card' is declared in a readable source that this project may not edit.";
    for (const data of [
      { reason: "source-not-editable", selectedMemberName: "release-card", candidates: [], mappingFailures: [] },
      { reason: "source-not-editable", candidates: [], mappingFailures: [] },
      { reason: "source-not-editable", selectedMemberName: "not-an-answer", editBlocker: "resource-declaration-not-editable" },
      undefined,
    ]) {
      vi.mocked(h.ctx.lsp.prepareTemplateRename).mockRejectedValueOnce(Object.assign(new Error(detail), { data }));
      expect(await provider.prepareRename(document, position)).toBeDefined();
      expect(h.warnings.at(-1)).not.toContain("declaration outside edit scope");
      expect(h.warnings.at(-1)).toContain(detail);
      if (data?.selectedMemberName === "release-card") expect(h.warnings.at(-1)).toContain("“release-card”");
      else expect(h.warnings.at(-1)).not.toContain("Cannot rename “");
      expect(await provider.provideRenameEdits(document, position, "ferry-card")).toEqual(new StubWorkspaceEdit());
      expect(h.warnings.at(-1)).toContain("ferry-card");
    }
  });

  test("names a script conflict found at submit without calling it a previous refusal", async () => {
    const h = createContext();
    await activateFeature(h.ctx);
    const provider = h.providers[0]!;
    const document = createDocument();
    const position = new StubPosition(2, 11);
    h.renameFromTs.mockResolvedValueOnce(availableResponse()).mockResolvedValueOnce({
      status: "refused", reason: "name-conflict", selectedMemberName: "title", message: "Local already exists.",
      templateReferenceCount: 1, typeScriptReferenceCount: 1, candidateCount: 0,
    });
    expect(await provider.prepareRename(document, position)).toBeDefined();
    expect(h.warnings).toHaveLength(0);
    const info = chooseDetails(h);
    expect(await provider.provideRenameEdits(document, position, "item")).toEqual(new StubWorkspaceEdit());
    expect(h.warnings.at(-1)).toMatch(/^Cannot rename “title” to “item”: name conflict\./u);
    expect(h.warnings.at(-1)).toContain("No edits");
    expect(vi.mocked(h.ctx.vscode.window.showWarningMessage)).toHaveBeenCalledWith(h.warnings.at(-1), "Details");
    expect(h.warnings.at(-1)).toContain("app.ts: Local already exists.");
    expect(info).toHaveBeenCalledWith("Rename blocked", {
      modal: true, detail: expect.stringMatching(/Made no edits.*Undo.*earlier[\s\S]+“item”[\s\S]+Local already exists/u),
    });
    expect(h.applyEdit).not.toHaveBeenCalled();
    expect(h.convertWorkspaceEdit).not.toHaveBeenCalled();
  });

  test("claims preparation only for a proven Aurelia cross-domain symbol", async () => {
    const harness = createContext({ renameResponse: availableResponse() });
    await activateFeature(harness.ctx);
    const document = createDocument();
    const position = new StubPosition(2, 11);

    const result = await harness.providers[0]?.prepareRename(document, position);

    expect(result).toEqual({
      range: new StubRange(new StubPosition(2, 10), new StubPosition(2, 15)),
      placeholder: "title",
    });
    expect(harness.renameFromTs).toHaveBeenCalledWith(
      "file:///app.ts",
      { line: 2, character: 11 },
      undefined,
      undefined,
      1,
    );
  });

  test("falls through to TypeScript for symbols without Aurelia references", async () => {
    const harness = createContext();
    await activateFeature(harness.ctx);
    const document = createDocument();
    const position = new StubPosition(2, 11);

    expect(await harness.providers[0]?.prepareRename(document, position)).toBeUndefined();
    expect(await harness.providers[0]?.provideRenameEdits(document, position, "heading")).toBeUndefined();
    expect(harness.renameFromTs).toHaveBeenCalledTimes(2);
  });

  test("does not claim TypeScript documents outside an owned Aurelia workspace", async () => {
    const harness = createContext({ ownsDocument: false });
    await activateFeature(harness.ctx);
    const document = createDocument();
    const position = new StubPosition(2, 11);

    expect(await harness.providers[0]?.prepareRename(document, position)).toBeUndefined();
    expect(await harness.providers[0]?.provideRenameEdits(document, position, "heading")).toBeUndefined();
    expect(harness.renameFromTs).not.toHaveBeenCalled();
  });

  test("blocks instead of falling through while semantic workspace ownership reconciles", async () => {
    const harness = createContext({ sessionState: "transitioning" });
    await activateFeature(harness.ctx);
    const document = createDocument();
    const position = new StubPosition(2, 11);

    await expect(harness.providers[0]?.prepareRename(document, position))
      .resolves.toBeInstanceOf(StubRange);
    await expect(harness.providers[0]?.provideRenameEdits(document, position, "heading"))
      .resolves.toEqual(new StubWorkspaceEdit());
    expect(harness.warnings.at(-1)).toContain("workspace ownership reconciles");
    expect(harness.renameFromTs).not.toHaveBeenCalled();
  });

  test("falls through while the Aurelia Worker circuit is unavailable", async () => {
    const harness = createContext({ sessionState: "unavailable" });
    await activateFeature(harness.ctx);
    const document = createDocument();
    const position = new StubPosition(2, 11);

    expect(await harness.providers[0]?.prepareRename(document, position)).toBeUndefined();
    expect(await harness.providers[0]?.provideRenameEdits(document, position, "heading")).toBeUndefined();
    expect(harness.renameFromTs).not.toHaveBeenCalled();
  });

  test.each(["blocked", "failed", "lost ownership", "lost references", "changed source", "restarted"])(
    "keeps a native provider claim through %s without leaking to TypeScript", async outcome => {
      const harness = createContext();
      await activateFeature(harness.ctx);
      const provider = harness.providers[0]!;
      const document = createDocument();
      const position = new StubPosition(2, 11);
      if (outcome === "failed") harness.renameFromTs.mockRejectedValueOnce(new Error("Worker stopped."));
      else if (outcome === "blocked") harness.renameFromTs.mockResolvedValueOnce({
        status: "blocked", message: "Several projects own this source.", reason: "source-project-ambiguous",
      });
      else harness.renameFromTs.mockResolvedValueOnce(availableResponse());
      expect(await provider.prepareRename(document, position)).toBeDefined();
      if (outcome === "changed source") document.version++;
      if (outcome === "restarted") harness.languageSession.incarnation++;
      if (outcome === "lost ownership") Object.assign(harness.ctx.languageClient, { sessionForUri: () => undefined });
      expect(await provider.provideRenameEdits(document, position, "heading")).toEqual(new StubWorkspaceEdit());
      expect(harness.warnings.at(-1)).toContain("Aurelia rename blocked");
      expect(harness.convertWorkspaceEdit).not.toHaveBeenCalled();
      // A fresh user request can still delegate a verified unrelated name.
      expect(await provider.prepareRename(document, position)).toBeUndefined();
      expect(await provider.provideRenameEdits(document, position, "native")).toBeUndefined();
    },
  );

  test("returns the server's atomic TypeScript and Aurelia edit plan", async () => {
    const harness = createContext({ renameResponse: successResponse() });
    await activateFeature(harness.ctx);
    const token = harness.inputs.token;

    const edit = await harness.providers[0]?.provideRenameEdits(
      createDocument(),
      new StubPosition(2, 11),
      "heading",
      token,
    );

    expect(harness.renameFromTs).toHaveBeenCalledWith(
      "file:///app.ts",
      { line: 2, character: 11 },
      "heading",
      token,
      1,
    );
    expect(edit?.replacements).toEqual([
      expect.objectContaining({ uri: expect.objectContaining({ value: "file:///app.ts" }), newText: "heading" }),
      expect.objectContaining({ uri: expect.objectContaining({ value: "file:///app.html" }), newText: "heading" }),
    ]);
  });

  test("withdraws a converted rename if an unedited semantic dependency changes", async () => {
    const harness = createContext();
    await activateFeature(harness.ctx);
    const fresh = successResponse();
    if (fresh.status !== "success") throw new Error("Missing stub edit");
    fresh.workspaceEdit.aureliaRename!.planKey = "other-project-inputs";
    harness.renameFromTs.mockResolvedValueOnce(successResponse()).mockResolvedValueOnce(fresh);
    const result = await harness.providers[0]?.provideRenameEdits(createDocument(), new StubPosition(2, 11), "heading");
    expect(result).toEqual(new StubWorkspaceEdit());
    expect(harness.warnings.at(-1)).toMatch(/heading.*app\.ts.*inputs changed/);
    expect(harness.inputs.listening).toBe(0);
  });

  test("blocks the atomic rename when any open document version is stale", async () => {
    const openTemplate = createDocument("html", "file:///app.html", 8, templateText);
    const harness = createContext({ textDocuments: [openTemplate], renameResponse: successResponse() });
    await activateFeature(harness.ctx);

    await expect(harness.providers[0]?.provideRenameEdits(
      createDocument(),
      new StubPosition(2, 11),
      "heading",
    )).resolves.toEqual(new StubWorkspaceEdit());
    expect(harness.warnings.at(-1)).toContain("target documents changed");
  });

  test("blocks instead of converting or falling through when the originating session incarnation changes", async () => {
    const harness = createContext({ renameResponse: successResponse() });
    await activateFeature(harness.ctx);
    harness.renameFromTs.mockImplementationOnce(async () => {
      harness.languageSession.incarnation += 1;
      return successResponse();
    });

    await expect(harness.providers[0]?.provideRenameEdits(
      createDocument(),
      new StubPosition(2, 11),
      "heading",
    )).resolves.toEqual(new StubWorkspaceEdit());
    expect(harness.warnings.at(-1)).toMatch(/workspace session changed/iu);
    expect(harness.convertWorkspaceEdit).not.toHaveBeenCalled();
  });

  test("honors cancellation before, after, and during cross-domain requests", async () => {
    const harness = createContext({ renameResponse: successResponse() });
    await activateFeature(harness.ctx);
    const provider = harness.providers[0]!;
    const document = createDocument();
    const position = new StubPosition(2, 11);
    const alreadyCancelled = { isCancellationRequested: true };
    expect(await provider.provideRenameEdits(document, position, "heading", alreadyCancelled)).toBeUndefined();
    expect(harness.renameFromTs).not.toHaveBeenCalled();

    const requestToken = { isCancellationRequested: false };
    harness.renameFromTs.mockImplementationOnce(async () => {
      requestToken.isCancellationRequested = true;
      return successResponse();
    });
    expect(await provider.provideRenameEdits(document, position, "heading", requestToken)).toBeUndefined();
    expect(harness.convertWorkspaceEdit).not.toHaveBeenCalled();

    const conversionToken = harness.inputs.token;
    harness.renameFromTs.mockResolvedValueOnce(successResponse());
    harness.convertWorkspaceEdit.mockImplementationOnce(async () => {
      conversionToken.isCancellationRequested = true;
      return new StubWorkspaceEdit();
    });
    expect(await provider.provideRenameEdits(document, position, "heading", conversionToken)).toBeUndefined();

    const prepareToken = { isCancellationRequested: false };
    harness.renameFromTs.mockImplementationOnce(async () => {
      prepareToken.isCancellationRequested = true;
      return availableResponse();
    });
    expect(await provider.prepareRename(document, position, prepareToken)).toBeUndefined();
  });

  test("does not collapse identical concurrent user retries", async () => {
    const harness = createContext({ renameResponse: successResponse() });
    await activateFeature(harness.ctx);
    const firstGate = deferred<RenameResponse>();
    const secondGate = deferred<RenameResponse>();
    harness.renameFromTs
      .mockImplementationOnce(() => firstGate.promise)
      .mockImplementationOnce(() => secondGate.promise);
    const provider = harness.providers[0]!;
    const document = createDocument();
    const position = new StubPosition(2, 11);

    const first = provider.provideRenameEdits(document, position, "same");
    const second = provider.provideRenameEdits(document, position, "same");
    await vi.waitFor(() => expect(harness.renameFromTs).toHaveBeenCalledTimes(2));
    firstGate.resolve(successResponse());
    secondGate.resolve(successResponse());

    expect((await first)?.replacements).toHaveLength(2);
    expect((await second)?.replacements).toHaveLength(2);
  });

  test("surfaces blocked atomic plans and exact unresolved candidate locations", async () => {
    const blocked = createContext({
      renameResponse: {
        status: "blocked",
        reason: "mapping-failed",
        message: "Aurelia cross-domain rename was blocked: stale edit.",
        failures: ["stale edit"],
        templateReferenceCount: 1,
        typeScriptReferenceCount: 1,
        candidateCount: 0,
      },
    });
    await activateFeature(blocked.ctx);
    await expect(blocked.providers[0]?.provideRenameEdits(
      createDocument(),
      new StubPosition(2, 11),
      "heading",
    )).resolves.toEqual(new StubWorkspaceEdit());
    expect(blocked.warnings.at(-1)).toContain("Aurelia cross-domain rename was blocked: stale edit.");

    const candidates = createContext({
      renameResponse: {
        status: "refused",
        reason: "unresolved-candidates",
        message: "Aurelia rename was refused because one target is unresolved.",
        templateReferenceCount: 1,
        typeScriptReferenceCount: 1,
        candidateCount: 1,
        candidates: [{
          uri: "file:///app.html",
          range: {
            start: { line: 0, character: 3 },
            end: { line: 0, character: 8 },
          },
          name: "title",
          reason: "target-open",
        }],
      },
    });
    await activateFeature(candidates.ctx);
    await expect(candidates.providers[0]?.provideRenameEdits(
      createDocument(),
      new StubPosition(2, 11),
      "heading",
    )).resolves.toEqual(new StubWorkspaceEdit());
    expect(candidates.warnings.at(-1)).toContain(
      "Unresolved authored locations: file:///app.html:1:4 (target-open)",
    );

  });
});

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
