import assert from "node:assert/strict";
import { until } from "./window.mjs";
import { checkRouteReview, continuous } from "./continuous.mjs";

const model = "product-card.ts";
const view = "product-card.html";
const caller = "app.html";
const app = "app.ts";
const hint = "display-hint.ts";
const active = { file: model, anchor: "labelText", offset: 3 };

function current(read) {
  return Object.fromEntries([model, view, app, caller, hint].map(name => [name, read(name)]));
}

async function saveAll(page) {
  await page.keyboard.press("Control+k");
  await page.keyboard.press("s");
  await page.locator(".tabs-container .tab.dirty").first().waitFor({ state: "hidden" });
}

async function f2(page, oldName, newName) {
  await page.keyboard.press("F2");
  const input = page.locator(".rename-box input:visible, .rename-box textarea:visible, input.rename-input:visible").first();
  await input.waitFor();
  assert.equal(await input.inputValue(), oldName);
  await input.fill(newName);
  assert.equal(await input.inputValue(), newName);
  await input.press("Enter");
}

async function refusal({ page, read, snap }, from, to) {
  const before = current(read);
  await f2(page, from, to);
  await page.locator(".notifications-toasts").getByText(/Aurelia rename blocked/i).first().waitFor();
  await snap("refused");
  assert.equal(await page.locator(".tabs-container .tab.dirty").count(), 0, "Partial edit left in a buffer");
  await saveAll(page);
  assert.deepEqual(current(read), before, "Refusal must not turn into a built-in provider edit");
}

function computedAlias({ read, write }) {
  write(model, read(model)
    .replace("@customElement", 'const publicName = "display-" + "label";\n\n@customElement')
    .replace("attribute: 'display-label'", "attribute: publicName"));
  return active;
}

async function saveAndCheck({ page, read, snap }, expected, label, {
  origin = model, dependent = view, token = expected[model].includes("headlineText") ? "headlineText" : "labelText",
} = {}) {
  const visible = page.locator(".part.editor .monaco-editor:visible .view-lines").first();
  await until(label + ": active buffer", async () => (await visible.innerText()).includes(token));
  // A closed target can be saved by native rename and reopened dirty by
  // undo. Don't issue Save All during the gap between the two notifications.
  await until(label + ": dependent buffer", async () =>
    read(dependent) === expected[dependent] || await page.locator(".tab.dirty").filter({ hasText: dependent }).count() > 0);
  await saveAll(page);
  await until(label + ": save", () => read(origin) === expected[origin] && read(dependent) === expected[dependent]);
  assert.deepEqual(current(read), expected);
  await snap(label);
}

const renamed = before => ({
  ...before,
  [model]: before[model].replace("labelText", "headlineText"),
  [view]: before[view].replace("labelText", "headlineText"),
});

async function preview(context, { changeOtherFile }) {
  const { page, read, write, snap } = context;
  const before = current(read);
  const input = page.locator(".quick-input-widget input:visible").first();
  await page.keyboard.press("F1");
  await input.fill(">Aurelia: Preview Rename");
  await page.getByText("Aurelia: Preview Rename", { exact: true }).first().waitFor();
  await input.press("Enter");
  await until("rename prompt", async () => await input.isVisible() && await input.inputValue() === "labelText");
  await input.fill("headlineText");
  await input.press("Enter");
  const apply = page.getByText("Apply All Changes", { exact: true }).first();
  await apply.waitFor();
  const picker = page.locator(".quick-input-widget:visible").first();
  const summary = await picker.innerText();
  assert.match(summary, /2 replacements in 2 files/u);
  assert.match(summary, /unchanged: display-label/u);
  await snap("plan");
  if (!changeOtherFile) {
    await picker.getByText("labelText → headlineText", { exact: true }).first().click();
    const diff = page.locator(".part.editor .monaco-diff-editor:visible").first();
    await until("old and new text in the native diff", async () => {
      if (!await diff.isVisible()) return false;
      const text = await diff.innerText();
      return text.includes("labelText") && text.includes("headlineText");
    });
    assert.equal(await picker.isVisible(), false, "The picker obscures the diff");
    await snap("diff");
    await page.keyboard.press("Control+w");
    await apply.waitFor();
  }
  await apply.click();
  const confirm = page.getByText("Apply Rename", { exact: true }).first();
  await confirm.waitFor();
  await snap("confirmation");
  assert.deepEqual(current(read), before, "Review must not write to the app");
  if (changeOtherFile) {
    // Not an edit target: validating only the two displayed edits would miss this use.
    const external = before[app] + "\nexport function readLabel(p: ProductCard) { return p.labelText; }\n";
    write(app, external);
    await confirm.click();
    await page.locator(".notifications-toasts").getByText(/Aurelia rename blocked/i).first().waitFor();
    await snap("stale");
    await saveAll(page);
    assert.deepEqual(current(read), { ...before, [app]: external });
  } else {
    await confirm.click();
    await saveAndCheck(context, renamed(before), "applied");
    await page.keyboard.press("Control+z");
    await saveAndCheck(context, before, "undone");
  }
}

function routeSetup({ read, write }) {
  write("main.ts", "import { RouterConfiguration } from '@aurelia/router';\n"
    + read("main.ts").replace("Aurelia.app(", "Aurelia.register(RouterConfiguration).app("));
  write(app, `import { route } from '@aurelia/router';
import { customElement } from 'aurelia';
import template from './app.html';
@customElement({ name: 'archive-page', template: 'Archive' }) export class Archive {}
@customElement({ name: 'report-page', template: 'Report' }) export class Report {}
@route({ routes: [
  { id: 'reports', path: 'archive', component: Archive },
  { id: 'report-list', path: 'reports', component: Report },
] })
@customElement({ name: 'route-lab', template })
export class App {}
`);
  write(caller, '<!-- 📊 -->\r\n<a load="reports">Open</a>\r\n'
    + '<a load="rep?ref=123#frag">Filtered</a>\r\n<au-viewport></au-viewport>\r\n');
  return { file: caller, anchor: "rep?", offset: 3 };
}

export const journeys = {
  review: { setup: routeSetup, check: checkRouteReview },
  ...continuous,
  opening: {
    onOpen: true,
    setup: computedAlias,
    async check(context) {
      const before = current(context.read);
      await f2(context.page, "labelText", "headlineText");
      await saveAndCheck(context, renamed(before), "renamed");
    },
  },
  preview: { setup: computedAlias, check: context => preview(context, { changeOtherFile: false }) },
  stale: { setup: computedAlias, check: context => preview(context, { changeOtherFile: true }) },
  route: {
    settings: { "aurelia.routerComparison": "redesign-2595-a46dfd2565", "editor.suggest.showWords": false },
    setup: routeSetup,
    async check({ page, read, snap }) {
      const before = current(read);
      await page.keyboard.press("Control+Space");
      const list = page.locator(".suggest-widget.visible");
      const match = list.locator(".label-name").filter({ hasText: /^reports$/u }).first();
      await match.waitFor();
      await snap("choices");
      await match.click();
      await list.first().waitFor({ state: "hidden" });
      await saveAll(page);
      const expected = before[caller].replace("rep?", "reports?");
      await until("preserved query and fragment", () => read(caller) === expected);
      await snap("accepted");
      await page.keyboard.press("Control+z");
      await until("undo completion", async () =>
        (await page.locator(".part.editor .view-lines").first().innerText()).includes("rep?"));
      await saveAll(page);
      await until("original bytes", () => read(caller) === before[caller]);
      assert.deepEqual(current(read), before);
      await page.keyboard.press("ArrowUp");
      await page.keyboard.press("Control+k");
      await page.keyboard.press("Control+i");
      const hover = page.locator(".monaco-hover:visible").filter({ hasText: "a46dfd2565" }).first();
      await hover.waitFor();
      assert.match(await hover.innerText(), /Archive \(id\) → Report \(path\)/u);
      await snap("hover");
      await page.keyboard.press("Escape");
      await page.keyboard.press("F12");
      const line = before[app].split("\n").findIndex(s => s.includes("component: Archive")) + 1;
      await until("definition under the active rules", async () =>
        (await page.title()).startsWith(app) && (await page.locator(".part.statusbar").innerText()).includes("Ln " + line + ","));
      await snap("definition");
    },
  },
  capture: {
    setup({ read, write }) {
      write(view, read(view).replace("<p>", '<p repeat.for="item of [1,2,3]">'));
      return active;
    },
    check: context => refusal(context, "labelText", "item"),
  },
  resource: {
    setup: () => ({ file: caller, anchor: "product-card", offset: 3 }),
    check: context => refusal(context, "product-card", "ProductCard"),
  },
  primary: {
    setup({ read, write }) {
      write(hint, read(hint).replace(/\r\n/gu, "\n")
        .replace("name: 'display-hint',", "name: 'display-hint',\n  defaultProperty: 'message',")
        .replace("@bindable tone", "@bindable message = '';\n  @bindable tone"));
      write(caller, [
        '<section display-hint="message.bind: titleText; tone.bind: accentTone"></section>',
        '<section display-hint="message.one-time: titleText"></section>',
        '<section display-hint="message: Hello; tone: blue"></section>',
        '<section display-hint.bind="titleText"></section>',
        "",
      ].join("\n"));
      return { file: caller, anchor: "message.bind" };
    },
    async check(context) {
      const { page, read } = context;
      const before = current(read);
      // The three explicit keys, the member and defaultProperty must move
      // together. The final display-hint.bind relies on the latter, not its spelling.
      const after = {
        ...before,
        [hint]: before[hint].replace("defaultProperty: 'message'", "defaultProperty: 'content'")
          .replace("@bindable message", "@bindable content"),
        [caller]: before[caller].replaceAll("message", "content"),
      };
      await f2(page, "message", "content");
      const pair = { origin: caller, dependent: hint };
      await saveAndCheck(context, after, "changed", { ...pair, token: "content.bind" });
      await page.keyboard.press("Control+z");
      await saveAndCheck(context, before, "undone", { ...pair, token: "message.bind" });
    },
  },
  undo: {
    setup: computedAlias,
    async check(context) {
      const { page, read } = context;
      const before = current(read);
      await f2(page, "labelText", "headlineText");
      await saveAndCheck(context, renamed(before), "renamed");
      await page.keyboard.press("Control+z");
      await saveAndCheck(context, before, "undone");
      await page.keyboard.press("Control+y");
      await saveAndCheck(context, renamed(before), "redone");
    },
  },
  quickfix: {
    setup({ read, write }) {
      write(view, read(view).replace("labelText", "titel"));
      return { file: view, anchor: "titel" };
    },
    async check({ page, read, write, snap }) {
      const before = current(read);
      const bulb = page.locator(".lightBulbWidget:visible, .codicon-lightbulb:visible, .codicon-lightbulb-autofix:visible");
      await bulb.first().click();
      const declare = page.getByText("Declare member 'titel' on ProductCard", { exact: true }).first();
      await declare.waitFor();
      await snap("offered");
      const external = before[model].replace("class ProductCard {", "class ProductCard {\n  titel = 'external';");
      write(model, external);
      // The older host places a pointer guard over the newly opened menu.
      // Accept the focused suggestion with the keyboard on both hosts.
      await page.keyboard.press("Enter");
      await page.getByText(/Aurelia code action was not applied/i).first().waitFor();
      await snap("withdrawn");
      await saveAll(page);
      assert.deepEqual(current(read), { ...before, [model]: external });
    },
  },
};
