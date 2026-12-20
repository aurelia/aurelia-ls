import { rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import type { ServerContext } from "../../src/context.js";
import { handleRouterMigration, handleRouterMigrationSites } from "../../src/handlers/router-migration.js";
import { SourceDocument } from "../../src/runtime/source-document.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";
import { createFixture, fileUri } from "../integration/helpers/lsp-harness.js";
import { createTestOperation } from "./test-request-guard.js";

test("conditional site checks re-prove every page, including source reachability and aggregate evidence", async () => {
  const root = createFixture({ "entry.ts": "source", "south.ts": "south" });
  try {
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure(fileUri(root, "."));
    const ctx = { documentUris, ownsDocument: (value: string) => documentUris.ownsDocument(value) } as ServerContext;
    const project = { projectKey: "app", projectRootDir: root };
    const uri = fileUri(root, "entry.ts");
    const params = {
      uri, documentVersion: 1, target: "redesign-2595-a46dfd2565", siteId: "shared", page: { size: 1 },
    } as const;
    const source = { filePath: path.join(root, "entry.ts"), start: 0, end: 3 };
    const south = { filePath: path.join(root, "south.ts"), start: 1, end: 4 };
    const reads: (string | null)[] = [];
    const opened: string[] = [];
    let change = "";
    const operation = createTestOperation({
      documents: {
        openDocument: (uri: string) => ({ uri, version: 1 }),
        lookupReadableDocument: (file: string) => {
          opened.push(file);
          const second = file.endsWith("south.ts");
          return new SourceDocument({
            uri: file, languageId: "typescript", version: second && change === "version" ? 2 : null,
            text: second ? change === "bytes" ? "north" : "south" : "source",
          });
        },
      },
      authoredSourceOwnership: (file: string) => ({
        value: { owners: file.endsWith("south.ts") && change === "owner" ? [] : [project] },
      }),
      nativeProjectConfigurations: () => ({ value: { rows: [] } }),
      routerMigration: ({ page: { cursor } }: { page: { cursor: string | null } }) => {
        reads.push(cursor);
        const second = cursor === "next";
        const row = {
          siteId: params.siteId, id: second ? "south" : "north", kind: "template", source,
          ownerSource: source, registration: second ? south : source,
          status: second && change === "outcome" ? "unchanged" : "changed",
        };
        return {
          result: "answered", coverage: second && change === "coverage" ? "open" : "complete",
          analysisBasis: { revision: "same" },
          page: { cursor, nextCursor: second ? null : "next", exhausted: second, returnedRows: 1, totalRows: 2 },
          value: {
            ...project, projectRoot: root, target: params.target, targetRevision: "a46dfd2565", revision: "inventory",
            selected: { rows: 2 }, pageCounts: { rows: 1 }, rows: [row],
            summary: second && change === "summary" ? "Different" : "Two placements",
            manualChecks: second && change === "manual" ? ["Additional obligation"] : [],
          },
        };
      },
    });
    const first = await handleRouterMigration(ctx, params, operation);
    if (first.status !== "review") throw new Error(first.status);
    const second = await handleRouterMigration(ctx, { ...params, page: { size: 1, cursor: "next" } }, operation);
    if (second.status !== "review") throw new Error(second.status);
    const keys = [first.evidenceKey, second.evidenceKey];
    const check = { ...params, reviewKey: first.reviewKey, previousEvidenceKeys: keys };
    reads.length = opened.length = 0;
    expect(await handleRouterMigration(ctx, check, operation)).toEqual({
      status: "unchanged", evidenceKeys: keys, nextCursor: null,
    });
    expect(reads).toEqual([null, "next"]);
    expect(opened).toEqual([uri, fileUri(root, "south.ts")]);
    expect(await handleRouterMigration(ctx, { ...check, previousEvidenceKeys: keys.slice(0, 1) }, operation))
      .toEqual({ status: "unchanged", evidenceKeys: [keys[0]], nextCursor: "next" });
    for (const variant of ["version", "bytes", "owner", "coverage", "summary", "manual", "outcome"]) {
      change = variant;
      expect(await handleRouterMigration(ctx, check, operation), variant).toEqual({ status: "stale" });
    }
    change = "";
    for (const previousEvidenceKeys of [[...keys].reverse(), [...keys, "extra"]]) {
      expect(await handleRouterMigration(ctx, { ...check, previousEvidenceKeys }, operation)).toEqual({ status: "stale" });
    }
    const before = reads.length;
    for (const invalid of [
      { previousEvidenceKeys: [] }, { previousEvidenceKeys: [""] }, { previousEvidenceKeys: Array(5).fill("a") },
      { siteId: undefined }, { reviewKey: undefined }, { status: "changed" as const }, { owner: "north" },
      { rowId: "north" }, { currentFile: true }, { page: { size: 0 } },
    ]) await expect(handleRouterMigration(ctx, { ...check, ...invalid }, operation)).rejects.toMatchObject({ code: -32602 });
    await expect(handleRouterMigrationSites(ctx, check, operation)).rejects.toMatchObject({ code: -32602 });
    expect(reads).toHaveLength(before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("page totals must count the selected unit, even on an empty page of a shared site", async () => {
  const root = createFixture({ "entry.ts": "row" });
  try {
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure(fileUri(root, "."));
    const ctx = { documentUris, ownsDocument: (value: string) => documentUris.ownsDocument(value) } as ServerContext;
    const project = { projectKey: "app", projectRootDir: root };
    const params = {
      uri: fileUri(root, "entry.ts"), documentVersion: 1, target: "redesign-2595-a46dfd2565", page: { size: 0 },
    } as const;
    const value = {
      projectKey: "app", projectRoot: root, target: params.target, targetRevision: "a46dfd2565",
      revision: "inventory", selected: { rows: 2, sites: 1 }, rows: [],
    };
    let rows = 2, sites = 1;
    const operation = createTestOperation({
      documents: { openDocument: (uri: string) => ({ uri, version: 1 }) },
      authoredSourceOwnership: () => ({ value: { owners: [project] } }),
      nativeProjectConfigurations: () => ({ value: { rows: [] } }),
      routerMigration: () => ({
        result: "answered", analysisBasis: { revision: "base" }, page: { returnedRows: 0, totalRows: rows }, value,
      }),
      routerMigrationSites: () => ({
        result: "answered", analysisBasis: { revision: "index" }, page: { returnedRows: 0, totalRows: sites },
        value: { ...value, inventoryBasisRevision: "base" },
      }),
    });
    const index = await handleRouterMigrationSites(ctx, params, operation);
    if (index.status !== "review") throw new Error(index.status);
    const detail = await handleRouterMigration(ctx, { ...params, reviewKey: index.reviewKey }, operation);
    expect(detail).toMatchObject({ status: "review", reviewKey: index.reviewKey, page: { totalRows: 2 } });
    expect(index.page.totalRows).toBe(1);
    [rows, sites] = [sites, rows];
    expect(await handleRouterMigration(ctx, params, operation)).toEqual({ status: "unavailable" });
    expect(await handleRouterMigrationSites(ctx, params, operation)).toEqual({ status: "unavailable" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only primary graph evidence authorizes a shared workspace module, never a sibling app or an arbitrary secondary source", async () => {
  const root = createFixture(Object.fromEntries([
    "app/entry.ts", "app/route.ts", "app/previous-link.ts", "app/previous-address.ts",
    "common/service.ts", "common/other.ts", "elsewhere/entry.ts", "nested/excluded.ts",
  ].map(file => [file, "row"])));
  try {
    symlinkSync(path.join(root, "nested"), path.join(root, "alias"), process.platform === "win32" ? "junction" : "dir");
    symlinkSync(path.join(root, "elsewhere"), path.join(root, "common/wrong"), process.platform === "win32" ? "junction" : "dir");
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure(fileUri(root, "."), [fileUri(root, "nested")]);
    const ctx = { documentUris, ownsDocument: (value: string) => documentUris.ownsDocument(value) } as ServerContext;
    const project = { projectKey: "app", projectRootDir: path.join(root, "app") };
    const source = (file: string) => ({ filePath: path.join(root, file), start: 0, end: 3 });
    const destination = (name: string) => ({ declaration: source(name) });
    const outcome = {
      destination: destination("app/route.ts"), saved: destination("common/other.ts"),
      copied: destination("elsewhere/entry.ts"), reload: destination("alias/excluded.ts"),
    };
    const rows = ["app/entry.ts", "common/service.ts", "elsewhere/entry.ts", "alias/excluded.ts", "common/wrong/entry.ts"].map((file, i) => ({
      id: String(i), kind: "imperative", source: source(file),
      ownerSource: source("common/service.ts"), registration: source("app/entry.ts"), placementSource: source("app/route.ts"),
      before: outcome,
      after: { ...outcome, previousHref: destination("app/previous-link.ts"), previousAddress: destination("app/previous-address.ts") },
      legacy: { ...outcome, previousHref: destination("elsewhere/entry.ts"), previousAddress: null },
    }));
    const opened: string[] = [];
    let revision = "same";
    const operation = createTestOperation({
      documents: {
        openDocument: (uri: string) => ({ uri, version: 1 }),
        lookupReadableDocument: (uri: string) => {
          opened.push(uri);
          return new SourceDocument({ uri, languageId: "typescript", version: null, text: "row" });
        },
      },
      authoredSourceOwnership: (uri: string) => ({
        value: { owners: uri.includes("/app/") ? [project] : uri.includes("/elsewhere/")
          ? [{ projectKey: "elsewhere", projectRootDir: path.join(root, "elsewhere") }]
          : [{ projectKey: "workspace", projectRootDir: root }] },
      }),
      nativeProjectConfigurations: () => ({ value: { rows: [] } }),
      routerMigration: () => ({
        result: "answered", analysisBasis: { revision }, page: { returnedRows: rows.length, totalRows: rows.length },
        value: { projectKey: project.projectKey, projectRoot: project.projectRootDir,
          target: "redesign-2595-a46dfd2565", targetRevision: "a46dfd2565", revision: "inventory",
          selected: { rows: rows.length }, rows },
      }),
    });
    const params = { uri: fileUri(root, "app/entry.ts"), documentVersion: 1, target: "redesign-2595-a46dfd2565" } as const;
    const review = await handleRouterMigration(ctx, params, operation);
    if (review.status !== "review") throw new Error(review.status);
    expect(review.rows[0]?.before).not.toHaveProperty("previousHref");
    expect(review.rows[0]?.before).not.toHaveProperty("previousAddress");
    expect(review.rows[0]?.after?.previousHref?.declaration?.uri).toBe(fileUri(root, "app/previous-link.ts"));
    expect(review.rows[0]?.after?.previousAddress?.declaration?.uri).toBe(fileUri(root, "app/previous-address.ts"));
    expect(review.rows[0]?.legacy?.previousHref?.declaration).toBeNull();
    expect(review.rows[0]?.legacy?.previousAddress).toBeNull();
    expect(opened.sort()).toEqual([
      "app/entry.ts", "app/route.ts", "app/previous-link.ts", "app/previous-address.ts", "common/service.ts",
    ].map(name => fileUri(root, name)).sort());
    expect(review.rows[1]?.source).toMatchObject({ workspaceDependency: true, uri: fileUri(root, "common/service.ts") });
    expect(review.rows[1]?.ownerSource).toEqual(review.rows[1]?.source);
    expect(review.rows[0]?.ownerSource).toBeNull();
    expect(review.rows.slice(2).every(row => row.source == null)).toBe(true);
    expect(review.rows[0]?.placementSource?.uri).toBe(fileUri(root, "app/route.ts"));
    for (const value of [review.rows[0]?.before, review.rows[0]?.after, review.rows[0]?.legacy]) {
      expect(value?.destination?.declaration?.uri).toBe(fileUri(root, "app/route.ts"));
      expect(value?.copied?.declaration).toBeNull();
      expect(value?.reload?.declaration).toBeNull();
      expect(value?.saved?.declaration).toBeNull();
    }
    expect(JSON.stringify(review)).not.toContain("filePath");
    revision = "input-only-change";
    expect(await handleRouterMigration(ctx, { ...params, reviewKey: review.reviewKey }, operation)).toEqual({ status: "stale" });
    expect(opened).toHaveLength(5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
