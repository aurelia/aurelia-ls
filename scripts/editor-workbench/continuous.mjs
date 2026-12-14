import assert from "node:assert/strict";
import { until } from "./window.mjs";

const model = "product-card.ts";
const view = "product-card.html";
const caller = "app.html";
const source = "app.ts";
const nativeRename = page => page.locator(".rename-box input:visible, .rename-box textarea:visible, input.rename-input:visible").first();
const quickInput = page => page.locator(".quick-input-widget input:visible").first();
const panel = page => page.locator(".part.panel").first();

async function command(page, name) {
  await page.keyboard.press("F1");
  const input = quickInput(page);
  await input.fill(">" + name);
  await page.locator(".quick-input-widget:visible").getByText(name, { exact: true }).first().waitFor();
  await input.press("Enter");
}

export async function checkRouteReview({ page, read, write, snap }) {
  const original = read(source);
  const updated = original.replace("id: 'reports'", "id: 'records'");
  assert.notEqual(updated, original);
  const bare = page.locator(".quick-input-widget:visible .monaco-list-row")
    .filter({ hasText: 'load="reports"' }).first();
  await command(page, "Aurelia: Review Router Migration to #2595");
  await bare.waitFor();
  assert.match(await bare.innerText(), /selects Archive/u);
  await snap("original");
  write(source, updated);
  await bare.click();
  const recheck = page.locator(".notifications-toasts").getByText("Recheck", { exact: true }).first();
  await recheck.waitFor();
  assert.equal(await page.getByText("Open Source", { exact: true }).count(), 0);
  await snap("invalidated");
  await recheck.click();
  await bare.waitFor();
  assert.doesNotMatch(await bare.innerText(), /selects Archive/u);
  await bare.click();
  await page.getByText("Open Source", { exact: true }).first().waitFor();
  const detail = await page.locator(".monaco-dialog-box").innerText();
  assert.match(detail, /Report via path/u);
  assert.doesNotMatch(detail, /Archive via id/u);
  await snap("rechecked");
  await page.keyboard.press("Escape");
  assert.equal(read(source), updated);
}

async function save(page) {
  await page.keyboard.press("Control+k");
  await page.keyboard.press("s");
  await page.locator(".tab.dirty").first().waitFor({ state: "hidden" });
}

async function expectProblems(page, name) {
  // A second, unrelated error must not vanish when the edited one is repaired.
  await until("Problems for " + (name ?? "the unchanged sentinel only"), async () => {
    const text = await panel(page).innerText();
    return text.includes('"unrelatedIssue"') && text.includes("[Ln 5, Col 8]")
      && (!name || (text.includes('"' + name + '"') && text.includes("[Ln 3, Col 11]")))
      && text.split("missing-expression-member").length - 1 === (name ? 2 : 1);
  });
}

async function typeMember(page, from, to) {
  // Select the current token rather than replacing the document via an API.
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+d");
  await until("word selection", async () =>
    (await page.locator(".part.statusbar").innerText()).includes("(" + from.length + " selected)"));
  await page.keyboard.type(to);
  await page.keyboard.press("Escape");
}

const typing = {
  setup({ write }) {
    write(view, [
      "\uFEFF<article>", "  <h2>${title}</h2>", "  <p>📊 ${labelText}</p>",
      "  <span>${tone}</span>", "  <p>${unrelatedIssue}</p>", "</article>", "",
    ].join("\r\n"));
    return { file: view, anchor: "labelText", offset: 2 };
  },
  async check({ page, read, snap }) {
    const original = read(view);
    const key = name => page.keyboard.press(name);
    await page.locator(".squiggly-error:visible").first().waitFor();
    await key("Control+Shift+m");
    await expectProblems(page);
    await key("Control+1");
    await snap("sentinel");
    let last = "labelText";
    for (const word of ["earlierProblem", "unfinishedValue", "unknownStop"]) {
      await typeMember(page, last, word);
      last = word;
    }
    await expectProblems(page, last);
    await snap("dirty");
    assert.equal(read(view), original);
    await typeMember(page, last, "labelText");
    await expectProblems(page);
    await snap("repaired");
    await key("Control+z");
    await expectProblems(page, last);
    await key("Control+y");
    await expectProblems(page);
    await typeMember(page, "labelText", "persistedName");
    await expectProblems(page, "persistedName");
    await save(page);
    const persisted = original.replace("labelText", "persistedName");
    await until("saved incorrect token", () => read(view) === persisted);
    await key("Control+w");
    await until("closed view", async () => !(await page.title()).includes(view));
    await key("Control+Shift+t");
    await until("reopened view", async () => (await page.title()).includes(view));
    await expectProblems(page, "persistedName");
    await snap("reopened");
    await typeMember(page, "persistedName", "labelText");
    await expectProblems(page);
    await save(page);
    await until("saved repair including BOM and CRLF", () => read(view) === original);
    await key("ArrowLeft");
    await key("Control+k");
    await key("Control+i");
    const hover = page.locator(".monaco-hover:visible").filter({ hasText: "labelText" }).first();
    await hover.waitFor();
    assert.match(await hover.innerText(), /string/u);
    await snap("hover");
    await key("Escape");
    await key("F12");
    const declaration = read(model).split("\n").findIndex(s => s.includes("labelText =")) + 1;
    await until("definition after reopening", async () =>
      (await page.title()).includes(model)
        && (await page.locator(".part.statusbar").innerText()).includes("Ln " + declaration + ","));
    await snap("definition");
  },
};

const retire = {
  setup: () => ({ file: caller, anchor: "product-card", offset: 2 }),
  async check({ page, read, snap, changeActivation, clientLog }) {
    const old = read(caller);
    const declaration = read(model);
    const resources = page.getByText("Aurelia Resources", { exact: true }).first();
    await resources.waitFor();
    await page.keyboard.press("F2");
    const input = nativeRename(page);
    await input.waitFor();
    assert.equal(await input.inputValue(), "product-card");
    await snap("prepared");
    changeActivation("off");
    await resources.waitFor({ state: "hidden" });
    changeActivation("on");
    await until("replacement language client", () => clientLog()?.includes(" from explicit-override"));
    await resources.waitFor();
    // If the original HTML provider disappeared, VS Code may otherwise
    // continue with a local-only built-in HTML tag edit.
    await input.fill("ProductCard");
    await input.press("Enter");
    await page.locator(".notifications-toasts").getByText(/Aurelia rename blocked/i).first().waitFor();
    await snap("refused");
    assert.equal(await page.locator(".tab.dirty").count(), 0);
    assert.equal(read(model), declaration);
    assert.equal(read(caller), old);
    await page.keyboard.press("F2");
    await input.waitFor();
    await input.fill("travel-card");
    await input.press("Enter");
    await until("recovered template edit", async () =>
      (await page.locator(".part.editor .view-lines").first().innerText()).includes("travel-card"));
    await save(page);
    await until("recovered declaration and both tags", () =>
      read(model) === declaration.replace("name: 'product-card'", "name: 'travel-card'")
        && read(caller) === old.replaceAll("product-card", "travel-card"));
    await snap("recovered");
  },
};

const focus = {
  setup: () => ({ file: model, anchor: "labelText" }),
  async check({ page, read, snap }) {
    const original = read(source);
    const key = name => page.keyboard.press(name);
    await command(page, "Aurelia: Preview Rename");
    const input = quickInput(page);
    await until("name input", async () => await input.isVisible() && await input.inputValue() === "labelText");
    await input.fill("headlineText");
    await input.press("Enter");
    const picker = page.locator(".quick-input-widget:visible");
    await picker.getByText("labelText → headlineText", { exact: true }).first().click();
    await page.locator(".monaco-diff-editor:visible").first().waitFor();
    await key("Control+p");
    await input.fill(source);
    await picker.getByText(source, { exact: true }).first().click();
    await until("sibling editor", async () => (await page.title()).startsWith(source));
    await key("Control+End");
    await page.keyboard.type("// before ");
    const diff = page.locator(".tabs-container .tab").filter({ hasText: "Close preview to continue" });
    await diff.click({ button: "middle" });
    await diff.waitFor({ state: "detached" });
    await page.keyboard.type("and after");
    await snap("continued");
    assert.equal(await picker.count(), 0);
    assert.ok((await page.title()).includes(source));
    await save(page);
    await until("typing stayed in the sibling editor", () => read(source) === original + "// before and after");
    assert.ok(read(model).includes("labelText"));
    assert.ok(read(view).includes("labelText"));
  },
};

const nested = {
  nested: true,
  setup({ name, read, write }) {
    const isNorth = name === "north";
    write(model, read(model)
      .replace("export class ProductCard {", "export class ProductCard { // " + name)
      .replace("@bindable title =", "produce(amount: number) { return amount; }\n  @bindable title =")
      .replace("labelText = '';", isNorth ? "labelText: string = 'north';" : "labelText: number = 42;"));
    if (!isNorth) write(source, read(source).replace("aliasLabel = 'Roadside Lamp';", "aliasLabel = 35;"));
    write(view, [
      "\uFEFF<article>", "  <h2>" + name + " ${title}</h2>", "  <p>📊 ${produce(labelText)}</p>",
      "  <b>${" + name + "Sentinel}</b>", "</article>", "",
    ].join("\r\n"));
    return { file: view, anchor: "labelText", offset: 2 };
  },
  async check({ page, read, sibling, snap }) {
    const key = name => page.keyboard.press(name);
    const before = read(view);
    const other = sibling.read(view);
    const argumentError = "TS2345: Argument of type 'string'";
    const check = (withError, both) => until("nested diagnostics", async () => {
      const problems = await panel(page).innerText();
      return problems.includes("northSentinel") && (!both || problems.includes("southSentinel"))
        && (withError
          ? problems.includes(argumentError) && problems.includes("[Ln 3, Col 19]")
          : !problems.includes("TS2345"));
    });
    await page.locator(".squiggly-error:visible").first().waitFor();
    await key("Control+Shift+m");
    await check(true, false);
    await snap("north");
    await key("Control+1");
    await typeMember(page, "labelText", "42");
    await check(false, false);
    await snap("fixed");
    await key("Control+p");
    await quickInput(page).fill("south/src/product-card.html:3:21");
    const match = page.locator(".quick-input-widget:visible .monaco-list-row")
      .filter({ hasText: view }).filter({ hasText: "south" }).first();
    await match.click();
    await check(false, true);
    await key("Control+k");
    await key("Control+i");
    const hover = page.locator(".monaco-hover:visible").filter({ hasText: "labelText" }).first();
    await hover.waitFor();
    assert.match(await hover.innerText(), /number/u);
    await snap("south");
    await key("Escape");
    await key("F12");
    await until("definition in the correct project", async () =>
      /\/\/\s+south/u.test(await page.locator(".part.editor .view-lines").first().innerText()));
    await snap("south-definition");
    await page.locator(".tabs-container .tab.dirty").filter({ hasText: view }).first().click();
    await key("Control+z");
    await check(true, true);
    await snap("restored");
    assert.equal(read(view), before);
    assert.equal(sibling.read(view), other);
  },
};

export const continuous = { typing, retire, focus, nested };
