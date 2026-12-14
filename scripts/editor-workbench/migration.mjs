import assert from "node:assert/strict";
import { until, command, saveAll } from "./window.mjs";

const app = "app.ts";
const caller = "app.html";
const current = read => Object.fromEntries([app, caller, "main.ts"].map(name => [name, read(name)]));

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
  const picker = page.locator(".quick-input-widget:visible");
  const dialog = page.locator(".monaco-dialog-box:visible");
  const toast = page.locator(".notifications-toasts");
  await command(page, "Aurelia: Review Router Migration to #2595");
  await picker.locator(".monaco-list-row").filter({ hasText: 'load="reports"' }).first().click();
  await dialog.getByText("Review Change", { exact: true }).click();
  const preview = picker.getByText("Preview Change", { exact: true });
  await preview.waitFor();
  assert.match(await picker.innerText(), /1 placement\b/u);
  await snap("effects");
  if (!stale) {
    await picker.getByText("On #2595", { exact: true }).click();
    await dialog.waitFor();
    const text = await dialog.innerText();
    assert.match(text, /Destination: Report[\s\S]+Destination: Archive/u);
    assert.match(text, /Open original link: Report/u);
    assert.match(text, /Open original address: Archive/u);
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
    const row = picker.locator(".monaco-list-row").filter({ hasText: 'load="reports"' }).first();
    await row.waitFor();
    assert.doesNotMatch(await row.innerText(), /selects Archive/u);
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
  const picker = page.locator(".quick-input-widget:visible");
  const dialog = page.locator(".monaco-dialog-box:visible");
  const snapshot = () => ({ ...current(read), template: read("section.html"), script: read("section.ts") });
  const before = snapshot();
  const exact = label => page.getByText(label, { exact: true }).first();
  const review = async token => {
    await command(page, "Aurelia: Review Router Migration to #2595");
    await exact("Filter results…").click();
    await exact("Changed").click();
    const row = picker.locator(".monaco-list-row").filter({ hasText: token }).filter({ hasText: "/north" }).first();
    await row.click();
    await dialog.getByText("Review Change", { exact: true }).click();
  };
  await review('load="reports"');
  await dialog.getByText(/Review only/u).first().waitFor();
  assert.match(await dialog.innerText(), /south/iu, "The hidden unchanged placement must veto the edit");
  assert.equal(await exact("Apply Change").isVisible(), false);
  await snap("refused");
  await page.keyboard.press("Escape");
  await saveAll(page);
  assert.deepEqual(snapshot(), before);

  // The root call is shared too, but uses the same root from both parents.
  await review("'reports'");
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
  const bare = page.locator(".quick-input-widget:visible .monaco-list-row")
    .filter({ hasText: 'load="reports"' }).first();
  await command(page, "Aurelia: Review Router Migration to #2595");
  await bare.waitFor();
  assert.match(await bare.innerText(), /selects Archive/u);
  await snap("original");
  write(app, updated);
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
  assert.equal(read(app), updated);
}

export const migrationJourneys = {
  review: { setup: routeSetup, check: checkRouteReview },
  migrate: { setup: migrationSetup, check: context => migration(context, false) },
  "migration-stale": { setup: migrationSetup, check: context => migration(context, true) },
  "migration-shared": { setup: sharedSetup, check: shared },
};
