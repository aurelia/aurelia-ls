import type { CancellationToken, Position, RenameProvider, TextDocument } from "vscode";
import type { ProtocolWorkspaceEdit, RenamePreparation } from "@aurelia-ls/language-server/protocol";
import type { ClientFeature } from "../../core/feature.js";
import type { ClientContext } from "../../core/context.js";
import type { RenameFromTsResponse } from "../../types.js";
import { assertWorkspaceEditTransactionCurrent } from "../../workspace-edit-versions.js";
import { assertRenamePlan, nativeRenameBoundary } from "./native-rename.js";
import { AureliaSemanticSessionState, type AureliaLanguageClientSession } from "../../client-core.js";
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
        const incarnation = session.incarnation;
        const uri = document.uri.toString();
        const version = document.version;
        const script = SCRIPT_LANGUAGE_IDS.has(document.languageId);
        // VS Code can restart at the first provider if a later HTML provider doesn't offer
        // preparation. A plain tag returned null from prepare; a direct rename request would
        // instead receive RequestFailed and incorrectly consume the built-in HTML operation.
        if (!script && selectionKey == null) {
          const prepared = await lsp.prepareTemplateRename(uri, position, token);
          if (token?.isCancellationRequested) return undefined;
          assertSessionCurrent(ctx, document, session, incarnation);
          if (!prepared) return undefined;
          selectionKey = prepared.selectionKey;
        }
        const read = script
          ? () => scriptEdit(ctx, uri, version, position, newName, token)
          : () => lsp.renameTemplate(uri, position, newName, token);

        const plan = await read();
        if (token?.isCancellationRequested) return undefined;
        assertSessionCurrent(ctx, document, session, incarnation);
        if (!plan) return undefined;
        const edit = await lsp.convertWorkspaceEdit(session, plan, token);
        if (token?.isCancellationRequested) return undefined;
        assertSessionCurrent(ctx, document, session, incarnation);
        if (!edit) throw new Error("Aurelia rename returned no convertible workspace edit.");

        // Even an unedited caller can move during the semantic replay or disk/alias checks.
        const inputs = new Map(vscode.workspace.textDocuments.filter(open =>
          languageClient.sessionForUri(open.uri)?.client === session.client).map(open => [open, open.version]));
        const fresh = await read();
        if (token?.isCancellationRequested) return undefined;
        assertSessionCurrent(ctx, document, session, incarnation);
        assertRenamePlan(selectionKey, plan, fresh);
        // Do not await another server request after validating the exact closed bytes and physical aliases.
        await assertWorkspaceEditTransactionCurrent(vscode, plan, "Aurelia rename was blocked because target documents changed", edit);
        assertSessionCurrent(ctx, document, session, incarnation);
        const open = vscode.workspace.textDocuments.filter(item => languageClient.sessionForUri(item.uri)?.client === session.client);
        if (open.length !== inputs.size || open.some(item => item.isClosed || inputs.get(item) !== item.version)) {
          throw new Error("A document changed while checking the rename. Retry the rename.");
        }
        ctx.logger.debug(`[Rename] validated atomic transaction for ${edit.entries().length} files`);
        return edit;
      }),
  };
}

async function prepareScript(
  ctx: ClientContext, document: TextDocument, position: Position, token?: CancellationToken,
): Promise<RenamePreparation | undefined> {
  const result = await ctx.lsp.renameFromTs(document.uri.toString(), position, undefined, token, document.version);
  if (result.status === "blocked" || result.status === "refused") throw scriptRenameFailure(result);
  assertNoUnresolvedCandidates(result);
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

function assertSessionCurrent(
  ctx: ClientContext,
  document: TextDocument,
  originatingSession: AureliaLanguageClientSession,
  originatingIncarnation: number,
): void {
  const current = ctx.languageClient.sessionForUri(document.uri);
  if (
    current?.client !== originatingSession.client
    || current.incarnation !== originatingIncarnation
  ) {
    throw new Error("Aurelia cross-domain rename was blocked because the workspace session changed; retry the rename.");
  }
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
