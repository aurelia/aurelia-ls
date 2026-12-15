import { describe, expect, test } from "vitest";
import { parseConformanceArgs, selectAssertions } from "../scripts/semantic-conformance-selection.mjs";

const assertions = [
  { id: "card/template", fixture: "card", aureliaDomain: "bindable-contracts" },
  { id: "card/script", fixture: "card", aureliaDomain: "bindable-contracts" },
  { id: "other/markup", fixture: "other", aureliaDomain: "resource-registration" },
];

function select(...args: string[]) {
  return selectAssertions(assertions, parseConformanceArgs(args).filters);
}

describe("semantic conformance selection", () => {
  test("combines repeated selectors without duplicating matching assertions", () => {
    expect(select("--id=card/", "--id", "template", "--subdomain", "bindable-contracts"))
      .toEqual(assertions.slice(0, 2));
    expect(select("--aurelia-domain=bindable-contracts", "--subdomain", "resource-registration"))
      .toEqual(assertions);
    expect(select()).toEqual(assertions);
  });

  test("a valid selector cannot mask a typo or an incompatible second selector", () => {
    expect(() => select("--id", "card", "--id=otherz")).toThrow(/id='otherz'/u);
    expect(() => select("--fixture=card", "--fixture", "other", "--id=script")).toThrow(/fixture='other'/u);
    expect(() => selectAssertions([], {})).toThrow(/No semantic conformance assertions/u);
  });

  test("keeps the positional matrix form but rejects ambiguous or empty inputs", () => {
    expect(parseConformanceArgs(["slice.json", "--strict", "--known-gaps=gaps.json"]))
      .toMatchObject({ matrix: "slice.json", strict: true, knownGaps: "gaps.json" });
    expect(() => select("--id=")).toThrow(/non-empty/u);
    expect(() => select("--misspelled=value")).toThrow(/misspelled/u);
    expect(() => select("--strict=no")).toThrow(/strict/u);
    expect(() => select("--matrix", "slice.json", "other.json")).toThrow(/at most one/u);
    expect(() => select("--known-gaps=a", "--known-gaps=b")).toThrow(/at most one/u);
  });
});
