import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseCLI } from "vitest/node";
import { selectionPlan, verifySelection } from "./vitest-selection.mjs";

const runner = fileURLToPath(new URL("./run-vitest.mjs", import.meta.url));
const root = fileURLToPath(new URL("../", import.meta.url));

test("the IDE support command includes the Windows Vite drive-spelling check and only distinct real files", () => {
  const { scripts } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const [node, script, ...files] = scripts["test:ide:support:built"].split(/\s+/u);
  assert.equal(node, "node");
  assert.equal(path.resolve(root, script), runner);
  const plan = selectionPlan({ filter: files, options: { root } });
  assert.equal(plan.onlyFiles, true);
  assert.ok(files.includes("packages/semantic-runtime/test/framework-versions-vite.test.ts"));
  const ids = new Set(plan.files.map(file => file.id));
  assert.equal(ids.has(undefined), false);
  assert.equal(ids.size, files.length);
});

test("option values and normal discovery are not explicit file requests; missing completion is not a skip", () => {
  const parse = (...args) => selectionPlan(parseCLI(["vitest", "run", "--root", root, ...args]));
  assert.equal(parse("packages/language-server/test", "-t", "ignored.test.ts"), null);
  const file = "packages/language-server/test/unit/document-kind.test.ts";
  const plan = parse(file + ":10");
  const selected = [plan.files[0].id];
  const report = verifySelection(plan, { reason: "passed", discovered: selected, selected, completed: [] });
  assert.match(report.errors.join("\n"), /No completion: .*document-kind\.test\.ts/u);
  assert.equal(report.skipped.length, 0);
  const completed = [{ file: selected[0], state: "passed", tests: [] }];
  const empty = verifySelection(plan, { reason: "passed", discovered: selected, selected, completed });
  assert.match(empty.errors.join("\n"), /No test cases/u);
  const deferred = verifySelection(plan, { reason: "passed", discovered: selected, selected: [], completed: [] });
  assert.match(deferred.errors.join("\n"), /Not queued/u);
});

test("real Vitest distinguishes missing, unselected, name-filtered, skipped and sharded files", t => {
  const dir = mkdtempSync(path.join(realpathSync(tmpdir()), "vitest inputs "));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, "test"));
  const good = "test/good.test.ts";
  const other = "test/other.test.ts";
  const excluded = "test/excluded.test.ts";
  const first = "test/close.test.ts";
  const nested = "nested/test/close.test.ts";
  mkdirSync(path.join(dir, "nested", "test"), { recursive: true });
  writeFileSync(path.join(dir, "vitest.config.mjs"),
    `export default { test: { globals: true, include: ['test/good.test.ts', 'test/other.test.ts', '**/close.test.ts'] } };`);
  writeFileSync(path.join(dir, good), "test('kept', () => {}); test.skip('platform', () => {});");
  writeFileSync(path.join(dir, other), "test('peer', () => {});");
  writeFileSync(path.join(dir, excluded), "test('excluded', () => {});");
  for (const file of [first, nested]) writeFileSync(path.join(dir, file), "test('same', () => {});");

  function run(status, ...args) {
    const result = spawnSync(process.execPath, [
      runner, "--root", dir, "--no-cache", "--maxWorkers=1", "--reporter=json", ...args,
    ], { encoding: "utf8", windowsHide: true });
    assert.equal(result.status, status, result.error?.message ?? result.stderr + result.stdout);
    return result;
  }
  function report(status, ...args) {
    const result = run(status, ...args);
    assert.ok(JSON.parse(result.stdout).success, "the Vitest JSON reporter remains available");
    const line = result.stderr.split(/\r?\n/u).find(line => line.startsWith("vitest-selection: "));
    assert.ok(line, result.stderr);
    return JSON.parse(line.slice("vitest-selection: ".length));
  }

  assert.match(run(1, good, "test/typo.test.ts").stderr, /Missing explicit Vitest file: test\/typo/u);
  const mixed = report(1, good, excluded);
  assert.deepEqual(mixed.omitted, [excluded]);
  assert.deepEqual(mixed.executed, [{ file: good, count: 1 }]);
  assert.deepEqual(mixed.skipped, [{ file: good, tests: ["platform"] }]);
  assert.deepEqual(mixed.errors, [`File not selected: ${excluded}`]);
  assert.deepEqual(report(1, first).errors, [`Unexpected file: ${nested}`]);

  const focused = report(0, good, other, "-t", "kept");
  assert.deepEqual(focused.errors, []);
  assert.deepEqual(focused.executed, [{ file: good, count: 1, tests: ["kept"] }]);
  assert.deepEqual(focused.skipped.flatMap(row => row.tests).sort(), ["peer", "platform"]);
  assert.match(report(1, good, "-t", "typo").errors.join("\n"), /No tests executed/u);

  const shard = report(0, good, other, "--shard=1/2");
  assert.deepEqual(shard.errors, []);
  assert.equal(shard.selected.length, 1);
  assert.equal(shard.deferred.length, 1);
  assert.deepEqual([...shard.selected, ...shard.deferred].sort(), [good, other]);
  const empty = report(0, good, "--shard=2/2", "--passWithNoTests");
  assert.deepEqual(empty.selected, []);
  assert.deepEqual(empty.deferred, [good]);
});
