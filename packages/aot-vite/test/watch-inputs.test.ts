import { EventEmitter } from "node:events";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, watch, writeFileSync,
  type FSWatcher,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runtimeStyleInputs, watchResourceResolution, WatchInputs } from "../src/watch-inputs.js";

vi.mock("node:fs", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, watch: vi.fn(fs.watch) };
});

describe("AOT negative watch inputs", () => {
  let root: string;
  let inputs: WatchInputs;
  let observed: string[];
  function begin() {
    observed = [];
    inputs.begin(file => observed.push(file));
  }
  beforeEach(() => {
    root = mkdtempSync(join(realpathSync(tmpdir()), "aot-watch-test-"));
    inputs = new WatchInputs(root);
    begin();
  });
  afterEach(() => {
    inputs.close();
    vi.mocked(watch).mockReset();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  it("observes only the earlier extension candidates of a direct resource edge", () => {
    const candidates = (specifier: string, selected: string) => {
      const observed: string[] = [];
      watchResourceResolution(join(root, 'owner.ts'), specifier, join(root, selected), ['.js', '.ts', '.jsx'],
        file => observed.push(relative(root, file)));
      return observed;
    };
    expect(candidates('./keys', 'keys.ts')).toEqual(['keys', 'keys.js', 'keys.ts']);
    expect(candidates('./keys', 'keys.js')).toEqual(['keys', 'keys.js']);
    expect(candidates('./keys.ts', 'keys.ts')).toEqual(['keys.ts']);
    expect(candidates('./keys.js', 'keys.ts')).toEqual(['keys.js', 'keys.ts']);
    expect(candidates('./keys', 'unrelated.ts')).toEqual([]);
    expect(candidates('pkg', 'pkg.js')).toEqual([]);
    writeFileSync(join(root, "keys.js"), "export const key='other';");
    expect(() => candidates('./keys', 'keys.ts')).toThrow(/earlier candidate.*keys\.js/);
    expect(candidates('./keys.ts', 'keys.ts')).toEqual(['keys.ts']);
  });

  it("rearms on nested creation, ignores a sibling and retires the signal on close", async () => {
    const folder = join(root, "level", "next");
    const file = join(folder, "badge.html");
    inputs.add(file);
    inputs.add(relative(root, file));
    inputs.add("\0virtual");
    expect(observed).toHaveLength(1);
    const signal = observed[0]!;
    const read = () => readFileSync(signal, "utf8");
    expect(read()).toBe("0");
    mkdirSync(folder, { recursive: true });
    await vi.waitFor(() => expect(watch).toHaveBeenCalledWith(
      folder, { persistent: false }, expect.any(Function),
    ), { timeout: 5000 });
    writeFileSync(join(folder, "other.html"), "unrelated");
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(read()).toBe("0");
    writeFileSync(file, "first");
    await vi.waitFor(() => expect(read()).toBe("1"), { timeout: 5000 });
    begin();
    inputs.add(file);
    expect(observed).toEqual([file, signal]);
    rmSync(file);
    begin();
    inputs.add(file);
    expect(observed).toEqual([signal]);
    writeFileSync(file, "restored");
    await vi.waitFor(() => expect(read()).toBe("2"), { timeout: 5000 });
    inputs.close();
    expect(existsSync(dirname(signal))).toBe(false);
    inputs.add(file);
    expect(observed).toEqual([signal]);
  });

  it("wakes when a directory starts or stops occupying a watched manifest path", async () => {
    const locator = join(root, "package.json");
    inputs.add(locator);
    const signal = observed[0]!;
    const read = () => readFileSync(signal, "utf8");
    mkdirSync(locator);
    await vi.waitFor(() => expect(read()).toBe("1"), { timeout: 5000 });
    begin();
    inputs.add(locator);
    expect(observed).toEqual([signal]);
    writeFileSync(join(locator, "unrelated"), "");
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(read()).toBe("1");
    rmSync(locator, { recursive: true });
    await vi.waitFor(() => expect(read()).toBe("2"), { timeout: 5000 });
  });

  it("observes only the selected package link, including restoration after a failed open", async () => {
    const modules = join(root, "node_modules/@dispatch");
    const link = join(modules, "shift");
    const file = join(link, "entry.js");
    const alias = (dir: string) => symlinkSync(join(root, dir), link, "junction");
    mkdirSync(modules, { recursive: true });
    for (const dir of ["day", "night"]) {
      mkdirSync(join(root, dir));
      writeFileSync(join(root, dir, "entry.js"), "export const name='same';");
    }
    alias("day");
    inputs.add(file);
    inputs.admitted();
    const signal = observed.find(file => !file.startsWith(root))!;
    const read = () => readFileSync(signal, "utf8");
    const changed = (version: string) => vi.waitFor(() => expect(read()).toBe(version), { timeout: 5000 });
    await changed("0");
    symlinkSync(join(root, "night"), join(modules, "peer"), "junction");
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(read()).toBe("0");
    unlinkSync(link);
    alias("night");
    await changed("1");
    begin();
    inputs.add(file);
    inputs.admitted();
    unlinkSync(link);
    await changed("2");
    begin(); // No session when the package is missing.
    alias("day");
    await changed("3");
    begin();
    inputs.add("some-other-input.ts");
    inputs.admitted();
    unlinkSync(link);
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(read()).toBe("3");
  });

  it("subscribes only to missing local conventions; declaration and installed inputs use ordinary file watches", async () => {
    const paths = ["assets.d.ts", "node_modules/ui/entry.js", "notes.json"].map(file => join(root, file));
    for (const file of paths) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "");
      inputs.add(file);
    }
    expect(observed).toEqual(paths);
    expect(watch).not.toHaveBeenCalled();
    writeFileSync(join(root, "form.ts"), "");
    inputs.add("form.ts");
    inputs.add("form.html");
    inputs.add("other.json");
    expect(watch).toHaveBeenCalledTimes(1);
    expect(observed).toHaveLength(paths.length + 2);
    const signal = observed.at(-1)!;
    writeFileSync(join(root, "form.html"), "created");
    await vi.waitFor(() => expect(readFileSync(signal, "utf8")).toBe("1"), { timeout: 5000 });
  });

  it("retries an interrupted watcher, handles an unnamed event and ignores retired callbacks", () => {
    vi.useFakeTimers();
    const listeners: ((event: string, file: string | null) => void)[] = [];
    const watchers: (EventEmitter & { close: ReturnType<typeof vi.fn> })[] = [];
    vi.mocked(watch).mockImplementation(((_dir: string, _options: object, listener: typeof listeners[number]) => {
      listeners.push(listener);
      const watcher = Object.assign(new EventEmitter(), { close: vi.fn() });
      watchers.push(watcher);
      return watcher as unknown as FSWatcher;
    }) as typeof watch);
    inputs.add("Badge.html");
    const signal = observed[0]!;
    watchers[0]!.emit("error", new Error("watch lost"));
    vi.advanceTimersByTime(110);
    expect(watchers[0]!.close).toHaveBeenCalledOnce();
    expect(listeners).toHaveLength(2);
    writeFileSync(join(root, "Badge.html"), "created");
    listeners[0]!("rename", "Badge.html");
    watchers[0]!.emit("error", new Error("late error"));
    listeners[1]!("rename", "sibling.html");
    vi.advanceTimersByTime(110);
    expect(readFileSync(signal, "utf8")).toBe("0");
    listeners[1]!("rename", "BADGE.HTML");
    listeners[1]!("change", null);
    vi.advanceTimersByTime(110);
    expect(readFileSync(signal, "utf8")).toBe("1");
    begin();
    inputs.add("later.html");
    listeners.at(-1)!("rename", null);
    begin(); // The native build arrived first. No additional generation.
    writeFileSync(join(root, "later.html"), "");
    vi.advanceTimersByTime(110);
    expect(readFileSync(signal, "utf8")).toBe("1");
  });

  it.each(["file", "directory"])("observes %s creation between the negative read and subscription, without another event", async kind => {
    const file = join(root, "late.html");
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(watch).mockImplementationOnce(((...args: Parameters<typeof watch>) => {
      if (kind === "directory") mkdirSync(file);
      else writeFileSync(file, "created during setup");
      return actual.watch(...args);
    }) as typeof watch);
    inputs.add(file);
    await vi.waitFor(() => expect(readFileSync(observed[0]!, "utf8")).toBe("1"), { timeout: 3000 });
  });

  it("hands a failed asynchronous rearm back to a build rather than crashing its timer", () => {
    vi.useFakeTimers();
    inputs.add("missing.json");
    const signal = observed[0]!;
    const first = vi.mocked(watch).mock.results[0]!.value as FSWatcher;
    vi.mocked(watch).mockImplementationOnce(() => { throw new Error("parent disappeared"); });
    first.emit("error", new Error("watch interrupted"));
    vi.advanceTimersByTime(110);
    expect(readFileSync(signal, "utf8")).toBe("1");
    begin();
    inputs.add("missing.json");
    expect(observed).toEqual([signal]);
  });

  it("retains the effective style and earlier missing candidates through removal and reversal", () => {
    const view = join(root, "panel.html");
    const module = join(root, "panel.module.scss");
    const style = join(root, "panel.scss");
    const options = { cssExtensions: [".scss", ".less"], useProcessedFilePairFilename: true };
    const styles = () => runtimeStyleInputs(view, options).map(file => relative(root, file));
    expect(runtimeStyleInputs(view, { enableConventions: false })).toEqual([]);
    expect(runtimeStyleInputs(join(root, "panel.txt"))).toEqual([]);
    expect(() => runtimeStyleInputs(view, { cssExtensions: ["../x"] })).toThrow(/suffixes/);
    writeFileSync(style, "");
    const selected = styles();
    expect(selected.slice(-2)).toEqual(["panel.module.scss", "panel.scss"]);
    expect(selected).toContain("panel.css");
    writeFileSync(module, "");
    expect(styles().at(-1)).toBe("panel.module.scss");
    expect(styles()).toContain("panel.module.css");
    rmSync(module);
    expect(styles()).toEqual(selected);
    rmSync(style);
    expect(styles()).toContain("panel.module.styl");
  });
});
