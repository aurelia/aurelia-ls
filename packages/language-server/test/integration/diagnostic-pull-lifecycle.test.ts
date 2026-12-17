import { expect, test, vi } from "vitest";
import { once } from "node:events";
import fs from "node:fs";
import { join } from "node:path";
import {
  changeDocument,
  createAureliaAppFixture,
  fileUri,
  initialize,
  observeDiagnosticRefreshes,
  openDocument,
  positionAt,
  startServer,
  waitForExit,
} from "./helpers/lsp-harness.js";

test("real stdio diagnostics prove full, unchanged, edit invalidation, and unchanged reuse", async () => {
  const initialHtml = "<template>${existing}</template>";
  const changedHtml = "<template>${missingAfterEdit}</template>";
  // This case expects one invalidation URI. The system temp directory can itself be a link.
  const fixture = fs.realpathSync.native(createAureliaAppFixture({
    "src/app.ts": [
      "import { customElement } from 'aurelia';",
      "import template from './app.html';",
      "@customElement({ name: 'app-root', template })",
      "export class AppRoot {",
      "  existing = 'ready';",
      "}",
    ].join("\n"),
    "src/app.html": initialHtml,
  }));
  const uri = fileUri(fixture, "src/app.html");
  const coverage = process.env.AURELIA_LS_STDIO_COVERAGE_DIRECTORY;
  const { connection, child, dispose, getStderr, pullDiagnosticReport } = startServer(fixture, coverage);
  const refreshes = observeDiagnosticRefreshes();
  const requests = vi.spyOn(connection, "sendRequest");

  try {
    const initializeResult = await initialize(connection, child, getStderr, fixture, {
      diagnostics: refreshes,
    }) as { readonly capabilities?: { readonly diagnosticProvider?: unknown } };
    expect(initializeResult.capabilities?.diagnosticProvider).toEqual({
      identifier: "aurelia",
      interFileDependencies: true,
      workspaceDiagnostics: false,
    });

    openDocument(connection, uri, "html", initialHtml, 1);

    const first = await pullDiagnosticReport(uri);
    expect(first.kind).toBe("full");
    if (first.kind !== "full") throw new Error("Expected initial full diagnostics report.");
    expect(first.items).toEqual([]);
    const firstResultId = first.resultId;

    const firstReuse = await pullDiagnosticReport(uri, firstResultId);
    expect(firstReuse).toEqual({ kind: "unchanged", resultId: firstResultId, retainedItems: [] });

    const changeCursor = refreshes.events.length;
    const beforeChange = requests.mock.calls.length;
    changeDocument(connection, uri, changedHtml, 2);
    // No further diagnostic request until the server has asked for one.
    const pair = await refreshes.waitForRefreshAfter(changeCursor);
    expect(requests).toHaveBeenCalledTimes(beforeChange);
    expect(pair.map(event => event.kind)).toEqual(["analysisChanged", "diagnosticRefresh"]);
    expect(pair[0]).toMatchObject({
      params: {
        fingerprint: expect.any(String), changeKind: "source-text",
        changedSourceUris: [uri],
      },
    });
    expect(pair[0]).not.toHaveProperty("params.uri");

    const changed = await pullDiagnosticReport(uri, firstResultId);
    expect(changed.kind).toBe("full");
    if (changed.kind !== "full") throw new Error("Expected edit-invalidated full diagnostics report.");
    expect(changed.resultId).not.toBe(firstResultId);
    const start = changedHtml.indexOf("missingAfterEdit");
    expect(changed.items).toEqual([expect.objectContaining({
      code: "missing-expression-member",
      message: expect.stringContaining("missingAfterEdit"),
      range: { start: positionAt(changedHtml, start), end: positionAt(changedHtml, start + "missingAfterEdit".length) },
    })]);
    const changedResultId = changed.resultId;

    const changedReuse = await pullDiagnosticReport(uri, changedResultId);
    expect(changedReuse).toEqual({ kind: "unchanged", resultId: changedResultId, retainedItems: changed.items });
    expect(refreshes.events.map((event) => event.kind)).toEqual([
      "analysisChanged",
      "diagnosticRefresh",
    ]);

    const repairCursor = refreshes.events.length;
    const beforeRepair = requests.mock.calls.length;
    changeDocument(connection, uri, initialHtml, 3);
    const signals = await refreshes.waitForRefreshAfter(repairCursor);
    expect(requests).toHaveBeenCalledTimes(beforeRepair);
    expect(signals.map(event => event.kind)).toEqual(["analysisChanged", "diagnosticRefresh"]);
    const repaired = await pullDiagnosticReport(uri, changedResultId);
    expect(repaired).toMatchObject({ kind: "full", items: [] });
    expect(repaired.resultId).not.toBe(changedResultId);
    expect(await pullDiagnosticReport(uri, repaired.resultId)).toEqual({
      kind: "unchanged", resultId: repaired.resultId, retainedItems: [],
    });

    // Only the opt-in sample needs Node to flush the child profile on normal exit.
    // Keep every diagnostic assertion above and the hard-kill fallback below.
    if (coverage) {
      let timer: ReturnType<typeof setTimeout>;
      try {
        await Promise.race([
          Promise.all([
            once(child, "close"),
            connection.sendRequest("shutdown").then(() => connection.sendNotification("exit")),
          ]),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("stdio coverage shutdown timed out")), 2_000);
          }),
        ]);
        expect([child.exitCode, child.signalCode]).toEqual([0, null]);
        fs.writeFileSync(join(coverage, "parent.json"), JSON.stringify({
          workerPid: process.pid, pid: child.pid, argv: child.spawnargs,
          code: child.exitCode, signal: child.signalCode, coverage,
        }), { flag: "wx" });
      } finally {
        clearTimeout(timer);
      }
    }
  } finally {
    requests.mockRestore();
    dispose();
    if (!coverage || (child.exitCode == null && child.signalCode == null)) child.kill("SIGKILL");
    await waitForExit(child);
    fs.rmSync(fixture, { recursive: true, force: true });
  }
}, 60000);
