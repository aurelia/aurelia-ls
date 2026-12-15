import { cpSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import {
  changeDocument, createFixture, fileUri, initialize, openDocument, positionAt, startServer, waitForExit,
} from "./helpers/lsp-harness.js";

const seed = path.resolve(import.meta.dirname, "../../../../fixtures/projects-and-milestones");
const conventions = path.resolve(import.meta.dirname,
  "../../../semantic-runtime/fixtures/pressure/app-pattern-convention-minimal-app/vite.config.ts");

function stageProject() {
  // Keep the curated app's checkout-relative Aurelia dependencies when staging outside the repo.
  const config = JSON.parse(readFileSync(path.join(seed, "tsconfig.json"), "utf8"));
  const paths: Record<string, string[]> = config.compilerOptions.paths;
  for (const [name, targets] of Object.entries(paths)) {
    paths[name] = targets.map(target => realpathSync(path.resolve(seed, target)).replaceAll("\\", "/"));
  }
  const root = createFixture({
    "index.html": readFileSync(path.join(seed, "index.html"), "utf8"),
    "package.json": readFileSync(path.join(seed, "package.json"), "utf8"),
    "tsconfig.json": JSON.stringify(config),
    "vite.config.ts": readFileSync(conventions, "utf8"),
  });
  cpSync(path.join(seed, "src"), path.join(root, "src"), { recursive: true });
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
