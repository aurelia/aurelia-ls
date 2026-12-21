import { linkSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import path from "node:path";
import {
  canonicalTypeSystemPath, SemanticRuntimePageCursorProblemKind,
  type SemanticRouterMigrationEditResult, type SemanticRouterMigrationEntry,
  type SemanticRouterMigrationRequest, type SemanticRouterMigrationResult, type SemanticRuntimePageResult,
} from "@aurelia-ls/semantic-runtime";
import { expect, onTestFinished, test } from "vitest";
import type { ServerContext } from "../../src/context.js";
import { handleRouterMigration } from "../../src/handlers/router-migration.js";
import { handleRouterMigrationEdit } from "../../src/handlers/router-migration-edit.js";
import {
  AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA, aureliaWorkspaceEditContentRevision, type RouterMigrationEditParams,
} from "../../src/protocol.js";
import { SourceDocument } from "../../src/runtime/source-document.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";
import { createFixture, fileUri } from "../integration/helpers/lsp-harness.js";
import { emptyPresentations } from "./test-document-uris.js";
import { createTestOperation, testAnalysisGeneration } from "./test-request-guard.js";

const oldText = 'load="reports"';
const newText = 'load="route: reports"';
const html = '\uFEFF<a load="reports">One</a>\r\n🌿<a load="reports">Two</a>';
const siteId = "second-link";

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
interface SiteRead {
  result: string;
  analysisBasis: { revision: string };
  page?: Mutable<SemanticRuntimePageResult>;
  value: Mutable<SemanticRouterMigrationResult>;
}

// Only the managed semantic reads are supplied here. Get a genuine review key
// from a filtered, one-row view; the edit must independently check both mounts.
async function setup(alias = false) {
  const root = realpathSync.native(createFixture({ "entry.ts": "App", "views/shared.html": html }));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  if (alias) symlinkSync(path.join(root, "views"), path.join(root, "via"), process.platform === "win32" ? "junction" : "dir");
  const documentUris = new WorkspaceDocumentUris();
  documentUris.configure(fileUri(root, "."));
  const ctx = {
    documentUris, ownsDocument: (uri: string) => documentUris.ownsDocument(uri),
    presentations: emptyPresentations(documentUris),
  } as ServerContext;
  const file = path.join(root, alias ? "via" : "views", "shared.html");
  const uri = documentUris.uriForHostPath(path.join(root, "entry.ts"));
  const targetUri = documentUris.uriForHostPath(file);
  const origin = new SourceDocument({ uri, text: "App", languageId: "typescript", version: 3 });
  const doc = new SourceDocument({ uri: targetUri, text: html, languageId: "html", version: null });
  const start = html.lastIndexOf(oldText);
  const source = { filePath: file, start, end: start + oldText.length };
  const entryPoint = { filePath: path.join(root, "entry.ts"), start: 0, end: 3 };
  const outcome = (component: string) => ({
    destination: { component, id: "reports", match: "id" as const, parameters: {}, viewport: null, declaration: entryPoint },
    disposition: "planned", summary: component, href: "/reports", address: "/reports",
    copied: null, reload: null, previousHref: null, previousAddress: null,
  });
  const north: SemanticRouterMigrationEntry = {
    id: "north", siteId, kind: "template", operation: "load", text: oldText, source,
    owner: "Shared", placement: "North", ownerSource: entryPoint, placementSource: entryPoint, registration: entryPoint,
    installedVersion: "2.0.0-rc.2", activeProfile: "2.0.0-rc.2", status: "changed",
    before: outcome("Archive"), after: outcome("Report"), legacy: null,
    reason: "A different destination", manualChecks: [], omissions: [], alternatives: [],
  };
  const south: SemanticRouterMigrationEntry = {
    ...north, id: "south", placement: "South", status: "unchanged", before: outcome("Staff"), after: outcome("Staff"),
  };
  const project = { projectKey: "app", projectRootDir: root };
  const statuses = { changed: 1, unchanged: 1, unknown: 0, gap: 0, notOurs: 0 };
  const totals = { ...statuses, rows: 2, sites: 1, sitesByStatus: statuses, template: 2, imperative: 0, guard: 0 };
  const selected = { ...totals, unchanged: 0, rows: 1, template: 1, sitesByStatus: { ...statuses, unchanged: 0 } };
  const identity = {
    projectKey: project.projectKey, projectRoot: root, target: "freeze-5ca34bb1f0",
    targetRevision: "5ca34bb1f0698bcbba3da94c1ee6a2b68a9d453d", activeProfile: "installed", revision: "inventory", totals,
  } as const;
  const site: SiteRead = {
    result: "answered", analysisBasis: { revision: "inputs" },
    page: { cursor: null, nextCursor: null, size: 50, totalRows: 2, returnedRows: 2, exhausted: true },
    value: { ...identity, selected: totals, pageCounts: totals, rows: [south, north],
      selectionProblem: null, manualChecks: [], summary: "Both placements" },
  };
  const trial: Mutable<SemanticRouterMigrationEditResult> = {
    ...identity, siteId, inventoryBasisRevision: "inputs", status: "proposed", proposalId: "proposal",
    edit: { source, oldText, newText }, reason: "Both placements checked",
    preserves: ["Activation"], tradeoffs: ["Address changes"], manualChecks: ["Verify copied URLs."],
    placements: ["North", "South"].map(placement => {
      const current = outcome(placement === "North" ? "Archive" : "Staff");
      return { rowId: placement.toLowerCase(), owner: "Shared", placement, placementSource: entryPoint,
        before: current, after: placement === "North" ? outcome("Report") : current, legacy: null,
        editedBefore: current, editedAfter: current, editedLegacy: current };
    }),
  };
  const reads: SemanticRouterMigrationRequest[] = [];
  const generation = { ...testAnalysisGeneration };
  const operation = createTestOperation({
    generation,
    documents: {
      openDocument: (key: string) => key === uri ? origin : null,
      lookupReadableDocument: (key: string) => key === uri ? origin : key === targetUri ? doc : null,
      lookupDocumentSnapshot: (key: string) => key === targetUri ? doc.snapshot : null,
    },
    authoredSourceOwnership: () => ({ value: { owners: [project] } }),
    nativeProjectConfigurations: () => ({ value: { rows: [] } }),
    routerMigrationEdit: () => ({ result: "answered", analysisBasis: { revision: "trial" }, value: trial }),
    routerMigration: (params: SemanticRouterMigrationRequest) => {
      if (params.status === "changed") return {
        result: "answered", coverage: "complete", analysisBasis: { revision: "inputs" },
        page: { cursor: null, nextCursor: null, size: 1, totalRows: 1, returnedRows: 1, exhausted: true },
        value: { ...site.value, selected, pageCounts: selected, rows: [north] },
      };
      reads.push(params);
      return site;
    },
  });
  const from = { uri, documentVersion: origin.version, target: identity.target };
  const review = await handleRouterMigration(ctx, { ...from, status: "changed", page: { size: 1 } }, operation);
  if (review.status !== "review" || review.rows.length !== 1) throw Error("Filtered review required");
  const request: RouterMigrationEditParams = { ...from, siteId: review.rows[0]!.siteId, revision: review.revision, reviewKey: review.reviewKey };
  const edit = (planKey?: string) => handleRouterMigrationEdit(ctx, { ...request, planKey }, operation);
  return { edit, file, targetUri, site, trial, generation, reads, north, south };
}

test("a filtered view of a two-mount link authorizes exactly the second occurrence, once", async () => {
  const { edit, file, targetUri, generation, reads } = await setup();
  const proposed = await edit();
  expect(reads).toEqual([{ projectKey: "app", target: "freeze-5ca34bb1f0", siteId, page: { size: 50 } }]);
  if (proposed.status !== "proposed") throw Error(proposed.status);
  const range = { start: { line: 1, character: 5 }, end: { line: 1, character: 19 } };
  expect(proposed.workspaceEdit).toEqual({
    documentChanges: [{ textDocument: { uri: targetUri, version: null }, edits: [{ range, newText }] }],
    aureliaWorkspaceEditTransaction: {
      schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
      documents: [{ uri: targetUri, version: null, contentRevision: aureliaWorkspaceEditContentRevision(html),
        physicalPath: canonicalTypeSystemPath(realpathSync.native(file)) }],
    },
  });
  expect(proposed.placements.map(row => [row.rowId, row.editedAfter?.destination?.component])).toEqual([
    ["north", "Archive"], ["south", "Staff"],
  ]);
  expect(proposed.placements[0]?.editedAfter?.destination?.declaration).toBeNull();
  expect(await edit(proposed.planKey)).toEqual(proposed);
  generation.fingerprint = "different worker";
  expect(await edit(proposed.planKey)).toEqual({ status: "stale" });
  expect(readFileSync(file, "utf8")).toBe(html);
});

type Scenario = Awaited<ReturnType<typeof setup>>;
const evidenceFailures: Record<string, (scenario: Scenario) => void> = {
  "unanswered read": ({ site }) => { site.result = "invalid"; },
  "other project": ({ site }) => { site.value.projectKey = "other"; },
  "other root": ({ site }) => { site.value.projectRoot = path.join(site.value.projectRoot, "nested"); },
  "wrong totals": ({ site }) => { site.value.totals = { ...site.value.totals, rows: 3 }; },
  "wrong page counts": ({ site }) => { site.value.pageCounts = { ...site.value.pageCounts, rows: 3 }; },
  "two selected sites": ({ site }) => { site.value.selected = { ...site.value.selected, sites: 2 }; },
  "same ID but other owner": ({ site, north, south }) => { site.value.rows = [north, { ...south, owner: "Unrelated" }]; },
  "same ID but other placement": ({ site, north, south }) => { site.value.rows = [north, { ...south, placement: "East" }]; },
  "same ID but wrong registration span": ({ site, north, south }) => { site.value.rows = [north, { ...south, placementSource: null }]; },
  "failed selection": ({ site }) => { site.value.selectionProblem = "site-not-found"; },
  "missing page": ({ site }) => { site.page = undefined; },
  "rejected cursor": ({ site }) => { site.page!.cursorProblem = { kind: SemanticRuntimePageCursorProblemKind.Stale, message: "old" }; },
  "skipped first page": ({ site }) => { site.page!.cursor = "start-late"; },
  "unread page": ({ site }) => { site.page!.nextCursor = "more"; },
  "incomplete page": ({ site }) => { site.page!.exhausted = false; },
  "incorrect page total": ({ site }) => { site.page!.totalRows = 3; },
  "incorrect page length": ({ site }) => { site.page!.returnedRows = 1; },
  "different target": ({ site }) => { site.value.target = "redesign-2595-a46dfd2565"; },
  "different revision of target": ({ site }) => { site.value.targetRevision = "other"; },
  "different active interpretation": ({ site }) => { site.value.activeProfile = "master-af62886741"; },
  "new inventory": ({ site }) => { site.value.revision = "other"; },
  "same inventory, different inputs": ({ site }) => { site.analysisBasis.revision = "other"; },
  "missed unselected placement": ({ trial }) => { trial.placements = trial.placements.slice(0, 1); },
  "duplicate in trial": ({ trial }) => { trial.placements = [trial.placements[0]!, trial.placements[0]!]; },
  "duplicate in inventory": ({ site, north }) => { site.value.rows = [north, north]; },
  "other owner at same location": ({ site, north, south }) => { site.value.rows = [north, { ...south, id: "west" }]; },
  "other site with same text": ({ site, north, south }) => { site.value.rows = [north, { ...south, siteId: "other" }]; },
  "missing rows": ({ site }) => { site.value.rows = []; },
  "only one row read": ({ site, north }) => { site.value.rows = [north]; },
  "cardinality mismatch": ({ site }) => { site.value.selected = { ...site.value.selected, rows: 3 }; },
};

test.each(Object.keys(evidenceFailures))("withdraws a trial and its claimed benefits on %s", async name => {
  const h = await setup();
  const before = await h.edit();
  if (before.status !== "proposed") throw Error(before.status);
  evidenceFailures[name]!(h);
  const refused = await h.edit();
  expect(refused.status).toBe("refused");
  if (refused.status !== "refused") throw Error(refused.status);
  expect(refused.reason).toMatch(/every placement|inventory/iu);
  expect(refused).not.toHaveProperty("workspaceEdit");
  expect(refused).not.toHaveProperty("planKey");
  expect(refused.preserves).toEqual([]);
  expect(refused.tradeoffs).toEqual([]);
  expect(refused.placements[0]?.before?.destination?.component).toBe("Archive");
  for (const row of refused.placements) {
    expect([row.editedBefore, row.editedAfter, row.editedLegacy]).toEqual([null, null, null]);
  }
  expect(await h.edit(before.planKey)).toEqual({ status: "stale" });
});

test.each(["file", "start", "end", "text"])("same ID on a different %s is not the selected occurrence", async field => {
  const { edit, site, north, south } = await setup();
  const other = { ...south, source: { ...south.source } };
  if (field === "file") other.source.filePath += ".other";
  if (field === "start") other.source.start = html.indexOf(oldText);
  if (field === "end") other.source.end++;
  if (field === "text") other.text = 'load="account"';
  site.value.rows = [north, other];
  expect(await edit()).toMatchObject({ status: "refused", reason: "The replacement is outside the selected router operation." });
});

test("matching row text does not authorize an edit when the closed target has disappeared", async () => {
  const { edit, file } = await setup();
  const before = await edit();
  if (before.status !== "proposed") throw Error(before.status);
  unlinkSync(file);
  expect(await edit()).toMatchObject({ status: "refused", reason: expect.stringContaining("no exact editable location") });
  expect(await edit(before.planKey)).toEqual({ status: "stale" });
});

test("the inventory and planner cannot jointly authorize a wrong preimage", async () => {
  const { edit, site, north, south, trial } = await setup();
  const source = { ...south.source, start: south.source.start - 1, end: south.source.end - 1 };
  site.value.rows = [north, south].map(row => ({ ...row, source }));
  trial.edit = { source, oldText, newText };
  expect(await edit()).toMatchObject({ status: "refused", reason: expect.stringContaining("document contains") });
});

test("a linked target does not become editable just because its mounted source has exact bytes", async () => {
  const { edit, file } = await setup(true);
  expect(await edit()).toMatchObject({ status: "refused", reason: expect.stringContaining("physical alias") });
  expect(readFileSync(file, "utf8")).toBe(html);
});

test("a second hard link revokes a previously valid proposal", async () => {
  const { edit, file } = await setup();
  const before = await edit();
  if (before.status !== "proposed") throw Error(before.status);
  linkSync(file, file + ".alias");
  expect(await edit()).toMatchObject({ status: "refused", reason: expect.stringContaining("hard links") });
  expect(await edit(before.planKey)).toEqual({ status: "stale" });
});
