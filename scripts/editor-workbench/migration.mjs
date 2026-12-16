import assert from "node:assert/strict";
import { until, command, saveAll } from "./window.mjs";

const app = "app.ts";
const caller = "app.html";
const current = read => Object.fromEntries([app, caller, "main.ts"].map(name => [name, read(name)]));

// Use the same search box an author uses. A virtualized list only contains the
// visible rows, even when the command has collected the entire project.
function reviewUI(page) {
  const picker = page.locator(".quick-input-widget:visible").first();
  // The minimum host also keeps a hidden toggle-all checkbox in this widget.
  const input = picker.locator("input:visible:not([type=checkbox])").first();
  const choice = title => picker.getByText(title, { exact: true }).first();
  const row = (...terms) => terms.reduce((rows, hasText) => rows.filter({ hasText }), picker.locator(".monaco-list-row"));
  const launch = async () => {
    await command(page, "Aurelia: Review Router Migration to #2595");
    await until("project review", async () => await picker.isVisible() && /\bplacements?\b/u.test(await picker.innerText()));
  };
  const action = async title => {
    await input.fill(title);
    await choice(title).click();
  };
  const changed = async () => {
    await action("Filter Results…");
    await choice("Changed").click();
  };
  return { picker, input, choice, row, launch, action, changed };
}

export function routeSetup({ read, write }) {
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

function migrationSetup(context) {
  const start = routeSetup(context);
  context.write(caller, context.read(caller).replace("<au-viewport>", '<a load="reports">Again</a>\r\n<au-viewport>'));
  return start;
}

function frameworkSetup(context) {
  routeSetup(context);
  const { read, write } = context;
  // Both interpretations can resolve pickupCode, but only RC.1 creates
  // that local. A missing-member Problem is not a prerequisite for review.
  write("later.ts", "export class Later {}");
  write(app, read(app)
    .replace("class App {}", "class App { pickupCode = 'Fallback'; }")
    .replace("routes: [", "routes: [\n  { path: 'later', component: () => import('./later') },"));
  write(caller, read(caller) + `<let pickup_code.bind="'Desk'"></let><p>\${pickupCode}</p>\r\n`);
  return { file: app, anchor: "report-list" };
}

async function frameworkReview({ page, read, snap }) {
  const original = current(read);
  const { picker, input, choice, row } = reviewUI(page);
  const launch = () => command(page, "Aurelia: Review Framework Version");
  await launch();
  await choice("Compare with Aurelia 2.0.0-rc.1").waitFor();
  await snap("targets");
  await choice("Compare with Aurelia 2.0.0-rc.1").click();
  const binding = row("pickup_code", "templates");
  await binding.waitFor();
  assert.match(await picker.innerText(), /\b[1-9]\d* changed\b/u);
  assert.ok((await binding.innerText()).includes("pickupCode"));
  await snap("assessment");
  await binding.click();
  const dialog = page.locator(".monaco-dialog-box:visible");
  const open = dialog.getByText("Open Source", { exact: true });
  await open.waitFor();
  assert.match(await dialog.innerText(), /let-underscores[\s\S]+Targets 'pickup_code'[\s\S]+Targets 'pickupCode'/u);
  await snap("finding");
  await open.click();
  await until("template opened at the let target", async () =>
    (await page.title()).includes(caller) && (await page.locator(".part.statusbar").innerText()).includes("Ln 5, Col 17 (11 selected)"));
  await snap("source");

  // Both pins must survive the handoff. Even the corrected pin is
  // inspection-only here, unlike the dedicated migration command.
  for (const pin of ["1f1641b78b", "a46dfd2565"]) {
    await launch();
    await choice("Inspect active interpretation").waitFor();
    await input.fill(pin);
    await row("Compare with Router proposal #2595", pin).click();
    const link = row('load="reports"', "app.html:2:");
    await link.waitFor();
    assert.ok((await picker.innerText()).includes(`#2595 ${pin} · read-only`));
    await snap("inventory-" + pin);
    await choice("Review Router Rules").click();
    const navigation = choice("Back to navigation sites");
    await navigation.waitFor();
    assert.ok((await picker.innerText()).includes(pin));
    await input.fill("router.lazy-factory");
    const factory = row("router.lazy-factory", "later");
    await factory.waitFor();
    await snap("rules-" + pin);
    await factory.click();
    await open.waitFor();
    assert.match(await dialog.innerText(), /router\.lazy-factory[\s\S]+setup[\s\S]+Comparison[\s\S]+factory deferred until/u);
    assert.equal((await dialog.innerText()).split(pin).length - 1, 1);
    await snap("factory-" + pin);
    await dialog.getByText("Back", { exact: true }).click();
    await navigation.click();
    // The rules picker can itself contain an identically labelled link.
    // Wait for the navigation actions, not just for that reused label.
    await choice("Review Router Rules").waitFor();
    await link.waitFor();
    assert.ok((await picker.innerText()).includes(`#2595 ${pin} · read-only`));
    await link.click();
    await choice("Open Source").waitFor();
    assert.ok((await picker.innerText()).includes(`#2595 ${pin} · read-only`));
    assert.equal(await choice("Review Change").count(), 0);
    await snap("site-" + pin);
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "hidden" });
  }
  assert.equal(await page.locator(".tab.dirty").count(), 0);
  assert.deepEqual(current(read), original);
}

async function migration(context, stale) {
  const { page, read, write, snap } = context;
  const disk = current(read);
  const original = { ...disk };
  if (!stale) {
    // Keep an unrelated unsaved line across the edit, save and undo.
    const draft = "In progress";
    await page.keyboard.press("Control+End");
    await page.keyboard.insertText(draft);
    original[caller] += draft;
    await page.locator(".tab.dirty").first().waitFor();
  }
  const after = { ...original, [caller]: original[caller].replace('load="reports"', 'load="route: reports"') };
  const { picker, launch, row, choice } = reviewUI(page);
  const dialog = page.locator(".monaco-dialog-box:visible");
  const toast = page.locator(".notifications-toasts");
  await launch();
  await row('load="reports"', "app.html:2:").first().click();
  await choice("Review Change").click();
  const preview = picker.getByText("Preview Change", { exact: true });
  await preview.waitFor();
  assert.match(await picker.innerText(), /1 placement\b/u);
  await snap("effects");
  if (!stale) {
    await picker.getByText("On #2595", { exact: true }).click();
    await dialog.waitFor();
    const text = await dialog.innerText();
    assert.match(text, /Destination: Report[\s\S]+Destination: Archive/u);
    assert.match(text, /Open active href "\/reports": Report → Report/u);
    assert.match(text, /Open active written address "\/archive": Archive → Archive/u);
    await snap("urls");
    await dialog.getByText("Back", { exact: true }).click();
  }
  await preview.click();
  const diff = page.locator(".part.editor .monaco-diff-editor:visible").first();
  // Monaco renders some source spaces as non-breaking spaces.
  const replacement = /route:\sreports/u;
  await until("replacement in the native diff", async () =>
    await diff.isVisible() && replacement.test(await diff.innerText()));
  assert.equal(await picker.isVisible(), false);
  await snap("diff");
  await page.keyboard.press("Control+w");
  const confirm = dialog.getByText("Apply Change", { exact: true });
  await confirm.waitFor();
  await snap("confirmation");
  assert.match(await dialog.innerText(), /Copied link "\/reports" → Report/u);
  assert.match(await dialog.innerText(), /Written address "\/archive" → Archive/u);
  assert.deepEqual(current(read), disk);
  assert.equal(await page.locator(".tab.dirty").count(), stale ? 0 : 1);
  if (stale) {
    // Nothing changes in the template. The same bytes now refer to another route.
    const updated = original[app].replace("id: 'reports'", "id: 'records'");
    write(app, updated);
    await confirm.click();
    await toast.getByText(/No router change applied/u).first().waitFor();
    await snap("blocked");
    await toast.getByText("Recheck", { exact: true }).first().click();
    const link = row('load="reports"', "app.html:2:").first();
    await link.waitFor();
    assert.doesNotMatch(await link.innerText(), /Archive → Report/u);
    await snap("fresh");
    await page.keyboard.press("Escape");
    await saveAll(page);
    assert.deepEqual(current(read), { ...original, [app]: updated });
  } else {
    await confirm.click();
    await toast.getByText("Open Changed Site", { exact: true }).first().click();
    const view = page.locator(".part.editor .monaco-editor:visible .view-lines").first();
    const edited = async () => replacement.test(await view.innerText());
    await until("edited source", edited);
    await saveAll(page);
    await until("one saved edit", () => read(caller) === after[caller]);
    assert.deepEqual(current(read), after);
    await snap("applied");
    await page.keyboard.press("Control+z");
    await until("undo the migration", async () => !await edited());
    await saveAll(page);
    await until("original bytes", () => read(caller) === original[caller]);
    assert.deepEqual(current(read), original);
    await snap("undone");
  }
}

function sharedSetup(context) {
  const { read, write } = context;
  const start = routeSetup(context);
  write(app, "import { Section } from './section';\n" + read(app).replace("] })", `  { path: 'north', component: Section, routes: [
    { id: 'reports', path: 'history', component: Archive },
    { id: 'report-list', path: 'reports', component: Report },
  ] },
  { path: 'south', component: Section, routes: [
    { id: 'report-list', path: 'reports', component: Report },
  ] },
] })`));
  write(caller, "<au-viewport></au-viewport>\n");
  write("section.html", '<a load="reports">Reports</a>\n<au-viewport></au-viewport>\n');
  write("section.ts", `import { customElement, resolve } from 'aurelia';
import { IRouter } from '@aurelia/router';
import template from './section.html';
@customElement({ name: 'report-section', template })
export class Section {
  readonly root = resolve(IRouter);
  company() { return this.root.load('reports'); }
}
`);
  return { ...start, anchor: "viewport" };
}

async function shared({ page, read, snap }) {
  const { picker, launch, changed, row, choice } = reviewUI(page);
  const dialog = page.locator(".monaco-dialog-box:visible");
  const snapshot = () => ({ ...current(read), template: read("section.html"), script: read("section.ts") });
  const before = snapshot();
  const exact = label => page.getByText(label, { exact: true }).first();
  const review = async (token, file, label) => {
    await launch();
    await changed();
    const site = row(token, file);
    await site.first().waitFor();
    assert.equal(await site.count(), 1);
    await snap(label);
    await site.click();
    await choice("Review Change").click();
  };
  await review('load="reports"', "section.html", "filtered");
  await dialog.getByText(/Review only/u).first().waitFor();
  assert.match(await dialog.innerText(), /south/iu, "The hidden unchanged placement must veto the edit");
  assert.equal(await exact("Apply Change").isVisible(), false);
  await snap("refused");
  await page.keyboard.press("Escape");
  await saveAll(page);
  assert.deepEqual(snapshot(), before);

  // The root call is shared too, but uses the same root from both parents.
  await review("'reports'", "section.ts", "root");
  await exact("Preview Change").waitFor();
  const scope = await picker.innerText();
  assert.match(scope, /2 placements/u);
  for (const mount of ["/north", "/south"]) assert.ok(scope.includes(mount));
  await snap("both");
  await exact("Preview Change").click();
  const diff = page.locator(".part.editor .monaco-diff-editor:visible").first();
  await until("imperative diff", async () => await diff.isVisible() && (await diff.innerText()).includes("component:"));
  await snap("imperative");
  await page.keyboard.press("Control+w");
  await dialog.getByText("Apply Change", { exact: true }).click();
  await exact("Open Changed Site").click();
  await until("focus on the edited method", async () => (await page.title()).includes("section.ts"));
  await saveAll(page);
  const script = before.script.replace("load('reports')", "load({ component: 'reports' })");
  await until("closed target saved", () => read("section.ts") === script);
  assert.deepEqual(snapshot(), { ...before, script });
  await snap("applied");
  await page.keyboard.press("Control+z");
  await until("undo in the opened method", async () =>
    !(await page.locator(".part.editor .view-lines").first().innerText()).includes("component:"));
  await saveAll(page);
  await until("closed target restored", () => read("section.ts") === before.script);
  assert.deepEqual(snapshot(), before);
  await snap("undone");
}

async function checkRouteReview({ page, read, write, snap }) {
  const original = read(app);
  const updated = original.replace("id: 'reports'", "id: 'records'");
  assert.notEqual(updated, original);
  const { launch, row, choice } = reviewUI(page);
  const bare = row('load="reports"').first();
  await launch();
  await bare.waitFor();
  assert.match(await bare.innerText(), /Archive → Report/u);
  await snap("original");
  write(app, updated);
  await bare.click();
  const recheck = page.locator(".notifications-toasts").getByText("Recheck", { exact: true }).first();
  await recheck.waitFor();
  assert.equal(await page.getByText("Open Source", { exact: true }).count(), 0);
  await snap("invalidated");
  await recheck.click();
  await bare.waitFor();
  assert.doesNotMatch(await bare.innerText(), /Archive → Report/u);
  await bare.click();
  await choice("Open Source").waitFor();
  await row("Unchanged · App /").first().click();
  const detail = await page.locator(".monaco-dialog-box:visible").innerText();
  assert.match(detail, /Report via path/u);
  assert.doesNotMatch(detail, /Archive via id/u);
  await snap("rechecked");
  await page.keyboard.press("Escape");
  assert.equal(read(app), updated);
}

const projectChoice = "Choose App or Target…";

function manyLinks(context) {
  routeSetup(context);
  const links = Array.from({ length: 60 }, (_, i) => '<a load="reports">Report ' + (i + 1) + '</a>');
  context.write(caller, ["<!-- 📊 -->", ...links, "<au-viewport></au-viewport>", ""].join("\r\n"));
  return { file: app, anchor: "report-list" };
}

async function lastLink({ page, read, snap }) {
  const { launch, picker, input, choice, row, action } = reviewUI(page);
  const original = current(read);
  await launch();
  assert.match(await picker.innerText(), /60 of 60 sites changed/u);
  // The sites are independent, but opening the very same URL in a new tab
  // does not require checking off sixty copies of the same entry test.
  await action("Manual Checks");
  await row("/reports", "60 sites · entry only").first().waitFor();
  await row("/archive", "60 sites · entry only").first().waitFor();
  await snap("shared-entry");
  await page.keyboard.press("Escape");
  await row("app.html:2:4").first().waitFor();
  // The text is identical in every row. Only the location distinguishes this
  // occurrence, which wasn't even on the first two old placement pages.
  await input.fill("app.html:61:4");
  const site = row("app.html:61:4");
  await site.first().waitFor();
  await snap("last");
  await site.click();
  await choice("Open Source").click();
  await until("last occurrence", async () =>
    (await page.title()).includes(caller) && (await page.locator(".part.statusbar").innerText()).includes("Ln 61,"));
  await snap("source");
  await launch();
  await row("app.html:61:4").first().waitFor();
  assert.match(await picker.innerText(), /Last reviewed/u);
  await snap("returned");
  await page.keyboard.press("Escape");
  assert.deepEqual(current(read), original);
}

async function interrupt({ page, read, snap }) {
  const { picker, launch } = reviewUI(page);
  const before = current(read);
  const key = name => page.keyboard.press(name);
  const progress = page.locator(".notifications-toasts").getByText(/Reviewing router migration to #2595/u).first();
  await key("Control+d");
  await until("route id selected", async () =>
    (await page.locator(".part.statusbar").innerText()).includes("(7 selected)"));
  await command(page, "Aurelia: Review Router Migration to #2595");
  await progress.waitFor();
  // Don't wait for the results to be published. Every keystroke must stay
  // in the source, not a delayed QuickPick, and invalidate the old read.
  await page.keyboard.type("records");
  await progress.waitFor({ state: "hidden" });
  const editor = page.locator(".part.editor .view-lines").first();
  await until("complete draft id", async () => (await editor.innerText()).includes("'records'"));
  assert.equal(await picker.isVisible(), false);
  await key("Escape"); // dismiss any TypeScript suggestions
  await snap("interrupted");
  assert.deepEqual(current(read), before);
  await launch();
  assert.match(await picker.innerText(), /0 of 60 sites changed/u);
  assert.match(await picker.innerText(), /unsaved/iu);
  await snap("draft");
  await key("Escape");
  await key("Control+z");
  await until("undo draft", async () => !(await editor.innerText()).includes("'records'"));
  await saveAll(page);
  assert.deepEqual(current(read), before);
  await launch();
  assert.match(await picker.innerText(), /60 of 60 sites changed/u);
  await snap("restored");
  await key("Escape");
}

async function choose({ page, snap, read, sibling }) {
  const { launch, picker, action, choice, row } = reviewUI(page);
  const north = current(read), south = current(sibling.read);
  await launch();
  const link = row('load="reports"').first();
  assert.match(await link.innerText(), /Archive → Report/u);
  await action(projectChoice);
  await choice("south").waitFor();
  await snap("choices");
  await choice("Original #2595 · 1f1641b78b").click();
  await link.waitFor();
  assert.match(await picker.innerText(), /1f1641b78b/u);
  await link.click();
  await choice("Open Source").waitFor();
  assert.equal(await choice("Review Change").count(), 0, "Historical comparison must be read-only");
  await snap("historical");
  await choice("Back to Project").click();
  await link.waitFor();
  await action(projectChoice);
  await choice("south").click();
  await until("sibling app", async () => await link.isVisible() && (await picker.innerText()).includes("south"));
  assert.doesNotMatch(await link.innerText(), /Archive → Report/u);
  await snap("switched");
  await page.keyboard.press("Escape");
  assert.deepEqual(current(read), north);
  assert.deepEqual(current(sibling.read), south);
}

async function openGuide({ page, read, snap }) {
  const { launch, action, row } = reviewUI(page);
  const original = current(read);
  await launch();
  await action("Open Guide");
  await until("local migration guide", async () =>
    (await page.title()).includes("Router Migration.md") &&
    /Router\s+migration\s+to\s+#2595/u.test(await page.locator(".part.editor .view-lines").first().innerText()));
  await snap("guide");
  await page.keyboard.press("Control+w");
  await row('load="reports"').first().waitFor();
  await snap("resume");
  await page.keyboard.press("Escape");
  await saveAll(page);
  assert.deepEqual(current(read), original);
}

async function publishedLink({ page, read, snap }) {
  const { launch, changed, choice, row, action, picker } = reviewUI(page);
  const original = current(read);
  await launch();
  await action("Manual Checks");
  await row("/reports").first().waitFor();
  // Space in the search box is just a space. Move into the list first.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await picker.getByText("1 Selected", { exact: true }).waitFor();
  await page.keyboard.press("Enter");
  await row('href="reports"').first().waitFor();
  await action("Manual Checks");
  await picker.getByText("1 Selected", { exact: true }).waitFor();
  await snap("kept");
  await page.keyboard.press("Escape");
  await row('href="reports"').first().waitFor();
  await changed();
  await row('href="reports"').first().click();
  await choice("Review Change").click();
  await choice("Preview Change").click();
  const diff = page.locator(".part.editor .monaco-diff-editor:visible").first();
  await until("bound href diff", async () => await diff.isVisible() && (await diff.innerText()).includes("href.bind"));
  await page.keyboard.press("Control+w");
  await page.locator(".monaco-dialog-box:visible").getByText("Apply Change", { exact: true }).click();
  await page.locator(".notifications-toasts").getByText("Recheck", { exact: true }).first().click();
  // Both versions now render /archive. The original /reports has vanished
  // from the active href, but a person who copied it can still use it.
  await row("href.bind").first().waitFor();
  assert.match(await picker.innerText(), /Outside filter/u);
  await snap("outside");
  await action("Manual Checks");
  await row("old copied link", "/reports").first().waitFor();
  const checks = await picker.innerText();
  assert.match(checks, /old written address.*\/archive/u);
  assert.match(checks, /0 Selected/u, "Marks from before the edit must not certify the new review");
  await snap("history");
  await page.keyboard.press("Escape");
  await row("href.bind").first().waitFor();
  await page.keyboard.press("Escape");
  await saveAll(page);
  const after = original[caller].replace('href="reports"', 'href.bind="{ component: \'reports\' }"');
  await until("one reviewed attribute", () => read(caller) === after);
  await page.keyboard.press("Control+z");
  await until("original link", async () => !(await page.locator(".part.editor .view-lines").first().innerText()).includes("href.bind"));
  await saveAll(page);
  await until("original markup", () => read(caller) === original[caller]);
  assert.deepEqual(current(read), original);
}

export const migrationJourneys = {
  "framework-review": { setup: frameworkSetup, check: frameworkReview },
  review: { setup: routeSetup, check: checkRouteReview },
  "review-search": { setup: manyLinks, check: lastLink },
  "review-interrupt": {
    setup(context) {
      manyLinks(context);
      return { file: app, anchor: "id: 'reports'", offset: 7 };
    },
    check: interrupt,
  },
  "review-guide": { setup: routeSetup, check: openGuide },
  "review-history": {
    setup(context) {
      routeSetup(context);
      context.write(caller, '<a href="reports">Reports</a>\n<au-viewport></au-viewport>\n');
      return { file: caller, anchor: "reports" };
    },
    check: publishedLink,
  },
  "review-choice": {
    nested: true,
    setup(context) {
      const start = routeSetup(context);
      if (context.name === "south") context.write(app, context.read(app).replace("id: 'reports'", "id: 'records'"));
      return start;
    },
    check: choose,
  },
  migrate: { setup: migrationSetup, check: context => migration(context, false) },
  "migration-stale": { setup: migrationSetup, check: context => migration(context, true) },
  "migration-shared": { setup: sharedSetup, check: shared },
};
