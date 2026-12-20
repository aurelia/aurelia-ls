import { aureliaWorkspaceEditContentRevision as digest, type RouterMigrationSite } from "@aurelia-ls/language-server/protocol";
import type { CancellationToken, QuickPickItem } from "vscode";
import type { AureliaLanguageClientSession } from "../../client-core.js";
import type { VscodeApi } from "../../vscode-api.js";
import type { SiteIndex } from "./router-site-items.js";
import { location } from "./router-migration-items.js";
import { routerName } from "./router-target.js";

interface Check extends QuickPickItem { key?: string }

/** Only combine identical displayed cold-entry tests, not authored operations.
 * The complete SR line includes the URL role and all compared entry outcomes.
 * Unrecognized wording stays separate; this is never a route identity test. */
function groupChecks(sites: readonly RouterMigrationSite[]) {
  const entries = new Map<string, RouterMigrationSite[]>();
  const perSite = new Map<RouterMigrationSite, string[]>();
  for (const site of sites) {
    const local: string[] = [];
    for (const line of new Set(site.manualChecks)) {
      if (line.startsWith("Reopen old ") && line.includes(": active →")) {
        let sources = entries.get(line);
        if (!sources) entries.set(line, sources = []);
        sources.push(site);
      } else {
        local.push(line);
      }
    }
    if (site.omissions.includes("manualChecks")) local.push("Some checks are omitted. Inspect every placement.");
    if (local.length) perSite.set(site, local);
  }
  return { entries, perSite };
}

/** Marks are local working notes for an exact review, never a compatibility score.
 * Keep no source bodies or executable links. An edit or a new interpretation resets them. */
export class RouterChecks {
  readonly #marks = new WeakMap<object, { key: string; selected: Set<string> }>();

  forReview(vscode: VscodeApi, owner: AureliaLanguageClientSession, index: SiteIndex, history: readonly string[]) {
    const { first } = index;
    const key = digest(JSON.stringify([owner.incarnation, first.projectRootUri, first.reviewKey, first.target, history]));
    let marks = this.#marks.get(owner.client);
    if (marks?.key !== key) {
      marks = { key, selected: new Set<string>() };
      this.#marks.set(owner.client, marks);
    }
    const selected = marks.selected;
    const label = () => selected.size ? `${selected.size} marked · this review only` : "Published URLs and browser behavior";
    const show = async (token: CancellationToken, revalidate: () => Promise<boolean>, single?: RouterMigrationSite,
      siteHistory: readonly string[] = []) => {
      const items: Check[] = [];
      const section = (name: string, lines: readonly string[], id: string) => {
        if (!lines.length) return;
        if (id === "history" || id === "project") items.push({ label: name, kind: vscode.QuickPickItemKind.Separator });
        for (const line of lines) {
          const key = digest(JSON.stringify([id, line]));
          const split = line.lastIndexOf(": active →");
          const historical = line.indexOf(` · ${routerName(first.target)}:`);
          const cut = split > 0 ? split : historical > 0 ? historical : -1;
          items.push({
            key, picked: selected.has(key), label: cut < 0 ? line : line.slice(0, cut),
            description: cut >= 0 && id !== "history" ? name : undefined,
            detail: cut < 0 ? name : line.slice(cut).replace(/^(?:[: ]|·)+/u, ""),
          });
        }
      };
      section("Historical · retest now", single ? siteHistory : history, "history");
      const { entries, perSite } = groupChecks(single ? [single] : index.rows);
      const name = (site: RouterMigrationSite) => `${location(vscode, site.source)} · ${site.operation}`;
      if (entries.size) items.push({ label: "URL entry", kind: vscode.QuickPickItemKind.Separator });
      for (const [line, sites] of entries) {
        section(sites.length === 1 ? name(sites[0]!) : `${sites.length} sites · entry only`, [line], "entry");
      }
      if (perSite.size) items.push({ label: "Per site", kind: vscode.QuickPickItemKind.Separator });
      for (const [site, lines] of perSite) {
        section(name(site), lines, site.siteId);
      }
      section("App and deployment", [
        "Before editing, record the copied link and the address after clicking. A fresh review uses the current source.",
        ...first.manualChecks,
        "Click from each parent. Test guards and Back and Forward in the running app.",
        "Open published links and bookmarks with the deployed base and server redirects. Check reload separately.",
      ], "project");
      const checked = await vscode.window.showQuickPick(items, {
        title: `Manual Checks · ${single ? location(vscode, single.source) : first.projectKey} · ${first.targetRevision.slice(0, 10)}`,
        placeHolder: "↓ to list · Space to mark tests you ran · Enter to keep for this review only",
        canPickMany: true, matchOnDetail: true, matchOnDescription: true,
      }, token);
      if (checked && !token.isCancellationRequested && await revalidate()) {
        for (const item of items) if (item.key) selected.delete(item.key);
        for (const item of checked) if (item.key) selected.add(item.key);
        return true;
      }
      return false;
    };
    return { label, show };
  }
}
