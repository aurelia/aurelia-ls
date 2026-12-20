import { resolve } from "node:path";
import type { DevEnvironment, HotUpdateOptions, ViteDevServer } from "vite";
import { describe, expect, it, vi } from "vitest";
import type { AotBuildSession, AotHotTemplate } from "../src/contracts.js";
import { Development, developmentError } from "../src/development.js";

const root = resolve("project");
const view = resolve(root, "src/view.html");
const script = resolve(root, "src/widget.ts");
const external = resolve("shared/names.ts");
const css = resolve(root, "src/site.css");
const change = (file: string, type: HotUpdateOptions["type"] = "update", modules: object[] = []) =>
  ({ file, type, modules: modules as HotUpdateOptions["modules"] });
const session = (patch: Partial<AotBuildSession> = {}): AotBuildSession => ({
  artifactFor: () => { throw new Error("not loaded"); },
  watchFiles: [view, css, script],
  ownsSource: ({ sourcePath }) => sourcePath === view,
  ...patch,
});
const setup = (open: ConstructorParameters<typeof Development>[2]) => {
  const watcher = { add: vi.fn(), unwatch: vi.fn() };
  const server = { config: { root, server: {} }, watcher } as unknown as ViteDevServer;
  const hot = { on: vi.fn(), off: vi.fn(), send: vi.fn() };
  const logger = { error: vi.fn() };
  const moduleGraph = { invalidateAll: vi.fn(), getModulesByFile: vi.fn() };
  const environment = { hot, logger, moduleGraph } as unknown as DevEnvironment;
  const discard = vi.fn();
  const instance = new Development(server, environment, open, discard);
  return { instance, watcher, hot, logger, server, discard, moduleGraph };
};

describe("AOT development generations", () => {
  it("replays an initial failure only to new clients and rebuilds on repair, including a removed input", async () => {
    const open = vi.fn<ConstructorParameters<typeof Development>[2]>()
      .mockImplementationOnce(async watch => { watch(external); watch(external); throw new Error(`Invalid ${view}`); })
      .mockResolvedValueOnce(session())
      .mockRejectedValueOnce(new Error("Missing view"))
      .mockResolvedValueOnce(session());
    const { instance, hot, watcher, server } = setup(open);
    await instance.start();
    expect(watcher.add.mock.calls).toEqual([[external]]);
    const client = { send: vi.fn() };
    const replay = hot.on.mock.calls[0]![1] as (_: null, target: typeof client) => void;
    replay(null, client);
    const failure = client.send.mock.calls[0]![0];
    expect(failure.type).toBe("error");
    expect(failure.err.stack).toBe("");
    expect(failure.err.message).not.toContain(root);
    expect(hot.send).not.toHaveBeenCalled();
    expect(developmentError(server, "missing", view).message).toContain("Removed 'src/view.html'");
    expect(developmentError(server, "missing", external).message).toBe("missing");
    await instance.update(change(resolve(root, "new.ts"), "create"));
    expect(watcher.unwatch).toHaveBeenCalledWith(external);
    expect(hot.send).toHaveBeenLastCalledWith({ type: "full-reload", path: "*" });
    replay(null, client);
    expect(client.send).toHaveBeenCalledOnce();
    await instance.update(change(view, "delete"));
    expect(open.mock.calls.at(-1)?.[1]).toBe(view);
    expect(hot.send).toHaveBeenLastCalledWith(expect.objectContaining({ type: "error" }));
    await instance.update(change(view, "create"));
    expect(hot.send).toHaveBeenLastCalledWith({ type: "full-reload", path: "*" });
    instance.close();
    expect(hot.off).toHaveBeenCalledWith("vite:client:connect", replay);
    expect(instance.update(change(view))).toBeUndefined();
  });

  it("ignores stale async results and sends only the newest generation, not obsolete diagnostics", async () => {
    let started!: () => void;
    const opening = new Promise<void>(resolve => { started = resolve; });
    let reject!: (error: Error) => void;
    const pending = new Promise<AotBuildSession>((_, fail) => { reject = fail; });
    const open = vi.fn<ConstructorParameters<typeof Development>[2]>()
      .mockResolvedValueOnce(session())
      .mockImplementationOnce(() => { started(); return pending; })
      .mockResolvedValueOnce(session())
      .mockRejectedValueOnce(new Error("manual invalidation"));
    const { instance, hot, logger, discard } = setup(open);
    await instance.start();
    const old = instance.update(change(view));
    await opening;
    const burst = [instance.update(change(script)), instance.update(change(view))];
    reject(new Error("obsolete"));
    await Promise.all([old, ...burst]);
    expect(open).toHaveBeenCalledTimes(3);
    expect(hot.send.mock.calls).toEqual([[{ type: "full-reload", path: "*" }]]);
    await instance.update(change(view), false);
    expect(logger.error).toHaveBeenCalledWith("manual invalidation");
    expect(hot.send).toHaveBeenCalledOnce();
    instance.close();
    expect(discard).toHaveBeenCalledTimes(5);
  });

  it("distinguishes independent CSS or JS from a mixed save and a text-compatible update", async () => {
    const hotTemplate = (revision: string) => ({ key: "card", signature: "fixed", revision, fields: [] }) as AotHotTemplate;
    const active = session({ isCurrent: () => true });
    const next = session({ sameInputsExceptTextOf: () => true });
    const mixed = session({ sameInputsExceptTextOf: () => false, hotTemplateFor: () => hotTemplate("old") });
    const edited = session({ hotTemplateFor: () => hotTemplate("new") });
    const open = vi.fn<ConstructorParameters<typeof Development>[2]>()
      .mockResolvedValueOnce(active).mockResolvedValueOnce(next).mockResolvedValueOnce(mixed)
      .mockResolvedValueOnce(edited).mockResolvedValueOnce(edited);
    const { instance, hot, moduleGraph } = setup(open);
    await instance.start();
    expect(instance.update(change(resolve(root, "sibling.ts")))).toBeUndefined();
    expect(instance.update(change(resolve(root, "node_modules/ui/entry.js"), "create"))).toBeUndefined();
    await instance.update(change(css, "update", [{ type: "css" }]));
    expect(open).toHaveBeenCalledOnce();
    const widget = change(script, "update", [{ isSelfAccepting: true, importers: new Set() }]);
    await instance.update(widget);
    expect(hot.send).not.toHaveBeenCalled();
    await instance.update(widget);
    expect(hot.send).toHaveBeenCalledWith({ type: "full-reload", path: "*" });
    await instance.update(change(view));
    await instance.update(change(view));
    expect(hot.send).toHaveBeenLastCalledWith("aurelia-aot:text", { key: "card", from: "old", to: "new", fields: [] });
    expect(hot.send).toHaveBeenCalledTimes(2);
    expect(moduleGraph.invalidateAll).toHaveBeenCalledTimes(8);
    instance.close();
  });
});
