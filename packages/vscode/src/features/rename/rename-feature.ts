import type { CancellationToken, Position, RenameProvider, TextDocument } from "vscode";
import type { ProtocolWorkspaceEdit, RenamePreparation } from "@aurelia-ls/language-server/protocol";
import type { ClientFeature } from "../../core/feature.js";
import type { ClientContext } from "../../core/context.js";
import type { RenameFromTsResponse } from "../../types.js";
import { assertWorkspaceEditTransactionCurrent } from "../../workspace-edit-versions.js";
import { assertRenamePlan, nativeRenameBoundary } from "./native-rename.js";
import { AureliaSemanticSessionState } from "../../client-core.js";
import { projectInputScope, requireSynchronizedInputs } from "../project-inputs.js";
import { SCRIPT_LANGUAGE_IDS, TEMPLATE_LANGUAGE_IDS } from "../../client-languages.js";
import { coordinateNativeTypeScriptRename } from "./typescript-native.js";

export const renameLanguages = [...SCRIPT_LANGUAGE_IDS, ...TEMPLATE_LANGUAGE_IDS];

/**
 * VS Code snapshots provider handles before showing the rename input. A LanguageClient-owned
 * registration can disappear between prepare and submit, inviting a later provider to edit
 * only the tags. The extension keeps one native provider; the selected session still owns
 * every semantic answer. Never re-enter vscode.executeDocumentRenameProvider to delegate.
 */
export const RenameFeature: ClientFeature = {
  id: "rename.tsPropagate",
  activate: (ctx, own) => {
    own(ctx.vscode.languages.registerRenameProvider(renameLanguages, createRenameProvider(ctx)));
    coordinateNativeTypeScriptRename(ctx, own, (document, position) => prepareScript(ctx, document, position));
  },
};

export function createRenameProvider(ctx: ClientContext): RenameProvider {
  const { vscode, languageClient, lsp } = ctx;
  const boundary = nativeRenameBoundary(vscode);
  const ownerFor = (document: TextDocument) => {
    if (!renameLanguages.includes(document.languageId)) return undefined;
    const state = languageClient.semanticSessionStateForUri(document.uri);
    if (state === AureliaSemanticSessionState.Unowned || state === AureliaSemanticSessionState.Unavailable) return undefined;
    if (state === AureliaSemanticSessionState.Transitioning) {
      throw new Error("Aurelia rename is temporarily unavailable while workspace ownership reconciles; retry the rename.");
    }
    return languageClient.sessionForUri(document.uri);
  };

  return {
    prepareRename: (document, position, token) => {
      const language = document.languageId;
      const owner = languageClient.sessionForUri(document.uri);
      // F2 can be abandoned without a submit callback. Keep the claim, not a retired client.
      const client = owner && new WeakRef(owner.client);
      const incarnation = owner?.incarnation;
      const current = () => {
        const session = languageClient.sessionForUri(document.uri);
        return document.languageId === language && session != null && session.client === client?.deref()
          && session.incarnation === incarnation;
      };
      return boundary.prepare(document, position, token, current, async () => {
        if (token?.isCancellationRequested || !ownerFor(document)) return undefined;
        const prepared = SCRIPT_LANGUAGE_IDS.has(document.languageId)
          ? await prepareScript(ctx, document, position, token)
          : await lsp.prepareTemplateRename(document.uri.toString(), position, token);
        if (!current()) throw new Error("The Aurelia workspace session changed; retry the rename.");
        if (!prepared) return undefined;
        requireSynchronizedInputs(ctx, document.uri.toString());
        const { start, end } = prepared.range;
        return {
          range: new vscode.Range(new vscode.Position(start.line, start.character), new vscode.Position(end.line, end.character)),
          placeholder: prepared.placeholder,
          selectionKey: prepared.selectionKey,
        };
      });
    },
    provideRenameEdits: (document, position, newName, token) =>
      // Enter the boundary even when the owner has disappeared. Only an unclaimed request may fall through.
      boundary.edits(document, position, newName, token, async selectionKey => {
        const session = ownerFor(document);
        if (!session) return undefined;
        const inputs = projectInputScope(ctx, document, session);
        const assertSessionCurrent = () => {
          if (!inputs.sameSession(document.uri)) {
            throw new Error("Aurelia cross-domain rename was blocked because the workspace session changed; retry the rename.");
          }
          requireSynchronizedInputs(ctx, document.uri.toString());
        };
        const uri = document.uri.toString();
        const version = document.version;
        const script = SCRIPT_LANGUAGE_IDS.has(document.languageId);
        // VS Code can restart at the first provider if a later HTML provider doesn't offer
        // preparation. A plain tag returned null from prepare; a direct rename request would
        // instead receive RequestFailed and incorrectly consume the built-in HTML operation.
        if (!script && selectionKey == null) {
          const prepared = await lsp.prepareTemplateRename(uri, position, token);
          if (token?.isCancellationRequested) return undefined;
          if (!prepared) return undefined;
          assertSessionCurrent();
          selectionKey = prepared.selectionKey;
        }
        const read = script
          ? () => scriptEdit(ctx, uri, version, position, newName, token)
          : () => lsp.renameTemplate(uri, position, newName, token);

        assertSessionCurrent();
        const plan = await read();
        if (token?.isCancellationRequested) return undefined;
        assertSessionCurrent();
        if (!plan) return undefined;
        // An unedited dependency can move and close before the final open-set check.
        // Observe through conversion, semantic replay and disk/physical alias validation.
        const watch = inputs.watch({
          token, editTargets: plan.aureliaWorkspaceEditTransaction?.documents.map(row => row.uri) ?? [],
        });
        try {
          const edit = await lsp.convertWorkspaceEdit(session, plan, token);
          if (token?.isCancellationRequested) return undefined;
          assertSessionCurrent();
          if (!edit) throw new Error("Aurelia rename returned no convertible workspace edit.");

          const fresh = await read();
          if (token?.isCancellationRequested) return undefined;
          assertSessionCurrent();
          assertRenamePlan(selectionKey, plan, fresh);
          // Keep the specific transaction refusal ahead of the broader session input check.
          await assertWorkspaceEditTransactionCurrent(vscode, plan, "Aurelia rename was blocked because target documents changed", edit);
          assertSessionCurrent();
          if (!watch.editInputsCurrent()) {
            throw new Error("The project inputs or workspace changed while checking the rename. Retry the rename.");
          }
          ctx.logger.debug(`[Rename] validated atomic transaction for ${edit.entries().length} files`);
          return edit;
        } finally {
          watch.dispose();
        }
      }),
  };
}

async function prepareScript(
  ctx: ClientContext, document: TextDocument, position: Position, token?: CancellationToken,
): Promise<RenamePreparation | undefined> {
  const result = await ctx.lsp.renameFromTs(document.uri.toString(), position, undefined, token, document.version);
  if (result.status === "blocked" || result.status === "refused") throw scriptRenameFailure(result);
  assertNoUnresolvedCandidates(result);
  // An invisible template can supply the first use of a member. Do not hand
  // that selection to TS before the user has typed the replacement.
  if (result.status !== "not-applicable" || result.reason === "no-aurelia-references") {
    requireSynchronizedInputs(ctx, document.uri.toString());
  }
  if (result.status === "not-applicable") return undefined;
  if (result.status !== "available") throw new Error("Aurelia rename returned an edit during preparation.");
  return result;
}

async function scriptEdit(
  ctx: ClientContext, uri: string, version: number, position: Position, newName: string, token: CancellationToken,
): Promise<ProtocolWorkspaceEdit | null> {
  const result = await ctx.lsp.renameFromTs(uri, position, newName, token, version);
  if (result.status === "blocked" || result.status === "refused") throw scriptRenameFailure(result);
  assertNoUnresolvedCandidates(result);
  if (result.status === "not-applicable") return null;
  if (result.status !== "success") throw new Error("Aurelia rename returned a prepare result for an edit request.");
  return result.workspaceEdit;
}

function scriptRenameFailure(response: Extract<RenameFromTsResponse, { status: "blocked" | "refused" }>): Error {
  const base = response.message || `Aurelia cross-domain rename ${response.status}: ${response.reason}`;
  const candidates = response.candidates ?? [];
  const locations = candidates.map((candidate) =>
    `${candidate.uri}:${candidate.range.start.line + 1}:${candidate.range.start.character + 1} (${candidate.reason})`
  ).join(", ");
  // Carry the same semantic identity as the template provider's RequestFailed.data.
  const message = locations ? `${base} Unresolved authored locations: ${locations}` : base;
  return Object.assign(new Error(message), { data: response });
}

function assertNoUnresolvedCandidates(
  response: Exclude<RenameFromTsResponse, { status: "blocked" | "refused" }>,
): void {
  const candidateCount = typeof response.candidateCount === "number" ? response.candidateCount : 0;
  if (response.status === "not-applicable" && response.reason === "source-project-ambiguous") {
    throw new Error(response.message);
  }
  if (candidateCount <= 0) {
    return;
  }
  const locations = response.candidates.map((candidate) =>
    `${candidate.uri}:${candidate.range.start.line + 1}:${candidate.range.start.character + 1} (${candidate.reason})`
  ).join(", ");
  throw new Error(
    `Aurelia refused a partial rename plan with ${candidateCount} unresolved authored ${
      candidateCount === 1 ? "location" : "locations"
    }.${locations.length === 0 ? "" : ` Locations: ${locations}`}`,
  );
}
