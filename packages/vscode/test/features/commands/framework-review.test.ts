import type { FrameworkReview, FrameworkMigrationReview } from "@aurelia-ls/language-server/protocol";
import { expect, test } from "vitest";
import { frameworkChoices, frameworkReviewItems } from "../../../out/features/commands/framework-review-items.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { createVscodeApi } from "../../helpers/vscode-stub.js";

const uri = "file:///repo/src/app.html";
const rc1 = "2.0.0-rc.1";
const rc2 = "2.0.0-rc.2";
const edge = {
  importer: "/repo/src/index.ts", specifier: "@aurelia/template-compiler", name: "@aurelia/template-compiler",
  linked: false, requested: null, role: "compiler", mode: "import", kind: "value", status: "resolved", version: rc2,
  manifest: "/repo/node_modules/@aurelia/template-compiler/package.json", runtimeFile: "/repo/lib/index.mjs",
  resolvedFile: "/repo/lib/index.d.ts",
} as const;
const review: FrameworkReview = {
  status: "review", projectKey: "shop", projectRootUri: "file:///repo", documentVersion: 1,
  configuration: null, activeKey: "active", evidenceKey: "answer", summary: "review", coverage: "open",
  active: { profile: "installed", label: "Installed packages", revision: null, summary: "Active", packages: [], rules: [], observations: [] },
  proposed: null, targets: [{ profile: rc1, label: "RC.1" }], changes: [], unchanged: [],
  installed: { versions: [rc2], linked: false, unresolved: 0, unverified: 0, conflicts: 0, multipleCopies: [], preview: false,
    summary: "Advertised version 2.0.0-rc.2." },
};
const vscode = createVscodeApi().vscode as unknown as VscodeApi;
Object.assign(vscode.workspace, { asRelativePath: (u: { path: string }) => u.path });

test("warns before proposing a target and separates a redacted PR request from the version printed on the package", () => {
  const active: FrameworkReview = {
    ...review, coverage: "truncated",
    installed: { ...review.installed, preview: true, conflicts: 1, multipleCopies: [edge.name] },
    active: { ...review.active, packages: [
      { ...edge, previewRequest: true, build: { state: "conflict", matches: [rc1], reason: "Wrong build." } },
      { ...edge, mode: "require", runtimeFile: "/repo/lib/index.cjs", build: { state: "matched", matches: [rc1, rc2], reason: "File shared." } },
      { ...edge, version: "9.0.0", kind: "type" },
    ] },
  };
  const choices = frameworkChoices(active, true);
  expect(choices[0]?.description).toMatch(/truncated.*unsaved/u);
  expect(choices[0]?.detail).toContain(rc2);
  expect(choices[0]?.detail).not.toContain("9.0.0");
  expect(choices[1]?.description).toMatch(/JS conflict.*PR build requested.*Multiple copies/u);
  const items = frameworkReviewItems(vscode, active, true, uri);
  const records = items.packages.filter(item => item.explanation);
  expect(records).toHaveLength(3);
  const [pr, shared, type] = records;
  expect(pr?.description).toMatch(/PR request.*import/u);
  expect(pr?.explanation).toContain("PR build (URL withheld)");
  expect(pr?.explanation).not.toContain("not specified");
  expect(pr?.explanation).toContain("JS conflicts with manifest · matches " + rc1);
  expect(pr?.explanation).toContain(edge.resolvedFile);
  expect(pr?.explanation).toContain(edge.runtimeFile);
  expect(shared?.description).toContain("require");
  expect(shared?.detail).toContain("JS shared by " + rc1 + ", " + rc2);
  expect(shared?.explanation).toContain("index.cjs");
  expect(type?.detail).toContain("Types only");
  expect(items.packages.every(item => !item.source)).toBe(true);
});

test.each(["unavailable", "unrecognized"] as const)("does not promote a %s entry to a verified RC", state => {
  const active = { ...review, active: { ...review.active, packages: [{
    ...edge, linked: true, build: { state, matches: [], reason: "Check the selected file." },
  }] } };
  const item = frameworkReviewItems(vscode, active, false, uri).packages.find(row => row.explanation);
  expect(item?.description).toContain("linked");
  expect(item?.detail).toContain(state === "unavailable" ? "JS not verified" : "JS not recognized");
  expect(item?.explanation).toContain("Check the selected file.");
});

test("the first screen distinguishes a selected-file match from a unique build", () => {
  const importer = "/app/node_modules/@aurelia/runtime-html/dist/esm/index.mjs";
  const active = { ...review, installed: { ...review.installed, sharedEntries: 1 }, active: { ...review.active, packages: [{
    ...edge, importer, kind: "dependency" as const, build: { state: "matched" as const, matches: [rc1, rc2], reason: "Shared file." },
  }] } };
  expect(frameworkChoices(active)[0]?.detail).toContain("Selected JS entries match · shared across releases: 1");
  const entry = frameworkReviewItems(vscode, active, false, uri).packages.find(row => row.explanation);
  expect(entry?.detail).toContain("from @aurelia/runtime-html/dist/esm/index.mjs");
  expect(entry?.explanation).toContain(importer);
  expect(frameworkChoices(review)[0]?.detail).not.toContain("entries match");
});

test.each(["build", "serve", "both"] as const)("warns about a %s Vite remap even on a matched analyzer entry", viteRemap => {
  const active = { ...review, installed: { ...review.installed, remapped: [edge.name] },
    active: { ...review.active, packages: [{
      ...edge, viteRemap, build: { state: "matched" as const, matches: [rc2], reason: "Selected file matches." },
    }] } };
  expect(frameworkChoices(active)[0]?.detail).toContain("Vite may redirect imports");
  const item = frameworkReviewItems(vscode, active, false, uri).packages[2]!;
  expect(item.description).toContain(viteRemap === "both" ? "build and serve" : viteRemap);
  expect(item.explanation).toMatch(/Vite alias[\s\S]+doesn't follow[\s\S]+Selected file matches/u);
});

test("warns about a different build condition without declaring the selected file a conflict", () => {
  const variants = ["dist/esm/index.dev.mjs", "package.json"];
  const active = { ...review, installed: { ...review.installed, variantIssues: 2 },
    active: { ...review.active, packages: [{
      ...edge, build: { state: "matched" as const, matches: [rc2], variantIssues: variants,
        reason: "Check entry settings or files: " + variants.join(", ") + ". Verify the development server." },
    }] } };
  expect(frameworkChoices(active)[0]?.detail).toContain("2 other entry files to check");
  const items = frameworkReviewItems(vscode, active, false, uri);
  expect(items.packages[1]?.label).toBe("Check these imports");
  const item = items.packages[2]!;
  expect(item.detail).toContain("JS matches advertised release");
  expect(item.detail).toContain("dist/esm/index.dev.mjs");
  expect(item.description).toContain("Check other entries");
  expect(item.explanation).toContain("Verify the development server");
  expect(item.explanation).not.toContain("conflict");
});

test("file focus keeps repeated sites, without moving project gaps or unavailable locations into the file", () => {
  const site = {
    id: "first", area: "templates", status: "changed", title: "Binding", rule: "let-underscores",
    source: { uri, contentRevision: "text", documentVersion: 1, range: null }, excerpt: "order_id",
    before: "order_id", after: "orderId", why: "A local changed.", review: "Check its uses.",
  } as const;
  const m: FrameworkMigrationReview = {
    ...review, status: "assessment", scope: "framework", proposed: { ...review.active, profile: rc1, label: "RC.1" },
    areas: [], limitations: [], coverage: "open", counts: { changed: 4, unchanged: 0, unknown: 0, gap: 1 },
    rows: [site, { ...site, id: "second", placement: { key: "p", label: "North", source: null } },
      { ...site, id: "third", source: { ...site.source, uri: uri + ".ts" } },
      { ...site, id: "outside", source: null }, { ...site, id: "gap", status: "gap", source: null, excerpt: null }],
  };
  const items = frameworkReviewItems(vscode, m, false, uri);
  expect(items.file[0]?.detail).toContain("2 observations");
  expect(items.file.filter(row => row.source)).toHaveLength(2);
  expect(items.file.every(row => !row.source || row.source.uri === uri)).toBe(true);
  expect(items.file[2]?.detail).toContain("order_id → orderId");
  expect(items.file[2]?.explanation).toMatch(/Changed:.*\nActive.*order_id\nComparison.*orderId/u);
  expect(items.file[3]?.description).toContain("North");
  expect(items.file[3]?.explanation).toContain("Placement: North · Source unavailable");
  const empty = frameworkReviewItems(vscode, m, false, "file:///repo/src/empty.html");
  expect(empty.file).toHaveLength(1);
  expect(empty.file[0]?.detail).toContain("does not establish compatibility");
  expect(empty.all[0]?.label).toContain("4 changed");
  expect(empty.uncertain.some(row => row.label === "Binding")).toBe(true);
});
