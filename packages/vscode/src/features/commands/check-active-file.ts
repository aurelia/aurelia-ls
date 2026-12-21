import { isDeepStrictEqual } from "node:util";
import type { ActiveFileCheckConfiguration, ActiveFileCheckResponse, SourceOwnershipOwner } from "@aurelia-ls/language-server/protocol";
import { DiagnosticSeverity } from "vscode-languageserver-protocol";
import type { QuickPickItem, TextDocument } from "vscode";
import { AureliaSemanticSessionState } from "../../client-core.js";
import { SCRIPT_LANGUAGE_IDS, TEMPLATE_LANGUAGE_IDS } from "../../client-languages.js";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { unsynchronizedReviewInput } from "../project-inputs.js";
import { pickReview, projectLabel } from "./review-picker.js";
import { projectReviewCommand, projectReviewSession } from "./project-review.js";

interface Choice extends QuickPickItem {
  readonly finding?: number;
  readonly action?: "configuration" | "owners";
}

const unavailable = "Aurelia could not check this file. See Aurelia LS (Client) in Output and try again.";
const stale = "Inputs changed. Check the file again before using this result.";
const line = (value: string) => value.replace(/\s+/gu, " ").trim();

function outcome(result: ActiveFileCheckResponse) {
  if (result.status === "ambiguous") return "Multiple projects own this file";
  if (result.status === "unowned") return "No Aurelia project owns this file";
  if (result.status === "stale") return "Inputs changed";
  if (result.status !== "checked") return "Check unavailable";
  const { templateScope: scope } = result;
  if (scope.representation === "unrepresented") return "No template matched this file";
  if (scope.representation === "unknown") {
    return scope.request === "other-file" ? "Script checked · no inline template confirmed" : "Template analysis not established";
  }
  const reach = !scope.appResources && scope.authoringResources ? "Authoring only"
    : scope.request === "other-file" ? "Script and inline template included" : "Included in app template analysis";
  return scope.sharedFiles ? reach + " · shared" : reach;
}

function limit(result: ActiveFileCheckResponse) {
  switch (result.status) {
    case "ambiguous": return "No single project selected. Compare the project roots and file roles.";
    case "unowned": return result.configuration?.excludedRoot
      ? `Not checked · Excluded by aurelia.project.json: ${line(result.configuration.excludedRoot)}`
      : "Not checked. Check project roots and exclusions in aurelia.project.json.";
    case "unavailable": return unavailable;
    case "stale": return stale;
    case "checked": {
      const { templateScope: scope } = result;
      if (result.limits.length) return result.limits.join(" ");
      if (scope.discoveryTruncated) return "Source discovery stopped early.";
      if (scope.request === "template-file" && scope.representation !== "represented") {
        return "Check the component's template import, naming and registration.";
      }
      if (!scope.appResources && scope.authoringResources) return "Check where the app registers this component.";
      return "";
    }
  }
}

function excerpt(document: TextDocument, index: number, column: number) {
  const text = document.lineAt(index).text;
  const first = Math.max(0, column - 18);
  const last = Math.min(text.length, column + 40);
  return (first ? "…" : "") + text.slice(first, last).trim() + (last < text.length ? "…" : "");
}

function severity(value?: DiagnosticSeverity) {
  switch (value) {
    case DiagnosticSeverity.Error: return "Error";
    case DiagnosticSeverity.Warning: return "Warning";
    case DiagnosticSeverity.Information: return "Information";
    case DiagnosticSeverity.Hint: return "Hint";
  }
}

function ownerLabel(ctx: ClientContext, owner: SourceOwnershipOwner) {
  const root = projectLabel(ctx, owner);
  const role = owner.role.replaceAll("-", " ");
  return [root, line(owner.projectPath), root === owner.projectKey ? null : line(owner.projectKey), role]
    .filter(Boolean).join(" · ");
}

function settingNotice(config: ActiveFileCheckConfiguration) {
  if (config.applicationState === "rejected") return "Configuration rejected · defaults in use";
  if (config.unappliedSourceScope) return "Some source settings were not applied";
  if (config.applicationState === "partial") return "Configuration partly applied";
  return config.diagnosticCount ? "Check configuration warnings" : "Check the configured exclusions";
}

function choices(ctx: ClientContext, document: TextDocument, result: ActiveFileCheckResponse, inputs: string) {
  const { vscode } = ctx;
  const file = vscode.workspace.asRelativePath(document.uri, true);
  const scope = result.status === "checked" ? ownerLabel(ctx, result.owner) : file;
  const label = (count: number) => `${count} finding${count === 1 ? "" : "s"} in this check`;
  const detail = result.status === "checked"
    ? [result.count === 0 && result.templateScope.representation === "unrepresented"
        ? "No template checked" : label(result.count), inputs].join(" · ")
    : result.status === "ambiguous" ? `Not checked · ${result.owners.length} possible projects` : limit(result);
  const items: Choice[] = [{ label: "Recheck", description: scope, detail, alwaysShow: true }];
  const title: string[] = [];
  if (result.status === "ambiguous") {
    items.push({ action: "owners", label: "Show owning projects",
      detail: result.owners.map(owner => projectLabel(ctx, owner)).join(" · ") });
  }
  const config = "configuration" in result ? result.configuration : undefined;
  if (config?.diagnosticCount) title.push(config.applicationState === "rejected" ? "Config rejected" : "Check settings");
  if (config?.source) {
    // An unsaved exclusion can remove the owner altogether. There is then no checked-file
    // count beside which to show the usual dirty peer notice.
    const source = config.source;
    const draft = vscode.workspace.textDocuments.some(open => open.isDirty && !open.isClosed
      && open.version === source.documentVersion && sameDocumentUri(vscode, open.uri, source.uri));
    items.push({ action: "configuration", label: "Open aurelia.project.json", alwaysShow: true,
      description: projectLabel(ctx, config) + (draft ? " · unsaved settings" : ""), detail: settingNotice(config) });
  }
  if (result.status === "checked") {
    if (result.templateScope.representation === "partial" || result.templateScope.discoveryTruncated || result.limits.length) {
      title.push("Limited");
    }
    if (result.count > result.findings.length) title.push(`${result.findings.length} of ${result.count} shown`);
    for (const [finding, row] of result.findings.entries()) {
      const { line: index, character } = row.range.start;
      const message = line(typeof row.message === "string" ? row.message : row.message.value);
      items.push({
        finding, label: `${index + 1}:${character + 1} · ${message}`,
        detail: [severity(row.severity), row.code, excerpt(document, index, character)].filter(Boolean).join(" · "),
      });
    }
  }
  const name = Array.from(file.split(/[\\/]/u).at(-1) ?? file);
  title.push(name.length > 26 ? "…" + name.slice(-25).join("") : name.join(""), outcome(result));
  // Recheck, configuration and owner choices aren't diagnostic rows.
  const placeholder = config && !config.source ? `${settingNotice(config)} · aurelia.project.json`
    : result.status === "checked" ? limit(result) || (
      result.findings.length ? "Select a finding to go to its source"
        : config ? settingNotice(config) : "Editor analysis · separate from Problems and builds")
    : result.status === "ambiguous" ? limit(result) : "";
  return { title: title.join(" · "), placeholder, items };
}

export function createActiveFileCheck(ctx: ClientContext, own: OwnContribution) {
  return projectReviewCommand(ctx, own, unavailable, async cancellation => {
    const { vscode, lsp } = ctx;
    const { token } = cancellation;
    const document = vscode.window.activeTextEditor?.document;
    if (!document || document.uri.scheme !== "file" ||
      !(TEMPLATE_LANGUAGE_IDS.has(document.languageId) || SCRIPT_LANGUAGE_IDS.has(document.languageId))) {
      await vscode.window.showInformationMessage("Open a workspace template or script to check it with Aurelia.");
      return false;
    }
    while (!token.isCancellationRequested && vscode.window.activeTextEditor?.document === document) {
      const session = projectReviewSession(ctx, cancellation, "Checking this file with Aurelia");
      if (!session) {
        const state = ctx.languageClient.semanticSessionStateForUri(document.uri);
        const reason = state === AureliaSemanticSessionState.Transitioning ? "The Aurelia service is changing. Try again once it starts."
          : state === AureliaSemanticSessionState.Unavailable ? "The Aurelia service is unavailable for this file."
          : "No active Aurelia service for this file. Check the workspace folder and aurelia.activationMode.";
        const output = "Open Aurelia Output";
        const picked = await vscode.window.showInformationMessage(reason, output);
        if (picked === output && !token.isCancellationRequested && vscode.window.activeTextEditor?.document === document) {
          ctx.logger.show(true);
        }
        return false;
      }
      const { params } = session;
      const hidden = () => unsynchronizedReviewInput(ctx, params.uri);
      const blocked = hidden();
      if (blocked) {
        await vscode.window.showInformationMessage(blocked);
        return false;
      }
      const watch = session.watchProject();
      try {
        const ready = () => session.current() && !watch.revision && !hidden();
        const read = async (): Promise<ActiveFileCheckResponse> => {
          if (!ready()) return { status: "stale" };
          const value = await session.read(() => lsp.checkActiveFile(params, token));
          if (!ready()) return { status: "stale" };
          if (!value) return { status: "unavailable" };
          if ("uri" in value && (!sameDocumentUri(vscode, value.uri, document.uri)
            || value.documentVersion !== document.version)) return { status: "stale" };
          return value;
        };
        const result = await read();
        if (!session.sameOrigin()) return false;
        const client = ctx.languageClient.sessionForUri(params.uri)?.client;
        const peers = vscode.workspace.textDocuments.filter(d => d !== document && d.isDirty && !d.isClosed
          && ctx.languageClient.sessionForUri(d.uri)?.client === client).length;
        const inputs = [
          peers && `${peers} other unsaved file${peers === 1 ? "" : "s"} in workspace`,
          document.isDirty ? "unsaved tab" : "saved tab", `editor v${document.version}`,
        ].filter(Boolean).join(" · ");
        const selection = await pickReview(ctx, document, token, watch,
          choices(ctx, document, result, inputs), choices(ctx, document, { status: "stale" }, inputs));
        if (!selection || !session.sameOrigin()) return false;
        if (selection.action) {
          const fresh = await read();
          if (ready() && isDeepStrictEqual(fresh, result)) {
            if (selection.action === "owners" && result.status === "ambiguous") {
              await vscode.window.showInformationMessage("Multiple projects own this file", {
                modal: true, detail: result.owners.map(owner => ownerLabel(ctx, owner)).join("\n"),
              });
              return true;
            }
            const config = "configuration" in result ? result.configuration : undefined;
            if (selection.action === "configuration" && config?.source) {
              const guard = session.guard({ projectRootUri: config.rootUri, documentVersion: params.documentVersion }, [config.source]);
              if (await guard?.navigate(config.source, watch)) return true;
            }
          }
          if (session.sameOrigin()) await vscode.window.showInformationMessage(stale);
          return false;
        }
        if (selection.finding == null) continue;
        const row = result.status === "checked" && result.findings[selection.finding];
        const fresh = await read();
        if (result.status !== "checked" || !row || !ready() || fresh.status !== "checked"
          || !result.evidenceKey || fresh.evidenceKey !== result.evidenceKey
          || !isDeepStrictEqual(row, fresh.findings[selection.finding])) {
          if (session.sameOrigin()) await vscode.window.showInformationMessage(stale);
          return false;
        }
        const { start, end } = row.range;
        const editor = vscode.window.activeTextEditor;
        if (editor?.document !== document) return false;
        editor.selection = new vscode.Selection(start.line, start.character, end.line, end.character);
        editor.revealRange(editor.selection);
        return true;
      } finally {
        watch.dispose();
      }
    }
    return false;
  });
}
