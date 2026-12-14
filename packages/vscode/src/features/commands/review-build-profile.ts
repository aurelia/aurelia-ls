import {
  aureliaWorkspaceEditContentRevision,
  type BuildProfileLocation,
  type BuildProfileReview,
} from "@aurelia-ls/language-server/protocol";
import type { CancellationToken, MessageItem } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";
import { sameDocumentUri } from "../../core/uri-identity.js";
import { projectReviewCommand } from "./project-review.js";

interface Destination extends MessageItem {
  readonly source: BuildProfileLocation;
}

const changed = "The active source or build configuration changed. Run Review Build Profile again.";
const unavailable = "Open an authored document in an active Aurelia project to review its build profile.";

export function createBuildReview(ctx: ClientContext, own: OwnContribution) {
  return projectReviewCommand(ctx, own, "Aurelia could not review the build profile. Check Aurelia Output and retry.",
    cancellation => reviewBuildProfile(ctx, cancellation.token));
}

/** The server owns provider selection and policy. The client owns unsaved state and navigation. */
async function reviewBuildProfile({ vscode, lsp, languageClient }: ClientContext, token: CancellationToken): Promise<boolean> {
  const notice = async (message: string) => {
    if (!token.isCancellationRequested) await vscode.window.showInformationMessage(message);
    return false;
  };
  const document = vscode.window.activeTextEditor?.document;
  if (document == null) return notice(unavailable);
  const session = languageClient.sessionForUri(document.uri);
  if (session == null) return notice(unavailable);
  const { client, incarnation } = session;
  const params = { uri: document.uri.toString(), documentVersion: document.version };
  const current = () => {
    const owner = languageClient.sessionForUri(document.uri);
    return !token.isCancellationRequested && vscode.window.activeTextEditor?.document === document && !document.isClosed
      && document.version === params.documentVersion
      && owner != null && owner.client === client && owner.incarnation === incarnation;
  };

  const review = await lsp.getBuildProfile(params, token);
  if (!current() || review?.status === "stale") return notice(changed);
  if (review?.status === "ambiguous") return notice("Several projects own this source. Open the intended project's Vite configuration instead.");
  if (review?.status === "unavailable") return notice("Aurelia could not determine the current build profile. Check Aurelia Output and retry.");
  if (review?.status !== "review") return notice(unavailable);

  const sources = new Map(review.profiles.flatMap(profile => [
    profile.config, profile.source, profile.providerImport, ...profile.diagnostics.map(diagnostic => diagnostic.source),
  ]).flatMap(source => source == null ? [] : [[source.uri, source] as const]));
  const configDocuments = () => vscode.workspace.textDocuments.filter(open =>
    [...sources.keys()].some(uri => sameDocumentUri(vscode, open.uri, uri)));
  const matches = () => configDocuments().every(open => [...sources.values()].every(source =>
    !sameDocumentUri(vscode, open.uri, source.uri)
      || (source.documentVersion == null ? !open.isDirty : source.documentVersion === open.version)
        && source.contentRevision === aureliaWorkspaceEditContentRevision(open.getText())));
  if (!matches()) return notice(changed);
  const config = review.profiles[0]?.config;
  const configLabel = config == null ? null : vscode.workspace.asRelativePath(vscode.Uri.parse(config.uri, true), true);
  const detail = [
    configLabel,
    configDocuments().some(open => open.isDirty) ? "Using unsaved configuration. Save it before running Vite." : null,
    ...review.profiles.map(describe),
    "Static review only. No configuration was executed, and no build or installation was verified.",
  ].filter(Boolean).join("\n\n");
  const buttons: Destination[] = [];
  for (const profile of review.profiles) {
    const source = profile.diagnostics.find(diagnostic => diagnostic.source != null)?.source ?? profile.source ?? profile.config;
    if (source == null || buttons.some(button =>
      button.source.uri === source.uri && JSON.stringify(button.source.range) === JSON.stringify(source.range))) continue;
    buttons.push({ title: profile.command === "build" ? "Open Build Setting" : "Open Serve Setting", source });
  }
  const selected = await vscode.window.showInformationMessage<Destination>(
    `Aurelia Build Profile · ${review.projectKey}`, { modal: true, detail }, ...buttons,
  );
  if (!selected) return true;
  if (!current() || !matches()) return notice(changed);
  const fresh = await lsp.getBuildProfile(params, token);
  if (!current() || !matches() || fresh?.status !== "review" || fresh.evidenceKey !== review.evidenceKey) {
    return notice(changed);
  }
  const { uri, range, contentRevision } = selected.source;
  const target = await vscode.workspace.openTextDocument(vscode.Uri.parse(uri, true));
  if (!current() || target.isClosed || aureliaWorkspaceEditContentRevision(target.getText()) !== contentRevision) {
    return notice(changed);
  }
  await vscode.window.showTextDocument(target, {
    preview: true,
    ...(range == null ? {} : { selection: new vscode.Range(
      new vscode.Position(range.start.line, range.start.character),
      new vscode.Position(range.end.line, range.end.character),
    ) }),
  });
  return true;
}

function describe(profile: BuildProfileReview): string {
  const options = profile.options;
  const heading = `vite ${profile.command}: ${profile.status.toUpperCase()}`;
  const settings = options == null ? [] : [
    options.conventions == null ? null : `conventions ${options.conventions ? "on" : "off"}`,
    options.frameworkLinks ? "framework linking requested" : null,
  ];
  return [
    [heading, profile.providerModule].filter(Boolean).join(" · "),
    settings.filter(Boolean).join(" · "),
    profile.summary,
    ...(options?.runtimeTemplateCount && options.runtimeTemplates ? [
      `Runtime template selections (${options.runtimeTemplates.length} of ${options.runtimeTemplateCount}): ${options.runtimeTemplates.join(", ")}`,
    ] : []),
    ...profile.diagnostics.map(row => `${row.code}: ${row.message}`),
  ].filter(Boolean).join("\n");
}
