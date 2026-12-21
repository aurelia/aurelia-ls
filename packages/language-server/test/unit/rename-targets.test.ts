import { linkSync, realpathSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { renameTargetProblem } from "../../src/handlers/rename-targets.js";
import { AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA } from "../../src/protocol.js";
import { WorkspaceDocumentUris } from "../../src/utils/document-uri.js";
import { createFixture, fileUri } from "../integration/helpers/lsp-harness.js";
import { createTestOperation } from "./test-request-guard.js";

test("edits need one owner and a physical target in that app, not just a readable workspace path", async () => {
  const root = createFixture({
    "app/main.ts": "", "app/allowed.html": "", "app/shared.html": "", "app/excluded/file.html": "",
    "app/nested/file.html": "", "sibling/file.html": "",
  });
  try {
    symlinkSync(path.join(root, "sibling"), path.join(root, "app/alias"), process.platform === "win32" ? "junction" : "dir");
    const documentUris = new WorkspaceDocumentUris();
    documentUris.configure(fileUri(root, "."), [fileUri(root, "app/excluded")]);
    const origin = fileUri(root, "app/main.ts");
    const project = { projectKey: "app", projectRootDir: path.join(root, "app") };
    const other = { projectKey: "other", projectRootDir: path.join(root, "app/nested") };
    const competing: string[] = [];
    const operation = createTestOperation({
      authoredSourceOwnership: (uri: string) => ({
        value: { owners: uri.endsWith("/shared.html") ? [project, other] : uri.includes("/nested/") ? [other] : [project] },
      }),
    });
    const check = (target: string, version: number | null = null) =>
      renameTargetProblem({ documentUris, presentations: {
        editBlockers: () => competing.map(uri => ({ sourceUri: uri, editorUri: uri, reason: "duplicate" })),
      } }, operation, origin, {
        aureliaRename: { selectionKey: "selection", planKey: "proof", preservedAliases: null },
        aureliaWorkspaceEditTransaction: {
          schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA,
          documents: [{
            uri: fileUri(root, target), contentRevision: "same", version,
            physicalPath: version == null ? realpathSync.native(path.join(root, target)) : null,
          }],
        },
      });
    expect(await check("app/allowed.html")).toBeNull();
    competing.push(fileUri(root, "app/nested/file.html"));
    expect(await check("app/allowed.html")).toBeNull();
    competing.push(fileUri(root, "app/shared.html"));
    expect(await check("app/allowed.html")).toContain("shared.html");
    competing.length = 0;
    const linked = path.join(root, "sibling/peer.html");
    linkSync(path.join(root, "app/allowed.html"), linked);
    expect(await check("app/allowed.html")).toContain("hard links");
    unlinkSync(linked);
    expect(await check("app/allowed.html")).toBeNull();
    expect(await check("app/new.html", 1)).toBeNull();
    expect(await check("app/excluded/file.html")).toContain("outside this project");
    expect(await check("sibling/file.html")).toContain("outside this project");
    expect(await check("app/nested/file.html")).toContain("exclusively");
    expect(await check("app/shared.html")).toContain("exclusively");
    expect(await check("app/alias/file.html")).toContain("physical alias");
    expect(await check("app/alias/new.html", 1)).toContain("folder");

    // The edit already captured a closed file. Losing it while the project
    // lookup is pending must not reclassify it as a new, unsaved document.
    const pending = check("app/allowed.html");
    unlinkSync(path.join(root, "app/allowed.html"));
    expect(await pending).toContain("no longer available");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
