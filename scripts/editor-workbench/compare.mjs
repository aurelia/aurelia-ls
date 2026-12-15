// Functional comparison only. Never infer an improvement from a missing host,
// a missing marker, a timed-out picker or a failed assertion in the reference.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { installWorkbench } from "./install.mjs";
import { journeys, f2 } from "./journeys.mjs";
import { renameRefusal, runWindow, saveAll, until } from "./window.mjs";

const { values } = parseArgs({ options: {
  code: { type: "string" }, vsix: { type: "string" }, "extension-root": { type: "string" },
  reference: { type: "string" }, receipt: { type: "string" }, only: { type: "string" },
} });
assert.equal(process.platform, "win32");
assert.ok(values.code && values.vsix && values.reference && values.receipt,
  "Supply --code <Code.exe> --vsix <candidate.vsix> --reference <release.vsix> --receipt <release.manifest.json>");

const files = ["app.html", "app.ts", "product-card.ts", "product-card.html", "display-hint.ts"];
const sources = read => Object.fromEntries(files.map(name => [name, read(name)]));
const digest = file => createHash("sha256").update(readFileSync(file)).digest("hex");

function inputs(root) {
  const paths = ["package.json", "tsconfig.json", ...readdirSync(path.join(root, "src")).sort().map(f => "src/" + f)];
  for (const name of ["aurelia", "@aurelia/router"]) paths.push("node_modules/" + name + "/package.json");
  return Object.fromEntries(paths.map(file => [file, digest(path.join(root, file))]));
}

// Prove that this template was analyzed before counting a missing type error.
// Change a separate marker and require a second, current Problems publication.
async function diagnostics({ page, read, snap }) {
  const key = name => page.keyboard.press(name);
  const before = sources(read);
  const panel = page.locator(".part.panel").first();
  const observe = async (marker, label) => {
    await until("diagnostic for " + marker, async () => {
      const text = await panel.innerText();
      return text.includes('"' + marker + '"') && text.includes("[Ln 4, Col 8]");
    });
    await snap(label);
    const text = await panel.innerText();
    assert.equal(text.split("missing-expression-member").length - 1, 1);
    if (!text.includes("TS2345")) return false;
    assert.match(text, /TS2345: Argument of type 'string'/u);
    assert.equal(text.split("TS2345:").length - 1, 1);
    assert.match(text, /\[Ln 3, Col 19\]/u);
    return true;
  };
  await page.locator(".squiggly-error:visible").first().waitFor();
  await key("Control+Shift+m");
  const initial = await observe("northSentinel", "initial");
  await key("Control+1");
  await key("ArrowDown");
  await key("Control+d");
  await until("select independent marker", async () =>
    (await page.locator(".part.statusbar").innerText()).includes("(13 selected)"));
  await page.keyboard.type("editedSentinel");
  await key("Escape");
  const changed = await observe("editedSentinel", "changed");
  await key("Control+z");
  const restored = await observe("northSentinel", "restored");
  await saveAll(page);
  assert.deepEqual(sources(read), before);
  return { initial, changed, restored };
}

async function primary({ page, read, snap }) {
  const before = sources(read);
  const owner = "display-hint.ts";
  await f2(page, "message", "content");
  await until("keys changed", async () =>
    (await page.locator(".part.editor .view-lines").first().innerText()).includes("content.bind"));
  await until("attribute member edited", async () => read(owner).includes("@bindable content")
    || await page.locator(".tab.dirty").filter({ hasText: owner }).count());
  await saveAll(page);
  await until("member and keys saved", () => read(owner).includes("@bindable content")
    && read("app.html").includes("content.bind"));
  const expected = before[owner].replace("@bindable message", "@bindable content");
  const updated = read(owner).includes("defaultProperty: 'content'");
  assert.deepEqual(sources(read), {
    ...before, "app.html": before["app.html"].replaceAll("message", "content"),
    [owner]: updated ? expected.replace("defaultProperty: 'message'", "defaultProperty: 'content'") : expected,
  });
  await snap("saved");
  await keyFile(page, owner);
  await snap("declaration");
  return { updatedDefaultProperty: updated };
}

async function keyFile(page, name) {
  await page.keyboard.press("Control+p");
  const picker = page.locator(".quick-input-widget:visible");
  await picker.locator("input:visible:not([type=checkbox])").first().fill(name);
  await picker.getByText(name, { exact: true }).first().click();
  await until("open " + name, async () => (await page.title()).startsWith(name));
}

async function refusal({ page, read, snap, reference }, from, to) {
  const before = sources(read);
  await f2(page, from, to);
  const blocked = reference
    ? page.locator(".notifications-toasts").getByText(/Aurelia rename blocked/iu).first()
    : renameRefusal(page, to);
  await until("refusal or actual edit", async () => await blocked.isVisible() || await page.locator(".tab.dirty").count());
  const refused = await blocked.isVisible();
  await snap("outcome");
  await saveAll(page);
  const after = sources(read);
  const changed = files.filter(file => before[file] !== after[file]);
  if (refused) assert.deepEqual(changed, []);
  else assert.ok(changed.length, "A timeout or a missing provider is not evidence of an edit");
  await snap("saved");
  return { refused, changed };
}

const expectedDiagnostics = { initial: true, changed: true, restored: true };
const cases = {
  typing: journeys.typing,
  single: { ...journeys.nested, nested: false, setup: ctx => journeys.nested.setup({ ...ctx, name: "north" }),
    check: diagnostics, expected: expectedDiagnostics },
  nested: { ...journeys.nested, check: diagnostics, expected: expectedDiagnostics },
  primary: { ...journeys.primary, check: primary, expected: { updatedDefaultProperty: true } },
  capture: { ...journeys.capture, check: ctx => refusal(ctx, "labelText", "item"), expected: { refused: true, changed: [] } },
  resource: { ...journeys.resource, check: ctx => refusal(ctx, "product-card", "ProductCard"), expected: { refused: true, changed: [] } },
  related: journeys.related,
  explain: journeys.explain,
  available: journeys.available,
};
const names = values.only ? [values.only] : Object.keys(cases);
for (const name of names) assert.ok(Object.hasOwn(cases, name), "Unknown comparison: " + name);
const vscodeExecutablePath = realpathSync(values.code);
const output = mkdtempSync(path.join(tmpdir(), "aurelia-compare-"));
console.log("Comparison evidence:", output);
const evidence = { vscodeExecutablePath, executableSha256: digest(vscodeExecutablePath), runs: {} };
const save = () => writeFileSync(path.join(output, "result.json"), JSON.stringify(evidence, null, 2));
for (const side of ["reference", "candidate"]) {
  const outputRoot = path.join(output, side);
  mkdirSync(outputRoot);
  const { version, artifactSha256, verify, window } = await installWorkbench({
    vscodeExecutablePath, outputRoot, artifactPath: path.resolve(side === "reference" ? values.reference : values.vsix),
    extensionRoot: values["extension-root"] && realpathSync(values["extension-root"]),
    reference: side === "reference" ? JSON.parse(readFileSync(values.receipt, "utf8")) : undefined,
  });
  evidence.version ??= version;
  assert.equal(version, evidence.version);
  const result = evidence.runs[side] = { artifactSha256, before: verify(), cases: {} };
  save();
  try {
    for (const name of names) {
      const journey = cases[name];
      console.log("Starting", version, side, name);
      const app = path.join(outputRoot, name, "app");
      const roots = journey.nested ? ["north", "south"] : [""];
      const sample = result.cases[name] = {};
      await runWindow(window, name, {
        ...journey,
        async check(context) {
          sample.inputs = roots.map(root => inputs(path.join(app, root)));
          if (side === "candidate") assert.deepEqual(sample.inputs, evidence.runs.reference.cases[name].inputs);
          sample.outcome = await journey.check({ ...context, reference: side === "reference" }) ?? "passed";
          save();
          if (side === "candidate" && journey.expected) assert.deepEqual(sample.outcome, journey.expected);
        },
      });
      sample.completed = true;
      console.log(side, name, sample.outcome);
      save();
    }
  } finally {
    result.after = verify();
    save();
  }
}
assert.equal(evidence.executableSha256, digest(vscodeExecutablePath));
evidence.verified = true;
save();
