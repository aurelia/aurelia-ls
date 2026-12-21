import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import type { SemanticNavigationContext, SemanticNavigationContextRow, SemanticRouterMigrationDestination } from "@aurelia-ls/semantic-runtime";
import { SourceDocument } from "../../src/runtime/source-document.js";
import { navigationSite } from "../../src/mapping/navigation-site.js";
import { navigationHover } from "../../src/mapping/navigation-hover.js";
import { HOVER_CARD_LOGICAL_LINE_LIMIT, HOVER_CARD_MARKDOWN_LIMIT } from "../../src/mapping/hover-card.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";

const folder = path.resolve("routes");
const filePath = path.join(folder, "branch.ts");
const uris = new WorkspaceDocumentUris();
uris.configure(pathToFileURL(folder).href);
const text = "\uFEFF/* 📦 */ router.load('reports');\r\nlocal.load('reports');";
const document = new SourceDocument({ uri: pathToFileURL(filePath).href, languageId: "typescript", version: null, text });
const literal = "'reports'";
const start = text.lastIndexOf(literal);
const selection = { filePath, start, end: start + literal.length };
const position = document.positionAt(start + 1);
const owner = { depth: 0, label: "App /", component: "App", source: null };
const destination: SemanticRouterMigrationDestination = {
  component: "Shared", id: "current", parameters: { period: "May" }, match: "id", viewport: "left", declaration: null,
};
const row: SemanticNavigationContextRow = {
  owner: "App", ownerSource: null, placement: "App /", placementSource: null,
  activeProfile: "2.0.0-rc.2", installedVersion: "2.0.0-rc.2", registration: null,
  chain: [owner], receiver: "IRouter", explicitContext: false, context: "root", origin: owner, start: owner,
  prefix: "relative", parentSteps: 0, mode: "id-or-path", matched: owner, ancestor: false,
  status: "planned", failureCode: null, reason: null,
  outcome: { destination, href: "/reports", address: "/current", reload: destination,
    copied: destination, summary: "Planned", disposition: "planned" },
};
const context: SemanticNavigationContext = {
  source: selection, selection, text: literal, kind: "imperative", operation: "load", reason: null, rows: [row],
};
const site = () => navigationSite(context, uris, document, position)!;
const markdown = (source: SemanticNavigationContext) => {
  const { contents } = navigationHover(source, site());
  if (typeof contents !== "object" || !("value" in contents)) throw new Error("Expected Markdown");
  return contents.value;
};

test("a navigation projection authenticates the complete source and precise selection, not just matching text", () => {
  expect(site().range).toEqual({ start: { line: 1, character: 11 }, end: { line: 1, character: 20 } });
  for (const point of [
    document.positionAt(text.indexOf(literal) + 1), document.positionAt(selection.end),
    { line: 1, character: -1 }, { line: 9, character: 0 }, { line: 1, character: 11.5 },
  ]) expect(navigationSite(context, uris, document, point)).toBeNull();
  const foreign = { ...selection, filePath: path.join(folder, "other.ts") };
  for (const override of [
    { text: "'records'" }, { source: foreign }, { selection: foreign },
    { selection: { ...selection, start: start - 1 } }, { source: { ...selection, start: start + 1 } },
  ]) expect(navigationSite({ ...context, ...override }, uris, document, position)).toBeNull();
});

test("separates address roles and retained IDs even when components are identical", () => {
  expect(markdown(context)).not.toContain("href");
  const render = (other: Partial<SemanticRouterMigrationDestination>) => markdown({
    ...context, kind: "template", rows: [{ ...row, receiver: "template",
      outcome: { ...row.outcome!, reload: { ...destination, ...other }, copied: { ...destination, match: "path" } } }],
  });
  const result = render({ id: "prior" });
  expect(result).toContain("href `/reports` · Address if accepted: `/current` · Reload: ID `prior`");
  expect(result).not.toContain("Copied link");
  expect(render({ parameters: { period: "April" } })).toContain("Reload differs");
  expect(render({ viewport: "right" })).toContain("Reload differs");
  expect(render({ match: "path" })).not.toContain("Reload");
});

test("a failed click can still produce a useful copied link under the preview", () => {
  const result = markdown({ ...context, kind: "template", rows: [{
    ...row, activeProfile: "freeze-5ca34bb1f0", status: "failure", failureCode: "AUR3401",
    outcome: { ...row.outcome!, destination: null, address: null, reload: null, copied: destination, disposition: "no-match" },
  }] });
  expect(result).toContain("no match · `AUR3401` · Active: 2.0 preview");
  expect(result).toContain("Generated href `/reports` · Copied link: `Shared`");
  expect(result).not.toMatch(/5ca34bb1|freeze|→ `Shared`/u);
});

test("a conditional selection names its candidate without claiming a concrete address", () => {
  const reason = "The parent parameter determines the written address.";
  const candidate = { ...row, reason, status: "unknown" as const };
  const display = (branch: SemanticNavigationContextRow) => markdown({ ...context, rows: [branch] });
  expect(display(candidate)).toContain("→ `Shared` (conditional) · Active: RC.2");
  expect(display(candidate)).toContain(reason);
  expect(display(candidate)).not.toMatch(/\/current|\/reports/u);
  expect(display({ ...candidate, reason: null })).not.toContain("/current");
  const unavailable = display({ ...candidate, outcome: null });
  expect(unavailable).toContain("destination unknown");
  expect(unavailable).not.toContain("Shared");
});

test("offer only the known parent lookup, not a repair for an ID, an override or another issue", () => {
  const leaf = { ...owner, depth: 1, component: "Profile" };
  const miss: SemanticNavigationContextRow = {
    ...row, status: "failure", mode: "path", failureCode: "AUR3401", receiver: "template",
    context: "owner", start: leaf, origin: leaf, chain: [owner, leaf],
    outcome: { ...row.outcome!, destination: null, address: null, disposition: "no-match" },
  };
  const display = (changes: Partial<SemanticNavigationContextRow>, noFallback = true) => {
    const card = navigationHover({ ...context, kind: "template", rows: [{ ...miss, ...changes }] }, site(), {
      noFallback, status: { kind: "diagnostic", code: "AUR3401", severity: "error", summary: "Original problem" },
    });
    return (card.contents as { value: string }).value;
  };
  expect(display({})).toContain("A leading ../ starts lookup in App.");
  expect(display({}, false)).toContain("Original problem");
  for (const other of [display({ explicitContext: true }), display({ mode: "id" }),
    display({ chain: [leaf] }), display({ prefix: "parent" }), display({ failureCode: null })]) {
    expect(other).toContain("Original problem");
    expect(other).not.toContain("../");
  }
});

test("unknown placements are counted even when neither of the first two is unknown", () => {
  const branch = (location: string) => ({ ...row, placement: location });
  const result = markdown({ ...context, rows: [branch("App /north"), branch("App /south"), {
    ...row, status: "unknown", reason: "Pending routes", outcome: null,
  }] });
  expect(result).toContain("3 placements · 1 unknown");
  expect(result).toContain("App /north");
  expect(result).toContain("App /south");
  expect(result).toContain("Inspect Routing Context");
});

test("keeps the active negative and drops a long URL whole, including on an optional comparison", () => {
  const long = "/receipt/" + "a".repeat(165) + "?period=May";
  const failed = { ...row.outcome!, destination: null, address: null, href: long, reload: null, copied: destination,
    disposition: "no-match" };
  const rendered = navigationHover({ ...context, kind: "template", rows: [{
    ...row, status: "failure", failureCode: "AUR3401", outcome: failed,
  }] }, { ...site(), token: long }, { comparison: {
    target: "freeze-5ca34bb1f0", activeProfile: "2.0.0-rc.2", reason: "a different reading",
    installedVersion: row.installedVersion, installed: null, preview: null, withLegacyUrlSyntax: null,
    registration: null, owner: null, source: { kind: "source-span-address", path: filePath, label: literal, start, end: selection.end },
    slot: "primary", status: "changed", hoverLines: [],
    displayText: "", alternatives: [], assessment: { before: failed, after: { ...failed, href: null, disposition: "no-href" }, legacy: null },
  } });
  const result = (rendered.contents as { value: string }).value;
  expect(result).toContain("no match · `AUR3401` · Active: RC.2");
  expect(result).toContain("Copied link: `Shared`");
  expect(result).toContain("**Compare** · 2.0 preview → no href");
  expect(result).not.toContain("/receipt/");
  for (const line of result.split("\n")) expect(Array.from(line).length).toBeLessThanOrEqual(160);
});

test("hostile and oversized text cannot promote an address or displace a diagnostic", () => {
  const hostile = "`".repeat(90) + "\n[run](command:unwanted)";
  const repeated = { ...owner, component: hostile };
  const rendered = navigationHover({ ...context, kind: "template", rows: [{
    ...row, status: "failure", failureCode: "AUR3401", chain: [repeated, repeated, repeated], start: repeated,
    outcome: { ...row.outcome!, disposition: "no-match", destination: null },
  }] }, { ...site(), token: hostile }, {
    status: { kind: "diagnostic", code: "AUR3401", severity: "error", summary: "Cannot proceed" },
  });
  const result = (rendered.contents as { value: string }).value;
  expect(result).toContain("no match");
  expect(result.match(/AUR3401/g)).toHaveLength(1);
  expect(result).toContain("Cannot proceed");
  expect(result).toContain("Active: RC.2");
  expect(result).toContain("Inspect Routing Context");
  expect(result).not.toMatch(/command:|href|Address if accepted/u);
  expect(Array.from(result).length).toBeLessThanOrEqual(HOVER_CARD_MARKDOWN_LIMIT);
  expect(result.split("\n").length).toBeLessThanOrEqual(HOVER_CARD_LOGICAL_LINE_LIMIT);
});
