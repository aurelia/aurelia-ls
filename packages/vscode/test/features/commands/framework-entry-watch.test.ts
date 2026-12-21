import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { frameworkEntryFiles, watchFrameworkEntries } from "../../../out/features/commands/framework-entry-watch.js";

const { watch, realpath } = vi.hoisted(() => ({
  watch: vi.fn<(directory: string, options: { persistent: false }, listener: (event: string, name: string | null) => void) =>
    { on: (event: string, listener: () => void) => void; close: () => void }>(),
  realpath: vi.fn<(directory: string) => Promise<string>>(),
}));
vi.mock("node:fs", async importOriginal => ({ ...await importOriginal<typeof import("node:fs")>(), watch }));
vi.mock("node:fs/promises", async importOriginal => ({ ...await importOriginal<typeof import("node:fs/promises")>(), realpath }));

const root = path.resolve("workspace");
const pkg = path.join(root, "node_modules", "aurelia");
const dist = path.join(pkg, "dist");
const entry = path.join(dist, "index.mjs");
const other = path.resolve("sibling");

test("withdraw on compared conditional entries, even if they were clean, but never follow a path supplied outside the package", () => {
  const manifest = path.join(pkg, "package.json");
  expect([...frameworkEntryFiles([{
    importer: path.join(root, "main.ts"), specifier: "aurelia", kind: "value", role: "other", mode: "import",
    status: "resolved", version: "2.0.0-rc.2", name: "aurelia", linked: false, requested: null,
    candidateDifferences: ["dist/types/candidate.d.ts", "../another.js", path.join(other, "unrelated.js")],
    manifest, runtimeFile: entry, resolvedFile: null, build: {
      state: "matched", matches: ["2.0.0-rc.2"], reason: "Selected reference",
      variantFiles: ["dist/index.dev.mjs", "dist/cjs/index.cjs", "../sibling.js", path.join(other, "external.js")],
    },
  }])]).toEqual([entry, manifest, path.join(dist, "index.dev.mjs"), path.join(dist, "cjs/index.cjs"),
    path.join(dist, "types/candidate.d.ts")]);
});
afterEach(() => {
  watch.mockReset();
  realpath.mockReset();
});

test.each(["change", "rename", "error", "closed", "no filename"])(
  "local observers cover selected files only, detach once and do not become an authority: %s", async action => {
    const changed = vi.fn();
    const close = vi.fn();
    let fail = () => {};
    watch.mockImplementation(() => ({ on: (_name, listener) => { fail = listener; }, close }));
    const alias = path.join(root, "linked");
    const denied = path.join(root, "excluded");
    realpath.mockImplementation(async file => file === alias ? other : file);
    const handle = watchFrameworkEntries(root, [
      null, entry, entry, path.join(dist, "secondary.mjs"), path.join(pkg, "package.json"),
      path.join(alias, "redirect.mjs"), path.join(denied, "excluded.mjs"), path.join(other, "sibling.mjs"),
    ], file => !file.startsWith(denied), changed);
    await vi.waitFor(() => expect(realpath).toHaveBeenCalledWith(alias));
    expect(watch.mock.calls.map(([dir]) => dir)).toEqual([dist, pkg]);
    expect(watch.mock.calls.every(([, options]) => !options.persistent)).toBe(true);
    const [, , event] = watch.mock.calls[0]!;
    event("change", "package.json");
    event("rename", "index.js.map");
    expect(changed).not.toHaveBeenCalled();
    if (action === "closed") handle.dispose();
    if (action === "error") fail();
    else event(action, action === "no filename" ? null : "index.mjs");
    expect(close).toHaveBeenCalledTimes(2);
    event("change", "index.mjs");
    fail();
    handle.dispose();
    expect(close).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledTimes(action === "closed" ? 0 : 1);
  },
);

test("cancellation during physical path resolution cannot leave a watcher behind", async () => {
  let resume!: (value: string) => void;
  realpath.mockResolvedValueOnce(root).mockReturnValueOnce(new Promise(resolve => { resume = resolve; }));
  const handle = watchFrameworkEntries(root, [entry], () => true, vi.fn());
  await vi.waitFor(() => expect(realpath).toHaveBeenCalledWith(dist));
  handle.dispose();
  resume(dist);
  await Promise.resolve();
  expect(watch).not.toHaveBeenCalled();
});
