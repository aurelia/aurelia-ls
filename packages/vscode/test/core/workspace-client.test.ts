import { describe, expect, test, vi } from "vitest";
import type {
  LanguageClient,
  LanguageClientOptions,
  StateChangeEvent,
  vsdiag,
} from "vscode-languageclient/node";
import { LSPErrorCodes } from "vscode-languageserver-protocol";
import {
  AURELIA_LANGUAGE_CLIENT_FORCE_TERMINATE,
  AureliaLanguageClient,
  AureliaSemanticSessionState,
  type LanguageClientFactory,
} from "../../out/client-core.js";
import { LspFacade } from "../../out/core/lsp-facade.js";
import { SupportReportService } from "../../out/support-report.js";
import { EXTENSION_HOST_OBSERVATION_EVENT } from "../../out/extension-host-observation.js";
import {
  createResourceDiscoveryHostControl,
  RESOURCE_DISCOVERY_HOST_CONTROL_EVENT,
  RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA,
  ResourceDiscoveryHostControl,
} from "../../out/resource-discovery-host-control.js";
import {
  AureliaActivationMode,
  isWorkspaceNativeProjectConfigurationUri,
  isWorkspaceProjectManifestUri,
  readWorkspaceActivationAdmission,
} from "../../out/workspace-activation.js";
import type { WorkspaceStatusResponse } from "@aurelia-ls/language-server/protocol";
import type { VscodeApi } from "../../out/vscode-api.js";
import { createTestServices } from "../helpers/test-helpers.js";
import { createVscodeApi, stubExtensionContext } from "../helpers/vscode-stub.js";

type ProjectAnalysisKind = "app-world" | "resource-library-authoring" | "aurelia-package-inspection" | "outside-aurelia";

interface FakeRawClient {
  readonly lifecycle: NonNullable<Parameters<LanguageClientFactory>[4]>;
  readonly raw: LanguageClient;
  readonly workspaceUri: string;
  readonly options: LanguageClientOptions;
  readonly notifications: Map<string, (payload: unknown) => void>;
  readonly start: ReturnType<typeof vi.fn>;
  readonly stop: ReturnType<typeof vi.fn>;
  readonly sendRequest: ReturnType<typeof vi.fn>;
  readonly sendNotification: ReturnType<typeof vi.fn>;
  readonly convertWorkspaceEdit: ReturnType<typeof vi.fn>;
  readonly forceTerminate: ReturnType<typeof vi.fn>;
  emit(method: string, payload: unknown): void;
  transitionState(next: ClientState): void;
}

const CLIENT_STATE = {
  Stopped: 1,
  Running: 2,
  Starting: 3,
} as const;
type ClientState = (typeof CLIENT_STATE)[keyof typeof CLIENT_STATE];

interface ClientHarness {
  readonly clients: FakeRawClient[];
  readonly createClient: ReturnType<typeof vi.fn>;
  readonly statusByWorkspace: Map<string, WorkspaceStatusResponse | null>;
}

interface ClientHarnessOptions {
  readonly workspaceStatus?: (
    workspaceUri: string,
    requestIndex: number,
    clientIndex: number,
  ) => WorkspaceStatusResponse | null | Promise<WorkspaceStatusResponse | null>;
  readonly clientStart?: (workspaceUri: string, clientIndex: number) => void | Promise<void>;
  readonly clientStop?: (workspaceUri: string, clientIndex: number) => void | Promise<void>;
  readonly clientNotification?: (
    workspaceUri: string,
    method: string,
    params: unknown,
    notificationIndex: number,
  ) => void | Promise<void>;
  readonly resourceResponse?: (workspaceUri: string) => unknown | Promise<unknown>;
  readonly templateAvailabilityResponse?: (workspaceUri: string) => unknown | Promise<unknown>;
}

describe("workspace activation admission", () => {
  test("uses dependency keys, open facade imports, and resource-scoped overrides without treating HTML as proof", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [
        { name: "plain", uri: "file:///work/plain" },
        { name: "manifest", uri: "file:///work/manifest" },
        { name: "source", uri: "file:///work/source" },
        { name: "side-effect", uri: "file:///work/side-effect" },
        { name: "configured", uri: "file:///work/configured" },
        { name: "forced", uri: "file:///work/forced" },
        { name: "disabled", uri: "file:///work/disabled" },
      ],
      files: {
        "file:///work/plain/src/view.html": "<template></template>",
        "file:///work/manifest/package.json": JSON.stringify({ devDependencies: { "@aurelia/runtime-html": "latest" } }),
        "file:///work/configured/aurelia.project.json": JSON.stringify({ version: 1 }),
      },
      openDocuments: [{
        uri: "file:///work/source/src/main.ts",
        languageId: "typescript",
        text: 'import { Aurelia } from "aurelia";',
      }, {
        uri: "file:///work/side-effect/src/main.ts",
        languageId: "typescript",
        text: 'import "@aurelia/runtime-html";',
      }],
      workspaceConfiguration: {
        "file:///work/forced": { "aurelia.activationMode": "on" },
        "file:///work/disabled": { "aurelia.activationMode": "off" },
      },
    });
    const folders = vscode.workspace.workspaceFolders ?? [];

    expect(await readWorkspaceActivationAdmission(vscode as unknown as VscodeApi, folders[0] as never)).toBeNull();
    expect((await readWorkspaceActivationAdmission(vscode as unknown as VscodeApi, folders[1] as never))?.evidence)
      .toBe("package-manifest");
    expect((await readWorkspaceActivationAdmission(vscode as unknown as VscodeApi, folders[2] as never))?.evidence)
      .toBe("open-source-document");
    expect((await readWorkspaceActivationAdmission(vscode as unknown as VscodeApi, folders[3] as never))?.evidence)
      .toBe("open-source-document");
    expect((await readWorkspaceActivationAdmission(vscode as unknown as VscodeApi, folders[4] as never))?.evidence)
      .toBe("native-project-configuration");
    expect((await readWorkspaceActivationAdmission(vscode as unknown as VscodeApi, folders[5] as never))?.mode)
      .toBe(AureliaActivationMode.On);
    expect(await readWorkspaceActivationAdmission(vscode as unknown as VscodeApi, folders[6] as never)).toBeNull();
  });

  test("evaluates ignored topology directories relative to the workspace root", () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/dist/app" }],
    });
    const folder = vscode.workspace.workspaceFolders![0]!;

    expect(isWorkspaceProjectManifestUri(folder as never, vscode.Uri.parse("file:///work/dist/app/package.json") as never))
      .toBe(true);
    expect(isWorkspaceNativeProjectConfigurationUri(
      folder as never,
      vscode.Uri.parse("file:///work/dist/app/aurelia.project.json") as never,
    )).toBe(true);
    expect(isWorkspaceProjectManifestUri(
      folder as never,
      vscode.Uri.parse("file:///work/dist/app/generated/dist/package.json") as never,
    )).toBe(false);
    expect(isWorkspaceNativeProjectConfigurationUri(
      folder as never,
      vscode.Uri.parse("file:///work/dist/app/node_modules/pkg/aurelia.project.json") as never,
    )).toBe(false);
  });
});

describe("AureliaLanguageClient workspace ownership", () => {
  test("projects active and restarting session state without exposing workspace identity", async () => {
    const workspaceUri = "file:///work/private-game";
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "private-game", uri: workspaceUri }],
      files: {
        [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const harness = createClientHarness(new Map([[workspaceUri, workspaceStatus("app-world")]]));
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));

    const active = manager.supportState((kind) => `${kind}:pseudonym`);
    expect(active).toMatchObject({
      status: "available",
      lifecycle: { started: true, acceptingRequests: true },
      sessionCount: 1,
      sessions: [{
        workspaceId: "workspace:pseudonym",
        publication: "published",
        availability: "active",
        incarnation: 1,
        clientState: "running",
        recovery: {
          phase: "healthy",
          consecutiveFailureCount: 0,
          automaticRetryScheduled: false,
        },
        status: {
          fingerprintId: "semantic-fingerprint:pseudonym",
          projectAnalysisCounts: [{ analysisKind: "app-world", count: 1 }],
        },
      }],
    });
    expect(JSON.stringify(active)).not.toContain(workspaceUri);
    expect(JSON.stringify(active)).not.toContain("private-game");

    harness.clients[0]!.transitionState(CLIENT_STATE.Stopped);
    const restarting = manager.supportState((kind) => `${kind}:pseudonym`);
    expect(manager.sessions).toEqual([]);
    expect(restarting.sessions).toEqual([
      expect.objectContaining({
        workspaceId: "workspace:pseudonym",
        availability: "restarting",
        incarnation: 2,
        clientState: "stopped",
        recovery: {
          phase: "restarting",
          consecutiveFailureCount: 1,
          automaticRetryScheduled: false,
        },
      }),
    ]);
    await manager.stop();
  });

  test("labels Auto's first positive project in support and still accepts a legacy census", async () => {
    const root = "file:///work/packages";
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "packages", uri: root }],
      files: { [root + "/package.json"]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
    });
    const status = new Map<string, WorkspaceStatusResponse>([[root, {
      ...workspaceStatus("aurelia-package-inspection"),
      projectAnalysisScope: "first-aurelia",
    }]]);
    const harness = createClientHarness(status);
    const manager = createManager(vscode, harness);
    const support = () => manager.supportState(kind => kind).sessions[0]?.status;
    try {
      await manager.start(stubExtensionContext(vscode));
      expect(support()).toMatchObject({
        projectAnalysisScope: "first-aurelia",
        projectAnalysisCounts: [{ analysisKind: "aurelia-package-inspection", count: 1 }],
      });
      status.set(root, { ...workspaceStatus("app-world"), projectAnalysisCounts: [{ analysisKind: "app-world", count: 3 }] });
      await manager.reconcile({ reconfirmExisting: true });
      expect(support()).not.toHaveProperty("projectAnalysisScope");
      expect(support()?.projectAnalysisCounts).toEqual([{ analysisKind: "app-world", count: 3 }]);
      status.set(root, { ...workspaceStatus("outside-aurelia"), projectAnalysisScope: "first-aurelia", projectAnalysisCounts: [] });
      await manager.reconcile({ reconfirmExisting: true });
      expect(manager.sessions).toEqual([]);
    } finally { await manager.stop(); }
  });

  test.each(["initialize", "status"])("coalesces restored scripts while %s is pending and preserves F2 ownership", async phase => {
    vi.useFakeTimers();
    const app = "file:///work/app";
    const plain = "file:///work/plain";
    const off = `${app}/excluded`;
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: app }, { name: "plain", uri: plain }, { name: "off", uri: off }],
      workspaceConfiguration: { [off]: { "aurelia.activationMode": "off" } },
      files: { [`${app}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
    });
    const ready = deferred<void>();
    const harness = createClientHarness(new Map(), {
      clientStart: () => phase === "initialize" ? ready.promise : undefined,
      workspaceStatus: async () => {
        if (phase === "status") await ready.promise;
        return workspaceStatus("app-world");
      },
    });
    const manager = createManager(vscode, harness);
    const trace = () => manager.supportState(kind => kind).admission;
    try {
      const starting = manager.start(stubExtensionContext(vscode));
      expect(manager.semanticSessionStateForUri(`${app}/app.ts`)).toBe(AureliaSemanticSessionState.Transitioning);
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.semanticSessionStateForUri(`${app}/app.html`)).toBe(AureliaSemanticSessionState.Transitioning);
      for (const root of [off, plain, "file:///outside"]) {
        expect(manager.semanticSessionStateForUri(`${root}/app.ts`)).toBe(AureliaSemanticSessionState.Unowned);
      }
      for (const languageId of ["typescript", "javascript", "typescriptreact", "javascriptreact"]) {
        recorded.fireDocumentOpened({
          uri: vscode.Uri.parse(`${app}/${languageId}.ts`), languageId, getText: () => "export const x = 1",
        } as never);
        await vi.advanceTimersByTimeAsync(350);
      }
      expect(trace().current).toMatchObject({
        generation: 1, workspaceId: "workspace", reason: "initial", attempt: 1, elapsedMs: 1_400,
        phase: phase === "status" ? "workspace-status" : "initialize-client", outcome: "pending",
      });
      expect(JSON.stringify(trace())).not.toContain("file:");
      expect(manager.sessions).toEqual([]);
      expect(harness.clients).toHaveLength(1);
      expect(harness.clients[0]!.stop).not.toHaveBeenCalled();
      ready.resolve(undefined);
      await starting;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(manager.clientForUri(`${app}/app.ts`)).toBe(harness.clients[0]!.raw);
      expect(manager.semanticSessionStateForUri(`${app}/app.ts`)).toBe(AureliaSemanticSessionState.Active);
      expect(harness.clients[0]!.sendRequest).toHaveBeenCalledOnce();
      expect(trace().current).toBeNull();
      expect(trace().recent.at(-1)).toMatchObject({ outcome: "confirmed", phase: "workspace-status" });
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test("does not lose an open in a source-only sibling whose preflight already completed", async () => {
    vi.useFakeTimers();
    const { vscode, recorded } = twoWorkspaceApi();
    recorded.deleteFile("file:///work/b/package.json");
    const gate = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_uri, i) => i === 0 ? gate.promise : workspaceStatus("app-world"),
    });
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(0);
      const document = {
        languageId: "javascript", uri: vscode.Uri.parse("file:///work/b/main.js"), getText: () => 'import "aurelia";',
      };
      recorded.fireDocumentOpened(document as never);
      recorded.fireDocumentOpened({ ...document, uri: vscode.Uri.parse("file:///outside/extra.js") } as never);
      expect(manager.semanticSessionStateForUri(document.uri.toString())).toBe(AureliaSemanticSessionState.Transitioning);
      await vi.advanceTimersByTimeAsync(400);
      expect(manager.semanticSessionStateForUri(document.uri.toString())).toBe(AureliaSemanticSessionState.Transitioning);
      expect(harness.clients).toHaveLength(1);
      expect(harness.clients[0]!.stop).not.toHaveBeenCalled();
      gate.resolve(workspaceStatus("app-world"));
      await start;
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.sessions.map(s => s.activationEvidence)).toEqual(["package-manifest", "open-source-document"]);
      expect(manager.clientForUri(document.uri.toString())).toBe(harness.clients[1]!.raw);
      expect(harness.clients[0]!.sendRequest).toHaveBeenCalledOnce();
      expect(manager.supportState(kind => kind).admission.recent.at(-1)).toMatchObject({ reason: "source-open" });
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test.each(["confirm", "reject", "stop", "cancel"])(
    "keeps a visible document's automatic diagnostic pull behind workspace proof: %s", async outcome => {
      vi.useFakeTimers();
      const uri = "file:///work/project";
      const { vscode } = createVscodeApi({
        workspaceFolders: [{ name: "project", uri }],
        files: { [uri + "/package.json"]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
        openDocuments: [{ uri: uri + "/view.html", languageId: "html", text: "<input>" }],
      });
      const gate = deferred<WorkspaceStatusResponse>();
      const cancel = testCancellationToken();
      const document = vscode.workspace.textDocuments[0]!;
      const next = vi.fn(async () => ({ kind: "full" as vsdiag.DocumentDiagnosticReportKind.full, items: [] }));
      let diagnostics: unknown;
      const harness = createClientHarness(new Map(), {
        clientStart: () => {
          // Like the SDK, start the pull during provider registration without blocking initialize.
          diagnostics = harness.clients[0]!.options.middleware!.provideDiagnostics!(
            document as never, undefined, cancel.token as never, next,
          );
        },
        workspaceStatus: () => gate.promise,
      });
      const manager = createManager(vscode, harness);
      try {
        const start = manager.start(stubExtensionContext(vscode));
        await vi.advanceTimersByTimeAsync(0);
        expect(diagnostics).toBeDefined();
        expect(harness.clients[0]!.sendRequest.mock.calls[0]?.[0]).toBe("aurelia/workspaceStatus");
        expect(next).not.toHaveBeenCalled();
        if (outcome === "cancel") cancel.cancel();
        if (outcome === "stop") await manager.stop();
        else gate.resolve(workspaceStatus(outcome === "reject" ? "outside-aurelia" : "app-world"));
        await start;
        const report = await diagnostics;
        if (outcome === "confirm") {
          expect(next).toHaveBeenCalledExactlyOnceWith(document, undefined, cancel.token);
          expect(report).toMatchObject({ kind: "full", items: [] });
        } else {
          expect(next).not.toHaveBeenCalled();
        }
      } finally {
        await manager.stop();
        vi.useRealTimers();
      }
    },
  );

  test("keeps a busy discovery alive beyond the silent deadline without treating progress as admission", async () => {
    vi.useFakeTimers();
    const { vscode } = twoWorkspaceApi();
    const first = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_uri, index) => index === 0 ? first.promise : workspaceStatus("app-world"),
    });
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(10);
      const owner = harness.clients[0]!;
      owner.lifecycle.recordSemanticWork();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(manager.supportState(kind => kind).admission.current).toMatchObject({
        phase: "workspace-status", outcome: "pending", attempt: 1, elapsedMs: 60_010,
      });
      expect(manager.sessions).toEqual([]);
      expect(owner.stop).not.toHaveBeenCalled();
      expect(owner.sendRequest.mock.calls[0]![2]).toMatchObject({ isCancellationRequested: false });
      first.resolve(workspaceStatus("app-world"));
      await start;
      expect(owner.sendRequest).toHaveBeenCalledOnce();
      expect(manager.clientForUri("file:///work/a/app.html")).toBe(owner.raw);
      expect(manager.clientForUri("file:///work/b/app.html")).toBe(harness.clients[1]!.raw);
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test("semantic work cannot renew the hard status deadline, across retries or for another folder", async () => {
    vi.useFakeTimers();
    const { vscode } = twoWorkspaceApi();
    const first = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_uri, index) => index === 0 ? first.promise.then(() => {
        throw Object.assign(new Error("stale"), { code: LSPErrorCodes.ContentModified });
      }) : new Promise<never>(() => {}),
    });
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(1_000);
      const old = harness.clients[0]!;
      old.lifecycle.recordSemanticWork();
      await vi.advanceTimersByTimeAsync(59_000);
      first.resolve(workspaceStatus("app-world"));
      await vi.advanceTimersByTimeAsync(59_999);
      old.lifecycle.recordSemanticWork();
      expect(old.sendRequest.mock.calls[1]![2]).toMatchObject({ isCancellationRequested: false });
      await vi.advanceTimersByTimeAsync(1);
      expect(old.sendRequest.mock.calls[1]![2]).toMatchObject({ isCancellationRequested: true });
      expect(old.stop).toHaveBeenCalledOnce();
      const sibling = harness.clients[1]!;
      old.lifecycle.recordSemanticWork();
      await vi.advanceTimersByTimeAsync(30_000);
      await start;
      expect(sibling.stop).toHaveBeenCalledOnce();
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test("stopping during a busy status read cancels the extended timer, proof and deferred diagnostic", async () => {
    vi.useFakeTimers();
    const { vscode } = twoWorkspaceApi();
    const gate = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), { workspaceStatus: () => gate.promise });
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(0);
      const owner = harness.clients[0]!;
      owner.lifecycle.recordSemanticWork();
      const next = vi.fn();
      const pull = owner.options.middleware!.provideDiagnostics!(
        vscode.Uri.parse("file:///work/a/app.html") as never, undefined, testCancellationToken().token as never, next,
      );
      await vi.advanceTimersByTimeAsync(40_000);
      expect(owner.stop).not.toHaveBeenCalled();
      await manager.stop();
      await start;
      await pull;
      expect(owner.sendRequest.mock.calls[0]![2]).toMatchObject({ isCancellationRequested: true });
      expect(owner.stop).toHaveBeenCalledOnce();
      expect(next).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      gate.resolve(workspaceStatus("app-world"));
      await vi.advanceTimersByTimeAsync(120_000);
      expect(harness.clients).toHaveLength(1);
      expect(manager.sessions).toEqual([]);
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test("bounds automatic proof, admits a healthy sibling and ignores late status after scoped recovery", async () => {
    vi.useFakeTimers();
    const { vscode } = twoWorkspaceApi();
    const gate = deferred<WorkspaceStatusResponse>();
    const replacement = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_uri, i) => i === 0 ? gate.promise : i === 2 ? replacement.promise : workspaceStatus("app-world"),
    });
    const support = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const manager = createManager(vscode, harness, support);
    const a = "file:///work/a/app.ts";
    const b = "file:///work/b/app.ts";
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(manager.sessions).toEqual([]);
      expect(manager.semanticSessionStateForUri(b)).toBe(AureliaSemanticSessionState.Transitioning);
      const stale = harness.clients[0]!;
      const token = stale.sendRequest.mock.calls[0]![2];
      expect(token.isCancellationRequested).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await start;
      expect(token.isCancellationRequested).toBe(true);
      expect(stale.stop).toHaveBeenCalledWith(30_000);
      expect(manager.semanticSessionStateForUri(a)).toBe(AureliaSemanticSessionState.Transitioning);
      expect(manager.clientForUri(b)).toBe(harness.clients[1]!.raw);
      expect(manager.supportState(kind => kind).admission.recent).toContainEqual(expect.objectContaining({
        phase: "workspace-status", outcome: "timed-out", attempt: 1, elapsedMs: 30_000,
      }));
      await vi.advanceTimersByTimeAsync(2_001);
      expect(manager.semanticSessionStateForUri(a)).toBe(AureliaSemanticSessionState.Transitioning);
      expect(manager.clientForUri(a)).toBeUndefined();
      expect(manager.supportState(kind => kind).admission.current).toMatchObject({ reason: "recovery" });
      replacement.resolve(workspaceStatus("app-world"));
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.clientForUri(a)).toBe(harness.clients[2]!.raw);
      expect(harness.clients[1]!.sendRequest).toHaveBeenCalledOnce();
      gate.resolve(workspaceStatus("outside-aurelia"));
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.clientForUri(a)).toBe(harness.clients[2]!.raw);
      expect((await support.createReport()).firstWorkspaceStartupFailure).toMatchObject({
        code: "AURELIA_WORKSPACE_STATUS_TIMEOUT", stage: "workspace-status",
        nextSuccessfulStart: { incarnation: 2 },
      });
    } finally {
      await manager.stop();
      support.dispose();
      vi.useRealTimers();
    }
  });

  test.each(["reconcile", "topology"])("retires a stalled %s recheck and does not dispatch the obsolete answer", async reason => {
    vi.useFakeTimers();
    const { vscode } = twoWorkspaceApi();
    const gate = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_uri, i) => i === 2 ? gate.promise : workspaceStatus("app-world"),
    });
    const manager = createManager(vscode, harness);
    try {
      await manager.start(stubExtensionContext(vscode));
      const [old, sibling] = manager.sessions;
      // Work that preceded this read cannot buy time for a silent recheck.
      harness.clients[0]!.lifecycle.recordSemanticWork();
      const check = reason === "topology"
        ? manager.reconfirmSessionTopology(old!, { changeKind: "topology", fingerprint: "changed" })
        : manager.reconcile({ reconfirmExisting: true });
      await vi.advanceTimersByTimeAsync(29_999);
      expect(manager.clientForUri(old!.workspace.uri)).toBe(old!.client);
      expect(manager.supportState(kind => kind).admission.current).toMatchObject({ phase: "workspace-status", reason });
      await vi.advanceTimersByTimeAsync(1);
      expect(await check).toBe(reason === "topology" ? false : undefined);
      expect(manager.clientForUri(old!.workspace.uri)).toBeUndefined();
      expect(harness.clients[0]!.stop).toHaveBeenCalledOnce();
      expect(harness.clients[0]!.sendRequest.mock.calls[1]![2].isCancellationRequested).toBe(true);
      await vi.advanceTimersByTimeAsync(2_001);
      gate.resolve(workspaceStatus("outside-aurelia", { fingerprint: "changed" }));
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.clientForUri(old!.workspace.uri)).toBe(harness.clients[2]!.raw);
      expect(manager.clientForUri(sibling!.workspace.uri)).toBe(sibling!.client);
      expect(harness.clients[1]!.stop).not.toHaveBeenCalled();
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test("installs lifecycle synchronously and a settings change supersedes a pending proof without a late publication", async () => {
    vi.useFakeTimers();
    const settings: Record<string, Record<string, unknown>> = {};
    const uri = "file:///work/project";
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "project", uri }], workspaceConfiguration: settings,
      files: { [`${uri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
    });
    const gate = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), { workspaceStatus: () => gate.promise });
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      const firstPass = manager.reconcile({ reconfirmExisting: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.clients[0]!.sendRequest).toHaveBeenCalledOnce();
      expect(recorded.fileWatchers.some(watcher => watcher.globPattern === "**/package.json")).toBe(true);
      settings[uri] = { "aurelia.activationMode": "off" };
      await Promise.all([start, firstPass, manager.reconcile({ reconfirmExisting: true })]);
      const old = harness.clients[0]!;
      expect(old.sendRequest.mock.calls[0]![2].isCancellationRequested).toBe(true);
      expect(manager.semanticSessionStateForUri(uri)).toBe(AureliaSemanticSessionState.Unowned);
      expect(manager.supportState(kind => kind).admission.recent.at(-1)).toMatchObject({
        phase: "workspace-status", outcome: "superseded",
      });
      gate.resolve(workspaceStatus("app-world"));
      await vi.advanceTimersByTimeAsync(90_000);
      expect(harness.clients).toHaveLength(1);
      expect(old.stop).toHaveBeenCalledOnce();
      expect(manager.sessions).toEqual([]);
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test("shares one 30 s status deadline across attempts, bounds repeated stalls and recovers on fresh activity", async () => {
    vi.useFakeTimers();
    const { vscode, recorded } = twoWorkspaceApi();
    const first = deferred<WorkspaceStatusResponse>();
    let healthy = false;
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (uri, index) => {
        if (healthy || uri.endsWith("/b")) return workspaceStatus("app-world");
        if (index === 0) return first.promise.then(() => {
          throw Object.assign(new Error("stale"), { code: LSPErrorCodes.ContentModified });
        });
        return new Promise<never>(() => {});
      },
    });
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(29_000);
      first.resolve(workspaceStatus("app-world"));
      await vi.advanceTimersByTimeAsync(999);
      expect(manager.supportState(kind => kind).admission.current).toMatchObject({ attempt: 2, elapsedMs: 999 });
      await vi.advanceTimersByTimeAsync(1);
      await start;
      expect(harness.clients[0]!.sendRequest.mock.calls[1]![2].isCancellationRequested).toBe(true);
      await vi.advanceTimersByTimeAsync(240_000);
      expect(harness.clients.filter(c => c.workspaceUri.endsWith("/a"))).toHaveLength(3);
      expect(manager.supportState(kind => kind).sessions).toContainEqual(expect.objectContaining({
        availability: "unavailable", recovery: expect.objectContaining({ phase: "circuit-open", automaticRetryScheduled: false }),
      }));
      expect(manager.semanticSessionStateForUri("file:///work/a/app.ts")).toBe(AureliaSemanticSessionState.Unavailable);
      healthy = true;
      recorded.fireDocumentOpened({ uri: vscode.Uri.parse("file:///work/a/app.html"), languageId: "html" } as never);
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.sessions.map(s => s.workspace.name)).toEqual(["a", "b"]);
      expect(manager.clientForUri("file:///work/b/app.ts")).toBe(harness.clients[1]!.raw);
      expect(harness.clients[1]!.sendRequest).toHaveBeenCalledOnce();
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test.each([true, false])("allows one delayed RequestFailed read, preserves failure evidence; recovery=%s", async recover => {
    vi.useFakeTimers();
    const { vscode } = twoWorkspaceApi();
    let injecting = true;
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (uri, index) => {
        if (injecting && uri.endsWith("/a") && (!recover || index === 0)) {
          throw Object.assign(new Error("private diagnostic"), { code: LSPErrorCodes.RequestFailed });
        }
        return workspaceStatus("app-world");
      },
    });
    const support = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const manager = createManager(vscode, harness, support);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(249);
      expect(harness.clients[0]!.sendRequest).toHaveBeenCalledOnce();
      expect(manager.hasSessions).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await start;
      expect(harness.clients[0]!.sendRequest).toHaveBeenCalledTimes(2);
      expect(harness.clients[0]!.stop).toHaveBeenCalledTimes(recover ? 0 : 1);
      expect(manager.sessions.map(s => s.workspace.name)).toEqual(recover ? ["a", "b"] : ["b"]);
      const report = await support.createReport();
      expect(report.firstWorkspaceStartupFailure).toMatchObject({
        stage: "workspace-status", code: -32803, nextSuccessfulStart: recover ? { incarnation: 1 } : null,
      });
      expect(JSON.stringify(report)).not.toMatch(/private diagnostic|file:\/\/\/work/u);
      const statusSteps = manager.supportState(kind => kind).admission.recent.filter(row => row.phase === "workspace-status");
      expect(statusSteps.map(row => [row.attempt, row.outcome])).toEqual([
        [1, "retry"], [2, recover ? "confirmed" : "failed"], [1, "confirmed"],
      ]);
      injecting = false;
      for (let i = 0; i < 10; i++) await manager.reconcile();
      expect(manager.supportState(kind => kind).admission.recent).toHaveLength(32);
    } finally {
      await manager.stop();
      support.dispose();
      vi.useRealTimers();
    }
  });

  test.each([
    { exit: "accounted", code: -32097, warning: false },
    { exit: "unaccounted", code: -32097, warning: true },
    { exit: "before-retirement", code: -32097, warning: true },
    { exit: "accounted", code: -32603, warning: true },
  ])("keeps stop failures visible except a closed pending request on a recorded retirement: $exit $code",
    async ({ exit, code, warning }) => {
      const uri = "file:///work/project";
      const { vscode, recorded } = createVscodeApi({
        workspaceFolders: [{ name: "project", uri }],
        files: { [`${uri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
      });
      let lifecycle!: { isRetiring(): boolean; recordRetiringWorkerExit(): void };
      const harness = createClientHarness(new Map([[uri, workspaceStatus("app-world")]]), {
        clientStop: () => {
          if (exit === "accounted") lifecycle.recordRetiringWorkerExit();
          throw Object.assign(new Error("shutdown fault"), { code });
        },
      });
      const manager = createManager(vscode, harness);
      await manager.start(stubExtensionContext(vscode));
      lifecycle = harness.createClient.mock.calls[0]![4];
      expect(lifecycle.isRetiring()).toBe(false);
      if (exit === "before-retirement") lifecycle.recordRetiringWorkerExit();
      await manager.stop();
      expect(lifecycle.isRetiring()).toBe(true);
      expect(recorded.outputLogs.some(line => line.includes("[WARN] [client] failed to stop"))).toBe(warning);
      expect(recorded.outputLogs.some(line => line.includes("[DEBUG] [client] retiring Worker exited"))).toBe(!warning);
    });

  test.each(["stopped", "restarted"])("finishes global admission if the first published Worker %s during a sibling proof", async outcome => {
    vi.useFakeTimers();
    const { vscode } = twoWorkspaceApi();
    const blocked = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_uri, i) => i === 1 ? blocked.promise : workspaceStatus("app-world"),
    });
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(0);
      const [a, b] = harness.clients;
      expect(manager.clientForUri("file:///work/a")).toBe(a!.raw);
      expect(b!.sendRequest).toHaveBeenCalledOnce();
      a!.transitionState(CLIENT_STATE.Stopped);
      if (outcome === "restarted") {
        a!.transitionState(CLIENT_STATE.Starting);
        a!.transitionState(CLIENT_STATE.Running);
      }
      await start;
      await vi.advanceTimersByTimeAsync(2_500);
      expect(manager.supportState(kind => kind).lifecycle.pendingGlobalReconciliation).toBe(false);
      expect(manager.sessions.map(s => s.workspace.name)).toEqual(["a", "b"]);
      expect(manager.clientForUri("file:///work/b")).not.toBe(b!.raw);
      expect(b!.stop).toHaveBeenCalledOnce();
      expect(a!.stop).toHaveBeenCalledTimes(outcome === "stopped" ? 1 : 0);
      expect(manager.sessions[0]!.incarnation).toBe(outcome === "stopped" ? 3 : 2);
      blocked.resolve(workspaceStatus("outside-aurelia"));
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.sessions).toHaveLength(2);
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test.each(["a", "b"])("restores a superseded automatic attempt after a package change in %s", async changed => {
    vi.useFakeTimers();
    const { vscode, recorded } = twoWorkspaceApi();
    const gate = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (uri, _request, client) =>
        uri.endsWith("/a") && client < 3 ? gate.promise : workspaceStatus("app-world"),
    });
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(30_100);
      await start;
      expect(harness.clients[2]!.sendRequest).toHaveBeenCalledOnce();
      const watcher = recorded.fileWatchers.find(item => item.globPattern === "**/package.json")!;
      watcher.fireChange(vscode.Uri.parse(`file:///work/${changed}/package.json`));
      await vi.advanceTimersByTimeAsync(0);
      expect(harness.clients[2]!.sendRequest.mock.calls[0]![2].isCancellationRequested).toBe(true);
      expect(manager.supportState(kind => kind).sessions).toContainEqual(expect.objectContaining({
        recovery: { phase: "backoff", consecutiveFailureCount: 1, automaticRetryScheduled: true },
      }));
      gate.resolve(workspaceStatus("outside-aurelia"));
      await vi.advanceTimersByTimeAsync(2_001);
      expect(manager.clientForUri("file:///work/a")).toBe(harness.clients[3]!.raw);
      expect(manager.clientForUri("file:///work/b")).toBe(harness.clients[1]!.raw);
      expect(harness.clients).toHaveLength(4);
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test("a newer settled topology cancels the stalled older fingerprint on that client only", async () => {
    vi.useFakeTimers();
    const { vscode } = twoWorkspaceApi();
    const gate = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_uri, i) => i === 2 ? gate.promise : workspaceStatus("app-world", {
        fingerprint: i === 3 ? "fresh" : "initial",
      }),
    });
    const manager = createManager(vscode, harness);
    try {
      await manager.start(stubExtensionContext(vscode));
      const session = manager.sessions[0]!;
      const previous = manager.reconfirmSessionTopology(session, { changeKind: "topology", fingerprint: "old" });
      await vi.advanceTimersByTimeAsync(0);
      const token = harness.clients[0]!.sendRequest.mock.calls[1]![2];
      const latest = manager.reconfirmSessionTopology(session, { changeKind: "topology", fingerprint: "fresh" });
      await vi.advanceTimersByTimeAsync(0);
      expect(token.isCancellationRequested).toBe(true);
      expect(await Promise.all([previous, latest])).toEqual([false, true]);
      gate.resolve(workspaceStatus("outside-aurelia", { fingerprint: "old" }));
      await vi.advanceTimersByTimeAsync(30_000);
      expect(manager.sessions[0]!.status!.fingerprint).toBe("fresh");
      expect(harness.clients[0]!.stop).not.toHaveBeenCalled();
      expect(harness.clients[1]!.sendRequest).toHaveBeenCalledOnce();
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test.each(["search", "manifest-read"] as const)("a stalled %s needs no new editor event to recover", async stage => {
    vi.useFakeTimers();
    const root = "file:///work/private-root";
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: root }],
      files: {
        [root + "/package.json"]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        [root + "/nested/package.json"]: "{}",
      },
    });
    const first = deferred<void>();
    let token: import("vscode").CancellationToken | undefined;
    const search = vscode.workspace.findFiles;
    const find = vi.spyOn(vscode.workspace, "findFiles").mockImplementationOnce(async (...args) => {
      token = args[3];
      const results = await search(...args);
      if (stage === "search") await first.promise;
      return results; // pretend even a cancelled provider can still deliver
    });
    const load = vi.spyOn(vscode.workspace.fs, "readFile");
    if (stage === "manifest-read") load.mockImplementationOnce(async () => {
      await first.promise;
      return new TextEncoder().encode("{}"); // must not proceed to the next file
    });
    const harness = createClientHarness(new Map([[root, workspaceStatus("app-world")]]));
    const support = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const manager = createManager(vscode, harness, support);
    const trace = () => manager.supportState(kind => kind).admission;
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(trace().current).toMatchObject({ phase: "activation-preflight", outcome: "pending" });
      expect(harness.clients).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      await start;
      const timedOut = trace().recent[0]!;
      expect(timedOut).toMatchObject({ outcome: "timed-out", elapsedMs: 30_000 });
      expect(manager.sessions).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(manager.sessions).toHaveLength(1);
      expect((await support.createReport()).firstWorkspaceStartupFailure).toMatchObject({
        stage: "activation-preflight", code: "AURELIA_WORKSPACE_DISCOVERY_TIMEOUT",
        nextSuccessfulStart: { incarnation: 1 },
      });
      expect(find).toHaveBeenCalledTimes(2);
      expect(token?.isCancellationRequested).toBe(true);
      expect(trace().recent[1]).toMatchObject({ reason: "discovery-retry", outcome: "completed" });
      expect(timedOut).toMatchObject({ preflight: {
        stage, searchMs: stage === "search" ? 30_000 : 0,
        manifestReads: stage === "search" ? 0 : 1, manifestReadMs: stage === "search" ? 0 : 30_000,
      } });
      expect(JSON.stringify(trace())).not.toContain("private-root");
      const activity = [find.mock.calls.length, load.mock.calls.length];
      first.resolve();
      await vi.advanceTimersByTimeAsync(10_000);
      expect([find.mock.calls.length, load.mock.calls.length]).toEqual(activity);
      expect(trace().recent[0]).toEqual(timedOut);
      expect(harness.clients).toHaveLength(1);
    } finally {
      first.resolve();
      await manager.stop();
      support.dispose();
      vi.useRealTimers();
    }
  });

  test("a restored entry point can consume a pending discovery retry without starting two clients", async () => {
    vi.useFakeTimers();
    const root = "file:///work/project";
    const { vscode, recorded } = createVscodeApi({ workspaceFolders: [{ name: "app", uri: root }] });
    const find = vi.spyOn(vscode.workspace, "findFiles").mockImplementationOnce(() => new Promise<never>(() => {}));
    const harness = createClientHarness(new Map([[root, workspaceStatus("app-world")]]));
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(1);
      const text = "import 'aurelia';";
      recorded.fireDocumentOpened({
        languageId: "typescript", uri: vscode.Uri.parse(root + "/main.ts"), getText: () => text, text,
      });
      await vi.advanceTimersByTimeAsync(35_000);
      await start;
      expect(find).toHaveBeenCalledTimes(2);
      expect(manager.sessions.map(s => s.activationEvidence)).toEqual(["open-source-document"]);
      expect(harness.clients).toHaveLength(1);
      expect(manager.supportState(kind => kind).lifecycle.pendingDiscoveryRetryCount).toBe(0);
    } finally { await manager.stop(); vi.useRealTimers(); }
  });

  test("discovery recovery is bounded even when search never answers; a real later event still works", async () => {
    vi.useFakeTimers();
    const root = "file:///work/app";
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: root }],
      files: { [root + "/package.json"]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
    });
    const harness = createClientHarness(new Map([[root, workspaceStatus("app-world")]]));
    const manager = createManager(vscode, harness);
    const find = vi.spyOn(vscode.workspace, "findFiles")
      .mockImplementationOnce(() => new Promise<never>(() => {}))
      .mockImplementationOnce(() => new Promise<never>(() => {}));
    const report = () => manager.supportState(kind => kind);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(30_000);
      await start;
      expect(report().lifecycle.pendingDiscoveryRetryCount).toBe(1);
      expect(manager.semanticSessionStateForUri(root + "/app.ts")).toBe(AureliaSemanticSessionState.Transitioning);
      await vi.advanceTimersByTimeAsync(250_000);
      expect(report().lifecycle.pendingDiscoveryRetryCount).toBe(0);
      expect(report().admission.recent.map(row => row.outcome)).toEqual(["timed-out", "timed-out"]);
      expect(find.mock.calls.map(args => args[3]?.isCancellationRequested)).toEqual([true, true]);
      expect(harness.clients).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
      recorded.fileWatchers.find(event => event.globPattern === "**/package.json")!
        .fireChange(vscode.Uri.parse(root + "/package.json"));
      await vi.advanceTimersByTimeAsync(0);
      expect(manager.clientForUri(root + "/app.html")).toBe(harness.clients[0]!.raw);
      expect(find).toHaveBeenCalledTimes(3);
    } finally { await manager.stop(); vi.useRealTimers(); }
  });

  test.each(["reconcile", "disable", "stop"] as const)("a superseded search cannot claim a session after %s", async why => {
    const root = "file:///work/app";
    const configuration = { "aurelia.activationMode": "auto" };
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: root }], configuration,
      files: { [root + "/package.json"]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
    });
    const first = deferred<void>();
    const search = vscode.workspace.findFiles;
    const find = vi.spyOn(vscode.workspace, "findFiles").mockImplementationOnce(async (...args) => {
      await first.promise;
      return search(...args);
    });
    const read = vi.spyOn(vscode.workspace.fs, "readFile");
    const harness = createClientHarness(new Map([[root, workspaceStatus("app-world")]]));
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.waitFor(() => expect(find).toHaveBeenCalledOnce());
      if (why === "disable") configuration["aurelia.activationMode"] = "off";
      await (why === "stop" ? manager.stop() : manager.reconcile());
      await start;
      expect(find.mock.calls[0]![3]?.isCancellationRequested).toBe(true);
      first.resolve();
      await new Promise(resolve => setImmediate(resolve));
      expect(find).toHaveBeenCalledTimes(why === "reconcile" ? 2 : 1);
      expect(read).toHaveBeenCalledTimes(why === "reconcile" ? 1 : 0);
      expect(harness.clients).toHaveLength(why === "reconcile" ? 1 : 0);
      expect(manager.supportState(kind => kind).admission.recent[0]).toMatchObject({
        outcome: why === "stop" ? "stopped" : "superseded", preflight: { stage: "search", manifestReads: 0 },
      });
    } finally { first.resolve(); await manager.stop(); }
  });

  test("retrying a stalled parent re-evaluates its subtree, not a disjoint workspace", async () => {
    vi.useFakeTimers();
    const root = "file:///work/top";
    const child = root + "/child";
    const peer = "file:///work/peer";
    const { vscode } = createVscodeApi({
      workspaceFolders: [root, child, peer].map(uri => ({ name: uri, uri })),
      files: {
        [child + "/package.json"]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        [peer + "/package.json"]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    vi.spyOn(vscode.workspace, "findFiles").mockImplementationOnce(() => new Promise<never>(() => {}));
    const harness = createClientHarness(new Map(), {
      workspaceStatus: uri => workspaceStatus(uri === root ? "outside-aurelia" : "app-world"),
    });
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(30_000);
      await start;
      const independent = manager.clientForUri(peer);
      expect(independent).toBeDefined();
      expect(manager.clientForUri(child)).toBeDefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(manager.clientForUri(root)).toBeUndefined();
      expect(manager.clientForUri(child)).toBeDefined();
      expect(manager.clientForUri(peer)).toBe(independent);
      expect(harness.clients.find(c => c.raw === independent)!.sendRequest).toHaveBeenCalledOnce();
      expect(harness.clients.find(c => c.workspaceUri === root)!.stop).toHaveBeenCalledOnce();
    } finally { await manager.stop(); vi.useRealTimers(); }
  });

  test.each(["finish", "reconcile", "stop", "restart"] as const)(
    "a healthy disjoint folder serves the editor during a stalled opening search: %s", async outcome => {
      vi.useFakeTimers();
      const { vscode } = twoWorkspaceApi();
      const held = deferred<void>();
      const search = vscode.workspace.findFiles;
      const find = vi.spyOn(vscode.workspace, "findFiles").mockImplementationOnce(async (...args) => {
        await held.promise;
        return search(...args);
      });
      const activating = deferred<void>();
      const harness = createClientHarness(new Map(), {
        async workspaceStatus(_workspace, index) {
          if (index === 0) await activating.promise;
          return workspaceStatus("app-world");
        },
      });
      const manager = createManager(vscode, harness);
      const facade = new LspFacade(manager, createTestServices(vscode as unknown as VscodeApi).logger);
      const east = "file:///work/b/card.html";
      const west = "file:///work/a/card.html";
      try {
        const opening = manager.start(stubExtensionContext(vscode));
        await vi.advanceTimersByTimeAsync(1);
        expect(find).toHaveBeenCalledTimes(2);
        expect(manager.supportState((_, uri) => uri).admission).toMatchObject({
          current: { workspaceId: "file:///work/a", phase: "activation-preflight", preflight: { stage: "search" } },
          concurrent: [{ workspaceId: "file:///work/b", phase: "workspace-status" }],
        });
        activating.resolve();
        await vi.advanceTimersByTimeAsync(1);
        expect(manager.semanticSessionStateForUri(west)).toBe(AureliaSemanticSessionState.Transitioning);
        expect(manager.semanticSessionStateForUri(east)).toBe(AureliaSemanticSessionState.Active);
        expect(await facade.getSourceOwnership(east)).toMatchObject({ sourceUri: east, templateOwned: true });
        expect(await facade.getSourceOwnership(west)).toBeNull();
        const published = manager.clientForUri(east);
        expect(published).toBe(harness.clients[0]!.raw);
        if (outcome === "stop") await manager.stop();
        if (outcome === "reconcile") await manager.reconcile();
        if (outcome === "restart") {
          harness.clients[0]!.transitionState(CLIENT_STATE.Stopped);
          harness.clients[0]!.transitionState(CLIENT_STATE.Starting);
          harness.clients[0]!.transitionState(CLIENT_STATE.Running);
        }
        held.resolve();
        await opening;
        await vi.advanceTimersByTimeAsync(0);
        if (outcome === "finish" || outcome === "restart") {
          expect(manager.clientForUri(east)).toBe(published);
          expect(await facade.getSourceOwnership(west)).toMatchObject({ sourceUri: west, templateOwned: true });
          expect(harness.clients[0]!.stop).not.toHaveBeenCalled();
          expect(manager.sessionForUri(east)?.incarnation).toBe(outcome === "restart" ? 2 : 1);
        } else {
          expect(find.mock.calls[0]![3]?.isCancellationRequested).toBe(true);
          expect(harness.clients[0]!.stop).toHaveBeenCalledOnce();
          expect(manager.clientForUri(east)).not.toBe(published);
        }
        expect(manager.sessions.map(s => s.workspace.name)).toEqual(outcome === "stop" ? [] : ["a", "b"]);
        expect(manager.supportState(kind => kind).admission.current).toBeNull();
      } finally {
        held.resolve();
        activating.resolve();
        facade.dispose();
        await manager.stop();
        vi.useRealTimers();
      }
    },
  );

  test("opening searches are bounded and a nested project cannot race its parent for ownership", async () => {
    vi.useFakeTimers();
    const folders = ["a", "a/ui", "b", "c", "off"];
    const root = (name: string) => "file:///work/" + name;
    const { vscode } = createVscodeApi({
      workspaceFolders: folders.map(name => ({ name, uri: root(name) })),
      workspaceConfiguration: { [root("off")]: { "aurelia.activationMode": "off" } },
      files: Object.fromEntries(folders.map(name => [root(name) + "/package.json", '{"dependencies":{"aurelia":"latest"}}'])),
    });
    const a = deferred<void>(), b = deferred<void>();
    const search = vscode.workspace.findFiles;
    const issued: string[] = [];
    vscode.workspace.findFiles = async (...args) => {
      const folder = (args[0] as InstanceType<typeof vscode.RelativePattern>).baseUri.toString();
      issued.push(folder);
      if (folder === root("a")) await a.promise;
      if (folder === root("b")) await b.promise;
      return search(...args);
    };
    const harness = createClientHarness(new Map(), { workspaceStatus: () => workspaceStatus("app-world") });
    const manager = createManager(vscode, harness);
    try {
      const opening = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(1);
      expect(issued).toEqual([root("a"), root("b")]);
      b.resolve();
      await vi.advanceTimersByTimeAsync(1);
      expect(issued).toEqual([root("a"), root("b"), root("c")]);
      expect(manager.sessions.map(s => s.workspace.name)).toEqual(["b", "c"]);
      expect(manager.clientForUri(root("a/ui"))).toBeUndefined();
      a.resolve();
      await opening;
      expect(issued).toEqual([root("a"), root("b"), root("c"), root("a/ui")]);
      expect(manager.clientForUri(root("a/ui"))).toBe(manager.clientForUri(root("a")));
      expect(manager.sessions.map(s => s.workspace.name)).toEqual(["a", "b", "c"]);
      expect(harness.clients).toHaveLength(3);
    } finally { a.resolve(); b.resolve(); await manager.stop(); vi.useRealTimers(); }
  });

  test("a restored active project is not queued behind two other stalled searches", async () => {
    vi.useFakeTimers();
    const active = "file:///work/third";
    const { vscode } = createVscodeApi({
      workspaceFolders: ["a", "b", "third"].map(name => ({ name, uri: "file:///work/" + name })),
      files: { [active + "/package.json"]: '{"dependencies":{"aurelia":"latest"}}' },
      openDocuments: [{ uri: active + "/app.html", text: "<p>check</p>", languageId: "html" }],
    });
    vscode.window.activeTextEditor = { document: vscode.workspace.textDocuments[0]! };
    const find = vscode.workspace.findFiles;
    vscode.workspace.findFiles = (...args) =>
      (args[0] as InstanceType<typeof vscode.RelativePattern>).baseUri.toString() === active
        ? find(...args) : new Promise<never>(() => {});
    const harness = createClientHarness(new Map([[active, workspaceStatus("app-world")]]));
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(1);
      expect(manager.sessions.map(s => s.workspace.name)).toEqual(["third"]);
      await manager.stop();
      await start;
      expect(vi.getTimerCount()).toBe(0);
    } finally { await manager.stop(); vi.useRealTimers(); }
  });

  test.each(["confirmed", "rejected", "stop"] as const)(
    "starting feedback ends with the actual candidate check: %s", async outcome => {
      const root = "file:///work/project";
      const { vscode, recorded } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: root }],
        files: { [root + "/package.json"]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
        openDocuments: [{ uri: root + "/view.html", languageId: "html", text: "<page/>" }],
      });
      recorded.fireActiveTextEditorChanged({ document: vscode.workspace.textDocuments[0] });
      const status = deferred<WorkspaceStatusResponse>();
      const harness = createClientHarness(new Map(), { workspaceStatus: () => status.promise });
      const manager = createManager(vscode, harness);
      try {
        const opening = manager.start(stubExtensionContext(vscode));
        await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalledOnce());
        expect(manager.sessions).toHaveLength(0);
        expect(recorded.statusItems).toMatchObject([{ visible: true, text: expect.stringContaining("Starting Aurelia") }]);
        if (outcome === "stop") await manager.stop();
        status.resolve(workspaceStatus(outcome === "rejected" ? "outside-aurelia" : "app-world"));
        await opening;
        expect(manager.sessions).toHaveLength(outcome === "confirmed" ? 1 : 0);
        expect(recorded.statusItems).toMatchObject([{ disposed: true }]);
      } finally {
        status.resolve(workspaceStatus("app-world"));
        await manager.stop();
      }
    },
  );

  test.each(["answer", "rejection", "switch", "edit", "stop"] as const)(
    "hover feedback follows one admitted provider invocation, including %s", async outcome => {
      vi.useFakeTimers();
      const root = "file:///work/project";
      const { vscode, recorded } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: root }],
        files: { [root + "/package.json"]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
        openDocuments: [{ uri: root + "/view.html", languageId: "html", text: "<page/>" }],
      });
      const document = Object.assign(vscode.workspace.textDocuments[0]!, { version: 1 });
      recorded.fireActiveTextEditorChanged({ document });
      const status = deferred<WorkspaceStatusResponse>();
      const harness = createClientHarness(new Map(), { workspaceStatus: () => status.promise });
      const manager = createManager(vscode, harness);
      const result = deferred<void>();
      const visible = () => recorded.statusItems.filter(s => !s.disposed && s.visible).map(s => s.text);
      const answer = { contents: "Page" };
      const next = vi.fn(async () => {
        await result.promise;
        if (outcome === "rejection") throw new Error("provider failed");
        return answer;
      });
      try {
        const opening = manager.start(stubExtensionContext(vscode));
        await vi.advanceTimersByTimeAsync(0);
        const read = harness.clients[0]!.options.middleware!.provideHover!(
          document as never, {} as never, testCancellationToken().token as never, next as never,
        );
        await vi.advanceTimersByTimeAsync(2_000);
        expect(next).not.toHaveBeenCalled();
        expect(visible()).toEqual(["$(loading~spin) Starting Aurelia…"]);
        status.resolve(workspaceStatus("app-world"));
        await opening;
        await vi.advanceTimersByTimeAsync(2_000);
        expect(visible()).toEqual(["Aurelia hover pending…"]);
        if (outcome === "switch") {
          recorded.fireActiveTextEditorChanged(undefined);
          recorded.fireActiveTextEditorChanged({ document });
        }
        if (outcome === "edit") {
          document.version++;
          recorded.fireDocumentChanged(document);
        }
        if (outcome === "stop") await manager.stop();
        if (outcome !== "answer" && outcome !== "rejection") expect(visible()).toEqual([]);
        result.resolve();
        if (outcome === "rejection") await expect(read).rejects.toThrow("provider failed");
        else expect(await read).toBe(outcome === "answer" || outcome === "switch" ? answer : null);
        expect(visible()).toEqual([]);
        expect(next).toHaveBeenCalledOnce();
      } finally {
        result.resolve();
        status.resolve(workspaceStatus("app-world"));
        await manager.stop();
        vi.useRealTimers();
      }
    },
  );

  test.each(["activation-preflight", "project-root-hints"])("bounds a stalled %s without claiming it or stranding the sibling", async phase => {
    vi.useFakeTimers();
    const { vscode } = twoWorkspaceApi();
    const { findFiles } = vscode.workspace;
    const { stat } = vscode.workspace.fs;
    let stall = true;
    if (phase === "activation-preflight") {
      vscode.workspace.findFiles = (...args) => {
        if (stall) {
          stall = false;
          return new Promise<never>(() => {});
        }
        return findFiles(...args);
      };
    } else {
      vscode.workspace.fs.stat = uri => {
        if (stall && uri.toString() === "file:///work/a") {
          stall = false;
          return new Promise<never>(() => {});
        }
        return stat(uri);
      };
    }
    const harness = createClientHarness(new Map(), { workspaceStatus: () => workspaceStatus("app-world") });
    const manager = createManager(vscode, harness);
    try {
      const start = manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(29_999);
      expect(manager.supportState(kind => kind).admission.current).toMatchObject({ phase });
      await vi.advanceTimersByTimeAsync(1);
      await start;
      expect(manager.sessions.map(s => s.workspace.name)).toEqual(["b"]);
      expect(manager.supportState(kind => kind).admission.recent).toContainEqual(expect.objectContaining({
        phase, elapsedMs: 30_000, outcome: "timed-out",
      }));
      await manager.reconcile();
      expect(manager.sessions.map(s => s.workspace.name)).toEqual(["a", "b"]);
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test("recovers a closed pre-publication connection without relabeling it a semantic rejection", async () => {
    vi.useFakeTimers();
    const { vscode } = twoWorkspaceApi();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_uri, i) => {
        if (i === 0) throw Object.assign(new Error("connection closed"), { code: -32097 });
        return workspaceStatus("app-world");
      },
    });
    const support = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const manager = createManager(vscode, harness, support);
    try {
      await manager.start(stubExtensionContext(vscode));
      expect(manager.sessions.map(session => session.workspace.name)).toEqual(["b"]);
      await vi.advanceTimersByTimeAsync(1);
      expect(harness.clients[0]!.stop).toHaveBeenCalledOnce();
      expect(manager.clientForUri("file:///work/a")).toBe(harness.clients[2]!.raw);
      expect((await support.createReport()).firstWorkspaceStartupFailure).toMatchObject({
        stage: "workspace-status", code: -32097, nextSuccessfulStart: { incarnation: 2 },
      });
    } finally {
      await manager.stop();
      support.dispose();
      vi.useRealTimers();
    }
  });

  test("a save sharing a source-only open debounce keeps rename guarded throughout the next preflight", async () => {
    vi.useFakeTimers();
    const { vscode, recorded } = twoWorkspaceApi();
    recorded.deleteFile("file:///work/b/package.json");
    const harness = createClientHarness(new Map(), { workspaceStatus: () => workspaceStatus("app-world") });
    const manager = createManager(vscode, harness);
    const gate = deferred<void>();
    try {
      await manager.start(stubExtensionContext(vscode));
      const document = {
        languageId: "typescript", uri: vscode.Uri.parse("file:///work/b/main.ts"), getText: () => 'import "aurelia";',
      };
      const state = () => manager.semanticSessionStateForUri(document.uri.toString());
      expect(state()).toBe(AureliaSemanticSessionState.Unowned);
      const { findFiles } = vscode.workspace;
      vscode.workspace.findFiles = async (...args) => {
        await gate.promise;
        return findFiles(...args);
      };
      recorded.fireDocumentOpened(document as never);
      expect(state()).toBe(AureliaSemanticSessionState.Transitioning);
      recorded.fireDocumentSaved(document as never);
      expect(state()).toBe(AureliaSemanticSessionState.Transitioning);
      await vi.advanceTimersByTimeAsync(301);
      expect(manager.supportState(kind => kind).admission.current?.phase).toBe("activation-preflight");
      expect(state()).toBe(AureliaSemanticSessionState.Transitioning);
      gate.resolve(undefined);
      await vi.advanceTimersByTimeAsync(0);
      expect(state()).toBe(AureliaSemanticSessionState.Active);
      expect(manager.sessions.map(s => s.activationEvidence)).toEqual(["package-manifest", "open-source-document"]);
    } finally {
      gate.resolve(undefined);
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test("bounds a never-settling Worker initialization and force-terminates its transport", async () => {
    vi.useFakeTimers();
    try {
      const { vscode } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
        files: {
          "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
        },
      });
      const harness = createClientHarness(new Map(), {
        clientStart: () => new Promise<void>(() => {}),
      });
      const manager = createManager(vscode, harness);

      const starting = manager.start(stubExtensionContext(vscode));
      await vi.waitFor(() => expect(harness.clients).toHaveLength(1));
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(0);
      await starting;

      expect(manager.sessions).toEqual([]);
      expect(harness.clients[0]?.forceTerminate).toHaveBeenCalledOnce();
      await expect(Promise.resolve(harness.clients[0]!.options.errorHandler!.closed()))
        .resolves.toMatchObject({ action: 1, handled: true });
      await manager.stop();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("retries semantic workspace-status currentness without withdrawing a valid candidate", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const status = workspaceStatus("app-world");
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_workspaceUri, requestIndex) => {
        if (requestIndex === 0) throw Object.assign(new Error("stale"), { code: LSPErrorCodes.ContentModified });
        return status;
      },
    });
    const manager = createManager(vscode, harness);

    await manager.start(stubExtensionContext(vscode));

    expect(manager.sessions).toHaveLength(1);
    expect(harness.clients[0]?.sendRequest).toHaveBeenCalledTimes(2);
    await manager.stop();
  });

  test("bounds repeated workspace-status currentness retries", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const harness = createClientHarness(new Map(), {
      workspaceStatus: () => {
        throw Object.assign(new Error("stale"), { code: LSPErrorCodes.ContentModified });
      },
    });
    const manager = createManager(vscode, harness);

    await manager.start(stubExtensionContext(vscode));

    expect(manager.sessions).toEqual([]);
    expect(harness.clients[0]?.sendRequest).toHaveBeenCalledTimes(3);
    expect(harness.clients[0]?.stop).toHaveBeenCalledTimes(1);
    await manager.stop();
  });

  test("withdraws custom semantic ownership across an internal Worker restart and republishes a new incarnation", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const harness = createClientHarness(new Map([
      ["file:///work/app", workspaceStatus("app-world")],
    ]));
    const manager = createManager(vscode, harness);
    const publications: Array<Array<{ readonly incarnation: number; readonly availability: string }>> = [];
    manager.onDidChangeSessions((sessions) => {
      publications.push(sessions.map((session) => ({
        incarnation: session.incarnation,
        availability: session.availability,
      })));
    });
    await manager.start(stubExtensionContext(vscode));
    const client = harness.clients[0]!;
    const first = manager.sessions[0]!;
    await expect(Promise.resolve(client.options.errorHandler!.closed()))
      .resolves.toMatchObject({ action: 2 });

    client.transitionState(CLIENT_STATE.Stopped);
    expect(manager.sessions).toEqual([]);
    expect(manager.semanticSessionStateForUri("file:///work/app/src/app.ts"))
      .toBe(AureliaSemanticSessionState.Transitioning);

    client.transitionState(CLIENT_STATE.Starting);
    client.transitionState(CLIENT_STATE.Running);
    expect(manager.sessions).toHaveLength(1);
    expect(manager.sessions[0]).toMatchObject({
      client: first.client,
      incarnation: first.incarnation + 1,
      availability: "active",
    });
    expect(publications).toContainEqual([]);
    expect(publications).toContainEqual([{
      incarnation: first.incarnation + 1,
      availability: "active",
    }]);

    await vi.waitFor(() => expect(client.sendRequest).toHaveBeenCalledTimes(2));
    await manager.stop();
  });

  test("does not let an awaited reconciliation resurrect a Worker incarnation withdrawn underneath it", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const status = workspaceStatus("app-world");
    const staleStatus = deferred<WorkspaceStatusResponse | null>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_workspaceUri, requestIndex) => requestIndex === 1
        ? staleStatus.promise
        : status,
    });
    const manager = createManager(vscode, harness);
    const publications: Array<readonly number[]> = [];
    manager.onDidChangeSessions((sessions) => {
      publications.push(sessions.map((session) => session.incarnation));
    });
    await manager.start(stubExtensionContext(vscode));
    const client = harness.clients[0]!;

    const reconciling = manager.reconcile({ reconfirmExisting: true });
    await vi.waitFor(() => expect(client.sendRequest).toHaveBeenCalledTimes(2));
    client.transitionState(CLIENT_STATE.Stopped);
    const withdrawalIndex = publications.length - 1;
    expect(publications[withdrawalIndex]).toEqual([]);

    staleStatus.resolve(status);
    await reconciling;
    expect(manager.sessions).toEqual([]);
    expect(publications.slice(withdrawalIndex + 1)).not.toContainEqual([1]);

    client.transitionState(CLIENT_STATE.Starting);
    client.transitionState(CLIENT_STATE.Running);
    await vi.waitFor(() => expect(manager.sessions).toEqual([
      expect.objectContaining({ client: client.raw, incarnation: 2, availability: "active" }),
    ]));
    expect(publications.slice(withdrawalIndex + 1)).not.toContainEqual([1]);
    await manager.stop();
  });

  test("bounds a Worker restart that remains stuck in Starting and replaces its client", async () => {
    vi.useFakeTimers();
    try {
      const { vscode } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
        files: {
          "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
        },
      });
      const harness = createClientHarness(new Map([
        ["file:///work/app", workspaceStatus("app-world")],
      ]));
      const manager = createManager(vscode, harness);
      await manager.start(stubExtensionContext(vscode));
      const stuck = harness.clients[0]!;

      stuck.transitionState(CLIENT_STATE.Stopped);
      stuck.transitionState(CLIENT_STATE.Starting);
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(2));

      expect(stuck.forceTerminate).toHaveBeenCalledOnce();
      expect(manager.sessions).toEqual([
        expect.objectContaining({ client: harness.clients[1]?.raw, availability: "active" }),
      ]);
      await manager.stop();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("opens a bounded Worker failure circuit and lets template activity recover it", async () => {
    vi.useFakeTimers();
    try {
      const workspaceUri = "file:///work/app";
      const { vscode, recorded } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: workspaceUri }],
        files: {
          [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        },
      });
      const harness = createClientHarness(new Map([
        [workspaceUri, workspaceStatus("app-world")],
      ]));
      const manager = createManager(vscode, harness);
      await manager.start(stubExtensionContext(vscode));
      const first = harness.clients[0]!;

      await expect(Promise.resolve(first.options.errorHandler!.closed()))
        .resolves.toMatchObject({ action: 2 });
      first.transitionState(CLIENT_STATE.Stopped);
      first.transitionState(CLIENT_STATE.Starting);
      first.transitionState(CLIENT_STATE.Running);
      expect(manager.sessions).toEqual([
        expect.objectContaining({ client: first.raw, availability: "active", incarnation: 2 }),
      ]);

      await expect(Promise.resolve(first.options.errorHandler!.closed()))
        .resolves.toMatchObject({ action: 1, handled: true });
      first.transitionState(CLIENT_STATE.Stopped);
      await vi.advanceTimersByTimeAsync(250);
      expect(manager.sessions).toEqual([]);
      expect(manager.semanticSessionStateForUri(`${workspaceUri}/src/app.html`))
        .toBe(AureliaSemanticSessionState.Transitioning);
      expect(manager.supportState((kind) => `${kind}:test`).sessions).toEqual([
        expect.objectContaining({
          availability: "unavailable",
          recovery: {
            phase: "backoff",
            consecutiveFailureCount: 2,
            automaticRetryScheduled: true,
          },
        }),
      ]);

      await vi.advanceTimersByTimeAsync(1_999);
      expect(harness.clients).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(2));
      await vi.waitFor(() => expect(manager.sessions).toEqual([
        expect.objectContaining({ client: harness.clients[1]?.raw, availability: "active" }),
      ]));
      const second = harness.clients[1]!;

      await expect(Promise.resolve(second.options.errorHandler!.closed()))
        .resolves.toMatchObject({ action: 1, handled: true });
      second.transitionState(CLIENT_STATE.Stopped);
      await vi.advanceTimersByTimeAsync(250);
      expect(manager.sessions).toEqual([]);
      expect(manager.supportState((kind) => `${kind}:test`).sessions).toEqual([
        expect.objectContaining({
          availability: "unavailable",
          recovery: {
            phase: "circuit-open",
            consecutiveFailureCount: 3,
            automaticRetryScheduled: false,
          },
        }),
      ]);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.clients).toHaveLength(2);
      recorded.fireDocumentChanged({
        uri: vscode.Uri.parse(`${workspaceUri}/src/app.html`),
        languageId: "html",
      } as never);
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(3));
      await vi.waitFor(() => expect(manager.sessions).toEqual([
        expect.objectContaining({ client: harness.clients[2]?.raw, availability: "active" }),
      ]));

      await manager.stop();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("bounds repeated startup termination and recovers only after template activity", async () => {
    vi.useFakeTimers();
    try {
      const workspaceUri = "file:///work/app";
      const { vscode, recorded } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: workspaceUri }],
        files: {
          [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        },
      });
      const harness = createClientHarness(new Map([
        [workspaceUri, workspaceStatus("app-world")],
      ]), {
        clientStart: (_uri, clientIndex) => clientIndex < 4
          ? Promise.reject(new Error("Worker terminated due to reaching memory limit"))
          : undefined,
      });
      const manager = createManager(vscode, harness);

      await manager.start(stubExtensionContext(vscode));
      expect(harness.clients).toHaveLength(1);
      expect(manager.supportState((kind) => `${kind}:test`).sessions).toEqual([
        expect.objectContaining({
          availability: "unavailable",
          recovery: expect.objectContaining({ consecutiveFailureCount: 1, phase: "backoff" }),
        }),
      ]);

      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(2));
      expect(manager.supportState((kind) => `${kind}:test`).sessions[0]?.recovery)
        .toMatchObject({ consecutiveFailureCount: 2, phase: "backoff" });

      await vi.advanceTimersByTimeAsync(2_000);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(3));
      expect(manager.sessions).toEqual([]);
      expect(manager.supportState((kind) => `${kind}:test`).sessions[0]?.recovery)
        .toEqual({
          consecutiveFailureCount: 3,
          phase: "circuit-open",
          automaticRetryScheduled: false,
        });

      await vi.advanceTimersByTimeAsync(1_000);
      expect(harness.clients).toHaveLength(3);
      await manager.reconcile({ reconfirmExisting: true });
      expect(harness.clients).toHaveLength(3);
      recorded.fireDocumentChanged({
        uri: vscode.Uri.parse(`${workspaceUri}/src/app.html`),
        languageId: "html",
      } as never);
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(4));
      expect(manager.sessions).toEqual([]);
      recorded.fireDocumentChanged({
        uri: vscode.Uri.parse(`${workspaceUri}/src/app.html`),
        languageId: "html",
      } as never);
      recorded.fireDocumentChanged({
        uri: vscode.Uri.parse(`${workspaceUri}/src/app.html`),
        languageId: "html",
      } as never);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(harness.clients).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(1);
      recorded.fireDocumentChanged({
        uri: vscode.Uri.parse(`${workspaceUri}/src/app.html`),
        languageId: "html",
      } as never);
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(5));
      await vi.waitFor(() => expect(manager.sessions).toEqual([
        expect.objectContaining({ client: harness.clients[4]?.raw, availability: "active" }),
      ]));

      await manager.stop();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("retains a client-free factory failure for scoped template recovery", async () => {
    vi.useFakeTimers();
    try {
      const workspaceUri = "file:///work/app";
      const { vscode, recorded } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: workspaceUri }],
        files: {
          [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        },
      });
      const harness = createClientHarness(new Map([
        [workspaceUri, workspaceStatus("app-world")],
      ]));
      const createClient = harness.createClient.getMockImplementation()!;
      harness.createClient
        .mockImplementationOnce(() => {
          throw Object.assign(new Error("private factory unavailable"), { code: "PRIVATE_FACTORY_NAME" });
        })
        .mockImplementation(createClient);
      const supportReport = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
        transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
      });
      const manager = createManager(vscode, harness, supportReport);

      await manager.start(stubExtensionContext(vscode));

      expect(harness.clients).toEqual([]);
      expect(manager.sessions).toEqual([]);
      expect(manager.semanticSessionStateForUri(`${workspaceUri}/src/app.html`))
        .toBe(AureliaSemanticSessionState.Transitioning);
      expect(manager.supportState((kind) => `${kind}:test`)).toMatchObject({
        lifecycle: { clientFreeRecoveryCount: 1 },
        sessionCount: 0,
        sessions: [],
      });
      const failed = await supportReport.createReport() as any;
      expect(failed.firstWorkspaceStartupFailure).toEqual({
        workspaceId: failed.workspace.folders[0].workspaceId, stage: "prepare-client",
        activationEvidence: "package-manifest", code: null, recordedAt: expect.any(String),
        nextSuccessfulStart: null,
      });
      expect(JSON.stringify(failed)).not.toMatch(/PRIVATE_FACTORY_NAME|private factory|file:\/\/\/work/u);

      recorded.fireDocumentChanged({
        uri: vscode.Uri.parse(`${workspaceUri}/src/app.html`),
        languageId: "html",
      } as never);
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(1));
      await vi.waitFor(() => expect(manager.sessions).toEqual([
        expect.objectContaining({ client: harness.clients[0]?.raw, availability: "active" }),
      ]));

      const repaired = await supportReport.createReport() as any;
      expect(repaired.firstWorkspaceStartupFailure).toMatchObject({
        workspaceId: repaired.workspace.folders[0].workspaceId,
        nextSuccessfulStart: { incarnation: 1, recordedAt: expect.any(String) },
      });
      await manager.stop();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("restores an unconsumed circuit attempt after scoped reconciliation rejects", async () => {
    vi.useFakeTimers();
    try {
      const workspaceUri = "file:///work/app";
      const { vscode, recorded } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: workspaceUri }],
        files: {
          [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        },
      });
      const harness = createClientHarness(new Map([
        [workspaceUri, workspaceStatus("app-world")],
      ]), {
        clientStart: (_uri, clientIndex) => clientIndex < 3
          ? Promise.reject(new Error("Worker terminated during startup"))
          : undefined,
      });
      const manager = createManager(vscode, harness);
      await manager.start(stubExtensionContext(vscode));
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(2));
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(3));
      expect(manager.supportState((kind) => `${kind}:test`).sessions[0]?.recovery.phase)
        .toBe("circuit-open");

      const getConfiguration = vscode.workspace.getConfiguration.bind(vscode.workspace);
      let configurationReads = 0;
      Object.assign(vscode.workspace, {
        getConfiguration: (...args: Parameters<typeof getConfiguration>) => {
          configurationReads += 1;
          if (configurationReads > 1) throw new Error("injected recovery reconciliation failure");
          return getConfiguration(...args);
        },
      });
      recorded.fireDocumentChanged({
        uri: vscode.Uri.parse(`${workspaceUri}/src/app.html`),
        languageId: "html",
      } as never);
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(
        manager.supportState((kind) => `${kind}:test`).sessions[0]?.recovery.phase,
      ).toBe("circuit-open"));
      expect(configurationReads).toBeGreaterThan(1);
      expect(harness.clients).toHaveLength(3);

      Object.assign(vscode.workspace, { getConfiguration });
      await vi.advanceTimersByTimeAsync(10_000);
      recorded.fireDocumentChanged({
        uri: vscode.Uri.parse(`${workspaceUri}/src/app.html`),
        languageId: "html",
      } as never);
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(harness.clients).toHaveLength(4));
      await vi.waitFor(() => expect(manager.sessions).toEqual([
        expect.objectContaining({ client: harness.clients[3]?.raw, availability: "active" }),
      ]));

      await manager.stop();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("keeps an unavailable workspace recovery isolated from a disjoint slow root", async () => {
    vi.useFakeTimers();
    try {
      const workspaceA = "file:///work/a";
      const workspaceB = "file:///work/b";
      const { vscode, recorded } = createVscodeApi({
        workspaceFolders: [
          { name: "a", uri: workspaceA },
          { name: "b", uri: workspaceB },
        ],
        files: {
          [`${workspaceA}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
          [`${workspaceB}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        },
      });
      let workspaceAAttempts = 0;
      const harness = createClientHarness(new Map([
        [workspaceA, workspaceStatus("app-world")],
        [workspaceB, workspaceStatus("app-world")],
      ]), {
        clientStart: (workspaceUri) => workspaceUri === workspaceA && workspaceAAttempts++ < 3
          ? Promise.reject(new Error("workspace A Worker failed"))
          : undefined,
      });
      const manager = createManager(vscode, harness);
      await manager.start(stubExtensionContext(vscode));
      const workspaceBClient = harness.clients.find((client) => client.workspaceUri === workspaceB)!;
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(2_000);
      await vi.waitFor(() => expect(workspaceAAttempts).toBe(3));
      expect(manager.sessions).toEqual([
        expect.objectContaining({ client: workspaceBClient.raw, availability: "active" }),
      ]);

      workspaceBClient.sendRequest.mockReset();
      workspaceBClient.sendRequest.mockImplementation(() => new Promise<never>(() => undefined));
      recorded.fireDocumentChanged({
        uri: vscode.Uri.parse(`${workspaceA}/src/app.html`),
        languageId: "html",
      } as never);
      await vi.advanceTimersByTimeAsync(0);
      await vi.waitFor(() => expect(manager.sessions).toHaveLength(2));

      expect(manager.sessions).toEqual(expect.arrayContaining([
        expect.objectContaining({ workspace: expect.objectContaining({ uri: workspaceA }) }),
        expect.objectContaining({ client: workspaceBClient.raw, workspace: expect.objectContaining({ uri: workspaceB }) }),
      ]));
      expect(workspaceBClient.sendRequest).not.toHaveBeenCalled();

      await manager.stop();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("cancels client-free recovery timers during shutdown", async () => {
    vi.useFakeTimers();
    try {
      const workspaceUri = "file:///work/app";
      const { vscode } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: workspaceUri }],
        files: {
          [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        },
      });
      const harness = createClientHarness(new Map([
        [workspaceUri, workspaceStatus("app-world")],
      ]));
      harness.createClient.mockImplementation(() => {
        throw new Error("factory remains unavailable");
      });
      const manager = createManager(vscode, harness);

      await manager.start(stubExtensionContext(vscode));
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      await manager.stop();
      expect(vi.getTimerCount()).toBe(0);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(harness.createClient).toHaveBeenCalledOnce();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  test("uses native config to recover and retain a session without an app world", async () => {
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "candidate", uri: "file:///work/candidate" }],
      files: {
        "file:///work/candidate/src/main.ts": "export class App {}",
      },
    });
    const statusByWorkspace = new Map([
      ["file:///work/candidate", workspaceStatus("outside-aurelia")],
    ]);
    const harness = createClientHarness(statusByWorkspace);
    const manager = createManager(vscode, harness);

    await manager.start(stubExtensionContext(vscode));
    expect(manager.sessions).toEqual([]);
    expect(harness.clients).toEqual([]);
    const configWatcher = recorded.fileWatchers.find((watcher) => watcher.globPattern === "**/aurelia.project.json")!;

    const configUri = vscode.Uri.parse("file:///work/candidate/aurelia.project.json");
    recorded.setFile(configUri.toString(), JSON.stringify({ version: 1 }));
    statusByWorkspace.set("file:///work/candidate", workspaceStatus("outside-aurelia", {
      nativeProjectConfigurationUris: [configUri.toString()],
    }));
    configWatcher.fireCreate(configUri);
    await vi.waitFor(() => expect(manager.sessions).toHaveLength(1));
    expect(manager.sessions[0]?.activationEvidence).toBe("native-project-configuration");

    configWatcher.fireChange(configUri);
    await vi.waitFor(() => expect(harness.clients[0]?.sendNotification).toHaveBeenCalledWith(
      "workspace/didChangeWatchedFiles",
      { changes: [{ uri: configUri.toString(), type: 2 }] },
    ));

    statusByWorkspace.set("file:///work/candidate", workspaceStatus("outside-aurelia"));
    recorded.deleteFile(configUri.toString());
    configWatcher.fireDelete(configUri);
    await vi.waitFor(() => expect(manager.sessions).toHaveLength(0));
    expect(harness.clients[0]?.sendNotification).toHaveBeenCalledWith(
      "workspace/didChangeWatchedFiles",
      { changes: [{ uri: configUri.toString(), type: 3 }] },
    );

    await manager.stop();
    expect(configWatcher.disposed).toBe(true);
  });

  test("records the initial workspace-status error beside a valid outside-Aurelia result and a healthy sibling", async () => {
    const roots = ["a-outside", "b-broken", "c-healthy"].map((name) => ({ name, uri: `file:///work/${name}` }));
    const { vscode } = createVscodeApi({
      workspaceFolders: roots,
      files: Object.fromEntries(roots.map(({ uri }) => [
        `${uri}/package.json`, JSON.stringify({ dependencies: { aurelia: "latest" } }),
      ])),
    });
    const broken = roots[1]!.uri;
    vscode.window.activeTextEditor = { document: { uri: vscode.Uri.parse(`${broken}/app.html`), languageId: "html" } } as never;
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (uri) => {
        if (uri === broken) throw Object.assign(new Error("private message"), { code: -32603 });
        return workspaceStatus(uri === roots[0]!.uri ? "outside-aurelia" : "app-world");
      },
    });
    const supportReport = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const manager = createManager(vscode, harness, supportReport);
    try {
      await manager.start(stubExtensionContext(vscode));
      expect(manager.sessions.map((session) => session.workspace.uri)).toEqual([roots[2]!.uri]);
      const report = await supportReport.createReport() as any;
      expect(report.firstWorkspaceStartupFailure).toEqual({
        workspaceId: report.workspace.activeDocument.workspaceId,
        activationEvidence: "package-manifest", stage: "workspace-status", code: -32603,
        recordedAt: expect.any(String), nextSuccessfulStart: null,
      });
      expect(report.client.sessions[0].workspaceId).not.toBe(report.workspace.activeDocument.workspaceId);
      expect(JSON.stringify(report)).not.toMatch(/b-broken|private message|file:\/\/\/work/u);
    } finally {
      await manager.stop();
      supportReport.dispose();
    }
  });

  test("does not retain an automatic candidate without semantic confirmation", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "candidate", uri: "file:///work/candidate" }],
      files: {
        "file:///work/candidate/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const harness = createClientHarness(new Map([
      ["file:///work/candidate", null],
    ]));
    const supportReport = new SupportReportService(stubExtensionContext(vscode), vscode as unknown as VscodeApi, {
      transportMode: "worker", readLogTails: async () => ({ tails: [], failures: [] }),
    });
    const manager = createManager(vscode, harness, supportReport);

    await manager.start(stubExtensionContext(vscode));

    expect(manager.sessions).toEqual([]);
    expect(harness.clients).toHaveLength(1);
    expect(harness.clients[0]?.stop).toHaveBeenCalledTimes(1);
    expect((await supportReport.createReport()).firstWorkspaceStartupFailure).toBeNull();
    await manager.stop();
  });

  test("starts scoped clients for disjoint roots and leaves untitled/out-of-root documents unclaimed", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [
        { name: "app", uri: "file:///work/app" },
        { name: "library", uri: "file:///work/library" },
        { name: "plain", uri: "file:///work/plain" },
      ],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
        "file:///work/library/package.json": JSON.stringify({ peerDependencies: { "@aurelia/runtime-html": "latest" } }),
        "file:///work/plain/src/view.html": "<template></template>",
      },
    });
    const harness = createClientHarness(new Map([
      ["file:///work/app", workspaceStatus("app-world")],
      ["file:///work/library", workspaceStatus("resource-library-authoring")],
    ]));
    const manager = createManager(vscode, harness);

    await manager.start(stubExtensionContext(vscode));

    expect(manager.sessions.map((session) => session.workspace.name)).toEqual(["app", "library"]);
    expect(harness.clients).toHaveLength(2);
    for (const client of harness.clients) {
      expect(client.options.workspaceFolder?.uri.toString()).toBe(client.workspaceUri);
      expect(client.options.diagnosticPullOptions).toEqual({ onChange: false, onFocus: true });
      expect(client.options.documentSelector).not.toContainEqual(expect.objectContaining({ scheme: "untitled" }));
      expect(client.options.documentSelector).toContainEqual(expect.objectContaining({
        scheme: "file",
        pattern: expect.objectContaining({ baseUri: client.workspaceUri, pattern: "**/*" }),
      }));
      for (const language of ["jsonc", "json"]) {
        expect(client.options.documentSelector).not.toContainEqual(expect.objectContaining({
          scheme: "file",
          language,
          pattern: expect.objectContaining({ baseUri: client.workspaceUri, pattern: "**/*" }),
        }));
        expect(client.options.documentSelector).toContainEqual(expect.objectContaining({
          scheme: "file",
          language,
          pattern: expect.objectContaining({
            baseUri: client.workspaceUri,
            pattern: "**/aurelia.project.json",
          }),
        }));
      }
      expect(client.options.synchronize?.fileEvents).toEqual([
        expect.objectContaining({
          globPattern: expect.objectContaining({
            pattern: "**/*.{html,css,json,ts,tsx,js,jsx,mts,cts,mjs,cjs}",
          }),
        }),
      ]);
    }
    expect(manager.clientForUri("file:///work/app/src/main.ts")).toBe(harness.clients[0]?.raw);
    expect(manager.clientForUri("file:///work/library/src/card.html")).toBe(harness.clients[1]?.raw);
    expect(manager.clientForUri("file:///elsewhere/view.html")).toBeUndefined();
    expect(manager.clientForUri("untitled:Untitled-1")).toBeUndefined();

    await manager.stop();
    expect(harness.clients.every((client) => client.stop.mock.calls.length === 1)).toBe(true);
  });

  test("treats nested off as a hard subtree boundary and replaces the owning session when it changes", async () => {
    const configuration: Record<string, Record<string, unknown>> = {
      "file:///work/repo/packages/disabled": { "aurelia.activationMode": "off" },
      "file:///work/repo/packages/disabled/examples/reentry": { "aurelia.activationMode": "on" },
    };
    const { vscode } = createVscodeApi({
      workspaceFolders: [
        { name: "outer", uri: "file:///work/repo" },
        { name: "disabled", uri: "file:///work/repo/packages/disabled" },
        { name: "reentry", uri: "file:///work/repo/packages/disabled/examples/reentry" },
      ],
      files: {
        "file:///work/repo/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
        "file:///work/repo/packages/disabled/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
        "file:///work/repo/packages/disabled/examples/reentry/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
      workspaceConfiguration: configuration,
    });
    const harness = createClientHarness(new Map([
      ["file:///work/repo", workspaceStatus("app-world")],
    ]));
    const manager = createManager(vscode, harness);

    await manager.start(stubExtensionContext(vscode));

    expect(manager.sessions).toHaveLength(1);
    expect(manager.sessions[0]?.excludedFolders.map((folder) => folder.name)).toEqual(["disabled"]);
    expect(harness.clients[0]?.options.initializationOptions).toEqual({
      excludedWorkspaceRootUris: ["file:///work/repo/packages/disabled"],
      projectRootHintUris: ["file:///work/repo"],
      projectConfigurationParserDiagnostics: "client",
      typeScriptProgramDiagnostics: "client",
      clientRegistersRename: true,
      watchImpact: "aurelia-watch-impact/1",
      hoverPolicy: "aurelia-hover-policy/1",
    });
    expect(manager.clientForUri("file:///work/repo/src/main.ts")).toBe(harness.clients[0]?.raw);
    expect(manager.clientForUri("file:///work/repo/packages/disabled/src/main.ts")).toBeUndefined();
    expect(manager.clientForUri("file:///work/repo/packages/disabled/examples/reentry/src/main.ts")).toBeUndefined();

    configuration["file:///work/repo/packages/disabled"] = { "aurelia.activationMode": "auto" };
    await manager.reconcile();

    expect(harness.clients).toHaveLength(2);
    expect(harness.clients[0]?.stop).toHaveBeenCalledOnce();
    expect(harness.clients[0]!.stop.mock.invocationCallOrder[0]).toBeLessThan(
      harness.clients[1]!.start.mock.invocationCallOrder[0]!,
    );
    expect(manager.sessions).toHaveLength(1);
    expect(manager.sessions[0]?.excludedFolders).toEqual([]);
    expect(harness.clients[1]?.options.initializationOptions).toEqual({
      excludedWorkspaceRootUris: [],
      projectRootHintUris: [
        "file:///work/repo",
        "file:///work/repo/packages/disabled",
        "file:///work/repo/packages/disabled/examples/reentry",
      ],
      projectConfigurationParserDiagnostics: "client",
      typeScriptProgramDiagnostics: "client",
      clientRegistersRename: true,
      watchImpact: "aurelia-watch-impact/1",
      hoverPolicy: "aurelia-hover-policy/1",
    });
    expect(manager.clientForUri("file:///work/repo/packages/disabled/src/main.ts")).toBe(harness.clients[1]?.raw);
    await manager.stop();
  });

  test("does not offer a missing or non-directory workspace folder as live semantic root evidence", async () => {
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [
        { name: "outer", uri: "file:///work/repo" },
        { name: "stale", uri: "file:///work/repo/packages/stale" },
        { name: "file", uri: "file:///work/repo/packages/replaced-by-file" },
      ],
      files: {
        "file:///work/repo/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
        "file:///work/repo/packages/replaced-by-file": "not a directory",
      },
    });
    recorded.deleteFile("file:///work/repo/packages/stale");
    const harness = createClientHarness(new Map([
      ["file:///work/repo", workspaceStatus("app-world")],
    ]));
    const manager = createManager(vscode, harness);

    await manager.start(stubExtensionContext(vscode));

    expect(manager.sessions).toHaveLength(1);
    expect(harness.clients[0]?.options.initializationOptions).toEqual({
      excludedWorkspaceRootUris: [],
      projectRootHintUris: ["file:///work/repo"],
      projectConfigurationParserDiagnostics: "client",
      typeScriptProgramDiagnostics: "client",
      clientRegistersRename: true,
      watchImpact: "aurelia-watch-impact/1",
      hoverPolicy: "aurelia-hover-policy/1",
    });
    await manager.stop();
  });

  test("does not serialize workspace reconciliation behind server process retirement", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const stopGate = deferred<void>();
    const harness = createClientHarness(new Map([
      ["file:///work/app", workspaceStatus("app-world")],
    ]), {
      clientStop: () => stopGate.promise,
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));

    vscode.workspace.workspaceFolders?.splice(0, 1);
    const reconciliation = manager.reconcile();
    const reconciled = await Promise.race([
      reconciliation.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 100)),
    ]);

    expect(reconciled).toBe(true);
    expect(manager.sessions).toEqual([]);
    expect(harness.clients[0]?.stop).toHaveBeenCalledWith(30_000);

    stopGate.resolve(undefined);
    await manager.stop();
  });

  test("retains semantic ownership while overlapping session replacements are unpublished", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
        "file:///work/app/packages/nested/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const firstReplacementStart = deferred<void>();
    const secondReplacementStart = deferred<void>();
    const harness = createClientHarness(new Map([
      ["file:///work/app", workspaceStatus("app-world")],
    ]), {
      clientStart: (_workspaceUri, clientIndex) => clientIndex === 1
        ? firstReplacementStart.promise
        : clientIndex === 2
          ? secondReplacementStart.promise
          : undefined,
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const documentUri = "file:///work/app/src/main.ts";
    expect(manager.semanticSessionStateForUri(documentUri)).toBe(AureliaSemanticSessionState.Active);

    vscode.workspace.workspaceFolders?.push({
      name: "nested",
      index: 1,
      uri: vscode.Uri.parse("file:///work/app/packages/nested"),
    });
    const first = manager.reconcile();
    await vi.waitFor(() => expect(harness.clients).toHaveLength(2));
    await vi.waitFor(() => expect(manager.sessions).toEqual([]));
    expect(manager.semanticSessionStateForUri(documentUri)).toBe(AureliaSemanticSessionState.Transitioning);

    const second = manager.reconcile();
    await first;
    await vi.waitFor(() => expect(harness.clients).toHaveLength(3));
    expect(manager.sessions).toEqual([]);
    expect(manager.semanticSessionStateForUri(documentUri)).toBe(AureliaSemanticSessionState.Transitioning);

    firstReplacementStart.resolve(undefined);
    secondReplacementStart.resolve(undefined);
    await second;
    expect(manager.semanticSessionStateForUri(documentUri)).toBe(AureliaSemanticSessionState.Active);
    await manager.stop();
  });

  test("rejects a false-positive outer candidate before assigning its nested Aurelia workspace", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [
        { name: "outer", uri: "file:///work/repo" },
        { name: "inner", uri: "file:///work/repo/packages/app" },
      ],
      files: {
        "file:///work/repo/package.json": JSON.stringify({ devDependencies: { "@aurelia/testing": "latest" } }),
        "file:///work/repo/packages/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const harness = createClientHarness(new Map([
      ["file:///work/repo", workspaceStatus("outside-aurelia")],
      ["file:///work/repo/packages/app", workspaceStatus("app-world")],
    ]));
    const manager = createManager(vscode, harness);

    await manager.start(stubExtensionContext(vscode));

    expect(harness.clients).toHaveLength(2);
    expect(harness.clients[0]?.stop).toHaveBeenCalledTimes(1);
    expect(manager.sessions.map((session) => session.workspace.name)).toEqual(["inner"]);
    expect(manager.clientForUri("file:///work/repo/packages/app/src/main.ts")).toBe(harness.clients[1]?.raw);
    await manager.stop();
  });

  test("hands a rejected outer topology to its nested workspace without reconfirming a disjoint session", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [
        { name: "repo", uri: "file:///work/repo" },
        { name: "app", uri: "file:///work/repo/packages/app" },
        { name: "other", uri: "file:///work/other" },
      ],
      files: {
        "file:///work/repo/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
        "file:///work/repo/packages/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
        "file:///work/other/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const statusByWorkspace = new Map([
      ["file:///work/repo", workspaceStatus("app-world", { fingerprint: "repo:g1" })],
      ["file:///work/repo/packages/app", workspaceStatus("app-world", { fingerprint: "app:g1" })],
      ["file:///work/other", workspaceStatus("app-world", { fingerprint: "other:g1" })],
    ]);
    const harness = createClientHarness(statusByWorkspace);
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);
    const topology = vi.fn();
    facade.onAnalysisChanged(topology);
    const outer = harness.clients.find((client) => client.workspaceUri === "file:///work/repo")!;
    const disjoint = harness.clients.find((client) => client.workspaceUri === "file:///work/other")!;

    statusByWorkspace.set("file:///work/repo", workspaceStatus("outside-aurelia", { fingerprint: "repo:g2" }));
    outer.emit("aurelia/analysisChanged", { fingerprint: "repo:g2", changeKind: "topology" });

    await vi.waitFor(() => expect(manager.sessions.map((session) => session.workspace.name).sort())
      .toEqual(["app", "other"]));
    expect(topology).not.toHaveBeenCalled();
    expect(disjoint.sendRequest).toHaveBeenCalledTimes(1);
    expect(disjoint.stop).not.toHaveBeenCalled();
    expect(outer.stop).toHaveBeenCalledTimes(1);

    facade.dispose();
    await manager.stop();
  });

  test("retains an open deleted native config and retires after close returns authority to the missing file", async () => {
    const configUri = "file:///work/configured/aurelia.project.json";
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "configured", uri: "file:///work/configured" }],
      files: { [configUri]: JSON.stringify({ version: 1 }) },
      openDocuments: [{ uri: configUri, languageId: "json", text: JSON.stringify({ version: 1 }) }],
    });
    const statusByWorkspace = new Map([
      ["file:///work/configured", workspaceStatus("outside-aurelia", {
        fingerprint: "config:g1",
        nativeProjectConfigurationUris: [configUri],
      })],
    ]);
    const harness = createClientHarness(statusByWorkspace);
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);
    facade.onAnalysisChanged(() => {});
    const client = harness.clients[0]!;

    recorded.deleteFile(configUri);
    statusByWorkspace.set("file:///work/configured", workspaceStatus("outside-aurelia", {
      fingerprint: "config:g2",
      nativeProjectConfigurationUris: [configUri],
    }));
    client.emit("aurelia/analysisChanged", { fingerprint: "config:g2", changeKind: "topology" });
    await vi.waitFor(() => expect(client.sendRequest).toHaveBeenCalledTimes(2));
    expect(manager.sessions).toHaveLength(1);
    expect(client.sendRequest).toHaveBeenLastCalledWith("aurelia/workspaceStatus", {
      projectAnalysisScope: "first-aurelia",
      nativeProjectConfigurationUris: [configUri],
    }, expect.anything());

    recorded.fireDocumentClosed(vscode.workspace.textDocuments[0]!);
    statusByWorkspace.set("file:///work/configured", workspaceStatus("outside-aurelia", {
      fingerprint: "config:g3",
    }));
    client.emit("aurelia/analysisChanged", { fingerprint: "config:g3", changeKind: "topology" });
    await vi.waitFor(() => expect(manager.sessions).toHaveLength(0));
    expect(client.sendRequest).toHaveBeenLastCalledWith("aurelia/workspaceStatus", {
      projectAnalysisScope: "first-aurelia",
      nativeProjectConfigurationUris: [],
    }, expect.anything());

    facade.dispose();
    await manager.stop();
  });

  test("reconciles project-shape withdrawal, explicit off, and newly added workspace folders", async () => {
    const configuration: Record<string, Record<string, unknown>> = {};
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "first", uri: "file:///work/first" }],
      files: {
        "file:///work/first/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
      workspaceConfiguration: configuration,
    });
    const statusByWorkspace = new Map([
      ["file:///work/first", workspaceStatus("app-world")],
      ["file:///work/second", workspaceStatus("aurelia-package-inspection")],
    ]);
    const harness = createClientHarness(statusByWorkspace);
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    expect(manager.sessions).toHaveLength(1);

    statusByWorkspace.set("file:///work/first", workspaceStatus("outside-aurelia"));
    recorded.deleteFile("file:///work/first/package.json");
    const packageWatcher = recorded.fileWatchers.find((watcher) => watcher.globPattern === "**/package.json")!;
    packageWatcher.fireDelete(vscode.Uri.parse("file:///work/first/node_modules/aurelia/package.json"));
    await Promise.resolve();
    expect(harness.clients[0]?.sendNotification).not.toHaveBeenCalled();
    packageWatcher.fireDelete(vscode.Uri.parse("file:///work/first/package.json"));
    await vi.waitFor(() => expect(manager.sessions).toHaveLength(0));
    expect(harness.clients[0]?.sendNotification).toHaveBeenCalledWith(
      "workspace/didChangeWatchedFiles",
      { changes: [{ uri: "file:///work/first/package.json", type: 3 }] },
    );
    expect(harness.clients[0]!.sendNotification.mock.invocationCallOrder[0]).toBeLessThan(
      harness.clients[0]!.sendRequest.mock.invocationCallOrder.at(-1)!,
    );

    vscode.workspace.workspaceFolders?.push({
      name: "second",
      index: 1,
      uri: vscode.Uri.parse("file:///work/second"),
    });
    recorded.setFile(
      "file:///work/second/package.json",
      JSON.stringify({ peerDependencies: { "@aurelia/runtime-html": "latest" } }),
    );
    await manager.reconcile();
    expect(manager.sessions.map((session) => session.workspace.name)).toEqual(["second"]);

    configuration["file:///work/second"] = { "aurelia.activationMode": "off" };
    await manager.reconcile();
    expect(manager.sessions).toHaveLength(0);
    await manager.stop();
  });

  test("reconfirms source-only admission on save and withdraws a rejected session", async () => {
    vi.useFakeTimers();
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "source", uri: "file:///work/source" }],
      openDocuments: [{
        uri: "file:///work/source/src/main.ts",
        languageId: "typescript",
        text: 'import { Aurelia } from "aurelia";',
      }],
    });
    const statusByWorkspace = new Map([
      ["file:///work/source", workspaceStatus("app-world")],
    ]);
    const harness = createClientHarness(statusByWorkspace);
    const manager = createManager(vscode, harness);
    try {
      await manager.start(stubExtensionContext(vscode));
      expect(manager.sessions[0]?.activationEvidence).toBe("open-source-document");

      statusByWorkspace.set("file:///work/source", workspaceStatus("outside-aurelia"));
      const document = vscode.workspace.textDocuments[0]!;
      document.text = "export const value = 1;";
      recorded.fireDocumentSaved(document);
      await vi.advanceTimersByTimeAsync(300);

      expect(manager.sessions).toHaveLength(0);
    } finally {
      await manager.stop();
      vi.useRealTimers();
    }
  });

  test.each(["retained", "notification-failed", "unconfirmed", "retired", "superseded", "cancelled", "missing", "different"] as const)(
    "hover crosses both an activation-file event and a source write: %s", async outcome => {
      const root = "file:///work/app";
      const manifest = root + "/package.json";
      const view = root + "/card.html";
      const { vscode, recorded } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: root }],
        files: { [manifest]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
        openDocuments: [{ uri: view, languageId: "html", text: '<level-meter amount.bind="score"></level-meter>' }],
      });
      const entered = deferred<void>(), release = deferred<void>();
      const harness = createClientHarness(new Map(), {
        workspaceStatus: async (_uri, index) => {
          if (index === 1) {
            entered.resolve();
            await release.promise;
            if (outcome === "unconfirmed") return null;
            if (outcome === "retired") return workspaceStatus("outside-aurelia");
          }
          return workspaceStatus("app-world");
        },
        clientNotification: () => { if (outcome === "notification-failed") throw new Error("not delivered"); },
      });
      const manager = createManager(vscode, harness);
      const cancel = testCancellationToken();
      await manager.start(stubExtensionContext(vscode));
      try {
        const client = harness.clients[0]!;
        const m = client.options.middleware!;
        const watcher = recorded.fileWatchers.find(event => event.globPattern === "**/package.json")!;
        const send = vi.fn(async () => {});
        const old = { contents: "old" }, fresh = { contents: "fresh" };
        const next = vi.fn(async () => {
          if (next.mock.calls.length > 1) return fresh;
          if (outcome !== "missing") watcher.fireChange(vscode.Uri.parse(manifest));
          await m.workspace!.didChangeWatchedFile!({ uri: manifest, type: outcome === "different" ? 1 : 2 }, send);
          await m.workspace!.didChangeWatchedFile!({ uri: root + "/meter.ts", type: 2 }, send);
          return old;
        });
        const read = m.provideHover!(vscode.workspace.textDocuments[0] as never, {} as never,
          cancel.token as never, next as never);
        if (outcome !== "missing") {
          await entered.promise;
          expect(next).toHaveBeenCalledOnce();
          if (outcome === "cancelled") cancel.cancel();
          if (outcome === "superseded") await manager.reconcile();
        }
        release.resolve();
        expect(await read).toBe(outcome === "retained" ? fresh : null);
        expect(next).toHaveBeenCalledTimes(outcome === "retained" ? 2 : 1);
        if (outcome === "retired") expect(manager.clientForUri(view)).toBeUndefined();
        expect(send).toHaveBeenCalledOnce(); // no global event forwarded by the SDK
        expect(client.sendNotification).toHaveBeenCalledTimes(outcome === "missing" ? 0 : outcome === "superseded" ? 2 : 1);
      } finally {
        release.resolve();
        await manager.stop();
      }
    },
  );

  test.each(["delivered", "before-delivery", "extra-sdk", "other-root", "first-failed", "last-unconfirmed", "cancelled"] as const)(
    "a second package event overtakes admission during a held hover: %s", async outcome => {
      const { vscode, recorded } = twoWorkspaceApi();
      const root = "file:///work/a";
      const manifest = root + "/package.json";
      const document = { uri: vscode.Uri.parse(root + "/card.html"), languageId: "html", text: "<p>card</p>" };
      vscode.workspace.textDocuments.push(document as never);
      const release = deferred<void>(), entered = deferred<void>();
      const harness = createClientHarness(new Map(), {
        workspaceStatus: async (_uri, index) => {
          if (index >= 2) {
            entered.resolve();
            await release.promise;
            if (outcome === "last-unconfirmed") return null;
          }
          return workspaceStatus("app-world");
        },
        clientNotification: (_uri, _method, _params, index) => {
          if (!index && outcome === "first-failed") throw new Error("not delivered");
        },
      });
      const manager = createManager(vscode, harness);
      const cancel = testCancellationToken();
      await manager.start(stubExtensionContext(vscode));
      try {
        const [a, b] = harness.clients;
        const watcher = recorded.fileWatchers.find(event => event.globPattern === "**/package.json")!;
        const send = vi.fn(async () => {});
        const notify = (client = a!, uri = manifest) =>
          client.options.middleware!.workspace!.didChangeWatchedFile!({ uri, type: 2 }, send);
        const find = vscode.workspace.findFiles;
        let repeat = outcome !== "before-delivery";
        // The global sender has posted the first change. Its preflight
        // has not finished when the next change arrives.
        vscode.workspace.findFiles = async (...args) => {
          if (repeat) {
            repeat = false;
            const other = outcome === "other-root";
            const uri = other ? "file:///work/b/package.json" : manifest;
            watcher.fireChange(vscode.Uri.parse(uri));
            await notify(other ? b : a, uri);
            if (outcome === "extra-sdk") await notify();
          }
          return find(...args);
        };
        const next = vi.fn(async () => {
          if (next.mock.calls.length > 1) return { contents: "fresh" };
          watcher.fireChange(vscode.Uri.parse(manifest));
          if (outcome === "before-delivery") watcher.fireChange(vscode.Uri.parse(manifest));
          await notify();
          if (outcome === "before-delivery") await notify();
          return { contents: "old" };
        });
        const read = a!.options.middleware!.provideHover!(document as never, {} as never, cancel.token as never, next as never);
        await entered.promise;
        expect(next).toHaveBeenCalledOnce();
        if (outcome === "cancelled") cancel.cancel();
        release.resolve();
        const recovered = outcome === "delivered";
        expect(await read).toEqual(recovered ? { contents: "fresh" } : null);
        expect(next).toHaveBeenCalledTimes(recovered ? 2 : 1);
        expect(a!.sendNotification).toHaveBeenCalledTimes(outcome === "before-delivery" ? 1 : 2);
        expect(b!.sendNotification).toHaveBeenCalledTimes(outcome === "other-root" ? 1 : 0);
        expect(send).not.toHaveBeenCalled();
      } finally {
        release.resolve();
        await manager.stop();
      }
    },
  );

  test.each([
    "same", "repeat", "type", "draft", "denied", "unconfirmed", "cancel", "reopen", "switch", "policy", "handoff", "retry-edit",
  ] as const)(
    "only a live active hover may ask again after a slow confirmed admission: %s", async outcome => {
      const { vscode, recorded } = twoWorkspaceApi();
      const root = "file:///work/a";
      const uri = root + "/card.html";
      const manifest = root + "/package.json";
      const document = { uri: vscode.Uri.parse(uri), languageId: "html", version: 1, text: "<p>${total}</p>" };
      vscode.workspace.textDocuments.push(document as never);
      const selected = { document };
      recorded.fireActiveTextEditorChanged(selected);
      const checking = deferred<void>(), release = deferred<void>();
      const harness = createClientHarness(new Map(), {
        workspaceStatus: async (_uri, index) => {
          if (index >= 2) {
            checking.resolve();
            await release.promise;
            if (outcome === "denied") return workspaceStatus("outside-aurelia");
            if (outcome === "unconfirmed") return null;
          }
          return workspaceStatus("app-world");
        },
      });
      const manager = createManager(vscode, harness);
      await manager.start(stubExtensionContext(vscode));
      vi.useFakeTimers();
      try {
        const cancel = testCancellationToken();
        const m = harness.clients[0]!.options.middleware!;
        const watcher = recorded.fileWatchers.find(event => event.globPattern === "**/package.json")!;
        const notify = async (target: string) => m.workspace!.didChangeWatchedFile!({ uri: target, type: 2 }, async () => {});
        if (outcome === "repeat") {
          // A single rewrite can issue two notices before a busy status
          // runs. Only the second retained admission can release the hover.
          const find = vscode.workspace.findFiles;
          vscode.workspace.findFiles = async (...args) => {
            vscode.workspace.findFiles = find;
            watcher.fireChange(vscode.Uri.parse(manifest));
            await notify(manifest);
            return find(...args);
          };
        }
        const crossing = outcome === "type" || outcome === "draft";
        const old = { contents: "total: number" };
        const fresh = { contents: crossing ? "total: string" : "total: number" };
        const next = vi.fn(async () => {
          if (next.mock.calls.length > 1) {
            if (outcome === "retry-edit") await notify(root + "/card.ts");
            return fresh;
          }
          watcher.fireChange(vscode.Uri.parse(manifest));
          await notify(manifest);
          if (outcome === "type") await notify(root + "/card.ts");
          if (outcome === "draft") {
            const text = "export class Card { total = 'one'; }";
            await m.didChange!({
              document: { uri: vscode.Uri.parse(root + "/card.ts"), version: 2, languageId: "typescript" },
              contentChanges: [{ text }],
            } as never, async () => {});
          }
          return old;
        });
        const read = Promise.resolve(m.provideHover!(document as never, {} as never, cancel.token as never, next as never));
        const finished = vi.fn();
        void read.then(finished);
        await checking.promise;
        await vi.advanceTimersByTimeAsync(1_650);
        expect(finished).not.toHaveBeenCalled();
        expect(next).toHaveBeenCalledOnce();
        if (outcome === "cancel") cancel.cancel();
        if (outcome === "switch") {
          recorded.fireActiveTextEditorChanged(undefined);
          recorded.fireActiveTextEditorChanged(selected);
        }
        if (outcome === "reopen") {
          await m.didClose!(document as never, async () => {});
          await m.didOpen!(document as never, async () => {});
        }
        if (outcome === "policy") recorded.fireConfigurationChanged("aurelia.routerComparison", root);
        if (outcome === "handoff") await notify(root + "/other.ts");
        if (["cancel", "switch", "reopen", "policy", "handoff"].includes(outcome)) {
          // Neither cancellation nor supersession waits for the busy Worker.
          await vi.advanceTimersByTimeAsync(0);
          expect(finished).toHaveBeenCalledWith(null);
        }
        release.resolve();
        await vi.advanceTimersByTimeAsync(0);
        const recovered = crossing || outcome === "same" || outcome === "repeat";
        expect(await read).toBe(recovered ? fresh : null);
        expect(next).toHaveBeenCalledTimes(recovered || outcome === "retry-edit" ? 2 : 1);
      } finally {
        release.resolve();
        await manager.stop();
        vi.useRealTimers();
      }
    },
  );

  test("preserves a package topology change when a newer reconciliation supersedes its request", async () => {
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const harness = createClientHarness(new Map([
      ["file:///work/app", workspaceStatus("app-world")],
    ]));
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const packageWatcher = recorded.fileWatchers.find((watcher) => watcher.globPattern === "**/package.json")!;

    packageWatcher.fireChange(vscode.Uri.parse("file:///work/app/package.json"));
    recorded.fireWorkspaceFoldersChanged();

    await vi.waitFor(() => expect(harness.clients[0]?.sendNotification).toHaveBeenCalledWith(
      "workspace/didChangeWatchedFiles",
      { changes: [{ uri: "file:///work/app/package.json", type: 2 }] },
    ));
    await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalledTimes(2));
    expect(harness.clients[0]!.sendNotification.mock.invocationCallOrder[0]).toBeLessThan(
      harness.clients[0]!.sendRequest.mock.invocationCallOrder[1]!,
    );
    await manager.stop();
  });

  test("reconciles a topology change without reconfirming a disjoint workspace", async () => {
    const { vscode, recorded } = twoWorkspaceApi();
    const harness = createClientHarness(new Map([
      ["file:///work/a", workspaceStatus("app-world")],
      ["file:///work/b", workspaceStatus("app-world")],
    ]));
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const [workspaceA, workspaceB] = harness.clients;
    workspaceA!.sendRequest.mockClear();
    workspaceA!.sendNotification.mockClear();
    workspaceB!.sendRequest.mockClear();
    workspaceB!.sendNotification.mockClear();
    const packageWatcher = recorded.fileWatchers.find((watcher) => watcher.globPattern === "**/package.json")!;

    packageWatcher.fireChange(vscode.Uri.parse("file:///work/a/package.json"));

    await vi.waitFor(() => expect(workspaceA!.sendNotification).toHaveBeenCalledWith(
      "workspace/didChangeWatchedFiles",
      { changes: [{ uri: "file:///work/a/package.json", type: 2 }] },
    ));
    await vi.waitFor(() => expect(workspaceA!.sendRequest).toHaveBeenCalledWith(
      "aurelia/workspaceStatus",
      { projectAnalysisScope: "first-aurelia", nativeProjectConfigurationUris: [] },
      expect.anything(),
    ));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(workspaceB!.sendNotification).not.toHaveBeenCalled();
    expect(workspaceB!.sendRequest).not.toHaveBeenCalled();
    expect(manager.sessions.map((session) => session.workspace.name)).toEqual(["a", "b"]);

    await manager.stop();
  });

  test("retains a failed package topology notification for the next reconciliation", async () => {
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const harness = createClientHarness(new Map([
      ["file:///work/app", workspaceStatus("app-world")],
    ]), {
      clientNotification: (_workspaceUri, _method, _params, notificationIndex) => {
        if (notificationIndex === 0) throw new Error("notification failed");
      },
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const packageWatcher = recorded.fileWatchers.find((watcher) => watcher.globPattern === "**/package.json")!;

    packageWatcher.fireChange(vscode.Uri.parse("file:///work/app/package.json"));
    await vi.waitFor(() => expect(harness.clients[0]?.sendNotification).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalledTimes(2));
    await manager.reconcile();

    expect(harness.clients[0]?.sendNotification).toHaveBeenCalledTimes(2);
    expect(harness.clients[0]?.sendNotification).toHaveBeenLastCalledWith(
      "workspace/didChangeWatchedFiles",
      { changes: [{ uri: "file:///work/app/package.json", type: 2 }] },
    );
    await manager.stop();
  });

  test("retries only the topology notification that failed across disjoint workspaces", async () => {
    const workspaceA = "file:///work/a";
    const workspaceB = "file:///work/b";
    const { vscode, recorded } = twoWorkspaceApi();
    let failWorkspaceA = true;
    const harness = createClientHarness(new Map([
      [workspaceA, workspaceStatus("app-world")],
      [workspaceB, workspaceStatus("app-world")],
    ]), {
      clientNotification: (workspaceUri, method) => {
        if (
          failWorkspaceA
          && workspaceUri === workspaceA
          && method === "workspace/didChangeWatchedFiles"
        ) {
          throw new Error("workspace A notification failed");
        }
      },
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const packageWatcher = recorded.fileWatchers.find((watcher) => watcher.globPattern === "**/package.json")!;

    packageWatcher.fireChange(vscode.Uri.parse(`${workspaceA}/package.json`));
    packageWatcher.fireChange(vscode.Uri.parse(`${workspaceB}/package.json`));
    await manager.reconcile({ reconfirmExisting: true });

    expect(harness.clients[0]!.sendNotification).toHaveBeenCalledTimes(1);
    expect(harness.clients[1]!.sendNotification).toHaveBeenCalledTimes(1);
    failWorkspaceA = false;

    await manager.reconcile({ reconfirmExisting: true });

    expect(harness.clients[0]!.sendNotification).toHaveBeenCalledTimes(2);
    expect(harness.clients[0]!.sendNotification).toHaveBeenLastCalledWith(
      "workspace/didChangeWatchedFiles",
      { changes: [{ uri: `${workspaceA}/package.json`, type: 2 }] },
    );
    expect(harness.clients[1]!.sendNotification).toHaveBeenCalledTimes(1);
    await manager.stop();
  });

  test("makes every overlapping reconciliation await the state it requested", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const status = workspaceStatus("app-world");
    const firstGate = deferred<WorkspaceStatusResponse | null>();
    const secondGate = deferred<WorkspaceStatusResponse | null>();
    const harness = createClientHarness(new Map([["file:///work/app", status]]), {
      workspaceStatus: (_workspaceUri, requestIndex) => {
        if (requestIndex === 1) return firstGate.promise;
        if (requestIndex === 2) return secondGate.promise;
        return status;
      },
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));

    const first = manager.reconcile({ reconfirmExisting: true });
    await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalledTimes(2));
    let secondSettled = false;
    const second = manager.reconcile({ reconfirmExisting: true }).then(() => {
      secondSettled = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(secondSettled).toBe(false);

    firstGate.resolve(status);
    await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalledTimes(3));
    expect(secondSettled).toBe(false);
    secondGate.resolve(status);
    await Promise.all([first, second]);
    expect(harness.clients[0]?.sendRequest).toHaveBeenCalledTimes(3);
    await manager.stop();
  });

  test("replaces created sessions rolled back while a later candidate is confirming", async () => {
    const { vscode } = twoWorkspaceApi();
    const secondStatus = deferred<WorkspaceStatusResponse | null>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (workspaceUri, _requestIndex, clientIndex) => {
        if (workspaceUri === "file:///work/b" && clientIndex === 1) {
          return secondStatus.promise;
        }
        return workspaceStatus("app-world");
      },
    });
    const manager = createManager(vscode, harness);

    const starting = manager.start(stubExtensionContext(vscode));
    await vi.waitFor(() => expect(manager.sessions.map((session) => session.workspace.name)).toEqual(["a"]));
    await vi.waitFor(() => expect(harness.clients).toHaveLength(2));
    expect(manager.sessions[0]?.client).toBe(harness.clients[0]?.raw);

    const current = manager.reconcile();
    await Promise.all([starting, current]);

    expect(harness.clients).toHaveLength(4);
    expect(harness.clients[0]?.stop).toHaveBeenCalledTimes(1);
    expect(harness.clients[1]?.stop).toHaveBeenCalledTimes(1);
    expect(manager.sessions.map((session) => session.client)).toEqual([
      harness.clients[2]?.raw,
      harness.clients[3]?.raw,
    ]);
    expect(manager.sessions.every((session) =>
      harness.clients.find((client) => client.raw === session.client)?.stop.mock.calls.length === 0
    )).toBe(true);
    await manager.stop();
  });

  test.each(["published", "confirming"])("finishes admitting both roots when a config change in the %s root interrupts startup", async changed => {
    const { vscode, recorded } = twoWorkspaceApi();
    for (const root of ["a", "b"]) recorded.setFile(`file:///work/${root}/aurelia.project.json`, JSON.stringify({ version: 1 }));
    const second = deferred<WorkspaceStatusResponse>();
    const status = workspaceStatus("app-world");
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (_uri, _request, client) => client === 1 ? second.promise : status,
    });
    const manager = createManager(vscode, harness);
    const lifecycle = () => manager.supportState(kind => kind).lifecycle;
    try {
      const starting = manager.start(stubExtensionContext(vscode));
      await vi.waitFor(() => expect(harness.clients[1]?.sendRequest).toHaveBeenCalledOnce());
      // Disjoint searches do not have a fixed winner. Exercise both sides
      // of the publication boundary, regardless of folder order.
      const [published, confirming] = harness.clients;
      expect(published!.workspaceUri).not.toBe(confirming!.workspaceUri);
      expect(manager.sessions.map(session => session.client)).toEqual([published!.raw]);
      const target = changed === "published" ? published! : confirming!;
      const config = vscode.Uri.parse(`${target.workspaceUri}/aurelia.project.json`);
      recorded.setFile(config.toString(), JSON.stringify({ version: 2 }));

      // The watcher must finish the interrupted startup without an explicit
      // manager.reconcile(), which would itself request all roots.
      const watcher = recorded.fileWatchers.find(item => item.globPattern === "**/aurelia.project.json")!;
      watcher.fireChange(config);
      expect(lifecycle().pendingTopologyChangeCount).toBe(1);
      await starting;
      await vi.waitFor(() => expect(lifecycle().pendingTopologyChangeCount).toBe(0));
      expect(manager.sessions.map(session => session.workspace.name)).toEqual(["a", "b"]);
      expect(lifecycle().pendingGlobalReconciliation).toBe(false);
      for (const session of manager.sessions) {
        expect(harness.clients.find(client => client.raw === session.client)!.stop).not.toHaveBeenCalled();
      }
    } finally {
      second.resolve(status);
      await manager.stop();
    }
  });

  test.each(["during", "after"])("routes a config change %s global folder admission", async when => {
    const slow = "file:///work/z";
    const added = "file:///work/a";
    const config = `${added}/aurelia.project.json`;
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "z", uri: slow }],
      files: {
        [`${slow}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        [config]: JSON.stringify({ version: 1 }),
      },
    });
    const status = workspaceStatus("app-world");
    const reconfirm = deferred<WorkspaceStatusResponse>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (uri, request) => uri === slow && request === 2 ? reconfirm.promise : status,
    });
    const manager = createManager(vscode, harness);
    const lifecycle = () => manager.supportState(kind => kind).lifecycle;
    const admissions: number[] = [];
    const observe = (event: Record<string, unknown>) => {
      if (event.source === "workspace-lifecycle" && event.phase === "admitted"
        && event.workspaceUri === added && typeof event.generation === "number") {
        admissions.push(event.generation);
      }
    };
    vi.stubEnv("AURELIA_LS_EXTENSION_HOST_OBSERVATION", "1");
    vi.stubEnv("AURELIA_LS_EXTENSION_HOST_TAIL_OBSERVATION", "1");
    process.on(EXTENSION_HOST_OBSERVATION_EVENT, observe);
    try {
      await manager.start(stubExtensionContext(vscode));
      const existing = harness.clients[0]!;
      vscode.workspace.workspaceFolders!.push({ name: "a", index: 1, uri: vscode.Uri.parse(added) });
      recorded.fireWorkspaceFoldersChanged();
      await vi.waitFor(() => expect(existing.sendRequest).toHaveBeenCalledTimes(2));
      const first = harness.clients[1]!;
      expect(manager.clientForUri(config)).toBe(first.raw);
      expect(lifecycle().pendingGlobalReconciliation).toBe(true);
      const adding = lifecycle().lifecycleGeneration;
      expect(admissions).toEqual([]);

      // Publication alone is not a barrier: the disjoint root still has
      // an outstanding reconfirmation. Vary only when it completes.
      if (when === "after") {
        reconfirm.resolve(status);
        await vi.waitFor(() => expect(lifecycle().pendingGlobalReconciliation).toBe(false));
        expect(admissions).toEqual([adding]);
      }
      const watcher = recorded.fileWatchers.find(item => item.globPattern === "**/aurelia.project.json")!;
      watcher.fireChange(vscode.Uri.parse(config));
      expect(lifecycle().pendingTopologyChangeCount).toBe(1);
      await vi.waitFor(() => expect(lifecycle().pendingTopologyChangeCount).toBe(0));
      expect(manager.clientForUri(slow)).toBe(existing.raw);
      expect(admissions).toEqual([when === "during" ? lifecycle().lifecycleGeneration : adding]);
      if (when === "during") {
        expect(first.stop).toHaveBeenCalledOnce();
        expect(first.sendNotification).not.toHaveBeenCalled();
        expect(harness.clients).toHaveLength(3);
        expect(manager.clientForUri(config)).toBe(harness.clients[2]!.raw);
        expect(harness.clients[2]!.stop).not.toHaveBeenCalled();
      } else {
        expect(first.stop).not.toHaveBeenCalled();
        expect(first.sendNotification).toHaveBeenCalledWith(
          "workspace/didChangeWatchedFiles",
          { changes: [{ uri: config, type: 2 }] },
        );
        expect(manager.clientForUri(config)).toBe(first.raw);
        expect(existing.sendRequest).toHaveBeenCalledTimes(2);
      }
    } finally {
      process.off(EXTENSION_HOST_OBSERVATION_EVENT, observe);
      vi.unstubAllEnvs();
      reconfirm.resolve(status);
      await manager.stop();
    }
  });

  test("replaces a published sibling when primary withdrawal invalidates later reconfirmation", async () => {
    const primaryUri = "file:///work/z-root";
    const secondaryUri = "file:///work/a-root";
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "primary", uri: primaryUri }],
      files: {
        [`${primaryUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        [`${secondaryUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const blockedPrimaryStatus = deferred<WorkspaceStatusResponse | null>();
    const retiredClients = new Set<number>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (workspaceUri, requestIndex, clientIndex) => {
        if (workspaceUri === primaryUri && requestIndex === 2) {
          return blockedPrimaryStatus.promise;
        }
        if (retiredClients.has(clientIndex)) {
          throw new Error("Client is not running");
        }
        return workspaceStatus("app-world");
      },
      clientStop: (_workspaceUri, clientIndex) => {
        retiredClients.add(clientIndex);
      },
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));

    vscode.workspace.workspaceFolders?.push({
      name: "secondary",
      index: 1,
      uri: vscode.Uri.parse(secondaryUri),
    });
    const adding = manager.reconcile({ reconfirmExisting: true });
    await vi.waitFor(() => expect(manager.sessions.map((session) => session.workspace.name)).toEqual([
      "secondary",
      "primary",
    ]));
    await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalledTimes(2));
    expect(manager.sessions.find((session) => session.workspace.name === "secondary")?.client)
      .toBe(harness.clients[1]?.raw);

    const primaryIndex = vscode.workspace.workspaceFolders?.findIndex((folder) =>
      folder.uri.toString() === primaryUri
    ) ?? -1;
    expect(primaryIndex).toBeGreaterThanOrEqual(0);
    vscode.workspace.workspaceFolders?.splice(primaryIndex, 1);
    const removing = manager.reconcile({ reconfirmExisting: true });
    await Promise.all([adding, removing]);

    expect(harness.clients).toHaveLength(3);
    expect(harness.clients[0]?.stop).toHaveBeenCalledTimes(1);
    expect(harness.clients[1]?.stop).toHaveBeenCalledTimes(1);
    expect(manager.sessions).toEqual([
      expect.objectContaining({
        workspace: expect.objectContaining({ name: "secondary" }),
        client: harness.clients[2]?.raw,
      }),
    ]);
    expect(harness.clients[2]?.stop).not.toHaveBeenCalled();
    await manager.stop();
  });

  test("does not resurrect a primary when stop invalidates a partially published reconcile", async () => {
    const primaryUri = "file:///work/z-root";
    const secondaryUri = "file:///work/a-root";
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "primary", uri: primaryUri }],
      files: {
        [`${primaryUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        [`${secondaryUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const blockedPrimaryStatus = deferred<WorkspaceStatusResponse | null>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: (workspaceUri, requestIndex) => {
        if (workspaceUri === primaryUri && requestIndex === 2) {
          return blockedPrimaryStatus.promise;
        }
        return workspaceStatus("app-world");
      },
    });
    const manager = createManager(vscode, harness);
    const publications: string[][] = [];
    manager.onDidChangeSessions((sessions) => {
      publications.push(sessions.map((session) => session.workspace.name));
    });
    await manager.start(stubExtensionContext(vscode));

    vscode.workspace.workspaceFolders?.push({
      name: "secondary",
      index: 1,
      uri: vscode.Uri.parse(secondaryUri),
    });
    const adding = manager.reconcile({ reconfirmExisting: true });
    await vi.waitFor(() => expect(manager.sessions.map((session) => session.workspace.name)).toEqual([
      "secondary",
      "primary",
    ]));
    await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalledTimes(2));

    const stopping = manager.stop();
    await Promise.all([adding, stopping]);

    expect(manager.sessions).toEqual([]);
    expect(harness.clients).toHaveLength(2);
    expect(harness.clients.every((client) => client.stop.mock.calls.length > 0)).toBe(true);
    const firstEmptyPublication = publications.findIndex((sessions) => sessions.length === 0);
    expect(firstEmptyPublication).toBeGreaterThanOrEqual(0);
    expect(publications.slice(firstEmptyPublication + 1).every((sessions) => sessions.length === 0)).toBe(true);
  });

  test("does not publish a candidate that finishes semantic confirmation after stop", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const statusGate = deferred<WorkspaceStatusResponse | null>();
    const harness = createClientHarness(new Map(), {
      workspaceStatus: () => statusGate.promise,
    });
    const manager = createManager(vscode, harness);
    const publications: string[][] = [];
    manager.onDidChangeSessions((sessions) => {
      publications.push(sessions.map((session) => session.workspace.name));
    });

    const starting = manager.start(stubExtensionContext(vscode));
    await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/workspaceStatus",
      { projectAnalysisScope: "first-aurelia", nativeProjectConfigurationUris: [] },
      expect.anything(),
    ));
    const stopping = manager.stop();
    statusGate.resolve(workspaceStatus("app-world"));
    await Promise.all([starting, stopping]);

    expect(manager.sessions).toEqual([]);
    expect(harness.clients[0]?.stop).toHaveBeenCalledTimes(1);
    expect(publications).toEqual([]);
    expect(sessionWatchers(harness.clients[0]!).every((watcher) => watcher.disposed)).toBe(true);
  });

  test("lets stop preempt semantic confirmation that never settles", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const never = new Promise<WorkspaceStatusResponse | null>(() => {});
    const harness = createClientHarness(new Map(), {
      workspaceStatus: () => never,
    });
    const manager = createManager(vscode, harness);

    const starting = manager.start(stubExtensionContext(vscode));
    await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/workspaceStatus",
      { projectAnalysisScope: "first-aurelia", nativeProjectConfigurationUris: [] },
      expect.anything(),
    ));
    const stopping = manager.stop();
    const stopped = await Promise.race([
      stopping.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 100)),
    ]);

    expect(stopped).toBe(true);
    await starting;
    expect(manager.sessions).toEqual([]);
    expect(harness.clients[0]?.stop).toHaveBeenCalledTimes(1);
    expect(sessionWatchers(harness.clients[0]!).every((watcher) => watcher.disposed)).toBe(true);
  });

  test("retires a client that finishes starting after shutdown has completed", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const startGate = deferred<void>();
    let startupComplete = false;
    const harness = createClientHarness(new Map([
      ["file:///work/app", workspaceStatus("app-world")],
    ]), {
      clientStart: async () => {
        await startGate.promise;
        startupComplete = true;
      },
      clientStop: () => {
        if (!startupComplete) throw new Error("client is still starting");
      },
    });
    const manager = createManager(vscode, harness);

    const starting = manager.start(stubExtensionContext(vscode));
    await vi.waitFor(() => expect(harness.clients[0]?.start).toHaveBeenCalledTimes(1));
    await manager.stop();
    await starting;

    expect(harness.clients[0]?.stop).not.toHaveBeenCalled();
    expect(sessionWatchers(harness.clients[0]!).every((watcher) => watcher.disposed)).toBe(true);

    startGate.resolve(undefined);
    await vi.waitFor(() => expect(harness.clients[0]?.stop).toHaveBeenCalledTimes(1));
    expect(manager.sessions).toEqual([]);
  });

  test("rolls back partial listener installation and keeps start single-use", async () => {
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const createWatcher = vscode.workspace.createFileSystemWatcher.bind(vscode.workspace);
    let shouldFail = true;
    vscode.workspace.createFileSystemWatcher = ((pattern: unknown) => {
      const watcher = createWatcher(pattern);
      if (pattern === "**/package.json" && shouldFail) {
        shouldFail = false;
        watcher.onDidChange = () => {
          throw new Error("watcher registration failed");
        };
      }
      return watcher;
    }) as typeof vscode.workspace.createFileSystemWatcher;
    const harness = createClientHarness(new Map([
      ["file:///work/app", workspaceStatus("app-world")],
    ]));
    const manager = createManager(vscode, harness);
    const context = stubExtensionContext(vscode);

    await expect(manager.start(context)).rejects.toThrow("watcher registration failed");
    expect(recorded.fileWatchers[0]?.disposed).toBe(true);

    await expect(manager.start(context)).rejects.toThrow("may start only once");
    await manager.stop();
  });
});

describe("resource discovery host controls", () => {
  test("allocates no controller or process listener unless both acceptance gates are exact", () => {
    const previousObservation = process.env.AURELIA_LS_EXTENSION_HOST_OBSERVATION;
    const previousAcceptance = process.env.AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE;
    const listeners = process.listenerCount(RESOURCE_DISCOVERY_HOST_CONTROL_EVENT);
    try {
      delete process.env.AURELIA_LS_EXTENSION_HOST_OBSERVATION;
      delete process.env.AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE;
      expect(createResourceDiscoveryHostControl({ admittedWorkspaceKeys: () => ["file:///work/app"] })).toBeUndefined();
      process.env.AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE = "1";
      expect(createResourceDiscoveryHostControl({ admittedWorkspaceKeys: () => ["file:///work/app"] })).toBeUndefined();
      delete process.env.AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE;
      process.env.AURELIA_LS_EXTENSION_HOST_OBSERVATION = "1";
      expect(createResourceDiscoveryHostControl({ admittedWorkspaceKeys: () => ["file:///work/app"] })).toBeUndefined();
      expect(process.listenerCount(RESOURCE_DISCOVERY_HOST_CONTROL_EVENT)).toBe(listeners);
      process.env.AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE = "1";
      const controller = createResourceDiscoveryHostControl({ admittedWorkspaceKeys: () => ["file:///work/app"] });
      expect(controller).toBeDefined();
      expect(process.listenerCount(RESOURCE_DISCOVERY_HOST_CONTROL_EVENT)).toBe(listeners + 1);
      controller?.dispose();
      expect(process.listenerCount(RESOURCE_DISCOVERY_HOST_CONTROL_EVENT)).toBe(listeners);
    } finally {
      restoreEnvironment("AURELIA_LS_EXTENSION_HOST_OBSERVATION", previousObservation);
      restoreEnvironment("AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE", previousAcceptance);
    }
  });

  test("enforces strict one-shot barrier, release, reset, cancellation, rejection, and disposal", async () => {
    await withResourceDiscoveryHostAcceptance(async (events) => {
      const workspaceKey = "file:///work/app";
      const controller = new ResourceDiscoveryHostControl({
        admittedWorkspaceKeys: () => [workspaceKey],
        installProcessListener: false,
      });
      controller.noteInventory([{
        key: workspaceKey,
        status: "ready",
        response: { projects: [{ status: "ready", project: { projectKey: "app" } }] },
      }]);
      controller.dispatch(armControl("barrier:one", {
        operation: "inventory",
        stage: "before-dispatch",
        workspaceKey,
        includeTypeSurfaces: true,
      }));
      const first = controller.beforeDispatch({
        operation: "inventory",
        workspaceKeys: [workspaceKey],
        includeTypeSurfaces: true,
      });
      await vi.waitFor(() => expect(events.some((event) =>
        event.observationId === "barrier:one" && event.phase === "blocked"
      )).toBe(true));
      controller.dispatch(releaseControl("barrier:one"));
      await expect(first).resolves.toBe(1);
      await expect(controller.beforeDispatch({
        operation: "inventory",
        workspaceKeys: [workspaceKey],
        includeTypeSurfaces: true,
      })).resolves.toBe(2);
      expect(events.filter((event) => event.observationId === "barrier:one" && event.phase === "blocked"))
        .toHaveLength(1);

      controller.dispatch(armControl("barrier:synchronous-release", {
        operation: "inventory",
        stage: "after-response",
        workspaceKey,
        includeTypeSurfaces: true,
      }));
      const releaseOnBlock = (event: { readonly observationId?: unknown; readonly phase?: unknown }): void => {
        if (event.observationId === "barrier:synchronous-release" && event.phase === "blocked") {
          controller.dispatch(releaseControl("barrier:synchronous-release"));
        }
      };
      process.on(EXTENSION_HOST_OBSERVATION_EVENT, releaseOnBlock);
      try {
        await expect(controller.afterResponse(
          { operation: "inventory", workspaceKeys: [workspaceKey], includeTypeSurfaces: true },
          3,
          "f-synchronous",
          { fingerprint: "f-synchronous" },
          (value) => ({ applied: false, value }),
        )).resolves.toEqual({ fingerprint: "f-synchronous" });
      } finally {
        process.off(EXTENSION_HOST_OBSERVATION_EVENT, releaseOnBlock);
      }

      controller.dispatch(armControl("barrier:cancel", {
        operation: "availability",
        stage: "before-dispatch",
        workspaceKey,
        projectKey: "app",
      }));
      const cancellation = testCancellationToken();
      const cancelled = controller.beforeDispatch({
        operation: "availability",
        workspaceKeys: [workspaceKey],
        projectKey: "app",
      }, cancellation.token as never);
      await vi.waitFor(() => expect(controller.liveControlCount).toBe(1));
      cancellation.cancel();
      await expect(cancelled).rejects.toMatchObject({ name: "Canceled", code: -32800 });

      controller.dispatch(armControl("barrier:reset", {
        operation: "availability",
        stage: "after-response",
        workspaceKey,
        projectKey: "app",
      }));
      const reset = controller.afterResponse(
        { operation: "availability", workspaceKeys: [workspaceKey], projectKey: "app" },
        4,
        "f1",
        { fingerprint: "f1" },
        (value) => ({ applied: false, value }),
      );
      await vi.waitFor(() => expect(controller.liveControlCount).toBe(1));
      controller.dispatch(resetControl("barrier:reset"));
      await expect(reset).rejects.toThrow("was reset");

      controller.dispatch({ ...releaseControl("missing"), unexpected: true });
      controller.dispatch(releaseControl("missing"));
      controller.dispatch({ ...armControl("bad", {
        operation: "availability",
        stage: "before-dispatch",
        workspaceKey,
      }), stableCode: "forbidden" });
      controller.dispatch({
        schemaVersion: RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA,
        action: "unknown",
        controlId: "unknown-action",
      });
      controller.dispatch({
        ...armControl("unknown-effect", {
          operation: "inventory",
          stage: "after-response",
          workspaceKey,
          includeTypeSurfaces: true,
        }),
        effect: "unknown-effect",
      });
      controller.dispatch(armControl("bad-workspace", {
        operation: "inventory",
        stage: "after-response",
        workspaceKey: "file:///work/not-admitted",
        includeTypeSurfaces: true,
        effect: "newest-error-once",
      }));
      controller.dispatch(armControl("bad-project", {
        operation: "inventory",
        stage: "after-response",
        workspaceKey,
        includeTypeSurfaces: true,
        projectKey: "not-admitted",
        effect: "project-error-once",
      }));
      controller.dispatch(armControl("all-on-minimum", {
        operation: "inventory",
        stage: "after-response",
        workspaceKey,
        includeTypeSurfaces: true,
        effect: "all-error-once",
      }));
      controller.dispatch(armControl("duplicate-live", {
        operation: "availability",
        stage: "before-dispatch",
        workspaceKey,
        projectKey: "app",
      }));
      controller.dispatch(armControl("duplicate-live", {
        operation: "availability",
        stage: "before-dispatch",
        workspaceKey,
        projectKey: "app",
      }));
      controller.dispatch(resetControl("duplicate-live"));
      expect(events.filter((event) => event.phase === "rejected").map((event) => event.reason)).toEqual([
        "release-fields-invalid",
        "barrier-not-blocked",
        "barrier-stable-code-forbidden",
        "action-unsupported",
        "effect-unsupported",
        "workspace-not-admitted",
        "project-not-admitted",
        "effect-not-admitted-in-lane",
        "duplicate-control-id",
      ]);

      controller.dispatch(armControl("barrier:dispose", {
        operation: "availability",
        stage: "before-dispatch",
        workspaceKey,
      }));
      const disposed = controller.beforeDispatch({ operation: "availability", workspaceKeys: [workspaceKey] });
      await vi.waitFor(() => expect(controller.liveControlCount).toBe(1));
      controller.dispose();
      await expect(disposed).rejects.toThrow("was disposed");
      expect(controller.liveControlCount).toBe(0);
      expect(events.at(-1)).toMatchObject({ phase: "disposed", controlCount: 1 });
      let disposedControlIdReads = 0;
      let disposedExtraReads = 0;
      const hostileDisposedPayload: Record<string, unknown> = {};
      Object.defineProperties(hostileDisposedPayload, {
        controlId: {
          enumerable: true,
          get: () => ++disposedControlIdReads === 1 ? "disposed:hostile" : null,
        },
        extra: {
          enumerable: true,
          get: () => {
            disposedExtraReads += 1;
            return "ignored";
          },
        },
      });
      expect(() => controller.dispatch(hostileDisposedPayload)).not.toThrow();
      expect({ disposedControlIdReads, disposedExtraReads }).toEqual({
        disposedControlIdReads: 1,
        disposedExtraReads: 1,
      });
      expect(events.at(-1)).toMatchObject({
        observationId: "disposed:hostile",
        phase: "rejected",
        reason: "controller-disposed",
      });
      for (const event of events) {
        expect(Object.isFrozen(event)).toBe(true);
        expect(Object.values(event).every((value) => value === null || ["string", "number", "boolean"].includes(typeof value)))
          .toBe(true);
      }
    });
  });

  test("rejects inherited controls and meaningless request match axes while admitting null-prototype payloads", async () => {
    await withResourceDiscoveryHostAcceptance(async (events) => {
      const workspaceKey = "file:///work/app";
      const controller = new ResourceDiscoveryHostControl({
        admittedWorkspaceKeys: () => [workspaceKey],
        installProcessListener: false,
      });
      controller.noteInventory([{
        key: workspaceKey,
        status: "ready",
        response: { projects: [{ status: "ready", project: { projectKey: "app" } }] },
      }]);
      try {
        const inherited = Object.create(armControl("inherited-control", {
          operation: "inventory",
          stage: "before-dispatch",
          workspaceKey,
          includeTypeSurfaces: true,
        })) as unknown;
        expect(() => controller.dispatch(inherited)).not.toThrow();

        const inheritedMatch = Object.create({ workspaceKey });
        controller.dispatch({
          ...armControl("inherited-match", {
            operation: "availability",
            stage: "before-dispatch",
            workspaceKey,
          }),
          match: inheritedMatch,
        });
        controller.dispatch({
          ...armControl("availability-extra-axis", {
            operation: "availability",
            stage: "before-dispatch",
            workspaceKey,
          }),
          match: { workspaceKey, includeTypeSurfaces: undefined },
        });
        controller.dispatch(armControl("inventory-project-barrier", {
          operation: "inventory",
          stage: "before-dispatch",
          workspaceKey,
          includeTypeSurfaces: true,
          projectKey: "app",
        }));
        controller.dispatch(armControl("inventory-project-all", {
          operation: "inventory",
          stage: "after-response",
          workspaceKey,
          includeTypeSurfaces: true,
          projectKey: "app",
          effect: "all-error-once",
        }));
        controller.dispatch({
          ...armControl("null-include-type-surfaces", {
            operation: "inventory",
            stage: "before-dispatch",
            workspaceKey,
            includeTypeSurfaces: true,
          }),
          match: { workspaceKey, includeTypeSurfaces: null },
        });
        controller.dispatch({
          ...armControl("null-project-key", {
            operation: "availability",
            stage: "before-dispatch",
            workspaceKey,
          }),
          match: { workspaceKey, projectKey: null },
        });
        controller.dispatch({
          ...armControl("null-stable-code", {
            operation: "availability",
            stage: "before-dispatch",
            workspaceKey,
          }),
          stableCode: null,
        });

        const nullMatch = Object.assign(Object.create(null), {
          workspaceKey,
          projectKey: "app",
        });
        const nullPayload = Object.assign(Object.create(null), {
          schemaVersion: RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA,
          action: "arm",
          controlId: "null-prototype",
          operation: "availability",
          stage: "before-dispatch",
          match: nullMatch,
          effect: "barrier",
        });
        expect(() => controller.dispatch(nullPayload)).not.toThrow();
        expect(controller.liveControlCount).toBe(1);
        controller.dispatch(resetControl("null-prototype"));

        const rejected = events.filter((event) => event.phase === "rejected");
        expect(rejected.map((event) => ({ observationId: event.observationId, reason: event.reason }))).toEqual([
          { observationId: "host-control", reason: "payload-not-plain-object" },
          { observationId: "inherited-match", reason: "match-fields-invalid" },
          { observationId: "availability-extra-axis", reason: "include-type-surfaces-invalid" },
          { observationId: "inventory-project-barrier", reason: "inventory-project-match-forbidden" },
          { observationId: "inventory-project-all", reason: "inventory-project-match-forbidden" },
          { observationId: "null-include-type-surfaces", reason: "include-type-surfaces-invalid" },
          { observationId: "null-project-key", reason: "project-key-invalid" },
          { observationId: "null-stable-code", reason: "stable-code-invalid" },
        ]);
        expect(events).toContainEqual(expect.objectContaining({
          observationId: "null-prototype",
          phase: "armed",
        }));
      } finally {
        controller.dispose();
      }
    });
  });

  test("normalizes accepted controls from own fields under Object.prototype pollution", async () => {
    await withResourceDiscoveryHostAcceptance(async (events) => {
      const workspaceKey = "file:///work/app";
      const controller = new ResourceDiscoveryHostControl({
        admittedWorkspaceKeys: () => [workspaceKey],
        installProcessListener: false,
      });
      const pollution = {
        controlId: "polluted-control",
        projectKey: "polluted-project",
        includeTypeSurfaces: true,
        stableCode: "POLLUTED_STABLE_CODE",
      } as const;
      const previous = new Map<string, PropertyDescriptor | undefined>();
      try {
        for (const [key, value] of Object.entries(pollution)) {
          previous.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
          Object.defineProperty(Object.prototype, key, {
            configurable: true,
            enumerable: false,
            value,
            writable: true,
          });
        }

        const acceptedPayload = {
          schemaVersion: RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA,
          action: "arm",
          controlId: "pollution:barrier",
          operation: "availability",
          stage: "before-dispatch",
          match: { workspaceKey },
          effect: "barrier",
        };
        controller.dispatch(acceptedPayload);
        acceptedPayload.match.workspaceKey = "file:///work/mutated-after-dispatch";
        const blocked = controller.beforeDispatch({
          operation: "availability",
          workspaceKeys: [workspaceKey],
          projectKey: "actual-project",
        });
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
          observationId: "pollution:barrier",
          phase: "blocked",
        })));
        controller.dispatch(releaseControl("pollution:barrier"));
        await expect(blocked).resolves.toBe(1);

        controller.dispatch({
          schemaVersion: RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA,
          action: "arm",
          controlId: "pollution:reset-target",
          operation: "availability",
          stage: "before-dispatch",
          match: { workspaceKey },
          effect: "barrier",
        });
        controller.dispatch({
          schemaVersion: RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA,
          action: "reset",
        });
        expect(controller.liveControlCount).toBe(0);
        expect(events.filter((event) => event.phase === "rejected")).toEqual([]);
        expect(events).toContainEqual(expect.objectContaining({
          observationId: "pollution:reset-target",
          phase: "reset",
        }));
      } finally {
        controller.dispose();
        for (const [key, descriptor] of previous) {
          if (descriptor == null) delete (Object.prototype as Record<string, unknown>)[key];
          else Object.defineProperty(Object.prototype, key, descriptor);
        }
      }
    });
  });

  test("rejects null reset ids and snapshots every owned accessor exactly once", async () => {
    await withResourceDiscoveryHostAcceptance(async (events) => {
      const workspaceKey = "file:///work/app";
      const controller = new ResourceDiscoveryHostControl({
        admittedWorkspaceKeys: () => [workspaceKey],
        installProcessListener: false,
      });
      controller.noteInventory([{
        key: workspaceKey,
        status: "ready",
        response: { projects: [{ status: "ready", project: { projectKey: "app" } }] },
      }]);
      const counts = new Map<string, number>();
      const once = (name: string, value: unknown, subsequent: unknown = value): (() => unknown) => () => {
        const count = (counts.get(name) ?? 0) + 1;
        counts.set(name, count);
        return count === 1 ? value : subsequent;
      };
      const accessorRecord = (
        fields: Readonly<Record<string, () => unknown>>,
      ): Record<string, unknown> => {
        const record: Record<string, unknown> = {};
        for (const [key, get] of Object.entries(fields)) {
          Object.defineProperty(record, key, { configurable: true, enumerable: true, get });
        }
        return record;
      };
      try {
        controller.dispatch(armControl("reset:null-target", {
          operation: "availability",
          stage: "before-dispatch",
          workspaceKey,
        }));
        controller.dispatch({
          schemaVersion: RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA,
          action: "reset",
          controlId: null,
        });
        expect(controller.liveControlCount).toBe(1);
        expect(events).toContainEqual(expect.objectContaining({
          observationId: "host-control",
          phase: "rejected",
          reason: "control-id-invalid",
        }));
        controller.dispatch(resetControl("reset:null-target"));

        const match = accessorRecord({
          workspaceKey: once("match.workspaceKey", workspaceKey, "file:///poisoned"),
          projectKey: once("match.projectKey", "app", "poisoned"),
        });
        const validChanging = accessorRecord({
          schemaVersion: once("schemaVersion", RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA, "poisoned"),
          action: once("action", "arm", "reset"),
          controlId: once("controlId", "getter:valid", "getter:poisoned"),
          operation: once("operation", "availability", "inventory"),
          stage: once("stage", "before-dispatch", "after-response"),
          match: once("match", match, null),
          effect: once("effect", "barrier", "unknown-effect"),
        });
        expect(() => controller.dispatch(validChanging)).not.toThrow();
        expect(controller.liveControlCount).toBe(1);
        expect([...counts.values()]).toEqual(new Array(counts.size).fill(1));
        const blocked = controller.beforeDispatch({
          operation: "availability",
          workspaceKeys: [workspaceKey],
          projectKey: "app",
        });
        await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
          observationId: "getter:valid",
          phase: "blocked",
        })));
        controller.dispatch(releaseControl("getter:valid"));
        await expect(blocked).resolves.toBe(1);

        let invalidEffectReads = 0;
        const invalidChanging = {
          ...armControl("getter:invalid", {
            operation: "availability",
            stage: "before-dispatch",
            workspaceKey,
          }),
        } as Record<string, unknown>;
        Object.defineProperty(invalidChanging, "effect", {
          configurable: true,
          enumerable: true,
          get: () => ++invalidEffectReads === 1 ? "unknown-effect" : "barrier",
        });
        controller.dispatch(invalidChanging);
        expect(invalidEffectReads).toBe(1);
        expect(controller.liveControlCount).toBe(0);
        expect(events).toContainEqual(expect.objectContaining({
          observationId: "getter:invalid",
          phase: "rejected",
          reason: "effect-unsupported",
        }));

        const throwingReads = { schemaVersion: 0, action: 0, extra: 0 };
        const throwing = accessorRecord({
          schemaVersion: () => {
            throwingReads.schemaVersion += 1;
            throw new Error("untrusted getter");
          },
          action: () => {
            throwingReads.action += 1;
            return "arm";
          },
          extra: () => {
            throwingReads.extra += 1;
            return "untrusted";
          },
        });
        expect(() => controller.dispatch(throwing)).not.toThrow();
        expect(throwingReads).toEqual({ schemaVersion: 1, action: 1, extra: 1 });
        expect(events.at(-1)).toMatchObject({
          observationId: "host-control",
          phase: "rejected",
          reason: "payload-read-failed",
        });
      } finally {
        controller.dispose();
      }
    });
  });

  test("applies exact aggregate faults once and keeps genuine sibling rows intact", async () => {
    await withResourceDiscoveryHostAcceptance(async (events) => {
      const workspaceUri = "file:///work/app";
      const { vscode } = createVscodeApi({
        workspaceFolders: [{ name: "app", uri: workspaceUri }],
        files: { [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
      });
      const harness = createClientHarness(new Map([
        [workspaceUri, workspaceStatus("app-world")],
      ]), {
        resourceResponse: () => {
          const base = resourceResponse(workspaceUri);
          const first = base.projects[0]!;
          return {
            ...base,
            projects: [first, {
              ...first,
              project: { ...first.project, projectKey: `${workspaceUri}:sibling` },
              resources: first.resources.map((resource) => ({ ...resource, projectKey: `${workspaceUri}:sibling` })),
            }],
          };
        },
      });
      const manager = createManager(vscode, harness);
      await manager.start(stubExtensionContext(vscode));
      const { logger } = createTestServices(vscode as unknown as VscodeApi);
      const facade = new LspFacade(manager, logger);
      try {
        const baseline = await facade.getResourceInventory({ workspaceKey: workspaceUri, includeTypeSurfaces: true });
        expect(baseline?.workspaces[0]?.status).toBe("ready");

        emitHostControl(armControl("fault:project", {
          operation: "inventory",
          stage: "after-response",
          workspaceKey: workspaceUri,
          includeTypeSurfaces: true,
          projectKey: `${workspaceUri}:app`,
          effect: "project-error-once",
          stableCode: "RD_PROJECT_ONCE",
        }));
        const faulted = await facade.getResourceInventory({ workspaceKey: workspaceUri, includeTypeSurfaces: true });
        const faultedProjects = faulted?.workspaces[0]?.status === "ready"
          ? faulted.workspaces[0].response.projects
          : [];
        expect(faultedProjects.map((project) => project.status)).toEqual(["error", "ready"]);
        expect(faultedProjects[0]).toMatchObject({ message: expect.stringContaining("RD_PROJECT_ONCE") });
        const recovered = await facade.getResourceInventory({ workspaceKey: workspaceUri, includeTypeSurfaces: true });
        expect(recovered?.workspaces[0]?.status === "ready"
          ? recovered.workspaces[0].response.projects.map((project) => project.status)
          : []).toEqual(["ready", "ready"]);

        emitHostControl(armControl("fault:newest", {
          operation: "inventory",
          stage: "after-response",
          workspaceKey: workspaceUri,
          includeTypeSurfaces: true,
          effect: "newest-error-once",
          stableCode: "RD_NEWEST_ONCE",
        }));
        const newest = await facade.getResourceInventory({ workspaceKey: workspaceUri, includeTypeSurfaces: true });
        expect(newest?.workspaces[0]).toMatchObject({ status: "error", error: expect.stringContaining("RD_NEWEST_ONCE") });
        expect((await facade.getResourceInventory({ workspaceKey: workspaceUri, includeTypeSurfaces: true }))?.workspaces[0]?.status)
          .toBe("ready");

        emitHostControl(armControl("fault:all", {
          operation: "inventory",
          stage: "after-response",
          workspaceKey: workspaceUri,
          includeTypeSurfaces: true,
          effect: "all-error-once",
          stableCode: "RD_ALL_ONCE",
        }));
        const all = await facade.getResourceInventory({ workspaceKey: workspaceUri, includeTypeSurfaces: true });
        expect(all?.workspaces[0]?.status === "ready"
          ? all.workspaces[0].response.projects.map((project) => project.status)
          : []).toEqual(["error", "error"]);
        expect(events.filter((event) => event.phase === "fault-applied").map((event) => event.observationId))
          .toEqual(["fault:project", "fault:newest", "fault:all"]);
      } finally {
        facade.dispose();
        await manager.stop();
      }
    }, true);
  });

  test("applies an all-project fault across admitted workspace boundaries once", async () => {
    await withResourceDiscoveryHostAcceptance(async (events) => {
      const workspaceA = "file:///work/a";
      const workspaceB = "file:///work/b";
      const { vscode } = twoWorkspaceApi();
      let failWorkspaceB = false;
      const harness = createClientHarness(new Map([
        [workspaceA, workspaceStatus("app-world")],
        [workspaceB, workspaceStatus("app-world")],
      ]), {
        resourceResponse: (workspaceUri) => {
          if (failWorkspaceB && workspaceUri === workspaceB) {
            throw new Error("private workspace B transport failure");
          }
          return resourceResponse(workspaceUri);
        },
      });
      const manager = createManager(vscode, harness);
      await manager.start(stubExtensionContext(vscode));
      const { logger } = createTestServices(vscode as unknown as VscodeApi);
      const facade = new LspFacade(manager, logger);
      try {
        emitHostControl(armControl("barrier:aggregate:a", {
          operation: "inventory",
          stage: "after-response",
          workspaceKey: workspaceA,
          includeTypeSurfaces: true,
        }));
        const aggregate = facade.getResourceInventory({ includeTypeSurfaces: true });
        await vi.waitFor(() => expect(events.find((event) =>
          event.observationId === "barrier:aggregate:a" && event.phase === "blocked"
        )).toMatchObject({ responseFingerprint: null }));
        emitHostControl(releaseControl("barrier:aggregate:a"));
        await aggregate;

        failWorkspaceB = true;
        emitHostControl(armControl("barrier:mixed:a", {
          operation: "inventory",
          stage: "after-response",
          workspaceKey: workspaceA,
          includeTypeSurfaces: true,
        }));
        const mixed = facade.getResourceInventory({ includeTypeSurfaces: true });
        await vi.waitFor(() => expect(events.find((event) =>
          event.observationId === "barrier:mixed:a" && event.phase === "blocked"
        )).toMatchObject({ responseFingerprint: null }));
        emitHostControl(releaseControl("barrier:mixed:a"));
        await mixed;
        failWorkspaceB = false;

        emitHostControl(armControl("fault:all:a", {
          operation: "inventory",
          stage: "after-response",
          workspaceKey: workspaceA,
          includeTypeSurfaces: true,
          effect: "all-error-once",
          stableCode: "RD_ALL_A_ONCE",
        }));

        const faulted = await facade.getResourceInventory({ includeTypeSurfaces: true });
        expect(faulted?.workspaces.map((workspace) => ({
          key: workspace.key,
          status: workspace.status,
          projectStatuses: workspace.status === "ready"
            ? workspace.response.projects.map((project) => project.status)
            : [],
        }))).toEqual([
          { key: workspaceA, status: "ready", projectStatuses: ["error"] },
          { key: workspaceB, status: "ready", projectStatuses: ["error"] },
        ]);

        const recovered = await facade.getResourceInventory({ includeTypeSurfaces: true });
        expect(recovered?.workspaces.map((workspace) => workspace.status === "ready"
          ? workspace.response.projects.map((project) => project.status)
          : [])).toEqual([["ready"], ["ready"]]);
      } finally {
        facade.dispose();
        await manager.stop();
      }
    }, true);
  });
});

describe("LspFacade workspace routing", () => {
  test("rejects a response authored by a retired client even when its payload settles later", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const responseGate = deferred<unknown>();
    const harness = createClientHarness(new Map([
      ["file:///work/app", workspaceStatus("app-world")],
    ]), {
      resourceResponse: () => responseGate.promise,
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);

    const inventory = facade.getResourceInventory({ workspaceKey: "file:///work/app" });
    await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/resourceInventory",
      {},
    ));
    vscode.workspace.workspaceFolders?.splice(0, 1);
    await manager.reconcile({ reconfirmExisting: true });
    responseGate.resolve(resourceResponse("file:///work/app"));

    await expect(inventory).rejects.toThrow(/workspace session changed/iu);
    facade.dispose();
    await manager.stop();
  });

  test("rejects a global inventory cohort when a newly admitted session was absent from its capture", async () => {
    const workspaceA = "file:///work/a";
    const workspaceB = "file:///work/b";
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "a", uri: workspaceA }],
      files: {
        [`${workspaceA}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
        [`${workspaceB}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const responseGate = deferred<unknown>();
    const harness = createClientHarness(new Map([
      [workspaceA, workspaceStatus("app-world")],
      [workspaceB, workspaceStatus("app-world")],
    ]), {
      resourceResponse: (workspaceUri) => workspaceUri === workspaceA
        ? responseGate.promise
        : resourceResponse(workspaceUri),
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);

    const inventory = facade.getResourceInventory();
    await vi.waitFor(() => expect(harness.clients[0]?.sendRequest).toHaveBeenCalled());
    vscode.workspace.workspaceFolders?.push({
      name: "b",
      index: 1,
      uri: vscode.Uri.parse(workspaceB),
    });
    recorded.fireWorkspaceFoldersChanged();
    await vi.waitFor(() => expect(manager.sessions).toHaveLength(2));
    responseGate.resolve(resourceResponse(workspaceA));

    await expect(inventory).rejects.toThrow(/workspace session changed/iu);
    facade.dispose();
    await manager.stop();
  });

  test("retries read-only ContentModified responses twice and then conserves the bounded failure", async () => {
    const workspaceUri = "file:///work/app";
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: workspaceUri }],
      files: {
        [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    let calls = 0;
    const harness = createClientHarness(new Map([
      [workspaceUri, workspaceStatus("app-world")],
    ]), {
      resourceResponse: () => {
        calls += 1;
        if (calls < 3) throw Object.assign(new Error("stale"), { code: LSPErrorCodes.ContentModified });
        return resourceResponse(workspaceUri);
      },
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);

    await expect(facade.getResourceInventory()).resolves.toMatchObject({
      workspaces: [expect.objectContaining({ status: "ready" })],
    });
    expect(calls).toBe(3);

    calls = 0;
    harness.clients[0]!.sendRequest.mockImplementation(async (method: string) => {
      if (method === "aurelia/resourceInventory") {
        calls += 1;
        throw Object.assign(new Error("stale"), { code: LSPErrorCodes.ContentModified });
      }
      return null;
    });
    await expect(facade.getResourceInventory()).resolves.toMatchObject({
      workspaces: [expect.objectContaining({ status: "error" })],
    });
    expect(calls).toBe(3);

    facade.dispose();
    await manager.stop();
  });

  test("retries foreign RequestCancelled responses without publishing an inventory error row", async () => {
    const workspaceUri = "file:///work/app";
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: workspaceUri }],
      files: {
        [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    let calls = 0;
    const cancellation = () => Object.assign(new Error("cancelled"), {
      code: LSPErrorCodes.RequestCancelled,
    });
    const harness = createClientHarness(new Map([
      [workspaceUri, workspaceStatus("app-world")],
    ]), {
      resourceResponse: () => {
        calls += 1;
        if (calls < 3) throw cancellation();
        return resourceResponse(workspaceUri);
      },
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);

    await expect(facade.getResourceInventory()).resolves.toMatchObject({
      workspaces: [expect.objectContaining({ status: "ready" })],
    });
    expect(calls).toBe(3);

    calls = 0;
    harness.clients[0]!.sendRequest.mockImplementation(async (method: string) => {
      if (method === "aurelia/resourceInventory") {
        calls += 1;
        throw cancellation();
      }
      return null;
    });
    await expect(facade.getResourceInventory()).rejects.toMatchObject({
      code: LSPErrorCodes.RequestCancelled,
    });
    expect(calls).toBe(3);

    facade.dispose();
    await manager.stop();
  });

  test("requires the exact source session even when nested workspace sessions share one raw client", async () => {
    const { vscode } = createVscodeApi();
    const sharedClient = {
      sendRequest: vi.fn(async () => ({
        fingerprint: "nested:explanation",
        documentVersion: 4,
        answer: null,
        result: {
          status: "refused",
          refusal: { kind: "subjectAbsent", reason: "the selected resource is no longer present" },
          contenders: [],
        },
      })),
      onNotification: vi.fn(() => ({ dispose: vi.fn() })),
    };
    const parent = {
      workspace: { key: "file:///work", name: "work", uri: "file:///work" },
      client: sharedClient,
    };
    const nested = {
      workspace: { key: "file:///work/app", name: "app", uri: "file:///work/app" },
      client: sharedClient,
    };
    const clients = {
      sessions: [parent, nested],
      onDidChangeSessions: vi.fn(() => ({ dispose: vi.fn() })),
      sessionForUri: vi.fn(() => nested),
    };
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(clients as never, logger);
    const params = {
      uri: "file:///work/app/src/my-app.html",
      position: { line: 2, character: 3 },
      documentVersion: 4,
      projectKey: "nested-app",
      resourceIdentityKey: "resource:product-card",
    };
    try {
      await expect(facade.getResourceAvailabilityExplanation(parent.workspace.key, params))
        .resolves.toBeNull();
      expect(sharedClient.sendRequest).not.toHaveBeenCalled();

      await expect(facade.getResourceAvailabilityExplanation(nested.workspace.key, params))
        .resolves.toEqual(expect.objectContaining({
          fingerprint: "nested:explanation",
          workspace: nested.workspace,
        }));
      expect(sharedClient.sendRequest).toHaveBeenCalledExactlyOnceWith(
        "aurelia/resourceAvailabilityExplanation",
        params,
      );
    } finally {
      facade.dispose();
    }
  });

  test("dispatches inventory synchronously when no host controller exists", async () => {
    const previousObservation = process.env.AURELIA_LS_EXTENSION_HOST_OBSERVATION;
    const previousAcceptance = process.env.AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE;
    delete process.env.AURELIA_LS_EXTENSION_HOST_OBSERVATION;
    delete process.env.AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE;
    const workspaceUri = "file:///work/app";
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: workspaceUri }],
      files: { [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }) },
    });
    const harness = createClientHarness(new Map([[workspaceUri, workspaceStatus("app-world")]]));
    const manager = createManager(vscode, harness);
    let facade: LspFacade | undefined;
    try {
      await manager.start(stubExtensionContext(vscode));
      const { logger } = createTestServices(vscode as unknown as VscodeApi);
      facade = new LspFacade(manager, logger);
      const client = harness.clients[0]!;
      client.sendRequest.mockClear();

      const inventory = facade.getResourceInventory({ workspaceKey: workspaceUri });

      expect(client.sendRequest).toHaveBeenCalledTimes(1);
      expect(client.sendRequest).toHaveBeenCalledWith("aurelia/resourceInventory", {});
      await expect(inventory).resolves.toEqual(expect.objectContaining({
        workspaces: [expect.objectContaining({ status: "ready" })],
      }));
    } finally {
      facade?.dispose();
      await manager.stop();
      restoreEnvironment("AURELIA_LS_EXTENSION_HOST_OBSERVATION", previousObservation);
      restoreEnvironment("AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE", previousAcceptance);
    }
  });

  test("routes URI requests and conversions while preserving workspace-owned inventory snapshots", async () => {
    const { vscode } = twoWorkspaceApi();
    const harness = createClientHarness(new Map([
      ["file:///work/a", workspaceStatus("app-world")],
      ["file:///work/b", workspaceStatus("app-world")],
    ]));
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);

    const related = await facade.getRelatedFiles("file:///work/b/src/card.ts");
    expect(related).toEqual([{
      uri: "file:///work/b/related.html",
      role: "component-template",
      elementName: "related-element",
      className: "RelatedElement",
    }]);
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/getRelatedFiles",
      { uri: "file:///work/b/src/card.ts" },
    );

    const ownership = await facade.getSourceOwnership("file:///work/b/src/card.ts");
    expect(ownership).toEqual(expect.objectContaining({
      fingerprint: "file:///work/b:ownership",
      sourceUri: "file:///work/b/src/card.ts",
      workspace: expect.objectContaining({ name: "b" }),
      owners: [expect.objectContaining({ projectKey: "file:///work/b:app" })],
    }));
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/sourceOwnership",
      { uri: "file:///work/b/src/card.ts" },
    );
    const build = { uri: "file:///work/b/src/card.ts", documentVersion: 4 };
    await facade.getBuildProfile(build);
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith("aurelia/buildProfile", build);
    expect(harness.clients[0]?.sendRequest).not.toHaveBeenCalledWith("aurelia/buildProfile", build);
    const framework = { ...build, compareTo: "installed" as const };
    const cancellation = new (vscode as unknown as VscodeApi).CancellationTokenSource();
    await facade.checkActiveFile(build, cancellation.token);
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith("aurelia/checkActiveFile", build, cancellation.token);
    expect(harness.clients[0]?.sendRequest).not.toHaveBeenCalledWith("aurelia/checkActiveFile", build, cancellation.token);
    const inspect = { ...build, position: { line: 12, character: 28 } };
    await facade.inspectBinding(inspect, cancellation.token);
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith("aurelia/inspectBinding", inspect, cancellation.token);
    expect(harness.clients[0]?.sendRequest).not.toHaveBeenCalledWith("aurelia/inspectBinding", inspect, cancellation.token);
    await facade.getNavigationContext(inspect, cancellation.token);
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith("aurelia/navigationContext", inspect, cancellation.token);
    expect(harness.clients[0]?.sendRequest).not.toHaveBeenCalledWith("aurelia/navigationContext", inspect, cancellation.token);
    await facade.getFrameworkReport(framework, cancellation.token);
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith("aurelia/frameworkReport", framework, cancellation.token);
    expect(harness.clients[0]?.sendRequest).not.toHaveBeenCalledWith("aurelia/frameworkReport", framework, cancellation.token);
    const migration = { ...build, target: "redesign-2595" as const, page: { size: 2 } };
    await facade.getRouterMigration(migration, cancellation.token);
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith("aurelia/routerMigration", migration, cancellation.token);
    expect(harness.clients[0]?.sendRequest).not.toHaveBeenCalledWith("aurelia/routerMigration", migration, cancellation.token);
    await facade.getRouterMigrationSites(migration, cancellation.token);
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith("aurelia/routerMigrationSites", migration, cancellation.token);
    expect(harness.clients[0]?.sendRequest).not.toHaveBeenCalledWith("aurelia/routerMigrationSites", migration, cancellation.token);
    const groups = await facade.getRouterProjects(cancellation.token);
    expect(groups.map(group => group.workspace.name)).toEqual(["a", "b"]);
    expect(groups.every(group => !group.failed)).toBe(true);
    const chosen = await facade.getRouterProjects(cancellation.token, "file:///work/b");
    expect(chosen.map(group => group.workspace.name)).toEqual(["b"]);
    for (const [index, client] of harness.clients.entries()) {
      expect(client.sendRequest.mock.calls.filter(([method]) => method === "aurelia/routerProjects"))
        .toEqual(Array(index + 1).fill(["aurelia/routerProjects", {}, cancellation.token]));
    }
    cancellation.dispose();

    const explanationParams = {
      uri: "file:///work/b/src/my-app.html",
      position: { line: 4, character: 2 },
      range: {
        start: { line: 4, character: 2 },
        end: { line: 4, character: 18 },
      },
      documentVersion: 7,
      projectKey: "file:///work/b:app",
      frameworkCapability: "i18n.translation-syntax" as const,
    };
    const capabilityExplanation = await facade.getFrameworkCapabilityExplanation(explanationParams);
    expect(capabilityExplanation).toEqual(expect.objectContaining({
      fingerprint: "file:///work/b:capability-explanation",
      workspace: expect.objectContaining({ name: "b" }),
    }));
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/frameworkCapabilityExplanation",
      explanationParams,
    );

    const bindingExplanationParams = {
      uri: "file:///work/b/src/my-app.html",
      position: { line: 7, character: 24 },
      range: {
        start: { line: 7, character: 4 },
        end: { line: 7, character: 39 },
      },
      documentVersion: 8,
      projectKey: "file:///work/b:app",
    };
    const bindingExplanation = await facade.getBindingUncertaintyExplanation(bindingExplanationParams);
    expect(bindingExplanation).toEqual(expect.objectContaining({
      fingerprint: "file:///work/b:binding-explanation",
      workspace: expect.objectContaining({ name: "b" }),
    }));
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/bindingUncertaintyExplanation",
      bindingExplanationParams,
    );

    const attributeExplanationParams = {
      uri: "file:///work/b/src/my-app.html",
      position: { line: 8, character: 4 },
      range: {
        start: { line: 8, character: 4 },
        end: { line: 8, character: 20 },
      },
      documentVersion: 9,
      projectKey: "file:///work/b:app",
    };
    const attributeExplanation = await facade.getAttributeInterpretationExplanation(attributeExplanationParams);
    expect(attributeExplanation).toEqual(expect.objectContaining({
      fingerprint: "file:///work/b:attribute-explanation",
      workspace: expect.objectContaining({ name: "b" }),
    }));
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/attributeInterpretationExplanation",
      attributeExplanationParams,
    );

    const resourceAvailabilityExplanationParams = {
      uri: "file:///work/b/src/my-app.html",
      position: { line: 9, character: 6 },
      documentVersion: 9,
      projectKey: "file:///work/b:app",
      resourceIdentityKey: "resource:product-card",
      templateResourceScopeIdentityKey: "template:my-app",
    };
    const resourceAvailabilityExplanation = await facade.getResourceAvailabilityExplanation(
      "file:///work/b",
      resourceAvailabilityExplanationParams,
    );
    expect(resourceAvailabilityExplanation).toEqual(expect.objectContaining({
      fingerprint: "file:///work/b:resource-availability-explanation",
      workspace: expect.objectContaining({ name: "b" }),
    }));
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/resourceAvailabilityExplanation",
      resourceAvailabilityExplanationParams,
    );

    const prototypePosition = Object.assign(Object.create({
      get line(): number { return this._line; },
      get character(): number { return this._character; },
    }), { _line: 28, _character: 15 }) as { readonly line: number; readonly character: number };
    expect(structuredClone(prototypePosition)).not.toHaveProperty("line");

    await facade.getTemplateResourceAvailability(
      "file:///work/b/src/my-app.html",
      prototypePosition,
      "file:///work/b:app",
      "template:my-app",
    );
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/templateResourceAvailability",
      {
        uri: "file:///work/b/src/my-app.html",
        position: { line: 28, character: 15 },
        projectKey: "file:///work/b:app",
        templateResourceScopeIdentityKey: "template:my-app",
      },
    );

    await facade.renameFromTs(
      "file:///work/b/src/card.ts",
      prototypePosition,
      "renamedCard",
    );
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/renameFromTs",
      {
        uri: "file:///work/b/src/card.ts",
        position: { line: 28, character: 15 },
        newName: "renamedCard",
      },
    );

    const inventory = await facade.getResourceInventory();
    expect(inventory?.workspaces.map((workspace) => workspace.name)).toEqual(["a", "b"]);
    expect(inventory?.workspaces.map((workspace) =>
      workspace.status === "ready"
        ? workspace.response.projects.flatMap((project) => project.status === "ready" ? project.resources : []).map((resource) => resource.name)
        : []
    )).toEqual([["shared-name"], ["shared-name"]]);
    expect(harness.clients[0]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/resourceInventory",
      {},
    );
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/resourceInventory",
      {},
    );

    const limitations = await facade.getAnalysisLimitations();
    expect(limitations?.workspaces.map((workspace) => workspace.name)).toEqual(["a", "b"]);
    expect(limitations?.workspaces.map((workspace) =>
      workspace.status === "ready" ? workspace.response.fingerprint : null
    )).toEqual(["file:///work/a:limitations", "file:///work/b:limitations"]);
    expect(harness.clients[0]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/analysisLimitations",
      undefined,
    );
    expect(harness.clients[1]?.sendRequest).toHaveBeenCalledWith(
      "aurelia/analysisLimitations",
      undefined,
    );

    await facade.getResourceInventory({
      workspaceKey: "file:///work/b",
      projectSelection: "default-app",
    });
    expect(harness.clients[1]?.sendRequest).toHaveBeenLastCalledWith(
      "aurelia/resourceInventory",
      { projectSelection: "default-app" },
    );
    await facade.getResourceInventory({
      workspaceKey: "file:///work/b",
      projectKey: "secondary-app",
    });
    expect(harness.clients[1]?.sendRequest).toHaveBeenLastCalledWith(
      "aurelia/resourceInventory",
      { projectKey: "secondary-app" },
    );
    await facade.getAnalysisLimitations({
      workspaceKey: "file:///work/b",
      projectSelection: "default-app",
    });
    expect(harness.clients[1]?.sendRequest).toHaveBeenLastCalledWith(
      "aurelia/analysisLimitations",
      { projectSelection: "default-app" },
    );

    const workspaceAInventoryCalls = harness.clients[0]!.sendRequest.mock.calls
      .filter(([method]) => method === "aurelia/resourceInventory").length;
    const workspaceBInventoryCalls = harness.clients[1]!.sendRequest.mock.calls
      .filter(([method]) => method === "aurelia/resourceInventory").length;
    await facade.getResourceInventory({
      workspaceKey: "file:///work/b",
      includeTypeSurfaces: true,
    });
    expect(harness.clients[0]!.sendRequest.mock.calls
      .filter(([method]) => method === "aurelia/resourceInventory")).toHaveLength(workspaceAInventoryCalls);
    expect(harness.clients[1]!.sendRequest.mock.calls
      .filter(([method]) => method === "aurelia/resourceInventory")).toHaveLength(workspaceBInventoryCalls + 1);
    expect(harness.clients[1]?.sendRequest).toHaveBeenLastCalledWith(
      "aurelia/resourceInventory",
      { includeTypeSurfaces: true },
    );

    const missingInventory = await facade.getResourceInventory({ workspaceKey: "file:///work/missing" });
    expect(missingInventory).toBeNull();
    expect(harness.clients[0]!.sendRequest.mock.calls
      .filter(([method]) => method === "aurelia/resourceInventory")).toHaveLength(workspaceAInventoryCalls);
    expect(harness.clients[1]!.sendRequest.mock.calls
      .filter(([method]) => method === "aurelia/resourceInventory")).toHaveLength(workspaceBInventoryCalls + 1);

    const converted = await facade.convertWorkspaceEdit(
      manager.sessionForUri("file:///work/b/src/card.ts")!,
      { changes: {} },
      { isCancellationRequested: false } as never,
    );
    expect(converted).toEqual({ convertedBy: "file:///work/b" });
    expect(harness.clients[1]?.convertWorkspaceEdit).toHaveBeenCalledTimes(1);

    facade.dispose();
    await manager.stop();
  });

  test("preserves a failed resource workspace beside healthy aggregate results", async () => {
    const { vscode } = twoWorkspaceApi();
    const harness = createClientHarness(new Map([
      ["file:///work/a", workspaceStatus("app-world")],
      ["file:///work/b", workspaceStatus("app-world")],
    ]), {
      resourceResponse: (workspaceUri) => {
        if (workspaceUri === "file:///work/b") throw new Error("resource inventory failed");
        return resourceResponse(workspaceUri);
      },
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);

    const inventory = await facade.getResourceInventory();

    expect(inventory?.workspaces.map((workspace) => workspace.status)).toEqual(["ready", "error"]);
    expect(inventory?.workspaces[0]).toEqual(expect.objectContaining({
      name: "a",
      status: "ready",
    }));
    expect(inventory?.workspaces[1]).toEqual(expect.objectContaining({
      status: "error",
      error: "resource inventory failed",
    }));

    facade.dispose();
    await manager.stop();
  });

  test("records only nonhealthy resource snapshots with causal structured Output detail", async () => {
    const workspaceUri = "file:///work/app";
    const { vscode, recorded } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: workspaceUri }],
      files: {
        [`${workspaceUri}/package.json`]: JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    let currentInventory: unknown = resourceResponse(workspaceUri);
    let currentAvailability: unknown = templateAvailabilityResponse(workspaceUri);
    const harness = createClientHarness(new Map([
      [workspaceUri, workspaceStatus("app-world")],
    ]), {
      resourceResponse: () => currentInventory,
      templateAvailabilityResponse: () => currentAvailability,
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);
    const inventoryVariant = (
      answer: Record<string, unknown> = {},
      completeness: Record<string, unknown> = {},
    ) => {
      const base = resourceResponse(workspaceUri);
      const project = base.projects[0]!;
      return {
        ...base,
        projects: [{
          ...project,
          answer: { ...project.answer, ...answer },
          completeness: { ...project.completeness, ...completeness },
        }],
      };
    };
    const availabilityVariant = (
      answer: Record<string, unknown> = {},
      completeness: Record<string, unknown> = {},
    ) => {
      const base = templateAvailabilityResponse(workspaceUri);
      const selection = base.projectSelection;
      return {
        ...base,
        projectSelection: {
          ...selection,
          answer: { ...selection.answer, ...answer },
          completeness: { ...selection.completeness, ...completeness },
        },
      };
    };
    const issueLogs = () => recorded.outputLogs.filter((line) => line.includes(".issue"));

    // Intentional compiler exclusion and row-level metadata counts are healthy
    // when the semantic answer still reports complete coverage.
    currentInventory = inventoryVariant({}, {
      excludedCompilerSyntax: 19,
      headerOnly: 2,
      visibilityOnly: 1,
    });
    await facade.getResourceInventory();
    await facade.getTemplateResourceAvailability(`${workspaceUri}/src/app.html`, { line: 0, character: 0 });
    expect(issueLogs()).toEqual([]);

    const projectError = resourceResponse(workspaceUri);
    currentInventory = {
      ...projectError,
      projects: [{
        status: "error",
        project: projectError.projects[0]!.project,
        message: "private project admission detail",
      }],
    };
    await facade.getResourceInventory();
    for (const result of ["failed", "invalid", "unsupported"] as const) {
      currentInventory = inventoryVariant({ result, summary: `private inventory ${result}` });
      await facade.getResourceInventory();
    }
    currentInventory = inventoryVariant({ coverage: "open", summary: "private inventory open" });
    await facade.getResourceInventory();
    currentInventory = inventoryVariant({}, { unnamedDefinitions: 1, unresolvedModules: 2, openVisibility: 3 });
    await facade.getResourceInventory();

    for (const result of ["failed", "invalid", "unsupported"] as const) {
      currentAvailability = availabilityVariant({ result, summary: `private availability ${result}` });
      await facade.getTemplateResourceAvailability(`${workspaceUri}/src/app.html`, { line: 0, character: 0 });
    }
    currentAvailability = availabilityVariant({ coverage: "open", summary: "private availability open" });
    await facade.getTemplateResourceAvailability(`${workspaceUri}/src/app.html`, { line: 0, character: 0 });
    currentAvailability = availabilityVariant({}, { unnamedDefinitions: 1, unresolvedModules: 2, openVisibility: 3 });
    await facade.getTemplateResourceAvailability(`${workspaceUri}/src/app.html`, { line: 0, character: 0 });

    const output = issueLogs().join("\n");
    expect(output).toContain("resource-inventory.project.issue");
    expect(output).toContain("status=error");
    expect(output).toContain("message=\"private project admission detail\"");
    expect(output).toContain("result=failed");
    expect(output).toContain("result=invalid");
    expect(output).toContain("result=unsupported");
    expect(output).toContain("coverage=open");
    expect(output).toContain("unnamedDefinitions\":1");
    expect(output).toContain("template-resource-availability.issue");
    expect(output).toContain("summary=\"private availability open\"");
    expect(output).toContain(`workspace=${workspaceUri}`);
    expect(output).toContain(`project=${workspaceUri}:app`);

    facade.dispose();
    await manager.stop();
  });

  test("deduplicates only consecutive unchanged successful inventory issues across edit fingerprints", async () => {
    const workspaceUri = "file:///work/a";
    const { vscode, recorded } = twoWorkspaceApi();
    const base = resourceResponse(workspaceUri);
    const issueProject = {
      ...base.projects[0]!,
      answer: { ...base.projects[0]!.answer, coverage: "open", summary: "known resources with unresolved imports" },
      completeness: { ...base.projects[0]!.completeness, unresolvedModules: 2 },
    };
    let currentInventory = { ...base, projects: [issueProject] };
    const harness = createClientHarness(new Map([
      [workspaceUri, workspaceStatus("app-world")],
      ["file:///work/b", workspaceStatus("app-world")],
    ]), { resourceResponse: () => currentInventory });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);
    const issueLogs = () => recorded.outputLogs.filter((line) => line.includes("resource-inventory.project.issue"));
    const refresh = () => facade.getResourceInventory({ workspaceKey: workspaceUri });

    try {
      for (let edit = 0; edit < 84; edit += 1) {
        currentInventory = { ...currentInventory, fingerprint: `edit:${edit}` };
        await refresh();
      }
      expect(harness.clients[0]!.sendRequest.mock.calls.filter(([method]) => method === "aurelia/resourceInventory"))
        .toHaveLength(84);
      expect(issueLogs()).toHaveLength(1);
      expect(issueLogs()[0]).toContain('summary="known resources with unresolved imports"');
      expect(issueLogs()[0]).toContain('unresolvedModules":2');

      currentInventory = {
        ...base,
        projects: [{ ...issueProject, completeness: { ...issueProject.completeness, unresolvedModules: 3 } }],
      };
      await refresh();
      expect(issueLogs()).toHaveLength(2);
      currentInventory = {
        ...base,
        projects: [{ ...issueProject, answer: { ...issueProject.answer, coverage: "complete" } }],
      };
      await refresh();
      expect(issueLogs()).toHaveLength(3);
      currentInventory = {
        ...base,
        projects: [{ ...issueProject, answer: { ...issueProject.answer, summary: "different incomplete cause" } }],
      };
      await refresh();
      expect(issueLogs()).toHaveLength(4);

      currentInventory = base;
      await refresh();
      expect(issueLogs()).toHaveLength(4);
      currentInventory = { ...base, projects: [issueProject] };
      await refresh();
      expect(issueLogs()).toHaveLength(5);

      // A partial project query is a new observation, not proof that any omitted
      // project's issue recovered. It must not hide a distinct project's issue.
      const otherProject = {
        ...issueProject,
        project: { ...issueProject.project, projectKey: `${workspaceUri}:other` },
      };
      currentInventory = { ...base, projects: [otherProject] };
      await facade.getResourceInventory({ workspaceKey: workspaceUri, projectKey: otherProject.project.projectKey });
      expect(issueLogs()).toHaveLength(6);
      expect(issueLogs()[5]).toContain(`project=${workspaceUri}:other`);
      currentInventory = { ...base, projects: [issueProject] };
      await facade.getResourceInventory({ workspaceKey: workspaceUri, projectKey: issueProject.project.projectKey });
      expect(issueLogs()).toHaveLength(7);
      await refresh();
      expect(issueLogs()).toHaveLength(7);

      // Conservatively forget the last observation after a healthy partial
      // query, so recurrence of an omitted project's warning remains visible.
      currentInventory = { ...base, projects: [{ ...base.projects[0]!, project: otherProject.project }] };
      await facade.getResourceInventory({ workspaceKey: workspaceUri, projectKey: otherProject.project.projectKey });
      currentInventory = { ...base, projects: [issueProject] };
      await refresh();
      expect(issueLogs()).toHaveLength(8);
    } finally {
      facade.dispose();
      await manager.stop();
    }
  });

  test("keeps every inventory failure visible and resets successful warning suppression", async () => {
    const workspaceUri = "file:///work/a";
    const { vscode, recorded } = twoWorkspaceApi();
    const base = resourceResponse(workspaceUri);
    const issueProject = {
      ...base.projects[0]!,
      completeness: { ...base.projects[0]!.completeness, unresolvedModules: 2 },
    };
    const successfulIssue = { ...base, projects: [issueProject] };
    let currentInventory: unknown = successfulIssue;
    let transportFailure = false;
    const harness = createClientHarness(new Map([
      [workspaceUri, workspaceStatus("app-world")],
      ["file:///work/b", workspaceStatus("app-world")],
    ]), {
      resourceResponse: () => {
        if (transportFailure) throw new Error("inventory transport failed");
        return currentInventory;
      },
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);
    const issueLogs = () => recorded.outputLogs.filter((line) => line.includes("resource-inventory.project.issue"));
    const refresh = () => facade.getResourceInventory({ workspaceKey: workspaceUri });

    try {
      await refresh();
      await refresh();
      expect(issueLogs()).toHaveLength(1);
      for (const result of ["failed", "invalid", "unsupported"] as const) {
        currentInventory = {
          ...base,
          projects: [{ ...issueProject, answer: { ...issueProject.answer, result } }],
        };
        await refresh();
        await refresh();
        expect(issueLogs().filter((line) => line.includes(`result=${result}`))).toHaveLength(2);
        const priorCount = issueLogs().length;
        currentInventory = successfulIssue;
        await refresh();
        await refresh();
        expect(issueLogs()).toHaveLength(priorCount + 1);
      }

      currentInventory = {
        ...base,
        projects: [{ status: "error", project: issueProject.project, message: "project admission failed" }],
      };
      await refresh();
      await refresh();
      expect(issueLogs().filter((line) => line.includes('message="project admission failed"'))).toHaveLength(2);
      const priorCount = issueLogs().length;
      currentInventory = successfulIssue;
      await refresh();
      await refresh();
      expect(issueLogs()).toHaveLength(priorCount + 1);

      transportFailure = true;
      await refresh();
      await refresh();
      expect(recorded.outputLogs.filter((line) => line.includes("request.failed")
        && line.includes("method=aurelia/resourceInventory"))).toHaveLength(2);
      transportFailure = false;
      await refresh();
      await refresh();
      expect(issueLogs()).toHaveLength(priorCount + 2);
    } finally {
      facade.dispose();
      await manager.stop();
    }
  });

  test("scopes inventory warning suppression to each active client incarnation", async () => {
    const workspaceA = "file:///work/a";
    const workspaceB = "file:///work/b";
    const { vscode, recorded } = twoWorkspaceApi();
    let healthyA = false;
    const harness = createClientHarness(new Map([
      [workspaceA, workspaceStatus("app-world")],
      [workspaceB, workspaceStatus("app-world")],
    ]), {
      resourceResponse: (workspaceUri) => {
        const base = resourceResponse(workspaceUri);
        if (workspaceUri !== workspaceA || !healthyA) base.projects[0]!.completeness.unresolvedModules = 2;
        return base;
      },
    });
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);
    const issueLogs = (workspaceUri: string) => recorded.outputLogs.filter((line) =>
      line.includes("resource-inventory.project.issue") && line.includes(`workspace=${workspaceUri}`));

    try {
      await facade.getResourceInventory();
      await facade.getResourceInventory({ workspaceKey: workspaceA });
      await facade.getResourceInventory({ workspaceKey: workspaceB });
      expect(issueLogs(workspaceA)).toHaveLength(1);
      expect(issueLogs(workspaceB)).toHaveLength(1);

      healthyA = true;
      await facade.getResourceInventory();
      healthyA = false;
      await facade.getResourceInventory();
      expect(issueLogs(workspaceA)).toHaveLength(2);
      expect(issueLogs(workspaceB)).toHaveLength(1);

      // Notification rebinding and retained-session publication are not restarts.
      facade.onAnalysisChanged(vi.fn()).dispose();
      await manager.reconcile({ reconfirmExisting: true });
      await facade.getResourceInventory();
      expect(issueLogs(workspaceA)).toHaveLength(2);
      expect(issueLogs(workspaceB)).toHaveLength(1);

      const firstClient = harness.clients[0]!;
      const firstIncarnation = manager.sessions.find((session) => session.workspace.key === workspaceA)!.incarnation;
      firstClient.transitionState(CLIENT_STATE.Stopped);
      await facade.getResourceInventory({ workspaceKey: workspaceB });
      firstClient.transitionState(CLIENT_STATE.Starting);
      firstClient.transitionState(CLIENT_STATE.Running);
      expect(manager.sessions.find((session) => session.workspace.key === workspaceA)).toMatchObject({
        client: firstClient.raw,
        incarnation: firstIncarnation + 1,
      });
      await facade.getResourceInventory();
      await facade.getResourceInventory();
      expect(issueLogs(workspaceA)).toHaveLength(3);
      expect(issueLogs(workspaceB)).toHaveLength(1);

      const [removedFolder] = vscode.workspace.workspaceFolders!.splice(0, 1);
      await manager.reconcile({ reconfirmExisting: true });
      await expect(facade.getResourceInventory({ workspaceKey: workspaceA })).resolves.toBeNull();
      await facade.getResourceInventory();
      expect(issueLogs(workspaceB)).toHaveLength(1);
      vscode.workspace.workspaceFolders!.unshift(removedFolder!);
      await manager.reconcile({ reconfirmExisting: true });
      expect(manager.sessions.find((session) => session.workspace.key === workspaceA)?.client).not.toBe(firstClient.raw);
      await facade.getResourceInventory();
      await facade.getResourceInventory();
      expect(issueLogs(workspaceA)).toHaveLength(4);
      expect(issueLogs(workspaceB)).toHaveLength(1);
    } finally {
      facade.dispose();
      await manager.stop();
    }
  });

  test("multicasts one raw notification and rebinds when workspace ownership changes", async () => {
    const { vscode, recorded } = twoWorkspaceApi();
    const harness = createClientHarness(new Map([
      ["file:///work/a", workspaceStatus("app-world")],
      ["file:///work/b", workspaceStatus("app-world")],
    ]));
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);
    const first = vi.fn();
    const second = vi.fn();
    const firstSubscription = facade.onAnalysisChanged(first);
    facade.onAnalysisChanged(second);

    harness.clients[0]?.emit("aurelia/analysisChanged", {
      fingerprint: "invalid",
      changeKind: "source-text",
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();

    harness.clients[0]?.emit("aurelia/analysisChanged", {
      fingerprint: "1",
      changeKind: "source-text",
      changedSourceUris: ["file:///work/a/src/app.html"],
    });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(first.mock.calls[0]?.[0]).toMatchObject({
      fingerprint: "1",
      changeKind: "source-text",
      changedSourceUris: ["file:///work/a/src/app.html"],
      workspace: { name: "a" },
    });

    firstSubscription.dispose();
    harness.clients[0]?.emit("aurelia/analysisChanged", {
      fingerprint: "2",
      changeKind: "source-text",
      changedSourceUris: ["file:///work/a/src/app.ts"],
    });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);

    const retired = harness.clients[0]!;
    const queuedRetiredNotification = retired.notifications.get("aurelia/analysisChanged")!;
    vscode.workspace.workspaceFolders?.splice(0, 1);
    recorded.fireWorkspaceFoldersChanged();
    await vi.waitFor(() => expect(manager.sessions.map((session) => session.workspace.name)).toEqual(["b"]));
    retired.emit("aurelia/analysisChanged", {
      fingerprint: "old",
      changeKind: "source-text",
      changedSourceUris: ["file:///work/a/src/app.ts"],
    });
    queuedRetiredNotification({
      fingerprint: "queued-old",
      changeKind: "source-text",
      changedSourceUris: ["file:///work/a/src/app.ts"],
    });
    harness.clients[1]?.emit("aurelia/analysisChanged", {
      fingerprint: "new",
      changeKind: "source-text",
      changedSourceUris: ["file:///work/b/src/app.ts"],
    });
    expect(second).toHaveBeenCalledTimes(3);

    facade.dispose();
    await manager.stop();
  });

  test("gates settled topology by semantic fingerprint and does not publish status-only session changes", async () => {
    const { vscode } = createVscodeApi({
      workspaceFolders: [{ name: "app", uri: "file:///work/app" }],
      files: {
        "file:///work/app/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      },
    });
    const statusByWorkspace = new Map([
      ["file:///work/app", workspaceStatus("app-world", { fingerprint: "app:g1" })],
    ]);
    const harness = createClientHarness(statusByWorkspace);
    const manager = createManager(vscode, harness);
    await manager.start(stubExtensionContext(vscode));
    const sessionChanges = vi.fn();
    manager.onDidChangeSessions(sessionChanges);
    const { logger } = createTestServices(vscode as unknown as VscodeApi);
    const facade = new LspFacade(manager, logger);
    const topology = vi.fn();
    facade.onAnalysisChanged(topology);
    const client = harness.clients[0]!;

    client.emit("aurelia/analysisChanged", { fingerprint: "app:g1", changeKind: "topology" });
    await vi.waitFor(() => expect(topology).toHaveBeenCalledTimes(1));
    expect(client.sendRequest).toHaveBeenCalledTimes(1);

    statusByWorkspace.set("file:///work/app", workspaceStatus("app-world", { fingerprint: "app:g2" }));
    client.emit("aurelia/analysisChanged", { fingerprint: "app:g2", changeKind: "topology" });
    await vi.waitFor(() => expect(topology).toHaveBeenCalledTimes(2));
    expect(client.sendRequest).toHaveBeenCalledTimes(2);
    expect(manager.sessions[0]?.status?.fingerprint).toBe("app:g2");
    expect(sessionChanges).not.toHaveBeenCalled();

    facade.dispose();
    await manager.stop();
  });
});

function armControl(
  controlId: string,
  input: {
    readonly operation: "inventory" | "availability";
    readonly stage: "before-dispatch" | "after-response";
    readonly workspaceKey: string;
    readonly includeTypeSurfaces?: boolean;
    readonly projectKey?: string;
    readonly effect?: "barrier" | "project-error-once" | "all-error-once" | "newest-error-once";
    readonly stableCode?: string;
  },
) {
  return {
    schemaVersion: RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA,
    action: "arm" as const,
    controlId,
    operation: input.operation,
    stage: input.stage,
    match: {
      workspaceKey: input.workspaceKey,
      ...(input.includeTypeSurfaces == null ? {} : { includeTypeSurfaces: input.includeTypeSurfaces }),
      ...(input.projectKey == null ? {} : { projectKey: input.projectKey }),
    },
    effect: input.effect ?? "barrier",
    ...(input.stableCode == null ? {} : { stableCode: input.stableCode }),
  };
}

function releaseControl(controlId: string) {
  return {
    schemaVersion: RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA,
    action: "release" as const,
    controlId,
  };
}

function emitHostControl(payload: unknown): void {
  const host = process as unknown as { emit(eventName: string, payload: unknown): boolean };
  host.emit(RESOURCE_DISCOVERY_HOST_CONTROL_EVENT, payload);
}

function resetControl(controlId?: string) {
  return {
    schemaVersion: RESOURCE_DISCOVERY_HOST_CONTROL_SCHEMA,
    action: "reset" as const,
    ...(controlId == null ? {} : { controlId }),
  };
}

function testCancellationToken() {
  const listeners = new Set<() => void>();
  let cancelled = false;
  return {
    token: {
      get isCancellationRequested() { return cancelled; },
      onCancellationRequested(listener: () => void) {
        listeners.add(listener);
        return { dispose: () => listeners.delete(listener) };
      },
    },
    cancel() {
      if (cancelled) return;
      cancelled = true;
      for (const listener of [...listeners]) listener();
    },
  };
}

async function withResourceDiscoveryHostAcceptance(
  run: (events: Array<Readonly<Record<string, string | number | boolean | null>>>) => Promise<void>,
  currentStable = false,
): Promise<void> {
  const environment = [
    "AURELIA_LS_EXTENSION_HOST_OBSERVATION",
    "AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE",
    "AURELIA_LS_EXTENSION_HOST_EXPECTED_VERSION",
  ] as const;
  const previous = new Map(environment.map((key) => [key, process.env[key]]));
  const events: Array<Readonly<Record<string, string | number | boolean | null>>> = [];
  const listener = (event: Readonly<Record<string, string | number | boolean | null>>) => events.push(event);
  process.env.AURELIA_LS_EXTENSION_HOST_OBSERVATION = "1";
  process.env.AURELIA_LS_RESOURCE_DISCOVERY_HOST_ACCEPTANCE = "1";
  process.env.AURELIA_LS_EXTENSION_HOST_EXPECTED_VERSION = currentStable ? "stable" : "1.91.0";
  process.on(EXTENSION_HOST_OBSERVATION_EVENT, listener);
  try {
    await run(events);
  } finally {
    process.removeListener(EXTENSION_HOST_OBSERVATION_EVENT, listener);
    for (const key of environment) restoreEnvironment(key, previous.get(key));
  }
}

function restoreEnvironment(key: string, value: string | undefined): void {
  if (value == null) delete process.env[key];
  else process.env[key] = value;
}

function twoWorkspaceApi() {
  return createVscodeApi({
    workspaceFolders: [
      { name: "a", uri: "file:///work/a" },
      { name: "b", uri: "file:///work/b" },
    ],
    files: {
      "file:///work/a/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
      "file:///work/b/package.json": JSON.stringify({ dependencies: { aurelia: "latest" } }),
    },
  });
}

function createManager(vscode: ReturnType<typeof createVscodeApi>["vscode"], harness: ClientHarness, supportReport?: SupportReportService) {
  const { logger } = createTestServices(vscode as unknown as VscodeApi);
  const manager = new AureliaLanguageClient(logger, vscode as unknown as VscodeApi, {
    createClient: harness.createClient as never,
    supportReport,
  });
  supportReport?.attachLanguageClient(manager);
  return manager;
}

function createClientHarness(
  statusByWorkspace: Map<string, WorkspaceStatusResponse | null>,
  harnessOptions: ClientHarnessOptions = {},
): ClientHarness {
  const clients: FakeRawClient[] = [];
  let workspaceStatusRequestCount = 0;
  let notificationCount = 0;
  const createClient = vi.fn((
    _id: string,
    _name: string,
    _serverOptions: unknown,
    options: LanguageClientOptions,
    lifecycle: FakeRawClient["lifecycle"],
  ) => {
    const clientIndex = clients.length;
    const workspaceUri = options.workspaceFolder?.uri.toString() ?? "";
    const notifications = new Map<string, (payload: unknown) => void>();
    const stateHandlers = new Set<(event: StateChangeEvent) => void>();
    let state: ClientState = CLIENT_STATE.Running;
    const start = vi.fn(async () => harnessOptions.clientStart?.(workspaceUri, clientIndex));
    const stop = vi.fn(async () => harnessOptions.clientStop?.(workspaceUri, clientIndex));
    const sendNotification = vi.fn(async (method: string, params: unknown) => {
      const notificationIndex = notificationCount++;
      await harnessOptions.clientNotification?.(workspaceUri, method, params, notificationIndex);
    });
    const convertWorkspaceEdit = vi.fn(async () => ({ convertedBy: workspaceUri }));
    const forceTerminate = vi.fn(async () => 1);
    const sendRequest = vi.fn(async (method: string, params?: unknown, token?: unknown) => {
      void params;
      void token;
      switch (method) {
        case "aurelia/workspaceStatus": {
          const requestIndex = workspaceStatusRequestCount++;
          if (harnessOptions.workspaceStatus != null) {
            return harnessOptions.workspaceStatus(workspaceUri, requestIndex, clientIndex);
          }
          return statusByWorkspace.get(workspaceUri) ?? null;
        }
        case "aurelia/resourceInventory":
          return harnessOptions.resourceResponse?.(workspaceUri) ?? resourceResponse(workspaceUri);
        case "aurelia/analysisLimitations":
          return { fingerprint: `${workspaceUri}:limitations`, projects: [] };
        case "aurelia/checkActiveFile":
        case "aurelia/navigationContext":
        case "aurelia/inspectBinding":
        case "aurelia/buildProfile":
        case "aurelia/frameworkReport":
        case "aurelia/routerMigration":
        case "aurelia/routerMigrationSites":
          return { status: "unavailable" };
        case "aurelia/routerProjects":
          return { projects: [] };
        case "aurelia/sourceOwnership":
          return sourceOwnershipResponse(workspaceUri, (params as { uri: string }).uri);
        case "aurelia/frameworkCapabilityExplanation":
          return {
            fingerprint: `${workspaceUri}:capability-explanation`,
            documentVersion: (params as { documentVersion: number }).documentVersion,
            answer: null,
            result: {
              status: "refused",
              refusal: {
                kind: "subjectAbsent",
                reason: "the current source no longer contains that framework capability demand",
              },
              contenders: [],
            },
          };
        case "aurelia/bindingUncertaintyExplanation":
          return {
            fingerprint: `${workspaceUri}:binding-explanation`,
            documentVersion: (params as { documentVersion: number }).documentVersion,
            answer: null,
            result: {
              status: "refused",
              refusal: {
                kind: "subjectAbsent",
                reason: "the current source no longer contains that binding",
              },
              contenders: [],
            },
          };
        case "aurelia/attributeInterpretationExplanation":
          return {
            fingerprint: `${workspaceUri}:attribute-explanation`,
            documentVersion: (params as { documentVersion: number }).documentVersion,
            answer: null,
            result: {
              status: "refused",
              refusal: {
                kind: "subjectAbsent",
                reason: "the current source no longer contains that attribute",
              },
              contenders: [],
            },
          };
        case "aurelia/resourceAvailabilityExplanation":
          return {
            fingerprint: `${workspaceUri}:resource-availability-explanation`,
            documentVersion: (params as { documentVersion: number }).documentVersion,
            answer: null,
            result: {
              status: "refused",
              refusal: {
                kind: "subjectAbsent",
                reason: "the selected resource or template scope is no longer present",
              },
              contenders: [],
            },
          };
        case "aurelia/templateResourceAvailability":
          return harnessOptions.templateAvailabilityResponse?.(workspaceUri) ?? {
            fingerprint: `${workspaceUri}:availability`,
            projectSelection: { status: "absent", candidates: [] },
          };
        case "aurelia/renameFromTs":
          return { status: "not-applicable", reason: "not-an-aurelia-symbol" };
        case "aurelia/getRelatedFiles":
          return [{
            uri: `${workspaceUri}/related.html`,
            role: "component-template",
            elementName: "related-element",
            className: "RelatedElement",
          }];
        default:
          return null;
      }
    });
    const raw = {
      get state() {
        return state;
      },
      start,
      stop,
      sendRequest,
      sendNotification,
      onNotification: vi.fn((method: string, handler: (payload: unknown) => void) => {
        notifications.set(method, handler);
        return {
          dispose: () => {
            if (notifications.get(method) === handler) notifications.delete(method);
          },
        };
      }),
      onDidChangeState: vi.fn((handler: (event: StateChangeEvent) => void) => {
        stateHandlers.add(handler);
        return { dispose: () => stateHandlers.delete(handler) };
      }),
      protocol2CodeConverter: { asWorkspaceEdit: convertWorkspaceEdit },
      [AURELIA_LANGUAGE_CLIENT_FORCE_TERMINATE]: forceTerminate,
    } as unknown as LanguageClient;
    const client: FakeRawClient = {
      lifecycle,
      raw,
      workspaceUri,
      options,
      notifications,
      start,
      stop,
      sendRequest,
      sendNotification,
      convertWorkspaceEdit,
      forceTerminate,
      emit(method, payload) {
        notifications.get(method)?.(payload);
      },
      transitionState(next) {
        const oldState = state;
        state = next;
        for (const handler of [...stateHandlers]) handler({ oldState, newState: next });
      },
    };
    clients.push(client);
    return raw;
  });
  return { clients, createClient, statusByWorkspace };
}

function resourceResponse(workspaceUri: string) {
  const answer = {
    schemaVersion: "0.2",
    result: "answered",
    selection: "not-applicable",
    coverage: "complete",
    summary: "complete",
    page: null,
  };
  return {
    fingerprint: workspaceUri,
    projects: [{
      status: "ready",
      project: {
        projectKey: `${workspaceUri}:app`,
        rootUri: workspaceUri,
        sourceFiles: 1,
        shapeKind: "app",
        analysisKind: "app-world",
      },
      answer,
      resources: [{
        identityKey: `resource:${workspaceUri}:shared-name:v1`,
        projectKey: `${workspaceUri}:app`,
        kind: "custom-element",
        name: "shared-name",
        registrationKey: "au:resource:custom-element:shared-name",
        aliases: [],
        bindables: [],
        declarationModes: ["decorator"],
        metadataState: "full-definition",
        origin: {
          kind: "project",
          projectKey: `${workspaceUri}:app`,
          packageName: null,
          moduleKey: "src/shared-name.ts",
          catalogGroup: null,
        },
        locality: {
          kind: "project",
          ownerIdentityKey: null,
          ownerName: null,
          ownerSource: { state: "absent" },
        },
        sources: {
          publicName: { state: "absent" },
          declaration: { state: "absent" },
          implementation: { state: "absent" },
        },
        navigation: { state: "unavailable", reason: "no-authored-source" },
      }],
      completeness: {
        fullDefinitions: 1,
        headerOnly: 0,
        visibilityOnly: 0,
        localTemplates: 0,
        excludedCompilerSyntax: 0,
        unnamedDefinitions: 0,
        unresolvedModules: 0,
        openVisibility: 0,
      },
    }],
  };
}

function templateAvailabilityResponse(workspaceUri: string) {
  const inventory = resourceResponse(workspaceUri);
  const project = inventory.projects[0]!.project;
  return {
    fingerprint: `${workspaceUri}:availability`,
    projectSelection: {
      status: "exact",
      project,
      answer: {
        schemaVersion: "0.2",
        result: "answered",
        selection: "exact",
        coverage: "complete",
        summary: "complete",
        page: null,
      },
      selectedTemplate: {
        templateIdentityKey: "template:app",
        scopeIdentityKey: "scope:app",
        definitionName: "app",
        compilationLane: "app-runtime",
        source: { state: "absent" },
      },
      templateCandidates: [],
      resources: [],
      completeness: {
        fullDefinitions: 1,
        headerOnly: 0,
        visibilityOnly: 0,
        localTemplates: 0,
        excludedCompilerSyntax: 19,
        unnamedDefinitions: 0,
        unresolvedModules: 0,
        openVisibility: 0,
      },
    },
  };
}

function sourceOwnershipResponse(workspaceUri: string, sourceUri: string) {
  return {
    fingerprint: `${workspaceUri}:ownership`,
    sourceUri,
    answer: {
      schemaVersion: "0.2",
      result: "answered",
      selection: "not-applicable",
      coverage: "complete",
      summary: "owned",
      page: null,
    },
    templateOwned: true,
    owners: [{
      projectKey: `${workspaceUri}:app`,
      rootUri: workspaceUri,
      projectPath: sourceUri.slice(`${workspaceUri}/`.length),
      role: "app-source",
    }],
  };
}

function workspaceStatus(
  analysisKind: ProjectAnalysisKind,
  options: {
    readonly fingerprint?: string;
    readonly nativeProjectConfigurationUris?: readonly string[];
  } = {},
): WorkspaceStatusResponse {
  const nativeProjectConfigurationUris = options.nativeProjectConfigurationUris ?? [];
  return {
    fingerprint: options.fingerprint ?? `${analysisKind}:fingerprint`,
    answer: {
      schemaVersion: "0.2",
      result: "answered",
      selection: "not-applicable",
      coverage: "complete",
      summary: analysisKind,
      page: null,
    },
    projectAnalysisCounts: [{ analysisKind, count: 1 }],
    nativeProjectConfigurations: {
      answer: {
        schemaVersion: "0.2",
        result: "answered",
        selection: "not-applicable",
        coverage: "complete",
        summary: `${nativeProjectConfigurationUris.length} native project configuration(s)`,
        page: null,
      },
      rows: nativeProjectConfigurationUris.map((sourceUri, index) => ({
        projectKey: `configured-${index}`,
        projectRootUri: sourceUri.replace(/\/aurelia\.project\.json$/u, ""),
        sourceUri,
        appliedExcludedSourceRootUris: [],
        diagnosticCount: 0,
      })),
    },
  };
}

function sessionWatchers(client: FakeRawClient): Array<{ disposed: boolean }> {
  const fileEvents = client.options.synchronize?.fileEvents;
  return (Array.isArray(fileEvents) ? fileEvents : fileEvents == null ? [] : [fileEvents]) as unknown as Array<{
    disposed: boolean;
  }>;
}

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
