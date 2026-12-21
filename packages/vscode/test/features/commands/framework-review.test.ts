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
  expect(choices[1]?.description).toMatch(/JS conflict.*PR build requested.*Multiple copies: @aurelia\/template-compiler/u);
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
  expect(frameworkChoices(active)[0]?.detail).toContain("Selected JS entries match · shared across builds: 1");
  const entry = frameworkReviewItems(vscode, active, false, uri).packages.find(row => row.explanation);
  expect(entry?.detail).toContain("from @aurelia/runtime-html/dist/esm/index.mjs");
  expect(entry?.explanation).toContain(importer);
  expect(frameworkChoices(review)[0]?.detail).not.toContain("entries match");
});

test("a shared file cannot identify the 2.0 preview or switch the profile, even beside a freeze-only match", () => {
  const freeze = "freeze-5ca34bb1f0";
  const active: FrameworkReview = {
    ...review, installed: { ...review.installed, sharedEntries: 1, freezeEntries: 1, conflicts: 1 },
    targets: [...review.targets, { profile: "redesign-2595", routerOnly: true, label: "Original" }, { profile: freeze, label: "Aurelia 2.0 preview (5ca34bb1f0, unreleased)" }],
    configuration: { applicationState: "partial", diagnosticCount: 1, source: null },
    active: { ...review.active, packages: [
      { ...edge, build: { state: "conflict", matches: [freeze], reason: "Not published RC.2" } },
      { ...edge, name: "aurelia", build: { state: "matched", matches: [rc2, freeze], reason: "Shared file" } },
    ] },
  };
  const choice = frameworkChoices(active)[0]!;
  expect(frameworkChoices(active).slice(2, 4).map(row => row.label)).toEqual(["Choose App…", "Compare with Aurelia 2.0 preview (5ca34bb1f0, unreleased)"]);
  expect(choice.description).toMatch(/Check configuration: partial.*Installed packages/u);
  expect(choice.description).toContain("2.0 preview rules not active");
  expect(choice.detail).toContain("1 JS file matches only the 2.0 preview · 1 import differs from release");
  const { all, packages } = frameworkReviewItems(vscode, active, false, uri);
  expect(all[0]?.explanation).toContain('"frameworkProfile": "freeze-5ca34bb1f0"');
  const [exclusive, shared] = packages.filter(item => item.explanation);
  expect(exclusive?.detail).toContain("Selected JS matches only the 2.0 preview · not the published release");
  expect(shared?.detail).toContain("shared by 2.0.0-rc.2, 2.0 preview");
  expect(shared?.explanation).toContain("does not identify the entire installation");
});

test("shared preview files do not select a profile and mixed evidence does not suggest a single build", () => {
  const candidate = "candidate-5e3888dfe6";
  const freeze = "freeze-5ca34bb1f0";
  const active: FrameworkReview = {
    ...review, installed: { ...review.installed, sharedEntries: 1, conflicts: 1 },
    targets: [...review.targets, { profile: freeze, label: "2.0 preview" }, { profile: candidate, label: "2.0 candidate" }],
    active: { ...review.active, packages: [
      { ...edge, build: { state: "conflict", matches: [freeze, candidate], reason: "Shared by previews" } },
    ] },
  };
  const choices = frameworkChoices(active);
  expect(choices.slice(3).map(choice => choice.compareTo)).toEqual([candidate, freeze, rc1]);
  expect(choices[0]?.description).not.toContain("rules not active");
  const shared = frameworkReviewItems(vscode, active, false, uri);
  expect(shared.all[0]?.explanation).not.toContain("frameworkProfile");
  expect(shared.packages[2]?.detail).toContain("matches 2.0 preview, 2.0 candidate");
  expect(shared.packages[2]?.detail).not.toContain("only");
  const latest: FrameworkReview = {
    ...active, installed: { ...active.installed, candidateEntries: 1, conflicts: 2 },
    active: { ...active.active, packages: [...active.active.packages,
      { ...edge, name: "@aurelia/router", build: { state: "conflict", matches: [candidate], reason: "Unreleased" } },
    ] },
  };
  expect(frameworkChoices(latest)[0]?.description).toContain("2.0 candidate rules not active");
  const only = frameworkReviewItems(vscode, latest, false, uri);
  expect(only.all[0]?.explanation).toContain('"frameworkProfile": "candidate-5e3888dfe6"');
  expect(only.packages[3]?.detail).toContain("only the 2.0 candidate");
  const mixed: FrameworkReview = {
    ...latest, installed: { ...latest.installed, freezeEntries: 1, conflicts: 3 },
    active: { ...latest.active, packages: [...latest.active.packages,
      { ...edge, name: "@aurelia/runtime", build: { state: "conflict", matches: [freeze], reason: "Unreleased" } },
    ] },
  };
  const explanation = frameworkReviewItems(vscode, mixed, false, uri).all[0]?.explanation;
  expect(explanation).toContain("mix of builds");
  expect(explanation).not.toContain("frameworkProfile");
});

test.each(["build", "serve", "both"] as const)("warns about a %s Vite remap even on a matched analyzer entry", viteRemap => {
  const active = { ...review, installed: { ...review.installed, remapped: [edge.name] },
    active: { ...review.active, packages: [{
      ...edge, viteRemap, build: { state: "matched" as const, matches: [rc2], reason: "Selected file matches." },
    }] } };
  expect(frameworkChoices(active)[0]?.detail).toContain("Vite may redirect imports");
  const item = frameworkReviewItems(vscode, active, false, uri).packages[2]!;
  expect(item.description).toContain(viteRemap === "both" ? "build and serve" : viteRemap);
  expect(item.explanation).toMatch(/Vite resolution[\s\S]+aliases, deduplication and preserveSymlinks[\s\S]+Selected file matches/u);
  expect(item.description).not.toContain("Vite alias");
});

test("separates TypeScript redirects from Vite resolution and missing declarations", () => {
  const active = {
    ...review, installed: { ...review.installed, unresolvedTypes: 1 },
    active: { ...review.active, packages: [
      { ...edge, status: "unknown" as const, tsRemap: true as const },
      { ...edge, kind: "type" as const, status: "unknown" as const },
    ] },
  };
  const detail = frameworkChoices(active)[0]!.detail;
  expect(detail).toContain("Check TypeScript redirects");
  expect(detail).toContain("1 unresolved type-only reference");
  expect(detail).not.toContain("Vite");
  const items = frameworkReviewItems(vscode, active, false, uri).packages;
  expect(items[1]?.label).toBe("Check these imports");
  expect(items[2]?.description).toContain("TypeScript redirect");
  expect(items[2]?.explanation).toContain("bare JavaScript resolution disagree");
  expect(items[3]?.detail).toContain("Types only");
  expect(items[3]?.description).not.toContain("redirect");
});

test("keeps a possible alias distinct from a resolved Vite redirect and an entry mismatch", () => {
  const active: FrameworkReview = {
    ...review, active: { ...review.active, packages: [{
      ...edge, viteAliasRisk: "serve", build: { state: "matched", matches: [rc2], reason: "Selected file matches." },
    }] },
  };
  expect(frameworkChoices(active)[0]?.detail).toContain("Check possible Vite alias");
  const items = frameworkReviewItems(vscode, active, false, uri);
  expect(items.packages[1]?.label).toBe("Check these imports");
  const item = items.packages[2]!;
  expect(item.description).toContain("Possible Vite alias (serve)");
  expect(item.detail).toContain("Selected JS matches");
  expect(item.explanation).toContain("cannot tell whether the pattern matches");
  expect(item.explanation).not.toContain("conflict");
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
  expect(item.detail).toContain("Selected JS matches · Check dist/esm/index.dev.mjs, package.json");
  expect(item.description).toContain("Check other entries");
  expect(item.explanation).toContain("Verify the development server");
  expect(item.explanation).not.toContain("conflict");
});

test.each(["type", "value"] as const)("identifies leaf declaration drift independently of a %s import's JS", kind => {
  const leaf = "dist/types/compiler-result.d.ts";
  const active: FrameworkReview = {
    ...review, installed: { ...review.installed, declarationIssues: 1, versions: kind === "type" ? [] : [rc2] },
    active: { ...review.active, packages: [{
      ...edge, kind, runtimeFile: kind === "type" ? null : edge.runtimeFile, declarationIssues: [leaf],
      ...(kind === "value" && { build: { state: "matched" as const, matches: [rc2], reason: "Selected file matches." } }),
    }] },
  };
  const initial = frameworkChoices(active)[0]!;
  expect(initial.detail).toContain("Check 1 type file");
  expect(initial.detail).not.toContain("JS conflict");
  if (kind === "type") expect(initial.detail).not.toContain(rc2);
  const items = frameworkReviewItems(vscode, active, false, uri);
  expect(items.packages[1]?.label).toBe("Check these imports");
  expect(items.packages.filter(row => row.explanation)).toHaveLength(1);
  const item = items.packages[2]!;
  expect(item.detail).toContain(kind === "type" ? "Types only" : "Selected JS matches");
  expect(item.detail).toContain("Check types vs published release: " + leaf);
  expect(item.explanation).toContain("missing or differ from the advertised release");
  expect(item.source).toBeUndefined();
});

test.each([
  ["candidate-5e3888dfe6", "2.0 candidate", "differentFromCandidate", "candidateDifferences"],
  ["freeze-5ca34bb1f0", "2.0 preview", "differentFromFreeze", "freezeDifferences"],
] as const)("a restored RC.2 type can match the release yet differ from %s", (profile, label, packages, files) => {
  const leaf = "dist/types/compiler-result.d.ts";
  const active: FrameworkReview = {
    ...review, installed: { ...review.installed, [packages]: [edge.name] },
    active: { ...review.active, profile, label, packages: [
      { ...edge, name: "aurelia", kind: "type", declarationIssues: ["dist/types/index.d.ts"], runtimeFile: null },
      { ...edge, kind: "type", [files]: [leaf], runtimeFile: null },
    ] },
  };
  const choice = frameworkChoices(active);
  expect(choice[1]?.description).toBe(`Differs from ${label}: ${edge.name}`);
  expect(choice[0]?.description).not.toContain("not active");
  const items = frameworkReviewItems(vscode, active, false, uri);
  const [unlikePreview, unlikeRc2] = items.packages.filter(item => item.explanation);
  expect(unlikePreview?.detail).toContain(`vs ${label}: ${leaf}`);
  expect(unlikePreview?.explanation).toContain(`Missing or different from the ${label}`);
  expect(unlikePreview?.explanation).not.toContain("Check types vs published release");
  expect(unlikeRc2?.explanation).toContain("Check types vs published release");
  expect(unlikeRc2?.detail).not.toContain(`vs ${label}`);
});

test("keeps app importers distinguishable in a short row and complete in details", () => {
  const root = "R:\\host\\workspace\\deep\\app\\src\\";
  const packages = ["main.ts", "app.ts"].map(name => ({ ...edge, importer: root + name }));
  const active = { ...review, active: { ...review.active, packages } };
  const rows = frameworkReviewItems(vscode, active, false, uri).packages.filter(row => row.explanation);
  expect(rows).toHaveLength(2);
  for (const [i, name] of ["main.ts", "app.ts"].entries()) {
    expect(rows[i]?.detail).toContain("from …/app/src/" + name);
    expect(rows[i]?.explanation).toContain(root + name);
  }
});

test("a filtered same-site reading keeps its edit caution without flagging a stable sibling of the same rule", () => {
  const source = { uri, contentRevision: "text", documentVersion: 1, range: null };
  const reading = {
    source, state: "known", rule: "let-underscores", value: "order_id", excerpt: "order_id",
    message: "Selected spelling.", unverifiedTarget: true,
  } as const;
  const active: FrameworkReview = {
    ...review, active: { ...review.active, observations: [reading,
      { ...reading, unverifiedTarget: undefined, excerpt: "order-label", value: "orderLabel" }] },
  };
  const site = {
    id: "first", area: "templates", status: "unchanged", title: "Binding", rule: reading.rule, source, excerpt: reading.excerpt,
    before: reading.value, after: reading.value, why: "The readings agree.", review: "Check uses.", unverifiedTarget: true,
  } as const;
  const assessment: FrameworkMigrationReview = {
    ...review, status: "assessment", scope: "framework", proposed: { ...review.active, profile: rc2, label: "RC.2" },
    areas: [], limitations: [], coverage: "open", counts: { changed: 0, unchanged: 2, unknown: 0, gap: 0 },
    rows: [site, { ...site, id: "second", unverifiedTarget: undefined, excerpt: "order-label", before: "orderLabel", after: "orderLabel" }],
  };
  for (const review of [active, assessment]) {
    const items = frameworkReviewItems(vscode, review, false, uri);
    for (const scope of [items.all, items.file]) {
      const risky = scope.find(item => item.label === "order_id")!;
      expect(risky.description).toContain("not verified for rename");
      if (review === assessment) expect(risky.description).toMatch(/^Unchanged · not verified for rename/u);
      expect(risky.explanation).toContain("Not verified for rename. Check which template compiler");
      const control = scope.find(item => item.label === "order-label")!;
      expect(control.description).not.toContain("not verified");
      expect(control.explanation).not.toContain("Not verified");
    }
  }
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
  const impact = "Click: Archive → Report · same href";
  const sameSpan = frameworkReviewItems(vscode, { ...m, rows: [
    { ...site, impact }, { ...site, id: "other", placement: { key: "south", label: "South", source: null } },
  ] }, false, uri).file;
  expect(sameSpan[2]?.detail).toContain(impact);
  expect(sameSpan[2]?.explanation).toContain("Active → comparison: " + impact);
  expect(sameSpan[3]?.detail).not.toContain(impact);
  const empty = frameworkReviewItems(vscode, m, false, "file:///repo/src/empty.html");
  expect(empty.file).toHaveLength(1);
  expect(empty.file[0]?.detail).toContain("does not establish compatibility");
  expect(empty.all[0]?.label).toContain("4 changed");
  expect(empty.uncertain.some(row => row.label === "Binding")).toBe(true);
});
