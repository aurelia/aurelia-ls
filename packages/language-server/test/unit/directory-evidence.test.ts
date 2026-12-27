import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import {
  resolveSemanticSourceWorld,
  SemanticRuntimeProjectInputAuthority,
  SemanticSourceWorldCurrentnessKind,
} from "@aurelia-ls/semantic-runtime";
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

test("initial workspace and project walks use separate typed listings and retain marker and source proofs", () => {
  const { rootDir, host, file } = fixture();
  const marker = file("package.json");
  const source = file("app.ts");
  fs.writeFileSync(marker, "{}");
  fs.writeFileSync(source, "export class App {}");
  fs.mkdirSync(file("nested"));
  const views = vi.spyOn(host, "createDiscoveryView");
  const files = vi.spyOn(host, "fileExists");
  const directories = vi.spyOn(host, "directoryExists");
  const projectInputAuthority = new SemanticRuntimeProjectInputAuthority(host);
  const world = resolveSemanticSourceWorld({ rootDir, projectInputAuthority });
  expect(views).toHaveBeenCalledTimes(2);
  expect(world.projects[0]?.sourceFiles.map(row => row.path)).toContain("app.ts");
  const resolvedCalls = (calls: [string][]) => calls.map(([name]) => path.resolve(name));
  expect(resolvedCalls(files.mock.calls)).not.toContain(source);
  expect(resolvedCalls(directories.mock.calls)).not.toContain(source);
  // Root config selection has its own independent probes; an unmarked
  // subdirectory is checked only by the workspace marker walk.
  expect(resolvedCalls(files.mock.calls)).not.toContain(file("nested/jsconfig.json"));
  expect(resolvedCalls(directories.mock.calls)).toContain(rootDir);
  expect(world.resolveCurrent().kind).toBe(SemanticSourceWorldCurrentnessKind.Current);

  // The next check is live even without a watcher. Same names, different types.
  fs.unlinkSync(source);
  fs.mkdirSync(source);
  const moved = world.resolveCurrent();
  expect(moved.kind).toBe(SemanticSourceWorldCurrentnessKind.FreshBootRequired);
  expect(moved.sourceWorld.projects[0]?.sourceFiles.map(row => row.path)).not.toContain("app.ts");
  fs.writeFileSync(file("aurelia.project.json"), '{"version": 1}');
  expect(moved.sourceWorld.resolveCurrent().kind).not.toBe(SemanticSourceWorldCurrentnessKind.Current);
});

test("a listing cannot stand in for the later directory check after a folder moves", () => {
  const { host, overlay, file } = fixture();
  const views = file("views");
  fs.mkdirSync(views);
  fs.writeFileSync(file("views/edit.html"), "saved");
  vi.spyOn(overlay, "fileExists").mockReturnValue(true);
  const proof = host.createValidationView();
  expect(proof.readDirectory(views)).toEqual(["edit.html"]);
  fs.renameSync(views, file("moved"));
  expect(proof.fileExists(file("views/edit.html"))).toBe(true);
  expect(proof.directoryExists(views)).toBe(false);
});

test("sibling sampling follows every checkpoint and never borrows a previous directory proof", () => {
  const { rootDir, host, overlay, file, checkpoint } = fixture();
  const group = Array.from({ length: 10 }, (_, i) => file("alternative-" + i + ".ts"));
  fs.writeFileSync(group[0]!, "");
  const view = host.createValidationView();
  expect(view.readDirectory(rootDir)).toEqual(["alternative-0.ts"]);
  const listing = vi.spyOn(fs.Dir.prototype, "closeSync");
  try {
    checkpoint.mockClear();
    checkpoint.mockImplementation(() => {
      if (checkpoint.mock.calls.length === group.length) {
        fs.unlinkSync(group[0]!);
        fs.writeFileSync(group[1]!, "");
      }
    });
    const check = vi.fn(() => true);
    const observe = () => view.sampleSiblingExistence!(rootDir, group, check);
    expect(observe()).toEqual(group.map((_, i) => i === 1));
    expect(listing).toHaveBeenCalledOnce();
    expect(check.mock.calls).toEqual(group.map((_, i) => [i]));
    expect(checkpoint).toHaveBeenCalledTimes(group.length);
    checkpoint.mockReset();
    fs.unlinkSync(group[1]!);
    expect(observe()).toEqual(group.map(() => false));
    expect(listing).toHaveBeenCalledTimes(2);
    listing.mockClear();
    check.mockReturnValueOnce(false); // policy switched to a different owner
    expect(observe()).toEqual(group.map(() => false));
    vi.spyOn(overlay, "fileExists").mockReturnValueOnce(true);
    expect(observe()).toEqual(group.map((_, i) => i === 0));
    checkpoint.mockImplementationOnce(() => { throw new Error("cancel"); });
    expect(observe).toThrow("cancel");
    expect(listing).not.toHaveBeenCalled();
    check.mockClear();
    view.fileExists = () => true;
    expect(observe()).toBeNull();
    expect(check).not.toHaveBeenCalled();
  } finally {
    listing.mockRestore();
  }
});

test("a moved directory link cannot lend the original target's positive answer", () => {
  const { file, host } = fixture();
  const first = file("first"), replacement = file("replacement"), alias = file("alias");
  fs.mkdirSync(first);
  fs.mkdirSync(replacement);
  const link = (target: string) => fs.symlinkSync(target, alias, process.platform === "win32" ? "junction" : "dir");
  link(first);
  const group = Array.from({ length: 10 }, (_, i) => path.join(alias, "alternative-" + i + ".ts"));
  fs.writeFileSync(group[0]!, "");
  const read = fs.Dir.prototype.readSync;
  const replacementRead = vi.spyOn(fs.Dir.prototype, "readSync").mockImplementationOnce(function (this: fs.Dir) {
    const row = read.call(this);
    fs.unlinkSync(alias);
    link(replacement);
    return row;
  });
  try {
    expect(host.createValidationView().sampleSiblingExistence!(alias, group, () => true))
      .toEqual(group.map(() => false));
    expect(replacementRead).toHaveBeenCalled();
  } finally {
    replacementRead.mockRestore();
  }
});

test("a directory sample follows the last checkpoint and resolves links, overrides and policy changes", () => {
  const { host, rootDir, file, checkpoint } = fixture();
  const paths = Array.from({ length: 10 }, (_, i) => file("alternative-" + i));
  fs.mkdirSync(paths[0]!);
  fs.mkdirSync(file("target"));
  fs.symlinkSync(file("target"), paths[2]!, process.platform === "win32" ? "junction" : "dir");
  fs.writeFileSync(paths[3]!, "");
  const view = host.createValidationView();
  expect(view.readDirectory(rootDir)).toContain("alternative-0");
  // Use real folders rather than the earlier file-type negatives for the
  // threshold. The ordinary file remains interleaved in this same proof.
  paths.push(file("alternative-10"));
  checkpoint.mockClear();
  checkpoint.mockImplementation(() => {
    if (checkpoint.mock.calls.length === paths.length) {
      fs.rmdirSync(paths[0]!);
      fs.mkdirSync(paths[1]!);
      fs.unlinkSync(paths[3]!);
      fs.mkdirSync(paths[3]!);
    }
  });
  const check = vi.fn(() => true);
  const observe = () => view.sampleDirectoryExistence!(paths, check);
  expect(observe()).toEqual(paths.map((_, i) => i === 1 || i === 2 || i === 3));
  expect(check.mock.calls).toEqual(paths.map((_, i) => [i]));
  expect(checkpoint).toHaveBeenCalledTimes(paths.length);
  checkpoint.mockReset();
  fs.rmdirSync(file("target"));
  expect(observe()).toEqual(paths.map((_, i) => i === 1 || i === 3));
  check.mockReturnValueOnce(false);
  expect(observe()).toEqual(paths.map((_, i) => i === 1 || i === 3));
  checkpoint.mockImplementationOnce(() => { throw new Error("cancel"); });
  expect(observe).toThrow("cancel");
  check.mockClear();
  view.directoryExists = () => true;
  expect(observe()).toBeNull();
  expect(check).not.toHaveBeenCalled();
});

test("a realpath sample rechecks a moving ancestor and disarms contradictory watcher evidence", () => {
  const { host, file, checkpoint } = fixture();
  const first = file("first"), second = file("second"), alias = file("alias");
  const names = Array.from({ length: 10 }, (_, i) => "source-" + i + ".ts");
  for (const root of [first, second]) {
    fs.mkdirSync(path.join(root, "app"), { recursive: true });
    for (const name of names) fs.writeFileSync(path.join(root, "app", name), "export {};");
  }
  const mount = (target: string) => fs.symlinkSync(target, alias, process.platform === "win32" ? "junction" : "dir");
  mount(first);
  const directory = path.join(alias, "app");
  const files = names.map(name => path.join(directory, name));
  const watched = path.join(first, "app", names[0]!);
  const changed = () => host.isRepeatedWrite(watched, name => fs.readFileSync(name, "utf8"));
  expect(changed()).toBe(false);
  expect(changed()).toBe(true);
  const view = host.createValidationView();
  const check = vi.fn(() => true);
  const resolve = () => view.sampleSiblingRealpath!(directory, files, check);
  const read = fs.Dir.prototype.readSync;
  const move = vi.spyOn(fs.Dir.prototype, "readSync").mockImplementationOnce(function (this: fs.Dir) {
    const row = read.call(this);
    fs.unlinkSync(alias);
    mount(second);
    return row;
  });
  try {
    checkpoint.mockClear();
    expect(resolve()).toEqual(files.map(name => fs.realpathSync.native(name)));
    expect(move).toHaveBeenCalled();
    expect(checkpoint).toHaveBeenCalledTimes(names.length);
    expect(changed()).toBe(false);
    checkpoint.mockImplementationOnce(() => { throw new Error("cancel"); });
    expect(resolve).toThrow("cancel");
    check.mockClear();
    view.realpath = () => "override";
    expect(resolve()).toBeNull();
    expect(check).not.toHaveBeenCalled();
  } finally {
    move.mockRestore();
  }
});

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
  expect(first.validateRegisteredInputValues()).toMatchObject({
    isCurrent: false, changedFacets: ["directory-existence", "file-existence"],
  });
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
  expect(view.fileExists(file("alias"))).toBe(false);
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
