import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, test, vi } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { resolveSemanticSourceWorld, SemanticRuntimeProjectInputAuthority } from "@aurelia-ls/semantic-runtime";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";
import { OpenDocumentSourceTextOverlay } from "../../src/runtime/open-document-source-text-overlay.js";
import { WatchedFileValues } from "../../src/runtime/watched-file-values.js";

const fixtures: string[] = [];
afterEach(() => {
  for (const dir of fixtures.splice(0)) fs.rmSync(dir, { force: true, recursive: true });
});

function fixture(openDraft = false) {
  const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "discovery-change-")));
  fixtures.push(temp);
  const workspaceRoot = path.join(temp, "store");
  const file = (name: string) => path.join(workspaceRoot, name);
  fs.mkdirSync(workspaceRoot);
  fs.writeFileSync(file("package.json"), JSON.stringify({ name: "store", private: true, workspaces: ["apps/*"] }));
  const uris = new WorkspaceDocumentUris();
  uris.configure(pathToFileURL(workspaceRoot).href);
  const documents = new Map<string, TextDocument>();
  if (openDraft) {
    fs.mkdirSync(file("views"));
    fs.writeFileSync(file("views/edit.html"), "<p>Saved</p>");
    const uri = pathToFileURL(file("views/edit.html")).href;
    documents.set(uri, TextDocument.create(uri, "html", 1, "<p>Draft</p>"));
  }
  const overlay = new OpenDocumentSourceTextOverlay({
    get: uri => documents.get(uri), all: () => [...documents.values()],
    onDidChangeContent: vi.fn(), onDidOpen: vi.fn(), onDidClose: vi.fn(),
  }, uris);
  const host = new WatchedFileValues(uris, overlay);
  const resolve = () => resolveSemanticSourceWorld({
    workspaceRoot, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(host, overlay),
  });

  // Move real files just after the OS supplies the listing. Do not invent a
  // directory entry or a watcher event: the next independent read must decide.
  function afterListing(method: "createDiscoveryView" | "createValidationView", name: string, change: () => void) {
    const make = host[method].bind(host);
    const move = vi.fn(change);
    vi.spyOn(host, method).mockImplementation(() => {
      const view = make();
      const read = view.readDirectory.bind(view);
      return {
        ...view,
        readDirectory(directory: string) {
          const entries = read(directory);
          if (path.resolve(directory) === file(name) && !move.mock.calls.length) move();
          return entries;
        },
      };
    });
    return move;
  }
  return { file, resolve, overlay, afterListing, previous: path.join(temp, "previous") };
}

test("a package replacing a file between the two discovery walks gets its own project", () => {
  const { file, resolve, afterListing, previous } = fixture();
  fs.mkdirSync(file("apps"));
  const catalog = file("apps/catalog");
  fs.writeFileSync(catalog, "placeholder");
  const change = afterListing("createDiscoveryView", "apps", () => {
    fs.renameSync(catalog, previous);
    fs.mkdirSync(catalog);
    fs.writeFileSync(file("apps/catalog/package.json"), JSON.stringify({ name: "catalog", private: true }));
    fs.writeFileSync(file("apps/catalog/cart.ts"), "export class Cart {}");
  });
  const world = resolve();
  expect(change).toHaveBeenCalledOnce();
  expect(world.receipt.validate().isCurrent).toBe(true);
  expect(world.sourceWorldRevision).toBe(resolve().sourceWorldRevision);
  const sources = (name: string) => world.projects.find(project => project.projectKey === name)?.sourceFiles.map(f => f.path);
  expect(sources("catalog")).toContain("cart.ts");
  expect(sources("store")).not.toContain("apps/catalog/cart.ts");
});

test("an open draft cannot keep a directory alive after its listing during validation", () => {
  const { file, resolve, overlay, afterListing, previous } = fixture(true);
  const world = resolve();
  expect(world.projects[0]?.sourceFiles.map(f => f.path)).toContain("views/edit.html");
  const move = afterListing("createValidationView", "views", () => fs.renameSync(file("views"), previous));
  const check = world.receipt.validate();
  expect(move).toHaveBeenCalledOnce();
  expect(overlay.fileExists(file("views/edit.html"))).toBe(true);
  expect(check.isCurrent).toBe(false);
  expect(check.changedFacets).toContain("directory-existence");
  expect(resolve().projects[0]?.sourceFiles.map(f => f.path)).not.toContain("views/edit.html");
});
