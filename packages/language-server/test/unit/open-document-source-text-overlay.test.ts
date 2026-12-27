import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, test, vi } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
  SemanticRuntimeProjectInputCurrentnessMode,
  SemanticRuntimeProjectInputReadKind,
} from "@aurelia-ls/semantic-runtime";

import {
  OpenDocumentSourceTextOverlay,
  type OpenTextDocumentListener,
  type OpenTextDocumentStore,
} from "../../src/runtime/open-document-source-text-overlay.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";
import { WatchedFileValues } from "../../src/runtime/watched-file-values.js";

class DirectDocumentStore implements OpenTextDocumentStore {
  private readonly documents = new Map<string, TextDocument>();
  private readonly openListeners: OpenTextDocumentListener[] = [];
  private readonly changeListeners: OpenTextDocumentListener[] = [];
  private readonly closeListeners: OpenTextDocumentListener[] = [];
  getCalls = 0;
  allCalls = 0;
  allDocumentsVisited = 0;

  add(document: TextDocument): void {
    const wasOpen = this.documents.has(document.uri);
    this.documents.set(document.uri, document);
    if (!wasOpen) {
      for (const listener of this.openListeners) listener({ document });
    }
    for (const listener of this.changeListeners) listener({ document });
  }

  remove(uri: string): void {
    const document = this.documents.get(uri);
    this.documents.delete(uri);
    if (document != null) {
      for (const listener of this.closeListeners) listener({ document });
    }
  }

  get(uri: string): TextDocument | undefined {
    this.getCalls += 1;
    return this.documents.get(uri);
  }

  all(): readonly TextDocument[] {
    this.allCalls += 1;
    this.allDocumentsVisited += this.documents.size;
    return [...this.documents.values()];
  }

  onDidOpen(listener: OpenTextDocumentListener): void {
    this.openListeners.push(listener);
  }

  onDidChangeContent(listener: OpenTextDocumentListener): void {
    this.changeListeners.push(listener);
  }

  onDidClose(listener: OpenTextDocumentListener): void {
    this.closeListeners.push(listener);
  }
}

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    fs.rmSync(root, { force: true, recursive: true });
  }
});

describe("OpenDocumentSourceTextOverlay", () => {
  test("existence continuity is one direct script presentation, not a path or a version", () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "editor-grant-")));
    temporaryRoots.push(root);
    const file = path.join(root, "page.ts");
    fs.writeFileSync(file, "disk");
    const uris = new WorkspaceDocumentUris();
    uris.configure(pathToFileURL(root).href);
    const store = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay(store, uris);
    const document = TextDocument.create(uris.uriForHostPath(file), "typescript", 1, "draft");
    const grant = () => overlay.authorityForRead({ kind: SemanticRuntimeProjectInputReadKind.FileExistence, fileName: file });
    store.add(document);
    const first = grant();
    expect(first?.mode).toBe(SemanticRuntimeProjectInputCurrentnessMode.PushObserved);
    expect(grant()).toBe(first);
    store.add(TextDocument.update(document, [{ text: "draft" }], 2));
    const next = grant();
    expect(next).not.toBe(first);
    store.remove(document.uri);
    expect(grant()).toBeNull();
    store.add(document);
    const reopened = grant();
    expect(reopened).not.toBe(next);
    expect(grant()).toBe(reopened);
    const alias = document.uri.replace("page.ts", "%70age.ts");
    store.add(TextDocument.create(alias, "typescript", 2, "other draft"));
    expect(grant()).not.toBe(reopened);
    store.remove(alias);
    expect(grant()).not.toBe(reopened);
    const before = grant();
    overlay.reindexOpenDocuments();
    expect(grant()).not.toBe(before);
  });

  test("diagnostic demand belongs only to one still-open, unchanged template presentation", () => {
    const root = path.resolve("workspace/open-document-overlay");
    const file = path.join(root, "app.html");
    const script = path.join(root, "app.ts");
    const uris = new WorkspaceDocumentUris();
    uris.configure(pathToFileURL(root).href);
    const documents = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay(documents, uris);
    const view = TextDocument.create(uris.uriForHostPath(file), "html", 1, "<p>initial</p>");
    const identity = () => overlay.activeTemplateIdentity(file);
    expect(identity()).toBeNull();
    documents.add(view);
    const initial = identity();
    expect(initial).toEqual({});
    documents.add(TextDocument.create(uris.uriForHostPath(script), "typescript", 1, "export class App {}"));
    expect(identity()).toBe(initial);
    expect(overlay.activeTemplateIdentity(script)).toBeNull();
    documents.add(TextDocument.update(view, [{ text: "<p>updated</p>" }], 2));
    const edited = identity();
    expect(edited).not.toBe(initial);
    expect(edited).not.toBeNull();
    documents.remove(view.uri);
    expect(identity()).toBeNull();
    documents.add(view);
    expect(identity()).not.toBe(edited);
    expect(identity()).not.toBeNull();
    const alias = view.uri.replace("app.html", "%61pp.html");
    documents.add(TextDocument.create(alias, "html", 1, "<p>different</p>"));
    expect(identity()).toBeNull();
  });

  test("resolves a filesystem host path through the workspace URI projection", () => {
    const root = path.resolve("workspace/open-document-overlay");
    const fileName = path.join(root, "src/app.ts");
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure(pathToFileURL(root).toString());
    const documents = new DirectDocumentStore();
    documents.add(TextDocument.create(
      documentUris.uriForHostPath(fileName),
      "typescript",
      1,
      "export const openValue = true;",
    ));
    const overlay = new OpenDocumentSourceTextOverlay(documents, documentUris);

    expect(overlay.fileExists(fileName)).toBe(true);
    expect(overlay.readFile(fileName)).toBe("export const openValue = true;");
    expect(documents.getCalls).toBe(2);
    expect(documents.allCalls).toBe(1);
  });

  test("rejects absent dependency leaves without building host keys, projecting URIs or probing the store", () => {
    const root = path.resolve("workspace/open-document-overlay");
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure(pathToFileURL(root).toString());
    const documents = new DirectDocumentStore();
    documents.add(TextDocument.create(
      documentUris.uriForHostPath(path.join(root, "src/app.ts")),
      "typescript",
      1,
      "export class App {}",
    ));
    const overlay = new OpenDocumentSourceTextOverlay(documents, documentUris);

    const lookup = vi.spyOn(documentUris, "hostFileLookupKey");
    const project = vi.spyOn(documentUris, "uriForHostPath");
    for (let index = 0; index < 2_000; index += 1) {
      const dependency = path.join(root, "node_modules", `dependency-${index}.d.ts`);
      expect(overlay.fileExists(dependency)).toBeUndefined();
      expect(overlay.readFile(dependency)).toBeUndefined();
      expect(overlay.authorityForRead({
        kind: SemanticRuntimeProjectInputReadKind.FileContent, fileName: dependency,
      })).toBeNull();
    }

    expect(lookup.mock.calls.length).toBe(0);
    expect(project.mock.calls.length).toBe(0);
    expect(documents.getCalls).toBe(0);
    expect(documents.allCalls).toBe(1);
    expect(documents.allDocumentsVisited).toBe(1);

    // Neither physical existence nor an earlier miss decides a future read.
    const file = path.join(root, "node_modules", "dependency-0.d.ts");
    const uri = pathToFileURL(file).href.replace(/dependency-0\.d\.ts$/u, "%64ependency-0.d.ts");
    documents.add(TextDocument.create(uri, "typescript", 1, "draft"));
    expect(overlay.readFile(file)).toBe("draft");
    expect(overlay.fileExists(file)).toBe(true);
    expect(overlay.authorityForRead({
      kind: SemanticRuntimeProjectInputReadKind.FileContent, fileName: file,
    })?.mode).toBe(SemanticRuntimeProjectInputCurrentnessMode.PushObserved);
    documents.remove(uri);
    project.mockClear();
    lookup.mockClear();
    expect(overlay.readFile(file)).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
    expect(project).not.toHaveBeenCalled();
  });

  test("keeps a shared leaf until the last distinct editor path and spelling close", () => {
    const root = path.resolve("workspace/open-document-overlay");
    const uris = new WorkspaceDocumentUris();
    uris.configure(pathToFileURL(root).href);
    const store = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay(store, uris);
    const file = (dir: string) => path.join(root, dir, "index.ts");
    const first = uris.uriForHostPath(file("first"));
    const second = uris.uriForHostPath(file("second"));
    const alias = second.replace(/index\.ts$/u, "%69ndex.ts");
    const open = (uri: string, value: string) => store.add(TextDocument.create(uri, "typescript", 1, value));
    open(first, "one");
    open(second, "two");
    open(alias, "alias");
    open(uris.uriForHostPath(path.join(root, "active.ts")), "another leaf");
    overlay.reindexOpenDocuments();
    expect(overlay.readFile(file("third"))).toBeUndefined();
    expect(overlay.readFile(file("first"))).toBe("one");
    store.remove(first);
    expect(overlay.readFile(file("second"))).toBe("alias");
    store.remove(alias);
    expect(overlay.readFile(file("second"))).toBe("two");
    store.remove(second);
    const lookup = vi.spyOn(uris, "hostFileLookupKey");
    expect(overlay.readFile(file("first"))).toBeUndefined();
    expect(lookup).not.toHaveBeenCalled();
  });

  test("keeps encoded UNC dependencies readable through mixed separators and final dot segments", () => {
    // Excluded dependencies can supply text but don't consult a physical network location.
    const root = "file://server/share/root";
    const uris = new WorkspaceDocumentUris();
    uris.configure(root, [root + "/shared"]);
    const store = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay(store, uris);
    store.add(TextDocument.create(root + "/shared/%69ndex.ts", "typescript", 1, "draft"));
    for (const suffix of ["", "/.", "/temporary/.."]) {
      expect(overlay.readFile("//SERVER/share/root/shared\\INDEX.ts" + suffix)).toBe("draft");
    }
  });

  test("still discovers new and replaced buffers from a measurement store without events", () => {
    const root = path.resolve("workspace/open-document-overlay");
    const uris = new WorkspaceDocumentUris();
    uris.configure(pathToFileURL(root).href);
    const store = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay({
      get: store.get.bind(store), all: store.all.bind(store),
    } as OpenTextDocumentStore, uris);
    const file = path.join(root, "new.html");
    const uri = uris.uriForHostPath(file);
    expect(overlay.readFile(file)).toBeUndefined();
    store.add(TextDocument.create(uri, "html", 1, "new"));
    expect(overlay.readFile(file)).toBe("new");
    store.add(TextDocument.create(uri, "html", 2, "edited"));
    expect(overlay.readFile(file)).toBe("edited");
  });

  test("an indexed document outside this workspace cannot grant host or push authority", () => {
    const root = path.resolve("workspace/open-document-overlay");
    const uris = new WorkspaceDocumentUris();
    uris.configure(pathToFileURL(root).href);
    const outside = path.join(root, "..", "sibling", "other.ts");
    const store = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay(store, uris);
    store.add(TextDocument.create(uris.uriForHostPath(outside), "typescript", 1, "other draft"));
    expect(overlay.readFile(outside)).toBeUndefined();
    expect(overlay.fileExists(outside)).toBeUndefined();
    expect(overlay.authorityForRead({
      kind: SemanticRuntimeProjectInputReadKind.FileContent, fileName: outside,
    })).toBeNull();
  });

  test("resolves host paths in a remote workspace URI space", () => {
    const documentUri = "vscode-remote://ssh-remote%2Bdev/home/user/my%20app/src/app.ts";
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure("vscode-remote://ssh-remote+dev/home/user/my%20app");
    const fileName = documentUris.hostPath(documentUri)!;
    const documents = new DirectDocumentStore();
    documents.add(TextDocument.create(documentUri, "typescript", 1, "export class App {}"));
    const overlay = new OpenDocumentSourceTextOverlay(documents, documentUris);

    expect(overlay.readFile(fileName)).toBe("export class App {}");
    expect(overlay.readFile("/home/user/my app/src/app.ts")).toBe("export class App {}");
  });

  test("shares one live same-workspace dependency in either direction without granting URI or push authority", () => {
    // Only the dependency is linked here. A linked workspace adds another invalidation path.
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aurelia-linked-source-")));
    temporaryRoots.push(root);
    const uris = new WorkspaceDocumentUris();
    uris.configure(pathToFileURL(root).href);
    const store = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay(store, uris);
    const host = new NodeSemanticRuntimeProjectInputHost(overlay);
    const authority = new SemanticRuntimeProjectInputAuthority(host, overlay);
    for (const dir of ["first", "second"]) {
      fs.mkdirSync(path.join(root, dir));
      fs.writeFileSync(path.join(root, dir, "state.ts"), dir);
    }
    const link = (name: string, dir: string) => fs.symlinkSync(
      path.join(root, dir), path.join(root, name), process.platform === "win32" ? "junction" : "dir",
    );
    link("alias", "first");
    link("other-alias", "first");
    const file = (name: string) => path.join(root, name, "state.ts");
    const uri = (name: string) => uris.uriForHostPath(file(name));
    store.add(TextDocument.create(uri("alias"), "typescript", 1, "unsaved"));
    expect(overlay.openDocument(uri("first"))).toBeNull();
    expect(overlay.linkedPresentationUri(file("first"))).toBeDefined();
    expect(overlay.fileExists(file("first"))).toBeUndefined();
    const read = authority.captureExactFileContentRead(file("first"));
    expect(read.currentnessAuthority.mode).toBe(SemanticRuntimeProjectInputCurrentnessMode.PullValidated);
    expect(host.readFile(file("first"))).toBe("unsaved");
    expect(host.readFile(file("second"))).toBe("second");
    store.add(TextDocument.create(uri("alias"), "typescript", 2, "edited"));
    expect(read.validateObservedValue().isCurrent).toBe(false);
    store.add(TextDocument.create(uri("other-alias"), "typescript", 1, "conflict"));
    expect(new Set(overlay.editBlockers().map(x => x.sourceUri))).toEqual(new Set([uri("alias"), uri("other-alias"), uri("first")]));
    expect(overlay.inspect(uri("alias"))).toMatchObject({ shared: true, issue: null });
    expect(overlay.synchronizedInputs(store.get(uri("alias"))!, file("alias")).competingAlias).toBe(true);
    expect(host.readFile(file("first"))).toBe("first");
    expect(host.readFile(file("alias"))).toBe("edited");
    expect(host.readFile(file("other-alias"))).toBe("conflict");
    store.remove(uri("other-alias"));
    expect(overlay.editBlockers()).toEqual([]);
    expect(overlay.linkState(store.get(uri("alias"))!)).toBe("original");
    expect(host.readFile(file("first"))).toBe("edited");
    const locatorRead = authority.captureExactFileContentRead(file("alias"));
    expect(locatorRead.currentnessAuthority.mode).toBe(SemanticRuntimeProjectInputCurrentnessMode.PullValidated);
    fs.unlinkSync(path.join(root, "alias"));
    link("alias", "second");
    expect(locatorRead.validateObservedValue().isCurrent).toBe(false);
    const stale = TextDocument.create(uri("alias"), "typescript", 3, "old buffer");
    store.add(stale);
    expect(overlay.openDocument(uri("alias"))).toBe(stale);
    expect(overlay.linkState(stale)).toBe("changed");
    expect(overlay.inspect(uri("alias"))).toMatchObject({ issue: "retargeted-presentation" });
    expect(overlay.watchedInputs(uri("alias"), file("alias"))).toEqual([file("alias"), file("first")]);
    expect(overlay.editBlockers()).toEqual(["alias", "first"].map(name => ({
      sourceUri: uri(name), editorUri: uri("alias"), reason: "retargeted",
    })));
    expect(overlay.linkedPresentationUri(file("alias"))).toBeNull();
    expect(overlay.fileExists(file("alias"))).toBeUndefined();
    expect(host.readFile(file("alias"))).toBe("second");
    expect(host.readFile(file("first"))).toBe("first");
    expect(host.readFile(file("second"))).toBe("second");
    store.remove(uri("alias"));
    // didClose must still invalidate the original target, not grant the new one a stale overlay.
    const closed = overlay.synchronizedInputs(stale, file("alias"));
    expect(overlay.editBlockers()).toEqual([]);
    expect(closed.paths.map(input => uris.key(input))).toEqual([uris.key(file("alias")), uris.key(file("first"))]);
    expect(closed.competingAlias).toBe(false);
    const live = TextDocument.create(uri("second"), "typescript", 1, "new buffer");
    store.add(live);
    expect(host.readFile(file("alias"))).toBe("new buffer");
    expect(overlay.synchronizedInputs(live, file("second")).paths).toContain(file("alias"));
    store.remove(uri("second"));
    expect(host.readFile(file("alias"))).toBe("second");
    expect(store.allCalls).toBe(1);
  });

  test("a logical dependency cannot project unsaved text into an excluded or separate workspace root", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aurelia-linked-roots-"));
    temporaryRoots.push(root);
    const rootA = path.join(root, "app");
    const excluded = path.join(rootA, "excluded");
    const sibling = path.join(root, "sibling");
    fs.mkdirSync(excluded, { recursive: true });
    fs.mkdirSync(sibling);
    const uris = new WorkspaceDocumentUris();
    uris.configure(pathToFileURL(rootA).href, [pathToFileURL(excluded).href]);
    const store = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay(store, uris);
    for (const other of [excluded, sibling]) {
      const link = path.join(rootA, "to-" + path.basename(other));
      const file = path.join(other, "state.ts");
      fs.writeFileSync(file, "disk");
      fs.symlinkSync(other, link, process.platform === "win32" ? "junction" : "dir");
      const locator = path.join(link, "state.ts");
      const uri = uris.uriForHostPath(locator);
      const live = TextDocument.create(uri, "typescript", 1, "unsaved");
      store.add(live);
      expect(overlay.readFile(file)).toBeUndefined();
      expect(overlay.linkedPresentationUri(file)).toBeUndefined();
      expect(overlay.synchronizedInputs(live, locator).paths).toEqual([locator]);
      expect(overlay.readFile(locator)).toBe("unsaved");
      fs.unlinkSync(link);
      fs.symlinkSync(other === excluded ? sibling : excluded, link, process.platform === "win32" ? "junction" : "dir");
      expect(overlay.readFile(locator)).toBeUndefined();
      expect(overlay.openDocument(uri)).toBe(live);
    }
  });

  test("a junction-backed workspace accepts a physical sibling read but reindex never moves an open buffer", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aurelia-workspace-locator-"));
    temporaryRoots.push(root);
    const workspace = path.join(root, "workspace");
    const target = (name: string) => path.join(root, name, "shared", "state.ts");
    for (const name of ["first", "replacement"]) {
      fs.mkdirSync(path.dirname(target(name)), { recursive: true });
      fs.writeFileSync(target(name), "on disk");
    }
    const link = (name: string) => fs.symlinkSync(
      path.join(root, name), workspace, process.platform === "win32" ? "junction" : "dir",
    );
    link("first");
    const uris = new WorkspaceDocumentUris();
    uris.configure(pathToFileURL(workspace).href);
    const store = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay(store, uris);
    const logical = path.join(workspace, "shared", "state.ts");
    const physical = fs.realpathSync.native(target("first"));
    const uri = pathToFileURL(logical).href;
    const document = TextDocument.create(uri, "typescript", 1, "unsaved");
    store.add(document);
    expect(overlay.synchronizedInputs(document, logical).paths).toEqual([logical, physical]);
    expect(overlay.readFile(physical)).toBe("unsaved");
    fs.unlinkSync(workspace);
    link("replacement");
    overlay.reindexOpenDocuments();
    expect(overlay.readFile(fs.realpathSync.native(target("first")))).toBeUndefined();
    expect(overlay.readFile(fs.realpathSync.native(target("replacement")))).toBeUndefined();
    expect(overlay.openDocument(uri)?.getText()).toBe("unsaved");
    store.remove(uri);
    store.add(TextDocument.create(uri, "typescript", 1, "new buffer"));
    expect(overlay.readFile(fs.realpathSync.native(target("replacement")))).toBe("new buffer");
  });

  test("root aliases never authorize a nested link, excluded file or competing editor for repeated writes", () => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aurelia-watch-root-")));
    temporaryRoots.push(root);
    const real = path.join(root, "physical");
    const logical = path.join(root, "logical");
    const type = process.platform === "win32" ? "junction" : "dir";
    fs.mkdirSync(path.join(real, "src"), { recursive: true });
    fs.mkdirSync(path.join(real, "nested"));
    fs.symlinkSync(real, logical, type);
    fs.symlinkSync(path.join(real, "src"), path.join(logical, "link"), type);
    const direct = path.join(logical, "src", "component.ts");
    const alias = path.join(logical, "link", "component.ts");
    const physical = path.join(real, "src", "component.ts");
    const excluded = path.join(logical, "nested", "component.ts");
    fs.writeFileSync(direct, "disk");
    fs.writeFileSync(excluded, "disk");
    const uris = new WorkspaceDocumentUris();
    uris.configure(pathToFileURL(logical).href, [pathToFileURL(path.dirname(excluded)).href]);
    const store = new DirectDocumentStore();
    const host = new WatchedFileValues(uris, new OpenDocumentSourceTextOverlay(store, uris));
    const repeat = (file: string) => host.isRepeatedWrite(file, f => fs.readFileSync(f, "utf8"));
    for (const other of [alias, excluded, physical]) {
      expect(repeat(other)).toBe(false);
      expect(repeat(other)).toBe(false);
    }
    for (const editor of [direct, alias, physical]) {
      expect(repeat(direct)).toBe(false);
      expect(repeat(direct)).toBe(true);
      const uri = pathToFileURL(editor).href;
      store.add(TextDocument.create(uri, "typescript", 1, "unsaved"));
      expect(repeat(direct)).toBe(false);
      expect(repeat(direct)).toBe(false);
      store.remove(uri);
    }
  });

  test("tracks dynamic equivalent remote aliases without caching misses", () => {
    const rootUri = "vscode-remote://ssh-remote+dev/home/user/my%20app";
    const canonicalUri = `${rootUri}/src/app.ts`;
    const equivalentUri = "vscode-remote://ssh-remote%2Bdev/home/user/my%20app/src/app.ts";
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure(rootUri);
    const fileName = documentUris.hostPath(canonicalUri)!;
    const documents = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay(documents, documentUris);

    expect(overlay.readFile(fileName)).toBeUndefined();

    const equivalentV1 = TextDocument.create(
      equivalentUri,
      "typescript",
      1,
      "export const value = 1;",
    );
    documents.add(equivalentV1);
    expect(overlay.readFile(fileName)).toBe("export const value = 1;");

    documents.add(TextDocument.create(
      equivalentUri,
      "typescript",
      2,
      "export const value = 2;",
    ));
    expect(overlay.readFile(fileName)).toBe("export const value = 2;");

    documents.add(TextDocument.create(
      canonicalUri,
      "typescript",
      3,
      "export const value = 3;",
    ));
    expect(overlay.readFile(fileName)).toBe("export const value = 3;");
    expect(overlay.editBlockers().map(x => x.sourceUri)).toEqual([documentUris.uriForHostPath(fileName)]);

    documents.remove(canonicalUri);
    expect(overlay.editBlockers()).toEqual([]);
    expect(overlay.readFile(fileName)).toBe("export const value = 2;");

    documents.remove(equivalentUri);
    expect(overlay.readFile(fileName)).toBeUndefined();
    expect(documents.allCalls).toBe(1);
  });

  test("distinguishes readable, exclusive and current presentations at a reused version", () => {
    const root = path.resolve("workspace/open-document-overlay");
    const uris = new WorkspaceDocumentUris();
    uris.configure(pathToFileURL(root).href);
    const store = new DirectDocumentStore();
    const overlay = new OpenDocumentSourceTextOverlay(store, uris);
    const file = path.join(root, "queue.html");
    const first = pathToFileURL(file).href;
    const second = first.replace("queue.html", "%71ueue.html");
    const third = first.replace("queue.html", "q%75eue.html");
    const open = (uri: string, value: string) => store.add(TextDocument.create(uri, "html", 1, value));
    expect(overlay.watchedInputs(first, file)).toBeNull();
    open(first, "old");
    const pending = overlay.capture(first);
    expect(overlay.inspect(third)).toMatchObject({ issue: null, shared: false, editor: { uri: first } });
    expect(overlay.watchedInputs(first, file)).toEqual([]);
    open(second, "new");
    expect(pending.isCurrent()).toBe(false);
    expect(overlay.inspect(first)).toMatchObject({ issue: "conflicting-presentation", conflicts: [first] });
    expect(overlay.inspect(second)).toMatchObject({ issue: null, shared: true, editor: { uri: second } });
    expect(overlay.inspect(third)).toMatchObject({ issue: "conflicting-presentation" });
    open(first, "new");
    expect(overlay.inspect(third)).toMatchObject({ issue: null, shared: true, conflicts: [] });
    expect(overlay.editBlockers()).toHaveLength(1);
    const request = overlay.capture(first);
    store.remove(second);
    expect(request.isCurrent()).toBe(true);
    expect(overlay.editBlockers()).toEqual([]);
    store.remove(first);
    open(first, "new");
    expect(request.isCurrent()).toBe(false);
    expect(store.allCalls).toBe(1);
  });

  test.runIf(process.platform === "win32")("preserves the workspace URI spelling for case-folded host paths", () => {
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure("file:///C:/Workspace/App");
    const documents = new DirectDocumentStore();
    documents.add(TextDocument.create(
      "file:///C:/Workspace/App/src/App.ts",
      "typescript",
      1,
      "export class App {}",
    ));
    const overlay = new OpenDocumentSourceTextOverlay(documents, documentUris);

    expect(overlay.readFile("c:/workspace/app/src/app.ts")).toBe("export class App {}");
  });

  test("keeps an excluded dependency readable without making it authored", () => {
    const root = path.resolve("workspace/open-document-overlay");
    const excludedRoot = path.join(root, "nested");
    const fileName = path.join(excludedRoot, "src/app.ts");
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure(
      pathToFileURL(root).toString(),
      [pathToFileURL(excludedRoot).toString()],
    );
    const documents = new DirectDocumentStore();
    documents.add(TextDocument.create(
      documentUris.uriForHostPath(fileName),
      "typescript",
      1,
      "export class NestedApp {}",
    ));
    const overlay = new OpenDocumentSourceTextOverlay(documents, documentUris);

    expect(documentUris.ownsDocument(documentUris.uriForHostPath(fileName))).toBe(false);
    expect(overlay.fileExists(fileName)).toBe(true);
    expect(overlay.readFile(fileName)).toBe("export class NestedApp {}");
  });

  test("transfers an excluded dependency from push-observed open text back to pull-validated disk on close", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "aurelia-lsp-overlay-"));
    temporaryRoots.push(root);
    const excludedRoot = path.join(root, "shared");
    const fileName = path.join(excludedRoot, "dependency.ts");
    fs.mkdirSync(excludedRoot, { recursive: true });
    fs.writeFileSync(fileName, "export const value = 'disk';\n", "utf8");
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure(
      pathToFileURL(root).toString(),
      [pathToFileURL(excludedRoot).toString()],
    );
    const uri = documentUris.uriForHostPath(fileName);
    const documents = new DirectDocumentStore();
    documents.add(TextDocument.create(
      uri,
      "typescript",
      1,
      "export const value = 'unsaved';\n",
    ));
    const overlay = new OpenDocumentSourceTextOverlay(documents, documentUris);
    const authority = new SemanticRuntimeProjectInputAuthority(
      new NodeSemanticRuntimeProjectInputHost(overlay),
      overlay,
    );
    const first = authority.capture({ projectKey: "app", rootDir: root });

    expect(first.host.readFile(fileName)).toContain("unsaved");
    expect(first.readRegisteredInputs()[0]?.currentnessAuthority.mode)
      .toBe(SemanticRuntimeProjectInputCurrentnessMode.PushObserved);

    documents.remove(uri);
    authority.advance([
      new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.FileValue,
        fileName,
      ),
    ]);
    const second = authority.capture({ projectKey: "app", rootDir: root });

    expect(first.isCurrent()).toBe(false);
    expect(second.host.readFile(fileName)).toContain("disk");
    expect(second.readRegisteredInputs()[0]?.currentnessAuthority.mode)
      .toBe(SemanticRuntimeProjectInputCurrentnessMode.PullValidated);
  });
});
