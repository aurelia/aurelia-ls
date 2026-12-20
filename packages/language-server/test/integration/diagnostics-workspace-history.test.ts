import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import type { CodeAction, LocationLink } from "vscode-languageserver/node";
import { assignmentHistory } from "../../../../scripts/application-histories/assignments.mjs";
import { stageAssignments } from "../../../../scripts/application-histories/stage-assignments.mjs";
import {
  changeDocument, createFixture, fileUri, initialize, observeDiagnosticRefreshes, openDocument, positionAt,
  startServer, waitForExit,
} from "./helpers/lsp-harness.js";

function stageProject() {
  const root = createFixture({});
  stageAssignments(root);
  return root;
}

const binding = 'value.bind="title"';
const fieldEnd = 'id="title-field">';

function missingMember(text: string, name: string) {
  const anchor = name === "title" ? binding : name;
  expect(text.split(anchor), `Expected one ${anchor}`).toHaveLength(2);
  const offset = text.indexOf(anchor) + anchor.indexOf(name);
  return {
    code: "missing-expression-member",
    source: "aurelia",
    message: expect.stringContaining(name),
    range: { start: positionAt(text, offset), end: positionAt(text, offset + name.length) },
  };
}

test("explicit pulls follow a closed owner change through a dirty assignment form, repair and undo", async () => {
  const root = stageProject();
  const assignment = "src/routes/task-item-list-route.html";
  const review = "src/routes/review-item-list-route.html";
  const owner = path.join(root, "src/routes/task-item-list-route.ts");
  const uri = fileUri(root, assignment);
  const peerUri = fileUri(root, review);
  const { connection, child, dispose, getStderr, pullDiagnosticReport } = startServer(root);
  const expectFull = async (target: string, previous: string | undefined, text: string, ...names: string[]) => {
    const report = await pullDiagnosticReport(target, previous);
    if (report.kind !== "full") throw new Error(`Expected updated diagnostics for ${target}`);
    expect(report.resultId).not.toBe(previous);
    expect(report.items).toHaveLength(names.length);
    for (const name of names) {
      expect(report.items).toContainEqual(expect.objectContaining(missingMember(text, name)));
    }
    return report.resultId;
  };
  try {
    const html = readFileSync(path.join(root, assignment), "utf8");
    const peer = readFileSync(path.join(root, review), "utf8");
    const script = readFileSync(owner, "utf8");
    expect(script.match(/\btitle\b/g)).toHaveLength(2);
    expect(peer).toContain(binding);
    const draft = html.replace(fieldEnd, fieldEnd + '<small>📎 ${previewMissing}</small>');
    const peerDraft = peer.replace(fieldEnd, fieldEnd + '<small>${reviewMissing}</small>');
    const repaired = draft.replace(binding, 'value.bind="headline"');

    await initialize(connection, child, getStderr, root, { diagnostics: {} });
    openDocument(connection, uri, "html", html);
    const initial = await expectFull(uri, undefined, html);

    // The marker proves the convention-based template is analyzed, not just free of errors.
    changeDocument(connection, uri, draft, 2);
    const marked = await expectFull(uri, initial, draft, "previewMissing");
    expect(await pullDiagnosticReport(uri, marked)).toMatchObject({
      kind: "unchanged", resultId: marked, retainedItems: [missingMember(draft, "previewMissing")],
    });

    // No watcher notification or HTML version change. Only the next explicit pull is under test.
    writeFileSync(owner, script.replace(/\btitle\b/g, "headline"));
    const broken = await expectFull(uri, marked, draft, "previewMissing", "title");
    openDocument(connection, peerUri, "html", peerDraft);
    await expectFull(peerUri, undefined, peerDraft, "reviewMissing");

    // The surviving marker moves three UTF-16 units. Check its exact span before undo can hide drift.
    changeDocument(connection, uri, repaired, 3);
    const fixed = await expectFull(uri, broken, repaired, "previewMissing");
    changeDocument(connection, uri, draft, 4);
    const undone = await expectFull(uri, fixed, draft, "previewMissing", "title");
    writeFileSync(owner, script);
    const restored = await expectFull(uri, undone, draft, "previewMissing");
    changeDocument(connection, peerUri, peer, 2);
    changeDocument(connection, uri, html, 5);
    await expectFull(uri, restored, html);
    expect(readFileSync(path.join(root, assignment), "utf8")).toBe(html);
    expect(readFileSync(path.join(root, review), "utf8")).toBe(peer);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

test("watched saves retire a held repair and move diagnostics across the assignment list and detail independently", async () => {
  const root = stageProject();
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const list = "src/routes/task-item-list-route.html";
  const detail = "src/routes/task-item-detail-route.html";
  const review = "src/routes/review-item-list-route.html";
  const owner = "src/routes/task-item-list-route.ts";
  const dependency = "src/task-item-browse-state.ts";
  const history = assignmentHistory(read);
  const documents = new Map([list, detail, review].map(file => [
    file, { text: read(file), uri: fileUri(root, file), version: 1, resultId: undefined as string | undefined },
  ]));
  const { connection, child, dispose, getStderr, pullDiagnosticReport } = startServer(root);
  const signals = observeDiagnosticRefreshes();
  const method = "projectLabelForTaskItem";
  let held: CodeAction | undefined;
  try {
    await initialize(connection, child, getStderr, root, { diagnostics: signals });
    for (const doc of documents.values()) openDocument(connection, doc.uri, "html", doc.text);

    for (const { id, saved, drafts } of history) {
      const cursor = signals.events.length;
      const changes = [];
      for (const file of [list, detail, owner, dependency]) {
        if (read(file) !== saved[file]) {
          writeFileSync(path.join(root, file), saved[file]);
          changes.push({ uri: fileUri(root, file), type: 2 });
        }
        const doc = documents.get(file);
        const text = drafts[file] ?? saved[file];
        if (doc && doc.text !== text) {
          doc.text = text;
          changeDocument(connection, doc.uri, text, ++doc.version);
        }
      }
      if (changes.length) await connection.sendNotification("workspace/didChangeWatchedFiles", { changes });
      // Nothing should need to query the project to trigger a refresh. In the
      // owner and dependency steps no visible document version has changed.
      if (id !== "initial") {
        const events = await signals.waitForRefreshAfter(cursor);
        if (id === "owner" || id === "dependency") {
          expect(events).toContainEqual(expect.objectContaining({
            kind: "analysisChanged",
            params: expect.objectContaining({ changedSourceUris: [fileUri(root, id === "owner" ? owner : dependency)] }),
          }));
        }
      }

      for (const [file, doc] of documents) {
        const expected = [];
        if (file === list) {
          if (id === "owner") expected.push("title");
          if (["draft", "owner", "repair"].includes(id)) expected.push("previewMissing");
          if (id === "dependency") expected.push(method);
        }
        if (file === detail && (id === "dependency" || id === "list")) expected.push(method);
        const report = await pullDiagnosticReport(doc.uri, doc.resultId);
        doc.resultId = report.resultId;
        const items = report.kind === "full" ? report.items : report.retainedItems;
        expect(items, id + " " + file).toHaveLength(expected.length);
        for (const name of expected) expect(items).toContainEqual(expect.objectContaining(missingMember(doc.text, name)));
      }

      if (id === "owner") {
        const doc = documents.get(list)!;
        const at = positionAt(doc.text, doc.text.indexOf(binding) + binding.indexOf("title"));
        const actions = await connection.sendRequest<CodeAction[]>("textDocument/codeAction", {
          textDocument: { uri: doc.uri }, range: { start: at, end: at }, context: { diagnostics: [] },
        });
        held = actions.find(action => action.title.includes("title"));
        expect(held).toBeDefined();
        const current = await connection.sendRequest<CodeAction>("codeAction/resolve", held);
        expect(current.edit?.documentChanges).toMatchObject([{
          textDocument: { uri: fileUri(root, owner) }, edits: [{ newText: expect.stringContaining("title") }],
        }]);
      }
      if (id === "repair" || id === "restore") {
        const resolved = await connection.sendRequest<CodeAction>("codeAction/resolve", held);
        expect(resolved.edit).toBeUndefined();
        expect(resolved.data).toMatchObject({ semanticRuntime: { resolve: {
          refusal: { kind: "semanticPlanNoLongerMatches" },
        } } });
      }
      if (id === "initial" || id === "complete" || id === "restore") {
        // A quiet file isn't enough: navigation must return to the exact declaration.
        for (const file of [list, review]) {
          const doc = documents.get(file)!;
          const name = file === list && id === "complete" ? "topic" : "title";
          const start = doc.text.indexOf('value.bind="' + name + '"');
          expect(start).toBeGreaterThan(0);
          const targets = await connection.sendRequest<LocationLink[]>("textDocument/definition", {
            textDocument: { uri: doc.uri }, position: positionAt(doc.text, start + binding.indexOf("title")),
          });
          const script = file.replace(/\.html$/, ".ts");
          const text = read(script);
          const field = text.indexOf(name + ": string");
          expect(field).toBeGreaterThan(0);
          expect(targets).toMatchObject([{
            targetUri: fileUri(root, script),
            targetSelectionRange: { start: positionAt(text, field), end: positionAt(text, field + name.length) },
          }]);
        }
      }
    }
    for (const [file, text] of Object.entries(history[0].saved)) expect(read(file)).toBe(text);
    expect(read(review)).toBe(documents.get(review)!.text);
  } finally {
    dispose();
    child.kill("SIGKILL");
    await waitForExit(child);
    rmSync(root, { recursive: true, force: true });
  }
}, 180_000);
