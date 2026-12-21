import type { CancellationToken, Disposable, QuickPickItem } from "vscode";
import { expect, test, vi } from "vitest";
import {
  aureliaWorkspaceEditContentRevision as revision,
  type FrameworkReportParams, type FrameworkReportResponse, type FrameworkReview,
  type NavigationContextParams, type NavigationContextResponse, type NavigationContextReview,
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
