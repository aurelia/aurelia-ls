import type { CancellationToken, Uri } from "vscode";
import { expect, test, vi } from "vitest";
import {
  AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA, aureliaWorkspaceEditContentRevision,
  type RouterMigrationEditOutcome, type RouterMigrationEditParams, type RouterMigrationEditResponse,
  type RouterMigrationEntry, type RouterMigrationProposal, type RouterMigrationReview,
} from "@aurelia-ls/language-server/protocol";
import type { ClientContext } from "../../../out/core/context.js";
import type { FilePreview } from "../../../out/features/commands/edit-preview.js";
import { reviewRouterChange } from "../../../out/features/commands/preview-router-change.js";
import * as entries from "../../../out/features/commands/framework-entry-watch.js";
import { verifyRouterEditorText } from "../../../out/features/commands/router-change-inputs.js";
import { projectReviewSession } from "../../../out/features/commands/project-review.js";
import { consentDetail, type ChangeItem } from "../../../out/features/commands/router-change-items.js";
import { createVscodeApi } from "../../helpers/vscode-stub.js";

const target = "redesign-2595-a46dfd2565";
const uri = "file:///repo/app.html";
const oldText = 'load="reports"';
const newText = 'load="route: reports"';
const prefix = "<!-- 🌿 -->\r\n";
const line = "<a " + oldText + ">one</a>";
const before = prefix + line + "\r\n" + line;
const after = before.replace(oldText, newText);
const start = { line: 1, character: 3 };
const range = { start, end: { ...start, character: 3 + oldText.length } };
const source = { uri, range, documentVersion: 4, contentRevision: aureliaWorkspaceEditContentRevision(before) };
const review = {
  status: "review", projectKey: "app", projectRootUri: "file:///repo", documentVersion: 4, target,
  targetRevision: "a46dfd25650105672933a1769d71f0c33fce3a5c", revision: "inventory", reviewKey: "review",
} as const;
const entry = { id: "filtered", siteId: "one", source, text: oldText, operation: "load" } as RouterMigrationEntry;
const params = { uri, documentVersion: 4, target, revision: "inventory", siteId: entry.siteId, reviewKey: "review" } as const;

function behavior(component: string, href: string): RouterMigrationEditOutcome {
  const page = (component: string) => ({
    component, id: "reports", match: "path" as const, viewport: null, parameters: {}, declaration: null,
  });
  return {
    summary: "Check each URL.", disposition: "planned", destination: page(component),
    href, address: href, copied: page(component), reload: page(component), saved: null,
    previousHref: page("Report"), previousAddress: page("SavedArchive"),
  };
}

function proposal(): RouterMigrationProposal {
  const change = {
    rowId: entry.id, owner: "App", placement: "North", placementSource: null,
    before: { ...behavior("Archive", "/reports"), address: "/archive" },
    after: behavior("Report", "/reports"), legacy: null,
    editedBefore: behavior("Archive", "/reports"), editedAfter: behavior("Archive", "/archive"), editedLegacy: null,
  };
  return {
    ...review, ...params, status: "proposed", oldText, newText, source,
    planKey: "plan", proposalId: "proposal", reason: "Preserve activation on both builds.",
    preserves: ["Activation"], tradeoffs: ["Changed href"], manualChecks: ["Verify inbound links."],
    placements: [change, { ...change, placement: "South", rowId: "off-page" }],
    workspaceEdit: {
      documentChanges: [{ textDocument: { uri, version: 4 }, edits: [{ range, newText }] }],
      aureliaWorkspaceEditTransaction: {
        schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
        documents: [{ uri, version: 4, contentRevision: source.contentRevision, physicalPath: null }],
      },
    },
  };
}

interface Button { title: string }

function harness() {
  const { vscode } = createVscodeApi();
  const cancellation = new vscode.CancellationTokenSource();
  const active = {
    uri: vscode.Uri.parse(uri), version: 4, languageId: "html", isDirty: true, isClosed: false, text: before,
    getText() { return this.text; },
  };
  const sibling = { ...active, uri: vscode.Uri.parse("file:///repo/routes.ts"), version: 1, isDirty: false };
  const watch = new Set<() => void>();
  const onFile = (callback: () => void) => {
    watch.add(callback);
    return { dispose() { watch.delete(callback); } };
  };
  const subscribe = () => ({ dispose() {} });
  const owner = {
    client: {}, incarnation: 1, folder: { uri: vscode.Uri.parse("file:///repo") },
    fileEvents: [{ onDidChange: onFile, onDidCreate: onFile, onDidDelete: onFile }],
  };
  const changes = () => proposal().workspaceEdit.documentChanges!.map(change => {
    if (!("textDocument" in change)) throw new Error("Missing target");
    return [active.uri, change.edits];
  });
  const converted = { entries: changes };
  const convert = vi.fn(async () => converted);
  const read = vi.fn(async (_input: RouterMigrationEditParams, _token: CancellationToken): Promise<RouterMigrationEditResponse> => proposal());
  const apply = vi.fn(async () => {
    active.text = after;
    active.version++;
    return true;
  });
  const compare = vi.fn(async (_file: FilePreview, _line: number) => true);
  const confirm = vi.fn(async (_label: string, _options: { detail: string }, button: Button): Promise<Button | undefined> => button);
  const picker = vi.fn((items: ChangeItem[]) => items.find(item => item.action === "preview"));
  const message = vi.fn((_label: string, ..._options: unknown[]): Button | undefined => undefined);
  const open = vi.fn(async (_uri: Uri) => active);
  const show = vi.fn();
  const progress = new vscode.CancellationTokenSource();
  Object.assign(vscode, { ProgressLocation: { Notification: 15 } });
  Object.assign(vscode.workspace, {
    textDocuments: [active, sibling], asRelativePath: (uri: Uri) => uri.path,
    applyEdit: apply, openTextDocument: open,
  });
  Object.assign(vscode.window, {
    activeTextEditor: { document: active }, showQuickPick: picker, showWarningMessage: confirm,
    showInformationMessage: message, showTextDocument: show,
    withProgress: (_: unknown, task: (reporter: object, token: typeof progress.token) => Promise<unknown>) => task({}, progress.token),
  });
  const ctx = {
    vscode, lsp: { getRouterMigrationEdit: read, convertWorkspaceEdit: convert },
    languageClient: { sessionForUri: () => owner, onDidChangeSessions: subscribe },
  } as unknown as ClientContext;
  const tokenSource = cancellation as unknown as import("vscode").CancellationTokenSource;
  const session = projectReviewSession(ctx, tokenSource, "review")!;
  const guard = session.guard(review, [source])!;
  const run = (requested: RouterMigrationEditParams["target"] = target, selected: RouterMigrationEditParams["target"] = requested) =>
    reviewRouterChange(ctx, session, tokenSource, compare, {
      ...review, target: selected, targetRevision: selected === target ? review.targetRevision : selected === frozen ? frozenRevision : candidateRevision,
    } as unknown as RouterMigrationReview, entry, requested, guard.ready);
  return { ctx, active, sibling, owner, watch, progress, cancellation, read, apply, compare, confirm, convert, converted,
    message, picker, open, show, run, vscode };
}

const frozen = "freeze-5ca34bb1f0";
const frozenRevision = "5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d";
const candidate = "candidate-5e3888dfe6";
const candidateRevision = "5e3888dfe60c4d38ccb96f9056b0c16a4ee59d48";

test.each(([frozen, candidate] as const).flatMap(pin =>
  ["current", "changed before read", "other target", "other revision", "other replay"].map(mode => ({ pin, mode }))))(
  "$pin change keeps the selected pin through the diff and every replay: $mode", async ({ pin, mode }) => {
    const h = harness();
    const revision = pin === frozen ? frozenRevision : candidateRevision;
    const other = pin === frozen ? target : frozen;
    const label = pin === frozen ? "2.0 preview" : "2.0 candidate";
    h.read.mockImplementation(async request => ({
      ...proposal(),
      target: mode === "other target" || (request.planKey && mode === "other replay") ? other : pin,
      targetRevision: mode === "other revision" ? (pin === frozen ? review.targetRevision : frozenRevision) : revision,
    }));
    const result = await h.run(pin, mode === "changed before read" ? other : pin);
    if (mode === "current") {
      expect(result).toBe("applied");
      expect(h.read.mock.calls.map(([p]) => p.target)).toEqual([pin, pin, pin, pin]);
      expect(h.confirm.mock.calls[0]?.[1]?.detail).toContain(`${label} at ${revision.slice(0, 10)}`);
      expect(h.confirm.mock.calls[0]?.[1]?.detail).not.toContain("#2595");
      expect(h.picker.mock.calls[0]?.[0].some(item => item.label === "On " + label)).toBe(true);
      expect(h.apply).toHaveBeenCalledOnce();
    } else {
      expect(result).not.toBe("applied");
      if (mode === "changed before read") expect(h.read).not.toHaveBeenCalled();
      expect(h.apply).not.toHaveBeenCalled();
    }
  },
);

test.each(["unchanged", "cancelled", "before replay", "after replay"])(
  "package monitor for a frozen proposal covers authorization through target conversion: %s", async mode => {
    const h = harness();
    const files = ["/repo/node_modules/@aurelia/router/dist/esm/index.dev.mjs"];
    const dispose = vi.fn();
    let invalidate!: () => void;
    const monitor = vi.spyOn(entries, "watchReviewEntries").mockImplementation((_ctx, _owner, observed, changed) => {
      expect([...observed]).toEqual(files);
      invalidate = changed;
      return { dispose, ready: Promise.resolve() };
    });
    try {
      const current = { ...proposal(), packageInputs: files, target: frozen, targetRevision: frozenRevision } as const;
      h.read.mockImplementation(async () => {
        if (mode === "after replay" && h.read.mock.calls.length === 4) {
          // A disk-only event after the final semantic answer but during
          // the independent text/alias check must still veto the submission.
          const get = h.active.getText.bind(h.active);
          h.active.getText = () => { invalidate(); return get(); };
        }
        return current;
      });
      if (mode === "before replay") h.convert.mockImplementationOnce(async () => { invalidate(); return h.converted; });
      if (mode === "cancelled") h.confirm.mockResolvedValueOnce(undefined);
      const result = await h.run(frozen);
      expect(result).toBe(mode === "unchanged" ? "applied" : "cancelled");
      expect(h.apply).toHaveBeenCalledTimes(mode === "unchanged" ? 1 : 0);
      if (mode === "after replay") expect(h.read).toHaveBeenCalledTimes(4);
      expect(dispose).toHaveBeenCalledOnce();
    } finally { monitor.mockRestore(); }
  },
);

test("a clean background manifest open during conversion doesn't withdraw a verified site edit", async () => {
  const h = harness();
  h.convert.mockImplementationOnce(async () => {
    const manifest = { ...h.sibling, uri: h.vscode.Uri.parse("file:///repo/package.json"), languageId: "json" };
    (h.vscode.workspace.textDocuments as unknown as object[]).push(manifest);
    return h.converted;
  });
  expect(await h.run()).toBe("applied");
  expect(h.apply).toHaveBeenCalledOnce();
  expect(h.watch.size).toBe(0);
});

test("previews one exact occurrence, replays all mounts and submits only the converted proof", async () => {
  const h = harness();
  h.message.mockReturnValueOnce({ title: "Open Changed Site" });
  expect(await h.run()).toBe("applied");
  const values = h.read.mock.calls.map(([request]) => request);
  expect(values).toEqual([params, ...Array(3).fill({ ...params, planKey: "plan" })]);
  const items = h.picker.mock.calls[0]![0];
  expect(items[0]!.detail).toBe('load="reports" → load="route: reports"');
  expect(items.filter(item => item.action === "separator").map(item => item.label).join()).toMatch(/North.*South/u);
  const effect = items.find(item => item.label === "On #2595")!;
  expect(effect.detail).toContain("Report → Archive · href /reports → /archive");
  expect(effect.explanation).toContain('Open active href "/reports": Report');
  expect(effect.explanation).toContain('Open active written address "/archive": SavedArchive');
  expect(h.compare.mock.calls[0]?.[0]).toMatchObject({ before, after });
  expect(h.compare.mock.calls[0]?.[1]).toBe(1);
  expect(items.find(item => item.label === "Effect and trade-offs")?.explanation).toMatch(/Activation.*Changed href.*Verify inbound/su);
  expect(h.confirm.mock.calls[0]?.[1]?.detail).toMatch(/2 placements.*Report → Archive.*href.*saved URLs.*Undo/su);
  expect(h.confirm.mock.calls[0]?.[1]?.detail).toContain('Copied link "/reports" → Report');
  expect(h.confirm.mock.calls[0]?.[1]?.detail).toContain("Example 1 of 2 · App · North");
  expect(h.confirm.mock.calls[0]?.[1]?.detail).toContain("The edit affects both placements.");
  expect(h.confirm.mock.calls[0]?.[1]?.detail).toContain("still the last edit");
  expect(h.confirm.mock.calls[0]?.[1]?.detail).toContain('Written address "/archive" → SavedArchive');
  expect(h.confirm.mock.calls[0]?.[1]?.detail).toContain('SavedArchive · id "reports"');
  expect(h.apply).toHaveBeenCalledExactlyOnceWith(h.converted);
  expect(h.watch.size).toBe(0);
  expect(h.show.mock.calls[0]?.[1]?.selection).toMatchObject({ start, end: { line: 1, character: start.character + newText.length } });
});

test("consent names this placement's active URLs with their post-edit entry results, not generated text", () => {
  const plan = proposal();
  const chosen = plan.placements[1]!;
  const outcome = behavior("Archive", "/changed");
  const editedAfter = { ...outcome, previousHref: null, previousAddress: {
    ...outcome.destination!, component: "Item", parameters: { id: "42@main" },
  } };
  const before = { ...outcome, href: "/items/42", address: "/items/42@main" };
  const detail = (active: RouterMigrationEditOutcome) => consentDetail({
    ...plan, placements: [plan.placements[0]!, { ...chosen, before: active, editedAfter }],
  }, chosen.rowId);
  const text = detail(before);
  expect(text).toContain("Example 2 of 2 · App · South");
  expect(text).not.toContain("North");
  const single = consentDetail({ ...plan, placements: [chosen] }, chosen.rowId);
  expect(single).not.toContain("Example");
  expect(single).not.toContain("both placements");
  expect(text).toContain('Copied link "/items/42" → unresolved');
  expect(text).toContain('Written address "/items/42@main" → Item id=42@main');
  expect(text).not.toContain("SavedArchive");
  expect(detail({ ...before, href: null })).not.toContain("Copied link");
  expect(detail({ ...before, disposition: "generated", href: null })).not.toContain("Written address");
  const unsafe = detail({ ...before, href: "/\u202edirection", address: "/long".repeat(90) });
  expect(unsafe).not.toContain("direction");
  expect(unsafe).not.toContain("/long");
  expect(unsafe.match(/URL omitted/gu)).toHaveLength(2);
});

test("shows a precise refusal with all mounts and never offers a diff or an apply button", async () => {
  const h = harness();
  const { workspaceEdit, source: _source, proposalId: _proposalId, oldText: _oldText, newText: _newText, planKey: _key, ...evidence } = proposal();
  expect(workspaceEdit).toBeDefined();
  h.read.mockResolvedValue({ ...evidence, status: "refused", reason: "South uses a different owner." });
  h.message.mockReturnValueOnce({ title: "Compare Placements" });
  h.picker.mockImplementationOnce(items => items.find(item => item.action === "back"));
  expect(await h.run()).toBe("back");
  expect(h.message.mock.calls[0]?.[1]).toMatchObject({ detail: expect.stringContaining("South uses a different owner.") });
  expect(h.picker.mock.calls[0]?.[0].some(item => item.action === "preview")).toBe(false);
  expect(h.compare).not.toHaveBeenCalled();
  expect(h.confirm).not.toHaveBeenCalled();
  expect(h.apply).not.toHaveBeenCalled();
});

test.each(["cancel picker", "cancel progress", "cancel diff", "cancel confirmation", "reject apply", "replaced Worker",
  "reopened source", "off-page dirty dependency", "stale before diff", "plan drift while reading", "placement drift",
  "unowned target", "foreign site", "other occurrence", "altered text", "empty conversion", "watched edit", "late alias", "late caller"])(
  "refuses or cancels the entire operation: %s", async outcome => {
    const h = harness();
    const pending = () => {
      if (outcome === "cancel progress") h.read.mockImplementationOnce(async (_params, token) => {
        h.progress.cancel();
        expect(token.isCancellationRequested).toBe(true);
        return proposal();
      });
      if (outcome === "cancel diff") h.cancellation.cancel();
      if (outcome === "plan drift while reading") h.read.mockResolvedValueOnce({ status: "stale" });
      return outcome !== "cancel diff";
    };
    h.compare.mockImplementationOnce(async () => pending());
    h.confirm.mockImplementationOnce(async (_, __, button) => {
      if (outcome === "off-page dirty dependency") h.sibling.version++;
      if (outcome === "replaced Worker") h.owner.incarnation++;
      if (outcome === "reopened source") h.active.isClosed = true;
      if (outcome === "placement drift") h.read.mockResolvedValueOnce({ ...proposal(), placements: proposal().placements.slice(0, 1) });
      return outcome === "cancel confirmation" ? undefined : button;
    });
    h.picker.mockImplementationOnce(items => {
      if (outcome === "cancel picker") return undefined;
      if (outcome === "stale before diff") h.read.mockResolvedValueOnce({ status: "stale" });
      return items.find(item => item.action === "preview");
    });
    if (outcome === "foreign site") h.read.mockResolvedValue({ ...proposal(), siteId: "two" });
    if (outcome === "unowned target") h.read.mockResolvedValue({ ...proposal(), source: { ...source, workspaceDependency: true } });
    if (outcome === "other occurrence") h.read.mockResolvedValue({ ...proposal(), source: { ...source,
      range: { ...range, start: { ...start, line: 2 } } } });
    if (outcome === "altered text") h.read.mockResolvedValue({ ...proposal(), oldText: "changed" });
    if (outcome === "empty conversion") h.convert.mockResolvedValue({ entries: () => [] });
    if (outcome === "reject apply") h.apply.mockResolvedValue(false);
    if (outcome === "watched edit") h.convert.mockImplementationOnce(async () => {
      for (const listener of h.watch) listener();
      return h.converted;
    });
    if (outcome === "late caller" || outcome === "late alias") h.convert.mockImplementationOnce(async () => {
      h.read.mockImplementationOnce(async () => {
        if (outcome === "late caller") h.sibling.version++;
        else (h.vscode.workspace.textDocuments as unknown as object[]).push({ ...h.sibling, uri: h.vscode.Uri.parse("file:///repo/alias.ts") });
        return proposal();
      });
      return h.converted;
    });
    expect(await h.run()).toBe("cancelled");
    expect(h.apply).toHaveBeenCalledTimes(outcome === "reject apply" ? 1 : 0);
    if (["foreign site", "unowned target", "other occurrence", "altered text", "stale before diff"].includes(outcome)) {
      expect(h.compare).not.toHaveBeenCalled();
    }
    expect(h.active.getText()).toBe(before);
    expect(h.watch.size).toBe(0);
  },
);

test("never retargets the post-edit jump after Undo, and recheck can start from the new origin version", async () => {
  const undone = harness();
  undone.message.mockImplementationOnce(() => {
    undone.active.text = before;
    undone.active.version++;
    return { title: "Open Changed Site" };
  });
  expect(await undone.run()).toBe("applied");
  expect(undone.show).not.toHaveBeenCalled();
  const refreshed = harness();
  refreshed.message.mockReturnValueOnce({ title: "Recheck" });
  expect(await refreshed.run()).toBe("applied-recheck");
  expect(refreshed.active.getText()).toBe(after);
});

test.each([
  "mixed", "mixed clean open", "CR only", "invalid UTF-8", "truncated UTF-16", "NUL",
  "dirty disk", "windows1252", "auto guess", "HTML override", "Aurelia HTML override", "TS override",
])("vetoes a target that cannot reliably round-trip through the editor: %s", async outcome => {
  const h = harness();
  const file = outcome === "TS override" ? "file:///repo/routes.ts" : uri;
  const closed = outcome !== "mixed clean open" && outcome !== "dirty disk";
  if (closed) Object.assign(h.vscode.workspace, { textDocuments: [] });
  else h.active.isDirty = false;
  const invalid = outcome === "invalid UTF-8" ? new Uint8Array([0xe2, 0x28])
    : outcome === "truncated UTF-16" ? new Uint8Array([0xff, 0xfe, 0x23]) : null;
  const text = outcome.startsWith("mixed") ? before.replace("\r\n", "\n")
    : outcome === "CR only" ? before.replaceAll("\r\n", "\r")
    : outcome === "dirty disk" ? before + "!" : outcome === "NUL" ? before + "\0" : before;
  const override = outcome === "HTML override" ? "html"
    : outcome === "Aurelia HTML override" ? "aurelia-html" : outcome === "TS override" ? "typescript" : "none";
  Object.assign(h.vscode.workspace, {
    fs: { readFile: async () => invalid ?? Buffer.from(text) },
    getConfiguration: (_: string, scope: { languageId?: string }) => ({
      get: (name: string) => name === "encoding" ? (outcome === "windows1252" || scope.languageId === override
        ? "windows1252" : "utf8") : outcome === "auto guess",
    }),
  });
  await expect(verifyRouterEditorText(h.ctx, { ...source, uri: file, documentVersion: closed ? null : 4 }))
    .rejects.toThrow(/encoding|line ending/iu);
});

test.each(["UTF-8", "UTF-8 BOM", "UTF-16LE BOM", "UTF-16BE BOM"])(
  "allows a well-formed closed %s source in default settings", async encoding => {
    const h = harness();
    const bytes = Buffer.from((encoding.endsWith("BOM") ? "\uFEFF" : "") + before,
      encoding.startsWith("UTF-16") ? "utf16le" : "utf8");
    if (encoding === "UTF-16BE BOM") bytes.swap16();
    Object.assign(h.vscode.workspace, {
      textDocuments: [], fs: { readFile: async () => bytes },
      getConfiguration: () => ({ get: (_name: string, fallback: unknown) => fallback }),
    });
    await expect(verifyRouterEditorText(h.ctx, { ...source, documentVersion: null })).resolves.toBeUndefined();
  },
);
