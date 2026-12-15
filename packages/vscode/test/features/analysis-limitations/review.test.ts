import { describe, expect, test, vi } from "vitest";
import type { AnalysisLimitationItem } from "@aurelia-ls/language-server/protocol";
import {
  reviewAnalysisLimitations,
  type AnalysisLimitationReviewEntry,
} from "../../../out/features/analysis-limitations/review.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { createVscodeApi } from "../../helpers/vscode-stub.js";

const dynamicRegistrationSpreadRuleId: `${AnalysisLimitationItem["ruleId"]}` =
  "aurelia.analysis.dynamic-registration-spread";
const openCoverage: `${AnalysisLimitationItem["currentCoverage"]}` = "open";

function row(configured: boolean, sourceLine = 4, root = "file:///repo"): AnalysisLimitationItem {
  const source = {
    state: "available" as const,
    location: {
      uri: `${root}/src/main.ts`,
      range: { start: { line: sourceLine, character: 3 }, end: { line: sourceLine, character: 15 } },
    },
  };
  return {
    findingKey: "finding:one",
    ruleId: dynamicRegistrationSpreadRuleId as AnalysisLimitationItem["ruleId"],
    authority: "semantic-runtime-rule",
    title: "Engine finding title",
    explanation: "Engine explanation of uncertainty.",
    action: "Engine-authored next action.",
    reason: {
      summary: "The registration spread remains dynamic.",
      seamKindKeys: [],
      boundaryKinds: [],
      reasonKinds: [],
    },
    source,
    currentCoverage: openCoverage as AnalysisLimitationItem["currentCoverage"],
    evidence: { openSeamSiteKey: "site:one", seamKeys: [], materializations: [], products: [] },
    effectivePolicy: {
      ruleId: dynamicRegistrationSpreadRuleId as AnalysisLimitationItem["ruleId"],
      disposition: "information",
      authority: configured ? "project-configuration" : "default",
      source: configured
        ? {
            state: "available" as const,
            location: {
              uri: `${root}/aurelia.project.json`,
              range: { start: { line: 8, character: 2 }, end: { line: 8, character: 60 } },
            },
          }
        : { state: "absent" as const },
    },
  };
}

function entry(configured: boolean, sourceLine = 4): AnalysisLimitationReviewEntry {
  return {
    workspaceKey: "file:///repo",
    workspaceUri: "file:///repo",
    projectKey: "app",
    projectLabel: "repo · app",
    fingerprint: "semantic-runtime:one",
    row: row(configured, sourceLine),
  };
}

describe("analysis limitation review", () => {
  test("uses engine-authored copy and opens the exact finding range", async () => {
    const { vscode: stub, recorded } = createVscodeApi();
    const showQuickPick = vi.fn(async (items: readonly unknown[]) => items[0]);
    Object.assign(stub.window, { showQuickPick });
    const logger = { warn: vi.fn() };

    const opened = await reviewAnalysisLimitations(
      stub as unknown as VscodeApi,
      logger,
      [entry(false)],
      async (selected) => [selected],
    );

    expect(opened).toBe(true);
    expect(showQuickPick.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({
        label: "repo · app · src/main.ts:5:4",
        description: "Engine finding title",
        detail: "information (default) · Engine explanation of uncertainty. Engine-authored next action.",
      }),
    ]);
    expect(recorded.openedDocuments[0]?.uri.toString()).toBe("file:///repo/src/main.ts");
    expect(recorded.shownDocuments[0]?.opts).toEqual(expect.objectContaining({
      preview: true,
      selection: expect.objectContaining({
        start: expect.objectContaining({ line: 4, character: 3 }),
        end: expect.objectContaining({ line: 4, character: 15 }),
      }),
    }));
  });

  test("offers exact configuration navigation only for an authored policy source", async () => {
    const { vscode: stub, recorded } = createVscodeApi();
    const showQuickPick = vi.fn(async (items: readonly unknown[]) => items.at(-1));
    Object.assign(stub.window, { showQuickPick });

    await reviewAnalysisLimitations(
      stub as unknown as VscodeApi,
      { warn: vi.fn() },
      [entry(true)],
      async (selected) => [selected],
    );

    expect(showQuickPick.mock.calls[0]?.[0]).toMatchObject([
      { label: "repo · app · src/main.ts:5:4", detail: expect.stringContaining("information (aurelia.project.json)") },
      {
        label: "Open Configuration · repo · app",
        description: "information · aurelia.project.json:9:3",
        detail: "Engine finding title",
      },
    ]);
    expect(recorded.openedDocuments[0]?.uri.toString()).toBe("file:///repo/aurelia.project.json");

    const absent = createVscodeApi();
    const absentPicker = vi.fn(async (_items: readonly unknown[]) => undefined);
    Object.assign(absent.vscode.window, { showQuickPick: absentPicker });
    await reviewAnalysisLimitations(
      absent.vscode as unknown as VscodeApi,
      { warn: vi.fn() },
      [entry(false)],
      async (selected) => [selected],
    );
    expect((absentPicker.mock.calls[0]?.[0] as readonly unknown[])).toHaveLength(1);
  });

  test("distinguishes authored sites in a nested project, preserving one exact policy target and cancellation", async () => {
    const { vscode, recorded } = createVscodeApi();
    const items = vi.fn(async (_items: readonly unknown[]) => undefined);
    Object.assign(vscode.window, { showQuickPick: items });
    const entries = [4, 9].map((line): AnalysisLimitationReviewEntry => {
      const finding = row(true, line, "file:///repo/apps/my%20app");
      return {
        ...entry(true),
        row: {
          ...finding,
          findingKey: `finding:internal:${line}`,
          effectivePolicy: { ...finding.effectivePolicy, disposition: "warning" },
        },
      };
    });
    const reprove = vi.fn();
    expect(await reviewAnalysisLimitations(vscode as never, { warn: vi.fn() }, entries, reprove)).toBe(false);
    expect(items.mock.calls[0]![0]).toMatchObject([
      { label: "repo · app · apps/my app/src/main.ts:5:4", detail: expect.stringContaining("warning (aurelia.project.json)") },
      { label: "repo · app · apps/my app/src/main.ts:10:4" },
      { label: "Open Configuration · repo · app", description: "warning · apps/my app/aurelia.project.json:9:3" },
    ]);
    expect(reprove).not.toHaveBeenCalled();
    expect(recorded.openedDocuments).toEqual([]);
  });

  test("does not mistake an unavailable configured location for a default or offer a guessed target", async () => {
    const { vscode, recorded } = createVscodeApi();
    const items = vi.fn(async (rows: readonly unknown[]) => rows[0]);
    Object.assign(vscode.window, { showQuickPick: items });
    const selected = entry(true);
    const unavailable = { state: "unavailable", reason: "source-range-mismatch" } as const;
    const input = {
      ...selected,
      row: {
        ...selected.row, source: unavailable,
        effectivePolicy: { ...selected.row.effectivePolicy, source: unavailable },
      },
    };
    expect(await reviewAnalysisLimitations(vscode as never, { warn: vi.fn() }, [input], async () => [input])).toBe(false);
    expect(items.mock.calls[0]![0]).toMatchObject([{
      label: "repo · app · Source unavailable",
      detail: expect.stringContaining("information (aurelia.project.json)"),
    }]);
    expect(recorded.openedDocuments).toEqual([]);
  });

  test("re-proves the accepted finding and refuses a row that vanished while the picker was open", async () => {
    const { vscode: stub, recorded } = createVscodeApi();
    Object.assign(stub.window, { showQuickPick: async (items: readonly unknown[]) => items[0] });
    const reprove = vi.fn(async () => [] as readonly AnalysisLimitationReviewEntry[]);

    const opened = await reviewAnalysisLimitations(
      stub as unknown as VscodeApi,
      { warn: vi.fn() },
      [entry(false)],
      reprove,
    );

    expect(opened).toBe(false);
    expect(reprove).toHaveBeenCalledOnce();
    expect(recorded.openedDocuments).toEqual([]);
    expect(recorded.infoMessages).toContain(
      "Could not confirm this limitation for repo · app. Check the project in Aurelia Resources.",
    );
  });

  test("uses the freshly mapped source when the stable finding survives a newer generation", async () => {
    const { vscode: stub, recorded } = createVscodeApi();
    Object.assign(stub.window, { showQuickPick: async (items: readonly unknown[]) => items[0] });

    await reviewAnalysisLimitations(
      stub as unknown as VscodeApi,
      { warn: vi.fn() },
      [entry(false, 4)],
      async () => [{ ...entry(false, 9), fingerprint: "semantic-runtime:two" }],
    );

    const selection = recorded.shownDocuments[0]?.opts as { readonly selection?: { readonly start?: { readonly line?: number } } };
    expect(selection.selection?.start?.line).toBe(9);
  });

  test("does not navigate to the former setting when the same level now comes from the default", async () => {
    const { vscode, recorded } = createVscodeApi();
    Object.assign(vscode.window, { showQuickPick: async (items: readonly unknown[]) => items.at(-1) });
    const opened = await reviewAnalysisLimitations(
      vscode as unknown as VscodeApi,
      { warn: vi.fn() },
      [entry(true)],
      async () => [{ ...entry(false), fingerprint: "semantic-runtime:two" }],
    );
    expect(opened).toBe(false);
    expect(recorded.openedDocuments).toEqual([]);
    expect(recorded.infoMessages).toEqual(["The exact Aurelia project configuration location is not currently available."]);
  });
});
