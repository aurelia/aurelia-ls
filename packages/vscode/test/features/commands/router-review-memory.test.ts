import { expect, test } from "vitest";
import {
  aureliaWorkspaceEditContentRevision as digest, type RouterMigrationDestination, type RouterMigrationEditOutcome,
  type RouterMigrationEditPlacement, type RouterMigrationProposal, type RouterMigrationSite,
} from "@aurelia-ls/language-server/protocol";
import type { AureliaLanguageClientSession } from "../../../out/client-core.js";
import { postimageRange, RouterReviewMemory } from "../../../out/features/commands/router-review-memory.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { createVscodeApi } from "../../helpers/vscode-stub.js";

const review = {
  projectKey: "board", projectRootUri: "file:///repo", activeProfile: "installed",
  target: "redesign-2595-a46dfd2565", targetRevision: "a46dfd25650105672933a1769d71f0c33fce3a5c",
} as const;
const uri = "file:///repo/src/app.html";
const oldText = 'href="reports"';
const newText = `href.bind="{ component: 'reports' }"`;
const start = { line: 1, character: 3 };
const template = (value: string) => `<!-- 🌿 -->\r\n<a ${value}>Recap</a>\r\n<a ${oldText}>Copy</a>`;
const counts = {
  sites: 1, rows: 1, template: 1, imperative: 0, guard: 0, changed: 1, unchanged: 0, notOurs: 0, unknown: 0, gap: 0,
  sitesByStatus: { changed: 1, unchanged: 0, notOurs: 0, unknown: 0, gap: 0 },
};

function site(value = oldText, line = 1): RouterMigrationSite {
  const result = {
    siteId: "old-site", rowId: "old-row", kind: "template" as const, operation: "href", text: value,
    source: { uri, documentVersion: 3, contentRevision: digest(template(value)), range: postimageRange({ ...start, line }, value) },
    owners: ["App"], placements: ["App /"], summary: "Check navigation", manualChecks: [], searchTerms: [],
    installedVersions: [], activeProfiles: [],
    differences: [], counts, matching: counts, omissions: [],
  };
  return result;
}

function destination(component: string): RouterMigrationDestination {
  return { component, id: null, match: "path", parameters: {}, viewport: null, declaration: null };
}

function outcome(href: string, previousHref: string): RouterMigrationEditOutcome {
  return {
    summary: "Check links", disposition: "planned", destination: destination("Archive"), href, address: "/archive",
    copied: null, saved: null, reload: null, previousHref: destination(previousHref), previousAddress: destination("Archive"),
  };
}

function placement(label: string): RouterMigrationEditPlacement {
  return {
    rowId: "old-row", owner: "App", placement: label, placementSource: null,
    before: outcome("/reports", "Archive"), after: null, legacy: null,
    editedBefore: outcome("/archive", "Archive"), editedAfter: outcome("/archive", "Report"),
    editedLegacy: outcome("/archive", "Archive"),
  };
}

function edit(placements = [placement("App /")]): RouterMigrationProposal {
  return {
    ...review, status: "proposed", uri, documentVersion: 3, reviewKey: "old-key", revision: "old-inventory",
    siteId: "old-site", proposalId: "old-proposal", planKey: "old-plan", source: site().source!, oldText, newText,
    reason: "Preserve activation", preserves: [], tradeoffs: [], manualChecks: [], placements, workspaceEdit: {},
  };
}

function harness() {
  const memory = new RouterReviewMemory(createVscodeApi().vscode as unknown as VscodeApi);
  const owner = { client: {} as AureliaLanguageClientSession["client"], incarnation: 2 };
  const recover = (...sites: RouterMigrationSite[]) => memory.recover(owner, review, sites);
  const apply = (proposal = edit()) => {
    memory.select(owner, review, site());
    memory.applied(owner, review, proposal, template(newText));
  };
  return { memory, owner, recover, apply };
}

test("re-finds only the exact authored operation on fresh evidence, not an adjacent identical spelling or old ids", () => {
  const { memory, owner, recover } = harness();
  expect(recover(site())).toEqual({ status: "none" });
  memory.select(owner, review, site());
  const refreshed = {
    ...site(), rowId: "new-row", siteId: "new-site", summary: "New outcome", omissions: ["searchTerms"],
    source: { ...site().source!, documentVersion: null },
  };
  expect(recover(site(oldText, 2))).toEqual({ status: "unmatched" });
  const recovered = recover(site(oldText, 2), refreshed);
  expect(recovered).toEqual({ status: "matched", site: refreshed });
  if (recovered.status === "matched") expect(recovered.site).toBe(refreshed);
  expect(recover(refreshed, site())).toEqual({ status: "unmatched" });
});

test("recovery verifies only possible positions without assuming that a position identifies the site", () => {
  const { memory, owner, recover } = harness();
  memory.select(owner, review, site());
  let texts = 0;
  const rows = Array.from({ length: 300 }, (_, line) => ({
    ...site(oldText, line), get text() { texts++; return oldText; },
  }));
  expect(recover(...rows)).toMatchObject({ status: "matched" });
  expect(texts).toBe(1);
  const other = { ...site(), source: { ...site().source!, uri: "file:///repo/src/other.html" } };
  expect(recover(other)).toEqual({ status: "unmatched" });
  expect(recover(...rows, site())).toEqual({ status: "unmatched" });
});

test("does not recover partial, off-project, unowned, moved or differently interpreted evidence", () => {
  const { memory, owner, recover } = harness();
  const source = site().source!;
  memory.select(owner, review, site());
  for (const candidate of [
    { ...site(), source: null },
    { ...site(), source: { ...source, range: null } },
    { ...site(), source: { ...source, workspaceDependency: true as const } },
    { ...site(), source: { ...source, uri: "file:///sibling/src/app.html" } },
    { ...site(), source: { ...source, uri: "file:///repo/src/desk.html" } },
    { ...site(), source: { ...source, contentRevision: digest(template(oldText) + " ") } },
    { ...site(), source: { ...source, contentRevision: digest(template(oldText).replaceAll("\r\n", "\n")) } },
    { ...site(), operation: "load" },
    { ...site(), kind: "imperative" as const },
    { ...site(), text: 'href="records"' },
    ...["text", "operation", "owner"].map(field => ({ ...site(), omissions: ["searchTerms", field] })),
  ]) expect(recover(candidate)).toEqual({ status: "unmatched" });
  memory.select(owner, review, { ...site(), omissions: ["text"] });
  expect(recover(site())).toEqual({ status: "unmatched" });
});

test("presentation limits do not erase authenticated URLs or make a partial source recoverable", () => {
  const { memory, owner, recover } = harness();
  memory.select(owner, review, { ...site(), omissions: ["placements", "manualChecks"] });
  memory.applied(owner, review, edit(), template(newText));
  expect(recover(site(newText)).status).toBe("matched");
  expect(memory.history(owner, review)).toHaveLength(2);
  memory.select(owner, review, { ...site(), omissions: ["text"] });
  memory.applied(owner, review, edit([placement("App /other")]), template(newText));
  expect(recover(site(newText)).status).toBe("unmatched");
  expect(memory.history(owner, review)).toHaveLength(4);
});

test("only a confirmed edit can bind the longer postimage, with original and replacement both available after Undo", () => {
  const { memory, owner, recover, apply } = harness();
  memory.select(owner, review, site());
  expect(recover(site(newText))).toEqual({ status: "unmatched" });
  expect(memory.history(owner, review)).toEqual([]);
  apply();
  const reopened = { ...site(newText), siteId: "fresh", source: { ...site(newText).source!, documentVersion: 1 } };
  expect(recover(reopened)).toEqual({ status: "matched", site: reopened });
  expect(recover({ ...reopened, source: { ...reopened.source, range: site().source!.range } })).toEqual({ status: "unmatched" });
  memory.select(owner, review, site(oldText, 2));
  memory.select(owner, review, reopened);
  expect(recover(site())).toEqual({ status: "matched", site: site() });
  memory.select(owner, review, site());
  expect(recover(reopened)).toEqual({ status: "matched", site: reopened });
});

test("a late result cannot move a newer selection; the previous Worker cannot revive history", () => {
  const { memory, owner, recover, apply } = harness();
  const second = site(oldText, 2);
  memory.select(owner, review, second);
  memory.applied(owner, review, edit(), template(newText));
  expect(recover(site(newText), second)).toEqual({ status: "matched", site: second });
  expect(memory.history(owner, review)).toEqual([]);
  apply();
  const next = { ...owner, incarnation: owner.incarnation + 1 };
  expect(memory.recover(next, review, [site()])).toEqual({ status: "none" });
  memory.select(next, review, second);
  apply();
  expect(memory.history(next, review)).toEqual([]);
  expect(memory.history(owner, review)).toEqual([]);
  expect(memory.recover(next, review, [second])).toEqual({ status: "matched", site: second });
});

test("scope includes the client, project root, project key, active profile, target and immutable revision", () => {
  const { memory, owner, apply } = harness();
  apply();
  for (const other of [
    { ...review, projectRootUri: "file:///sibling" }, { ...review, projectKey: "other" },
    { ...review, activeProfile: "master-af62886741" as const }, { ...review, target: "redesign-2595" as const },
    { ...review, targetRevision: "changed" },
  ]) {
    expect(memory.history(owner, other)).toEqual([]);
    expect(memory.recover(owner, other, [site()])).toEqual({ status: "none" });
  }
  const freshClient = harness().owner;
  expect(memory.recover(freshClient, review, [site()])).toEqual({ status: "none" });
  expect(memory.history(freshClient, review)).toEqual([]);
  expect(memory.history(owner, review)).toHaveLength(2);
  expect(memory.history(owner, review, site(newText))).toHaveLength(2);
  expect(memory.history(owner, review, site(oldText))).toHaveLength(2);
  expect(memory.history(owner, review, site(oldText, 2))).toEqual([]);
});

test("keeps historical href and written-address fates separate even after a later edit or Undo", () => {
  const { memory, owner, apply } = harness();
  const south = { ...placement("App /south"), editedLegacy: null };
  apply(edit([placement("App /north"), south]));
  const again = { ...review, revision: "another-revision" };
  const lines = memory.history(owner, again);
  expect(lines).toHaveLength(4);
  expect(lines[0]).toMatch(/At edit.*copied link "\/reports".*#2595: Report.*Legacy: Archive.*north.*retest/u);
  expect(lines[1]).toMatch(/written address "\/archive".*#2595: Archive.*Legacy: Archive.*north/u);
  expect(lines[2]).toMatch(/south/u);
  expect(lines[2]).toContain("Legacy: unresolved");
  expect(lines.join()).not.toContain("old-proposal");
  memory.select(owner, review, site());
  expect(memory.history(owner, review)).toEqual(lines);
});

test("bounds retained history, labels omissions and removes control characters from display", () => {
  const { memory, owner, apply } = harness();
  apply(edit(Array.from({ length: 20 }, (_, i) => placement(`Branch\n\u202e${i}`))));
  const lines = memory.history(owner, review);
  expect(lines).toHaveLength(33);
  expect(lines.at(-1)).toContain("omitted");
  expect(lines.join()).not.toMatch(/[\n\u202e]/u);
  for (let i = 0; i < 8; i++) memory.select(owner, { ...review, projectKey: "another-" + i }, site());
  expect(memory.history(owner, review)).toEqual([]);
});

test("postimage positioning uses UTF-16 columns and counts CRLF as one line break", () => {
  expect(postimageRange(start, "🌿")).toEqual({ start, end: { line: 1, character: 5 } });
  expect(postimageRange(start, "a\r\nb\rc\n🌿")).toEqual({ start, end: { line: 4, character: 2 } });
});
