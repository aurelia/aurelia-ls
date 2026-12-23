import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { SemanticRuntimeProjectInputAuthority } from "@aurelia-ls/semantic-runtime";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";
import { OpenDocumentSourceTextOverlay } from "../../src/runtime/open-document-source-text-overlay.js";
import { WatchedFileValues } from "../../src/runtime/watched-file-values.js";

const fixtures: string[] = [];
afterEach(() => {
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
});

function fixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "directory-proof-"));
  fixtures.push(rootDir);
  const uris = new WorkspaceDocumentUris();
  uris.configure(pathToFileURL(rootDir).href);
  const overlay = new OpenDocumentSourceTextOverlay({
    get: () => undefined, all: () => [],
    onDidChangeContent: vi.fn(), onDidOpen: vi.fn(), onDidClose: vi.fn(),
  }, uris);
  const checkpoint = vi.fn();
  const host = new WatchedFileValues(uris, overlay, checkpoint);
  const file = (name: string) => path.join(rootDir, name);
  return { rootDir, host, overlay, file, checkpoint };
}

test("one live listing proves child misses and ordinary non-directories, never the next proof", () => {
  const { rootDir, host, file, checkpoint } = fixture();
  const source = file("page.ts");
  const marker = file("tsconfig.json");
  fs.writeFileSync(source, "");
  const authority = new SemanticRuntimeProjectInputAuthority(host);
  const project = { rootDir, projectKey: "test" };
  const first = authority.capture(project);
  expect(first.host.readDirectory(rootDir)).toEqual(["page.ts"]);
  expect(first.host.fileExists(marker)).toBe(false);
  expect(first.host.fileExists(source)).toBe(true);
  expect(first.host.directoryExists(source)).toBe(false);
  const fileProbe = vi.spyOn(host, "fileExists");
  const directoryProbe = vi.spyOn(host, "directoryExists");
  checkpoint.mockClear();
  expect(authority.capture(project)).toBe(first);
  expect(fileProbe).not.toHaveBeenCalled();
  expect(directoryProbe).not.toHaveBeenCalled();
  expect(checkpoint).toHaveBeenCalledTimes(4);

  // The name list alone cannot detect a file becoming a directory.
  fs.unlinkSync(source);
  fs.mkdirSync(source);
  expect(first.validateRegisteredInputValues()).toMatchObject({ isCurrent: false, changedFacets: ["directory-existence"] });
  fs.rmdirSync(source);
  expect(first.validateRegisteredInputValues()).toMatchObject({
    isCurrent: false, changedFacets: expect.arrayContaining(["file-existence", "directory-entries"]),
  });
  fs.writeFileSync(source, "");
  fs.writeFileSync(marker, "{}");
  expect(first.validateRegisteredInputValues()).toMatchObject({
    isCurrent: false, changedFacets: expect.arrayContaining(["file-existence", "directory-entries"]),
  });
});

test("an open-only file still overrides physical absence, even in a directory proof", () => {
  const { host, overlay, file, rootDir, checkpoint } = fixture();
  const view = host.createValidationView();
  expect(view.readDirectory(rootDir)).toEqual([]);
  const overlayRead = vi.spyOn(overlay, "fileExists").mockReturnValueOnce(true);
  expect(view.fileExists(file("aurelia.project.json"))).toBe(true);
  expect(overlayRead).toHaveBeenCalledWith(file("aurelia.project.json"));
  checkpoint.mockImplementationOnce(() => { throw new Error("cancel"); });
  expect(() => view.fileExists(file("jsconfig.json"))).toThrow("cancel");
});

test("never infers the target type of a link or the spelling of an ambiguous name", () => {
  const { host, file, rootDir } = fixture();
  fs.writeFileSync(file("MiXeD.ts"), "export {};");
  fs.mkdirSync(file("nested"));
  fs.symlinkSync(file("nested"), file("alias"), process.platform === "win32" ? "junction" : "dir");
  const fileProbe = vi.spyOn(host, "fileExists");
  const directoryProbe = vi.spyOn(host, "directoryExists");
  const view = host.createValidationView();
  expect(view.readDirectory(rootDir)).toContain("alias");
  expect(view.directoryExists(file("alias"))).toBe(true);
  expect(directoryProbe).toHaveBeenCalledWith(file("alias"));
  expect(view.fileExists(file("alias"))).toBe(true);
  expect(fileProbe).toHaveBeenCalledWith(file("alias"));
  for (const leaf of ["mixed.ts", "SAMPLE~1.TS", "café.ts", "file."]) {
    expect(view.fileExists(file(leaf))).toBe(fs.existsSync(file(leaf)));
    expect(fileProbe).toHaveBeenCalledWith(file(leaf));
  }
});

test("incomplete or ambiguous physical names cannot disprove a sibling lookup", () => {
  const { rootDir, host, file } = fixture();
  fs.writeFileSync(file("société.ts"), "");
  const probe = vi.spyOn(host, "fileExists");
  const view = host.createValidationView();
  expect(view.readDirectory(rootDir)).toContain("société.ts");
  expect(view.fileExists(file("tsconfig.json"))).toBe(false);
  expect(probe).toHaveBeenCalledOnce();
});
