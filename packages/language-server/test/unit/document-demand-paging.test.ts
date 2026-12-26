import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { NodeSemanticRuntimeProjectInputHost } from "@aurelia-ls/semantic-runtime";
import { routerReviewApp } from "../../../semantic-runtime/test/support/router-review-app.js";
import { SemanticRuntimeLspRequestAbortedError, SemanticRuntimeLspSession } from "../../src/runtime/semantic-runtime-session.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";

test("a sibling read between semantic-token pages cannot deliver a prefix or a generic failure", async () => {
  const { root, save, dispose } = routerReviewApp();
  const line = "<p>${job.title} ${message}</p>\n";
  const count = 90;
  const list = line.repeat(count);
  const note = "<i>${note}</i>";
  save("app.ts", `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    import { List } from './list'; import { Notes } from './notes';
    @customElement({ name: 'desk-app', dependencies: [List, Notes], template: '<job-list></job-list><job-notes></job-notes>' })
    export class App {}
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  save("list.ts", `import { customElement } from '@aurelia/runtime-html'; import template from './list.html';
    @customElement({ name:'job-list', template }) export class List { job = { title:'Queued' }; message = 'Waiting'; }`);
  save("notes.ts", `import { customElement } from '@aurelia/runtime-html'; import template from './notes.html';
    @customElement({ name:'job-notes', template }) export class Notes { note = 'Review'; }`);
  save("list.html", list);
  save("notes.html", note);

  const documentUris = new WorkspaceDocumentUris();
  documentUris.configure(pathToFileURL(root).href);
  const session = new SemanticRuntimeLspSession({
    documentUris,
    projectInputHost: new NodeSemanticRuntimeProjectInputHost(),
    openDocumentMetadata: () => null,
    publishEffect: () => {},
  });
  const read = (file: string, text: string) => session.runRequest(null, async operation => {
    const doc = TextDocument.create(pathToFileURL(path.join(root, file)).href, "html", 1, text);
    await operation.authoredSourceOwnership(doc.uri);
    return operation.templateSemanticTokens(doc);
  });
  try {
    // The second call can replace the app generation while the first
    // consumer still holds its continuation. No edits or synthetic cursors.
    const [first, sibling] = await Promise.allSettled([read("list.html", list), read("notes.html", note)]);
    if (sibling.status === "rejected") throw sibling.reason;
    expect(sibling.value.value.rows).toContainEqual(expect.objectContaining({
      source: expect.objectContaining({ path: "notes.html", start: note.indexOf("note"), end: note.indexOf("note") + 4 }),
    }));

    const complete = await read("list.html", list);
    expect(complete.result).toBe("answered");
    expect(complete.value.rows.length).toBeGreaterThan(500);
    const starts = Array.from({ length: count }, (_, i) => line.length * i + line.indexOf("message"));
    expect(complete.value.rows.filter(row =>
      row.source?.path === "list.html" && list.slice(row.source.start, row.source.end) === "message"
    ).map(row => row.source?.start)).toEqual(starts);

    if (first.status === "fulfilled") {
      expect(first.value.value.rows).toEqual(complete.value.rows);
    } else {
      expect(first.reason).toBeInstanceOf(SemanticRuntimeLspRequestAbortedError);
      expect(first.reason.reason).toBe("stale");
    }
  } finally { await session.dispose(); dispose(); }
}, 60_000);
