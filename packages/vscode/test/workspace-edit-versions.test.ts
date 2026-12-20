import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import {
  AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
  aureliaWorkspaceEditContentRevision,
} from "@aurelia-ls/language-server/protocol";
import { canonicalWorkspaceHostPath } from "../out/core/uri-identity.js";
import { workspaceEditTransactionMismatches } from "../out/workspace-edit-versions.js";

vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return { ...fs, stat: vi.fn(fs.stat) };
});

const temporaryRoots: string[] = [];
afterEach(() => {
  vi.mocked(stat).mockReset();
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
  const check = (whileReading?: () => void, duringAliasScan?: () => void) => {
    let reads = 0;
    return workspaceEditTransactionMismatches({
      Uri: { parse },
      workspace: {
        get textDocuments() {
          // On the second read the validator has already captured its initial
          // buffers and is about to resolve the current list of physical paths.
          const snapshot = [...documents];
          if (++reads === 2) duringAliasScan?.();
          return snapshot;
        },
        fs: { readFile: async (uri: ReturnType<typeof parse>) => {
          whileReading?.();
          return readFile(uri.fsPath);
        } },
      },
    } as never, edit);
  };
  return { check, root, source, changes, open, closed, buffer, documents, text, edit };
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

test("a second buffer present at capture still vetoes the edit if it disappears during the disk read", async () => {
  const { check, buffer, documents, open } = fixture();
  // Keeping only the last buffer per URI would hide the duplicate at both reads.
  documents.unshift({ ...buffer });
  const failures = await check(() => documents.shift());
  expect(failures).toEqual([`${open.uri} has multiple open editors for the same document identity`]);
  expect(await check()).toEqual([]);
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

test.each([
  ["unversioned mapping", "versioned documentChanges"],
  ["resource operation", "resource operation"],
  ["unknown schema", "no supported Aurelia transaction"],
  ["invalid version", "no supported Aurelia transaction"],
  ["invalid receipt URI", "transaction document URI is invalid"],
  ["invalid edit URI", "edit target URI is invalid"],
  ["bad digest", "invalid content revision"],
  ["missing identity", "no physical identity"],
  ["missing receipt", "has no transaction snapshot"],
  ["extra receipt", "has no edit target"],
  ["duplicate receipt", "duplicate document identity"],
  ["duplicate target", "duplicate one edit target identity"],
  ["shared physical identity", "alias the same physical source"],
  ["physical retarget", "physical identity changed"],
])("vetoes contradictory transactions: %s", async (defect, message) => {
  const { edit, changes, open, closed, check } = fixture();
  const transaction = edit.aureliaWorkspaceEditTransaction;
  switch (defect) {
    case "unversioned mapping": Object.assign(edit, { changes: {} }); break;
    case "resource operation": Object.assign(changes[0]!, { kind: "delete", uri: open.uri }); break;
    case "unknown schema": Object.assign(transaction, { schema: "next" }); break;
    case "invalid version": open.version = -1; break;
    case "invalid receipt URI": closed.uri = "not a URI"; break;
    case "invalid edit URI": changes[0]!.textDocument.uri = "not a URI"; break;
    case "bad digest": open.contentRevision = "sha256:123"; break;
    case "missing identity": Object.assign(closed, { physicalPath: null }); break;
    case "missing receipt": transaction.documents.pop(); break;
    case "extra receipt": changes.pop(); break;
    case "duplicate receipt": transaction.documents.push({ ...open }); break;
    case "duplicate target": changes.push({ ...changes[0]! }); break;
    case "shared physical identity": closed.physicalPath = open.physicalPath; break;
    case "physical retarget": closed.physicalPath += ".old"; break;
  }
  expect(await check()).toContainEqual(expect.stringContaining(message));
});

test.each(["open", "closed"])("a missing %s file invalidates its physical evidence even with matching editor text", async state => {
  const { check, open, closed } = fixture();
  const failures = await check(() => unlinkSync(fileURLToPath((state === "closed" ? closed : open).uri)));
  expect(failures).toContainEqual(expect.stringContaining("physical identity is no longer readable"));
  if (state === "closed") expect(failures).toContainEqual(expect.stringContaining("is no longer readable"));
});

test("a resolved path and intact buffer cannot replace a failed link-count check", async () => {
  const { check, open, edit } = fixture();
  // Keep one target: its content, open version and real path all still agree.
  edit.documentChanges.pop();
  edit.aureliaWorkspaceEditTransaction.documents.pop();
  expect(await check()).toEqual([]);
  vi.mocked(stat).mockRejectedValueOnce(new Error("file metadata unavailable"));
  expect(await check()).toEqual([`${open.uri} physical identity is no longer readable`]);
  expect(await check()).toEqual([]);
});

test.each(["editor", "duplicate", "virtual"])("notices a late %s after the alias scan has taken its file list", async state => {
  const { check, buffer, documents, root } = fixture();
  const uri = parse(pathToFileURL(path.join(root, "late.ts")).href);
  if (state === "virtual") uri.scheme = "git";
  const failures = await check(undefined, () => documents.push({ ...buffer, uri: state === "duplicate" ? buffer.uri : uri }));
  if (state === "virtual") expect(failures).toEqual([]);
  else expect(failures).toContainEqual(expect.stringContaining(state === "duplicate" ? "multiple open editors" : "open document set changed"));
});

test.each(["open", "closed"])("a second link to a planned %s target cannot silently redirect another source", async state => {
  const { check, open, closed, root } = fixture();
  const peer = path.join(root, "peer.ts");
  expect(await check(() => linkSync(fileURLToPath((state === "closed" ? closed : open).uri), peer)))
    .toContainEqual(expect.stringContaining("physical"));
  unlinkSync(peer);
  expect(await check()).toEqual([]);
});
