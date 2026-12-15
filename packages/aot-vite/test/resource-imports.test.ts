import { describe, expect, it } from "vitest";

import type { AotBuildSession } from "../src/contracts.js";
import { ResourceImports } from "../src/resource-imports.js";

const owner = "/project/src/board.ts";
const target = "/project/node_modules/@demo/cards/src/index.js";
const session: AotBuildSession = {
  artifactFor() { throw new Error("not a template"); },
  packageImportsFor() {
    return {
      imports: [{ specifier: "@demo/cards", sourcePath: target }],
      matchesScriptBindings: () => true,
    };
  },
  ownsSource: ({ sourcePath }) => sourcePath === target,
};

describe("AOT package delivery", () => {
  it("requires the verified target on the correct consuming module", async () => {
    const checks = new ResourceImports();
    await checks.verify(session, owner, owner, false, async () => ({ id: target }));
    const emitted = { code: "ok", importedIds: [target] };
    expect(() => checks.assertGraph(() => emitted)).toThrow(/verified resource source/);
    checks.recordValidatedSource(target);
    expect(() => checks.assertGraph(id => id === owner ? { code: "ok", importedIds: [] } : emitted))
      .toThrow(/verified resource source/);
    expect(() => checks.assertGraph(() => emitted)).not.toThrow();
  });

  it("rejects unverified external, transformed and dev-optimized targets", async () => {
    const checks = new ResourceImports();
    for (const result of [null, { id: target, external: true }, { id: target + "?raw" }]) {
      await expect(checks.verify(session, owner, owner, false, async () => result)).rejects.toThrow(/Cannot verify/);
    }
    await expect(checks.verify(session, owner, owner, true, async () => ({ id: target })))
      .rejects.toThrow(/Cannot validate/);
  });

  it("does not lend an earlier source validation to a different module ID for the same file", async () => {
    const checks = new ResourceImports();
    const alternate = target.replace("/index.js", "/./index.js");
    await checks.verify(session, owner, owner, false, async () => ({ id: target }));
    const graph = () => ({ code: "ok", importedIds: [alternate] });
    checks.recordValidatedSource(target);
    expect(() => checks.assertGraph(graph)).toThrow(/verified resource source/);
    checks.recordValidatedSource(alternate);
    const source = checks.assertGraph(graph);
    expect(source(target)).toBe(target);
    expect(source(alternate)).toBe(target);
  });
});
