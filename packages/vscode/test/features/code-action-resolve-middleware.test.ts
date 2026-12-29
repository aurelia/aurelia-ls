import { afterEach, describe, expect, test, vi } from "vitest";
import { CancellationTokenSource, LSPErrorCodes, ResponseError } from "vscode-languageserver-protocol";
import { AureliaCommand } from "../../out/product-contract.js";
import { createMiddleware } from "../../out/client-middleware.js";
import { EXTENSION_HOST_OBSERVATION_EVENT } from "../../out/extension-host-observation.js";
import { TEMPLATE_CODE_ACTION_RESOLVE_REFUSAL_REASONS } from "@aurelia-ls/language-server/protocol";
import {
  AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
  aureliaWorkspaceEditContentRevision,
} from "@aurelia-ls/language-server/protocol";

const observationEnv = "AURELIA_LS_EXTENSION_HOST_OBSERVATION";
const tailObservationEnv = "AURELIA_LS_EXTENSION_HOST_TAIL_OBSERVATION";
const previousObservationEnv = process.env[observationEnv];
const previousTailObservationEnv = process.env[tailObservationEnv];

afterEach(() => {
  restoreEnvironment(observationEnv, previousObservationEnv);
  restoreEnvironment(tailObservationEnv, previousTailObservationEnv);
});

class StubUri {
  readonly scheme: string;
  readonly authority: string;
  readonly fsPath: string;
  readonly path: string;

  constructor(readonly value: string) {
    const parsed = new URL(value);
    this.scheme = parsed.protocol.slice(0, -1);
    this.authority = parsed.host;
    this.path = decodeURIComponent(parsed.pathname);
    this.fsPath = this.path;
  }

  toString(): string {
    return this.value;
  }
}

function createHarness(options: {
  openDocumentVersion?: number;
  editVersion?: number;
  resolvedEdit?: unknown;
  resolvedRefusal?: unknown;
  cancelAfterResolve?: boolean;
  retireAfterResolve?: boolean;
  workspaceUri?: string;
  targetUri?: string;
} = {}) {
  let currentIncarnation: number | null = 1;
  const uri = options.targetUri ?? "file:///app.ts";
  const document = {
    languageId: "typescript",
    uri: new StubUri(uri),
    version: options.openDocumentVersion ?? 4,
    getText: () => "export class App {}\n",
  };
  const source = { ...document, uri: new StubUri("file:///app.html"), languageId: "html" };
  const action = {
    title: "Declare member 'titel' on MyApp",
    data: {
      semanticRuntime: {
        resolve: {
          schema: "aurelia.template-code-action-resolve/1",
          textDocument: { uri: source.uri.toString() },
          actionIdentity: "declare-titel",
          position: { line: 0, character: 3 },
        },
      },
    },
  };
  const protocolAction = { title: action.title, data: action.data };
  const resolvedEdit = options.resolvedEdit ?? {
    documentChanges: [{
      textDocument: { uri, version: options.editVersion ?? document.version },
      edits: [{ range: { start: { line: 0, character: 17 }, end: { line: 0, character: 17 } }, newText: " title = '';" }],
    }],
  };
  const transactionalResolvedEdit = options.resolvedEdit === null
    ? null
    : {
        ...(resolvedEdit as Record<string, unknown>),
        aureliaWorkspaceEditTransaction: {
          schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
          documents: ((resolvedEdit as { documentChanges?: Array<{ textDocument: { uri: string; version: number | null } }> }).documentChanges ?? [])
            .map((change) => ({
              uri: change.textDocument.uri,
              version: change.textDocument.version,
              contentRevision: aureliaWorkspaceEditContentRevision("export class App {}\n"),
              physicalPath: null,
            })),
        },
      };
  const protocolResolvedAction = {
    ...protocolAction,
    ...(options.resolvedRefusal === undefined
      ? {}
      : {
          data: {
            semanticRuntime: {
              resolve: {
                ...(protocolAction.data.semanticRuntime.resolve),
                refusal: options.resolvedRefusal,
              },
            },
          },
        }),
    ...(transactionalResolvedEdit == null
      ? {}
      : {
          edit: transactionalResolvedEdit,
        }),
  };
  const convertedAction = {
    ...action,
    edit: protocolResolvedAction.edit == null ? undefined : { entries: () =>
      (resolvedEdit as { documentChanges: { textDocument: { uri: string }; edits: unknown[] }[] })
        .documentChanges.map(row => [new StubUri(row.textDocument.uri), row.edits]) },
  };
  const rawClient = {
    sendRequest: vi.fn(async (
      _method: string,
      _params: unknown,
      token?: { isCancellationRequested: boolean },
    ) => {
      if (options.cancelAfterResolve && token != null) {
        token.isCancellationRequested = true;
      }
      if (options.retireAfterResolve) currentIncarnation = null;
      return protocolResolvedAction;
    }),
    code2ProtocolConverter: {
      asCodeActionSync: vi.fn(() => protocolAction),
    },
    protocol2CodeConverter: {
      asCodeAction: vi.fn(async () => convertedAction),
    },
  };
  const showWarningMessage = vi.fn();
  const logger = { warn: vi.fn() };
  const vscode = {
    CancellationError: class extends Error { override readonly name = "Canceled"; },
    Uri: {
      parse: (value: string) => new StubUri(value),
    },
    workspace: {
      textDocuments: [document, source],
      asRelativePath: (uri: StubUri) => uri.path,
      workspaceFolders: [
        { name: "outer", index: 0, uri: new StubUri("file:///work") },
        ...(options.workspaceUri == null
          ? []
          : [{ name: "nested", index: 1, uri: new StubUri(options.workspaceUri) }]),
      ],
      getConfiguration: () => ({ get: () => "auto" }),
      fs: {
        readFile: vi.fn(async () => new TextEncoder().encode("export class App {}\n")),
      },
    },
    window: { showWarningMessage },
  };
  const middleware = createMiddleware(
    vscode as never,
    logger as never,
    {
      client: rawClient,
      currentIncarnation: (_client: unknown, uri?: string) => uri?.startsWith("file:///other/") ? null : currentIncarnation,
    } as never,
  );
  return {
    action, convertedAction, logger, middleware, rawClient, protocolResolvedAction, showWarningMessage, vscode, source, document,
    setIncarnation: (value: number | null) => { currentIncarnation = value; },
  };
}

describe("stale template hover recovery", () => {
  const stale = { code: LSPErrorCodes.ContentModified };
  const method = "textDocument/hover";
  const params = { textDocument: { uri: "file:///app.html" }, position: { line: 1, character: 2 } };
  const fresh = { contents: "current" };
  afterEach(() => { vi.useRealTimers(); });

  test("lets the triggering file batch arrive, then checks the fresh route projection against hidden inputs", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    h.source.languageId = "aurelia-html";
    const config = {
      ...h.source, uri: new StubUri("file:///tsconfig.json"), languageId: "jsonc", isDirty: true,
    };
    h.vscode.workspace.textDocuments.push(config);
    const next = vi.fn().mockRejectedValueOnce(stale).mockResolvedValueOnce({ ...fresh, aureliaNavigation: true });
    const answer = h.middleware.sendRequest!(method, params, undefined, next);
    await vi.advanceTimersByTimeAsync(250);
    expect(next).toHaveBeenCalledOnce();
    await h.middleware.workspace!.didChangeWatchedFile!({ uri: "file:///owner.ts", type: 2 }, async () => {});
    await vi.runAllTimersAsync();
    expect(next).toHaveBeenCalledTimes(2);
    expect(await answer).toMatchObject({
      contents: { kind: "plaintext", value: expect.stringMatching(/Routing context.*tsconfig\.json/u) },
    });
  });

  test.each(["worker", "mode", "cancellation"])("withdraws during the delay after %s changes", async change => {
    vi.useFakeTimers();
    const h = createHarness();
    const dispose = vi.fn();
    let cancel!: () => void;
    const token = {
      isCancellationRequested: false,
      onCancellationRequested(listener: (event: unknown) => void) {
        cancel = () => listener(undefined);
        return { dispose };
      },
    };
    const next = vi.fn().mockRejectedValueOnce(stale).mockResolvedValueOnce(fresh);
    const answer = expect(h.middleware.sendRequest!(method, params, token, next)).rejects.toBe(stale);
    await vi.advanceTimersByTimeAsync(1);
    if (change === "worker") h.setIncarnation(2);
    if (change === "mode") h.source.languageId = "aurelia-html";
    if (change === "cancellation") {
      token.isCancellationRequested = true;
      cancel();
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
    }
    await vi.runAllTimersAsync();
    await answer;
    expect(next).toHaveBeenCalledOnce();
    expect(dispose).toHaveBeenCalledOnce();
  });

  test("drops an ordinary retry invalidated by a new dependency edit without a third read", async () => {
    vi.useFakeTimers();
    const h = createHarness();
    const next = vi.fn().mockRejectedValueOnce(stale).mockImplementationOnce(async () => {
      await h.middleware.didChange!({ contentChanges: [{}] } as never, async () => {});
      return fresh;
    });
    const answer = h.middleware.sendRequest!(method, params, undefined, next);
    await vi.runAllTimersAsync();
    expect(await answer).toBeNull();
    expect(next).toHaveBeenCalledTimes(2);
  });

  test("does not replay definitions, script hovers or an unconfirmed client's request", async () => {
    const h = createHarness();
    const send = h.middleware.sendRequest!;
    const next = vi.fn().mockRejectedValue(stale);
    await expect(send("textDocument/definition", params, undefined, next)).rejects.toBe(stale);
    await expect(send(method, { textDocument: { uri: "file:///app.ts" } }, undefined, next)).rejects.toBe(stale);
    h.setIncarnation(null);
    await expect(send(method, params, undefined, next)).rejects.toBe(stale);
    expect(next).toHaveBeenCalledTimes(3);
  });
});

describe("active navigation responses", () => {
  const request = <T>(h: ReturnType<typeof createHarness>, method: string, value: T, during?: () => void) =>
    h.middleware.sendRequest!(method, { textDocument: { uri: h.source.uri.toString() } }, undefined, async () => {
      during?.();
      return value;
    });
  const hover = { aureliaNavigation: true, contents: { kind: "markdown", value: "Not a magic prefix" } };
  const definition = [{ aureliaNavigation: true, targetUri: "file:///app.ts" }];

  test("qualifies only active routing evidence when a client has an unseen draft", async () => {
    const h = createHarness();
    const settings = { ...h.source, uri: new StubUri("file:///tsconfig.json"), languageId: "jsonc", isDirty: true };
    h.vscode.workspace.textDocuments.push(settings);
    expect(await request(h, "textDocument/hover", hover)).toMatchObject({
      contents: { kind: "plaintext", value: expect.stringContaining("tsconfig.json") },
    });
    expect(await request(h, "textDocument/definition", definition)).toBeNull();
    const ordinary = { contents: { kind: "markdown", value: "**Aurelia** · Inspect Routing Context" } };
    expect(await request(h, "textDocument/hover", ordinary)).toBe(ordinary);
    settings.isDirty = false;
    expect(await request(h, "textDocument/hover", hover)).toBe(hover);
    expect(await request(h, "textDocument/definition", definition)).toBe(definition);
    settings.uri = new StubUri("file:///other/tsconfig.json");
    settings.isDirty = true;
    expect(await request(h, "textDocument/hover", hover)).toBe(hover);
  });

  test("a hidden draft withdraws only an added route reader, never the underlying binding or diagnostic", async () => {
    const h = createHarness();
    const settings = { ...h.source, uri: new StubUri("file:///tsconfig.json"), languageId: "jsonc", isDirty: true };
    const binding = "A binding with a diagnostic and an authored Inspect Routing Context string.";
    const value = { ...hover, aureliaBindingMarkdown: binding, range: { start: 5, end: 9 } };
    h.vscode.workspace.textDocuments.push(settings);
    expect(await request(h, "textDocument/hover", value)).toMatchObject({
      contents: { kind: "markdown", value: binding }, range: value.range,
    });
    expect(await request(h, "textDocument/hover", value, () => h.source.version++)).toBeNull();
    settings.isDirty = false;
    expect(await request(h, "textDocument/hover", value)).toBe(value);
  });

  test("hides only the input-dependent form explanation and drops replies for retired inputs", async () => {
    const h = createHarness();
    const form = { aureliaFormWrite: true, contents: { kind: "markdown", value: "Checking adds an item." } };
    const base = "selected: Item[]";
    const augmented = { ...form, aureliaBindingMarkdown: base };
    expect(await request(h, "textDocument/hover", augmented)).toBe(augmented);
    const config = { ...h.source, uri: new StubUri("file:///tsconfig.json"), languageId: "jsonc", isDirty: true };
    h.vscode.workspace.textDocuments.push(config);
    expect(await request(h, "textDocument/hover", form)).toMatchObject({
      contents: { kind: "plaintext", value: expect.stringMatching(/Form binding.*tsconfig\.json/u) },
    });
    expect(await request(h, "textDocument/hover", augmented)).toMatchObject({
      contents: { kind: "markdown", value: base },
    });
    config.isDirty = false;
    expect(await request(h, "textDocument/hover", form, () => h.source.version++)).toBeNull();
    expect(await request(h, "textDocument/hover", augmented, () => {
      void h.middleware.didChange!({ contentChanges: [{}] } as never, async () => {});
    })).toBeNull();
    expect(await request(h, "textDocument/hover", augmented, () => h.setIncarnation(2))).toBeNull();
  });

  test("withdraws an answer after an editor, dependent input or Worker changes", async () => {
    const h = createHarness();
    expect(await request(h, "textDocument/hover", hover, () => h.source.version++)).toBeNull();
    expect(await request(h, "textDocument/hover", hover, () => {
      h.vscode.workspace.textDocuments.splice(1, 1, { ...h.source });
    })).toBeNull();
    expect(await request(h, "textDocument/definition", definition, () => {
      void h.middleware.didChange!({ contentChanges: [{}] } as never, async () => {});
    })).toBeNull();
    expect(await request(h, "textDocument/hover", hover, () => h.setIncarnation(2))).toBeNull();
  });
});

describe("code-action resolve middleware", () => {
  test("keeps global topology watchers as the sole delivery owner for their scoped files", async () => {
    const harness = createHarness({ workspaceUri: "file:///work/dist/app" });
    const next = vi.fn(async () => {});
    const middleware = harness.middleware.workspace?.didChangeWatchedFile;

    await middleware?.({ uri: "file:///work/dist/app/package.json", type: 2 }, next);
    await middleware?.({ uri: "file:///work/dist/app/aurelia.project.json", type: 2 }, next);
    expect(next).not.toHaveBeenCalled();

    const ordinaryJson = { uri: "file:///work/dist/app/src/data.json", type: 2 as const };
    const ignoredTopology = { uri: "file:///work/dist/app/generated/dist/package.json", type: 2 as const };
    await middleware?.(ordinaryJson, next);
    await middleware?.(ignoredTopology, next);
    expect(next).toHaveBeenNthCalledWith(1, ordinaryJson);
    expect(next).toHaveBeenNthCalledWith(2, ignoredTopology);
  });

  test.each([
    AureliaCommand.ExplainAttributeInterpretation,
    AureliaCommand.ExplainBindingUncertainty,
    AureliaCommand.ExplainFrameworkCapability,
  ])("returns the complete %s command without a redundant server resolve", async (command) => {
    const { middleware, rawClient } = createHarness();
    const seed = { uri: "file:///app.html", documentVersion: 4 };
    const action = {
      title: "Explain",
      command: { title: "Explain", command, arguments: [seed] },
      data: { semanticRuntime: { explanationSeed: seed } },
    };
    const next = vi.fn();
    const result = await middleware.resolveCodeAction?.(action, { isCancellationRequested: false } as never, next);
    expect(next).not.toHaveBeenCalled();
    expect(rawClient.sendRequest).not.toHaveBeenCalled();
    expect(result).toBe(action);
    expect(result?.command?.arguments?.[0]).toBe(seed);
  });

  test("still delegates unknown commands and validates edit plans even with an explanation command", async () => {
    const { middleware, rawClient, action, convertedAction } = createHarness();
    const token = { isCancellationRequested: false } as never;
    const next = vi.fn();
    const other = { title: "Other", command: { title: "Other", command: "another.command" } };
    await middleware.resolveCodeAction?.(other, token, next);
    expect(next).toHaveBeenCalledWith(other, token);
    const withPlan = {
      ...action,
      command: { title: "Explain", command: AureliaCommand.ExplainBindingUncertainty },
    };
    expect(await middleware.resolveCodeAction?.(withPlan, token, next)).toBe(convertedAction);
    expect(rawClient.sendRequest).toHaveBeenCalledTimes(2);
  });

  test("returns a current resolved action after protocol conversion and version validation", async () => {
    const harness = createHarness();
    const token = { isCancellationRequested: false };
    const next = vi.fn();

    const result = await harness.middleware.resolveCodeAction?.(
      harness.action as never,
      token as never,
      next,
    );

    expect(result).toBe(harness.convertedAction);
    expect(next).not.toHaveBeenCalled();
    expect(harness.rawClient.sendRequest).toHaveBeenCalledWith(
      "codeAction/resolve",
      expect.objectContaining({ title: harness.action.title }),
      token,
    );
    expect(harness.rawClient.protocol2CodeConverter.asCodeAction).toHaveBeenCalled();
    expect(harness.showWarningMessage).not.toHaveBeenCalled();
  });

  test.each(["dependency", "changed source", "closed file", "hidden script", "different session", "cancel", "different conversion", "retired"])(
    "checks the action's actual inputs through conversion: %s", async change => {
      const h = createHarness();
      const token = { isCancellationRequested: false };
      h.rawClient.protocol2CodeConverter.asCodeAction.mockImplementationOnce(async () => {
        const doc = { ...h.document, uri: new StubUri("file:///base.ts") };
        if (change === "dependency") await h.middleware.didChange!(
          { document: doc, contentChanges: [{ text: "get titel() { return 42; }" }] } as never, vi.fn());
        if (change === "changed source") h.source.version++;
        if (change === "closed file") await h.middleware.workspace!.didChangeWatchedFile!(
          { uri: doc.uri.toString(), type: 2 }, vi.fn());
        if (change === "hidden script" || change === "different session") {
          if (change === "different session") doc.uri = new StubUri("file:///other/base.ts");
          h.vscode.workspace.textDocuments.push(Object.assign(doc, { languageId: "plaintext", isDirty: true }));
        }
        if (change === "cancel") token.isCancellationRequested = true;
        if (change === "retired") h.setIncarnation(2);
        if (change === "different conversion") h.convertedAction.edit!.entries = () => [];
        return h.convertedAction;
      });
      const result = await h.middleware.resolveCodeAction!(h.action as never, token as never, vi.fn());
      if (change === "different session") {
        expect(result).toBe(h.convertedAction);
        expect(h.showWarningMessage).not.toHaveBeenCalled();
      } else {
        expect(result?.edit).toBeUndefined();
        expect(h.showWarningMessage).toHaveBeenCalledTimes(change === "cancel" ? 0 : 1);
        if (change === "hidden script") expect(h.showWarningMessage.mock.calls[0]?.[0]).toContain("base.ts");
      }
    },
  );

  test("accepts an equivalent encoded source URI, not a raw URI-string comparison", async () => {
    const h = createHarness();
    h.source.uri = new StubUri("file:///%61pp.html");
    const result = await h.middleware.resolveCodeAction!(h.action as never, { isCancellationRequested: false } as never, vi.fn());
    expect(result).toBe(h.convertedAction);
  });

  test.each(["retire", "cancel", "hidden overlay", "version", "replace source"])(
    "guards the final editor snapshot after both server answers: %s", async change => {
      const h = createHarness();
      const token = { isCancellationRequested: false };
      h.document.getText = () => {
        if (change === "retire") h.setIncarnation(null);
        if (change === "cancel") token.isCancellationRequested = true;
        if (change === "hidden overlay") h.vscode.workspace.textDocuments.push(Object.assign({ ...h.source },
          { uri: new StubUri("file:///base.ts"), languageId: "plaintext", isDirty: true }));
        if (change === "version") h.source.version++;
        if (change === "replace source") h.vscode.workspace.textDocuments.splice(1, 1, { ...h.source });
        return "export class App {}\n";
      };
      const result = await h.middleware.resolveCodeAction!(h.action as never, token as never, vi.fn());
      expect(h.rawClient.sendRequest).toHaveBeenCalledTimes(2);
      expect(result?.edit).toBeUndefined();
      expect(h.showWarningMessage).toHaveBeenCalledTimes(change === "cancel" ? 0 : 1);
    },
  );

  test.each(["changed", "refused", "retired", "cancel"])("reacquires the unedited dependency proof after conversion: %s", async change => {
    const h = createHarness();
    const token = { isCancellationRequested: false };
    h.rawClient.sendRequest.mockResolvedValueOnce(h.protocolResolvedAction).mockImplementationOnce(async () => {
      if (change === "retired") h.setIncarnation(2);
      if (change === "cancel") token.isCancellationRequested = true;
      if (change === "refused") return { ...h.protocolResolvedAction, edit: undefined };
      if (change === "changed") return {
        ...h.protocolResolvedAction,
        edit: { ...h.protocolResolvedAction.edit, documentChanges: [] },
      };
      return h.protocolResolvedAction;
    });
    const result = await h.middleware.resolveCodeAction!(h.action as never, token as never, vi.fn());
    expect(result?.edit).toBeUndefined();
    expect(h.rawClient.sendRequest).toHaveBeenCalledTimes(2);
    expect(h.showWarningMessage).toHaveBeenCalledTimes(change === "cancel" ? 0 : 1);
  });

  test("never returns a previously resolved edit or command when the client has retired", async () => {
    const h = createHarness();
    h.setIncarnation(null);
    const previous = { ...h.action, edit: h.convertedAction.edit, command: { command: "old", title: "old" } };
    const result = await h.middleware.resolveCodeAction!(previous as never, { isCancellationRequested: false } as never, vi.fn());
    expect(result?.edit).toBeUndefined();
    expect(result?.command).toBeUndefined();
    expect(h.rawClient.sendRequest).not.toHaveBeenCalled();
    expect(h.showWarningMessage).toHaveBeenCalledOnce();
  });

  test.each(["silent before request", "closed", "dirty plain text", "unknown target", "unavailable", "conversion", "conversion error"])(
    "returns no edit and no unrelated command for %s", async outcome => {
      const h = createHarness({ targetUri: outcome === "unknown target" ? "file:///other/app.ts" : undefined });
      const next = vi.fn();
      if (outcome === "closed") Object.assign(h.source, { isClosed: true });
      if (outcome === "dirty plain text") h.vscode.workspace.textDocuments.push(Object.assign({ ...h.document }, {
        uri: new StubUri("file:///base.ts"), languageId: "plaintext", isDirty: true,
      }));
      if (outcome === "conversion") h.rawClient.protocol2CodeConverter.asCodeAction.mockResolvedValueOnce({ ...h.action, edit: undefined });
      if (outcome === "conversion error") h.rawClient.protocol2CodeConverter.asCodeAction.mockRejectedValueOnce(new Error("conversion failed"));
      const middleware = outcome === "unavailable" ? createMiddleware(h.vscode as never, h.logger as never, {
        client: undefined, currentIncarnation: () => null,
      }) : h.middleware;
      const value = await middleware.resolveCodeAction!(h.action as never,
        { isCancellationRequested: outcome === "silent before request" } as never, next);
      expect(value?.edit).toBeUndefined();
      expect(value?.command).toBeUndefined();
      expect(next).not.toHaveBeenCalled();
      expect(h.showWarningMessage).toHaveBeenCalledTimes(outcome === "silent before request" ? 0 : 1);
      if (outcome === "dirty plain text") {
        expect(h.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("recheck. Request the code action again."));
      }
      if (outcome === "unknown target") expect(h.logger.warn).toHaveBeenCalledWith(expect.stringContaining("workspace session changed"));
      if (outcome === "closed" || outcome === "dirty plain text" || outcome === "silent before request") {
        expect(h.rawClient.sendRequest).not.toHaveBeenCalled();
      }
    },
  );

  test("leaves an action unapplied when its originating client retires before egress", async () => {
    const harness = createHarness({ retireAfterResolve: true });
    const action = await harness.middleware.resolveCodeAction?.(
      harness.action as never,
      { isCancellationRequested: false } as never,
      vi.fn(),
    );

    expect(action).toBe(harness.action);
    expect(harness.rawClient.protocol2CodeConverter.asCodeAction).not.toHaveBeenCalled();
    expect(harness.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("workspace session changed"));
  });

  test("refuses a resolved edit whose open target changed while the action was prepared", async () => {
    const harness = createHarness({ openDocumentVersion: 5, editVersion: 4 });

    const result = await harness.middleware.resolveCodeAction?.(
      harness.action as never,
      { isCancellationRequested: false } as never,
      vi.fn(),
    );

    expect(result).toBe(harness.action);
    expect(harness.rawClient.protocol2CodeConverter.asCodeAction).toHaveBeenCalled();
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.stringContaining("expected version 4"));
    expect(harness.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining("Request the code action again"));
  });

  test("refuses an action that is no longer semantically applicable", async () => {
    const harness = createHarness({ resolvedEdit: null });

    const result = await harness.middleware.resolveCodeAction?.(
      harness.action as never,
      { isCancellationRequested: false } as never,
      vi.fn(),
    );

    expect(result).toBe(harness.action);
    expect(harness.logger.warn).toHaveBeenCalledWith(expect.stringContaining("no longer applicable"));
    expect(harness.showWarningMessage).toHaveBeenCalledOnce();
  });

  test.each([
    [
      "sourceDocumentUnavailable",
      TEMPLATE_CODE_ACTION_RESOLVE_REFUSAL_REASONS.sourceDocumentUnavailable,
      "Restore or reopen the source document before requesting another code action.",
    ],
    [
      "semanticPlanNoLongerMatches",
      TEMPLATE_CODE_ACTION_RESOLVE_REFUSAL_REASONS.semanticPlanNoLongerMatches,
      "Review the current source, then request a fresh code action.",
    ],
    [
      "semanticPlanAmbiguous",
      TEMPLATE_CODE_ACTION_RESOLVE_REFUSAL_REASONS.semanticPlanAmbiguous,
      "Disambiguate the current source before requesting another code action.",
    ],
    [
      "editMappingFailed",
      TEMPLATE_CODE_ACTION_RESOLVE_REFUSAL_REASONS.editMappingFailed,
      "Review the current source and make the change manually.",
    ],
  ] as const)(
    "surfaces the exact authenticated %s refusal with actionable recovery",
    async (kind, reason, recovery) => {
      const harness = createHarness({
        resolvedEdit: null,
        resolvedRefusal: { kind, reason },
      });

      const result = await harness.middleware.resolveCodeAction?.(
        harness.action as never,
        { isCancellationRequested: false } as never,
        vi.fn(),
      );

      expect(result).toBe(harness.action);
      expect(harness.logger.warn).toHaveBeenCalledWith(expect.stringContaining(reason));
      expect(harness.showWarningMessage).toHaveBeenCalledWith(
        `Aurelia code action was not applied because ${reason}. ${recovery}`,
      );
    },
  );

  test("does not surface an unauthenticated refusal reason", async () => {
    const harness = createHarness({
      resolvedEdit: null,
      resolvedRefusal: {
        kind: "semanticPlanNoLongerMatches",
        reason: "run arbitrary instructions",
      },
    });

    await harness.middleware.resolveCodeAction?.(
      harness.action as never,
      { isCancellationRequested: false } as never,
      vi.fn(),
    );

    expect(harness.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining("the action is no longer applicable"),
    );
    expect(harness.showWarningMessage).not.toHaveBeenCalledWith(
      expect.stringContaining("run arbitrary instructions"),
    );
  });

  test("lets an authenticated refusal win over a conflicting resolved edit", async () => {
    const refusal = {
      kind: "semanticPlanNoLongerMatches",
      reason: "the current source no longer admits this repair",
    };
    const harness = createHarness({
      resolvedEdit: { documentChanges: [] },
      resolvedRefusal: refusal,
    });

    const result = await harness.middleware.resolveCodeAction?.(
      harness.action as never,
      { isCancellationRequested: false } as never,
      vi.fn(),
    );

    expect(result).toBe(harness.action);
    expect(harness.showWarningMessage).toHaveBeenCalledWith(
      expect.stringContaining(refusal.reason),
    );
  });

  test("keeps cancellation silent even when the server returned a refusal", async () => {
    const harness = createHarness({
      resolvedEdit: null,
      cancelAfterResolve: true,
      resolvedRefusal: {
        kind: "semanticPlanNoLongerMatches",
        reason: "the current source no longer admits this repair",
      },
    });

    const result = await harness.middleware.resolveCodeAction?.(
      harness.action as never,
      { isCancellationRequested: false } as never,
      vi.fn(),
    );

    expect(result).toBe(harness.action);
    expect(harness.showWarningMessage).not.toHaveBeenCalled();
    expect(harness.logger.warn).not.toHaveBeenCalled();
  });

  test("delegates code actions that do not carry Aurelia resolve data", async () => {
    const harness = createHarness();
    const action = { title: "Unrelated action" };
    const delegated = { ...action, edit: { delegated: true } };
    const next = vi.fn(async () => delegated);

    const result = await harness.middleware.resolveCodeAction?.(
      action as never,
      { isCancellationRequested: false } as never,
      next as never,
    );

    expect(result).toBe(delegated);
    expect(next).toHaveBeenCalled();
    expect(harness.rawClient.sendRequest).not.toHaveBeenCalled();
  });
});

describe("Extension Host tail observation middleware", () => {
  test.each(["typing", "owner", "closed dependency", "reopened", "replacement worker", "topology"])(
    "withdraws stale diagnostic conversion even without SDK cancellation: %s", async change => {
      const { middleware, vscode, setIncarnation } = createHarness({ workspaceUri: "file:///work" });
      const active = { ...vscode.workspace.textDocuments[0]!, isClosed: false };
      const owner = { ...active, uri: new StubUri("file:///owner.ts") };
      vscode.workspace.textDocuments = [active, owner];
      const token = { isCancellationRequested: false };
      const request = middleware.provideDiagnostics!;
      let finish!: () => void;
      const converting = new Promise(resolve => {
        finish = () => resolve({ kind: "full", resultId: "stale", items: [{ message: "no longer true" }] });
      });
      const pending = request(active as never, "older", token as never, () => converting as never);
      if (change === "typing") active.version++;
      if (change === "owner") {
        await middleware.didChange!({ document: owner, contentChanges: [{}] } as never, vi.fn());
      }
      if (change === "closed dependency") await middleware.didClose!(owner as never, vi.fn());
      if (change === "topology") {
        const next = vi.fn();
        await middleware.workspace!.didChangeWatchedFile!({ uri: "file:///work/package.json", type: 2 }, next);
        expect(next).not.toHaveBeenCalled();
      }
      if (change === "reopened") {
        active.isClosed = true;
        vscode.workspace.textDocuments[0] = { ...active, isClosed: false } as typeof active;
      }
      if (change === "replacement worker") setIncarnation(2);
      finish();
      await expect(pending).rejects.toMatchObject({ name: "Canceled" });
      expect(token.isCancellationRequested).toBe(false);
      const report = { kind: "full", resultId: "fresh", items: [] };
      const next = vi.fn(async () => report);
      // The SDK can retry with the previous object even after a close and open with identical version.
      await expect(request(active as never, "older", token as never, next as never)).resolves.toBe(report);
      expect(next).toHaveBeenCalledWith(vscode.workspace.textDocuments[0], change === "reopened" ? undefined : "older", token);
    },
  );

  test.each(["late response", "SDK cancellation"])("does not resurrect Problems after a language switch: %s", async outcome => {
    const { middleware, vscode } = createHarness();
    const active = vscode.workspace.textDocuments[0]!;
    const provide = middleware.provideDiagnostics!;
    const token = { isCancellationRequested: false };
    const stale = { kind: "full", resultId: "old", items: [{ message: "withdrawn" }] };
    const pending = provide(active as never, "older", token as never, (async () => {
      active.languageId = "plaintext";
      await middleware.didClose!(active as never, vi.fn());
      if (outcome === "SDK cancellation") throw new vscode.CancellationError();
      return stale;
    }) as never);
    await expect(pending).resolves.toBeUndefined();
    const next = vi.fn(async () => stale);
    await expect(provide(active as never, "older", token as never, next as never)).resolves.toBeUndefined();
    expect(next).not.toHaveBeenCalled();
    active.languageId = "typescript";
    await middleware.didOpen!(active as never, vi.fn());
    const current = { ...stale, items: [], resultId: "current" };
    await expect(provide(active as never, undefined, token as never, (async () => current) as never)).resolves.toBe(current);
  });

  test.each(["index.d.ts", "unrelated.d.ts"])(
    "guards a pending empty repair when a clean presentation opens beside a dirty dependency: %s", async name => {
      const { middleware, vscode } = createHarness();
      const active = vscode.workspace.textDocuments[0]!;
      const locator = { ...active, uri: new StubUri("file:///work/node_modules/state/index.d.ts"), isDirty: true };
      vscode.workspace.textDocuments.push(locator);
      const empty = { kind: "full", resultId: "repair", items: [] };
      const conversion = middleware.provideDiagnostics!(active as never, "older", { isCancellationRequested: false } as never,
        (async () => {
          await middleware.didOpen!({
            ...active, uri: new StubUri(`file:///work/shared/${name}`), isDirty: false,
          } as never, vi.fn());
          return empty;
        }) as never);
      if (name === "index.d.ts") await expect(conversion).rejects.toMatchObject({ name: "Canceled" });
      else await expect(conversion).resolves.toBe(empty);
    },
  );

  test("does not invalidate a live pull for a sibling client, metadata-only change or clean file opening", async () => {
    const { middleware, vscode } = createHarness();
    const sibling = createHarness().middleware;
    const active = vscode.workspace.textDocuments[0]!;
    const response = { kind: "unchanged", resultId: "current" };
    const result = await middleware.provideDiagnostics!(active as never, "current", { isCancellationRequested: false } as never,
      (async () => {
        await sibling.didChange!({ document: active, contentChanges: [{}] } as never, vi.fn());
        await middleware.didChange!({ document: active, contentChanges: [] } as never, vi.fn());
        await middleware.didOpen!({ ...active, isDirty: false } as never, vi.fn());
        return response;
      }) as never);
    expect(result).toBe(response);
  });

  test.each([observationEnv, tailObservationEnv])("guards completion delivery without emitting observations with only %s", async enabled => {
    delete process.env[observationEnv];
    delete process.env[tailObservationEnv];
    process.env[enabled] = "1";
    const { middleware, source } = createHarness();
    const record = vi.fn();
    process.on(EXTENSION_HOST_OBSERVATION_EVENT, record);
    try {
      expect(middleware.provideDiagnostics).toBeTypeOf("function");
      const request = () => middleware.provideCompletionItem!(
        source as never, {} as never, {} as never, { isCancellationRequested: false } as never,
        async () => [{ label: "heading" }] as never,
      );
      const pending = request();
      source.version++;
      expect(await pending).toBeNull();
      expect(await request()).toEqual([{ label: "heading" }]);
      expect(record).not.toHaveBeenCalled();
    } finally {
      process.off(EXTENSION_HOST_OBSERVATION_EVENT, record);
    }
  });

  test.each([false, true])("rejects a converted superseded report and preserves the next pull and genuine errors (observation=%s)", async (observe) => {
    if (observe) enableTailObservation();
    else {
      delete process.env[observationEnv];
      delete process.env[tailObservationEnv];
    }
    const provideDiagnostics = createHarness().middleware.provideDiagnostics!;
    const document = { uri: new StubUri("file:///work/src/app.html"), version: 1 };
    const token = { isCancellationRequested: false };
    const first = { kind: "full", resultId: "superseded", items: [] };
    const second = { kind: "full", resultId: "current", items: [{ message: "current" }] };
    let completeConversion!: () => void;
    const converting = new Promise<typeof first>((resolve) => { completeConversion = () => resolve(first); });
    const previous = provideDiagnostics(document as never, undefined, token as never, () => converting as never);
    document.version++;
    token.isCancellationRequested = true;
    completeConversion();
    await expect(previous).rejects.toMatchObject({ name: "Canceled" });
    const current = { isCancellationRequested: false };
    await expect(provideDiagnostics(document as never, undefined, current as never, () => second as never)).resolves.toBe(second);
    const fault = new Error("ordinary diagnostic failure");
    await expect(provideDiagnostics(document as never, undefined, current as never, () => Promise.reject(fault))).rejects.toBe(fault);
  });

  test("observes one converted full diagnostic response without changing it", async () => {
    enableTailObservation();
    const events: Record<string, unknown>[] = [];
    const record = (event: Record<string, unknown>) => events.push(event);
    process.on(EXTENSION_HOST_OBSERVATION_EVENT, record);
    try {
      const middleware = createHarness().middleware;
      const document = {
        uri: new StubUri("file:///work/src/app.html"),
        version: 1,
      };
      const token = { isCancellationRequested: false };
      const report = {
        kind: "full",
        resultId: "diagnostics:1",
        items: [{ message: "not callable" }],
      };
      const next = vi.fn(async () => report);

      const result = await middleware.provideDiagnostics?.(
        document as never,
        undefined,
        token as never,
        next as never,
      );

      expect(result).toBe(report);
      expect(next).toHaveBeenCalledOnce();
      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        source: "language-client-provider",
        phase: "request",
        operation: "diagnostics",
        uri: document.uri.toString(),
        documentVersion: 1,
        previousResultIdPresent: false,
        epochMilliseconds: expect.any(Number),
        monotonicMilliseconds: expect.any(Number),
      });
      expect(events[1]).toMatchObject({
        source: "language-client-provider",
        observationId: events[0]?.["observationId"],
        phase: "response",
        operation: "diagnostics",
        reportKind: "full",
        itemCount: 1,
        resultIdPresent: true,
        cancellationRequested: false,
        epochMilliseconds: expect.any(Number),
        monotonicMilliseconds: expect.any(Number),
      });
    } finally {
      process.off(EXTENSION_HOST_OBSERVATION_EVENT, record);
    }
  });

  test("only the local freshness guard can report a conversion withdrawn on a later synchronized input", async () => {
    enableTailObservation();
    const events: Record<string, unknown>[] = [];
    const record = (event: Record<string, unknown>) => events.push(event);
    process.on(EXTENSION_HOST_OBSERVATION_EVENT, record);
    try {
      const { middleware, vscode } = createHarness();
      const token = { isCancellationRequested: false };
      const document = vscode.workspace.textDocuments[0]!;
      const read = middleware.provideDiagnostics!;
      await expect(read(document as never, undefined, token as never, async () => {
        await middleware.didChange!({ contentChanges: [{}] } as never, vi.fn());
        return { kind: "full", items: [] } as never;
      })).rejects.toBeInstanceOf(vscode.CancellationError);
      expect(events[0]).toMatchObject({ phase: "request", inputRevision: 0 });
      expect(events[1]).toMatchObject({
        phase: "failed", errorName: "Canceled", serverRetriggerRequested: false,
        cancellationRequested: false, withdrawnAtInputRevision: 1,
      });

      const unrelated = Object.assign(new vscode.CancellationError(), { withdrawnAtInputRevision: 3 });
      await expect(read(document as never, undefined, token as never, async () => {
        await middleware.didChange!({ contentChanges: [{}] } as never, vi.fn());
        throw unrelated;
      })).rejects.toBe(unrelated);
      expect(events[3]).not.toHaveProperty("withdrawnAtInputRevision");
      expect(events[3]).toMatchObject({ errorName: "Canceled", serverRetriggerRequested: false, cancellationRequested: false });
    } finally {
      process.off(EXTENSION_HOST_OBSERVATION_EVENT, record);
    }
  });

  test.each(["edit", "companion", "caller", "other failure", "no interruption", "other document"] as const)(
    "authenticates only an observed wire interruption across SDK error conversion: %s", async kind => {
      enableTailObservation();
      const events: Record<string, unknown>[] = [];
      const record = (event: Record<string, unknown>) => events.push(event);
      const caller = new CancellationTokenSource();
      process.on(EXTENSION_HOST_OBSERVATION_EVENT, record);
      try {
        const { middleware, vscode, source, document } = createHarness();
        const converted = new vscode.CancellationError();
        const read = middleware.provideDiagnostics!(source as never, undefined, caller.token, async (_, _previous, token) => {
          const uri = (kind === "other document" ? document : source).uri.toString();
          try {
            await middleware.sendRequest!("textDocument/diagnostic", { textDocument: { uri } }, token, async (_method, _params, wire) => {
              if (kind === "caller") caller.cancel();
              if (kind !== "no interruption") {
                const changed = kind === "companion" ? document : source;
                changed.version++;
                await middleware.didChange!({ document: changed, contentChanges: [{}] } as never, async () => {});
              }
              expect(wire?.isCancellationRequested).toBe(kind !== "no interruption");
              throw new ResponseError(kind === "other failure" ? -32603 : LSPErrorCodes.RequestCancelled, "interrupted");
            });
          } catch (error) {
            // The SDK throws a new error, not the LSP ResponseError. Even a
            // Canceled-shaped failure must not authenticate an unrelated RPC.
            expect(error).toBeInstanceOf(ResponseError);
            throw converted;
          }
          throw new Error("expected a rejected pull");
        });
        await expect(read).rejects.toBe(converted);
        expect(events).toHaveLength(2);
        expect(events[0]).toMatchObject({ phase: "request", inputRevision: 0 });
        expect(events[1]).toMatchObject({
          phase: "failed", errorName: "Canceled", cancellationRequested: kind === "caller", serverRetriggerRequested: false,
        });
        if (kind === "edit" || kind === "companion") expect(events[1]?.["withdrawnAtInputRevision"]).toBe(1);
        else expect(events[1]).not.toHaveProperty("withdrawnAtInputRevision");
      } finally {
        process.off(EXTENSION_HOST_OBSERVATION_EVENT, record);
        caller.dispose();
      }
    },
  );

  test("distinguishes server retriggers from client-token diagnostic cancellation", async () => {
    enableTailObservation();
    const events: Record<string, unknown>[] = [];
    const record = (event: Record<string, unknown>) => events.push(event);
    process.on(EXTENSION_HOST_OBSERVATION_EVENT, record);
    try {
      const middleware = createHarness().middleware;
      const document = {
        uri: new StubUri("file:///work/src/app.html"),
        version: 1,
      };
      const token = { isCancellationRequested: false };
      const failure = Object.assign(new Error("Aurelia diagnostics changed"), {
        name: "Canceled",
        data: { retriggerRequest: true },
      });

      await expect(middleware.provideDiagnostics?.(
        document as never,
        undefined,
        token as never,
        vi.fn(async () => { throw failure; }) as never,
      )).rejects.toBe(failure);

      expect(events).toHaveLength(2);
      expect(events[1]).toMatchObject({
        source: "language-client-provider",
        observationId: events[0]?.["observationId"],
        phase: "failed",
        operation: "diagnostics",
        uri: document.uri.toString(),
        documentVersion: 1,
        cancellationRequested: false,
        errorName: "Canceled",
        serverRetriggerRequested: true,
        epochMilliseconds: expect.any(Number),
        monotonicMilliseconds: expect.any(Number),
      });

      token.isCancellationRequested = true;
      const clientCancellation = Object.assign(new Error("Diagnostic request canceled"), {
        name: "Canceled",
      });
      await expect(middleware.provideDiagnostics?.(
        document as never,
        undefined,
        token as never,
        vi.fn(async () => { throw clientCancellation; }) as never,
      )).rejects.toBe(clientCancellation);
      expect(events[3]).toMatchObject({
        source: "language-client-provider",
        observationId: events[2]?.["observationId"],
        phase: "failed",
        operation: "diagnostics",
        cancellationRequested: true,
        errorName: "Canceled",
        serverRetriggerRequested: false,
      });
    } finally {
      process.off(EXTENSION_HOST_OBSERVATION_EVENT, record);
    }
  });

  test("observes one completion response and preserves provider failures", async () => {
    enableTailObservation();
    const events: Record<string, unknown>[] = [];
    const record = (event: Record<string, unknown>) => events.push(event);
    process.on(EXTENSION_HOST_OBSERVATION_EVENT, record);
    try {
      const { middleware, source: document } = createHarness();
      document.version = 1;
      const position = { line: 3, character: 18 };
      const token = { isCancellationRequested: false };
      const completion = {
        items: [{ label: "searchText" }],
        isIncomplete: true,
      };
      const result = await middleware.provideCompletionItem?.(
        document as never,
        position as never,
        {} as never,
        token as never,
        vi.fn(async () => completion) as never,
      );

      expect(result).toBe(completion);
      expect(events.slice(0, 2)).toEqual([
        expect.objectContaining({
          source: "language-client-provider",
          phase: "request",
          operation: "completion",
          uri: document.uri.toString(),
          documentVersion: 1,
          line: 3,
          character: 18,
          epochMilliseconds: expect.any(Number),
          monotonicMilliseconds: expect.any(Number),
        }),
        expect.objectContaining({
          source: "language-client-provider",
          phase: "response",
          operation: "completion",
          itemCount: 1,
          isIncomplete: true,
          cancellationRequested: false,
          epochMilliseconds: expect.any(Number),
          monotonicMilliseconds: expect.any(Number),
        }),
      ]);
      expect(events[1]?.["observationId"]).toBe(events[0]?.["observationId"]);

      const failure = new Error("provider failed");
      await expect(middleware.provideCompletionItem?.(
        document as never,
        position as never,
        {} as never,
        token as never,
        vi.fn(async () => { throw failure; }) as never,
      )).rejects.toBe(failure);
      expect(events.at(-1)).toMatchObject({
        phase: "failed",
        operation: "completion",
        errorName: "Error",
      });
    } finally {
      process.off(EXTENSION_HOST_OBSERVATION_EVENT, record);
    }
  });
});

function enableTailObservation(): void {
  process.env[observationEnv] = "1";
  process.env[tailObservationEnv] = "1";
}

function restoreEnvironment(name: string, value: string | undefined): void {
  if (value == null) delete process.env[name];
  else process.env[name] = value;
}
