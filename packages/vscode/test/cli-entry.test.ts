import { test } from "vitest";
import { checkCliEntry } from "../../../scripts/check-cli-entry.mjs";

test.each([
  ["vsix-artifact", ["--invalid"], /Usage: node scripts\/vsix-artifact\.mjs <pack\|verify>/u],
  ["verify-installed-vsix", ["--invalid"], /Unknown argument: --invalid/u],
  ["collect-extension-host-tails", ["--invalid"], /Unknown argument: --invalid/u],
  ["run-extension-host-tail-sample", [], /Usage: node run-extension-host-tail-sample\.mjs/u],
  ["generate-project-configuration-editor-schema", ["--invalid"], /Unknown argument '--invalid'/u],
])("%s rejects invalid input through physical and linked paths but does not run on import", (name, args, error) => {
  checkCliEntry(new URL(`../scripts/${name}.mjs`, import.meta.url), args, error);
});
