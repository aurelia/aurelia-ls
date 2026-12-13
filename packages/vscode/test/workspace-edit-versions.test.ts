import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, expect, test } from "vitest";
import {
  AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
  aureliaWorkspaceEditContentRevision,
} from "@aurelia-ls/language-server/protocol";
import { canonicalWorkspaceHostPath } from "../out/core/uri-identity.js";
import { workspaceEditTransactionMismatches } from "../out/workspace-edit-versions.js";

const temporaryRoots: string[] = [];
afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function parse(value: string) {
  const uri = new URL(value);
  return {
    scheme: uri.protocol.slice(0, -1), authority: uri.host, path: decodeURIComponent(uri.pathname),
    fsPath: fileURLToPath(value), query: "", fragment: "", toString: () => value,
  };
}

function replacement(start: number, end: number, line = 0, newText = "heading") {
  return { range: { start: { line, character: start }, end: { line, character: end } }, newText };
}

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "aurelia-edit-targets-"));
  temporaryRoots.push(root);
  const source = path.join(root, "src");
  mkdirSync(source);
  const text = "\uFEFF🌿title\r\nnext title\n";
  function snapshot(name: string, version: number | null) {
    const file = path.join(source, name);
    writeFileSync(file, text, "utf8");
    const uri = pathToFileURL(file).href;
    return {
      uri, version, contentRevision: aureliaWorkspaceEditContentRevision(text),
      physicalPath: canonicalWorkspaceHostPath(path.normalize(realpathSync.native(file)).replace(/\\/gu, "/")),
    };
  }
  const open = snapshot("card.ts", 5);
  const closed = snapshot("card.html", null);
  const buffer = { uri: parse(open.uri), version: 5, isClosed: false, text, getText() { return this.text; } };
  const documents = [buffer];
  // An authored leading U+FEFF in a synchronized buffer counts toward the range.
  // The disk BOM authenticates the closed snapshot but is absent from editor columns.
  const changes = [
    { textDocument: { uri: open.uri, version: open.version }, edits: [replacement(3, 8)] },
    { textDocument: { uri: closed.uri, version: closed.version }, edits: [replacement(2, 7), replacement(5, 10, 1)] },
  ];
  const edit = {
    documentChanges: changes,
    aureliaWorkspaceEditTransaction: {
      schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA, documents: [open, closed],
    },
  };
  const check = (whileReading?: () => void) => workspaceEditTransactionMismatches({
    Uri: { parse },
    workspace: {
      textDocuments: documents,
      fs: { readFile: async (uri: ReturnType<typeof parse>) => {
        whileReading?.();
        return readFile(uri.fsPath);
      } },
    },
  } as never, edit);
  return { check, root, source, changes, open, closed, buffer, documents, text };
}

test("validates mixed open and closed UTF-16 ranges without normalizing the disk revision", async () => {
  const { check, changes, closed, text } = fixture();
  changes[0]!.edits.push(replacement(0, 0, 2)); // insertion into trailing empty line
  expect(await check()).toEqual([]);
  for (const altered of [text.slice(1), text.replace("\r\n", "\n")]) {
    writeFileSync(fileURLToPath(closed.uri), altered);
    expect(await check()).toContainEqual(expect.stringContaining("content changed"));
  }
});

test.each(["different", "missing", "closed as open", "open as closed"])("rejects mismatched change versions: %s", async kind => {
  const { check, changes } = fixture();
  if (kind === "closed as open") changes[1]!.textDocument.version = 5;
  else changes[0]!.textDocument.version = kind === "different" ? 6 : kind === "missing" ? undefined : null;
  expect(await check()).toContainEqual(expect.stringContaining("version differs"));
});

test.each([
  ["empty documentChanges", []],
  ["empty text edits", []],
  ["no-op insertion", [replacement(0, 0, 0, "")]],
  ["negative column", [replacement(-1, 2)]],
  ["fractional column", [replacement(2, 2.5)]],
  ["surrogate split", [replacement(1, 2)]],
  ["counts closed BOM as a column", [replacement(3, 8)]],
  ["across CRLF", [replacement(10, 11, 1)]],
  ["nonexistent line", [replacement(0, 0, 3)]],
  ["backwards", [replacement(5, 4)]],
  ["overlap", [replacement(4, 7), replacement(2, 6)]],
  ["insertion inside replacement", [replacement(2, 7), replacement(5, 5)]],
  ["duplicate insertions", [replacement(2, 2), replacement(2, 2)]],
] as const)("rejects malformed or conflicting edit sets: %s", async (kind, edits) => {
  const { check, changes } = fixture();
  if (kind === "empty documentChanges") changes.length = 0;
  else changes[1]!.edits = [...edits];
  expect(await check()).not.toEqual([]);
});

test.each(["version", "text", "close", "reopen", "closed flag", "open disk target"])(
  "rechecks buffer identity synchronously after a closed target read: %s", async kind => {
    const { check, buffer, documents, closed } = fixture();
    const result = await check(() => {
      switch (kind) {
        case "version": buffer.version++; break;
        case "text": buffer.text += "changed"; break;
        case "close": documents.pop(); break;
        case "reopen": documents[0] = { ...buffer }; break;
        case "closed flag": buffer.isClosed = true; break;
        case "open disk target": documents.push({ ...buffer, uri: parse(closed.uri) }); break;
      }
    });
    expect(result).not.toEqual([]);
  },
);

test("a missing versioned target cannot silently fall back to identical disk contents", async () => {
  const { check, documents } = fixture();
  documents.pop();
  expect(await check()).toContainEqual(expect.stringContaining("open document identity"));
});

test("a real alias opened during disk verification vetoes the edit, unlike a virtual preview", async () => {
  const { check, root, source, buffer, documents, closed } = fixture();
  documents.push({ ...buffer, uri: { ...parse(closed.uri), scheme: "git" } });
  expect(await check()).toEqual([]);
  const alias = path.join(root, "alias");
  symlinkSync(source, alias, process.platform === "win32" ? "junction" : "dir");
  const uri = parse(pathToFileURL(path.join(alias, "card.html")).href);
  expect(await check(() => documents.push({ ...buffer, uri })))
    .toContainEqual(expect.stringContaining("aliases an open document"));
});
