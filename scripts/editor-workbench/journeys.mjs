import assert from "node:assert/strict";
import { until, saveAll, saveRename, renameRefusal, command } from "./window.mjs";
import { migrationJourneys, routeSetup } from "./migration.mjs";
import { continuous } from "./continuous.mjs";
import { authoring } from "./authoring.mjs";

const model = "product-card.ts";
const view = "product-card.html";
const caller = "app.html";
const app = "app.ts";
const hint = "display-hint.ts";
const active = { file: model, anchor: "labelText", offset: 3 };

function current(read) {
  return Object.fromEntries([model, view, app, caller, hint].map(name => [name, read(name)]));
}

export async function f2(page, oldName, newName) {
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
  await renameRefusal(page, to).waitFor();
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
  targets = [model, view], token = expected[model].includes("headlineText") ? "headlineText" : "labelText",
} = {}) {
  const visible = page.locator(".part.editor .monaco-editor:visible .view-lines").first();
  await until(label + ": active buffer", async () => (await visible.innerText()).includes(token));
  await saveRename({ page, read }, Object.fromEntries(targets.map(name => [name, expected[name]])), label);
  assert.deepEqual(current(read), expected);
  await snap(label);
}

const renamed = before => ({
  ...before,
  [model]: before[model].replace("labelText", "headlineText"),
  [view]: before[view].replace("labelText", "headlineText"),
});

async function reviewTitle(page, name) {
  await command(page, "Aurelia: Preview Rename");
  const picker = page.locator(".quick-input-widget:visible").first();
  const input = picker.locator("input:visible").first();
  await until("review title", async () => await input.isVisible() && await input.inputValue() === "title");
  await input.fill(name);
  await input.press("Enter");
  await picker.getByText("3 replacements in 3 files", { exact: true }).waitFor();
  return picker;
}

// Unlike the explicit alias in the other journeys, this public name changes
// in the caller, the class and its template. Start with only the caller up.
function cardRename(mode) {
  return {
    setup: () => ({ file: caller, anchor: "title.bind", offset: 2 }),
    async check(context) {
      const { page, read, snap } = context;
      const original = current(read);
      const before = { ...original };
      const targets = [caller, model, view];
      const tabs = page.locator(".tabs-container .tab");
      for (const file of [model, view]) assert.equal(await tabs.filter({ hasText: file }).count(), 0);
      const dirtyTab = file => page.locator(".tabs-container .tab.dirty").filter({ hasText: file });
      if (mode === "preview") {
        // Keep a draft in the same file. Preview must not save it, and
        // undoing the rename after saving must not remove it.
        await page.keyboard.press("Home");
        const draft = 'id="featured" ';
        await page.keyboard.insertText(draft);
        await page.keyboard.press("ArrowRight");
        before[caller] = before[caller].replace("title.bind", draft + "title.bind");
        const picker = await reviewTitle(page, "cardTitle");
        await picker.getByText("Continue to Confirmation", { exact: true }).click();
        const apply = page.locator(".monaco-dialog-box:visible").getByText("Apply Rename", { exact: true });
        await apply.waitFor();
        await snap("confirm");
        await apply.click();
        for (const file of targets) await dirtyTab(file).waitFor();
        assert.deepEqual(current(read), original, "Review must leave the entire edit buffered");
        await snap("unsaved");
      } else {
        await f2(page, "title", "cardTitle");
      }
      const after = {
        ...before,
        [caller]: before[caller].replace("title.bind", "card-title.bind"),
        [model]: before[model].replace("@bindable title", "@bindable cardTitle"),
        [view]: before[view].replace("${title}", "${cardTitle}"),
      };
      const check = (expected, token, label) => saveAndCheck(context, expected, label, { targets, token });
      await check(after, "card-title.bind", "renamed");
      await page.keyboard.press("Control+z");
      // Reproduce a partial save deterministically: persist the restored
      // caller only, then recover the two children without a second Undo.
      await until("restored caller", async () => {
        const text = await page.locator(".part.editor .view-lines:visible").first().innerText();
        return text.includes("title.bind") && !text.includes("card-title.bind");
      });
      await page.keyboard.press("Control+s");
      await until("only caller saved", () => read(caller) === before[caller]);
      for (const file of [model, view]) await dirtyTab(file).waitFor();
      assert.deepEqual(current(read), { ...after, [caller]: before[caller] });
      await snap("caller-saved");
      if (mode === "f2") {
        // While disk is split, can a fresh review see both restored buffers?
        // Cancelling that review must not consume the pending Redo.
        const picker = await reviewTitle(page, "heading");
        assert.equal(await picker.getByText("title → heading", { exact: true }).count(), 3);
        await snap("restored-plan");
        await page.keyboard.press("Escape");
        await picker.waitFor({ state: "hidden" });
        assert.deepEqual(current(read), { ...after, [caller]: before[caller] });
      }
      await check(before, "title.bind", "undone");
      await page.keyboard.press("Control+y");
      await check(after, "card-title.bind", "redone");
    },
  };
}

async function preview(context, intervention) {
  const { page, read, write, snap } = context;
  const before = current(read);
  const picker = page.locator(".quick-input-widget:visible").first();
  const proceed = picker.getByText("Continue to Confirmation", { exact: true }).first();
  const confirm = page.locator(".monaco-dialog-box:visible").getByText("Apply Rename", { exact: true }).first();
  const review = async (label, count) => {
    await command(page, "Aurelia: Preview Rename");
    const input = picker.locator("input:visible").first();
    await until("rename prompt", async () => await input.isVisible() && await input.inputValue() === "labelText");
    await input.fill("headlineText");
    await input.press("Enter");
    await proceed.waitFor();
    const summary = await picker.innerText();
    assert.ok(summary.includes(`${count} replacements in ${count} files`));
    assert.match(summary, /unchanged: display-label/u);
    assert.equal(summary.includes("p.labelText"), count === 3);
    await snap(label);
    return summary;
  };
  const initial = await review("plan", 2);
  await picker.getByText("labelText → headlineText", { exact: true }).first().click();
  const diff = page.locator(".part.editor .monaco-diff-editor:visible").first();
  // The outgoing picker can still have bounds while the first diff frame
  // paints. Require both the readable diff and a retired picker together.
  await until("unobscured old and new text in the native diff", async () => {
    if (await picker.isVisible() || !await diff.isVisible()) return false;
    const text = await diff.innerText();
    return text.includes("labelText") && text.includes("headlineText");
  });
  await snap("diff");
  await page.keyboard.press("Control+w");
  await proceed.click();
  await confirm.waitFor();
  await snap("confirmation");
  assert.deepEqual(current(read), before, "Review must not write to the app");
  if (intervention) {
    // Both invalidate the reviewed inputs, only a new use widens the edit.
    const comment = intervention === "comment";
    before[app] += comment ? "\n// Reviewed the card contract.\n"
      : "\nexport function readLabel(p: ProductCard) { return p.labelText; }\n";
    write(app, before[app]);
    await confirm.click();
    await page.locator(".notifications-toasts").getByText(/Confirmation stopped for labelText → headlineText/u).first().waitFor();
    await snap("stale");
    assert.equal(await page.locator(".tab.dirty").count(), 0);
    await saveAll(page);
    assert.deepEqual(current(read), before);
    const next = await review("fresh", comment ? 2 : 3);
    if (!comment) {
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
      assert.deepEqual(current(read), before);
      return;
    }
    assert.equal(next, initial);
    await proceed.click();
    await confirm.waitFor();
    await snap("reconfirm");
    assert.deepEqual(current(read), before);
  }
  // An old refusal for these same names can still be visible. Check the
  // actual result, including that Undo preserves the external comment.
  await confirm.click();
  await saveAndCheck(context, renamed(before), "applied");
  await page.keyboard.press("Control+z");
  await saveAndCheck(context, before, "undone");
}

export const journeys = {
  ...authoring,
  ...migrationJourneys,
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
  preview: { setup: computedAlias, check: context => preview(context) },
  closed: cardRename("f2"),
  "preview-draft": cardRename("preview"),
  stale: { setup: computedAlias, check: context => preview(context, "consumer") },
  recheck: { setup: computedAlias, check: context => preview(context, "comment") },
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
      const pair = { targets: [caller, hint] };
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
