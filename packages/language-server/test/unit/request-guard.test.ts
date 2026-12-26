import {
  SemanticRuntimeAnalysisCurrentnessError,
  ManagedSemanticWorkspaceOperationStaleError,
} from "@aurelia-ls/semantic-runtime";
import {
  LSPErrorCodes,
  ResponseError,
} from "vscode-languageserver/node";
import { describe, expect, test, vi } from "vitest";
import {
  requestFailure,
  runSemanticRuntimeDocumentRequest,
  runSemanticRuntimeDiagnosticRequest,
  runSemanticRuntimeRequest,
} from "../../src/handlers/request-guard.js";
import { SemanticRuntimeLspRequestAbortedError } from "../../src/runtime/semantic-runtime-session.js";
import { LanguageServerSupportLedger } from "../../src/support-snapshot.js";
import { diagnosticBundleFrames } from "../../src/diagnostic-failure.js";
import { readAureliaDiagnosticFailureData, readAureliaSupportDiagnosticFailure, readAureliaSupportRepeatedStaleDiagnostic } from "../../src/protocol.js";

function context() {
  const generation = {
    workspaceGeneration: 1,
    sourceGeneration: 2,
    fingerprint: "test-generation",
  };
  const operation = {
    generation,
    authoredSourceOwnership: vi.fn(async (_uri: string) => ({
      value: {
        sourceFilePath: "/app/src/app.html",
        templateOwned: true,
        owners: [{ projectKey: "app" }],
      },
    })),
  };
  return {
    ownsDocument: vi.fn(() => true),
    presentations: { capture: () => ({ isCurrent: () => true }) },
    semanticRuntime: {
      runRequest: vi.fn(async (
        _isCancellationRequested: (() => boolean) | null,
        request: (operation: unknown) => unknown,
      ) => await request(operation)),
      runDiagnosticRequest: vi.fn(async (
        _isCancellationRequested: (() => boolean) | null,
        _request: unknown,
        render: (operation: unknown) => unknown,
      ) => await render(operation)),
    },
    testOperation: operation,
    logger: {
      log: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
    supportLedger: new LanguageServerSupportLedger(),
  };
}

const token = {
  isCancellationRequested: false,
  onCancellationRequested: vi.fn(),
};

const diagnosticRequest = {
  uri: "file:///app/src/app.html",
  identifier: "aurelia",
  previousResultId: null,
  projectionKey: "test-diagnostics/v1",
};

describe("semantic-runtime request boundary", () => {
  test.each([
    ["cancelled", LSPErrorCodes.RequestCancelled],
    ["stale", LSPErrorCodes.ContentModified],
  ] as const)("maps %s semantic work to its protocol error", async (reason, code) => {
    const ctx = context();

    const request = runSemanticRuntimeRequest(
      ctx as never,
      "hover",
      token as never,
      () => { throw new SemanticRuntimeLspRequestAbortedError(reason); },
      "file:///app/src/app.html",
    );

    await expect(request).rejects.toMatchObject({ code });
    if (reason === "stale") {
      expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(reason));
      expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
        '"staleOrigin":"request-generation"',
      ));
    } else {
      expect(ctx.logger.log).not.toHaveBeenCalled();
    }
    expect(ctx.supportLedger.snapshot(new Uint8Array(32).fill(9)).recentTerminals).toEqual([
      expect.objectContaining({
        feature: "hover",
        outcome: reason === "cancelled" ? "client-cancelled" : "stale",
      }),
    ]);
  });

  test("keeps an internal failure distinct when cancellation happens concurrently", async () => {
    const ctx = context();
    const cancelledToken = { ...token, isCancellationRequested: true };

    const request = runSemanticRuntimeRequest(
      ctx as never,
      "completion",
      cancelledToken as never,
      () => { throw new Error("internal failure won"); },
      "file:///app/src/app.html",
    );

    await expect(request).rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed });
    expect(ctx.supportLedger.snapshot(new Uint8Array(32).fill(9)).recentTerminals).toEqual([
      expect.objectContaining({
        outcome: "failed",
        clientCancellationRequested: true,
        underlyingStale: false,
      }),
    ]);
  });

  test("preserves deliberate protocol errors without logging or reclassification", () => {
    const ctx = context();
    const expected = new ResponseError(LSPErrorCodes.RequestFailed, "Rename was refused.");

    const actual = requestFailure(ctx as never, "rename", expected);

    expect(actual).toBe(expected);
    expect(ctx.logger.error).not.toHaveBeenCalled();
  });

  test("logs unexpected failures and exposes only a stable request-failed message", async () => {
    const ctx = context();

    const request = runSemanticRuntimeRequest(
      ctx as never,
      "completion",
      token as never,
      () => { throw new Error("private stack detail"); },
    );

    await expect(request).rejects.toMatchObject({
      code: LSPErrorCodes.RequestFailed,
      message: "Aurelia completion failed. See the Aurelia language server output for details.",
    });
    expect(ctx.logger.error).toHaveBeenCalledWith(expect.stringContaining("private stack detail"));
  });

  test("passes a live cancellation probe into the semantic request guard", async () => {
    const ctx = context();
    const mutableToken = { ...token, isCancellationRequested: false };

    await runSemanticRuntimeRequest(
      ctx as never,
      "references",
      mutableToken as never,
      () => undefined,
    );

    const probe = ctx.semanticRuntime.runRequest.mock.calls[0]?.[0];
    expect(probe?.()).toBe(false);
    mutableToken.isCancellationRequested = true;
    expect(probe?.()).toBe(true);
  });

  test("uses one managed operation for exact ownership and document feature work", async () => {
    const ctx = context();
    const handler = vi.fn(async (_operation: unknown) => "owned");

    const result = await runSemanticRuntimeDocumentRequest(
      ctx as never,
      "hover",
      token as never,
      "file:///app/src/app.html",
      () => "not-authored",
      handler,
    );

    expect(result).toBe("owned");
    expect(ctx.semanticRuntime.runRequest).toHaveBeenCalledOnce();
    expect(ctx.testOperation.authoredSourceOwnership).toHaveBeenCalledWith(
      "file:///app/src/app.html",
    );
    expect(handler).toHaveBeenCalledWith(ctx.testOperation);
  });

  test("returns the neutral result without running semantic feature work for an unowned source", async () => {
    const ctx = context();
    ctx.testOperation.authoredSourceOwnership.mockResolvedValue({
      value: { sourceFilePath: "/app/golden/app.html", templateOwned: false, owners: [] },
    });
    const handler = vi.fn(async () => "owned");

    const result = await runSemanticRuntimeDocumentRequest(
      ctx as never,
      "completion",
      token as never,
      "file:///app/golden/app.html",
      () => "not-authored",
      handler,
    );

    expect(result).toBe("not-authored");
    expect(handler).not.toHaveBeenCalled();
  });

  test("keeps project-aware ambiguity available while standard document providers require one exact owner", async () => {
    const ctx = context();
    ctx.testOperation.authoredSourceOwnership.mockResolvedValue({
      value: {
        sourceFilePath: "/app/src/shared.html",
        templateOwned: true,
        owners: [{ projectKey: "alpha" }, { projectKey: "beta" }],
      },
    });
    const projectAwareHandler = vi.fn(async () => "project-aware");
    const standardHandler = vi.fn(async () => "standard");
    const exactFallback = vi.fn(() => "not-authored");

    await expect(runSemanticRuntimeDocumentRequest(
      ctx as never,
      "templateResourceAvailability",
      token as never,
      "file:///app/src/shared.html",
      () => "not-authored",
      projectAwareHandler,
    )).resolves.toBe("project-aware");
    await expect(runSemanticRuntimeDocumentRequest(
      ctx as never,
      "semanticTokens",
      token as never,
      "file:///app/src/shared.html",
      exactFallback,
      standardHandler,
      { requireExactProjectOwner: true },
    )).resolves.toBe("not-authored");

    expect(projectAwareHandler).toHaveBeenCalledOnce();
    expect(exactFallback).toHaveBeenCalledWith(ctx.testOperation, "ambiguous");
    expect(standardHandler).not.toHaveBeenCalled();
  });

  test("does not query semantic ownership for a URI outside the coarse workspace boundary", async () => {
    const ctx = context();
    ctx.ownsDocument.mockReturnValue(false);

    const result = await runSemanticRuntimeDocumentRequest(
      ctx as never,
      "definition",
      token as never,
      "file:///elsewhere/external.html",
      () => null,
      () => ({ uri: "unexpected" }),
    );

    expect(result).toBeNull();
    expect(ctx.testOperation.authoredSourceOwnership).not.toHaveBeenCalled();
  });

  test.each(["empty", "candidate", "ambiguous", "cancelled"] as const)(
    "keeps one request but never uses the diagnostic preflight as authority for a repair: %s", async outcome => {
      const ctx = context();
      const live = { ...token };
      const handler = vi.fn(async () => "planned");
      const answer = runSemanticRuntimeDocumentRequest(
        ctx as never, "codeAction", live as never, diagnosticRequest.uri, () => "unavailable", handler, {
          requireExactProjectOwner: true,
          preflight: async () => {
            if (outcome === "cancelled") live.isCancellationRequested = true;
            if (outcome === "ambiguous") ctx.testOperation.authoredSourceOwnership.mockResolvedValue({
              value: { sourceFilePath: "/app/src/app.html", templateOwned: true, owners: [{ projectKey: "app" }, { projectKey: "other" }] },
            });
            return outcome === "empty" ? null : undefined;
          },
        },
      );
      if (outcome === "cancelled") await expect(answer).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
      else expect(await answer).toBe(outcome === "empty" ? null : outcome === "candidate" ? "planned" : "unavailable");
      const admissions = outcome === "candidate" || outcome === "ambiguous" ? 2 : 1;
      expect(ctx.semanticRuntime.runRequest).toHaveBeenCalledTimes(admissions);
      expect(ctx.testOperation.authoredSourceOwnership).toHaveBeenCalledTimes(admissions);
      expect(handler).toHaveBeenCalledTimes(outcome === "candidate" ? 1 : 0);
      expect(ctx.supportLedger.snapshot(new Uint8Array(32).fill(9)).recentTerminals).toMatchObject([
        { feature: "codeAction", outcome: outcome === "cancelled" ? "client-cancelled" : "succeeded" },
      ]);
    },
  );
  test("maps nominal managed-operation staleness without accepting shaped impostors", async () => {
    const ctx = context();
    const staleRequest = runSemanticRuntimeRequest(
      ctx as never,
      "definition",
      token as never,
      () => { throw managedStaleError(); },
    );

    await expect(staleRequest).rejects.toMatchObject({ code: LSPErrorCodes.ContentModified });
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"staleOrigin":"managed-operation"',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"managedReason":"analysis-currentness-changed"',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"changedSemanticFactKeys":["semantic-domain:test"]',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"changedSemanticFactKeyCount":1',
    ));

    const shapedRequest = runSemanticRuntimeRequest(
      ctx as never,
      "definition",
      token as never,
      () => {
        throw {
          name: "ManagedSemanticWorkspaceOperationStaleError",
          code: "SEMANTIC_RUNTIME_OPERATION_STALE",
          reason: "source-world-changed",
        };
      },
    );
    await expect(shapedRequest).rejects.toMatchObject({ code: LSPErrorCodes.RequestFailed });
  });

  test("logs the nominal managed cause wrapped by the LSP request generation", () => {
    const ctx = context();

    const failure = requestFailure(
      ctx as never,
      "prepareRename",
      new SemanticRuntimeLspRequestAbortedError("stale", managedStaleError()),
      "file:///app/src/app.html",
    );

    expect(failure).toMatchObject({ code: LSPErrorCodes.ContentModified });
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"staleOrigin":"managed-operation"',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"analysisBasisRevision":"analysis-basis:1"',
    ));
  });

  test("distinguishes nominal analysis currentness from request-generation staleness", () => {
    const ctx = context();
    const currentness = new SemanticRuntimeAnalysisCurrentnessError({
      message: "Analysis changed.",
      reason: "answer-proof-changed",
      answerLeaseKind: "app-query",
      invalidGenerationKeys: ["generation:test"],
      changedReadKeys: ["read:test"],
      changedFacets: ["facet:test"],
      changedSemanticFactKeys: ["semantic:test"],
    });

    const failure = requestFailure(
      ctx as never,
      "prepareRename",
      new SemanticRuntimeLspRequestAbortedError("stale", currentness),
    );

    expect(failure).toMatchObject({ code: LSPErrorCodes.ContentModified });
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"staleOrigin":"analysis-currentness"',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"analysisReason":"answer-proof-changed"',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"invalidGenerationKeys":["generation:test"]',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"invalidGenerationKeyCount":1',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"changedReadKeys":["read:test"]',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"changedReadKeyCount":1',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"changedFacets":["facet:test"]',
    ));
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining(
      '"changedFacetCount":1',
    ));
  });

  test("bounds logged stale evidence while retaining its total count", () => {
    const ctx = context();
    const changedReadKeys = Array.from({ length: 10 }, (_, index) => `read:${index}`);
    const currentness = new SemanticRuntimeAnalysisCurrentnessError({
      message: "Analysis changed.",
      reason: "answer-proof-changed",
      answerLeaseKind: "app-query",
      invalidGenerationKeys: [],
      changedReadKeys,
      changedFacets: [],
      changedSemanticFactKeys: [],
    });

    requestFailure(
      ctx as never,
      "prepareRename",
      new SemanticRuntimeLspRequestAbortedError("stale", currentness),
    );

    const message = String(ctx.logger.log.mock.calls[0]?.[0]);
    expect(message).toContain(
      '"changedReadKeys":["read:0","read:1","read:2","read:3","read:4","read:5","read:6","read:7"]',
    );
    expect(message).toContain('"changedReadKeyCount":10');
    expect(message).not.toContain("read:8");
    expect(message).not.toContain("read:9");
  });

  test("asks diagnostic clients to retrigger work invalidated by a newer source generation", async () => {
    const ctx = context();

    const request = runSemanticRuntimeDiagnosticRequest(
      ctx as never,
      token as never,
      diagnosticRequest,
      () => { throw new SemanticRuntimeLspRequestAbortedError("stale"); },
    );

    await expect(request).rejects.toMatchObject({
      code: LSPErrorCodes.ServerCancelled,
      data: { retriggerRequest: true },
    });
    expect(ctx.logger.log).toHaveBeenCalledWith(expect.stringContaining("stale"));
  });

  test("does not publish even a cached report into a reopened editor at the same version", async () => {
    const ctx = context();
    let incarnation = 1;
    const host = {
      ...ctx,
      presentations: { capture: () => {
        const captured = incarnation;
        return { version: 1, isCurrent: () => captured === incarnation };
      } },
      semanticRuntime: {
        ...ctx.semanticRuntime,
        runDiagnosticRequest: async () => {
          incarnation++;
          return { kind: "unchanged", resultId: "old" };
        },
      },
    };
    await expect(runSemanticRuntimeDiagnosticRequest(
      host as never, token as never, { ...diagnosticRequest, previousResultId: "old" }, () => [],
    )).rejects.toMatchObject({ code: LSPErrorCodes.ServerCancelled, data: { retriggerRequest: true } });
  });

  test("retains repeated stale diagnostic evidence without treating input changes or cancellations as failures", async () => {
    let version = 1;
    let epoch = 4;
    const ctx = context();
    const host = {
      ...ctx,
      presentations: { capture: () => ({ version, isCurrent: () => true }) },
      semanticRuntime: { ...ctx.semanticRuntime, supportState: () => ({ requestEpoch: epoch }) },
    };
    const pull = (key: string | null, cancelled = false) => runSemanticRuntimeDiagnosticRequest(
      host as never, { ...token, isCancellationRequested: cancelled } as never, diagnosticRequest,
      (_op, stage) => {
        stage("analysis");
        if (key != null) throw new SemanticRuntimeLspRequestAbortedError("stale", new SemanticRuntimeAnalysisCurrentnessError({
          message: "PRIVATE_CAUSE", reason: "computation-inputs-changed", changedReadKeys: [key], changedFacets: ["file-content"],
        }));
        return [];
      },
    );
    const stale = async (key: string) => {
      await expect(pull(key)).rejects.toMatchObject({ code: LSPErrorCodes.ServerCancelled, data: { retriggerRequest: true } });
    };
    const salt = new Uint8Array(32).fill(1);
    const report = () => ctx.supportLedger.snapshot(salt);
    const dependency = "project-input:file-content:/private/customer/template.html";
    await stale(dependency);
    version++;
    await stale(dependency);
    epoch++;
    await stale(dependency);
    await stale("different input");
    await expect(pull(dependency, true)).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
    await stale(dependency);
    await pull(null);
    await stale(dependency);
    expect(report().firstRepeatedStaleDiagnostic).toBeNull();

    await stale(dependency);
    const first = report().firstRepeatedStaleDiagnostic;
    expect(first).toEqual({
      firstSequence: 8, repeatedSequence: 9, nextSuccessfulSequence: null,
      stage: "analysis", documentId: report().recentTerminals.at(-1)?.documentId,
      documentVersion: 2, requestEpoch: 5, changedInputCount: 1, fileContentMismatch: true,
    });
    expect(readAureliaSupportRepeatedStaleDiagnostic({ ...first, path: dependency })).toEqual(first);
    expect(readAureliaSupportRepeatedStaleDiagnostic({ ...first, stage: "PRIVATE_CAUSE" })).toBeNull();
    expect(ctx.supportLedger.snapshot(new Uint8Array(32).fill(2)).firstRepeatedStaleDiagnostic?.documentId).not.toBe(first?.documentId);
    await pull(null);
    for (let i = 0; i < 150; i++) ctx.supportLedger.beginRequest("hover").finish({ outcome: "succeeded" });
    expect(report().firstRepeatedStaleDiagnostic).toEqual({ ...first, nextSuccessfulSequence: 10 });
    expect(report().firstDiagnosticFailure).toBeNull();
    const json = JSON.stringify(report());
    expect(json).not.toContain(dependency);
    expect(json).not.toContain("PRIVATE_CAUSE");
  });

  test("preserves client cancellation semantics for diagnostic pulls", async () => {
    const ctx = context();

    const request = runSemanticRuntimeDiagnosticRequest(
      ctx as never,
      token as never,
      diagnosticRequest,
      () => { throw new SemanticRuntimeLspRequestAbortedError("cancelled"); },
    );

    await expect(request).rejects.toMatchObject({ code: LSPErrorCodes.RequestCancelled });
    expect(ctx.supportLedger.snapshot(new Uint8Array(32)).firstDiagnosticFailure).toBeNull();
    expect(ctx.logger.error).not.toHaveBeenCalled();
  });

  test("retains the first unexpected pull with its local cause after successful and failed retries evict its terminal", async () => {
    const ctx = context();
    const cause = Object.assign(new TypeError("private-project-value"), { code: "ENOENT" });
    const result = await runSemanticRuntimeDiagnosticRequest(
      ctx as never, token as never, diagnosticRequest, (_operation, setStage) => {
        setStage("analysis");
        throw new Error("local wrapper", { cause });
      },
    ).catch((error: ResponseError<unknown>) => error);
    expect(result).toBeInstanceOf(ResponseError);
    const data = readAureliaDiagnosticFailureData((result as ResponseError<unknown>).data);
    expect(data).toMatchObject({
      stage: "analysis", failureKind: "exception", errorType: "TypeError", systemCode: "ENOENT",
      frames: [], serverBundleSha256: null,
    });
    const identity = { stage: data!.stage, failureKind: data!.failureKind, incidentId: data!.incidentId };
    expect(readAureliaDiagnosticFailureData({ aureliaDiagnosticFailure: identity })).toEqual(identity);
    expect(readAureliaDiagnosticFailureData({ aureliaDiagnosticFailure: { ...data, frames: [{ line: "/private", column: 2 }] } })).toBeNull();
    const log = ctx.logger.error.mock.calls[0]?.[0] as string;
    expect(log).toContain(data!.incidentId);
    expect(log).toContain("private-project-value");
    expect(log).toContain("local wrapper");
    const salt = new Uint8Array(32);
    const first = ctx.supportLedger.snapshot(salt).firstDiagnosticFailure;
    expect(first).toMatchObject({
      ...data, sequence: 1, errorType: "TypeError", code: LSPErrorCodes.RequestFailed,
      systemCode: "ENOENT", documentId: expect.stringMatching(/^document:[a-f\d]{20}$/u), serverBundleSha256: null,
    });
    expect(readAureliaSupportDiagnosticFailure(first)).toEqual(first);
    const hash = "1234567890abcdef".repeat(4);
    expect(readAureliaSupportDiagnosticFailure({ ...first, serverBundleSha256: hash })?.serverBundleSha256).toBe(hash);
    const legacy = { ...first };
    delete legacy.serverBundleSha256;
    expect(readAureliaSupportDiagnosticFailure(legacy)).toEqual(first);
    for (const malformed of [hash.toUpperCase(), hash.slice(1), "../server/main.cjs", 123]) {
      expect(readAureliaSupportDiagnosticFailure({ ...first, serverBundleSha256: malformed })).toBeNull();
    }
    expect(readAureliaSupportDiagnosticFailure({ ...first, errorType: "/private" })).toBeNull();
    expect(readAureliaSupportDiagnosticFailure({ ...first, systemCode: "PRIVATE_VALUE" })).toBeNull();
    expect(JSON.stringify(first)).not.toMatch(/file:|private-project-value|local wrapper/u);
    const otherSalt = new Uint8Array(32).fill(1);
    expect(ctx.supportLedger.snapshot(otherSalt).firstDiagnosticFailure?.documentId).not.toBe(first?.documentId);
    await expect(runSemanticRuntimeDiagnosticRequest(ctx as never, token as never, diagnosticRequest, () => {
      throw new ResponseError(-32603, "second failure");
    })).rejects.toMatchObject({ code: -32603 });
    for (let i = 0; i < 130; i++) {
      await runSemanticRuntimeDiagnosticRequest(ctx as never, token as never, diagnosticRequest, () => []);
    }
    const after = ctx.supportLedger.snapshot(salt);
    expect(after.firstDiagnosticFailure).toEqual(first);
    expect(after.recentTerminals.every((event) => event.outcome === "succeeded")).toBe(true);
  });

  test("records an authored protocol refusal and keeps its message, code and existing data", async () => {
    const ctx = context();
    const refusal = new ResponseError(-32602, "local mapping detail", { owner: true });
    const failure = await runSemanticRuntimeDiagnosticRequest(ctx as never, token as never, diagnosticRequest, (_op, setStage) => {
      setStage("mapping");
      throw refusal;
    }).catch((error: ResponseError<unknown>) => error);
    expect(failure).toMatchObject({ code: -32602, message: refusal.message, data: { owner: true } });
    const details = readAureliaDiagnosticFailureData((failure as ResponseError<unknown>).data);
    expect(details).toMatchObject({ stage: "mapping", failureKind: "response-error" });
    expect(ctx.supportLedger.snapshot(new Uint8Array(32)).firstDiagnosticFailure).toMatchObject({
      ...details, code: -32602, errorType: "ResponseError",
    });
    expect(ctx.logger.error).toHaveBeenCalledWith(expect.stringContaining(refusal.message));
    const scalar = new ResponseError(-32602, "scalar payload", "original");
    await expect(runSemanticRuntimeDiagnosticRequest(ctx as never, token as never, diagnosticRequest, () => { throw scalar; }))
      .rejects.toBe(scalar);
  });

  test("extracts only exact packaged server frame coordinates", () => {
    const bundle = "/installed extension/dist/server/main.cjs";
    const stack = [
      "TypeError: private source", "    at private (/other/main.cjs:88:4)",
      `    at alias (${bundle}:21:9)`, `    at ${bundle}:12:5`, `    at alias (/untrusted${bundle}:1:6)`,
    ].join("\n");
    expect(diagnosticBundleFrames(stack, bundle)).toEqual([{ line: 21, column: 9 }, { line: 12, column: 5 }]);
    expect(diagnosticBundleFrames(stack, null)).toEqual([]);
  });

  test("gives live client cancellation precedence over concurrent managed staleness", async () => {
    const ctx = context();
    const mutableToken = { ...token, isCancellationRequested: false };

    const request = runSemanticRuntimeDiagnosticRequest(
      ctx as never,
      mutableToken as never,
      diagnosticRequest,
      () => {
        mutableToken.isCancellationRequested = true;
        throw managedStaleError();
      },
    );

    const failure = await request.catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: LSPErrorCodes.RequestCancelled });
    expect(failure).not.toMatchObject({ data: { retriggerRequest: true } });
    expect(ctx.supportLedger.snapshot(new Uint8Array(32).fill(9)).recentTerminals).toEqual([
      expect.objectContaining({
        outcome: "client-cancelled",
        clientCancellationRequested: true,
        underlyingStale: true,
        staleFacts: expect.objectContaining({ origin: "managed-operation" }),
      }),
    ]);
  });

  test("asks diagnostic clients to retrigger nominal managed-operation staleness", async () => {
    const ctx = context();

    const request = runSemanticRuntimeDiagnosticRequest(
      ctx as never,
      token as never,
      diagnosticRequest,
      () => { throw managedStaleError(); },
    );

    await expect(request).rejects.toMatchObject({
      code: LSPErrorCodes.ServerCancelled,
      data: { retriggerRequest: true },
    });
  });
});

function managedStaleError(): ManagedSemanticWorkspaceOperationStaleError {
  return new ManagedSemanticWorkspaceOperationStaleError({
    message: "Managed semantic operation became stale.",
    reason: "analysis-currentness-changed",
    currentnessKind: null,
    previousSourceWorldRevision: "source-world:1",
    nextSourceWorldRevision: "source-world:1",
    analysisBasisRevision: "analysis-basis:1",
    changedReadKeys: [],
    changedFacets: [],
    changedSemanticFactKeys: ["semantic-domain:test"],
  });
}
