import { readFileSync } from "node:fs";
import type { CancellationToken, Disposable, QuickPickItem } from "vscode";
import { expect, test, vi } from "vitest";
import {
  aureliaWorkspaceEditContentRevision, type ReviewLocation, type RouterMigrationEntry, type RouterMigrationParams,
  type RouterMigrationEditParams, type RouterMigrationEditResponse, type RouterMigrationResponse, type RouterMigrationReview,
} from "@aurelia-ls/language-server/protocol";
import { UserCommandsFeature } from "../../../out/features/commands/user-commands.js";
import type { MigrationFilter, MigrationItem } from "../../../out/features/commands/router-migration-items.js";
import { AureliaCommand } from "../../../out/product-contract.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { createTestServices } from "../../helpers/test-helpers.js";
import { createVscodeApi, stubExtensionContext } from "../../helpers/vscode-stub.js";

const target = "redesign-2595-a46dfd2565";
const origin = "file:///repo/app/main.ts";
const text = "this.router.load('reports')";
const range = { start: { line: 0, character: 17 }, end: { line: 0, character: 26 } };
function source(file: string, version: number | null = null): ReviewLocation {
  return { uri: "file:///repo/" + file, range, documentVersion: version, contentRevision: aureliaWorkspaceEditContentRevision(text) };
}
const call = source("app/calls.js");
const owner = source("app/routes.ts");
const placement = source("app/north.ts");
const configuration = source("app/aurelia.project.json", 7);
const counts = {
  rows: 5, sites: 4, template: 2, imperative: 2, guard: 1,
  changed: 1, unchanged: 1, unknown: 1, notOurs: 1, gap: 1,
  sitesByStatus: { changed: 1, unchanged: 1, unknown: 1, notOurs: 1, gap: 1 },
};
const destination = {
  component: "Archive", id: "reports", match: "id" as const, viewport: "left", parameters: { id: "42" }, declaration: owner,
};
const before = {
  disposition: "planned", summary: "ID wins.", destination, href: "/reports", address: "/archive",
  copied: destination, reload: { ...destination, component: "Third" }, saved: null,
};
const entry: RouterMigrationEntry = {
  id: "north-call", siteId: "shared", kind: "imperative", operation: "load", text: "'reports'", status: "changed",
  source: call, owner: "Leaf", ownerSource: owner, placement: "North", placementSource: placement,
  registration: source("app/main.ts", 1), installedVersion: "2.0.0-rc.2", activeProfile: "2.0.0-rc.2",
  before, after: { ...before, destination: { ...destination, component: "Report", match: "path" }, saved: destination, summary: "Path wins." },
  legacy: null, reason: "Same text can retarget.",
  alternatives: [{ value: "{ component: 'reports' }", preserves: "Archive", tradeoff: "New copied address" }],
  manualChecks: ["Verify bookmarks."], omissions: ["legacy"],
};
const review: RouterMigrationReview = {
  status: "review", target, targetRevision: "a46dfd25650105672933a1769d71f0c33fce3a5c",
  projectRootUri: "file:///repo/app", documentVersion: 1, projectKey: "app", activeProfile: "installed",
  reviewKey: "review", evidenceKey: "page", revision: "inventory", coverage: "open", summary: "Review all sites.",
  configuration: { source: configuration, applicationState: "applied", diagnosticCount: 0 },
  manualChecks: ["Verify the old links."], totals: counts, selected: counts, pageCounts: counts,
  rows: [entry, { ...entry, id: "south-call", placement: "South", status: "unchanged" }],
  page: { size: 2, cursor: null, nextCursor: "second", returnedRows: 2, totalRows: 5, exhausted: false },
};

type Item = QuickPickItem & Partial<MigrationItem> & { readonly filter?: MigrationFilter };
const pickAction = (action: string) => (items: readonly Item[]) => items.find(item => item.action === action);

function harness() {
  const { vscode, recorded } = createVscodeApi();
  const api = vscode as unknown as VscodeApi;
  const { errors, logger } = createTestServices(api);
  const buffer = (uri: string, version: number) => ({
    uri: vscode.Uri.parse(uri), version, languageId: "typescript", text, isClosed: false, isDirty: false, getText: () => text,
  });
  const active = buffer(origin, 1);
  const config = { ...buffer(configuration.uri, 7), isDirty: true };
  const sibling = buffer("file:///repo/app/dependency.ts", 3);
  const session = { client: {}, incarnation: 1, folder: { uri: vscode.Uri.parse("file:///repo") } };
  const getRouterMigration = vi.fn(async (_params: RouterMigrationParams, _token: CancellationToken): Promise<RouterMigrationResponse> => review);
  const getRouterMigrationEdit = vi.fn(async (
    _params: RouterMigrationEditParams, _token: CancellationToken,
  ): Promise<RouterMigrationEditResponse> => ({ status: "unavailable" }));
  const subscription = () => ({ dispose() {} });
  const contributions: Disposable[] = [];
  UserCommandsFeature.activate({
    vscode: api, extension: stubExtensionContext(vscode), errors, logger,
    lsp: { getRouterMigration, getRouterMigrationEdit, onAnalysisChanged: subscription },
    languageClient: { sessions: [], sessionForUri: () => session, onDidChangeSessions: subscription },
  } as never, contribution => { contributions.push(contribution); return contribution; });
  const progress = new vscode.CancellationTokenSource();
  const pick = vi.fn<(items: readonly Item[]) => Item | undefined>();
  const message = vi.fn((_label: string, _options?: { detail?: string }, ...buttons: { title: string }[]) =>
    buttons.find(button => button.title === "Open Source"));
  const open = vi.fn(async (uri: { toString(): string }) => buffer(uri.toString(), 1));
  Object.assign(vscode, { ProgressLocation: { Notification: 15 } });
  Object.assign(vscode.window, {
    activeTextEditor: { document: active }, showQuickPick: pick, showInformationMessage: message,
    withProgress: (_: unknown, task: (reporter: object, token: typeof progress.token) => Promise<unknown>) => task({}, progress.token),
  });
  Object.assign(vscode.workspace, {
    textDocuments: [active, config, sibling], asRelativePath: (uri: { fsPath: string }) => uri.fsPath,
    openTextDocument: open,
  });
  const run = () => recorded.commandHandlers.get(AureliaCommand.ReviewRouterMigration)!({
    uri: "file:///other/override.ts", target: "redesign-2595", page: { cursor: "foreign" },
  });
  return { run, pick, message, getRouterMigration, getRouterMigrationEdit, recorded, active, config, session, sibling, open, progress, buffer, vscode,
    dispose: () => contributions.forEach(item => item.dispose()) };
}

test.each([
  ["app.html", "plaintext"], ["app.ts", "plaintext"], ["package.json", "json"], ["tsconfig.app.json", "jsonc"],
  ["node_modules/@aurelia/router/package.json", "json"], ["aurelia.project.json", "plaintext"],
])("does not mistake an unsynchronized dirty %s for captured evidence", async (file, languageId) => {
  const h = harness();
  const buffer = file === "aurelia.project.json" ? h.config : h.sibling;
  Object.assign(buffer, { uri: h.vscode.Uri.parse("file:///repo/app/" + file), isDirty: true, languageId });
  h.message.mockImplementationOnce((_, __) => {
    buffer.isDirty = false;
    return { title: "Recheck" };
  });
  await h.run();
  expect(h.message.mock.calls[0]?.[0]).toContain("cannot see unsaved changes");
  expect(h.message.mock.calls[0]?.[0]).toContain(buffer.uri.fsPath);
  expect(h.getRouterMigration).toHaveBeenCalledOnce();
  expect(h.pick).toHaveBeenCalledOnce();
});

test("the opt-in inventory command is available from template, script and native config", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
  const command = AureliaCommand.ReviewRouterMigration;
  expect(manifest.contributes.commands).toContainEqual({ command, category: "Aurelia", title: "Review Router Migration to #2595" });
  expect(manifest.contributes.menus.commandPalette).toContainEqual({
    command, when: expect.stringMatching(/aurelia.active.*aurelia\.project\.json.*html.*typescript.*javascript/),
  });
});

test("Review Change uses the original app and whole site even after narrowing to changed placements", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(pickAction("filter"))
    .mockImplementationOnce(items => items.find(item => item.filter?.status === "changed"))
    .mockImplementationOnce(pickAction("finding"));
  h.getRouterMigration.mockImplementation(async request =>
    request.status === "changed" ? { ...review, rows: [entry] } : review);
  h.message.mockImplementationOnce((_, __, ...buttons) => buttons.find(button => button.title === "Review Change"));
  h.getRouterMigrationEdit.mockImplementationOnce(async params => ({
    ...params, targetRevision: review.targetRevision, projectKey: review.projectKey, projectRootUri: review.projectRootUri,
    status: "refused", reason: "The South mount would change.", placements: [],
    preserves: [], tradeoffs: [], manualChecks: ["Verify old links."],
  }));
  await h.run();
  expect(h.getRouterMigrationEdit).toHaveBeenCalledExactlyOnceWith({
    uri: origin, documentVersion: 1, target, reviewKey: "review", revision: "inventory", siteId: "shared",
  }, expect.anything());
  expect(h.message.mock.calls.at(-1)?.[0]).toContain("Review only");
  expect(h.message.mock.calls.at(-1)?.[1]?.detail).toContain("South");
  expect(h.open).not.toHaveBeenCalled();
});

test("shows full project counts and placement evidence, then revalidates the page before navigating a closed JS site", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(pickAction("finding"));
  h.message.mockImplementation((_, __, ...buttons) => buttons.find(button => button.title === "More")
    ?? buttons.find(button => button.title === "Outcomes") ?? buttons.find(button => button.title === "Open Source"));
  await h.run();
  const params = { uri: origin, documentVersion: 1, target, page: { size: 25, cursor: null } };
  // The list, explanation and each page of outcomes are distinct waits for user input.
  const replay = { ...params, reviewKey: "review" };
  expect(h.message.mock.calls.length).toBeGreaterThan(2);
  expect(h.getRouterMigration.mock.calls.map(([request]) => request)).toEqual([
    params, ...Array(h.message.mock.calls.length + 1).fill(replay),
  ]);
  const items = h.pick.mock.calls[0]![0];
  expect(items[0]).toMatchObject({ label: "5 placements at 4 sites", description: expect.stringContaining("unsaved"),
    detail: "1 changed · 1 unchanged · 1 unresolved · 1 not ours · 1 gap" });
  expect(items.filter(item => item.action === "finding").map(item => item.rowId)).toEqual(["north-call", "south-call"]);
  const detail = h.message.mock.calls.map(([, options]) => options?.detail).join("\n");
  for (const phrase of ["Leaf", "North", "ID wins.", "Path wins.", "/reports", "/archive", "Third", "previous address",
    "New copied address", "Verify bookmarks.", "Limited evidence: legacy"]) expect(detail).toContain(phrase);
  expect(h.recorded.shownDocuments[0]?.doc.uri.toString()).toBe(call.uri);
  expect(h.recorded.shownDocuments[0]?.opts).toMatchObject({ selection: range });
});

test("navigates a placement declaration, not just the first matching owner", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(pickAction("finding")).mockImplementationOnce(items => items.find(item => item.label === "Placement"));
  h.message.mockImplementationOnce((_, __, ...buttons) => buttons.find(button => button.title === "Related Sources"));
  await h.run();
  expect(h.recorded.shownDocuments[0]?.doc.uri.toString()).toBe(placement.uri);
});

test.each(["LF", "CRLF", "edited", "dirty", "disk changed", "line added", "live", "late change"])(
  "only accepts editor EOL normalization for a newly opened, still clean source: %s", async outcome => {
    const h = harness();
    const disk = text + "\r\nnext\nlast";
    const eol = outcome === "CRLF" ? "\r\n" : "\n";
    const visible = disk.replace(/\r\n?|\n/gu, eol);
    const selected = {
      ...call, documentVersion: outcome === "live" ? 1 : null, contentRevision: aureliaWorkspaceEditContentRevision(disk),
    };
    const document = {
      ...h.buffer(call.uri, 1), isDirty: outcome === "dirty",
      getText: () => outcome === "edited" ? visible.replace("next", "edit") : outcome === "line added" ? visible + "\n" : visible,
    };
    const includeTarget = () => Object.assign(h.vscode.workspace, { textDocuments: [h.active, h.config, h.sibling, document] });
    if (outcome === "live") includeTarget();
    h.getRouterMigration.mockResolvedValue({ ...review, rows: [{ ...entry, source: selected }] });
    h.pick.mockImplementationOnce(pickAction("finding"));
    h.open.mockImplementationOnce(async () => { includeTarget(); return document; });
    Object.assign(h.vscode.workspace.fs, { readFile: async () => {
      if (outcome === "late change") document.version++;
      return Buffer.from("\uFEFF" + (outcome === "disk changed" ? visible : disk));
    } });
    await h.run();
    if (outcome === "LF" || outcome === "CRLF") {
      expect(h.recorded.shownDocuments[0]?.opts).toMatchObject({ selection: range });
    } else {
      expect(h.recorded.shownDocuments).toEqual([]);
      expect(h.message.mock.calls.at(-1)?.[0]).toContain("changed");
    }
  },
);

test("accepts a proven shared module only inside the same workspace session", async () => {
  for (const uri of ["file:///repo/common/shared.ts", "file:///unrelated/shared.ts"]) {
    const h = harness();
    const shared = { ...call, uri, workspaceDependency: true as const };
    h.getRouterMigration.mockResolvedValue({ ...review, rows: [{ ...entry, source: shared }] });
    h.pick.mockImplementationOnce(pickAction("finding"));
    await h.run();
    if (uri.includes("common")) {
      expect(h.recorded.shownDocuments[0]?.doc.uri.toString()).toBe(uri);
      expect(h.message.mock.calls[0]?.[1]?.detail).toContain("shared workspace dependency");
    } else {
      expect(h.open).not.toHaveBeenCalled();
      expect(h.message.mock.calls[0]?.[0]).toContain("changed");
    }
  }
});

test("a stale continuation can restart without leaking its cursor, filter, evidence or selected destination", async () => {
  const h = harness();
  h.getRouterMigration.mockResolvedValueOnce(review).mockResolvedValueOnce({ status: "stale" })
    .mockResolvedValueOnce({ ...review, reviewKey: "new", rows: [] });
  h.pick.mockImplementationOnce(pickAction("next"));
  h.message.mockImplementationOnce(() => ({ title: "Recheck" }));
  await h.run();
  expect(h.getRouterMigration.mock.calls[1]?.[0]).toMatchObject({ reviewKey: "review", page: { cursor: "second" } });
  expect(h.getRouterMigration.mock.calls[2]?.[0]).toEqual(h.getRouterMigration.mock.calls[0]?.[0]);
  expect(h.open).not.toHaveBeenCalled();
});

test("recheck rebinds the changed origin version and does not inherit the previous selection", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(items => {
    h.active.version++;
    h.getRouterMigration.mockResolvedValue({ ...review, documentVersion: h.active.version, rows: [] });
    return pickAction("recheck")(items);
  });
  await h.run();
  expect(h.getRouterMigration.mock.calls.map(([params]) => params)).toEqual([
    { uri: origin, documentVersion: 1, target, page: { size: 25, cursor: null } },
    { uri: origin, documentVersion: 2, target, page: { size: 25, cursor: null } },
  ]);
  expect(h.message).not.toHaveBeenCalled();
});

test("all placements uses the site ID; filters and previous pages reuse the same inventory, recheck starts fresh", async () => {
  const h = harness();
  h.getRouterMigration.mockImplementation(async request => ({
    ...review, page: { ...review.page, cursor: request.page?.cursor ?? null, nextCursor: request.page?.cursor ? null : "second" },
  }));
  h.pick.mockImplementationOnce(pickAction("next")).mockImplementationOnce(pickAction("previous"))
    .mockImplementationOnce(pickAction("finding")).mockImplementationOnce(pickAction("filter"))
    .mockImplementationOnce(items => items.find(item => item.filter?.status === "unknown"))
    .mockImplementationOnce(pickAction("filter")).mockImplementationOnce(items => items.find(item => item.filter?.kind === "imperative"))
    .mockImplementationOnce(pickAction("recheck")).mockImplementationOnce(pickAction("manual"));
  h.message.mockImplementationOnce((_, __, ...buttons) => buttons.find(button => button.title === "All Placements"));
  await h.run();
  const requests = h.getRouterMigration.mock.calls.map(([params]) => params);
  expect(requests.map(request => request.page?.cursor)).toEqual([null, "second", ...Array(9).fill(null)]);
  expect(requests.slice(1, 9).every(request => request.reviewKey === "review")).toBe(true);
  expect(requests[3]).toEqual(requests[2]);
  expect(requests[4]?.siteId).toBe("shared");
  expect(requests[5]).toEqual(requests[4]);
  expect(requests[7]).toEqual(requests[6]);
  expect(requests[8]).toMatchObject({ siteId: "shared", status: "unknown", kind: "imperative" });
  expect(requests[9]).toEqual(requests[0]);
  expect(requests[10]).toEqual({ ...requests[0], reviewKey: "review" });
  expect(h.message.mock.calls.at(-1)?.[1]?.detail).toContain("Verify the old links.");
  expect(h.open).not.toHaveBeenCalled();
});

test("owner filtering stays project-wide and an empty view is not clearance", async () => {
  const h = harness();
  const empty = { ...counts, sites: 0, rows: 0, changed: 0, unchanged: 0, unknown: 0, gap: 0, notOurs: 0 };
  h.getRouterMigration.mockResolvedValueOnce(review).mockResolvedValueOnce(review).mockResolvedValue({
    ...review, selected: empty, pageCounts: empty, rows: [], page: { ...review.page, nextCursor: null, exhausted: true, returnedRows: 0 },
  });
  h.pick.mockImplementationOnce(pickAction("filter"))
    .mockImplementationOnce(items => items.find(item => item.filter?.owner === "Leaf"))
    .mockImplementationOnce(pickAction("summary"));
  await h.run();
  expect(h.getRouterMigration.mock.calls[2]?.[0]).toMatchObject({ owner: "Leaf", reviewKey: "review", page: { cursor: null } });
  const page = h.pick.mock.calls[2]![0];
  expect(page.map(item => item.label)).toContain("No matching placements");
  expect(page[0]?.detail).toContain("1 unresolved");
  expect(h.message.mock.calls[0]?.[1]?.detail).toContain("does not establish compatibility");
});

test("an active proposal and a rejected configuration are visible before selecting a row", async () => {
  const h = harness();
  h.getRouterMigration.mockResolvedValueOnce({ ...review, activeProfile: target });
  await h.run();
  expect(h.pick.mock.calls[0]?.[0][0]?.description).toContain("already active");
  h.getRouterMigration.mockResolvedValueOnce({ ...review,
    configuration: { applicationState: "rejected", diagnosticCount: 1, source: configuration } });
  await h.run();
  expect(h.pick.mock.calls[1]?.[0][0]?.description).toContain("check configuration");
  expect(h.open).not.toHaveBeenCalled();
});
test.each(["disk evidence", "stale cursor", "off-page script", "different editor", "config discarded",
  "Worker restart", "wrong opened content", "during open", "outside project", "cancel", "disposed"])(
  "vetoes obsolete or foreign navigation: %s", async outcome => {
    const h = harness();
    h.pick.mockImplementationOnce(pickAction("finding"));
    if (outcome === "outside project") h.getRouterMigration.mockResolvedValueOnce({
      ...review, rows: [{ ...entry, source: source("other/file.ts") }],
    });
    h.message.mockImplementationOnce((_, options, ...buttons) => {
      if (!options?.detail) return;
      if (outcome === "disk evidence") h.getRouterMigration.mockResolvedValueOnce({ ...review, evidenceKey: "replaced" });
      if (outcome === "stale cursor") h.getRouterMigration.mockResolvedValueOnce({ status: "stale" });
      if (outcome === "off-page script") h.sibling.version++;
      if (outcome === "different editor") h.active.version++;
      if (outcome === "config discarded") h.config.isClosed = true;
      if (outcome === "Worker restart") h.session.incarnation++;
      if (outcome === "disposed") h.dispose();
      if (outcome === "cancel") return;
      return buttons.find(button => button.title === "Open Source");
    });
    if (outcome === "wrong opened content" || outcome === "during open") h.open.mockImplementationOnce(async uri => {
      if (outcome === "during open") h.sibling.isClosed = true;
      return { ...h.buffer(uri.toString(), 1), getText: () => outcome === "wrong opened content" ? "wrong" : text };
    });
    await h.run();
    expect(h.recorded.shownDocuments).toEqual([]);
    if (outcome !== "cancel" && outcome !== "disposed") expect(h.message.mock.calls.at(-1)?.[0]).toContain("changed");
  },
);

test("cancelling the scan revokes the request token and never shows results", async () => {
  const h = harness();
  h.getRouterMigration.mockImplementationOnce(async () => { h.progress.cancel(); return review; });
  await h.run();
  expect(h.getRouterMigration.mock.calls[0]?.[1].isCancellationRequested).toBe(true);
  expect(h.pick).not.toHaveBeenCalled();
  expect(h.message).not.toHaveBeenCalled();
});

test("switching files while a scan runs cancels the request even if focus later returns", async () => {
  const h = harness();
  h.getRouterMigration.mockImplementationOnce(async (_request, token) => {
    h.recorded.fireActiveTextEditorChanged({ document: h.sibling });
    h.recorded.fireActiveTextEditorChanged({ document: h.active });
    expect(token.isCancellationRequested).toBe(true);
    return review;
  });
  await h.run();
  expect(h.getRouterMigration.mock.calls[0]?.[1].isCancellationRequested).toBe(true);
  expect(h.pick).not.toHaveBeenCalled();
  expect(h.message).not.toHaveBeenCalled();
});

test("typing in the source cancels the scan, not the next review", async () => {
  const h = harness();
  h.getRouterMigration.mockImplementationOnce(async () => {
    h.recorded.fireDocumentChanged(h.sibling);
    h.active.version++;
    h.recorded.fireDocumentChanged(h.active);
    return review;
  });
  await h.run();
  expect(h.getRouterMigration.mock.calls[0]?.[1].isCancellationRequested).toBe(true);
  expect(h.pick).not.toHaveBeenCalled();
  expect(h.message).not.toHaveBeenCalled();
  h.getRouterMigration.mockImplementationOnce(async () => {
    h.sibling.version++;
    h.recorded.fireDocumentChanged(h.sibling);
    return { ...review, documentVersion: h.active.version, rows: [] };
  });
  await h.run();
  expect(h.getRouterMigration.mock.calls[1]?.[1].isCancellationRequested).toBe(false);
  expect(h.pick).toHaveBeenCalledOnce();
});

test.each(["detail", "outcomes", "related", "filter", "more"])(
  "never presents obsolete closed-file evidence when opening %s", async destination => {
    const h = harness();
    h.pick.mockImplementationOnce(items => {
      if (destination === "detail" || destination === "filter") h.getRouterMigration.mockResolvedValue({ status: "stale" });
      return pickAction(destination === "filter" ? "filter" : "finding")(items);
    });
    h.message.mockImplementation((_title, options, ...buttons) => {
      if (!options?.detail) return;
      h.getRouterMigration.mockResolvedValue({ ...review, evidenceKey: "external-change" });
      return buttons.find(button => button.title === (destination === "outcomes" ? "Outcomes"
        : destination === "more" ? "More" : "Related Sources"));
    });
    await h.run();
    expect(h.pick).toHaveBeenCalledOnce();
    expect(h.message.mock.calls.filter(([, options]) => options?.detail)).toHaveLength(
      destination === "detail" || destination === "filter" ? 0 : 1,
    );
    expect(h.message.mock.calls.at(-1)?.[0]).toContain("changed");
    expect(h.open).not.toHaveBeenCalled();
  },
);
