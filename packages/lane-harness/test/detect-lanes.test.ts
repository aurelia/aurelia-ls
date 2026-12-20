import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, mkdir, readFile, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { isCliEntry } from "../../../scripts/is-cli-entry.mjs";
import {
  LaneDetectionError,
  discoverLaneDetectionPlan,
  executeLaneDetectionPlan,
  laneDetectionChildArguments,
  laneDetectionConcurrency,
  laneDetectionFailureOutputLimit,
  laneDetectionPlanReceipt,
  parseLaneDetectionArguments,
} from "../scripts/detect-lanes.mjs";
import {
  laneStartupTimeoutMs,
  requireCurrentLaneTransaction,
  requireMatchingRenameSelection,
  resolveAnchorPosition,
  snapshotForProbe,
} from "../scripts/run-lane.mjs";
import { AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA, aureliaWorkspaceEditContentRevision } from "../../language-server/out/protocol.js";

const temporaryRoots: string[] = [];
const spawnedProcessRoots: number[] = [];

afterEach(async () => {
  for (const pid of spawnedProcessRoots.splice(0)) terminateTestProcessTree(pid);
  await Promise.all(temporaryRoots.splice(0).map(async (root) => {
    await rm(root, { recursive: true, force: true });
  }));
});

describe("aggregate lane detection", () => {
  test("requires an explicit literal choice in the file and inside the anchor", () => {
    const probe = { id: "local", anchor: "filter(item => item.label)", at: "item" };
    const file = [probe.anchor, probe.anchor].join("\n");
    expect(() => resolveAnchorPosition(file, probe)).toThrow(/Specify occurrence/u);
    expect(() => resolveAnchorPosition(file, { ...probe, occurrence: 2 })).toThrow(/Specify atOccurrence/u);
    expect(() => resolveAnchorPosition(file, { ...probe, occurrence: 1, atOccurrence: 3 })).toThrow(/not found/u);
    expect(() => resolveAnchorPosition(file, { ...probe, occurrence: 1, at: "" })).toThrow(/non-empty/u);
    const selected = resolveAnchorPosition(file, { ...probe, occurrence: 2, atOccurrence: 2 });
    expect(selected.offset).toBe(file.lastIndexOf("item"));
    expect(selected.position).toEqual({ line: 1, character: 15 });
  });

  test("resolves each checked-in cursor to the reviewed probe position before any server runs", async () => {
    const plan = await discoverLaneDetectionPlan();
    let visited = 0;
    for (const run of plan.runs) {
      if (run.lane === "diagnostics") continue; // whole document, no cursor
      const probes = JSON.parse(await readFile(run.probeFile, "utf8")).lanes[run.lane];
      const golden = await readFile(run.snapshotPath, "utf8");
      for (const probe of probes) {
        const source = await readFile(join(run.fixtureRoot, probe.file), "utf8");
        const actual = resolveAnchorPosition(source, probe);
        const section = snapshotForProbe(golden, probes, probe.id);
        const json = section.split("### Probe\n\n```json\n")[1]!.split("\n```")[0]!;
        expect(JSON.parse(json), `${run.pairKey}/${probe.id}`).toMatchObject({
          file: probe.file, occurrence: actual.anchorOccurrence, atOccurrence: actual.atOccurrence,
          lspPosition: actual.position,
        });
        visited++;
      }
    }
    expect(visited).toBeGreaterThan(0);
  });

  test("requires identity continuity between a prepared subject and the actual rename edit", () => {
    const prepared = { selectionKey: "a".repeat(64) };
    const edit = { aureliaRename: { ...prepared } };
    requireMatchingRenameSelection(prepared, edit);
    requireMatchingRenameSelection(prepared, null);
    requireMatchingRenameSelection(null, undefined);
    expect(() => requireMatchingRenameSelection(null, edit)).toThrow(/prepareRename selection key/u);
    expect(() => requireMatchingRenameSelection({}, null)).toThrow(/prepareRename selection key/u);
    expect(() => requireMatchingRenameSelection({ selectionKey: "bad" }, null)).toThrow(/prepareRename selection key/u);
    expect(() => requireMatchingRenameSelection(prepared, {})).toThrow(/does not match/u);
    expect(() => requireMatchingRenameSelection(prepared, { aureliaRename: { selectionKey: "b".repeat(64) } }))
      .toThrow(/does not match/u);
  });

  test("checks the resolved edit against the fixture snapshot before applying it", async () => {
    const root = await mkdtemp(join(tmpdir(), "aurelia-lane-edit-"));
    temporaryRoots.push(root);
    const file = join(root, "main.ts");
    await writeFile(file, "before");
    const uri = pathToFileURL(file).href;
    const read = (relative: string) => readFile(join(root, relative), "utf8");
    const receipt = { uri, version: null, physicalPath: await realpath(file), contentRevision: aureliaWorkspaceEditContentRevision("before") };
    const edit = {
      documentChanges: [{ textDocument: { uri, version: null }, edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 6 } }, newText: "after" }] }],
      aureliaWorkspaceEditTransaction: { schema: AURELIA_WORKSPACE_EDIT_TRANSACTION_SCHEMA, documents: [receipt] },
    };
    await requireCurrentLaneTransaction(edit, root, read, new Map());
    await expect(requireCurrentLaneTransaction({ documentChanges: edit.documentChanges }, root, read, new Map()))
      .rejects.toThrow("transaction document");
    await expect(requireCurrentLaneTransaction(edit, root, read, new Map([["main.ts", 1]])))
      .rejects.toThrow("version differs");
    await writeFile(file, "changed");
    await expect(requireCurrentLaneTransaction(edit, root, read, new Map())).rejects.toThrow("content revision differs");
  });

  test("compares a focused probe with its section of the complete snapshot", () => {
    const header = "# lane snapshot\n";
    const section = (name: string) => `\n## ${name}\n\n### Probe\n\nbody for ${name}\n`;
    const probes = [{ id: "one" }, { id: "two" }, { id: "three" }];
    const full = header + probes.map(probe => section(probe.id)).join("");
    for (const probe of probes) expect(snapshotForProbe(full, probes, probe.id)).toBe(header + section(probe.id));
  });

  test("allows a loaded release runner thirty seconds for each fresh language-server startup", () => {
    expect(laneStartupTimeoutMs).toBe(30_000);
  });

  test("discovers one exact deterministic pair for every declared lane and snapshot", async () => {
    const fixture = await createFixture({
      alpha: {
        hover: [probe("hover-one"), probe("hover-two")],
        rename: [probe("rename-one")],
      },
      beta: {
        diagnostics: [probe("diagnostics-one")],
      },
    });

    const plan = await discoverLaneDetectionPlan(fixture);
    expect(plan).toMatchObject({
      concurrency: 2,
      probeFiles: 2,
      probes: 4,
      probeSourceFiles: 2,
      snapshots: 3,
      lanes: { diagnostics: 1, hover: 1, rename: 1 },
    });
    expect(plan.runs.map((run: { pairKey: string }) => run.pairKey)).toEqual([
      "alpha/hover",
      "alpha/rename",
      "beta/diagnostics",
    ]);
    expect(laneDetectionPlanReceipt(plan)).toMatchObject({
      pairs: 3,
      probes: 4,
      probeSourceFiles: 2,
      runs: [
        { fixture: "alpha", lane: "hover", probes: 2, probeIds: ["hover-one", "hover-two"] },
        { fixture: "alpha", lane: "rename", probes: 1 },
        { fixture: "beta", lane: "diagnostics", probes: 1 },
      ],
    });
    expect(laneDetectionChildArguments(plan, plan.runs[0])).toEqual([
      fixture.runnerPath,
      "--fixture",
      join(fixture.probeRoot, "alpha.probes.json"),
      "--lane",
      "hover",
    ]);
  });

  test("keeps the aggregate detector filesystem-read-only and the child argv exact", async () => {
    const source = await readFile(new URL("../scripts/detect-lanes.mjs", import.meta.url), "utf8");
    expect(source).toContain('import { lstat, readFile, readdir, realpath } from "node:fs/promises";');
    expect(source).not.toMatch(/\b(?:appendFile|cp|mkdir|rename|rm|unlink|writeFile)(?:Sync)?\b/u);

    const plan = executionPlan(1, {
      runnerPath: "C:/repo/packages/lane-harness/scripts/run-lane.mjs",
      probeFile: "C:/repo/packages/lane-harness/probes/fixture-0.probes.json",
    });
    expect(laneDetectionChildArguments(plan, plan.runs[0])).toEqual([
      "C:/repo/packages/lane-harness/scripts/run-lane.mjs",
      "--fixture",
      "C:/repo/packages/lane-harness/probes/fixture-0.probes.json",
      "--lane",
      "hover",
    ]);
  });

  test("authenticates every unique probe file across lexical, file-kind, and realpath boundaries", async (context) => {
    const escaped = await createFixture({
      alpha: { hover: [{ ...probe("escape"), file: "../outside.html" }] },
    });
    await expect(discoverLaneDetectionPlan(escaped)).rejects.toThrow(/escapes its fixture lexically/u);

    const directory = await createFixture({
      alpha: { hover: [{ ...probe("directory"), file: "src" }] },
    });
    await expect(discoverLaneDetectionPlan(directory)).rejects.toThrow(/probe file .* must be a regular file/su);

    const linked = await createFixture({
      alpha: { hover: [{ ...probe("linked"), file: "src/linked/app.html" }] },
    });
    const fixtureRoot = join(linked.repoRoot, "fixtures", "alpha");
    const realDirectory = join(fixtureRoot, "src", "real");
    const linkedDirectory = join(fixtureRoot, "src", "linked");
    await mkdir(realDirectory, { recursive: true });
    await writeFile(join(realDirectory, "app.html"), "<template>${linked}</template>\n");
    try {
      await symlink(
        realDirectory,
        linkedDirectory,
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch (error) {
      if (errorCode(error) === "EPERM" || errorCode(error) === "EACCES") {
        context.skip();
        return;
      }
      throw error;
    }
    await expect(discoverLaneDetectionPlan(linked)).rejects.toThrow(/must not traverse a symbolic link/u);
  });

  test("rejects links in probe and snapshot inventories before following them", async (context) => {
    const fixture = await createFixture({ alpha: { hover: [probe("one")] } });
    // Junctions work without file-symlink privileges on Windows.
    const sidecar = join(fixture.probeRoot, "linked.probes.json");
    const directory = join(fixture.snapshotRoot, "alpha");
    const type = process.platform === "win32" ? "junction" : "dir";
    try {
      await symlink(directory, sidecar, type);
      await symlink(directory, join(fixture.snapshotRoot, "linked"), type);
    } catch (error) {
      if (errorCode(error) === "EPERM" || errorCode(error) === "EACCES") {
        context.skip();
        return;
      }
      throw error;
    }
    await expect(discoverLaneDetectionPlan(fixture)).rejects.toThrow(/Probe sidecar must be a regular non-symbolic file/u);
    await unlink(sidecar);
    await expect(discoverLaneDetectionPlan(fixture)).rejects.toThrow(/snapshot inventory must not contain symbolic links/u);
  });

  test("fails integrity on missing, orphaned, unsupported, and unreviewed probe evidence", async () => {
    const missing = await createFixture({ alpha: { hover: [probe("one")] } });
    await unlink(join(missing.snapshotRoot, "alpha", "hover.snap.md"));
    await expect(discoverLaneDetectionPlan(missing)).rejects.toThrow(/Missing snapshot.*alpha\/hover\.snap\.md/su);

    const orphaned = await createFixture({ alpha: { hover: [probe("one")] } });
    await mkdir(join(orphaned.snapshotRoot, "orphan"), { recursive: true });
    await writeFile(join(orphaned.snapshotRoot, "orphan", "hover.snap.md"), "orphan\n");
    await expect(discoverLaneDetectionPlan(orphaned)).rejects.toThrow(/Orphan snapshot.*orphan\/hover\.snap\.md/su);

    const unsupported = await createFixture({ alpha: { typoLane: [probe("one")] } });
    await expect(discoverLaneDetectionPlan(unsupported)).rejects.toThrow(/unsupported lane "typoLane"/u);

    const missingVerdict = await createFixture({
      alpha: { hover: [{ id: "one", file: "src/app.html", anchor: "title" }] },
    });
    await expect(discoverLaneDetectionPlan(missingVerdict)).rejects.toThrow(
      /verdict must be exactly "correct".*received undefined/su,
    );

    const wrongVerdict = await createFixture({
      alpha: { hover: [{ ...probe("one"), verdict: "wrong" }] },
    });
    await expect(discoverLaneDetectionPlan(wrongVerdict)).rejects.toThrow(
      /verdict must be exactly "correct".*received "wrong"/su,
    );

    const duplicate = await createFixture({ alpha: { hover: [probe("same"), probe("same")] } });
    await expect(discoverLaneDetectionPlan(duplicate)).rejects.toThrow(/repeats probe id "same"/u);
  });

  test("rejects two independently named sidecars that own the same fixture and lane", async () => {
    const fixture = await createFixture({ alpha: { hover: [probe("first")] } });
    await writeFile(join(fixture.probeRoot, "z-alpha-alias.probes.json"), JSON.stringify({
      fixture: "fixtures/alpha",
      lanes: { hover: [probe("second")] },
    }));

    await expect(discoverLaneDetectionPlan(fixture)).rejects.toThrow(
      /alpha\/hover is owned by both alpha\.probes\.json and z-alpha-alias\.probes\.json/u,
    );
  });

  test("accepts only plan/help arguments and rejects every update path", () => {
    expect(parseLaneDetectionArguments(["--plan"])).toEqual({ planOnly: true, help: false });
    expect(parseLaneDetectionArguments(["--help"])).toEqual({ planOnly: false, help: true });
    for (const argument of ["--update", "-u", "--probe=one", "--fixture=alpha"]) {
      expect(() => parseLaneDetectionArguments([argument])).toThrow(/never accepts update or probe-selection/u);
    }
  });

  test.each(["direct", "aliased"])("enters both %s CLIs but stays inert on import", async (mode) => {
    const fixture = await createFixture({ alpha: { hover: [probe("one"), probe("two")] } });
    await mkdir(join(fixture.repoRoot, "scripts"));
    await copyFile(new URL("../../../scripts/is-cli-entry.mjs", import.meta.url), join(fixture.repoRoot, "scripts", "is-cli-entry.mjs"));
    for (const name of ["detect-lanes.mjs", "run-lane.mjs"]) {
      await copyFile(new URL(`../scripts/${name}`, import.meta.url), join(fixture.packageRoot, "scripts", name));
    }
    const aliasRoot = await mkdtemp(join(tmpdir(), "aurelia-lane-alias-"));
    temporaryRoots.push(aliasRoot);
    const checkout = join(aliasRoot, "linked checkout");
    const alias = join(checkout, "packages", "linked package");
    if (mode === "aliased") {
      const linkType = process.platform === "win32" ? "junction" : "dir";
      await symlink(fixture.repoRoot, checkout, linkType);
      await symlink(fixture.packageRoot, alias, linkType);
    }
    const scripts = join(mode === "aliased" ? alias : fixture.packageRoot, "scripts");
    const detector = join(scripts, "detect-lanes.mjs");
    const runner = join(scripts, "run-lane.mjs");
    const invoke = (...args: string[]) => spawnSync(process.execPath, args, {
      cwd: fixture.repoRoot, encoding: "utf8", windowsHide: true, timeout: 5_000,
    });
    const plan = invoke(detector, "--plan");
    expect(plan.status, plan.stderr).toBe(0);
    expect(plan.stdout).toContain("lane-detection-plan");
    expect(JSON.parse(plan.stdout)).toMatchObject({
      pairs: 1, probes: 2, runs: [{ fixture: "alpha", lane: "hover", probes: 2 }],
    });
    expect(invoke(runner, "--help").stdout).toContain("--fixture");
    for (const entry of [detector, runner]) {
      const bad = invoke(entry, "--not-a-flag");
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain("--not-a-flag");
      // Older Node resolves the module's path but still passes the alias in argv.
      const meta = { url: pathToFileURL(await realpath(entry)).href };
      const namesake = join(aliasRoot, basename(entry));
      const source = `await import(${JSON.stringify(pathToFileURL(entry).href)}); console.log("imported");`;
      await writeFile(namesake, source);
      const legacy = (path: string, ...execArgv: string[]) => isCliEntry(meta, { argv: [process.execPath, path], execArgv });
      expect(legacy(entry)).toBe(true);
      expect(legacy(namesake)).toBe(false);
      expect(legacy(entry, "--eval", source)).toBe(false);
      const evaluate = ["--input-type=module", "--eval", source, "--"];
      for (const args of [[namesake], [...evaluate, entry], [...evaluate, "no-such-file"]]) {
        const imported = invoke(...args, "--not-a-flag");
        expect(imported.status, imported.stderr).toBe(0);
        expect(imported.stdout.trim()).toBe("imported");
      }
    }
  });

  test("requires one match for the exact pair and every selected probe from a real child", async () => {
    const fixture = await createFixture({ alpha: { hover: [probe("one"), probe("two")] } });
    const plan = await discoverLaneDetectionPlan(fixture);
    const match = { pairKey: "alpha/hover", probeIds: ["one", "two"] };
    const run = async (...receipts: unknown[]) => {
      await writeFile(fixture.runnerPath, [
        'console.log("Snapshot matched");',
        ...receipts.map((receipt) => `process.send?.(${JSON.stringify(receipt)});`),
      ].join("\n"));
      return executeLaneDetectionPlan(plan, { logger: quietLogger });
    };
    await expect(run()).rejects.toThrow(/missing or mismatched.*alpha\/hover/iu);
    await expect(run({ ...match, pairKey: "beta/hover" })).rejects.toThrow(/mismatched/iu);
    await expect(run({ ...match, probeIds: ["two"] })).rejects.toThrow(/mismatched/iu);
    await expect(run({ ...match, probeIds: ["one", "one"] })).rejects.toThrow(/mismatched/iu);
    await expect(run({ ...match, probeIds: ["two", "one"] })).rejects.toThrow(/mismatched/iu);
    await expect(run(match, match)).rejects.toThrow(/mismatched/iu);
    await expect(run(match)).resolves.toEqual({ passed: 1, pairs: 1, probes: 2 });
    await expect(executeLaneDetectionPlan({ ...plan, runs: [], probes: 0 }, { logger: quietLogger }))
      .rejects.toThrow("No lane pairs selected");
  });

  test.each(["--probe", "--lane", "--fixture"])("does not silently replace a previous %s selector", (flag) => {
    const runner = new URL("../scripts/run-lane.mjs", import.meta.url);
    const result = spawnSync(process.execPath, [fileURLToPath(runner), flag, "missing", flag, "valid", "--help"], {
      encoding: "utf8", windowsHide: true,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${flag} may only be provided once`);
  });

  test("runs at concurrency two and stops scheduling after bounded failure output", async () => {
    let active = 0;
    let maximumActive = 0;
    const successfulPlan = executionPlan(6);
    const summary = await executeLaneDetectionPlan(successfulPlan, {
      logger: quietLogger,
      executePair: async (run: { pairKey: string }) => {
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return { exitCode: 0, receipt: { pairKey: run.pairKey, probeIds: ["one"] } };
      },
    });
    expect(summary).toEqual({ passed: 6, pairs: 6, probes: 6 });
    expect(maximumActive).toBe(laneDetectionConcurrency);

    const started: string[] = [];
    const failingPlan = executionPlan(5);
    let failure: unknown;
    try {
      await executeLaneDetectionPlan(failingPlan, {
        logger: quietLogger,
        executePair: async (run: { pairKey: string }) => {
          started.push(run.pairKey);
          if (run.pairKey === "fixture-0/hover") {
            return { exitCode: 9, output: "x".repeat(laneDetectionFailureOutputLimit * 3) };
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
          return { exitCode: 0, receipt: { pairKey: run.pairKey, probeIds: ["one"] } };
        },
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(LaneDetectionError);
    expect(String(failure)).toContain("earlier character(s) omitted");
    expect(String(failure).length).toBeLessThan(laneDetectionFailureOutputLimit + 1000);
    expect(started).toEqual(["fixture-0/hover", "fixture-1/hover"]);
  });

  test("bounds a never-settling pair with the fixed watchdog", async () => {
    const started = performance.now();
    let failure: unknown;
    try {
      await executeLaneDetectionPlan(executionPlan(1), {
        logger: quietLogger,
        pairTimeoutMs: 25,
        cleanupWaitMs: 25,
        executePair: async () => await new Promise(() => {}),
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(LaneDetectionError);
    expect(String(failure)).toMatch(/timed out after 25ms.*cleanup did not settle within 25ms/su);
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("terminates a timed-out real runner process tree before returning", async () => {
    const root = await mkdtemp(join(tmpdir(), "aurelia-lane-watchdog-"));
    temporaryRoots.push(root);
    const runnerPath = join(root, "runner.mjs");
    await writeFile(runnerPath, [
      'import { spawn } from "node:child_process";',
      'const child = spawn(process.execPath, ["-e", "process.on(\\"SIGTERM\\", () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });',
      'process.on("SIGTERM", () => {});',
      'console.log(`runner-pid=${process.pid} child-pid=${child.pid}`);',
      'setInterval(() => {}, 1000);',
    ].join("\n"));
    const plan = executionPlan(1, { runnerPath, repoRoot: root });
    let failure: LaneDetectionError | null = null;
    try {
      await executeLaneDetectionPlan(plan, {
        logger: quietLogger,
        pairTimeoutMs: 1_000,
        cleanupWaitMs: 2_000,
        terminationGraceMs: 100,
        forceKillWaitMs: 500,
      });
    } catch (error) {
      failure = error as LaneDetectionError;
    }
    expect(failure).toBeInstanceOf(LaneDetectionError);
    const output = failure?.failures?.[0]?.output ?? "";
    const pidMatch = /runner-pid=(\d+) child-pid=(\d+)/u.exec(output);
    expect(pidMatch).not.toBeNull();
    const runnerPid = Number(pidMatch?.[1]);
    const childPid = Number(pidMatch?.[2]);
    spawnedProcessRoots.push(runnerPid, childPid);
    expect(await waitUntilProcessDead(runnerPid), output).toBe(true);
    expect(await waitUntilProcessDead(childPid), output).toBe(true);
  });

  test.runIf(process.platform === "win32")("never retries an exited runner PID while a descendant holds stdout", async () => {
    const root = await mkdtemp(join(tmpdir(), "aurelia-lane-inherited-"));
    temporaryRoots.push(root);
    const runnerPath = join(root, "runner.mjs");
    await writeFile(runnerPath, [
      'import { spawn } from "node:child_process";',
      // Outside the Windows job: exiting just the parent must not close the pipe.
      'spawn(process.execPath, ["-e", "console.log(\'descendant started\'); setTimeout(() => {}, 2500)"],',
      '  { cwd: "..", stdio: ["ignore", "inherit", "ignore"], detached: true, windowsHide: true });',
      'setTimeout(() => {}, 5000);',
    ].join("\n"));
    const requests: boolean[] = [];
    const result = executeLaneDetectionPlan(executionPlan(1, { runnerPath, repoRoot: root }), {
      logger: quietLogger,
      pairTimeoutMs: 1_000,
      cleanupWaitMs: 2_000,
      terminationGraceMs: 250,
      forceKillWaitMs: 250,
      requestProcessTreeTermination: async (pid: number, force: boolean) => {
        requests.push(force);
        if (!force) process.kill(pid); // Only our live runner, never a recycled PID.
      },
    });
    await expect(result).rejects.toThrow(/descendant started.*refusing to reuse its PID/su);
    expect(requests).toEqual([false]);
  });

  test("does not force-kill a real runner that exits during graceful cleanup", async () => {
    const root = await mkdtemp(join(tmpdir(), "aurelia-lane-graceful-"));
    temporaryRoots.push(root);
    const runnerPath = join(root, "runner.mjs");
    await writeFile(runnerPath, [
      'console.log(`runner-pid=${process.pid}`);',
      'setInterval(() => {}, 1000);',
    ].join("\n"));
    const requests: boolean[] = [];
    let failure: LaneDetectionError | null = null;
    try {
      await executeLaneDetectionPlan(executionPlan(1, { runnerPath, repoRoot: root }), {
        logger: quietLogger,
        pairTimeoutMs: 1_000,
        cleanupWaitMs: 2_000,
        terminationGraceMs: 500,
        forceKillWaitMs: 500,
        requestProcessTreeTermination: async (pid: number, force: boolean) => {
          requests.push(force);
          process.kill(process.platform === "win32" ? pid : -pid, force ? "SIGKILL" : "SIGTERM");
        },
      });
    } catch (error) {
      failure = error as LaneDetectionError;
    }
    expect(failure).toBeInstanceOf(LaneDetectionError);
    expect(requests).toEqual([false]);
    const output = failure?.failures?.[0]?.output ?? "";
    const pid = Number(/runner-pid=(\d+)/u.exec(output)?.[1]);
    spawnedProcessRoots.push(pid);
    expect(await waitUntilProcessDead(pid)).toBe(true);
  });
});

function probe(id: string): Record<string, string> {
  return { id, file: "src/app.html", anchor: "title", verdict: "correct" };
}

async function createFixture(
  fixtures: Readonly<Record<string, Readonly<Record<string, readonly Record<string, string>[]>>>>,
) {
  const repoRoot = await mkdtemp(join(tmpdir(), "aurelia-lane-detect-"));
  temporaryRoots.push(repoRoot);
  const packageRoot = join(repoRoot, "packages", "lane-harness");
  const probeRoot = join(packageRoot, "probes");
  const snapshotRoot = join(packageRoot, "snapshots");
  const runnerPath = join(packageRoot, "scripts", "run-lane.mjs");
  await mkdir(join(packageRoot, "scripts"), { recursive: true });
  await mkdir(probeRoot, { recursive: true });
  await mkdir(snapshotRoot, { recursive: true });
  await writeFile(runnerPath, "// synthetic lane runner\n");

  for (const [fixtureName, lanes] of Object.entries(fixtures)) {
    const fixtureRoot = join(repoRoot, "fixtures", fixtureName);
    await mkdir(join(fixtureRoot, "src"), { recursive: true });
    await writeFile(join(fixtureRoot, "src", "app.html"), "<template>${title}</template>\n");
    await writeFile(join(probeRoot, `${fixtureName}.probes.json`), JSON.stringify({
      fixture: `fixtures/${fixtureName}`,
      lanes,
    }));
    for (const lane of Object.keys(lanes)) {
      const snapshotDirectory = join(snapshotRoot, fixtureName);
      await mkdir(snapshotDirectory, { recursive: true });
      await writeFile(join(snapshotDirectory, `${lane}.snap.md`), `${fixtureName}/${lane}\n`);
    }
  }
  return { repoRoot, packageRoot, probeRoot, snapshotRoot, runnerPath };
}

function executionPlan(
  count: number,
  options: {
    readonly runnerPath?: string;
    readonly probeFile?: string;
    readonly repoRoot?: string;
  } = {},
) {
  return {
    concurrency: laneDetectionConcurrency,
    probes: count,
    repoRoot: options.repoRoot ?? "C:/synthetic-repo",
    runnerPath: options.runnerPath ?? "synthetic-runner.mjs",
    runs: Array.from({ length: count }, (_, index) => ({
      pairKey: `fixture-${index}/hover`,
      fixtureName: `fixture-${index}`,
      lane: "hover",
      probeCount: 1,
      probeIds: ["one"],
      probeFile: options.probeFile ?? `fixture-${index}.probes.json`,
    })),
  };
}

const quietLogger = {
  log() {},
  error() {},
};

function errorCode(error: unknown): string | null {
  return error != null && typeof error === "object" && "code" in error
    ? String((error as { readonly code?: unknown }).code ?? "")
    : null;
}

async function waitUntilProcessDead(pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (!processIsAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return !processIsAlive(pid);
}

function processIsAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

function terminateTestProcessTree(pid: number): void {
  if (!processIsAlive(pid)) return;
  if (process.platform === "win32") {
    spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The test-owned process already exited.
    }
  }
}
