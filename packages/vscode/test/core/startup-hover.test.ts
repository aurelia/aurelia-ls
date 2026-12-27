import { expect, test, vi } from "vitest";
import { CancellationTokenSource } from "vscode-languageserver-protocol";
import { createMiddleware } from "../../out/client-middleware.js";
import { registerStartupHover, retireStartupHover, startupHoverRegistration } from "../../out/core/startup-hover.js";
import { createVscodeApi } from "../helpers/vscode-stub.js";

const uri = "file:///west/src/app.html";
const selector = [{ scheme: "file", language: "html", pattern: { baseUri: "file:///west", pattern: "**/*" } }];

function fixture() {
  const { vscode, recorded } = createVscodeApi({
    openDocuments: [{ uri, languageId: "html", text: "<page/>" }],
  });
  const document = Object.assign(vscode.workspace.textDocuments[0]!, { version: 1, isClosed: false });
  const client = { clientOptions: { documentSelector: selector } };
  const feature = {
    registrationType: { method: "textDocument/hover" },
    getProvider: vi.fn(), getState: vi.fn(),
    register: vi.fn(), unregister: vi.fn(), clear: vi.fn(), initialize: vi.fn(),
    fillClientCapabilities: vi.fn(),
  };
  const wrapped = registerStartupHover(client as never, feature as never);
  let release!: (accepted: boolean) => void;
  const ready = new Promise<boolean>(resolve => { release = resolve; });
  let published = false;
  const startup = vi.fn(() => ready);
  const middleware = createMiddleware(vscode as never, {} as never, {
    client, startingHover: startup, currentIncarnation: () => published ? 1 : null,
  } as never);
  const deliver = vi.fn(async () => ({ contents: "current" }));
  const hover = (token = new CancellationTokenSource()) =>
    middleware.provideHover!(document as never, {} as never, token.token, deliver as never);
  function initialize() {
    const params = Object.freeze({});
    wrapped.fillInitializeParams!(params as never);
    return params;
  }
  function publish(accepted = true) {
    published = accepted;
    release(accepted);
  }
  return { document, client, feature, wrapped, startup, initialize, publish, hover, deliver, recorded };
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
  expect(startupHoverRegistration(h.client)).toBeUndefined();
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
      retireStartupHover(h.client);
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
    expect(startupHoverRegistration(h.client)?.pending.size ?? 0).toBe(0);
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
  expect(startupHoverRegistration(h.client)).toBeUndefined();
  h.wrapped.initialize({ hoverProvider: true }, selector);
  expect(h.feature.initialize).toHaveBeenCalledOnce();
});
