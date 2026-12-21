import type { CancellationToken, QuickPickItem } from "vscode";
import { aureliaWorkspaceEditContentRevision, type RouterMigrationParams, type RouterProject } from "@aurelia-ls/language-server/protocol";
import type { ClientContext } from "../../core/context.js";
import type { LspFacade } from "../../core/lsp-facade.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { workspaceFolderContainsUri } from "../../workspace-activation.js";
import { openedReviewSourceMatches, type projectReviewSession } from "./project-review.js";
import { candidate, corrected, freeze } from "./router-target.js";

type Session = Pick<NonNullable<ReturnType<typeof projectReviewSession>>, "current" | "sameOrigin" | "read">;
type Group = Awaited<ReturnType<LspFacade["getRouterProjects"]>>[number];
type Target = RouterMigrationParams["target"];
type Item = QuickPickItem & (
  | { action: "pin"; pin: Target }
  | { action: "app"; app: RouterProject; group: Group }
  | { action: "guide" | "notice" | "separator" }
);
export type RouterApp = Pick<RouterProject, "projectRootUri" | "projectKey">;

const pins = [
  [candidate, "2.0 candidate · 5e3888dfe6", "Unreleased framework · compare router sites without changing the app"],
  [freeze, "2.0 preview · 5ca34bb1f0", "Earlier unreleased framework · compare router sites without changing the app"],
  [corrected, "Updated #2595 · a46dfd2565", "Historical router only · compare sites and review individual changes"],
  ["redesign-2595", "Original #2595 · 1f1641b78b", "Historical comparison only · no edits"],
] as const;

export async function chooseRouterProject(
  ctx: ClientContext, session: Session, token: CancellationToken, target: Target, current: RouterApp | undefined,
  showGuide?: () => Promise<boolean>,
) {
  const choice = await chooseProject(ctx, session, token, current, target, showGuide);
  return choice && { app: choice.app, target: choice.target ?? target };
}

/** Project discovery lists app candidates, not just apps with routers. Keep
 * navigation proposals out of the framework chooser, including on re-entry. */
export async function chooseFrameworkProject(
  ctx: ClientContext, session: Session, token: CancellationToken, current?: RouterApp,
) {
  const result = await chooseProject(ctx, session, token, current);
  return result?.app ?? null;
}

/** Discovery may start before there is an app document. Do not steal focus
 * back from a new editor while waiting for the list. */
export function discoveryOrigin(ctx: ClientContext, token: CancellationToken): Session {
  const original = ctx.vscode.window.activeTextEditor?.document;
  const version = original?.version;
  const current = () => !token.isCancellationRequested && !original?.isClosed
    && original === ctx.vscode.window.activeTextEditor?.document && original?.version === version;
  return { current, sameOrigin: current, read: request => request() };
}

async function chooseProject(
  ctx: ClientContext, session: Session, token: CancellationToken, current: RouterApp | undefined,
  target?: Target, showGuide?: () => Promise<boolean>,
) {
  const { vscode, lsp, languageClient } = ctx;
  const groups = await session.read(() => lsp.getRouterProjects(token));
  if (!session.current()) return null;

  const items: Item[] = [];
  const names = new Map<string, number>();
  for (const { projects } of groups) {
    for (const app of projects) names.set(app.projectKey, (names.get(app.projectKey) ?? 0) + 1);
  }
  if (current && target) {
    items.push({ action: "separator", kind: vscode.QuickPickItemKind.Separator, label: "Comparison only · active router unchanged" });
    for (const [pin, label, detail] of pins) {
      items.push({ action: "pin", label, detail, pin, description: pin === target ? "Current comparison" : "" });
    }
  }
  for (const group of groups) {
    items.push({ action: "separator", kind: vscode.QuickPickItemKind.Separator, label: group.workspace.name });
    if (group.failed || !group.projects.length) {
      items.push({ action: "notice", label: group.failed ? "Discovery unavailable" : "No apps found", description: group.workspace.name });
    }
    for (const app of group.projects) {
      const root = vscode.Uri.parse(app.projectRootUri, true);
      const isCurrent = current && app.projectKey === current.projectKey && app.projectRootUri === current.projectRootUri;
      const path = names.get(app.projectKey)! > 1 ? root.toString(true) : vscode.workspace.asRelativePath(root, true);
      items.push({
        action: "app", app, group, label: app.projectKey,
        description: [isCurrent && "Current app", group.workspace.name, path].filter(Boolean).join(" · "),
        detail: app.reason ?? (app.anchor ? "Review from " + vscode.workspace.asRelativePath(vscode.Uri.parse(app.anchor.uri), true)
          : "No uniquely owned file available"),
      });
    }
  }
  if (!current && showGuide) items.push({ action: "guide", label: "Open Guide", description: "Local Markdown guide" });
  const picked = await vscode.window.showQuickPick(items, {
    title: current && target ? "Choose App or Target" : "Choose the app to review",
    placeHolder: "Opening an app uses an owned document. A comparison does not change settings.",
    matchOnDescription: true, matchOnDetail: true,
  }, token);
  if (!picked || !session.current()) return null;
  if (picked.action === "guide") {
    await showGuide?.();
    return null;
  }
  if (picked.action === "pin") return current && target ? { target: picked.pin, app: current } : null;
  if (picked.action !== "app") return null;
  const { group, app } = picked;
  if (!app.anchor || app.reason) {
    await vscode.window.showInformationMessage(app.reason ?? "Open an app template or script to start this review.");
    return null;
  }
  if (current && current.projectKey === app.projectKey && current.projectRootUri === app.projectRootUri) return { target, app };
  const lost = async () => {
    if (session.sameOrigin()) await vscode.window.showInformationMessage("The chosen app changed. Choose the app again.");
    return null;
  };
  const source = app.anchor;
  const root = vscode.Uri.parse(app.projectRootUri, true);
  const uri = vscode.Uri.parse(source.uri, true);
  const owned = () => {
    const owner = languageClient.sessionForUri(uri);
    return session.current() && owner?.client === group.client && owner.incarnation === group.incarnation
      && owner.workspace.key === group.workspace.key && workspaceFolderContainsUri(owner.folder, root)
      && !source.workspaceDependency && !uri.query && !uri.fragment && !root.query && !root.fragment
      && workspaceFolderContainsUri({ uri: root }, uri);
  };
  if (!owned()) return lost();
  const catalog = await session.read(() => lsp.getRouterProjects(token, group.workspace.key));
  const present = catalog.length === 1 && catalog[0]!.projects.find(row => row.key === app.key);
  if (!owned() || !present || !app.scopeKey || present.scopeKey !== app.scopeKey
    || present.projectKey !== app.projectKey || present.projectRootUri !== app.projectRootUri
    || present.anchor?.uri !== source.uri || present.anchor.contentRevision !== source.contentRevision
    || present.anchor.documentVersion !== source.documentVersion) return lost();

  // Capture identity as well as version: close/reopen can reuse a version number.
  const open = vscode.workspace.textDocuments.find(file => sameDocumentUri(vscode, file.uri, uri));
  if ((source.documentVersion == null) !== (open == null)) return lost();
  const document = await vscode.workspace.openTextDocument(uri);
  const version = document.version;
  if (!owned() || document.isClosed || !sameDocumentUri(vscode, document.uri, uri)
    || (open ? open !== document || document.version !== source.documentVersion : document.isDirty)
    || !await openedReviewSourceMatches(vscode, source, document, !!open)) return lost();
  const content = aureliaWorkspaceEditContentRevision(document.getText());
  // Opening a closed model can change its version and authority. Reacquire the
  // project after that handoff, before moving focus to its destination.
  const after = await session.read(() => lsp.getRouterProjects(token, group.workspace.key));
  const confirmed = after.length === 1 && after[0]!.projects.find(candidate =>
    candidate.projectKey === app.projectKey && candidate.projectRootUri === app.projectRootUri);
  if (!owned() || !confirmed || confirmed.scopeKey !== app.scopeKey || confirmed.reason
    || document.isClosed || confirmed.anchor?.uri !== source.uri
    || document.version !== version || (!open && document.isDirty)
    || confirmed.anchor.documentVersion !== version || confirmed.anchor.contentRevision !== content
    || aureliaWorkspaceEditContentRevision(document.getText()) !== content) return lost();
  await vscode.window.showTextDocument(document, { preview: false });
  if (token.isCancellationRequested || vscode.window.activeTextEditor?.document !== document
    || languageClient.sessionForUri(uri)?.client !== group.client
    || languageClient.sessionForUri(uri)?.incarnation !== group.incarnation) return null;
  return { target, app };
}
