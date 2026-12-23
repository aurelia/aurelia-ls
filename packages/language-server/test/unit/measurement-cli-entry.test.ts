import { test } from "vitest";
import { checkCliEntry } from "../../../../scripts/check-cli-entry.mjs";

test.each(["measure-incrementality", "measure-protocol-responsiveness", "measure-workspace-scale"])(
  "%s rejects invalid input through physical and linked paths but does not run on import",
  (name) => {
    checkCliEntry(new URL(`../../scripts/${name}.mjs`, import.meta.url), ["--invalid"], /Unknown argument '--invalid'/u);
  },
);
