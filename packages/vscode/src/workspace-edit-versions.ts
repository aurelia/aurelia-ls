import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
  aureliaWorkspaceEditContentRevision,
  decodeSourceText,
  type AureliaWorkspaceEditTransaction,
  type AureliaWorkspaceEditTransactionDocument,
  type ProtocolRange,
  type ProtocolWorkspaceEdit,
} from "@aurelia-ls/language-server/protocol";
import type { VscodeApi } from "./vscode-api.js";
import type { TextDocument, Uri, WorkspaceEdit } from "vscode";
import {
  canonicalWorkspaceHostPath,
  documentUriIdentityKey,
} from "./core/uri-identity.js";

/**
 * LSP `TextDocumentEdit` carries `textDocument.version`; VS Code's public
 * `WorkspaceEdit` does not retain it after protocol conversion.
 *
 * vscode-languageclient validates standard rename responses after
 * conversion and validates server-initiated `workspace/applyEdit` immediately
 * before application. Custom edit composition and code-action resolution must
 * perform the same check themselves, after their final asynchronous conversion
 * and before returning or merging the converted edit. Aurelia's transaction
 * snapshot extends that check to closed targets and physical aliases.
 *
 * Provenance:
 * - LSP 3.17 `TextDocumentEdit` / `OptionalVersionedTextDocumentIdentifier`
 *   https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#textDocumentEdit
 * - VS Code `TextDocument.version`, `CodeAction`, and `WorkspaceEdit`
 *   https://code.visualstudio.com/api/references/vscode-api
 * - vscode-languageclient `RenameFeature`, `CodeActionFeature`, and
 *   `BaseLanguageClient.validateWorkspaceEdit`
 *   https://github.com/microsoft/vscode-languageserver-node
 */
export async function workspaceEditTransactionMismatches(
  vscode: Pick<VscodeApi, "workspace" | "Uri">,
  workspaceEdit: ProtocolWorkspaceEdit,
  editorText?: Map<string, string>,
): Promise<string[]> {
  const transaction: unknown = workspaceEdit.aureliaWorkspaceEditTransaction;
  if (!isAureliaWorkspaceEditTransaction(transaction)) {
    return ["workspace edit has no supported Aurelia transaction snapshot"];
  }

  const mismatches: string[] = [];
  const targets = workspaceEditTargets(vscode, workspaceEdit, mismatches);
  const transactionByKey = new Map<string, AureliaWorkspaceEditTransactionDocument>();
  const uriByPhysicalPath = new Map<string, string>();
  for (const document of transaction.documents) {
    const key = documentUriIdentityKey(vscode, document.uri);
    if (key == null) {
      mismatches.push(`transaction document URI is invalid: ${document.uri}`);
      continue;
    }
    if (transactionByKey.has(key)) {
      mismatches.push(`transaction contains duplicate document identity ${document.uri}`);
      continue;
    }
    if (document.version == null && document.physicalPath == null) {
      mismatches.push(`closed transaction document ${document.uri} has no physical identity`);
    }
    if (!/^sha256:[0-9a-f]{64}$/u.test(document.contentRevision)) {
      mismatches.push(`transaction document ${document.uri} has an invalid content revision`);
    }
    transactionByKey.set(key, document);
    if (document.physicalPath != null) {
      const existingUri = uriByPhysicalPath.get(document.physicalPath);
      if (existingUri != null && existingUri !== document.uri) {
        mismatches.push(`${existingUri} and ${document.uri} alias the same physical source`);
      } else {
        uriByPhysicalPath.set(document.physicalPath, document.uri);
      }
    }
  }

  for (const [key, target] of targets) {
    const snapshot = transactionByKey.get(key);
    if (!snapshot) {
      mismatches.push(`edit target ${target.uri} has no transaction snapshot`);
    } else if (snapshot.version !== target.version) {
      mismatches.push(`edit target ${target.uri} version differs from its transaction snapshot`);
    }
  }
  for (const [key, document] of transactionByKey) {
    if (!targets.has(key)) {
      mismatches.push(`transaction snapshot ${document.uri} has no edit target`);
    }
  }
  if (mismatches.length > 0) return mismatches;

  // An equal version and text do not identify a document that was closed and reopened.
  // Capture the exact open targets before the first await. Never substitute disk for
  // a versioned target, or apply an unversioned change to a newly opened editor.
  const initial = new Map<string, TextDocument>();
  for (const document of vscode.workspace.textDocuments) {
    const key = documentUriIdentityKey(vscode, document.uri);
    if (key == null || !targets.has(key)) continue;
    if (initial.has(key)) mismatches.push(`${document.uri.toString()} has multiple open editors for the same document identity`);
    initial.set(key, document);
  }

  const closedText = new Map<string, string>();
  for (const [key, expected] of transactionByKey) {
    if (expected.version == null && !initial.has(key)) {
      try {
        closedText.set(key, decodeSourceText(await vscode.workspace.fs.readFile(vscode.Uri.parse(expected.uri))));
      } catch {
        mismatches.push(`${expected.uri} is no longer readable`);
      }
    }
  }

  // Check real paths after disk reads so a newly opened alias cannot hide behind
  // the earlier open set. Do not await anything after the final buffer checks.
  const paths = new Map<string, string | Uri>();
  for (const [key, target] of targets) paths.set(key, target.uri);
  for (const document of vscode.workspace.textDocuments) {
    // Virtual previews (e.g. git:) can echo the original fsPath without being
    // another editable presentation of that physical source.
    if (!isFileBuffer(document.uri)) continue;
    const key = documentUriIdentityKey(vscode, document.uri);
    if (key != null && !paths.has(key)) paths.set(key, document.uri);
  }
  const physicalPaths = new Map(await Promise.all([...paths].map(async ([key, uri]) => {
    const physical = await physicalPathForUri(vscode, uri);
    // realpath cannot detect another directory entry for the same file.
    // Inspect targets only, not the contents of every open editor.
    const target = targets.get(key);
    if (physical != null && target) {
      try {
        const file = await stat(vscode.Uri.parse(target.uri).fsPath);
        if (!file.isFile() || file.nlink !== 1) mismatches.push(`${target.uri} is not a unique physical file`);
      } catch {
        mismatches.push(`${target.uri} physical identity is no longer readable`);
      }
    }
    return [key, physical] as const;
  })));
  const current = new Map<string, TextDocument>();
  for (const document of vscode.workspace.textDocuments) {
    const key = documentUriIdentityKey(vscode, document.uri);
    if (key == null) continue;
    if (uriByPhysicalPath.size > 0 && !physicalPaths.has(key) && isFileBuffer(document.uri)) {
      mismatches.push("the open document set changed while checking physical aliases");
    }
    if (targets.has(key) && current.has(key)) {
      mismatches.push(`${document.uri.toString()} has multiple open editors for the same document identity`);
    }
    current.set(key, document);
    const physical = physicalPaths.get(key);
    const targetUri = physical == null ? null : uriByPhysicalPath.get(physical);
    if (targetUri != null && documentUriIdentityKey(vscode, targetUri) !== key) {
      mismatches.push(`${targetUri} aliases an open document through a different URI`);
    }
  }
  for (const [key, expected] of transactionByKey) {
    const open = current.get(key);
    if (open !== initial.get(key) || open?.isClosed || (expected.version == null) !== (open == null)) {
      mismatches.push(`${expected.uri} changed open document identity after planning`);
      continue;
    }
    if (open != null && open.version !== expected.version) {
      mismatches.push(`${expected.uri} expected version ${String(expected.version)} but editor has ${open.version}`);
    }
    const text = open?.getText() ?? closedText.get(key);
    if (text != null && aureliaWorkspaceEditContentRevision(text) !== expected.contentRevision) {
      mismatches.push(`${expected.uri} content changed after the edit was planned`);
    } else if (text != null) {
      const visible = open ? text : text.replace(/^\uFEFF/u, "");
      if (!validEditRanges(targets.get(key)!.ranges, visible)) {
        mismatches.push(`${expected.uri} has invalid or overlapping edit ranges`);
      } else {
        editorText?.set(targets.get(key)!.uri, visible);
      }
    }
    const physical = physicalPaths.get(key);
    if (expected.physicalPath != null && physical == null) {
      mismatches.push(`${expected.uri} physical identity is no longer readable`);
    } else if (physical != null && physical !== expected.physicalPath) {
      mismatches.push(`${expected.uri} physical identity changed after the edit was planned`);
    }
  }
  return mismatches;
}

export async function assertWorkspaceEditTransactionCurrent(
  vscode: Pick<VscodeApi, "workspace" | "Uri">,
  workspaceEdit: ProtocolWorkspaceEdit,
  messagePrefix: string,
  converted?: WorkspaceEdit,
): Promise<ReadonlyMap<string, string>> {
  const editorText = new Map<string, string>();
  const mismatches = await workspaceEditTransactionMismatches(vscode, workspaceEdit, editorText);
  if (mismatches.length > 0) {
    throw new Error(`${messagePrefix}: ${mismatches.join("; ")}`);
  }
  if (converted && !sameTextEdits(vscode, workspaceEdit, converted)) {
    throw new Error("The editor did not preserve the complete Aurelia edit. No changes were applied.");
  }
  return editorText;
}

/** A valid protocol snapshot cannot authorize a subset, duplicate or shifted replacement after conversion. */
function sameTextEdits(
  vscode: Pick<VscodeApi, "Uri">, planned: ProtocolWorkspaceEdit, converted: WorkspaceEdit,
): boolean {
  const entries = converted.entries();
  const actual = new Map(entries.map(([uri, edits]) => [documentUriIdentityKey(vscode, uri), edits]));
  if (actual.size !== entries.length) return false;
  for (const change of planned.documentChanges ?? []) {
    if (!("textDocument" in change)) return false;
    const key = documentUriIdentityKey(vscode, change.textDocument.uri);
    const rows = actual.get(key);
    if (!rows || rows.length !== change.edits.length) return false;
    for (const [index, edit] of change.edits.entries()) {
      const current = rows[index]!;
      if (!("newText" in edit) || current.newText !== edit.newText
        || current.range.start.line !== edit.range.start.line || current.range.start.character !== edit.range.start.character
        || current.range.end.line !== edit.range.end.line || current.range.end.character !== edit.range.end.character) return false;
    }
    actual.delete(key);
  }
  return actual.size === 0;
}

function isAureliaWorkspaceEditTransaction(value: unknown): value is AureliaWorkspaceEditTransaction {
  if (value == null || typeof value !== "object") return false;
  const transaction = value as Partial<AureliaWorkspaceEditTransaction>;
  return transaction.schema === AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA
    && Array.isArray(transaction.documents)
    && transaction.documents.every(isAureliaWorkspaceEditTransactionDocument);
}

function isAureliaWorkspaceEditTransactionDocument(
  value: unknown,
): value is AureliaWorkspaceEditTransactionDocument {
  if (value == null || typeof value !== "object") return false;
  const document = value as Partial<AureliaWorkspaceEditTransactionDocument>;
  return typeof document.uri === "string" && document.uri.length > 0
    && (document.version === null || (typeof document.version === "number" && Number.isSafeInteger(document.version) && document.version >= 0))
    && typeof document.contentRevision === "string"
    && (document.physicalPath === null || typeof document.physicalPath === "string");
}

interface EditTarget {
  readonly uri: string;
  readonly version: number | null;
  readonly ranges: ProtocolRange[];
}

function workspaceEditTargets(
  vscode: Pick<VscodeApi, "Uri">,
  workspaceEdit: ProtocolWorkspaceEdit,
  failures: string[],
): Map<string, EditTarget> {
  const targets = new Map<string, EditTarget>();
  if (!Array.isArray(workspaceEdit.documentChanges) || workspaceEdit.documentChanges.length === 0) {
    failures.push("Aurelia text transaction has no document changes");
    return targets;
  }
  for (const change of workspaceEdit.documentChanges) {
    if (!change || typeof change !== "object" || "kind" in change || !("textDocument" in change) || !change.textDocument) {
      failures.push("Aurelia text transaction contains a resource operation");
      continue;
    }
    const { uri, version } = change.textDocument;
    const key = typeof uri === "string" && uri.length > 0 ? documentUriIdentityKey(vscode, uri) : null;
    if (!key) {
      failures.push("edit target URI is invalid");
      continue;
    }
    const existing = targets.get(key);
    if (existing != null) {
      failures.push(`${existing.uri} and ${uri} duplicate one edit target identity`);
      continue;
    }
    if (!Array.isArray(change.edits) || change.edits.length === 0) {
      failures.push(`${uri} has no text edits`);
      continue;
    }
    const ranges: ProtocolRange[] = [];
    for (const edit of change.edits) {
      if (!edit || typeof edit !== "object" || !("newText" in edit) || typeof edit.newText !== "string"
        || !edit.range?.start || !edit.range.end || (edit.newText === ""
          && edit.range.start.line === edit.range.end.line && edit.range.start.character === edit.range.end.character)) {
        failures.push(`${uri} has an invalid text edit`);
        break;
      }
      ranges.push(edit.range);
    }
    targets.set(key, { uri, version, ranges });
  }
  if (workspaceEdit.changes != null) {
    failures.push("Aurelia text transaction must use versioned documentChanges");
  }
  return targets;
}

function validEditRanges(ranges: ProtocolRange[], text: string): boolean {
  const lines = text.split(/\r\n?|\n/u);
  type Position = ProtocolRange["start"];
  const compare = (a: Position, b: Position) => a.line - b.line || a.character - b.character;
  const valid = ({ line, character }: Position) => {
    if (!Number.isSafeInteger(line) || line < 0 || !Number.isSafeInteger(character) || character < 0) return false;
    const value = lines[line];
    // VS Code positions count UTF-16 code units. A boundary inside a surrogate pair would corrupt the text.
    return value != null && character <= value.length && (character === 0 || value.codePointAt(character - 1)! <= 0xFFFF);
  };
  if (ranges.some(({ start, end }) => !valid(start) || !valid(end) || compare(start, end) > 0)) return false;
  ranges.sort((a, b) => compare(a.start, b.start) || compare(a.end, b.end));
  return ranges.every(({ start, end }, index) => {
    if (index === 0) return true;
    const previous = ranges[index - 1]!;
    return compare(previous.end, start) <= 0
      && !(compare(previous.start, start) === 0 && compare(previous.end, end) === 0);
  });
}

function isFileBuffer(uri: Uri): boolean {
  return uri.scheme === "file" || uri.scheme === "vscode-remote";
}

export async function physicalPathForUri(
  vscode: Pick<VscodeApi, "Uri">,
  input: string | Uri,
): Promise<string | null> {
  const uri = typeof input === "string" ? vscode.Uri.parse(input) : input;
  try {
    const resolved = await realpath(uri.fsPath);
    const normalized = path.normalize(resolved).replace(/\\/gu, "/");
    return canonicalWorkspaceHostPath(normalized);
  } catch {
    return null;
  }
}
