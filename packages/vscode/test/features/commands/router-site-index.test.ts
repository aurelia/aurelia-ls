import type { CancellationToken, QuickPickItem } from "vscode";
import type { RouterMigrationSite, RouterMigrationSiteReview } from "@aurelia-ls/language-server/protocol";
import { expect, test, vi } from "vitest";
import type { AureliaLanguageClientSession } from "../../../out/client-core.js";
import type { VscodeApi } from "../../../out/vscode-api.js";
import { RouterChecks } from "../../../out/features/commands/router-checks.js";
import { searchItems } from "../../../out/features/commands/router-pick.js";
import { projectItems, siteItems } from "../../../out/features/commands/router-site-items.js";
import { createVscodeApi } from "../../helpers/vscode-stub.js";

const summary = "Archive → Report · id → path";
const href = "Reopen old href /reports: active → Archive; #2595 → Report; with LegacyUrlSyntax → Archive.";
const written = href.replace("href", "written URL");
const other = href.replace("#2595 → Report", "#2595 → Unknown");
const local = "Exercise this guard at runtime.";
const statuses = { changed: 1, unchanged: 0, notOurs: 0, gap: 0, unknown: 0 };
const counts = {
  sites: 1, rows: 1, template: 1, imperative: 0, guard: 0,
  ...statuses, sitesByStatus: statuses,
};
function site(index: number, manualChecks = [href, written]): RouterMigrationSite {
  return {
    kind: "template", operation: "load", text: 'load="reports"', rowId: "row" + index, siteId: "site" + index,
    summary, owners: ["App"], placements: ["App /"], installedVersions: ["2.0.0-rc.2"], activeProfiles: ["2.0.0-rc.2"],
    counts, matching: counts, differences: ["destination"], omissions: [],
    searchTerms: ["Archive", "other-mount", "/secondary/url"], manualChecks,
    source: {
      uri: "file:///repo/app.html", documentVersion: 1, contentRevision: "same",
      range: { start: { line: index, character: 2 }, end: { line: index, character: 16 } },
    },
  };
}

function fixture() {
  const { vscode } = createVscodeApi();
  const api = vscode as unknown as VscodeApi;
  const token = new vscode.CancellationTokenSource().token as unknown as CancellationToken;
  const owner = { client: {}, incarnation: 1 } as AureliaLanguageClientSession;
  const first = {
    projectRootUri: "file:///repo", projectKey: "app", reviewKey: "verified", target: "redesign-2595-a46dfd2565",
    targetRevision: "a46dfd2565", manualChecks: [], activeProfile: "installed", selected: counts, totals: counts,
  } as unknown as RouterMigrationSiteReview;
  const pick = vi.fn<(items: readonly QuickPickItem[]) => readonly QuickPickItem[] | undefined>();
  Object.assign(vscode.window, { showQuickPick: pick });
  Object.assign(vscode.workspace, { asRelativePath: () => "app.html" });
  return { api, token, owner, first, pick };
}

test("300 identical links share cold-entry checks without merging site obligations, roles or different outcomes", async () => {
  const { api, token, owner, first, pick } = fixture();
  const rows = Array.from({ length: 300 }, (_, i) => site(i));
  rows[0] = site(0, [href, written, other, local]);
  rows[1] = site(1, [href, written, local]);
  const checks = new RouterChecks().forReview(api, owner, { first, rows }, []);
  const single = (items: readonly QuickPickItem[]) => items.filter(item => item.label === "Reopen old href /reports");
  pick.mockImplementationOnce(items => [single(items)[0]!]);
  await checks.show(token, async () => true);
  const items = pick.mock.calls[0]![0];
  expect(items.some(item => item.label.startsWith("Before editing, record the copied link")
    && item.label.includes("current source"))).toBe(true);
  expect(single(items).map(item => item.description)).toEqual(["300 sites · entry only", "app.html:1:3 · load"]);
  expect(items.filter(item => item.label === "Reopen old written URL /reports")).toHaveLength(1);
  expect(items.filter(item => item.label === local)).toHaveLength(2);
  expect(checks.label()).toContain("1 marked");

  // A single-site view shows the same URL test but keeps its local action independent.
  pick.mockImplementationOnce(() => []);
  await checks.show(token, async () => false, rows[1]);
  const again = pick.mock.calls[1]![0];
  expect(single(again)[0]?.picked).toBe(true);
  expect(again.find(item => item.label === local)?.picked).toBe(false);
  expect(checks.label()).toContain("1 marked");
});

test("hidden terms only surface when searched, while omitted scope remains explicitly limited", () => {
  const { api, first } = fixture();
  const original = { ...site(1), omissions: ["searchTerms", "placements"] };
  const rows = [original];
  const model = projectItems(api, { first, rows }, {}, false, "checks", null, rows);
  const atRest = model.items.find(row => row.site)!;
  expect(atRest.detail).toContain(summary);
  expect(atRest.detail).toContain("Limited evidence");
  expect(atRest.detail).not.toContain("other-mount");
  expect(model.items[0]?.detail).toContain("limited search");
  expect(searchItems(model.items, "")).toBe(model.items);
  expect(searchItems(model.items, "App.html").find(row => row.site)).toBe(atRest);
  const hidden = searchItems(model.items, "secondary").find(row => row.site)!;
  expect(hidden.detail).toContain("/secondary/url");
  expect(hidden.site).toBe(original);
  expect(hidden.detail).not.toContain("other-mount");
  expect(siteItems(api, first, original, [], false).find(item => item.action === "coverage")?.description).toContain("placements");
});
