import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

const runnerUrl = new URL("../scripts/run-extension-host-tests.mjs", import.meta.url).href;
type Env = Record<string, string>;

// Use the package's real Mocha in a child, not a mock of its filtering, pending
// or callback behavior. No VS Code, extension build or fixture install needed.
function child(env: Env, tests = `
  test(shard + " first", () => {});
  test(shard + " second", () => {});
`) {
  const result = spawnSync(process.execPath, ["--eval", `
    const Mocha = require("mocha");
    const { runMochaTests } = require("./test/extension-host/test-completion.cjs");
    const mocha = new Mocha({ reporter: "dot" });
    const shard = process.env.AURELIA_LS_EXTENSION_HOST_SHARD;
    const test = (title, body) => mocha.suite.addTest(new Mocha.Test(title, body));
    ${tests}
    runMochaTests(mocha, shard).catch(error => { console.error(error); process.exitCode = 1; });
  `], { cwd: join(import.meta.dirname, ".."), env: { ...process.env, ...env }, windowsHide: true, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr);
}

afterEach(() => vi.unstubAllEnvs());

async function exercise(
  args: string[],
  grep: string,
  launch: (env: Env) => void = child,
) {
  const runner = await import(runnerUrl);
  vi.stubEnv("AURELIA_LS_EXTENSION_HOST_GREP", grep);
  const launches: string[] = [];
  const paths: string[] = [];
  const root = mkdtempSync(join(tmpdir(), "aurelia-host-test-"));
  const plan = runner.parseRunnerArguments(args);
  let reports = 0;
  try {
    const result = await runner.runExtensionHostTests(plan, {
      electron: {
        ProgressReportStage: { ResolvedVersion: "resolved" },
        makeConsoleReporter: () => ({ report() {} }),
        downloadAndUnzipVSCode: ({ reporter }: { reporter: { report: (input: unknown) => void } }) => {
          reporter.report({ stage: "resolved", version: "1.123.4" });
          return process.execPath;
        },
        runTests: ({ extensionTestsEnv: env }: { extensionTestsEnv: Env }) => {
          launches.push(env.AURELIA_LS_EXTENSION_HOST_SHARD);
          if (env.AURELIA_LS_EXTENSION_HOST_COMPLETION) paths.push(env.AURELIA_LS_EXTENSION_HOST_COMPLETION);
          launch(env);
        },
      },
      staticContractSha256: "a".repeat(64),
      allocateEditorUiPort: () => 9191,
      authenticateReport: () => { reports++; },
      prepareWorkspace: (shard: string) => ({
        testWorkspace: join(root, shard, "app.code-workspace"),
        userDataDirectory: join(root, shard, "user-data"),
        extensionsDirectory: join(root, shard, "extensions"),
        resourceDiscoveryReport: join(root, "report.json"),
      }),
    });
    return { launches, reports, ...result };
  } finally {
    rmSync(root, { force: true, recursive: true });
    for (const path of paths) expect(existsSync(dirname(path))).toBe(false);
  }
}

const worker = ["--worker", "--shard=worker-lifecycle"];
test("aggregates grep across fresh hosts but rejects an all-empty selection", async () => {
  await expect(exercise([], "rename-reliability first")).resolves.toEqual({
    launches: ["worker-lifecycle", "rename-reliability", "product-support"],
    reports: 0,
    passed: 1,
    focusedGrep: true,
  });
  await expect(exercise([], "no such test")).rejects.toThrow(/No Extension Host tests matched grep/u);
  await expect(exercise(worker, "no such test")).rejects.toThrow(/No Extension Host tests matched grep/u);
});

test("accepts a single focused run, authenticating full product runs and any emitted report", async () => {
  await expect(exercise(["--ipc"], "")).resolves.toMatchObject({ reports: 1, passed: 2, focusedGrep: false });
  await expect(exercise(worker, "first")).resolves.toMatchObject({ launches: ["worker-lifecycle"] });
  await expect(exercise(["--ipc"], "first")).resolves.toMatchObject({ reports: 0 });
  await expect(exercise(["--ipc"], "product-support")).resolves.toMatchObject({ reports: 1 });
  await expect(exercise(["--ipc"], "second", (env) => {
    child(env);
    writeFileSync(env.AURELIA_LS_RESOURCE_DISCOVERY_HOST_REPORT, "{}");
  })).resolves.toMatchObject({ reports: 1 });
});

test("requires real registration, no selected pending tests and a successful child", async () => {
  await expect(exercise(worker, "", env => child(env, ""))).rejects.toThrow(/No tests registered/u);
  for (const body of [
    'test("pending");',
    'test("pending", function() { this.skip(); });',
    'test("passed", () => {}); test("pending");',
    'test("failed", () => { throw new Error("broken"); });',
  ]) {
    await expect(exercise(worker, "", env => child(env, body))).rejects.toThrow(/extension-host test\(s\) failed/u);
  }
});

test("does not mistake a clean process exit or incomplete counts for a test result", async () => {
  await expect(exercise(worker, "", () => {})).rejects.toThrow(/Missing or invalid Extension Host completion/u);
  await expect(exercise(worker, "", env => {
    writeFileSync(env.AURELIA_LS_EXTENSION_HOST_COMPLETION, "{");
  })).rejects.toThrow(/Missing or invalid Extension Host completion/u);
  await expect(exercise(worker, "", env => {
    child(env);
    throw new Error("exit after report");
  })).rejects.toThrow("exit after report");
  for (const change of [{ shard: "other" }, { grep: "other" }, { passed: 0 }, { registered: 2 }]) {
    await expect(exercise(worker, "", env => {
      writeFileSync(env.AURELIA_LS_EXTENSION_HOST_COMPLETION, JSON.stringify({
        shard: "worker-lifecycle", grep: "", registered: 1, passed: 1, selected: 1, ...change,
      }));
    })).rejects.toThrow(/Unexpected test selection|Incomplete Extension Host run/u);
  }
});
