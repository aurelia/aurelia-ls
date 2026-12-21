import type { CancellationToken, Disposable, QuickPickItem } from "vscode";
import { expect, test, vi } from "vitest";
import {
  aureliaWorkspaceEditContentRevision as revision,
  type FrameworkReportParams, type FrameworkReportResponse, type FrameworkReview,
  type NavigationContextParams, type NavigationContextResponse, type NavigationContextReview,
  type NavigationParameters, type NavigationParameterProjection, type NavigationParameterIncoming,
  type NavigationContextRow, type ReviewLocation, type RouterMigrationDestination,
} from "@aurelia-ls/language-server/protocol";
import { UserCommandsFeature } from "../../../out/features/commands/user-commands.js";
import { AureliaCommand } from "../../../out/product-contract.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { createTestServices } from "../../helpers/test-helpers.js";
import { createVscodeApi, stubExtensionContext } from "../../helpers/vscode-stub.js";

const projectRootUri = "file:///repo/warehouse";
const uri = projectRootUri + "/src/members.html";
const html = '<a load="../admins">Edit</a>';
const position = { line: 0, character: 15 };
const params = { uri, documentVersion: 3, position };
const range = { start: { line: 0, character: 9 }, end: { line: 0, character: 18 } };
const source: ReviewLocation = { uri, range, documentVersion: 3, contentRevision: revision(html) };
const path = projectRootUri + "/src/users.ts";
const script = "routes: ['admins']";
const route = { uri: path, range, documentVersion: null, contentRevision: revision(script) };
const app = { depth: 0, label: "App", component: "App", source: null };
const users = { depth: 1, label: "App /users", component: "Users", source: null };
const members = { depth: 2, label: "App /users/members", component: "Members", source: null };
const destination: RouterMigrationDestination = {
  component: "Admins", match: "path", id: "admins", parameters: {}, viewport: null, declaration: route,
};
const outcome = {
  destination, disposition: "planned", summary: "Planned", href: "/users/admins", address: "/users/admins",
  copied: destination, reload: destination, saved: null,
};
const row: NavigationContextRow = {
  owner: "Members", ownerSource: null, placement: "Members under Users", placementSource: null,
  activeProfile: "freeze-5ca34bb1f0", installedVersion: "2.0.0-rc.2", registration: null,
  chain: [app, users, members], receiver: "template", explicitContext: false, context: "owner",
  origin: members, start: users, prefix: "parent", parentSteps: 1,
  mode: "path", matched: users, ancestor: false, status: "planned", failureCode: null, reason: null, outcome,
};
const review: NavigationContextReview = {
  ...params, status: "review", projectKey: "warehouse", projectRootUri, evidenceKey: "active",
  configuration: null, coverage: "complete", source, selection: source, text: "../admins",
  kind: "template", operation: "load", reason: null, rows: [row],
};

function harness(answer: NavigationContextResponse = review) {
  const { vscode, recorded } = createVscodeApi({ workspaceFolders: [{ uri: "file:///repo", name: "work" }] });
  const api = vscode as unknown as VscodeApi;
  const { errors, logger } = createTestServices(api);
  const buffer = (name: string, text: string, languageId: string) => ({
    uri: vscode.Uri.parse(name), languageId, text, isDirty: false, version: 3, isClosed: false,
    getText() { return this.text; },
  });
  const doc = buffer(uri, html, "html");
  const peer = buffer(path, script, "typescript");
  const selection = { active: { ...position } };
  const editor = { document: doc, selection, selections: [selection] };
  const watcher = vscode.workspace.createFileSystemWatcher("**/*");
  const sessions = new vscode.EventEmitter<void>();
  const cursor = new vscode.EventEmitter<{ textEditor: typeof editor }>();
  const session = { workspace: { key: "work" }, folder: { uri: vscode.Uri.parse("file:///repo") },
    client: {}, incarnation: 1, fileEvents: [watcher] };
  const sessionForUri = (uri: unknown) => String(uri).startsWith("file:///repo/") ? session : undefined;
  const request = vi.fn(async (_params: NavigationContextParams, _token: CancellationToken) => answer);
  const framework = vi.fn(async (_params: FrameworkReportParams, _token: CancellationToken): Promise<FrameworkReportResponse> =>
    ({ status: "unavailable" }));
  const progress = new vscode.CancellationTokenSource();
  const open = vi.fn(async () => peer);
  const show = vi.spyOn(vscode.window, "showTextDocument");
  const message = vi.fn((_label: string, _options?: { detail?: string }) => undefined);
  const write = vi.fn();
  Object.assign(vscode, { ProgressLocation: { Notification: 15 } });
  Object.assign(vscode.window, {
    activeTextEditor: editor, onDidChangeTextEditorSelection: cursor.event, showInformationMessage: message,
    withProgress: (_: unknown, task: (reporter: object, token: typeof progress.token) => Promise<unknown>) => task({}, progress.token),
  });
  Object.assign(vscode.workspace, { textDocuments: [doc, peer], openTextDocument: open, applyEdit: write,
    asRelativePath: (u: { path: string }) => u.path.slice(6) });
  const contributions: Disposable[] = [];
  UserCommandsFeature.activate({
    vscode: api, extension: stubExtensionContext(vscode), errors, logger,
    languageClient: { sessions: [], sessionForUri, onDidChangeSessions: sessions.event },
    lsp: { getNavigationContext: request, getFrameworkReport: framework, onAnalysisChanged: () => ({ dispose() {} }) },
  } as never, contribution => { contributions.push(contribution); return contribution; });
  const run = () => recorded.commandHandlers.get(AureliaCommand.InspectRoutingContext)!({
    uri: "file:///elsewhere/input.ts", target: "redesign-2595", position: { line: 5, character: 0 },
  });
  const picker = async (n = 0) => {
    await vi.waitFor(() => expect(recorded.quickPicks[n]?.visible).toBe(true));
    const pick = recorded.quickPicks[n]!;
    return { pick, items: pick.items as readonly QuickPickItem[] };
  };
  return { request, framework, run, picker, open, show, write, message, doc, peer, watcher, sessions, session, cursor, editor, recorded };
}

const preview = "freeze-5ca34bb1f0";
const release = "2.0.0-rc.2";
const edge = {
  importer: "src/branches.ts", specifier: "@aurelia/router", name: "@aurelia/router",
  linked: false, requested: release, role: "router", mode: "import", kind: "value", status: "resolved", version: release,
  manifest: "node_modules/@aurelia/router/package.json", runtimeFile: "node_modules/@aurelia/router/index.js",
  resolvedFile: "node_modules/@aurelia/router/index.d.ts",
  build: { state: "conflict", matches: [preview], reason: "Not published RC.2" },
} as const;
const packages: FrameworkReview = {
  status: "review", projectKey: review.projectKey, projectRootUri, documentVersion: 3, configuration: null,
  activeKey: "active", evidenceKey: "entries", summary: "review", coverage: "open",
  active: { profile: preview, label: "Aurelia 2.0 preview (5ca34bb1f0, unreleased)", revision: null, summary: "Active",
    packages: [{ ...edge, name: "@aurelia/kernel", specifier: "@aurelia/kernel", role: "other" }, edge,
      { ...edge, kind: "type", build: undefined }],
    rules: [], observations: [] },
  proposed: null, targets: [{ profile: release, label: "RC.2" }], changes: [], unchanged: [],
  installed: { versions: [release], linked: false, unresolved: 0, unverified: 0, conflicts: 1,
    multipleCopies: [], preview: false, summary: "Manifest reports RC.2" },
};

test.each(["preview", "installed"])("why these rules keeps the %s importer review read-only and returns to this placement", async mode => {
  const current = mode === "installed" ? { ...row, activeProfile: release } as const : row;
  const h = harness({ ...review, rows: [current, { ...current, chain: [app, members] }] });
  h.framework.mockResolvedValue(mode === "installed" ? {
    ...packages, active: { ...packages.active, profile: "installed", label: "Installed packages" },
  } : packages);
  const pending = h.run();
  (await h.picker()).pick.accept(1);
  const detail = await h.picker(1);
  const why = detail.items.findIndex(item => item.label === "Why these rules?");
  expect(why).toBeGreaterThan(0);
  expect(detail.items[why]?.description).toContain("Router manifest: 2.0.0-rc.2");
  if (mode === "installed") expect(detail.items[why - 1]?.label).toBe("Review for Aurelia 2.0");
  detail.pick.accept(why);
  const imports = await h.picker(2);
  expect(imports.pick.title).toContain("read-only");
  expect(imports.items[0]?.label).toBe("Back to Routing Context");
  expect(imports.items[1]?.label).toBe("Router imports");
  expect(imports.items[2]?.label).toContain("@aurelia/router");
  expect(imports.items[2]?.description).toMatch(/^from src\/branches\.ts ·/u);
  expect(imports.items[2]?.detail).toContain("2.0 preview");
  expect(imports.items.some(item => /Compare with|Choose App/u.test(item.label))).toBe(false);
  imports.pick.accept(0);
  const back = await h.picker(3);
  expect(back.pick.title).toContain("Placement 2 of 2");
  expect(h.framework.mock.calls.map(([p]) => p)).toEqual([{ uri, documentVersion: 3 }, { uri, documentVersion: 3 }]);
  back.pick.hide();
  await pending;
  expect(h.write).not.toHaveBeenCalled();
});

test.each(["other root", "other profile", "other key", "new package", "cursor"])(
  "withdraws rather than substituting a framework reading after a changed %s", async mode => {
    const h = harness();
    h.framework.mockResolvedValue({
      ...packages,
      ...(mode === "other root" && { projectRootUri: "file:///repo/audit" }),
      ...(mode === "other key" && { projectKey: "audit" }),
      ...(mode === "other profile" && { active: { ...packages.active, profile: "installed" as const } }),
    });
    const pending = h.run();
    const detail = await h.picker();
    detail.pick.accept(detail.items.findIndex(item => item.label === "Why these rules?"));
    const next = await h.picker(1);
    if (mode === "new package") {
      h.framework.mockResolvedValueOnce({ ...packages, evidenceKey: "new" });
      next.pick.accept(2);
      const stale = await h.picker(2);
      expect(stale.pick.title).toContain("inputs changed");
      stale.pick.hide();
    } else {
      if (mode === "cursor") { h.editor.selection.active.character++; h.cursor.fire({ textEditor: h.editor }); }
      expect(next.pick.title).toContain("inputs changed");
      expect(next.pick.items).toMatchObject([{ label: expect.stringMatching(/^Recheck/u) }]);
      next.pick.hide();
    }
    await pending;
    expect(h.open).not.toHaveBeenCalled();
    expect(h.message).not.toHaveBeenCalled();
  },
);

test.each(["current", "new evidence", "changed location", "wrong project", "wrong bytes"])(
  "an inspection rechecks its cursor and exact route declaration before navigating: %s", async mode => {
    const h = harness();
    const pending = h.run();
    const { pick, items } = await h.picker();
    expect(pick.title).toContain("warehouse");
    expect(pick.title).toContain("2.0 preview");
    expect(items[0]).toMatchObject({ label: "../admins → Admins", description: "(path in Users)", detail: "In App › Users › Members" });
    expect(items[1]).toMatchObject({ label: "Lookup starts at Users", description: "(one parent up)", detail: "From Members · template link" });
    if (mode === "new evidence") h.request.mockResolvedValueOnce({ ...review, evidenceKey: "changed" });
    if (mode === "changed location") h.request.mockResolvedValueOnce({ ...review, rows: [{ ...row, outcome: {
      ...outcome, destination: { ...destination, declaration: { ...route, range: null } },
    } }] });
    if (mode === "wrong project") h.request.mockResolvedValueOnce({ ...review, projectRootUri: "file:///repo/elsewhere" });
    if (mode === "wrong bytes") h.peer.text = "routes: []";
    pick.accept(items.findIndex(item => item.label.startsWith("Open route declaration")));
    if (mode !== "current") {
      const stale = await h.picker(1);
      expect(stale.items).toMatchObject([{ label: "Recheck at cursor" }]);
      stale.pick.hide();
    }
    await pending;
    expect(h.request.mock.calls.map(([p]) => p)).toEqual([params, params]);
    if (mode === "current") {
      expect(h.open).toHaveBeenCalledWith(expect.objectContaining({ path: "/repo/warehouse/src/users.ts" }));
      expect(h.show).toHaveBeenCalledWith(h.peer, { preview: true, selection: range });
    } else {
      expect(h.show).not.toHaveBeenCalled();
      expect(h.open).not.toHaveBeenCalled();
    }
    expect(h.write).not.toHaveBeenCalled();
  },
);

test("the same input has two placements, not a single live route", async () => {
  const south = { ...users, component: "South", label: "App /south" };
  const h = harness({ ...review, rows: [
    row,
    { ...row, chain: [app, south, members], placement: "Members under South", start: south, matched: null,
      status: "failure", failureCode: "AUR3401", reason: "No local match", outcome: {
        ...outcome, href: "/south/admins", destination: null, copied: null, reload: null, address: null,
      } },
  ] });
  const pending = h.run();
  const all = await h.picker();
  expect(all.pick.title).toContain("2 placements");
  expect(all.pick.title).toContain("Active 2.0 preview");
  expect(all.items[0]?.label).toMatch(/Users.*Admins/);
  expect(all.items[1]?.label).toMatch(/South.*AUR3401/);
  expect(all.items.some(item => item.label.startsWith("Open"))).toBe(false);
  all.pick.accept(1);
  const branch = await h.picker(1);
  expect(branch.pick.title).toContain("Placement 2 of 2");
  expect(branch.items[0]?.label).toContain("Navigation fails");
  expect(branch.items[2]).toMatchObject({ label: 'Href  "/south/admins"', detail: "Copied link → unresolved" });
  expect(branch.items.some(item => item.label.startsWith("Written address"))).toBe(false);
  expect(branch.items.some(item => item.label === "Back to all placements")).toBe(true);
  branch.pick.back();
  (await h.picker(2)).pick.hide();
  await pending;
  expect(h.open).not.toHaveBeenCalled();
});

test("separates the origin, the first lookup table, the ID match, the copied link and reload", async () => {
  const h = harness({ ...review, text: "route: admins", rows: [{ ...row, receiver: "IRouter", explicitContext: true,
    prefix: null, parentSteps: 0, mode: "id", start: members, matched: users, ancestor: true, outcome: {
      ...outcome, destination: { ...destination, match: "id" }, copied: { ...destination, component: "Reports" },
      reload: { ...destination, component: "Account" },
    } }] });
  const pending = h.run();
  const { pick, items } = await h.picker();
  expect(items[0]?.description).toBe("(ID in Users · Copy and reload differ)");
  expect(items[1]).toMatchObject({ label: "Lookup starts at Members", detail: "From Members · explicit context · IRouter" });
  expect(items[2]?.detail).toContain("Reports");
  expect(items[3]?.detail).toContain("Account");
  pick.accept(0);
  await pending;
  expect(h.message.mock.calls[0]?.[1]?.detail).toMatch(/Lookup starts at Members · App \/users\/members.*\nMatched in Users · App \/users/u);
  expect(h.open).not.toHaveBeenCalled();
});

test.each(["cursor", "split", "peer", "version", "watcher", "retired", "abandoned"])(
  "withdraws the old route on a changed %s without another automatic query", async mode => {
    const h = harness();
    const pending = h.run();
    const { pick } = await h.picker();
    if (mode === "peer" || mode === "version") {
      const doc = mode === "peer" ? h.peer : h.doc;
      doc.version++;
      h.recorded.fireDocumentChanged(doc);
    }
    if (mode === "cursor") { h.editor.selection.active.character++; h.cursor.fire({ textEditor: h.editor }); }
    if (mode === "split") h.recorded.fireActiveTextEditorChanged({ document: h.doc });
    if (mode === "watcher") h.watcher.fireDelete(h.peer.uri);
    if (mode === "retired") { h.session.incarnation++; h.sessions.fire(); }
    if (mode === "abandoned") h.recorded.fireActiveTextEditorChanged({ document: h.peer });
    if (mode === "retired" || mode === "abandoned") expect(pick.visible).toBe(false);
    else {
      expect(pick.items).toMatchObject([{ label: "Recheck at cursor" }]);
      pick.hide();
    }
    await pending;
    expect(h.request).toHaveBeenCalledOnce();
    expect(h.show).not.toHaveBeenCalled();
  },
);

test.each(["unowned", "ambiguous", "unavailable", "not-at-route"] as const)(
  "a %s answer is neither an invented destination nor a project chooser", async status => {
    const h = harness({ status, reason: "No known navigation here." } as NavigationContextResponse);
    await h.run();
    expect(h.message).toHaveBeenCalledOnce();
    expect(h.recorded.quickPicks).toHaveLength(0);
    expect(h.open).not.toHaveBeenCalled();
  },
);

test("declines unsynchronized peers and multi-cursor selections without resolving ambient command arguments", async () => {
  const h = harness();
  h.editor.selections.push(h.editor.selection);
  await h.run();
  h.editor.selections.pop();
  h.peer.languageId = "plaintext";
  h.peer.isDirty = true;
  await h.run();
  expect(h.message).toHaveBeenCalledTimes(2);
  expect(h.request).not.toHaveBeenCalled();
});

test.each([
  ["dynamic", "unknown", null, "Destination unresolved"],
  ["guard", "unknown", { ...outcome, disposition: "conditional", address: null }, "Admins (conditional)"],
  ["native", "native", { ...outcome, disposition: "native-literal", destination: null, address: null }, "No router click"],
  ["generate", "generated", { ...outcome, disposition: "generated", href: null }, "Path generation only"],
  ["no link", "failure", { ...outcome, disposition: "no-href", href: null, destination: null }, "No generated href"],
] as const)("doesn't infer successful dispatch or a written address for %s", async (kind, status, value, label) => {
  const reason = status === "unknown" ? "Check the dynamic input." : null;
  const h = harness({ ...review, rows: [{ ...row, status, reason, outcome: value, origin: null, start: null, matched: null }] });
  const pending = h.run();
  const { pick, items } = await h.picker();
  expect(items[0]?.label).toContain(label);
  if (reason) expect(pick.placeholder).toContain(reason);
  expect(items.some(item => item.label.startsWith("Written address"))).toBe(false);
  expect(items.some(item => item.label.startsWith("Generated path"))).toBe(kind === "generate");
  if (kind === "dynamic") expect(items.some(item => item.label.startsWith("Open"))).toBe(false);
  pick.accept(0);
  await pending;
  expect(h.message.mock.calls[0]?.[1]?.detail).not.toContain("Destination before guards");
});

test.each(["absolute", "relative"] as const)("an older router does not inherit today's prefix or ID policy: %s", async prefix => {
  const account = { ...users, component: "Account", label: "/account" };
  const profile = { ...members, component: "Profile", label: "/account/profile" };
  const h = harness({ ...review, text: prefix === "absolute" ? "/security" : "account-security", rows: [{
    ...row, activeProfile: "2.0.0-rc.1", installedVersion: "2.0.0-rc.1", owner: "Profile",
    mode: prefix === "absolute" ? "path" : "id", prefix, parentSteps: 0, receiver: "IContextRouter",
    explicitContext: true, context: "parent", origin: account, start: account,
    matched: account, chain: [app, account, profile],
    outcome: { ...outcome, href: null, destination: { ...destination, component: "Security" } },
  }] });
  const pending = h.run();
  const { pick, items } = await h.picker();
  expect(items[1]?.label).toBe("Lookup starts at Account");
  expect(items[1]?.description).not.toMatch(/app root|nearest|above/u);
  pick.accept(0);
  await pending;
  expect(h.message.mock.calls[0]?.[1]?.detail).toContain("Lookup starts at Account · /account");
});

test("rechecks the actual cursor after a delayed reply, never the aborted position", async () => {
  const h = harness();
  const moved = { ...position, character: position.character + 1 };
  h.request.mockImplementationOnce(async () => {
    h.editor.selection.active = moved;
    h.cursor.fire({ textEditor: h.editor });
    return review;
  });
  const pending = h.run();
  const stale = await h.picker();
  expect(stale.items).toMatchObject([{ label: "Recheck at cursor" }]);
  h.request.mockResolvedValueOnce({ ...review, position: moved });
  stale.pick.accept(0);
  const next = await h.picker(1);
  expect(next.items[0]?.label).toContain("Admins");
  expect(h.request.mock.calls.map(([p]) => p.position)).toEqual([position, moved]);
  next.pick.hide();
  await pending;
  expect(h.open).not.toHaveBeenCalled();
});

test.each([
  ["id", { id: "list" }, "ID list"],
  ["parameter", { parameters: { page: "3" } }, "page=3"],
  ["viewport", { viewport: "left" }, "viewport left"],
  ["source only", { match: "path", declaration: null }, null],
] as const)("copy and reload compare more than just a component's name: %s", async (_name, patch, marker) => {
  const planned = { ...destination, component: "Shared", id: "new-list", viewport: "right", match: "id" as const };
  const entry = { ...planned, ...patch };
  const h = harness({ ...review, rows: [{ ...row, outcome: { ...outcome, destination: planned, copied: entry, reload: entry } }] });
  const pending = h.run();
  const { pick, items } = await h.picker();
  if (marker) {
    expect(items[0]?.description).toContain("Copy and reload differ");
    expect(items[2]?.detail).toContain(marker);
    expect(items[3]?.detail).toContain(marker);
  } else {
    expect(items[0]?.description).not.toContain("differ");
  }
  pick.hide();
  await pending;
});

// The method and incoming operand are *inside* the full operation ranges.
// A cursor on the exclusive end must not jump to a neighboring token.
const method = { ...route, range: { ...range, start: { line: 0, character: 12 } } };
const accountId = { depth: 1, origin: "path", routeId: "account", value: "A-17" } as const;
const detailId = { depth: 2, origin: "path", routeId: "detail", value: "D-52" } as const;
const child: NavigationParameterProjection = {
  source: route, method, owner: "Detail", label: "current", depth: 2, mergeStrategy: "child-first",
  ownership: "direct", includeQueryParams: null, includesQuery: false, declaredKeys: ["id"], reason: null,
  results: [{ key: "id", values: [detailId], reason: null }],
};
const parent: NavigationParameterProjection = {
  ...child, label: "billing", mergeStrategy: "parent-first", results: [{ key: "id", values: [accountId], reason: null }],
};
const first: NavigationParameters = {
  chain: [
    { depth: 1, component: "AccountRoute", routeId: "account", pattern: "accounts/:id", source: route,
      path: [{ key: "id", value: "A-17" }] },
    { depth: 2, component: "DetailRoute", routeId: "detail", pattern: "details/:id", source: source,
      path: [{ key: "id", value: "D-52" }] },
  ],
  query: [{ key: "tag", value: "a" }, { key: "tag", value: "b" }], reads: [child, parent], reason: null,
};
const trace = (data = first) => harness({ ...review, rows: [{ ...row, parameters: data }] });

async function readParameters(h: ReturnType<typeof harness>) {
  const overview = await h.picker();
  const index = overview.items.findIndex(item => item.label === "Inspect route parameters");
  expect(index).toBe(2);
  overview.pick.accept(index);
  return h.picker(1);
}

test("a link has one answer per read, and a jump lands on the method, not after its arguments", async () => {
  const h = trace();
  const pending = h.run();
  const list = await readParameters(h);
  expect(list.pick.title).toContain("Fresh reads");
  expect(list.items[0]).toMatchObject({ label: 'current.id → "D-52"', description: "child-first",
    detail: expect.stringContaining("From details/:id") });
  expect(list.items[1]).toMatchObject({ label: 'billing.id → "A-17"', description: "parent-first",
    detail: expect.stringContaining("From accounts/:id") });
  list.pick.accept(1);
  const detail = await h.picker(2);
  expect(detail.pick.title).toContain("billing");
  expect(detail.pick.placeholder).toContain("stored value");
  expect(detail.items[0]).toMatchObject({ label: 'id → "A-17"', detail: "From accounts/:id" });
  detail.pick.back();
  const back = await h.picker(3);
  back.pick.accept(0);
  const current = await h.picker(4);
  current.pick.accept(current.items.findIndex(i => i.label === "Open parameter read"));
  await pending;
  expect(h.show).toHaveBeenCalledWith(h.peer, { preview: true,
    selection: { start: method.range.start, end: method.range.start } });
  expect(h.write).not.toHaveBeenCalled();
});

test("absence, unknown, retained origin, empty text, repeated query and by-route buckets remain distinct", async () => {
  const tags = { ...detailId, origin: "query", value: ["a", "b"] } as const;
  const h = trace({ ...first, reason: "Some owners are unknown.", reads: [
    { ...child, results: [{ key: "id", values: [], reason: null }] },
    { ...child, results: [{ key: "id", values: null, reason: "unproven" }] },
    { ...child, results: [{ key: "id", values: [{ ...detailId, value: null }], reason: "Parent retained" }] },
    { ...child, results: [{ key: "id", values: [{ ...detailId, value: "" }], reason: null }] },
    { ...child, includesQuery: true, mergeStrategy: "append",
      results: [{ key: "tag", values: [tags, tags], reason: null }] },
    { ...child, mergeStrategy: "by-route", results: [{ key: "id", values: [accountId, detailId], reason: null }] },
    { ...child, results: [{ key: "token", values: [{ ...detailId, value: "sensitive" }], reason: null }] },
    { ...child, results: [{ key: "id", values: [{ ...detailId, value: "$(warning)\u202ehidden" }], reason: null }] },
  ] });
  const pending = h.run();
  const list = await readParameters(h);
  const visible = list.items.map(i => [i.label, i.description, i.detail].join(" ")).join("\n");
  expect(list.items.slice(0, 7).map(i => i.label)).toEqual([
    "current.id → absent", "current.id → unresolved", "current.id → value unknown", 'current.id → ""',
    'current.tag → [["a","b"], ["a","b"]]', 'current.id → { account: "A-17", detail: "D-52" }',
    "current.token → value withheld",
  ]);
  expect(visible).not.toMatch(/sensitive|\$\(|\u202e/u);
  expect(visible).toContain("Some owners are unknown.");
  list.pick.back();
  (await h.picker(2)).pick.hide();
  await pending;
});

function input(account: string, line: number): NavigationParameterIncoming {
  const local = { ...first.chain[0]!, path: [{ key: "id", value: account }] };
  const full = { ...route, range: { start: { line, character: 0 }, end: { line, character: 24 } } };
  const selection = { ...full, range: { start: { line, character: 6 }, end: { line, character: 21 } } };
  return {
    source: full, selection, text: "load", kind: "template", operation: "load",
    row: { ...row, parameters: { ...first, chain: [local, first.chain[1]!] } },
    read: { ...parent, results: [{ key: "id", values: [{ ...accountId, value: account }], reason: null }] },
  };
}

function readSite(incoming: readonly NavigationParameterIncoming[] | null): NavigationContextReview {
  return { ...review, rows: [], kind: null, operation: "getRouteParameters",
    reader: { read: parent, key: "id", owners: [], incoming, reason: null } };
}

test.each(["open", "changed", "version", "switched", "peer"])(
  "a selected read keeps each incoming placement independent and re-proves its operand on %s", async mode => {
    const initial = readSite([input("A-17", 1), input("A-24", 2)]);
    const h = harness(initial);
    const pending = h.run();
    const list = await h.picker();
    expect(list.pick.title).toContain("billing.id");
    expect(list.items[0]?.detail).toContain("A-17");
    expect(list.items[1]?.detail).toContain("A-24");
    expect(list.items.slice(0, 2).every(i => i.detail?.includes("D-52"))).toBe(true);
    expect(list.items.some(i => i.label.includes("Review for Aurelia"))).toBe(false);
    list.pick.accept(1);
    const detail = await h.picker(1);
    expect(detail.items[0]).toMatchObject({ label: 'id → "A-24"', detail: "From accounts/:id" });
    if (mode === "changed") h.request.mockResolvedValueOnce(readSite([input("A-17", 1), input("A-17", 2)]));
    if (mode === "version") h.request.mockResolvedValueOnce({ ...initial, documentVersion: 4 });
    if (mode === "switched") h.recorded.fireActiveTextEditorChanged({ document: h.peer });
    else if (mode === "peer") {
      h.watcher.fireDelete(h.peer.uri);
      expect(detail.pick.items).toMatchObject([{ label: "Recheck at cursor" }]);
      detail.pick.hide();
    } else detail.pick.accept(detail.items.findIndex(i => i.label === "Open incoming link"));
    if (mode === "changed" || mode === "version") (await h.picker(2)).pick.hide();
    await pending;
    if (mode === "open") expect(h.show).toHaveBeenCalledWith(h.peer, { preview: true,
      selection: { start: { line: 2, character: 6 }, end: { line: 2, character: 6 } } });
    else expect(h.open).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
  },
);

test.each([{ examples: null }, { examples: [] }] as const)("no incoming examples does not prove a missing runtime key (%j)", async ({ examples }) => {
  const h = harness(readSite(examples));
  const pending = h.run();
  const { pick, items } = await h.picker();
  expect(items[0]).toMatchObject({ label: "Coverage", detail: examples == null
    ? "Incoming examples unavailable." : "No incoming example was established." });
  expect(items.some(i => i.label.includes("absent"))).toBe(false);
  pick.hide();
  await pending;
});

test("an unresolved parameter read does not withdraw established navigation or its migration review", async () => {
  const unknown = { ...child, mergeStrategy: "unknown" as const, reason: "Dynamic merge strategy.", results: [] };
  const reviewed: NavigationContextRow = { ...row, activeProfile: release,
    parameters: { ...first, reason: "Unresolved read.", reads: [unknown] } };
  const h = harness({ ...review, coverage: "open", lookupCoverage: "complete", rows: [reviewed] });
  const pending = h.run();
  const active = await h.picker();
  expect(active.pick.title).toContain("Limited");
  expect(active.items[0]?.label).toContain("Admins");
  expect(active.items[2]?.description).toContain("Limited");
  expect(active.items.some(item => item.label === "Review for Aurelia 2.0")).toBe(true);
  active.pick.accept(2);
  const list = await h.picker(1);
  expect(list.items[0]?.label).toContain("unresolved");
  expect(list.items[0]?.detail).toContain("Dynamic merge strategy");
  list.pick.hide();
  await pending;
});

test.each(["open", undefined] as const)("an unproved lookup cannot borrow a complete read to enable migration (%s)", async lookupCoverage => {
  const h = harness({ ...review, coverage: "open", lookupCoverage, rows: [{ ...row, activeProfile: release, parameters: first }] });
  const pending = h.run();
  const active = await h.picker();
  expect(active.items.some(item => item.label === "Inspect route parameters")).toBe(true);
  expect(active.items.some(item => item.label === "Review for Aurelia 2.0")).toBe(false);
  active.pick.hide();
  await pending;
});

test("a supplied path id cannot make the query look partly included", async () => {
  const h = trace({ ...first, query: [{ key: "id", value: "Q" }, ...first.query!], reads: [
    { ...child, results: [...child.results, { key: "tag", values: [], reason: null }] },
    { ...child, label: "search", includesQuery: true, results: [
      { key: "id", values: [{ ...detailId, origin: "query", value: "Q" }], reason: null },
      { key: "tag", values: [{ ...detailId, origin: "query", value: ["a", "b"] }], reason: null },
      { key: "mode", values: [], reason: null },
    ] },
  ] });
  const pending = h.run();
  const list = await readParameters(h);
  expect(list.items[0]?.label).toBe('current.id → "D-52"');
  expect(list.items[0]?.detail).toContain("From details/:id · Query excluded");
  expect(list.items[0]?.detail).not.toContain("1 query key");
  expect(list.items[1]?.label).toBe('search.id → "Q"');
  expect(list.items[1]?.detail).toContain("Check 2 other keys");
  expect(list.items[1]?.detail).not.toContain("excluded");
  list.pick.hide();
  await pending;
});

test("reverse examples keep a concrete mount separate from an excluded query collision", async () => {
  const example = input("A-24", 2);
  const projected = { ...example, row: { ...example.row, parameters: {
    ...example.row.parameters!, query: [{ key: "id", value: "query-private" }],
  } } };
  const h = harness(readSite([projected]));
  const pending = h.run();
  const list = await h.picker();
  expect(list.pick.title).toContain("Fresh reads");
  expect(list.items[0]?.label).toBe('billing.id → "A-24"');
  expect(list.items[0]?.detail).toContain("Query id excluded");
  expect(list.items[0]?.detail).not.toContain("query-private");
  list.pick.accept(0);
  const detail = await h.picker(1);
  expect(detail.items[0]?.detail).toBe("From accounts/:id · Query id excluded");
  detail.pick.hide();
  await pending;
});

test("a declared but absent key stays visible beside another key and excluded query fields", async () => {
  const h = trace({ ...first, chain: [], reads: [{ ...child, results: [
    { key: "request", values: [{ ...detailId, value: "D-53" }], reason: null },
    { key: "id", values: [], reason: null },
    { key: "tag", values: [], reason: null },
  ] }] });
  const pending = h.run();
  const list = await readParameters(h);
  expect(list.items[0]?.label).toBe("current.id → absent");
  expect(list.items[0]?.detail).toContain("Query excluded");
  expect(list.items[0]?.detail).toContain("Check 1 other key");
  list.pick.accept(0);
  const detail = await h.picker(2);
  expect(detail.items[0]?.label).toBe('request → "D-53"');
  expect(detail.items[1]?.label).toBe("id → absent");
  expect(detail.items[2]?.label).toBe("tag · excluded by this read");
  detail.pick.hide();
  await pending;
});

test("a parameter reader cannot navigate to a descendant path outside its scope", async () => {
  const h = trace({ ...first, reads: [{ ...parent, depth: 1 }] });
  const pending = h.run();
  const list = await readParameters(h);
  list.pick.accept(0);
  const detail = await h.picker(2);
  expect(detail.items.some(item => item.label.includes("accounts/:id"))).toBe(true);
  expect(detail.items.some(item => item.label.includes("details/:id"))).toBe(false);
  detail.pick.accept(0);
  await pending;
  expect(h.message.mock.calls[0]?.[1]?.detail).toContain("A stored value can differ");
  expect(h.message.mock.calls[0]?.[1]?.detail).not.toContain("D-52");
});

test("a proven path without a helper or supported hook does not rule out other consumers", async () => {
  const h = trace({ ...first, reads: [] });
  const pending = h.run();
  const list = await readParameters(h);
  expect(list.items).toContainEqual(expect.objectContaining({
    label: "Coverage", detail: "No supported helper or hook input established. Other code may still use these values.",
  }));
  expect(list.items.some(row => row.label === "Path values")).toBe(true);
  list.pick.hide();
  await pending;
});

test("decoded likely credentials are not repeated when a different file opens the incoming list", async () => {
  const example = input("A-24", 2);
  const projected = { ...example, read: { ...example.read, includesQuery: true, results: [
    { key: "accessKey", values: [{ ...accountId, origin: "query" as const, value: ["private", "other"] }], reason: null },
  ] }, row: { ...example.row, parameters: { ...first, query: [{ key: "accessKey", value: "private" }] } } };
  const reverse = readSite([projected]);
  const h = harness({ ...reverse, reader: { ...reverse.reader!, key: "accessKey" } });
  const pending = h.run();
  const list = await h.picker();
  expect(list.items[0]?.label).toBe("billing.accessKey → value withheld");
  expect(list.items[0]?.detail).toContain("Query: accessKey=value withheld");
  list.pick.accept(0);
  const detail = await h.picker(1);
  expect(detail.items[0]).toMatchObject({ label: "accessKey → value withheld", detail: "From query" });
  detail.pick.accept(0);
  await pending;
  expect(h.message.mock.calls[0]?.[1]?.detail).not.toContain("private");
});

const billed: NavigationParameterProjection = {
  ...child, hook: "loading", channel: "params", usedKeys: ["id"], mergeStrategy: "local", label: "params",
  includesQuery: true, includeQueryParams: null,
};
const matched: NavigationParameterProjection = { ...billed, channel: "next.params", label: "next", includesQuery: false };
const conflicting: NavigationParameters = {
  ...first, query: [{ key: "id", value: "Q-99" }, { key: "ref", value: "nav" }],
  reads: [billed, matched, { ...child, includesQuery: true, results: [
    { key: "id", values: [{ ...detailId, origin: "query", value: "Q-99" }], reason: null },
  ] }],
};

test.each(["loading", "canLoad"] as const)("the %s input and next.params are not helper calls or inherited path values", async hook => {
  const h = trace({ ...conflicting, reads: conflicting.reads.map(read => read.hook ? { ...read, hook } : read) });
  const pending = h.run();
  const list = await readParameters(h);
  expect(list.pick.title).toContain("If called");
  expect(list.items.slice(0, 3)).toMatchObject([
    { label: `${hook} · params.id → "D-52"`, description: "If called · Detail",
      detail: expect.stringContaining("From details/:id · Path wins over query") },
    { label: `${hook} · next.params.id → "D-52"`, detail: expect.stringContaining("Own path only") },
    { label: 'current.id → "Q-99"', description: "child-first", detail: expect.stringContaining("From query") },
  ]);
  list.pick.accept(0);
  const selected = await h.picker(2);
  expect(selected.pick.title).toContain(`${hook} · params · If called`);
  expect(selected.items.every(item => !item.label.includes("accounts/:id"))).toBe(true);
  expect(selected.items.some(item => item.label.includes("details/:id"))).toBe(true);
  selected.pick.accept(0);
  await pending;
  expect(h.message.mock.calls[0]?.[1]?.detail).toContain("if invoked");
  expect(h.message.mock.calls[0]?.[1]?.detail).not.toContain("A-17");
  expect(h.write).not.toHaveBeenCalled();
});

test("used hook keys come before unrelated type fields, even when the used key is absent", async () => {
  const h = trace({ ...first, reads: [{ ...billed, usedKeys: ["invoice"], results: [
    ...billed.results, { key: "invoice", reason: null, values: [] },
  ] }, { ...child, label: null }] });
  const pending = h.run();
  const list = await readParameters(h);
  expect(list.items[0]?.label).toBe("loading · params.invoice → absent");
  expect(list.items[1]?.label).toBe('getRouteParameters().id → "D-52"');
  list.pick.hide();
  await pending;
});

test.each([billed, matched])("an omitted optional segment keeps an own undefined property in $channel", async read => {
  const optional = { ...first.chain[1]!, path: [], pattern: "details/:id?", source: route };
  const h = trace({ ...conflicting, chain: [first.chain[0]!, optional], reads: [{ ...read, results: [
    { key: "id", values: [], reason: null, ownUndefined: true },
    { key: "ref", values: [], reason: null },
  ] }] });
  const pending = h.run();
  const list = await readParameters(h);
  expect(list.items[0]?.label).toContain("id → undefined");
  expect(list.items[0]?.detail).toContain("key present");
  expect(list.items.some(item => item.label === "Open route · details/:id?")).toBe(true);
  list.pick.accept(0);
  const detail = await h.picker(2);
  expect(detail.items[0]?.label).toBe("id → undefined");
  expect(detail.items[0]?.detail).toContain(read.includesQuery ? "Path wins over query" : "Query id excluded");
  expect(detail.items[1]?.label).toBe(read.includesQuery ? "ref → absent" : "ref · excluded by this read");
  expect(detail.items.some(item => item.label === "Open route · accounts/:id")).toBe(false);
  detail.pick.accept(detail.items.findIndex(item => item.label === "Open route · details/:id?"));
  await pending;
  expect(h.show).toHaveBeenCalledWith(h.peer, { preview: true, selection: range });
});

test.each(["params", "next.params"] as const)("a reverse %s example keeps its exact hook, navigation and source", async channel => {
  const read = channel === "params" ? billed : matched;
  const incoming = { ...input("A-24", 1), read, row: { ...row, parameters: conflicting } };
  const h = harness({ ...readSite([]), operation: "loading",
    reader: { key: "id", read, incoming: [incoming], owners: [], reason: null } });
  const pending = h.run();
  const list = await h.picker();
  expect(list.pick.title).toContain(`loading · ${channel}.id · If called`);
  expect(list.items[0]?.detail).not.toContain("accounts/:id");
  expect(list.items[0]?.detail).toContain(channel === "params" ? "Path wins over query" : "Own path only");
  list.pick.accept(0);
  const detail = await h.picker(1);
  expect(detail.items.some(item => item.label === "Open incoming link")).toBe(true);
  detail.pick.accept(detail.items.findIndex(item => item.label === "Open loading input"));
  await pending;
  expect(h.show).toHaveBeenCalledWith(h.peer, { preview: true,
    selection: { start: method.range.start, end: method.range.start } });
  expect(h.write).not.toHaveBeenCalled();
});

test("a callback does not see an ancestor's path key, even when a helper can", async () => {
  const local = { ...billed, results: [{ key: "id", values: [], reason: null }] };
  const chain = [first.chain[0]!, { ...first.chain[1]!, path: [], pattern: "open" }];
  const h = trace({ ...first, chain, reads: [local, parent] });
  const pending = h.run();
  const list = await readParameters(h);
  expect(list.items[0]).toMatchObject({ label: "loading · params.id → absent",
    detail: expect.stringContaining("Parent path not inherited") });
  expect(list.items[1]?.label).toBe('billing.id → "A-17"');
  list.pick.accept(0);
  const localView = await h.picker(2);
  expect(localView.items.some(item => item.label.includes("accounts/:id"))).toBe(false);
  localView.pick.accept(0);
  await pending;
  expect(h.message.mock.calls[0]?.[1]?.detail).not.toContain("A-17");
});

test("a template use of a captured field traces only fresh calls and offers the original helper source", async () => {
  const example = input("A-24", 2);
  const active = readSite([example]);
  const template = '<div>${billing.id}</div>';
  const expression = { ...source, contentRevision: revision(template),
    range: { start: { line: 0, character: 7 }, end: { line: 0, character: 17 } } };
  const h = harness({ ...active, text: "billing.id", source: expression,
    selection: { ...expression, range: { ...expression.range, start: position } } });
  h.doc.text = template;
  const pending = h.run();
  const list = await h.picker();
  expect(list.pick.title).toContain("billing.id");
  expect(list.pick.title).toContain("Fresh reads");
  expect(list.pick.placeholder).toContain("stored value");
  expect(list.items.some(row => row.label.includes("Open loading input"))).toBe(false);
  list.pick.accept(list.items.findIndex(item => item.label === "Open parameter read"));
  await pending;
  expect(h.show).toHaveBeenCalledWith(h.peer, { preview: true,
    selection: { start: method.range.start, end: method.range.start } });
});

test.each([
  ["simple", '"42"', '"99"', "routeParams", true],
  ["quotes", '"a\\"b"', '"qd"', null, true],
  ["repeated", '"42"', '["a","b"]', "routeParams", true],
  ["own optional", "undefined", '"99"', "routeParams", true],
  ["oversized", '"42"', '"' + "b".repeat(90) + '"', null, false],
  ["codicon", '"$(warning)"', '"99"', "routeParams", false],
  ["bidi", '"42"', '"a\u202e"', "routeParams", false],
] as const)("the inspection preview keeps the whole typed pair or neither value: %s", async (_name, own, fresh, label, visible) => {
  const contrast = { key: "id", hook: "loading", channel: "params", own, fresh, label } as const;
  const h = trace({ ...conflicting, contrast });
  const pending = h.run();
  const active = await h.picker();
  const hint = active.items[2]!;
  expect(hint.label).toBe("Inspect route parameters");
  if (visible) {
    expect(hint.description).toBe("If called");
    expect(hint.detail).toBe("loading · params.id: " + own + " · fresh " + (label ?? "helper") + ": " + fresh);
  } else {
    expect(hint.description).toContain("Hook inputs");
    expect(hint.detail).toBeUndefined();
  }
  active.pick.hide();
  await pending;
});

test("even a matching key with two different sources cannot invent a contrast when none was admitted", async () => {
  const h = trace(conflicting);
  const pending = h.run();
  const active = await h.picker();
  expect(active.items[2]?.detail).toBeUndefined();
  active.pick.hide();
  await pending;
});

test("an unrelated reader gap keeps the supported pair conditional and the view limited", async () => {
  const contrast = { key: "id", hook: "loading", channel: "params", own: '"D-52"', fresh: '"Q-99"', label: "current" } as const;
  const h = trace({ ...conflicting, contrast, reason: "A separate option is unresolved." });
  const pending = h.run();
  const active = await h.picker();
  expect(active.items[2]).toMatchObject({
    label: "Inspect route parameters", description: "If called · Limited",
    detail: 'loading · params.id: "D-52" · fresh current: "Q-99"',
  });
  active.pick.hide();
  await pending;
});
