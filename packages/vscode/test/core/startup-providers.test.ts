import type { HoverProvider } from "vscode";
import { reserveActivationHover } from "../../out/core/queued-hover.js";
import { expect, test, vi } from "vitest";
import { CancellationTokenSource } from "vscode-languageserver-protocol";
import { createMiddleware } from "../../out/client-middleware.js";
import { registerStartupProvider, retireStartupProviders, startupRegistration } from "../../out/core/startup-providers.js";
import { createVscodeApi } from "../helpers/vscode-stub.js";

const uri = "file:///west/src/app.html";
const selector = [{ scheme: "file", language: "html", pattern: { baseUri: "file:///west", pattern: "**/*" } }];
const completions = "textDocument/completion";
const completionProvider = { triggerCharacters: ["<", " ", ".", ":", "@", "$", "{"] };

function fixture(method = "textDocument/hover", editorInterest?: CancellationTokenSource) {
  const { vscode, recorded } = createVscodeApi({
    openDocuments: [{ uri, languageId: "html", text: "<page/>" }],
  });
  const document = Object.assign(vscode.workspace.textDocuments[0]!, { version: 1, isClosed: false });
  Object.assign(vscode, { CompletionTriggerKind: { Invoke: 0 } });
  const client = { clientOptions: { documentSelector: selector } };
  const feature = {
    registrationType: { method },
    getProvider: vi.fn(), getState: vi.fn(),
    register: vi.fn(), unregister: vi.fn(), clear: vi.fn(), initialize: vi.fn(),
    fillClientCapabilities: vi.fn(),
  };
  const wrapped = registerStartupProvider(client as never, feature as never);
  let release!: (accepted: boolean) => void;
  const ready = new Promise<boolean>(resolve => { release = resolve; });
  let published = false;
  const startup = vi.fn(() => ready);
  const middleware = createMiddleware(vscode as never, {} as never, {
    client, startingProvider: startup, currentIncarnation: () => published ? 1 : null,
    editorInterest: () => editorInterest?.token,
  } as never);
  const deliver = vi.fn(async () => ({ contents: "current" }));
  const hover = (token = new CancellationTokenSource()) =>
    middleware.provideHover!(document as never, {} as never, token.token, deliver as never);
  const items = [{ label: "destination" }];
  const complete = (prefix: string, token = new CancellationTokenSource()) => {
    Object.assign(document, { lineCount: 1, lineAt: () => ({ text: prefix + "destination}" }) });
    return middleware.provideCompletionItem!(document as never, { line: 0, character: prefix.length } as never,
      { triggerKind: 1, triggerCharacter: "." }, token.token, async () => items);
  };
  function initialize() {
    const params = Object.freeze({});
    wrapped.fillInitializeParams!(params as never);
    return params;
  }
  function publish(accepted = true) {
    published = accepted;
    release(accepted);
  }
  return { document, client, feature, wrapped, startup, initialize, publish, hover, deliver, recorded, complete, items,
    middleware, vscode };
}

test("the built-in selector and provider are installed once and survive ordinary confirmation", async () => {
  const h = fixture();
  expect(h.initialize()).toEqual({});
  expect(h.feature.register).toHaveBeenCalledOnce();
  expect(h.feature.register.mock.calls[0]![0].registerOptions.documentSelector).toBe(selector);
  const pending = h.hover();
  const capabilities = Object.freeze({ hoverProvider: true });
  h.wrapped.initialize(capabilities, selector);
  expect(h.feature.initialize).not.toHaveBeenCalled();
  expect(h.deliver).not.toHaveBeenCalled();
  h.publish();
  expect(await pending).toEqual({ contents: "current" });
  expect(h.deliver).toHaveBeenCalledOnce();
  expect(await h.hover()).toEqual({ contents: "current" });
  expect(h.startup).toHaveBeenCalledOnce();
  expect(h.deliver).toHaveBeenCalledTimes(2);
  h.wrapped.clear();
  expect(h.feature.unregister).toHaveBeenCalledOnce();
  expect(startupRegistration(h.client, "textDocument/hover")).toBeUndefined();
  // An ordinary restart no longer has the initial admission promise.
  h.initialize();
  h.wrapped.initialize(capabilities, selector);
  expect(h.feature.register).toHaveBeenCalledOnce();
  expect(h.feature.initialize).toHaveBeenCalledExactlyOnceWith(capabilities, selector);
});

test.each(["cancel", "same-object", "change", "retire", "clear", "unsupported", "different", "reject"] as const)(
  "withdraws the original hover on %s without waiting for publication", async mode => {
    const h = fixture(), source = new CancellationTokenSource();
    h.initialize();
    const pending = h.hover(source);
    if (mode === "cancel") source.cancel();
    if (mode === "same-object") {
      h.recorded.fireDocumentClosed(h.document);
      h.recorded.fireDocumentOpened(h.document);
    }
    if (mode === "change") h.recorded.fireDocumentChanged(h.document);
    if (mode === "clear") h.wrapped.clear();
    if (mode === "retire") {
      retireStartupProviders(h.client);
      h.wrapped.initialize({ hoverProvider: true }, selector);
      expect(h.feature.initialize).not.toHaveBeenCalled();
    }
    if (mode === "unsupported" || mode === "different") {
      const actual = { hoverProvider: mode === "different" ? { workDoneProgress: true } : false };
      h.wrapped.initialize(actual, selector);
      expect(h.feature.unregister.mock.invocationCallOrder[0]).toBeLessThan(h.feature.initialize.mock.invocationCallOrder[0]!);
      expect(h.feature.initialize).toHaveBeenCalledWith(actual, selector);
    }
    if (mode === "reject") h.publish(false);
    expect(await pending).toBeNull();
    expect(h.deliver).not.toHaveBeenCalled();
    expect(startupRegistration(h.client, "textDocument/hover")?.pending.size ?? 0).toBe(0);
    h.wrapped.clear();
    expect(h.feature.unregister).toHaveBeenCalledOnce();
    source.dispose();
  },
);

test("a request for a script or excluded candidate can't delay an independent provider", async () => {
  const h = fixture();
  h.initialize();
  h.document.languageId = "typescript";
  expect(await h.hover()).toBeNull();
  expect(h.startup).not.toHaveBeenCalled();
  h.document.languageId = "html";
  h.startup.mockReturnValueOnce(undefined);
  expect(await h.hover()).toBeNull();
  expect(h.deliver).not.toHaveBeenCalled();
  h.wrapped.clear();
});

test("a failed early registration still allows the SDK to initialize normally", () => {
  const h = fixture();
  h.feature.register.mockImplementationOnce(() => { throw new Error("not available yet"); });
  h.initialize();
  expect(startupRegistration(h.client, "textDocument/hover")).toBeUndefined();
  h.wrapped.initialize({ hoverProvider: true }, selector);
  expect(h.feature.initialize).toHaveBeenCalledOnce();
});

test("SDK completion keeps the exact trigger contract but only a template member dot may wait early", async () => {
  const h = fixture(completions);
  h.initialize();
  expect(h.feature.register).toHaveBeenCalledExactlyOnceWith({
    id: expect.any(String), registerOptions: { documentSelector: selector, ...completionProvider },
  });
  for (const prefix of ["<", "<d", "<div ", '<div class="', "div.", "${x} text.", "Title.", "<p>${owner", "<p>${x} <div."]) {
    expect(await h.complete(prefix)).toBeNull();
  }
  h.document.languageId = "typescript";
  expect(await h.complete("${owner.")).toBeNull();
  expect(h.startup).not.toHaveBeenCalled();
  h.document.languageId = "html";
  const answer = h.complete("<p>📦 ${owner.");
  expect(h.startup).toHaveBeenCalledOnce();
  h.wrapped.initialize({ completionProvider }, selector);
  expect(h.feature.initialize).not.toHaveBeenCalled();
  h.publish();
  expect(await answer).toBe(h.items);
  expect(await h.complete("<")).toBe(h.items);
  h.wrapped.clear();
});

test.each(["replacement", "edit", "superseded", "cancelled"] as const)(
  "a first member completion cannot cross %s", async why => {
    const h = fixture(completions), source = new CancellationTokenSource();
    h.recorded.fireActiveTextEditorChanged({ document: h.document });
    h.initialize();
    const pending = h.complete("${owner.", source);
    if (why === "replacement") {
      const actual = { completionProvider: { ...completionProvider, resolveProvider: true } };
      h.wrapped.initialize(actual, selector);
      expect(h.feature.unregister).toHaveBeenCalledOnce();
      expect(h.feature.initialize).toHaveBeenCalledWith(actual, selector);
    } else if (why === "edit") h.recorded.fireDocumentChanged(h.document);
    else if (why === "superseded") {
      h.recorded.fireActiveTextEditorChanged(undefined);
      h.recorded.fireActiveTextEditorChanged({ document: h.document });
    } else source.cancel();
    expect(await pending).toBeNull();
    expect(startupRegistration(h.client, completions)?.pending.size ?? 0).toBe(0);
    h.publish();
    h.wrapped.clear();
    source.dispose();
  },
);

test.each([
  "preview", "again", "later-switch", "dirty", "different", "held", "change", "target", "retired", "cancel",
  "away", "automatic", "inactive", "failed", "empty",
] as const)("invoked completion crossing a declaration preview: %s", async mode => {
  const interest = new CancellationTokenSource(), caller = new CancellationTokenSource();
  const h = fixture(completions, mode === "inactive" ? undefined : interest);
  h.initialize();
  h.wrapped.initialize({ completionProvider }, selector);
  h.publish();
  const owner = {
    ...h.document, uri: h.vscode.Uri.parse("file:///west/src/app.ts"), languageId: "typescript", isDirty: mode === "dirty",
  };
  const send = async () => {};
  const preview = async () => {
    const source = mode === "target" ? h.document : owner;
    if (mode === "target") await h.middleware.didClose!(source as never, send);
    if (mode === "failed") {
      await expect(h.middleware.didOpen!(source as never, async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    } else await h.middleware.didOpen!(source as never, send);
    if (mode === "change") await h.middleware.didChange!({
      document: source, contentChanges: [{ text: "new" }],
    } as never, send);
    if (mode !== "held" && mode !== "target") {
      await h.middleware.didClose!((mode === "different" ? { ...source } : source) as never, send);
    }
  };
  const stale = mode === "empty" ? [] : [{ label: "oldValue" }];
  const fresh = [{ label: "currentValue" }];
  let attempts = 0;
  const read = async () => {
    if (++attempts === 1) {
      await preview();
      if (mode === "cancel") caller.cancel();
      if (mode === "away") interest.cancel();
      if (mode === "retired") retireStartupProviders(h.client);
      return stale;
    }
    if (mode === "again") await preview();
    if (mode === "later-switch") interest.cancel();
    return fresh;
  };
  const answer = await h.middleware.provideCompletionItem!(h.document as never, {} as never,
    { triggerKind: mode === "automatic" ? 1 : 0, triggerCharacter: mode === "automatic" ? "." : undefined }, caller.token, read);
  expect(attempts).toBe(["preview", "again", "later-switch"].includes(mode) ? 2 : 1);
  expect(answer).toBe(mode === "preview" ? fresh : null);
  h.wrapped.clear();
  caller.dispose();
  interest.dispose();
});

function duringActivation(mode = "auto", text = "<page title.bind='title'/>") {
  const h = fixture();
  const west = "file:///west";
  const spy = vi.fn();
  const source = new CancellationTokenSource();
  const configuration = vi.fn(() => ({ get: (name: string) => name === "activationMode" ? mode : undefined }));
  const { vscode, document, recorded, client, middleware, deliver } = h;
  Object.assign(vscode.workspace, {
    workspaceFolders: [{ name: "west", index: 0, uri: vscode.Uri.parse(west) }],
    getConfiguration: configuration,
  });
  document.text = text;
  Object.assign(document, { positionAt: (i: number) => new vscode.Position(0, Math.min(i, text.length)) });
  recorded.fireActiveTextEditorChanged({ document });
  const point = new vscode.Position(0, 3);
  const disposed = vi.fn();
  Object.assign(vscode.languages, {
    registerHoverProvider: (_: unknown, provider: HoverProvider) => {
      spy.mockImplementation(() => provider.provideHover(document as never, point as never, source.token));
      return { dispose: disposed };
    },
  });
  const sdk = vi.fn((doc, position, token) => middleware.provideHover!(doc, position, token, deliver as never));
  Object.assign(client, { getFeature: () => ({ getProvider: () => ({ provideHover: sdk }) }) });
  const reserve = () => reserveActivationHover(vscode as never);
  return { ...h, reserve, source, sdk, disposed, point, west, invoke: spy };
}

test("a focused template gesture crosses registration once and still waits for actual confirmation", async () => {
  const h = duringActivation();
  const opening = h.reserve()!;
  const pending = h.invoke();
  const sibling = fixture();
  opening.attach(sibling.client as never, "file:///east");
  sibling.initialize();
  expect(h.sdk).not.toHaveBeenCalled();
  opening.attach(h.client as never, h.west);
  h.initialize();
  expect(h.disposed).not.toHaveBeenCalled();
  // The host can still select both while a previous call is pending.
  expect(await h.invoke()).toBeUndefined();
  h.wrapped.initialize({ hoverProvider: true }, selector);
  expect(h.deliver).not.toHaveBeenCalled();
  h.publish();
  expect(await pending).toEqual({ contents: "current" });
  expect(h.sdk).toHaveBeenCalledExactlyOnceWith(h.document, h.point, expect.anything());
  expect(h.deliver).toHaveBeenCalledOnce();
  opening.dispose();
  expect(h.disposed).toHaveBeenCalledOnce();
  expect(await h.hover()).toEqual({ contents: "current" });
  expect(h.deliver).toHaveBeenCalledTimes(2);
  h.wrapped.clear();
  sibling.wrapped.clear();
});

test.each(["cancel", "same-buffer", "away", "policy", "topology", "edit", "stop", "expiry"] as const)(
  "a gesture taken before client startup can't survive %s", async mode => {
    const h = duringActivation();
    const opening = h.reserve()!;
    opening.attach(h.client as never, h.west);
    vi.useFakeTimers();
    try {
      const pending = h.invoke();
      switch (mode) {
        case "cancel": h.source.cancel(); break;
        case "same-buffer":
          h.recorded.fireDocumentClosed(h.document);
          h.recorded.fireDocumentOpened(h.document);
          break;
        case "away":
          h.recorded.fireActiveTextEditorChanged(null);
          h.recorded.fireActiveTextEditorChanged({ document: h.document });
          break;
        case "policy": h.recorded.fireConfigurationChanged("aurelia.activationMode"); break;
        case "topology": h.recorded.fireWorkspaceFoldersChanged(); break;
        case "edit": h.recorded.fireDocumentChanged(h.document); break;
        case "stop": opening.dispose(); break;
        case "expiry": await vi.runAllTimersAsync(); break;
      }
      expect(await pending).toBeUndefined();
      h.initialize();
      h.wrapped.initialize({ hoverProvider: true }, selector);
      h.publish();
      expect(h.sdk).not.toHaveBeenCalled();
      expect(h.disposed).toHaveBeenCalledOnce();
      expect(await h.hover()).toEqual({ contents: "current" });
    } finally {
      h.wrapped.clear();
      opening.dispose();
      vi.useRealTimers();
    }
  },
);

test("no wait for disabled folders, plain HTML in Auto, competing owners or alternative servers", () => {
  expect(duringActivation("off").reserve()).toBeUndefined();
  expect(duringActivation("auto", "<p>text</p>").reserve()).toBeUndefined();
  const h = duringActivation();
  h.vscode.workspace.workspaceFolders!.push({ index: 1, name: "src", uri: h.vscode.Uri.parse("file:///west/src") });
  expect(h.reserve()).toBeUndefined();
  vi.stubEnv("AURELIA_LS_SERVER_PATH", "custom");
  try {
    expect(duringActivation().reserve()).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
  }
});
