const assert = require("node:assert/strict");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

// Mocha reports zero failures for an empty selection as well as a passing one.
// Only the parent knows whether a grep selected tests in another fresh host.
async function runMochaTests(mocha, shard) {
  const grep = process.env.AURELIA_LS_EXTENSION_HOST_GREP || "";
  if (grep) mocha.grep(grep);
  mocha.forbidOnly();
  mocha.forbidPending();

  const runner = await new Promise((resolve, reject) => {
    const active = mocha.run((failures) => {
      if (failures) reject(new Error(`${failures} extension-host test(s) failed.`));
      else resolve(active);
    });
    active.on("fail", (test, error) => {
      const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
      console.error(`[aurelia-extension-host] ${test.fullTitle()} failed:\n${detail.slice(0, 12_000)}`);
    });
  });
  const counts = {
    shard,
    grep,
    registered: mocha.suite.total(),
    selected: runner.total,
    passed: runner.stats.passes,
  };
  writeFileSync(process.env.AURELIA_LS_EXTENSION_HOST_COMPLETION, JSON.stringify(counts), { flag: "wx" });
}

function createTestSelection() {
  const grep = process.env.AURELIA_LS_EXTENSION_HOST_GREP || "";
  let total = 0;
  return {
    async launch(runTests, options) {
      const shard = options.extensionTestsEnv.AURELIA_LS_EXTENSION_HOST_SHARD;
      const directory = mkdtempSync(join(tmpdir(), "aurelia-host-completion-"));
      const completion = join(directory, "counts.json");
      try {
        await runTests({
          ...options,
          extensionTestsEnv: {
            ...options.extensionTestsEnv,
            AURELIA_LS_EXTENSION_HOST_GREP: grep,
            AURELIA_LS_EXTENSION_HOST_COMPLETION: completion,
          },
        });
        let counts;
        try {
          counts = JSON.parse(readFileSync(completion, "utf8"));
        } catch (cause) {
          throw new Error(`Missing or invalid Extension Host completion for ${shard}.`, { cause });
        }
        assert(counts?.shard === shard && counts.grep === grep, `Unexpected test selection for ${shard}.`);
        const { registered, selected, passed } = counts;
        assert(Number.isSafeInteger(registered) && registered > 0, `No tests registered for ${shard}.`);
        assert(
          Number.isSafeInteger(selected) && selected >= 0 && selected <= registered
            && (grep || selected === registered) && passed === selected,
          `Incomplete Extension Host run for ${shard}: registered=${registered} selected=${selected} passed=${passed}.`,
        );
        total += passed;
        console.log(`[aurelia-extension-host] shard=${shard} passed=${passed} registered=${registered}`);
        return selected === registered;
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
    finish() {
      if (!total) throw new Error(`No Extension Host tests matched grep ${JSON.stringify(grep)}.`);
      if (grep) console.log(`[aurelia-extension-host] focused grep run: ${total} passed; not full acceptance.`);
      return Object.freeze({ focusedGrep: Boolean(grep), passed: total });
    },
  };
}

module.exports = { createTestSelection, runMochaTests };
