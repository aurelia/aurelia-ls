import type { AnalysisLimitationItem, AnalysisLimitationSourceTarget } from "@aurelia-ls/language-server/protocol";
import path from "node:path";
import type { ClientLogger } from "../../log.js";
import type { VscodeApi } from "../../vscode-api.js";
import { workspaceFolderContainsUri } from "../../workspace-activation.js";

export interface AnalysisLimitationReviewEntry {
  readonly workspaceKey: string;
  readonly workspaceUri: string;
  readonly projectKey: string;
  /** The Explorer's visible owner label, including collisions with projects that have no review rows. */
  readonly projectLabel: string;
  readonly fingerprint: string;
  readonly row: AnalysisLimitationItem;
}

interface ReviewQuickPickItem {
  readonly itemKind: "finding" | "configuration";
  readonly label: string;
  readonly description: string;
  readonly detail: string;
  readonly entry: AnalysisLimitationReviewEntry;
}

export type AnalysisLimitationReprove = (
  entry: AnalysisLimitationReviewEntry,
) => Promise<readonly AnalysisLimitationReviewEntry[]>;

/** Labels are for choosing, never for resolving a destination. */
export async function reviewAnalysisLimitations(
  vscode: VscodeApi,
  logger: Pick<ClientLogger, "warn">,
  entries: readonly AnalysisLimitationReviewEntry[],
  reprove: AnalysisLimitationReprove,
): Promise<boolean> {
  if (entries.length === 0) {
    await vscode.window.showInformationMessage(
      "No current Aurelia analysis limitations are available to review.",
    );
    return false;
  }

  const items: ReviewQuickPickItem[] = entries.map((entry) => ({
    itemKind: "finding",
    label: `${entry.projectLabel} · ${locationLabel(vscode, entry, entry.row.source)}`,
    description: entry.row.title,
    detail: `${policyLabel(entry.row)} · ${entry.row.explanation} ${entry.row.action}`,
    entry,
  }));
  for (const { entry, source } of distinctConfigurationSources(entries)) {
    items.push({
      itemKind: "configuration",
      label: `Open Configuration · ${entry.projectLabel}`,
      description: `${entry.row.effectivePolicy.disposition} · ${locationLabel(vscode, entry, source)}`,
      detail: entry.row.title,
      entry,
    });
  }

  const selected = await vscode.window.showQuickPick<ReviewQuickPickItem>(items, {
    title: "Aurelia Analysis Limitations",
    placeHolder: "Editor findings for the default apps shown in Aurelia Resources",
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (selected == null) return false;
  const current = await reproveSelection(vscode, logger, selected.entry, reprove);
  if (current == null) return false;
  if (selected.itemKind === "configuration") {
    return openExactSource(vscode, logger, current.row.effectivePolicy.source, "configuration");
  }
  return openExactSource(vscode, logger, current.row.source, "finding");
}

function policyLabel({ effectivePolicy }: AnalysisLimitationItem): string {
  const origin = effectivePolicy.authority === "default" ? "default" : "aurelia.project.json";
  return `${effectivePolicy.disposition} (${origin})`;
}

function locationLabel(
  vscode: VscodeApi,
  entry: AnalysisLimitationReviewEntry,
  source: AnalysisLimitationSourceTarget,
): string {
  if (source.state !== "available") return "Source unavailable";
  // An enabled nested folder may not be the workspace session that supplied this project.
  const root = vscode.Uri.parse(entry.workspaceUri, true);
  const uri = vscode.Uri.parse(source.location.uri, true);
  const file = workspaceFolderContainsUri({ uri: root }, uri)
    ? path.relative(root.fsPath, uri.fsPath).split(path.sep).join("/")
    : path.posix.basename(uri.path);
  const { line, character } = source.location.range.start;
  return `${file}:${line + 1}:${character + 1}`;
}

function distinctConfigurationSources(
  entries: readonly AnalysisLimitationReviewEntry[],
): readonly {
  readonly entry: AnalysisLimitationReviewEntry;
  readonly source: Extract<AnalysisLimitationSourceTarget, { readonly state: "available" }>;
}[] {
  const sources = new Map<string, {
    readonly entry: AnalysisLimitationReviewEntry;
    readonly source: Extract<AnalysisLimitationSourceTarget, { readonly state: "available" }>;
  }>();
  for (const entry of entries) {
    const { row } = entry;
    const source = row.effectivePolicy.source;
    if (source.state !== "available") continue;
    sources.set(sourceIdentity(source), { entry, source });
  }
  return [...sources.values()];
}

async function reproveSelection(
  vscode: VscodeApi,
  logger: Pick<ClientLogger, "warn">,
  selected: AnalysisLimitationReviewEntry,
  reprove: AnalysisLimitationReprove,
): Promise<AnalysisLimitationReviewEntry | null> {
  try {
    const fresh = (await reprove(selected)).filter((entry) =>
      entry.workspaceKey === selected.workspaceKey
      && entry.projectKey === selected.projectKey
      && entry.row.findingKey === selected.row.findingKey
    );
    if (fresh.length === 1) return fresh[0]!;
  } catch (error) {
    logger.warn("analysisLimitations.reprove.failed", {
      message: error instanceof Error ? error.message : String(error),
    });
  }
  await vscode.window.showInformationMessage(
    `Could not confirm this limitation for ${selected.projectLabel}. Check the project in Aurelia Resources.`,
  );
  return null;
}

function sourceIdentity(source: Extract<AnalysisLimitationSourceTarget, { readonly state: "available" }>): string {
  const { range, uri } = source.location;
  return `${uri}\u0000${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}`;
}

async function openExactSource(
  vscode: VscodeApi,
  logger: Pick<ClientLogger, "warn">,
  source: AnalysisLimitationSourceTarget,
  role: "configuration" | "finding",
): Promise<boolean> {
  if (source.state !== "available") {
    await vscode.window.showInformationMessage(
      role === "finding"
        ? "The exact source location for this analysis limitation is not currently available."
        : "The exact Aurelia project configuration location is not currently available.",
    );
    return false;
  }
  try {
    const uri = vscode.Uri.parse(source.location.uri, true);
    const document = await vscode.workspace.openTextDocument(uri);
    const range = source.location.range;
    await vscode.window.showTextDocument(document, {
      preview: true,
      selection: new vscode.Range(
        new vscode.Position(range.start.line, range.start.character),
        new vscode.Position(range.end.line, range.end.character),
      ),
    });
    return true;
  } catch (error) {
    logger.warn("analysisLimitations.navigation.failed", {
      role,
      message: error instanceof Error ? error.message : String(error),
    });
    await vscode.window.showInformationMessage(
      "The exact Aurelia analysis source could not be opened. See Aurelia Output for details.",
    );
    return false;
  }
}
