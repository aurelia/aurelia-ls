import { performance } from "node:perf_hooks";
import { expect, test, vi } from "vitest";
import type { VscodeApi } from "../../out/vscode-api.js";
import { ActivationTrace } from "../../out/admission-trace.js";
import { readWorkspaceActivationAdmission } from "../../out/workspace-activation.js";
import { createVscodeApi } from "../helpers/vscode-stub.js";

const root = "file:///work/spaced project";
const packageFile = root + "/package.json";
const positive = JSON.stringify({ peerDependencies: { "@aurelia/runtime-html": "^2" } });

test.each([
  [0, 0, 0, 0, undefined], // Electron can expose the API without running its counters.
  [0, 0, 4, 20, undefined],
  [4, 10, 4, 10, undefined],
  [4, 10, 3, 20, undefined],
  [4, 10, 8, 9, undefined],
  [4, 10, NaN, 20, undefined],
  [4, 10, 4, 20, 0],
  [4, 10, 13, 17, 9],
] as const)("activation loop evidence from (%s, %s) to (%s, %s)", (active, idle, endActive, endIdle, expected) => {
  const loop = vi.spyOn(performance, "eventLoopUtilization")
    .mockReturnValueOnce({ active, idle, utilization: 0 })
    .mockReturnValueOnce({ active: endActive, idle: endIdle, utilization: 0 });
  try {
    const trace = new ActivationTrace(30_000);
    trace.enter("search");
    const sample = trace.snapshot();
    expect(sample.stage).toBe("search");
    if (expected == null) expect(sample).not.toHaveProperty("eventLoopActiveMs");
    else expect(sample.eventLoopActiveMs).toBe(expected);
  } finally { loop.mockRestore(); }
});

test("missing loop counters cannot break workspace discovery or its remaining support evidence", async () => {
  const loop = vi.spyOn(performance, "eventLoopUtilization").mockImplementation(() => { throw new Error("unavailable"); });
  try {
    const h = fixture({ [packageFile]: positive });
    const api = h.vscode as unknown as VscodeApi;
    const trace = new ActivationTrace(30_000);
    const admission = await readWorkspaceActivationAdmission(api, api.workspace.workspaceFolders![0]!, [], { trace });
    expect(admission?.evidence).toBe("package-manifest");
    const sample = trace.snapshot();
    expect(sample).not.toHaveProperty("eventLoopActiveMs");
    expect(sample).toMatchObject({ manifestReads: 1, searchResults: 1 });
  } finally { loop.mockRestore(); }
});

function fixture(files: Record<string, string>, openDocuments: { uri: string; languageId: string; text: string }[] = []) {
  const { vscode } = createVscodeApi({
    workspaceFolders: [{ name: "root", uri: root }, { name: "off", uri: root + "/off" }],
    files, openDocuments,
  });
  const api = vscode as unknown as VscodeApi;
  const [folder, excluded] = api.workspace.workspaceFolders!;
  const search = vi.spyOn(vscode.workspace, "findFiles");
  const read = vi.spyOn(vscode.workspace.fs, "readFile");
  return { vscode, search, read, admit: () => readWorkspaceActivationAdmission(api, folder!, [excluded!]) };
}

test("one search finds both hint kinds and the root package is examined before nested manifests", async () => {
  const h = fixture({
    [root + "/packages/a/package.json"]: "{}",
    [root + "/packages/b/package.json"]: "{",
    [packageFile]: positive,
  });
  expect((await h.admit())?.evidence).toBe("package-manifest");
  expect(h.search).toHaveBeenCalledOnce();
  expect(h.read).toHaveBeenCalledOnce();
});

test("native candidates are complete, distinct and stable; don't touch manifests even if they arrive first", async () => {
  const live = root + "/source/aurelia.project.json";
  const h = fixture({ [packageFile]: positive }, [
    { uri: live, languageId: "json", text: "{" },
    { uri: root + "/gone/aurelia.project.json", languageId: "json", text: "" },
  ]);
  const names = [packageFile, live, root + "/zone/aurelia.project.json", live,
    root + "/off/aurelia.project.json", root + "/dist/aurelia.project.json",
    "file:///work/spaced project-else/aurelia.project.json", root + "/misc.json"];
  for (const order of [names, names.slice().reverse()]) {
    h.search.mockResolvedValueOnce(order.map(name => h.vscode.Uri.parse(name)));
    const result = await h.admit();
    expect(result?.evidence).toBe("native-project-configuration");
    expect(result?.nativeProjectConfigurationUris.map(uri => uri.toString())).toEqual([
      root + "/gone/aurelia.project.json", live, root + "/zone/aurelia.project.json",
    ]);
  }
  expect(h.read).not.toHaveBeenCalled();
});

test("a disabled child's manifest or open entry point cannot activate its outer workspace", async () => {
  const h = fixture({
    [root + "/off/package.json"]: positive,
    [root + "/dist/package.json"]: positive,
    [root + "/node_modules/lib/package.json"]: positive,
  }, [{ uri: root + "/off/main.ts", languageId: "typescript", text: "import 'aurelia';" }]);
  expect(await h.admit()).toBeNull();
  expect(h.read).not.toHaveBeenCalled();
});

test("an unreadable or malformed package does not hide a later application or an open entry point", async () => {
  const h = fixture({
    [packageFile]: "not json", [root + "/a/package.json"]: "{",
    [root + "/b/package.json"]: positive,
  });
  h.read.mockRejectedValueOnce(new Error("not available"));
  expect((await h.admit())?.evidence).toBe("package-manifest");
  expect(h.read).toHaveBeenCalledTimes(3);
  const entry = fixture({ [packageFile]: "[]" }, [
    { uri: root + "/main.ts", languageId: "typescript", text: "import { Aurelia } from '@aurelia/runtime-html';" },
  ]);
  expect((await entry.admit())?.evidence).toBe("open-source-document");
  expect(await fixture({ [packageFile]: "{" }).admit()).toBeNull();
});
