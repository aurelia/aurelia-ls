import assert from "node:assert/strict";
import { saveAll, until } from "./window.mjs";

const view = "app.html";
const owner = "app.ts";
const setup = () => ({ file: view, anchor: "product-card", offset: 3 });
const inFile = (page, file) => until(file + " focused", async () => (await page.title()).startsWith(file));

// A programmatic command invocation doesn't test the keybinding's when clause.
async function related({ page, snap, read }) {
  const before = read(view);
  const press = key => page.keyboard.press(key);
  await press("Control+f");
  const regex = page.locator(".find-widget:visible .codicon-regex:not([aria-disabled=true])").first();
  await regex.waitFor();
  const checked = await regex.getAttribute("aria-checked");
  assert.ok(checked === "true" || checked === "false");
  await press("Alt+r");
  await until("Find's regex toggle", async () => await regex.getAttribute("aria-checked") !== checked);
  assert.ok((await page.title()).startsWith(view));
  await snap("find");
  await press("Escape");
  await regex.waitFor({ state: "hidden" });
  await press("Alt+r");
  await inFile(page, owner);
  await snap("owner");
  await press("Alt+r");
  await inFile(page, view);
  assert.equal(read(view), before);
}

function discovery(page) {
  const picker = page.locator(".quick-input-widget:visible").first();
  const search = picker.locator("input:visible:not([type=checkbox])").first();
  const discover = async () => {
    const name = "Aurelia: Go to Resource Available to Active Template...";
    // The palette snapshots command contexts on open. Reopen it if the
    // asynchronous template-ownership check hasn't populated the menu yet.
    await until("template command available", async () => {
      await page.keyboard.press("F1");
      await search.fill(">" + name);
      const offered = picker.getByText(name, { exact: true }).first();
      try {
        await offered.waitFor({ timeout: 1_000 });
        return true;
      } catch (error) {
        if (error.name !== "TimeoutError") throw error;
      }
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "hidden" });
      return false;
    });
    await search.press("Enter");
    await until("resource discovery", async () => await picker.isVisible()
      && (await picker.innerText()).includes("Resources available to app-root"));
  };
  return { picker, search, discover };
}

// The extension-host API can see this action, but not its actual modal.
async function explain({ page, snap, read, reference }, navigate = false) {
  const before = read(view);
  // Establish that the active template has a working provider, then cancel
  // its picker. The next keystroke must belong to this editor, not discovery.
  const { picker, discover } = discovery(page);
  // A diagnostic publication can replace a live Quick Fix list in VS Code.
  // Wait for this document's independent marker rather than a fixed delay.
  await page.keyboard.press("Control+Shift+m");
  const panel = page.locator(".part.panel").first();
  await panel.getByText(/"explanationSentinel"/u).first().waitFor();
  await page.keyboard.press("Control+1");
  // VS Code can replace the active Quick Fix list when the first package.json
  // registers JSON providers, even on an unrelated HTML document. Exercise
  // the manifest first so both installs start this comparison after that.
  await page.keyboard.press("Control+p");
  await picker.locator("input:visible:not([type=checkbox])").first().fill("package.json");
  await picker.getByText("package.json", { exact: true }).first().click();
  await inFile(page, "package.json");
  await page.keyboard.press("Control+Shift+o");
  await picker.getByText("name", { exact: true }).first().waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  await page.keyboard.press("Alt+ArrowLeft");
  await inFile(page, view);
  await discover();
  await picker.locator(".monaco-list-row").filter({ hasText: "product-card" }).first().waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden" });
  const item = page.getByText("Explain how Aurelia uses this attribute", { exact: true }).first();
  const dialog = page.locator(".monaco-dialog-box:visible").first();
  await page.keyboard.press("Control+.");
  await item.waitFor();
  await snap("action");
  // The minimum host guards a newly opened Quick Fix menu against stray
  // pointer events. Accept its focused action with the keyboard.
  await page.keyboard.press("Enter");
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /Aurelia gives value\.bind one runtime effect/u);
  if (!reference) {
    const body = (await dialog.innerText()).replace(/\s+/gu, " ");
    assert.match(body, /Authored value: titleText/u);
    assert.equal(body.match(/titleText/gu)?.length, 1);
    assert.match(body, /Property binding targets “value”\./u);
    assert.equal(body.match(/Property binding/gu)?.length, 1);
    assert.doesNotMatch(body, /binds the value to|typed effect rows|Refresh this explanation|compiler products|aliasLabel/iu);
    await dialog.getByRole("button", { name: "Show attribute", exact: true }).waitFor();
  }
  await snap("effect");
  await page.keyboard.press(navigate ? "Enter" : "Escape");
  await dialog.waitFor({ state: "hidden" });
  if (navigate) {
    await inFile(page, view);
    await page.locator(".part.statusbar:visible").getByText(/Ln 2, Col 20 \(10 selected\)/u).first().waitFor();
    await snap("attribute");
    assert.equal(await dialog.isVisible(), false);
    assert.equal(await page.locator(".tab.dirty").count(), 0);
    await page.keyboard.press("Escape");
  }
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText("draft");
  await page.locator(".tab.dirty").first().waitFor();
  await page.keyboard.press("Control+z");
  await saveAll(page);
  assert.equal(read(view), before);
}

async function available({ page, snap, read, write, reference }) {
  const before = read(view);
  const original = read(owner);
  const changed = original.replace("[ProductCard, DisplayHint]", "[DisplayHint]");
  assert.notEqual(changed, original);
  const { picker, search, discover } = discovery(page);
  const select = async name => {
    await search.fill(name);
    const resource = picker.locator(".monaco-list-row").filter({ hasText: name }).first();
    await resource.waitFor();
    return resource;
  };
  await discover();
  const target = await select("product-card");
  await snap("available");
  // Keep the class and import; remove only its admission to this template.
  write(owner, changed);
  await target.click();
  // A change to the whole scope can restart discovery, while loss of the
  // selected resource alone can dismiss it with a refusal.
  const notice = page.locator(".notifications-toasts").getByText(/no longer available/iu).first();
  const rows = picker.locator(".monaco-list-row");
  await until("stale resource withdrawn", async () => {
    if (await notice.isVisible()) return true;
    if (!await picker.isVisible()) return false;
    // The title can still name the withdrawn choice. Only rows can be taken.
    const choices = await rows.allInnerTexts();
    return choices.some(row => row.includes("display-hint")) && !choices.some(row => row.includes("product-card"));
  });
  if (!reference && await picker.isVisible()) {
    assert.match(await picker.innerText(), /Results changed · “product-card” not opened/u);
  }
  await snap("withdrawn");
  assert.ok((await page.title()).startsWith(view));
  if (!await picker.isVisible()) await discover();
  await (await select("display-hint")).click();
  await inFile(page, "display-hint.ts");
  await snap("unaffected");
  await page.keyboard.press("Control+w");
  await inFile(page, view);
  write(owner, original);
  // The palette is populated at open time. First check that this editor
  // has regained the component, not just focus after closing the script.
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Control+i");
  await page.locator(".monaco-hover:visible").filter({ hasText: /product.?card/iu }).first().waitFor();
  await snap("recognized");
  await page.keyboard.press("Escape");
  await discover();
  await (await select("product-card")).click();
  await inFile(page, "product-card.ts");
  await snap("restored");
  assert.equal(read(view), before);
  assert.equal(read(owner), original);
}

function explanationSetup({ read, write }) {
  write(view, read(view).replace("<main>", '<main>\n  <input value.bind="titleText">')
    .replace("</main>", '  <p>${explanationSentinel}</p>\n</main>'));
  return { file: view, anchor: "value.bind", offset: 3 };
}

export const authoring = {
  related: { setup, check: related },
  explain: { setup: explanationSetup, check: explain },
  "explain-source": { setup: explanationSetup, check: context => explain(context, true) },
  available: { setup, check: available },
};
