import type { CancellationToken, Disposable, Uri } from "vscode";
import { expect, test } from "vitest";
import type { ClientContext } from "../../../out/core/context.js";
import { createRouterGuide, ROUTER_GUIDE_URI } from "../../../out/features/commands/router-guide.js";
import { createVscodeApi } from "../../helpers/vscode-stub.js";

function harness() {
  const { vscode, recorded } = createVscodeApi();
  const contributions: Disposable[] = [];
  const open = createRouterGuide({ vscode } as unknown as ClientContext, item => {
    contributions.push(item);
    return item;
  });
  return { vscode, recorded, open, dispose: () => contributions.forEach(item => item.dispose()) };
}

test.each([
  ["start", "# Review a router migration"],
  ["destinations", "## Check the destination in each placement"],
  ["addresses", "## Test the old link and the old address separately"],
  ["uncertainty", "## When the review cannot decide"],
  ["changes", "## Changed can remain after an edit"],
] as const)("opens the local %s section at its heading in a pinned editor", async (topic, heading) => {
  const { recorded, open } = harness();
  expect(await open(topic, () => true)).toBe(true);
  const { doc, opts } = recorded.shownDocuments[0]!;
  expect(doc.uri.toString()).toBe(ROUTER_GUIDE_URI);
  expect(doc.uri.path).toMatch(/\.md$/u);
  const line = doc.getText().split("\n").indexOf(heading);
  expect(line).toBeGreaterThanOrEqual(0);
  expect(opts).toMatchObject({ preview: false, selection: { start: { line, character: 0 } } });
  for (const phrase of ["a46dfd2565", "1f1641b78b", "Aurelia: Review Router Migration to #2595",
    "Aurelia: Review Router Migration to 2.0", "2.0 candidate at `5e3888dfe6`", "earlier 2.0 preview at", "5ca34bb1f0", "read-only review",
    "old link opens Report", "old address opens Archive", "Undo once", "Recheck Project"]) {
    expect(doc.getText()).toContain(phrase);
  }
  expect(doc.getText()).not.toMatch(/(?:https?|command|file):/iu);
});

test("the guide accepts no arbitrary topic, resource or query, even if the request uses the guide scheme", async () => {
  const { vscode, recorded, open, dispose } = harness();
  const { provider } = recorded.contentProviders[0]!;
  const read = (path: string, cancelled = false) => provider.provideTextDocumentContent(
    vscode.Uri.parse(path) as unknown as Uri, { isCancellationRequested: cancelled } as CancellationToken,
  );
  expect(await open("constructor" as never, () => true)).toBe(false);
  expect(recorded.openedDocuments).toHaveLength(0);
  expect(await read(ROUTER_GUIDE_URI, true)).toBeUndefined();
  for (const uri of [ROUTER_GUIDE_URI + "?source=other", ROUTER_GUIDE_URI + "#changes",
    "aurelia-router-guide://other/Router%20Migration.md", "aurelia-router-guide:/another.md"]) {
    expect(await read(uri)).toBeUndefined();
  }
  dispose();
  expect(recorded.contentProviders).toHaveLength(0);
  expect(await read(ROUTER_GUIDE_URI)).toBeUndefined();
  expect(await open("start", () => true)).toBe(false);
});

test.each(["cancelled", "disposed", "wrong URI", "wrong text", "closed", "dirty"])(
  "never takes focus after a superseded or invalidated guide open: %s", async outcome => {
    const { vscode, recorded, open, dispose } = harness();
    expect(await open("start", () => false)).toBe(false);
    expect(recorded.openedDocuments).toHaveLength(0);
    const load = vscode.workspace.openTextDocument;
    vscode.workspace.openTextDocument = async uri => {
      const doc = await load(uri);
      if (outcome === "wrong URI") return { ...doc, uri: vscode.Uri.parse("file:///other.md") };
      if (outcome === "wrong text") return { ...doc, getText: () => "not the extension guide" };
      return { ...doc, isClosed: outcome === "closed", isDirty: outcome === "dirty" };
    };
    let active = true;
    const pending = open("addresses", () => active);
    if (outcome === "cancelled") active = false;
    if (outcome === "disposed") dispose();
    expect(await pending).toBe(false);
    expect(recorded.shownDocuments).toHaveLength(0);
  },
);
