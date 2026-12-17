import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmdirSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isCliEntry } from "./is-cli-entry.mjs";

// Use only arguments which must be rejected before the command can do work.
export function checkCliEntry(script, args, expectedError) {
  const physical = realpathSync.native(fileURLToPath(script));
  const root = mkdtempSync(join(tmpdir(), "aurelia-cli-"));
  const link = join(root, "linked scripts");
  const alias = join(link, basename(physical));
  const run = (...argv) => spawnSync(process.execPath, argv, {
    cwd: root, encoding: "utf8", windowsHide: true, timeout: 15_000,
  });
  try {
    symlinkSync(dirname(physical), link, process.platform === "win32" ? "junction" : "dir");
    try {
      assert.notEqual(alias, physical);
      assert.equal(realpathSync.native(alias), physical);
      // Exercise the older Node path even when the child processes have import.meta.main.
      const missing = join(root, "missing.mjs");
      const legacy = (entry, ...execArgv) => isCliEntry(
        { url: script.href }, { argv: [process.execPath, entry], execArgv },
      );
      assert.equal(legacy(alias), true);
      // Exercise a different Windows spelling even without an 8.3 temp directory.
      if (process.platform === "win32" && /^[A-Z]:/u.test(physical)) {
        assert.equal(legacy(physical[0].toLowerCase() + physical.slice(1)), true);
      }
      assert.equal(legacy(missing), false);
      assert.equal(legacy(process.execPath), false);
      assert.equal(legacy(physical, "--eval", "import(...)"), false);
      assert.equal(legacy(alias, "-pe", "import(...)"), false);

      for (const entry of [physical, alias]) {
        const result = run(entry, ...args);
        assert.ifError(result.error);
        assert.equal(result.status, 1, `${entry} should reject invalid input: ${result.stderr}`);
        assert.match(result.stderr, expectedError);
      }

      const source = `await import(${JSON.stringify(pathToFileURL(alias).href)}); console.log("imported");`;
      for (const data of [physical, missing]) {
        const result = run("--input-type=module", "--eval", source, "--", data, ...args);
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout.trim(), "imported");
      }
    } finally {
      unlinkSync(link);
    }
  } finally {
    rmdirSync(root);
  }
}
