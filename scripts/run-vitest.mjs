import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { selectionPlan, verifySelection } from "./vitest-selection.mjs";

const args = process.argv.slice(2);
const require = createRequire(import.meta.url);
const vitestPkg = require.resolve("vitest/package.json");
const vitestCli = path.join(path.dirname(vitestPkg), "vitest.mjs");

const env = { ...process.env };
const nodeOptions = env.NODE_OPTIONS ?? "";
if (!/(?:^|\s)--max-old-space-size=\d+(?:\s|$)/.test(nodeOptions)) {
  env.NODE_OPTIONS = `${nodeOptions} --max-old-space-size=2048`.trim();
}

let scratch;
try {
  const vitestArgs = ["run"];
  if (!args.some(arg => /^--max(?:Workers|-workers)(?:=|$)/u.test(arg))) vitestArgs.push("--maxWorkers=2");
  let plan;
  if (args.some(arg => /\.(?:test|spec)\./iu.test(arg)) && !args.some(arg => ["-h", "--help"].includes(arg))) {
    // Let Vitest distinguish filenames from option values (-t, --config, ...).
    const { parseCLI } = await import("vitest/node");
    const parsed = parseCLI(["vitest", "run", ...args]);
    plan = selectionPlan(parsed);
    if (plan) {
      scratch = mkdtempSync(path.join(realpathSync(tmpdir()), "aurelia-vitest-"));
      env.AURELIA_LS_VITEST_SELECTION = path.join(scratch, "selection.json");
      if (!parsed.options.reporter?.length) vitestArgs.push("--reporter=default");
      const reporter = fileURLToPath(new URL("./vitest-selection.mjs", import.meta.url));
      vitestArgs.push(`--reporter=${reporter.split(path.sep).join("/")}`);
    }
  }
  const result = spawnSync(process.execPath, [vitestCli, ...vitestArgs, ...args], { stdio: "inherit", env });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  if (plan && existsSync(env.AURELIA_LS_VITEST_SELECTION)) {
    const receipt = JSON.parse(readFileSync(env.AURELIA_LS_VITEST_SELECTION, "utf8"));
    const report = verifySelection(plan, receipt);
    console.error("vitest-selection:", JSON.stringify(report));
    if (report.errors.length) process.exitCode = 1;
  } else if (plan && result.status === 0) {
    throw new Error("Missing Vitest file-selection receipt.");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
}
