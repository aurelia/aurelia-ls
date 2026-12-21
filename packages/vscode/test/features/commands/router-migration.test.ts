import { readFileSync } from "node:fs";
import type { CancellationToken, Disposable, QuickPickItem, Uri } from "vscode";
import { expect, test, vi } from "vitest";
import {
  AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA, aureliaWorkspaceEditContentRevision,
  type FrameworkMigrationReview, type FrameworkReportParams, type FrameworkReportResponse, type FrameworkReview,
  type ReviewLocation, type RouterMigrationEntry, type RouterMigrationParams,
  type RouterMigrationEditParams, type RouterMigrationEditResponse, type RouterMigrationResponse, type RouterMigrationReview,
  type RouterMigrationSite, type RouterMigrationSiteReview, type RouterMigrationSitesParams, type RouterMigrationSitesResponse,
  type RouterProjectsResponse,
  type NavigationContextReview, type NavigationContextResponse,
} from "@aurelia-ls/language-server/protocol";
import { UserCommandsFeature } from "../../../out/features/commands/user-commands.js";
import {
  placementItem, relatedSources, type MigrationFilter, type MigrationItem,
} from "../../../out/features/commands/router-migration-items.js";
import { AureliaCommand } from "../../../out/product-contract.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { createTestServices } from "../../helpers/test-helpers.js";
import { createVscodeApi, stubExtensionContext, type StubQuickPick } from "../../helpers/vscode-stub.js";

const target = "redesign-2595-a46dfd2565";
const freeze = "freeze-5ca34bb1f0";
const frozenRevision = "5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d";
const candidate = "candidate-5e3888dfe6";
const candidateRevision = "5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48";
const origin = "file:///repo/app/main.ts";
const text = "this.router.load('reports')";
const range = { start: { line: 0, character: 17 }, end: { line: 0, character: 26 } };
function source(file: string, version: number | null = null): ReviewLocation {
  return { uri: "file:///repo/" + file, range, documentVersion: version, contentRevision: aureliaWorkspaceEditContentRevision(text) };
}
const call = source("app/calls.js");
const owner = source("app/routes.ts");
const placement = source("app/north.ts");
const south = source("app/south.ts");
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
const groupCounts = {
  ...counts, rows: 2, sites: 1, template: 0, guard: 0, unknown: 0, gap: 0, notOurs: 0,
  sitesByStatus: { changed: 1, unchanged: 1, unknown: 0, notOurs: 0, gap: 0 },
};
const matching = { ...groupCounts, rows: 1, imperative: 1, unchanged: 0,
  sitesByStatus: { ...groupCounts.sitesByStatus, unchanged: 0 } };
const empty = { rows: 0, sites: 0, template: 0, imperative: 0, guard: 0,
  changed: 0, unchanged: 0, unknown: 0, gap: 0, notOurs: 0,
  sitesByStatus: { changed: 0, unchanged: 0, unknown: 0, gap: 0, notOurs: 0 } };

function page(returnedRows: number, totalRows = returnedRows, cursor: string | null = null, nextCursor: string | null = null) {
  return { size: 50, cursor, nextCursor, returnedRows, totalRows, exhausted: nextCursor == null };
}

const review: RouterMigrationReview = {
  status: "review", target, targetRevision: "a46dfd25650105672933a1769d71f0c33fce3a5c",
  projectRootUri: "file:///repo/app", documentVersion: 1, projectKey: "app", activeProfile: "installed",
  reviewKey: "review", evidenceKey: "page", revision: "inventory", coverage: "open", summary: "Review all sites.",
  configuration: { source: configuration, applicationState: "applied", diagnosticCount: 0 },
  manualChecks: ["Verify the old links."], totals: counts, selected: groupCounts, pageCounts: groupCounts,
  rows: [entry, { ...entry, id: "south-call", placement: "South", placementSource: south, status: "unchanged",
    reason: "South still opens Archive.", after: before, alternatives: [], omissions: [] }],
  page: page(2),
};

const site: RouterMigrationSite = {
  siteId: entry.siteId, rowId: entry.id, source: call, kind: entry.kind, operation: entry.operation, text: entry.text,
  counts: groupCounts, matching: groupCounts, owners: ["Leaf"], placements: ["North", "South"],
  installedVersions: [entry.installedVersion], activeProfiles: [entry.activeProfile],
  differences: ["destination"], searchTerms: ["Archive", "Report", "/reports", "/archive"],
  summary: "Destination changes in North.", manualChecks: ["Check copied /reports.", "Check written /archive."], omissions: [],
};
const controls = (["unknown", "gap", "notOurs"] as const).map((status): RouterMigrationSite => {
  const kind = status === "unknown" ? "guard" : "template";
  const statuses = { changed: 0, unchanged: 0, unknown: 0, gap: 0, notOurs: 0, [status]: 1 };
  const single = {
    ...statuses, rows: 1, sites: 1, imperative: 0, template: 0, guard: 0, [kind]: 1, sitesByStatus: statuses,
  };
  return {
    siteId: status, rowId: status, source: source(kind === "guard" ? "app/gate.ts" : `app/${status}.html`),
    kind, operation: kind === "guard" ? "canLoad" : "load", text: "value",
    counts: single, matching: single, owners: ["Other"], placements: ["Root"], differences: [],
    installedVersions: [entry.installedVersion], activeProfiles: [entry.activeProfile],
    searchTerms: [], summary: status, manualChecks: [], omissions: [],
  };
});

const index: RouterMigrationSiteReview = {
  ...review, selected: counts, pageCounts: counts, rows: [site, ...controls], page: page(4),
};
const changedOnly: RouterMigrationSiteReview = {
  ...index, selected: matching, pageCounts: matching, rows: [{ ...site, matching }], page: page(1),
};
const siteRequest = { uri: origin, documentVersion: 1, target, page: { size: 50, cursor: null } };
const placementRequest = { ...siteRequest, reviewKey: review.reviewKey, siteId: site.siteId };
const recheckRequest = { ...placementRequest, previousEvidenceKeys: [review.evidenceKey] };

type Item = QuickPickItem & Partial<MigrationItem> & {
  readonly filter?: MigrationFilter;
  readonly routerTarget?: RouterMigrationParams["target"];
};
const pickAction = (action: MigrationItem["action"]) => (items: readonly Item[]) => items.find(item => item.action === action);
type Picker = StubQuickPick & { show(): void; value: string; activeItems?: readonly Item[] };
const waitForInput = Symbol("wait for another command");

function harness() {
  const { vscode, recorded } = createVscodeApi();
  const api = vscode as unknown as VscodeApi;
  const { errors, logger } = createTestServices(api);
  const buffer = (uri: string, version: number) => ({
    uri: vscode.Uri.parse(uri), version, languageId: "typescript", text, isClosed: false, isDirty: false, getText: () => text,
  });
  const active = buffer(origin, 1);
  const config = { ...buffer(configuration.uri, 7), languageId: "jsonc", isDirty: true };
  const sibling = buffer("file:///repo/app/dependency.ts", 3);
  const watcher = vscode.workspace.createFileSystemWatcher("**/*");
  const sessionsChanged = new vscode.EventEmitter<void>();
  const session = { client: {}, incarnation: 1, fileEvents: [watcher], folder: { uri: vscode.Uri.parse("file:///repo") },
    workspace: { key: "repo", name: "Repository", uri: "file:///repo" } };
  const sessionForUri = vi.fn((_uri: string | Uri): typeof session | undefined => session);
  type Catalog = typeof session & RouterProjectsResponse & { failed: boolean };
  const getRouterProjects = vi.fn(async (_token: CancellationToken, _workspaceKey?: string): Promise<Catalog[]> => []);
  const getFrameworkReport = vi.fn(async (
    _params: FrameworkReportParams, _token: CancellationToken,
  ): Promise<FrameworkReportResponse> => ({ status: "unavailable" }));
  const getRouterMigrationSites = vi.fn(async (
    _params: RouterMigrationSitesParams, _token: CancellationToken,
  ): Promise<RouterMigrationSitesResponse> => index);
  const getRouterMigration = vi.fn(async (_params: RouterMigrationParams, _token: CancellationToken): Promise<RouterMigrationResponse> => review);
  const getNavigationContext = vi.fn(async (): Promise<NavigationContextResponse> => ({ status: "unavailable" }));
  const getRouterMigrationEdit = vi.fn(async (
    _params: RouterMigrationEditParams, _token: CancellationToken,
  ): Promise<RouterMigrationEditResponse> => ({ status: "unavailable" }));
  const subscription = () => ({ dispose() {} });
  const contributions: Disposable[] = [];
  UserCommandsFeature.activate({
    vscode: api, extension: stubExtensionContext(vscode), errors, logger,
    lsp: { getNavigationContext, getRouterMigrationSites, getRouterMigration, getRouterMigrationEdit, getRouterProjects, getFrameworkReport,
      onAnalysisChanged: subscription },
    languageClient: { sessions: [], sessionForUri, onDidChangeSessions: sessionsChanged.event },
  } as never, contribution => { contributions.push(contribution); return contribution; });
  const progress = new vscode.CancellationTokenSource();
  const pick = vi.fn<(items: readonly Item[], picker?: Picker) => Item | typeof waitForInput | undefined>();
  const checks = vi.fn<(items: readonly Item[]) => readonly Item[] | undefined>();
  // Drive the real native-picker path, including toolbar and cancellation events.
  // The shared stub supplies accept/hide, but doesn't model the search field.
  const create = vscode.window.createQuickPick;
  const createQuickPick = () => {
    const picker = create() as Picker;
    const changed = new vscode.EventEmitter<string>();
    let value = "";
    Object.defineProperty(picker, "value", {
      get: () => value,
      set: (input: string) => { value = input; changed.fire(input); },
    });
    const show = picker.show.bind(picker);
    return Object.assign(picker, {
      onDidChangeValue: changed.event,
      show() {
        show();
        const items = picker.items as readonly Item[];
        const selection = pick(items, picker);
        if (selection === waitForInput) return;
        if (!selection) picker.hide();
        else picker.accept(items.indexOf(selection));
      },
    });
  };
  const message = vi.fn((_label: string, _options?: { detail?: string }, ...buttons: { title: string }[]) =>
    buttons.find(button => button.title === "Open Source"));
  const open = vi.fn(async (uri: { toString(): string }) => buffer(uri.toString(), 1));
  Object.assign(vscode, { ProgressLocation: { Notification: 15 } });
  Object.assign(vscode.window, {
    activeTextEditor: { document: active, selection: { active: { line: 0, character: 19 } }, selections: [{}] },
    onDidChangeTextEditorSelection: subscription, createQuickPick, showInformationMessage: message,
    showQuickPick: (items: readonly Item[], options: { canPickMany?: boolean }) => options.canPickMany ? checks(items) : pick(items),
    withProgress: (_: unknown, task: (reporter: object, token: typeof progress.token) => Promise<unknown>) => task({}, progress.token),
  });
  Object.assign(vscode.workspace, {
    textDocuments: [active, config, sibling], asRelativePath: (uri: { fsPath: string }) => uri.fsPath,
    openTextDocument: open,
  });
  const run = () => recorded.commandHandlers.get(AureliaCommand.ReviewRouterMigration)!({
    uri: "file:///other/override.ts", target: "redesign-2595", page: { cursor: "foreign" },
  });
  const useSource = (source: ReviewLocation) => {
    getRouterMigrationSites.mockResolvedValue({ ...index, rows: [{ ...site, source }, ...controls] });
    getRouterMigration.mockResolvedValue({ ...review, rows: review.rows.map(row => ({ ...row, source })) });
  };
  return { run, pick, checks, message, getNavigationContext, getRouterProjects, getRouterMigrationSites, getRouterMigration, getRouterMigrationEdit, useSource,
    recorded, active, config, session, sibling, open, progress, buffer, vscode, watcher, sessionsChanged, sessionForUri, getFrameworkReport,
    dispose: () => contributions.forEach(item => item.dispose()) };
}

function inspectSite(version: "2.0.0-rc.2" | "2.0.0-rc.1" | "2.0.0-rc.0" = "2.0.0-rc.2") {
  const h = harness();
  const operation = source("app/main.ts", 1);
  const identity = { target: candidate, targetRevision: candidateRevision, reviewKey: "active-comparison" } as const;
  const entries = review.rows.map(row => ({ ...row, source: operation, activeProfile: version, installedVersion: version }));
  const active: NavigationContextReview = {
    uri: origin, documentVersion: 1, position: { line: 0, character: 19 },
    status: "review", projectKey: review.projectKey, projectRootUri: review.projectRootUri,
    configuration: review.configuration, evidenceKey: "live", coverage: "complete", source: operation,
    selection: { ...operation, range: { ...range, start: { line: 0, character: 18 } } },
    kind: entry.kind, operation: entry.operation, text: entry.text, reason: null,
    rows: entries.map(row => ({
      ...row, placement: row.placement ?? null, status: "planned", outcome: row.before, reason: null, failureCode: null,
      chain: [], context: "owner", receiver: "IContextRouter", explicitContext: false, origin: null,
      start: null, matched: null, prefix: null, parentSteps: null, mode: "id", ancestor: false,
    })),
  };
  const selected = { ...site, source: operation, activeProfiles: [version], installedVersions: [version] };
  const sites: RouterMigrationSiteReview = { ...index, ...identity, rows: [selected], page: page(1) };
  h.getNavigationContext.mockResolvedValue(active);
  h.getRouterMigrationSites.mockResolvedValue(sites);
  h.getRouterMigration.mockResolvedValue({ ...review, ...identity, rows: entries });
  const inspect = () => h.recorded.commandHandlers.get(AureliaCommand.InspectRoutingContext)!({
    uri: call.uri, target, siteId: "other", owner: "South", currentFile: false,
  });
  const compare = (items: readonly Item[]) => items.find(i => i.label === "Review for Aurelia 2.0");
  return { ...h, activeReview: active, selected, sites, entries, inspect, compare };
}

test.each(["2.0.0-rc.0", "2.0.0-rc.1", "2.0.0-rc.2"] as const)(
  "inspecting South compares the exact operation across both placements on %s, then returns to South", async version => {
    const h = inspectSite(version);
    h.pick.mockImplementationOnce(items => items.find(item => item.label.startsWith("South")))
      .mockImplementationOnce(h.compare)
      .mockImplementationOnce(items => items.find(item => item.label === "Back to Routing Context"));
    await h.inspect();
    expect(h.compare(h.pick.mock.calls[1]![0])?.detail).toContain("Unreleased candidate · 5e3888dfe6");
    expect(h.getRouterMigrationSites.mock.calls[0]?.[0]).toEqual({ ...siteRequest, target: candidate, currentFile: true });
    expect(h.getRouterMigration.mock.calls[0]?.[0]).toEqual({ ...placementRequest, target: candidate, reviewKey: "active-comparison" });
    const items = h.pick.mock.calls[2]![0];
    expect(items.filter(item => item.action === "placement").map(item => item.entry?.placement)).toEqual(["North", "South"]);
    expect(items[version === "2.0.0-rc.2" ? 0 : 1]?.action).toBe("placement");
    expect(items.some(item => item.action === "change")).toBe(version === "2.0.0-rc.2");
    if (version !== "2.0.0-rc.2") expect(items[0]?.detail).toContain("require installed and active RC.2");
    expect(h.pick.mock.calls[3]![0][0]?.detail).toContain("South");
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
    expect(h.getRouterProjects).not.toHaveBeenCalled();
  },
);

test.each(["another app", "other file", "token only", "duplicate", "stale cursor", "lost South", "wrong revision", "other preview"])(
  "does not substitute another site while moving from Inspect to migration: %s", async mode => {
    const h = inspectSite();
    if (mode === "stale cursor") {
      h.getNavigationContext.mockResolvedValueOnce(h.activeReview).mockResolvedValueOnce(h.activeReview)
        .mockResolvedValue({ ...h.activeReview, evidenceKey: "changed" });
    } else if (mode === "lost South") {
      h.getRouterMigration.mockResolvedValue({ ...review, target: candidate, targetRevision: candidateRevision,
        reviewKey: "active-comparison", rows: [h.entries[0]!, { ...h.entries[1]!, placementSource: placement }] });
    } else {
      const source = mode === "other file" ? call : mode === "token only" ? h.activeReview.selection : h.selected.source;
      const sites = mode === "duplicate" ? [h.selected, { ...h.selected, siteId: "duplicate" }] : [{ ...h.selected, source }];
      h.getRouterMigrationSites.mockResolvedValue({ ...h.sites,
        ...(mode === "another app" && { projectRootUri: "file:///repo/other" }),
        ...(mode === "wrong revision" && { targetRevision: frozenRevision }),
        ...(mode === "other preview" && { target: freeze, targetRevision: frozenRevision }),
        rows: sites, page: page(sites.length) });
    }
    h.pick.mockImplementationOnce(h.compare);
    await h.inspect();
    expect(h.getRouterMigrationSites).toHaveBeenCalledOnce();
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
    expect(h.getRouterProjects).not.toHaveBeenCalled();
    expect(h.pick.mock.calls.flatMap(([items]) => items).some(item => item.action === "change")).toBe(false);
    if (mode === "lost South" || mode === "stale cursor" || mode === "other preview") {
      expect(h.pick.mock.calls[1]?.[0][0]?.label).toBe("Recheck at cursor");
    } else expect(h.message.mock.calls.at(-1)?.[0]).toContain("No exact migration site");
  },
);

test.each(["already active", "mixed", "unknown", "not installed"])(
  "no implicit migration target for an incomparable active review (%s)", async mode => {
    const h = inspectSite();
    h.getNavigationContext.mockResolvedValue({ ...h.activeReview, rows: h.activeReview.rows.map((row, i) => ({
      ...row, ...(mode === "already active" && { activeProfile: freeze }), ...(mode === "not installed" && { installedVersion: null }),
      ...(mode === "mixed" && i && { activeProfile: "2.0.0-rc.1" as const, installedVersion: "2.0.0-rc.1" }),
      ...(mode === "unknown" && { status: "unknown" as const }),
    })) });
    h.pick.mockImplementationOnce(h.compare);
    await h.inspect();
    expect(h.compare(h.pick.mock.calls[0]![0])).toBeUndefined();
    expect(h.getRouterMigrationSites).not.toHaveBeenCalled();
  },
);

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
  expect(h.getRouterMigrationSites).toHaveBeenCalledOnce();
  expect(h.getRouterMigration).not.toHaveBeenCalled();
  expect(h.pick).toHaveBeenCalledOnce();
});

function fullReview(h: ReturnType<typeof harness>, pin: typeof freeze | typeof candidate, self = false) {
  const activeProfile = self ? pin : "installed";
  const revision = pin === freeze ? frozenRevision : candidateRevision;
  const previous = "Aurelia 2.0 preview (5ca34bb1f0, unreleased)";
  const current = "Aurelia 2.0 candidate (5e3888dfe6, unreleased)";
  const label = pin === freeze ? previous : current;
  const initial: FrameworkReview = {
    status: "review", projectKey: review.projectKey, projectRootUri: review.projectRootUri,
    documentVersion: 1, configuration: review.configuration, activeKey: "active", evidenceKey: "one",
    summary: "Active", changes: [], unchanged: [], proposed: null, coverage: "complete",
    installed: { versions: ["2.0.0-rc.2"], linked: false, unresolved: 0, unverified: 0, conflicts: 0,
      preview: false, multipleCopies: [], summary: "Advertised RC.2" },
    active: { profile: activeProfile, label: self ? label : "Installed packages", revision: self ? revision : null,
      packages: [], rules: [], observations: [], summary: "" },
    targets: [{ profile: "installed", label: "Installed packages" }, { profile: freeze, label: previous }, { profile: candidate, label: current }],
  };
  const full: FrameworkMigrationReview = {
    ...initial, status: "assessment", scope: "framework", coverage: "complete", evidenceKey: "paired", areas: [], limitations: [],
    counts: { changed: 0, unchanged: 0, gap: 1, unknown: 0 },
    rows: [{ id: "gap", status: "gap", area: "templates", rule: "native-text", title: "Native text", source: null,
      excerpt: null, before: null, after: null, why: "No usage", review: "Check bindings" }],
    proposed: { profile: pin, label, revision, rules: [], summary: "" },
  };
  const identity = { activeProfile, target: pin, targetRevision: revision, reviewKey: "full-review" } as const;
  h.getFrameworkReport.mockImplementation(async request => request.compareTo == null ? initial : full);
  h.getRouterMigrationSites.mockResolvedValue({ ...index, ...identity });
  h.getRouterMigration.mockResolvedValue({ ...review, ...identity });
  return { initial, full, identity };
}

test.each(([candidate, freeze] as const).flatMap(pin =>
  ["current", "self", "changed during handoff", "different revision"].map(mode => ({ pin, mode }))))(
  "full $pin comparison stays read-only and carries exact app evidence into placement review: $mode", async ({ pin, mode }) => {
    const h = harness();
    const { initial, full, identity } = fullReview(h, pin, mode === "self");
    h.getRouterMigrationSites.mockImplementationOnce(async () => {
      if (mode === "changed during handoff") h.getFrameworkReport.mockResolvedValue({ ...full, evidenceKey: "different" });
      return { ...index, ...identity, ...(mode === "different revision" && { targetRevision: review.targetRevision }) };
    });
    h.pick.mockImplementationOnce(items => items.find(i => i.label === "Compare with " + full.proposed.label))
      .mockImplementationOnce(items => items.find(i => i.label === "Review Router Sites"))
      .mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("change"));
    await h.recorded.commandHandlers.get(AureliaCommand.ReviewFramework)!({ action: "change", target });
    expect(h.pick.mock.calls[1]?.[0].some(item => item.label === "Native text")).toBe(true);
    const drill = h.pick.mock.calls[1]?.[0].find(item => item.label === "Review Router Sites");
    expect(drill?.detail).toContain(mode === "self" ? "no migration edits" : "For supported edits");
    expect(h.getFrameworkReport.mock.calls[1]![0]).toMatchObject({ compareTo: pin, presentation: "migration" });
    expect(h.getRouterMigrationSites.mock.calls[0]![0]).toEqual({ ...siteRequest, target: pin });
    if (mode === "current" || mode === "self") {
      const [items, picker] = h.pick.mock.calls[3]!;
      expect(picker?.title).toContain(pin === freeze ? "2.0 preview 5ca34bb1f0 · read-only" : "2.0 candidate 5e3888dfe6 · read-only");
      expect(items.some(i => i.action === "change")).toBe(false);
      expect(items.filter(i => i.action === "placement")).toHaveLength(2);
      expect(h.getRouterMigration.mock.calls[0]?.[0]).toMatchObject({ target: pin, reviewKey: identity.reviewKey });
      if (mode === "self") expect(initial.active.profile).toBe(pin);
    } else {
      expect(h.getRouterMigration).not.toHaveBeenCalled();
      expect(h.pick).toHaveBeenCalledTimes(2);
      expect(h.message.mock.calls.at(-1)?.[0]).toContain("Project inputs changed");
    }
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
    h.dispose();
  },
);

test.each(["edit", "self", "rules"])("dedicated 2.0 command reviews the candidate and ignores target arguments: %s", async mode => {
  const h = harness();
  const { identity } = fullReview(h, candidate, mode === "self");
  if (mode === "rules") {
    h.pick.mockImplementationOnce(pickAction("rules")).mockImplementationOnce(items => items.find(i => i.label === "Back to navigation sites"));
  } else {
    h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("change"));
  }
  await h.recorded.commandHandlers.get(AureliaCommand.ReviewFrozenRouterMigration)!({ target: freeze, uri: "file:///other" });
  expect(h.getRouterMigrationSites.mock.calls[0]?.[0]).toEqual({ ...siteRequest, target: candidate });
  expect(h.pick.mock.calls[0]?.[1]?.title).toContain("2.0 candidate 5e3888dfe6");
  const [summary, rules] = h.pick.mock.calls[0]![0];
  if (mode === "self") {
    expect(summary?.label).toMatch(/^No version change · \d+ sites? · \d+ placements?$/u);
    expect(summary?.detail).toContain("2.0 candidate already active");
    expect(rules?.detail).toContain("Aurelia: Review Framework Version");
  } else {
    expect(summary?.label).toContain("changed");
    expect(rules?.detail).not.toContain("Same rules");
  }
  if (mode === "rules") {
    const items = h.pick.mock.calls[1]![0];
    expect(items.some(i => i.label === "Native text")).toBe(true);
    expect(items.some(i => i.label === "Back to navigation sites")).toBe(true);
    expect(items.some(i => i.label === "Choose comparison")).toBe(false);
    expect(h.getFrameworkReport.mock.calls[0]?.[0]).toMatchObject({ compareTo: candidate, presentation: "migration" });
    expect(h.pick.mock.calls[2]?.[0][1]?.label).toBe("Review Framework Rules");
  } else if (mode === "edit") {
    expect(h.getRouterMigrationEdit.mock.calls[0]?.[0]).toMatchObject({ target: candidate, siteId: site.siteId, reviewKey: identity.reviewKey });
    expect(h.pick.mock.calls[1]?.[0].find(i => i.action === "placement")?.outcomes).toContain("2.0 candidate at 5e3888dfe6");
  } else {
    expect(h.pick.mock.calls[1]?.[1]?.title).toContain("read-only");
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
  }
  h.dispose();
});

test("a route's starting owner is shown with its placement and outcomes, not inferred from the URL", () => {
  const { vscode } = createVscodeApi();
  Object.assign(vscode.workspace, { asRelativePath: (u: Uri) => u.path });
  const lookup = "IRouter starts at Users from the explicit parent step. Matched by path in Users.";
  const placement = placementItem(vscode as unknown as VscodeApi, {
    ...entry, after: { ...entry.after!, lookup },
  }, frozenRevision.slice(0, 10), freeze);
  expect(placement.explanation).toContain("2.0 preview: " + lookup);
  expect(placement.outcomes).toContain(lookup);
  expect(placement.outcomes).not.toContain("#2595");
  expect(placementItem(vscode as unknown as VscodeApi, entry, frozenRevision.slice(0, 10), freeze)
    .explanation).not.toContain("starts at");
});

test.each(["original", "corrected", "app changed", "profile changed", "stale selection"])(
  "framework handoff keeps the exact #2595 pin and read-only placement review: %s", async mode => {
    const h = harness();
    const pin = mode === "original" ? "redesign-2595" : target;
    const targetRevision = mode === "original" ? "1f1641b78b" : review.targetRevision;
    const active: FrameworkReview = {
      status: "review", projectKey: review.projectKey, projectRootUri: review.projectRootUri,
      documentVersion: 1, configuration: review.configuration, activeKey: "active", evidenceKey: "one",
      summary: "Active", changes: [], unchanged: [], proposed: null, coverage: "complete",
      installed: { versions: [], linked: false, unresolved: 0, unverified: 0, conflicts: 0,
        preview: false, multipleCopies: [], summary: "Unknown" },
      active: { profile: "installed", label: "Installed", revision: null, packages: [], rules: [], observations: [], summary: "" },
      targets: [
        { profile: "redesign-2595", label: "Original", routerOnly: true },
        { profile: target, label: "Corrected", routerOnly: true },
      ],
    };
    h.getFrameworkReport.mockResolvedValueOnce(active).mockResolvedValue(
      mode === "stale selection" ? { ...active, activeKey: "new" } : active,
    );
    h.getRouterMigrationSites.mockResolvedValue({
      ...index, target: pin, targetRevision,
      ...(mode === "app changed" && { projectKey: "different" }),
      ...(mode === "profile changed" && { activeProfile: "master-af62886741" }),
    });
    h.getRouterMigration.mockResolvedValue({ ...review, target: pin, targetRevision });
    h.pick.mockImplementationOnce(items => items.find(i => i.routerTarget === pin))
      .mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("recheck"))
      .mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("open"));
    await h.recorded.commandHandlers.get(AureliaCommand.ReviewFramework)!({ uri: "file:///other/app.ts", target, action: "change" });
    expect(h.getFrameworkReport.mock.calls.map(([p]) => p)).toEqual(Array(2).fill({ uri: origin, documentVersion: 1 }));
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
    if (mode === "stale selection") expect(h.getRouterMigrationSites).not.toHaveBeenCalled();
    else expect(h.getRouterMigrationSites.mock.calls[0]?.[0]).toEqual({ ...siteRequest, target: pin });
    if (mode === "original" || mode === "corrected") {
      expect(h.getRouterMigrationSites).toHaveBeenCalledTimes(2);
      expect(h.getRouterMigration.mock.calls.map(([p]) => p.target)).toEqual([pin, pin, pin]);
      for (const i of [2, 4]) {
        const items = h.pick.mock.calls[i]![0];
        expect(h.pick.mock.calls[i]![1]?.title).toContain("read-only");
        expect(items.some(item => item.action === "change")).toBe(false);
        expect(items.filter(item => item.action === "placement")).toHaveLength(2);
      }
      expect(h.recorded.shownDocuments[0]?.opts).toMatchObject({ selection: range });
    } else {
      expect(h.pick).toHaveBeenCalledOnce();
      expect(h.getRouterMigration).not.toHaveBeenCalled();
      expect(h.recorded.shownDocuments).toEqual([]);
    }
    h.dispose();
  },
);

test.each(["open", "back", "other project", "active changed", "other pin", "wrong revision", "other scope",
  "stale", "watcher", "unavailable"])("reviews router metadata separately even with no navigation sites: %s", async mode => {
  const h = harness();
  const statuses = { changed: 0, unchanged: 0, unknown: 0, gap: 0, notOurs: 0 };
  const empty = { ...statuses, rows: 0, sites: 0, imperative: 0, guard: 0, template: 0, sitesByStatus: statuses };
  h.getRouterMigrationSites.mockResolvedValue({
    ...index, page: page(0), totals: empty, selected: empty, pageCounts: empty, rows: [],
  });
  const factory = "() => import('./later')";
  h.active.getText = () => factory;
  h.open.mockResolvedValue(h.active);
  const span = { start: { line: 0, character: 0 }, end: { line: 0, character: factory.length } };
  const result: FrameworkMigrationReview = {
    status: "assessment", scope: "router-only", projectKey: index.projectKey, projectRootUri: index.projectRootUri,
    documentVersion: 1, activeKey: "active", evidenceKey: "rules", configuration: index.configuration,
    active: { profile: "installed", label: "Installed", revision: null, packages: [], rules: [
      { id: "native-text", state: "unknown", explanation: "Not part of this comparison" },
    ], summary: "" },
    proposed: { profile: target, label: "Updated #2595", revision: index.targetRevision, rules: [], summary: "" },
    installed: { versions: ["2.0.0-rc.2"], linked: false, unresolved: 0, unverified: 0, conflicts: 0,
      preview: false, multipleCopies: [], summary: "Advertised RC.2" }, coverage: "open", areas: [],
    counts: { changed: 1, unknown: 0, gap: 0, unchanged: 0 }, summary: "One changed rule site",
    limitations: ["Do not add counts."], rows: [{
      id: "lazy", status: "changed", rule: "router.lazy-factory", area: "routing", title: "Route factory timing",
      excerpt: factory, source: { uri: origin, documentVersion: 1, contentRevision: aureliaWorkspaceEditContentRevision(factory), range: span },
      before: "At setup", after: "Updated #2595: Deferred", why: "Timing changes", review: "Check when the route loads.",
    }],
  };
  h.getFrameworkReport.mockImplementation(async () => {
    if (mode === "unavailable") return { status: "unavailable" };
    if (mode === "watcher") h.watcher.fireChange(h.sibling.uri);
    if (mode === "stale" && h.getFrameworkReport.mock.calls.length > 1) return { status: "stale" };
    return {
      ...result,
      ...(mode === "other project" && { projectKey: "other" }),
      ...(mode === "other scope" && { scope: "framework" as const }),
      ...(mode === "active changed" && { active: { ...result.active, profile: "master-af62886741" as const } }),
      ...(mode === "other pin" && { proposed: { ...result.proposed, profile: "redesign-2595" as const } }),
      ...(mode === "wrong revision" && { proposed: { ...result.proposed, revision: "earlier" } }),
    };
  });
  h.pick.mockImplementationOnce(pickAction("rules"))
    .mockImplementationOnce(items => items.find(i => i.label === (mode === "back" ? "Back to navigation sites" : factory)));
  await h.run();
  expect(h.pick.mock.calls[0]![0][1]?.label).toBe("Review Router Rules");
  expect(h.getFrameworkReport.mock.calls[0]?.[0]).toEqual({
    uri: origin, documentVersion: 1, compareTo: target, presentation: "migration",
  });
  expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
  expect(h.getRouterMigration).not.toHaveBeenCalled();
  if (mode === "open" || mode === "back") {
    const items = h.pick.mock.calls[1]![0];
    expect(items[0]?.detail).toContain("do not add");
    expect(items[0]?.label).toContain("1 changed");
    const item = items.find(row => row.label === factory);
    expect(item?.detail).toMatch(/^At setup → Updated #2595: Deferred/u);
    expect(item?.explanation).toContain("Comparison · Updated #2595: Deferred");
    expect(items.some(item => item.label === "native-text")).toBe(false);
    if (mode === "open") {
      expect(h.getFrameworkReport).toHaveBeenCalledTimes(3);
      expect(h.recorded.shownDocuments[0]?.opts).toMatchObject({ selection: span });
    } else {
      expect(h.pick.mock.calls[2]![0][1]?.label).toBe("Review Router Rules");
      expect(h.getRouterMigrationSites).toHaveBeenCalledTimes(3);
    }
  } else {
    expect(h.pick).toHaveBeenCalledTimes(mode === "stale" ? 2 : 1);
    expect(h.message.mock.calls.at(-1)?.[0]).toContain(mode === "unavailable" ? "unavailable" : "changed");
  }
  if (mode !== "open") expect(h.open).not.toHaveBeenCalled();
  h.dispose();
});

test("the opt-in inventory command remains available in an active workspace without a focused app editor", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
  const command = AureliaCommand.ReviewRouterMigration;
  expect(manifest.contributes.commands).toContainEqual({ command, category: "Aurelia", title: "Review Router Migration to #2595" });
  expect(manifest.contributes.menus.commandPalette).toContainEqual({
    command, when: "aurelia.active",
  });
});

test.each(["chooser", "no editor", "ambiguous", "reassigned", "changed bytes", "dirty", "edit during read", "foreign"])(
  "framework review switches by app and physical scope, without a router or implicit pin: %s", async outcome => {
    const h = harness();
    const { window, workspace } = h.vscode;
    const show = window.showTextDocument;
    window.showTextDocument = async (document, options) => {
      workspace.textDocuments.push(document);
      const editor = await show(document, options);
      window.activeTextEditor = editor;
      return editor;
    };
    const raw = "class App {}\r\n// import\n";
    const visible = raw.replaceAll("\r\n", "\n");
    const anchor = { ...source("beta/entry.ts"), range: null, contentRevision: aureliaWorkspaceEditContentRevision(raw) };
    const app = {
      projectKey: "shop", projectRootUri: "file:///repo/beta", key: "beta", scopeKey: "beta-on-disk", anchor, reason: null,
    };
    const other = { ...app, projectRootUri: "file:///repo/app", key: "alpha", scopeKey: "alpha" };
    const loaded = { ...app, key: "open", anchor: {
      ...anchor, documentVersion: 1, contentRevision: aureliaWorkspaceEditContentRevision(visible),
    } };
    if (outcome === "foreign") app.anchor.uri = "file:///other/entry.ts";
    const group = { ...h.session, failed: false, projects: [other, app] };
    h.getRouterProjects.mockResolvedValueOnce([group]).mockResolvedValueOnce([group])
      .mockResolvedValueOnce([{ ...group, projects: [other, loaded] }]);
    const document = { ...h.buffer(anchor.uri, 1), getText: () => visible, isDirty: outcome === "dirty" };
    h.open.mockResolvedValueOnce(document);
    Object.assign(workspace.fs, { readFile: async () => {
      if (outcome === "edit during read") document.version++;
      return Buffer.from(outcome === "changed bytes" ? raw.replace("App", "New") : raw);
    } });
    const initial: FrameworkReview = {
      status: "review", projectKey: "shop", projectRootUri: other.projectRootUri, coverage: "open", documentVersion: 1,
      installed: { versions: [], linked: false, unresolved: 0, unverified: 0, conflicts: 0,
        preview: false, multipleCopies: [], summary: "Unknown" },
      configuration: null, activeKey: "a", evidenceKey: "key", summary: "Active", changes: [], unchanged: [], proposed: null,
      active: { profile: "installed", label: "Installed", revision: null, packages: [], rules: [], observations: [], summary: "" },
      targets: [],
    };
    if (outcome === "no editor") window.activeTextEditor = null;
    else if (outcome === "ambiguous") {
      h.getFrameworkReport.mockResolvedValueOnce({ status: "ambiguous" });
      h.message.mockImplementationOnce(() => ({ title: "Choose App…" }));
    } else {
      h.getFrameworkReport.mockResolvedValueOnce(initial);
      h.pick.mockImplementationOnce(items => items.find(i => i.label === "Choose App…"));
    }
    h.getFrameworkReport.mockResolvedValueOnce(outcome === "reassigned" ? initial
      : { ...initial, projectRootUri: app.projectRootUri, activeKey: "b" });
    h.pick.mockImplementationOnce(items => items.find(i => i.description?.includes("file:///repo/beta")));
    await h.recorded.commandHandlers.get(AureliaCommand.ReviewFramework)!({ compareTo: target, projectKey: "foreign" });
    const list = h.pick.mock.calls.find(([items]) => items.some(i => i.label === "shop"))?.[0];
    expect(list?.filter(i => i.label === "shop")).toHaveLength(2);
    expect(list).not.toContainEqual(expect.objectContaining({ action: "pin" }));
    expect(h.getRouterMigrationSites).not.toHaveBeenCalled();
    expect(h.getFrameworkReport.mock.calls.every(([request]) => request.compareTo == null)).toBe(true);
    if (["chooser", "no editor", "ambiguous", "reassigned"].includes(outcome)) {
      expect(h.getRouterProjects).toHaveBeenCalledTimes(3);
      expect(h.getFrameworkReport.mock.calls.at(-1)?.[0]).toEqual({ uri: anchor.uri, documentVersion: 1 });
      expect(h.recorded.shownDocuments[0]?.doc.uri.toString()).toBe(anchor.uri);
      if (outcome === "reassigned") expect(h.message.mock.lastCall?.[0]).toContain("no longer identifies");
      else expect(h.pick.mock.lastCall?.[0][0]?.label).toBe("Inspect active interpretation");
    } else {
      expect(h.recorded.shownDocuments).toEqual([]);
      expect(h.getFrameworkReport).toHaveBeenCalledOnce();
    }
    h.dispose();
  },
);

test.each(["current", "catalog changed", "other workspace", "content changed", "Worker restarted",
  "old version", "owner changed", "retargeted during open"])(
  "starting without an editor requires a fresh authenticated app anchor: %s", async outcome => {
    const h = harness();
    const { window, workspace } = h.vscode;
    window.activeTextEditor = null;
    const show = window.showTextDocument;
    window.showTextDocument = async (document, options) => {
      workspace.textDocuments.push(document);
      const editor = await show(document, options);
      window.activeTextEditor = editor;
      return editor;
    };
    const anchor = { ...source("app/entry.ts"), range: null };
    const project = { projectKey: review.projectKey, projectRootUri: review.projectRootUri,
      key: "catalog-key", scopeKey: "physical-app", anchor, reason: null };
    const group = { ...h.session, projects: [project], failed: false };
    if (outcome === "other workspace") {
      project.projectRootUri = "file:///other/app";
      project.anchor.uri = "file:///other/app/entry.ts";
    }
    const updated = { ...project, key: "open-key", anchor: { ...anchor, documentVersion: 1 },
      scopeKey: outcome === "retargeted during open" ? "different-app-with-same-bytes" : project.scopeKey };
    h.getRouterProjects.mockResolvedValueOnce([group])
      .mockResolvedValueOnce([outcome === "catalog changed" ? { ...group, projects: [{ ...project, key: "new-key" }] } : group])
      .mockResolvedValueOnce([outcome === "old version" ? group : { ...group, projects: [updated] }]);
    h.pick.mockImplementationOnce(items => items.find(item => item.label === project.projectKey));
    h.open.mockImplementationOnce(async uri => {
      if (outcome === "Worker restarted") h.session.incarnation++;
      return { ...h.buffer(uri.toString(), 1), getText: () => outcome === "content changed" ? "unrelated" : text };
    });
    if (outcome === "owner changed") h.getRouterMigrationSites.mockResolvedValueOnce({ ...index, projectKey: "other" });
    await h.run();
    expect(h.pick.mock.calls[0]?.[0].map(item => item.label)).toEqual(expect.arrayContaining(["app", "Open Guide"]));
    expect(h.getRouterProjects.mock.calls[0]?.[1]).toBeUndefined();
    if (outcome !== "other workspace") expect(h.getRouterProjects.mock.calls[1]?.[1]).toBe(h.session.workspace.key);
    if (outcome === "other workspace" || outcome === "catalog changed") expect(h.open).not.toHaveBeenCalled();
    if (outcome === "retargeted during open") expect(h.getRouterProjects).toHaveBeenCalledTimes(3);
    if (outcome === "current" || outcome === "owner changed") {
      expect(h.getRouterProjects.mock.calls.map(([, key]) => key)).toEqual([undefined, "repo", "repo"]);
      expect(h.recorded.shownDocuments[0]?.doc.uri.toString()).toBe(anchor.uri);
      expect(h.getRouterMigrationSites.mock.calls[0]?.[0]).toEqual({ ...siteRequest, uri: anchor.uri });
    } else {
      expect(h.recorded.shownDocuments).toEqual([]);
      expect(h.getRouterMigrationSites).not.toHaveBeenCalled();
    }
    if (outcome === "current") expect(h.pick.mock.calls[1]?.[0].some(item => item.site)).toBe(true);
    else expect(h.pick).toHaveBeenCalledOnce();
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
  },
);

test("a changed-only filter still drills into every placement page and requests one whole-site change", async () => {
  const h = harness();
  h.getRouterMigrationSites.mockImplementation(async request => request.status === "changed" ? changedOnly : index);
  h.getRouterMigration.mockImplementation(async request => request.page?.cursor === "south"
    ? { ...review, rows: review.rows.slice(1), page: page(1, 2, "south") }
    : { ...review, rows: [entry], page: page(1, 2, null, "south") });
  h.pick.mockImplementationOnce(pickAction("filter"))
    .mockImplementationOnce(items => items.find(item => item.filter?.status === "changed"))
    .mockImplementationOnce(pickAction("site"))
    .mockImplementationOnce(pickAction("change"));
  h.getRouterMigrationEdit.mockImplementationOnce(async params => ({
    ...params, targetRevision: review.targetRevision, projectKey: review.projectKey, projectRootUri: review.projectRootUri,
    status: "refused", reason: "The South mount would change.", placements: [],
    preserves: [], tradeoffs: [], manualChecks: ["Verify old links."],
  }));
  await h.run();
  const filters = h.pick.mock.calls[1]![0];
  expect(filters.find(item => item.filter?.status === "unknown")?.description).toBe("1 placement in project");
  expect(filters.find(item => item.filter?.kind === "guard")?.description).toBe("1 placement in project");
  expect(filters.find(item => item.filter?.kind === "template")?.description).toBe("2 placements in project");
  const project = h.pick.mock.calls[2]![0];
  expect(project.filter(item => item.action === "site")).toHaveLength(1);
  expect(project[0]).toMatchObject({
    label: "Filtered · 1 of 4 sites · 1 of 5 placements", description: "Changed",
  });
  expect(project[0]?.detail).toContain("Project: 1 unresolved · 1 gap");
  expect(project.find(item => item.action === "coverage")?.explanation).toContain("1 of 2 placements at the matching site");
  expect(project.find(item => item.site)?.description).toContain("1/2 match");
  expect(h.pick.mock.calls[3]![1]?.placeholder).toBe("All 2 placements · 1 changed · 1 unchanged · Search mounts or URLs");
  const placements = h.pick.mock.calls[3]![0].filter(item => item.action === "placement");
  expect(placements.map(item => item.entry?.id)).toEqual(["north-call", "south-call"]);
  expect(placements.map(item => item.label).join()).toMatch(/Changed.*North.*Unchanged.*South/u);
  expect(h.getRouterMigration.mock.calls.map(([request]) => request)).toEqual([
    placementRequest, { ...placementRequest, page: { size: 50, cursor: "south" } },
  ]);
  expect(h.getRouterMigrationEdit).toHaveBeenCalledExactlyOnceWith({
    uri: origin, documentVersion: 1, target, reviewKey: "review", revision: "inventory", siteId: "shared",
  }, expect.anything());
  expect(h.message.mock.calls.at(-1)?.[0]).toContain("Review only");
  expect(h.message.mock.calls.at(-1)?.[1]?.detail).toContain("South");
  expect(h.open).not.toHaveBeenCalled();
});

test("shows full project counts and placement evidence, then revalidates the site before navigating a closed JS file", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("placement"))
    .mockImplementationOnce(pickAction("open"));
  h.message.mockImplementation((_, __, ...buttons) => buttons.find(button => button.title === "More")
    ?? buttons.find(button => button.title === "Outcomes") ?? buttons.find(button => button.title === "Back"));
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls[0]?.[0]).toEqual(siteRequest);
  // Opening the site, showing each page, returning from the modal and navigating require fresh reads.
  expect(h.pick.mock.calls[1]?.[1]?.title).not.toContain("read-only");
  expect(h.pick.mock.calls[1]![0].some(item => item.action === "change")).toBe(true);
  expect(h.message.mock.calls.length).toBeGreaterThan(2);
  expect(h.getRouterMigration.mock.calls.map(([request]) => request))
    .toEqual([placementRequest, ...Array(h.message.mock.calls.length + 2).fill(recheckRequest)]);
  const items = h.pick.mock.calls[0]![0];
  expect(items[0]).toMatchObject({ label: "1 of 4 sites changed · 1 of 5 placements",
    detail: expect.stringMatching(/unsaved.*1 unresolved.*1 gap/u) });
  expect(items.filter(item => item.action === "site")).toHaveLength(4);
  expect(items.find(item => item.site?.siteId === "shared")?.description).toContain("calls.js:1:18");
  expect(h.recorded.quickPicks.every(picker => picker.matchOnDescription && picker.matchOnDetail && !picker.visible)).toBe(true);
  const detail = h.message.mock.calls.map(([, options]) => options?.detail).join("\n");
  for (const phrase of ["Leaf", "North", "ID wins.", "Path wins.", "/reports", "/archive", "Third", "active href",
    "New copied address", "Verify bookmarks.", "Limited evidence: legacy"]) expect(detail).toContain(phrase);
  expect(h.recorded.shownDocuments[0]?.doc.uri.toString()).toBe(call.uri);
  expect(h.recorded.shownDocuments[0]?.opts).toMatchObject({ selection: range });
});

test.each(["current", "legacy", "stale tail", "wrong key", "missing key", "wrong cursor", "invented rows",
  "unsolicited", "legacy drift", "coverage", "aggregate", "cancel", "watched change"])(
  "checks every page before navigating a six-page site: %s", async mode => {
    const h = harness();
    const n = 6;
    const selected = { ...groupCounts, rows: n, imperative: n, changed: n - 1 };
    const all = { ...counts, rows: n + 3, imperative: n, changed: n - 1 };
    h.getRouterMigrationSites.mockResolvedValue({
      ...index, selected: all, totals: all, pageCounts: all,
      rows: [{ ...site, counts: selected, matching: selected }, ...controls],
    });
    const cursor = (i: number) => i > 0 && i < n ? "next-" + i : null;
    const pages = Array.from({ length: n }, (_, i) => ({
      ...review, selected, totals: all, evidenceKey: "page-" + i, page: page(1, n, cursor(i), cursor(i + 1)),
      rows: i === 0 ? [entry] : i === n - 1 ? [review.rows[1]!] : [{ ...entry, id: "mount-" + i }],
    }));
    h.getRouterMigration.mockImplementation(async request => {
      const start = pages.findIndex(p => p.page.cursor === request.page?.cursor);
      const full = pages[start]!;
      const expected = request.previousEvidenceKeys;
      if (!expected) {
        if (mode === "unsolicited") return { status: "unchanged", evidenceKeys: [], nextCursor: null };
        if (start === n - 1 && mode === "coverage") return { ...full, coverage: "complete" };
        if (start === n - 1 && mode === "aggregate") return { ...full, totals: counts };
        return full;
      }
      if (mode === "legacy" || mode === "legacy drift") {
        // Old peers ignore the new selector. Do not equate an echoed key with the actual page.
        if (mode === "legacy drift" && start === n - 1) {
          return { ...full, rows: [{ ...full.rows[0]!, reason: "changed while displayed" }] };
        }
        return full;
      }
      const checked = pages.slice(start, start + expected.length);
      const keys = checked.map(p => p.evidenceKey);
      if (start && mode === "stale tail") return { status: "stale" };
      if (mode === "wrong key") keys[keys.length - 1] = "unrelated";
      if (mode === "missing key") keys.pop();
      if (mode === "cancel") h.progress.cancel();
      if (mode === "watched change") h.watcher.fireDelete(h.vscode.Uri.parse("file:///repo/app/off-page.ts"));
      return {
        status: "unchanged", evidenceKeys: keys, nextCursor: mode === "wrong cursor" ? null : checked.at(-1)!.page.nextCursor,
        ...(mode === "invented rows" ? { rows: [] } : {}),
      };
    });
    h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("open"));
    await h.run();
    const checked = h.getRouterMigration.mock.calls.map(([p]) => p).filter(p => p.previousEvidenceKeys);
    if (mode === "current" || mode === "stale tail") {
      expect(checked.map(p => [p.page!.cursor, p.previousEvidenceKeys])).toEqual([
        [null, ["page-0", "page-1", "page-2", "page-3"]], ["next-4", ["page-4", "page-5"]],
      ]);
    }
    if (mode === "legacy" || mode === "legacy drift") expect(checked).toHaveLength(n);
    if (["unsolicited", "coverage", "aggregate"].includes(mode)) expect(h.pick).toHaveBeenCalledOnce();
    const allowed = mode === "current" || mode === "legacy";
    expect(h.recorded.shownDocuments).toHaveLength(allowed ? 1 : 0);
    if (!allowed && mode !== "cancel") expect(h.message.mock.calls.at(-1)?.[0]).toContain("changed");
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
  },
);

test("compares active URLs by role across routers only when the evidence fits and is complete", () => {
  const { vscode } = createVscodeApi();
  Object.assign(vscode.workspace, { asRelativePath: (uri: Uri) => uri.fsPath });
  const archive = { ...destination, parameters: {} };
  const report = { ...archive, component: "Report", id: "report-list" };
  const active = { ...before, destination: archive, reload: archive, copied: archive };
  const after = { ...active, destination: report, address: "/reports", reload: report, copied: report,
    previousHref: report, previousAddress: archive };
  const legacy = { ...after, previousHref: archive, previousAddress: { ...archive, component: "Further" } };
  const row = { ...entry, omissions: [], before: active, after, legacy };
  const render = (overrides: Partial<RouterMigrationEntry> = {}) =>
    placementItem(vscode as unknown as VscodeApi, { ...row, ...overrides }, "a46dfd2565", target);
  const summary = render().comparison!;
  expect(summary).toContain("Active 2.0.0-rc.2 → #2595 a46dfd2565");
  expect(summary).toContain('Copied link "/reports": Report → Archive');
  expect(summary).toContain('Written address "/archive": Archive → Further');
  expect(render().outcomes).toContain('#2595 at a46dfd2565 · Open active written address "/archive": Archive');
  expect(render().outcomes).toContain('With LegacyUrlSyntax · Open active written address "/archive": Further');
  expect(render({ omissions: ["legacy"] }).comparison).toBeUndefined();
  expect(render({ status: "unknown" }).comparison).toBeUndefined();
  expect(render({ before: { ...active, href: "/reports".repeat(12) } }).comparison).toBeUndefined();
  expect(render({ legacy: { ...legacy, previousHref: null } }).comparison).toBeUndefined();
  expect(render({ after: { ...after, disposition: "unknown" } }).comparison).toBeUndefined();
  // The compact comparison only shows names and parameters. Do not make a
  // change of route or viewport look like an unchanged destination.
  const alias = { ...report, id: "reports" };
  expect(render({ legacy: { ...legacy, previousHref: alias } }).comparison).toBeUndefined();
  expect(render({ after: { ...after, destination: { ...archive, viewport: "right" } } }).comparison).toBeUndefined();
  expect(render({ after: { ...after, copied: null } }).comparison).toBeUndefined();
});

test("keeps historical href and written URL distinct, including unresolved destinations and equal names", () => {
  const { vscode } = createVscodeApi();
  Object.assign(vscode.workspace, { asRelativePath: (uri: Uri) => uri.fsPath });
  const api = vscode as unknown as VscodeApi;
  const link = { ...destination, declaration: placement, parameters: { id: "42" } };
  const address = { ...destination, declaration: south, parameters: { id: "42@main" } };
  const row: RouterMigrationEntry = {
    ...entry, before: { ...before, href: "/items/42", address: "/items/42@main" },
    after: { ...before, saved: link, previousHref: link, previousAddress: address },
    legacy: { ...before, saved: link, previousHref: link, previousAddress: null },
  };
  const details = placementItem(api, row, "a46dfd2565", target).outcomes!;
  expect(details).toContain("Active uses the current source");
  expect(details).toMatch(/Open active href.*\/items\/42.*id="42"/u);
  expect(details).toMatch(/Open active written address.*\/items\/42@main.*id="42@main"/u);
  expect(details).toMatch(/Open active written address.*\/items\/42@main.*unresolved/u);
  expect(details.match(/Open active /gu)).toHaveLength(4);
  expect(relatedSources(api, row, target).filter(item => item.label.includes("active "))
    .map(item => [item.label, item.source.uri])).toEqual([
    ["#2595 · active href", placement.uri],
    ["#2595 · active written address", south.uri],
    ["LegacyUrlSyntax · active href", placement.uri],
  ]);
});

test("navigates the second mount's declaration, not just the first matching owner", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("related"))
    .mockImplementationOnce(items => items.find(item => item.label === "Placement" && item.detail?.includes("South")));
  await h.run();
  expect(h.recorded.shownDocuments[0]?.doc.uri.toString()).toBe(south.uri);
  expect(h.getRouterMigration.mock.calls.map(([request]) => request)).toEqual([placementRequest, recheckRequest, recheckRequest]);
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
    h.useSource(selected);
    h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("open"));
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
    h.useSource(shared);
    h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("placement"))
      .mockImplementationOnce(pickAction("open"));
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

test("searches all site pages before showing one picker; identical spellings remain independently navigable", async () => {
  const h = harness();
  const body = text + "\r\n" + text;
  const line = (n: number) => ({ ...call, contentRevision: aureliaWorkspaceEditContentRevision(body),
    range: { start: { ...range.start, line: n }, end: { ...range.end, line: n } } });
  const changed = { changed: 1, unchanged: 0, unknown: 0, gap: 0, notOurs: 0 };
  const one = { ...groupCounts, ...changed, rows: 1, imperative: 1, sitesByStatus: changed };
  const both = { ...one, changed: 2, imperative: 2, rows: 2, sites: 2, sitesByStatus: { ...changed, changed: 2 } };
  const first = { ...site, source: line(0), counts: one, matching: one, placements: ["North"] };
  const second = { ...first, siteId: "copy", rowId: "north-copy", source: line(1) };
  const basis = { ...index, selected: both, totals: both, pageCounts: one };
  h.getRouterMigrationSites.mockResolvedValueOnce({ ...basis, rows: [first], page: page(1, 2, null, "continuation") })
    .mockResolvedValueOnce({ ...basis, rows: [second], page: page(1, 2, "continuation") });
  h.getRouterMigration.mockResolvedValue({
    ...review, selected: one, totals: both, pageCounts: one,
    rows: [{ ...entry, id: second.rowId, siteId: second.siteId, source: second.source }], page: page(1),
  });
  h.pick.mockImplementationOnce(items => items.find(item => item.site?.siteId === second.siteId))
    .mockImplementationOnce(pickAction("open"));
  h.open.mockImplementationOnce(async uri => ({ ...h.buffer(uri.toString(), 1), getText: () => body }));
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls[1]?.[0]).toMatchObject({ reviewKey: "review", page: { cursor: "continuation" } });
  expect(h.pick.mock.calls[0]![0].filter(item => item.site).map(item => item.site?.siteId)).toEqual(["shared", "copy"]);
  expect(h.getRouterMigration.mock.calls[0]?.[0]).toEqual({ ...placementRequest, siteId: "copy" });
  expect(h.recorded.shownDocuments[0]?.opts).toMatchObject({ selection: second.source.range });
});

test("a stale continuation restarts without publishing a prefix or carrying prior cursors and evidence", async () => {
  const h = harness();
  h.getRouterMigrationSites.mockResolvedValueOnce({ ...index, rows: [site], page: page(1, 4, null, "second") })
    .mockResolvedValueOnce({ status: "stale" }).mockResolvedValueOnce({ ...index, reviewKey: "new" });
  h.message.mockImplementationOnce(() => ({ title: "Recheck" }));
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls[1]?.[0]).toMatchObject({ reviewKey: "review", page: { cursor: "second" } });
  expect(h.getRouterMigrationSites.mock.calls[2]?.[0]).toEqual(siteRequest);
  expect(h.pick).toHaveBeenCalledOnce();
  expect(h.pick.mock.calls[0]![0].filter(item => item.site)).toHaveLength(4);
  expect(h.getRouterMigration).not.toHaveBeenCalled();
  expect(h.open).not.toHaveBeenCalled();
});

test("the Recheck title button rebinds the changed origin version without inheriting the old selection", async () => {
  const h = harness();
  h.pick.mockImplementationOnce((_, picker) => {
    h.active.version++;
    h.getRouterMigrationSites.mockResolvedValue({ ...index, documentVersion: h.active.version });
    const button = picker!.buttons.findIndex(button => (button as { tooltip?: string }).tooltip === "Recheck Project");
    picker!.triggerButton(button);
    return undefined;
  });
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls.map(([params]) => params)).toEqual([
    siteRequest, { ...siteRequest, documentVersion: 2 },
  ]);
  expect(h.message).not.toHaveBeenCalled();
});

test("filters reuse one inventory, recheck reapplies the filters to a fresh index, and manual checks remain project-wide", async () => {
  const h = harness();
  const unknown = controls[0]!;
  h.getRouterMigrationSites.mockImplementation(async request => request.status ? {
    ...index, selected: unknown.counts, pageCounts: unknown.counts, rows: [unknown], page: page(1),
  } : index);
  h.pick.mockImplementationOnce(pickAction("filter"))
    .mockImplementationOnce(items => items.find(item => item.filter?.status === "unknown"))
    .mockImplementationOnce(pickAction("filter"))
    .mockImplementationOnce(items => items.find(item => item.filter?.kind === "guard"))
    .mockImplementationOnce(pickAction("recheck")).mockImplementationOnce(pickAction("manual"));
  h.checks.mockImplementationOnce(items => items.filter(item => item.label === "Check copied /reports."));
  await h.run();
  const requests = h.getRouterMigrationSites.mock.calls.map(([params]) => params);
  const loaded = requests.filter(request => request.page?.size === 50);
  expect(loaded).toEqual([
    siteRequest,
    { ...siteRequest, reviewKey: "review", status: "unknown" },
    { ...siteRequest, reviewKey: "review", status: "unknown", kind: "guard" },
    siteRequest,
    { ...siteRequest, reviewKey: "review", status: "unknown", kind: "guard" },
  ]);
  expect(requests.filter(request => request.page?.size === 1).every(request => request.reviewKey === "review")).toBe(true);
  expect(h.checks.mock.calls[0]?.[0].map(item => item.label)).toEqual(expect.arrayContaining([
    "Verify the old links.", "Check copied /reports.", "Check written /archive.",
  ]));
  expect(h.pick.mock.calls.at(-1)?.[0].find(item => item.action === "manual")?.description).toContain("1 marked");
  expect(h.open).not.toHaveBeenCalled();
  h.getRouterMigrationSites.mockResolvedValue({ ...index, reviewKey: "changed" });
  await h.run();
  expect(h.pick.mock.calls.at(-1)?.[0].find(item => item.action === "manual")?.description).not.toContain("marked");
});

test("Show Whole Project clears a filter and its search without changing app, target or review", async () => {
  const h = harness();
  h.getRouterMigrationSites.mockImplementation(async request => request.status === "changed" ? changedOnly : index);
  h.pick.mockImplementationOnce(pickAction("filter"))
    .mockImplementationOnce(items => items.find(item => item.filter?.status === "changed"))
    .mockImplementationOnce((items, picker) => {
      picker!.value = "whole";
      return items.find(item => item.label === "Show Whole Project");
    });
  await h.run();
  const [whole, picker] = h.pick.mock.calls[3]!;
  expect(picker?.value).toBe("");
  expect(whole.filter(item => item.site)).toHaveLength(4);
  expect(whole[0]?.label).toContain("1 of 4 sites changed");
  expect(whole.some(item => item.label === "Show Whole Project")).toBe(false);
  expect(whole.find(item => item.action === "choose")?.detail).toContain(review.projectRootUri);
  expect(h.getRouterMigrationSites.mock.calls.at(-1)?.[0]).toMatchObject({
    uri: origin, target, reviewKey: "review", page: { size: 1 },
  });
  expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
});

test("owner filtering stays project-wide and an empty intersection is not clearance", async () => {
  const h = harness();
  h.getRouterMigrationSites.mockImplementation(async request => {
    if (!request.owner) return index;
    if (request.status) return { ...index, selected: empty, pageCounts: empty, rows: [], page: page(0) };
    return { ...index, selected: groupCounts, pageCounts: groupCounts, rows: [site], page: page(1) };
  });
  h.pick.mockImplementationOnce(pickAction("filter"))
    .mockImplementationOnce(items => items.find(item => item.filter?.owner === "Leaf"))
    .mockImplementationOnce(pickAction("filter"))
    .mockImplementationOnce(items => items.find(item => item.filter?.status === "unknown"))
    .mockImplementationOnce(pickAction("summary"))
    .mockImplementationOnce(pickAction("coverage"));
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls.map(([request]) => request)).toContainEqual({
    ...siteRequest, owner: "Leaf", reviewKey: "review", status: "unknown",
  });
  const items = h.pick.mock.calls[4]![0];
  expect(items[0]?.label).toBe("Filtered · 0 of 4 sites · 0 of 5 placements");
  expect(items.map(item => item.label)).toContain("No matching placements");
  expect(items.some(item => item.label === "Show Whole Project")).toBe(true);
  expect(items[0]?.detail).toContain("2.0.0-rc.2");
  expect(items[0]?.detail).toContain("1 unresolved");
  expect(h.message.mock.calls[0]?.[1]?.detail).toContain("does not establish compatibility");
  expect(h.open).not.toHaveBeenCalled();
});

test("recheck pins the exact site outside Changed without counting it as a match", async () => {
  const h = harness();
  const allUnchanged = { ...groupCounts, changed: 0, unchanged: 2,
    sitesByStatus: { ...groupCounts.sitesByStatus, changed: 0 } };
  const updated: RouterMigrationSite = { ...site, siteId: "fresh", rowId: "fresh-north", counts: allUnchanged,
    matching: allUnchanged, differences: [], summary: "Both placements still open Archive." };
  const totals = { ...counts, changed: 0, unchanged: 2, sitesByStatus: { ...counts.sitesByStatus, changed: 0 } };
  const next = { ...index, reviewKey: "new", revision: "inventory-2", totals, selected: totals, pageCounts: totals,
    rows: [updated, ...controls] };
  h.getRouterMigrationSites.mockImplementation(async request => request.status === "changed" ? changedOnly : index);
  h.pick.mockImplementationOnce(pickAction("filter"))
    .mockImplementationOnce(items => items.find(item => item.filter?.status === "changed"))
    .mockImplementationOnce(pickAction("site"))
    .mockImplementationOnce(items => {
      h.getRouterMigrationSites.mockImplementation(async request => request.status === "changed"
        ? { ...next, selected: empty, pageCounts: empty, rows: [], page: page(0) } : next);
      return pickAction("recheck")(items);
    });
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls.at(-1)?.[0]).toEqual({ ...siteRequest, reviewKey: "new", status: "changed" });
  const [items, picker] = h.pick.mock.calls[4]!;
  expect(items[0]!.label).toBe("Filtered · 0 of 4 sites · 0 of 5 placements");
  expect(picker?.activeItems?.[0]?.site?.siteId).toBe("fresh");
  expect(picker?.activeItems?.[0]?.detail).toContain("Outside filter");
  expect(h.getRouterMigration).toHaveBeenCalledOnce();
  expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
});

test("an active proposal and a rejected configuration are visible before selecting a row", async () => {
  const h = harness();
  h.getRouterMigrationSites.mockResolvedValueOnce({ ...index, activeProfile: target });
  await h.run();
  expect(h.pick.mock.calls[0]?.[0][0]?.detail).toContain("already active");
  h.getRouterMigrationSites.mockResolvedValueOnce({ ...index,
    configuration: { applicationState: "rejected", diagnosticCount: 1, source: configuration } });
  await h.run();
  expect(h.pick.mock.calls[1]?.[0][0]?.detail).toContain("check configuration");
  expect(h.open).not.toHaveBeenCalled();
});

test("switching from the candidate to the prior preview preserves the explicit target through recheck and edit", async () => {
  const h = harness();
  const previous = { target: freeze, targetRevision: frozenRevision, reviewKey: "earlier" } as const;
  const latest = { target: candidate, targetRevision: candidateRevision, reviewKey: "latest" } as const;
  h.getRouterMigrationSites.mockImplementation(async params => ({ ...index, ...(params.target === candidate ? latest : previous) }));
  h.getRouterMigration.mockResolvedValue({ ...review, ...previous });
  h.pick.mockImplementationOnce(pickAction("choose"))
    .mockImplementationOnce(items => items.find(item => item.label.includes("5ca34bb1f0")))
    .mockImplementationOnce(pickAction("recheck"))
    .mockImplementationOnce(pickAction("site"))
    .mockImplementationOnce(pickAction("change"));
  await h.recorded.commandHandlers.get(AureliaCommand.ReviewFrozenRouterMigration)!();
  expect(h.pick.mock.calls[1]?.[0].filter(item => item.description === "Current comparison").map(item => item.label))
    .toEqual(["2.0 candidate · 5e3888dfe6"]);
  expect(h.pick.mock.calls[3]?.[1]?.title).toContain("2.0 preview 5ca34bb1f0");
  expect(h.getRouterMigrationSites.mock.calls.slice(0, 3).map(([request]) => request.target)).toEqual([candidate, freeze, freeze]);
  expect(h.getRouterMigration.mock.calls[0]?.[0]).toEqual({ ...placementRequest, target: freeze, reviewKey: "earlier" });
  expect(h.getRouterMigrationEdit.mock.calls[0]?.[0]).toMatchObject({ target: freeze, siteId: site.siteId, reviewKey: "earlier" });
  h.dispose();
});

test("the original comparison requires explicit selection and never offers Review Change", async () => {
  const h = harness();
  const historical = { target: "redesign-2595", targetRevision: "1f1641b78b", reviewKey: "old" } as const;
  h.getRouterMigrationSites.mockImplementation(async params => params.target === target ? index : { ...index, ...historical });
  h.getRouterMigration.mockResolvedValue({ ...review, ...historical });
  h.pick.mockImplementationOnce(pickAction("choose"))
    .mockImplementationOnce(items => items.find(item => item.label.includes("1f1641b78b")))
    .mockImplementationOnce(pickAction("site"));
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls.map(([request]) => request.target)).toEqual([target, historical.target]);
  expect(h.getRouterMigration.mock.calls[0]?.[0]).toEqual({ ...placementRequest, target: historical.target, reviewKey: "old" });
  expect(h.pick.mock.calls[2]?.[1]?.title).toContain("read-only");
  expect(h.pick.mock.calls[3]?.[1]?.title).toContain("read-only");
  expect(h.pick.mock.calls[3]![0].some(item => item.action === "change")).toBe(false);
  expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
});

test.each(["disk evidence", "stale cursor", "off-page script", "different editor", "config discarded",
  "Worker restart", "wrong opened content", "during open", "outside project", "cancel", "disposed"])(
  "vetoes obsolete or foreign navigation: %s", async outcome => {
    const h = harness();
    if (outcome === "outside project") h.useSource(source("other/file.ts"));
    h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(items => {
      if (outcome === "disk evidence") h.getRouterMigration.mockResolvedValueOnce({ ...review, evidenceKey: "replaced" });
      if (outcome === "stale cursor") h.getRouterMigration.mockResolvedValueOnce({ status: "stale" });
      if (outcome === "off-page script") h.sibling.version++;
      if (outcome === "different editor") h.active.version++;
      if (outcome === "config discarded") h.config.isClosed = true;
      if (outcome === "Worker restart") h.session.incarnation++;
      if (outcome === "disposed") h.dispose();
      if (outcome === "cancel") return;
      return pickAction("open")(items);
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

test.each(["first detail", "during replay", "opening", "intentional open", "before replay"])(
  "does not navigate on an old placement reply after a closed dependency changes: %s", async phase => {
    const h = harness();
    const changed = () => h.watcher.fireChange(h.vscode.Uri.parse("file:///repo/app/off-page.ts"));
    h.getRouterMigration.mockImplementation(async () => {
      if (phase === (h.getRouterMigration.mock.calls.length === 1 ? "first detail" : "during replay")) changed();
      return review;
    });
    h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(items => {
      if (phase === "before replay") changed();
      return pickAction("open")(items);
    });
    h.open.mockImplementationOnce(async uri => {
      const doc = h.buffer(uri.toString(), 1);
      h.recorded.fireDocumentOpened(doc);
      if (phase === "opening") changed();
      return doc;
    });
    await h.run();
    // A prior notification can still be re-proved; opening the selected file is expected.
    const allowed = phase === "intentional open" || phase === "before replay";
    expect(h.recorded.shownDocuments).toHaveLength(allowed ? 1 : 0);
    if (!allowed) expect(h.message.mock.calls.at(-1)?.[0]).toContain("changed");
    if (phase === "first detail") expect(h.pick).toHaveBeenCalledOnce();
  },
);

test("a watched route change during a change request cannot display an obsolete refusal", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("change"));
  h.getRouterMigrationEdit.mockImplementationOnce(async params => {
    h.watcher.fireChange(h.vscode.Uri.parse("file:///repo/app/off-page.ts"));
    return {
      ...params, targetRevision: review.targetRevision, projectKey: review.projectKey, projectRootUri: review.projectRootUri,
      status: "refused", reason: "Obsolete placement decision.", placements: [],
      preserves: [], tradeoffs: [], manualChecks: [],
    };
  });
  await h.run();
  expect(h.getRouterMigrationEdit).toHaveBeenCalledOnce();
  expect(h.message.mock.calls[0]?.[0]).toContain("changed");
  expect(JSON.stringify(h.message.mock.calls)).not.toContain("Obsolete placement decision.");
  expect(h.open).not.toHaveBeenCalled();
});

test.each(["missing mount", "different site", "mismatched source", "missing selection", "wrong key",
  "other project", "placement totals", "wrong version", "other revision"])(
  "rejects a detached or incomplete placement group before offering actions: %s", async outcome => {
    const h = harness();
    const rows = [...review.rows];
    if (outcome === "missing mount") rows.pop();
    if (outcome === "different site") rows[1] = { ...rows[1]!, siteId: "foreign" };
    if (outcome === "mismatched source") rows[0] = { ...entry, source: source("app/copy.js") };
    if (outcome === "missing selection") rows[0] = { ...entry, id: "another" };
    h.getRouterMigration.mockResolvedValue({
      ...review, rows, page: page(rows.length), reviewKey: outcome === "wrong key" ? "foreign" : review.reviewKey,
      ...(outcome === "other project" && { projectKey: "sibling" }),
      ...(outcome === "placement totals" && { selected: { ...groupCounts, changed: 2, unchanged: 0 } }),
      ...(outcome === "wrong version" && { documentVersion: 2 }),
      ...(outcome === "other revision" && { revision: "inventory-2" }),
    });
    h.pick.mockImplementationOnce(pickAction("site"));
    await h.run();
    expect(h.pick).toHaveBeenCalledOnce();
    expect(h.message.mock.calls.at(-1)?.[0]).toContain("changed");
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
  },
);

test("cancelling the scan revokes the request token and never shows results", async () => {
  const h = harness();
  h.getRouterMigrationSites.mockImplementationOnce(async () => { h.progress.cancel(); return index; });
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls[0]?.[1].isCancellationRequested).toBe(true);
  expect(h.pick).not.toHaveBeenCalled();
  expect(h.message).not.toHaveBeenCalled();
});

test("switching files while a scan runs cancels the request even if focus later returns", async () => {
  const h = harness();
  h.getRouterMigrationSites.mockImplementationOnce(async (_request, token) => {
    h.recorded.fireActiveTextEditorChanged({ document: h.sibling });
    h.recorded.fireActiveTextEditorChanged({ document: h.active });
    expect(token.isCancellationRequested).toBe(true);
    return index;
  });
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls[0]?.[1].isCancellationRequested).toBe(true);
  expect(h.pick).not.toHaveBeenCalled();
  expect(h.message).not.toHaveBeenCalled();
});

test("typing in the source cancels the scan, not the next review", async () => {
  const h = harness();
  h.getRouterMigrationSites.mockImplementationOnce(async () => {
    h.recorded.fireDocumentChanged(h.sibling);
    h.active.version++;
    h.recorded.fireDocumentChanged(h.active);
    return index;
  });
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls[0]?.[1].isCancellationRequested).toBe(true);
  expect(h.pick).not.toHaveBeenCalled();
  expect(h.message).not.toHaveBeenCalled();
  h.getRouterMigrationSites.mockImplementationOnce(async () => {
    h.sibling.version++;
    h.recorded.fireDocumentChanged(h.sibling);
    return { ...index, documentVersion: h.active.version };
  }).mockResolvedValueOnce({ ...index, documentVersion: h.active.version });
  await h.run();
  expect(h.getRouterMigrationSites.mock.calls[1]?.[1].isCancellationRequested).toBe(false);
  // An unrelated version that moved during the read is not itself proof of
  // stale evidence. The same key still authorizes a fresh result.
  expect(h.getRouterMigrationSites.mock.calls[2]?.[0]).toMatchObject({
    uri: origin, documentVersion: 2, reviewKey: index.reviewKey, page: { size: 1 },
  });
  expect(h.pick).toHaveBeenCalledOnce();
});

test.each(["registration", "closed route", "dirty open", "close and reopen", "another edit during recheck"])(
  "withdraws the first index before it can appear over a newer input: %s", async outcome => {
    const h = harness();
    const route = h.vscode.Uri.parse("file:///repo/app/off-page.ts");
    h.getRouterMigrationSites.mockImplementationOnce(async () => {
      if (outcome === "closed route") h.watcher.fireChange(route);
      else if (outcome === "dirty open") {
        const dirty = { ...h.buffer(route.toString(), 1), isDirty: true };
        h.recorded.fireDocumentOpened(dirty);
      } else if (outcome === "close and reopen") {
        h.recorded.fireDocumentClosed(h.sibling);
        h.recorded.fireDocumentOpened({ ...h.sibling });
      } else {
        h.sibling.version++;
        h.recorded.fireDocumentChanged(h.sibling);
      }
      return index;
    }).mockImplementationOnce(async () => {
      if (outcome !== "another edit during recheck") return { status: "stale" };
      h.watcher.fireChange(route);
      return index;
    });
    await h.run();
    expect(h.getRouterMigrationSites.mock.calls[1]?.[0]).toMatchObject({ reviewKey: index.reviewKey, page: { size: 1 } });
    expect(h.pick).not.toHaveBeenCalled();
    expect(h.message.mock.calls[0]?.[0]).toContain("changed");
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
    await h.run();
    expect(h.getRouterMigrationSites.mock.calls[2]?.[0]).toEqual(siteRequest);
    expect(h.pick).toHaveBeenCalledOnce();
  },
);

test("a provider opening a clean package.json during the initial scan needs no extra server replay", async () => {
  const h = harness();
  h.getRouterMigrationSites.mockImplementationOnce(async () => {
    const manifest = { ...h.buffer("file:///repo/app/package.json", 1), languageId: "json" };
    h.vscode.workspace.textDocuments.push(manifest);
    h.recorded.fireDocumentOpened(manifest);
    return index;
  });
  await h.run();
  expect(h.getRouterMigrationSites).toHaveBeenCalledOnce();
  expect(h.pick).toHaveBeenCalledOnce();
  expect(h.message).not.toHaveBeenCalled();
});

test.each(["package.json", "tsconfig.app.json", "settings.jsonc"])(
  "clean provider lifecycle for %s does not retire pending manual checks", async file => {
    const h = harness();
    const json = { ...h.buffer("file:///repo/app/" + file, 1), languageId: file === "package.json" ? "json" : "jsonc" };
    h.pick.mockImplementationOnce(pickAction("manual"));
    h.getRouterMigrationSites.mockResolvedValueOnce(index)
      .mockImplementationOnce(async params => {
        expect(params.page?.size).toBe(1);
        h.vscode.workspace.textDocuments.push(json);
        h.recorded.fireDocumentOpened(json);
        h.recorded.fireDocumentChanged(json); // metadata only
        return index;
      });
    await h.run();
    expect(h.checks).toHaveBeenCalledOnce();
    expect(h.message).not.toHaveBeenCalled();
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
    expect(h.getRouterMigrationSites.mock.calls.map(([p]) => p.page?.size)).toEqual([50, 1, 1]);
  },
);

test.each(["disk only", "edited", "reviewed source"])("closing a manifest while revalidating: %s", async kind => {
  const h = harness();
  const location = source("app/package.json", 1);
  const json = { ...h.buffer(location.uri, 1), languageId: "json" };
  const sites = kind === "reviewed source" ? { ...index, rows: [{ ...site, source: location }, ...controls] } : index;
  h.vscode.workspace.textDocuments.push(json);
  h.pick.mockImplementationOnce(pickAction("manual"));
  h.getRouterMigrationSites.mockResolvedValueOnce(sites).mockImplementationOnce(async () => {
    if (kind === "edited") json.version++;
    json.isClosed = true;
    h.vscode.workspace.textDocuments.pop();
    h.recorded.fireDocumentClosed(json);
    return sites;
  });
  await h.run();
  if (kind === "disk only") {
    expect(h.checks).toHaveBeenCalledOnce();
    expect(h.message).not.toHaveBeenCalled();
  } else {
    expect(h.checks).not.toHaveBeenCalled();
    expect(h.message.mock.calls[0]?.[0]).toContain("changed");
  }
});

test.each(["dirty", "edited and saved", "watcher", "source", "project config", "wrong key"])(
  "a clean manifest being opened cannot hide changed review evidence: %s", async outcome => {
    const h = harness();
    const json = { ...h.buffer("file:///repo/app/package.json", 1), languageId: "json" };
    h.pick.mockImplementationOnce(pickAction("manual"));
    h.getRouterMigrationSites.mockResolvedValueOnce(index)
      .mockImplementationOnce(async () => {
        h.vscode.workspace.textDocuments.push(json);
        h.recorded.fireDocumentOpened(json);
        if (outcome === "dirty") json.isDirty = true;
        if (outcome === "edited and saved") {
          json.version++;
          h.recorded.fireDocumentChanged(json);
        }
        if (outcome === "watcher") h.watcher.fireChange(json.uri);
        if (outcome === "source") h.recorded.fireDocumentOpened(h.buffer("file:///repo/app/other.ts", 1));
        if (outcome === "project config") h.recorded.fireDocumentOpened({
          ...h.buffer("file:///repo/app/sub/aurelia.project.json", 1), languageId: "jsonc",
        });
        return outcome === "wrong key" ? { ...index, reviewKey: "foreign" } : index;
      });
    await h.run();
    expect(h.checks).not.toHaveBeenCalled();
    expect(h.message.mock.calls[0]?.[0]).toMatch(/changed|cannot see unsaved changes/u);
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
  },
);

test("metadata-only notifications and another client's activity do not replay a pending read", async () => {
  const h = harness();
  h.sessionForUri.mockImplementation(uri => uri.toString().startsWith("file:///other/") ? undefined : h.session);
  h.getRouterMigrationSites.mockImplementationOnce(async () => {
    h.recorded.fireDocumentChanged(h.sibling);
    const other = h.buffer("file:///other/app/main.ts", 4);
    h.recorded.fireDocumentOpened(other);
    h.recorded.fireDocumentChanged(other);
    h.recorded.fireDocumentClosed(other);
    h.watcher.fireChange(other.uri);
    h.sessionsChanged.fire();
    return index;
  });
  await h.run();
  expect(h.getRouterMigrationSites).toHaveBeenCalledOnce();
  expect(h.pick).toHaveBeenCalledOnce();
});

test.each(["scan", "pending placement", "project picker", "site picker", "origin closed"])(
  "releases the old command on withdrawal without hiding the next picker: %s", async phase => {
    const h = harness();
    const withdraw = () => {
      if (phase === "origin closed") {
        h.active.isClosed = true;
        h.recorded.fireDocumentClosed(h.active);
      } else {
        h.session.incarnation++;
        h.sessionsChanged.fire();
      }
    };
    if (phase === "scan") h.getRouterMigrationSites.mockImplementationOnce(async () => { withdraw(); return index; });
    else if (phase === "pending placement") {
      h.pick.mockImplementationOnce(pickAction("site"));
      h.getRouterMigration.mockImplementationOnce(async () => { withdraw(); return review; });
    } else {
      if (phase === "site picker") h.pick.mockImplementationOnce(pickAction("site"));
      h.pick.mockReturnValueOnce(waitForInput);
    }
    const pending = h.run();
    if (phase === "scan" || phase === "pending placement") {
      await pending;
      expect(h.pick).toHaveBeenCalledTimes(phase === "scan" ? 0 : 1);
    } else {
      await vi.waitFor(() => expect(h.recorded.quickPicks.at(-1)?.visible).toBe(true));
      const old = h.recorded.quickPicks.at(-1)!;
      h.sessionsChanged.fire(); // same client and incarnation
      expect(old.visible).toBe(true);
      withdraw();
      expect(old.visible).toBe(false);
      old.accept(1);
    }
    expect(h.getRouterMigrationSites.mock.calls[0]?.[1].isCancellationRequested).toBe(true);
    if (phase === "origin closed") {
      const reopened = { ...h.active, isClosed: false };
      h.vscode.workspace.textDocuments[0] = reopened;
      h.vscode.window.activeTextEditor = { document: reopened };
    }
    h.pick.mockReturnValueOnce(waitForInput);
    const replacement = h.run();
    await pending;
    await vi.waitFor(() => expect(h.recorded.quickPicks.at(-1)?.visible).toBe(true));
    const latest = h.recorded.quickPicks.at(-1)!;
    expect(h.getRouterMigrationSites.mock.calls.at(-1)?.[1].isCancellationRequested).toBe(false);
    latest.hide();
    await replacement;
    expect(h.open).not.toHaveBeenCalled();
    expect(h.message).not.toHaveBeenCalled();
    expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
  },
);

test.each(["detail", "outcomes", "related", "related destination", "filter", "more"])(
  "never presents obsolete closed-file evidence when opening %s", async destination => {
    const h = harness();
    const drift = () => h.getRouterMigration.mockResolvedValue({ ...review, evidenceKey: "external-change" });
    h.pick.mockImplementationOnce(items => {
      if (destination === "detail") h.getRouterMigration.mockResolvedValue({ status: "stale" });
      if (destination === "filter") h.getRouterMigrationSites.mockResolvedValue({ status: "stale" });
      return pickAction(destination === "filter" ? "filter" : "site")(items);
    }).mockImplementationOnce(items => {
      if (destination === "related") drift();
      return pickAction(destination.startsWith("related") ? "related" : "placement")(items);
    }).mockImplementationOnce(items => {
      drift();
      return items.find(item => item.label === "Placement");
    });
    h.message.mockImplementation((_title, options, ...buttons) => {
      if (!options?.detail) return;
      drift();
      return buttons.find(button => button.title === (destination === "outcomes" ? "Outcomes" : "More"));
    });
    await h.run();
    const count = destination === "detail" || destination === "filter" ? 1 : destination === "related destination" ? 3 : 2;
    expect(h.pick).toHaveBeenCalledTimes(count);
    expect(h.message.mock.calls.filter(([, options]) => options?.detail)).toHaveLength(
      destination === "outcomes" || destination === "more" ? 1 : 0,
    );
    expect(h.message.mock.calls.at(-1)?.[0]).toContain("changed");
    expect(h.open).not.toHaveBeenCalled();
  },
);

test("a second review cancels a visible site picker without accepting its selected source", async () => {
  const h = harness();
  h.pick.mockImplementationOnce(pickAction("site")).mockReturnValueOnce(waitForInput);
  const pending = h.run();
  await vi.waitFor(() => expect(h.recorded.quickPicks[1]?.visible).toBe(true));
  const stale = h.recorded.quickPicks[1]!;
  await h.run();
  await pending;
  expect(h.getRouterMigration.mock.calls[0]?.[1].isCancellationRequested).toBe(true);
  expect(h.recorded.quickPicks).toHaveLength(3);
  expect(h.recorded.quickPicks.every(picker => !picker.visible)).toBe(true);
  stale.accept(1);
  expect(h.open).not.toHaveBeenCalled();
  expect(h.getRouterMigrationEdit).not.toHaveBeenCalled();
  expect(h.message).not.toHaveBeenCalled();
});

test("withdrawal closes only the old router preview without replaying or confirming it", async () => {
  const h = harness();
  h.active.isDirty = true;
  const selected = entry.registration!;
  h.useSource(selected);
  const replacement = "{ component: 'reports' }";
  h.getRouterMigrationEdit.mockImplementation(async params => ({
    ...params, status: "proposed", oldText: entry.text, newText: replacement, source: selected,
    projectKey: review.projectKey, projectRootUri: review.projectRootUri, targetRevision: review.targetRevision,
    planKey: "verified", proposalId: "proof", reason: "Changed destination.", preserves: [], tradeoffs: [], manualChecks: [],
    placements: review.rows.map(row => ({
      rowId: row.id, placement: row.placement ?? null, owner: row.owner, placementSource: row.placementSource,
      before: null, after: null, legacy: null, editedBefore: null, editedAfter: null, editedLegacy: null,
    })),
    workspaceEdit: {
      documentChanges: [{ textDocument: { uri: origin, version: 1 }, edits: [{ range, newText: replacement }] }],
      aureliaWorkspaceEditTransaction: {
        schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
        documents: [{ uri: origin, version: 1, contentRevision: selected.contentRevision, physicalPath: null }],
      },
    },
  }));
  class Diff {
    constructor(readonly original: Uri, readonly modified: Uri) {}
  }
  const tabs = [{ input: new Diff(h.active.uri as unknown as Uri, h.config.uri as unknown as Uri) }];
  const confirm = vi.fn();
  const close = vi.fn(async () => true);
  Object.assign(h.vscode, { TabInputTextDiff: Diff });
  Object.assign(h.vscode.window, {
    showWarningMessage: confirm,
    tabGroups: { activeTabGroup: { viewColumn: 1 }, all: [{ tabs }], close, onDidChangeTabs: () => ({ dispose() {} }) },
  });
  Object.assign(h.vscode.commands, { executeCommand: async (method: string, a: Uri, b: Uri) => {
    if (method !== "vscode.diff") return;
    tabs.push({ input: new Diff(a, b) });
    h.vscode.window.activeTextEditor = { document: { uri: b } };
  } });
  h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(pickAction("change"))
    .mockImplementationOnce(items => items.find(item => item.label === "Preview Change"));
  const pending = h.run();
  await vi.waitFor(() => expect(tabs).toHaveLength(2));
  const reads = h.getRouterMigrationEdit.mock.calls.length;
  const token = h.getRouterMigrationEdit.mock.calls.at(-1)![1];
  h.sessionsChanged.fire(); // An unrelated transition is not a reason to interrupt the diff.
  expect(token.isCancellationRequested).toBe(false);
  h.session.incarnation++;
  h.sessionsChanged.fire();
  await pending;
  expect(token.isCancellationRequested).toBe(true);
  expect(close).toHaveBeenCalledExactlyOnceWith([tabs[1]], true);
  expect(h.getRouterMigrationEdit).toHaveBeenCalledTimes(reads);
  expect(confirm).not.toHaveBeenCalled();
  expect(h.message).not.toHaveBeenCalled();
});

test.each(["same document", "different bytes", "two candidates"] as const)(
  "a recheck uses current evidence and never resumes by spelling alone: %s", async scenario => {
    const h = harness();
    const revised = { revision: "inventory-2", reviewKey: "review-2" };
    const source = scenario === "different bytes"
      ? { ...call, contentRevision: aureliaWorkspaceEditContentRevision(text + " ") } : call;
    const candidate = { ...site, siteId: "new-site", rowId: "new-row", source };
    const rows = scenario === "two candidates"
      ? [candidate, { ...candidate, siteId: "other-site", rowId: "other-row" }, ...controls]
      : [candidate, ...controls];
    h.pick.mockImplementationOnce(pickAction("site")).mockImplementationOnce(items => {
      h.getRouterMigrationSites.mockResolvedValue({ ...index, ...revised, rows, page: page(rows.length) });
      h.getRouterMigration.mockResolvedValue({ ...review, ...revised, rows: review.rows.map((row, i) => ({
        ...row, siteId: candidate.siteId, id: i === 0 ? candidate.rowId : "another-row", source,
      })) });
      return pickAction("recheck")(items);
    }).mockImplementationOnce((_, picker) => picker?.activeItems?.[0])
      .mockImplementationOnce(pickAction("open"));
    await h.run();
    const [items, picker] = h.pick.mock.calls[2]!;
    if (scenario === "same document") {
      expect(picker?.activeItems?.[0]?.site?.siteId).toBe(candidate.siteId);
      expect(h.getRouterMigration.mock.calls[1]?.[0]).toEqual({
        ...placementRequest, siteId: candidate.siteId, reviewKey: revised.reviewKey,
      });
      expect(h.recorded.shownDocuments[0]?.doc.uri.toString()).toBe(call.uri);
    } else {
      expect(items.map(item => item.label)).toContain("Previous site not identified");
      expect(picker?.activeItems?.length ?? 0).toBe(0);
      expect(h.getRouterMigration).toHaveBeenCalledOnce();
      expect(h.open).not.toHaveBeenCalled();
    }
  },
);
