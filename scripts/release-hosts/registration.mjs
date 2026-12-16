// Independent runtime, installed editor stdio and installed MCP. No checkout-built
// compiler, test double, direct semantic-runtime API or shared analysis cache.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { bundle, serveBoard } from './board.mjs';
import { archive, connectMcp, inspect, install, write } from './install.mjs';
import { connectEditor, inspectEditor, text, uri } from './lsp.mjs';
import { cases, registrationFixture } from './registration-fixture.mjs';
import { offset } from './review.mjs';
import { installApps } from './stage.mjs';

const str = { type: 'string' };
const { values } = parseArgs({ options: {
  candidate: str, tarball: str, sha256: str, out: str, offline: { type: 'boolean' },
  typescript: { ...str, default: '6.0.3' }, app: { ...str, default: 'alpha' }, 'native-only': { type: 'boolean' },
} });
assert.ok(values.out && !existsSync(values.out), 'Provide a fresh output path');
const witnessOnly = values['native-only'];
assert.ok(witnessOnly || (values.candidate && values.tarball && values.sha256), 'Provide both installations or --native-only');
const fixture = registrationFixture(values.typescript, values.app);
const { roots, active, sibling, view, child, peer, owner, app, set, digests } = fixture;
const { root } = roots;
const result = { node: process.version, roots, app, installed: installApps(roots, values.offline), phases: [] };
const save = () => write(values.out, result);
const relative = f => path.relative(root, f).split(path.sep).join('/');

async function observe(browser, directory, check) {
  const files = await bundle(directory, { typecheck: check });
  const { page, errors } = await serveBoard(browser, files);
  try {
    const read = selector => page.locator(selector).allTextContents();
    // Require attached hosts, not just absence of the expected text. Exercise
    // normal bindable updates too: a failed activation isn't a negative oracle.
    assert.deepEqual(await read('voyage-card h1'), ['Noord']);
    await page.locator('button').first().click();
    await page.getByText('NDSM', { exact: true }).waitFor();
    assert.deepEqual(await read('voyage-card h1'), ['NDSM']);
    const runtime = {
      root: await read('harbor-board > release-card'), child: await read('voyage-card release-card'),
      other: await read('harbor-board > other-card'), nested: await read('voyage-card other-card'),
      registry: await page.evaluate(() => globalThis.__registry ?? null),
    };
    assert.deepEqual(errors, []);
    return runtime;
  } finally { await page.close(); }
}

function expected(row) {
  const labels = { ReleaseCard: 'Package card', LocalCard: 'Local card', AlphaCard: 'Alpha card' };
  return {
    root: [labels[row.root] ?? ''], child: [labels[row.child] ?? ''],
    other: [labels[row.other] ?? ''], nested: [''],
    registry: row.id === 'member-despite-registry' ? null : row.registry ?? null,
  };
}

async function native() {
  const browser = await chromium.launch();
  try {
    result.chromium = browser.version();
    result.sibling = await observe(browser, sibling, true);
    assert.deepEqual(result.sibling, expected({}));
    for (const row of cases) {
      set(row);
      const phase = { id: row.id, digests: digests() };
      result.phases.push(phase);
      phase.native = await observe(browser, active, row.id === 'namespace');
      save();
      assert.deepEqual(phase.native, expected(row), row.id);
      assert.deepEqual(phase.digests, digests(), 'Sources changed while rendering ' + row.id);
      console.log(row.id, 'rendered', phase.native.root, phase.native.child);
    }
    result.nativeVerified = true;
  } finally {
    await browser.close();
    set(cases[0]);
  }
}

function requests(lsp, mcp, file, token) {
  const contents = text(file);
  const i = contents.indexOf(token);
  assert.ok(i >= 0 && contents.lastIndexOf(token) === i, 'Expected one ' + token);
  const lines = contents.slice(0, i + 2).split('\n');
  const position = { line: lines.length - 1, character: lines.at(-1).length };
  const projectKey = 'review-' + path.basename(path.dirname(path.dirname(file)));
  return {
    editor: (method, extra) => lsp.ask('textDocument/' + method, { textDocument: { uri: uri(file) }, position, ...extra }),
    agent: async (queryKind, extra) => {
      const scope = { workspaceRoot: root, projectKey };
      const explaining = queryKind === 'template-cursor-info';
      const { answer, value } = await mcp.tasks.task(explaining ? 'aurelia_explain' : 'aurelia_rename',
        { ...scope, filePath: relative(file), ...position, ...extra });
      // The task reports the selected definition, but not the compilation
      // lane. Prove the mounted context separately with the expert server.
      const raw = await mcp.expert.answer('aurelia_app_query', {
        ...scope, appRetention: 'retain-app', queryKind,
        cursor: { filePath: 'src/' + path.basename(file), ...position }, ...extra,
      });
      assert.equal(answer.selection, raw.selection);
      for (const key of explaining ? ['siteKind', 'selectedDefinition'] : ['status', 'reason', 'targetSource', 'edits']) {
        assert.deepEqual(value[key], raw.value[key], queryKind + ': ' + key);
      }
      return raw;
    },
  };
}

function location(targetUri, range) {
  const file = fileURLToPath(targetUri);
  const contents = text(file);
  return [relative(file), offset(contents, range.start), offset(contents, range.end)];
}

async function select(lsp, mcp, file, tag, target) {
  const { editor, agent } = requests(lsp, mcp, file, '<' + tag + '>');
  const links = await editor('definition');
  const hover = (await editor('hover'))?.contents?.value ?? null;
  const response = await agent('template-cursor-info');
  const data = response.value;
  // An unmounted authoring template can suggest a wider range of names.
  // Do not accept that as evidence of actual registration or absence.
  assert.equal(response.result, 'answered');
  assert.equal(response.selection, 'exact');
  assert.equal(data.template.compilationLane, 'app-runtime');
  assert.equal(data.siteKind, 'element-name');
  const definition = (links ?? []).map(link => location(link.targetUri, link.targetSelectionRange));
  const selected = data.selectedDefinition;
  const source = selected?.targetSource;
  const reported = source ? [source.path, source.start, source.end] : null;
  const result = { tag, target, definition, hover, reported, name: selected?.targetName ?? null, role: source?.sourceFileRole };
  if (!target) {
    return { ...result, matches: !definition.length && !selected && !hover?.includes('Implementation:') };
  }
  const local = target === 'LocalCard';
  const expected = local ? path.join(active, 'src/local.ts') : path.join(roots.libraryRoot, 'src/index.js');
  // The targetSource in a cursor query identifies the implementing class.
  // F12 on an alias instead selects its declared alias, or the primary name
  // when the HTML alias isn't a declaration on the class.
  const exact = (row, prefix, name) => {
    const index = text(expected).indexOf(prefix + name);
    assert.ok(index >= 0, 'Missing declaration ' + name);
    const start = index + prefix.length;
    return row?.[0] === relative(expected) && row[1] === start && row[2] === start + name.length;
  };
  const navigation = local ? exact(definition[0], '"', tag === 'release-card' ? tag : 'local-card')
    : exact(definition[0], 'class ', target);
  const matches = definition.length === 1 && navigation && exact(reported, 'class ', target)
    && selected.targetName === target && source.sourceFileRole === (local ? 'app-source' : 'external-source')
    && hover?.includes('Implementation: `' + target + '`');
  return { ...result, matches: Boolean(matches) };
}

async function rights(lsp, mcp) {
  const declaration = requests(lsp, mcp, view, '<release-card>');
  const refused = async promise => {
    try { await promise; return false; }
    catch (error) {
      if (error.code !== -32803) throw error;
      return error.message;
    }
  };
  const change = { newName: 'updated-card' };
  const prepare = await refused(declaration.editor('prepareRename'));
  const rename = await refused(declaration.editor('rename', change));
  const agent = (await declaration.agent('template-rename', change)).value;
  const denied = prepare && rename === prepare && agent.status === 'not-available'
    && agent.reason === 'source-not-editable' && agent.targetSource?.sourceFileRole === 'external-source'
    && agent.edits.length === 0;
  // A blanket refusal is not an edit policy. The owner's own method is
  // editable in both hosts, including the closed source behind the component.
  const own = requests(lsp, mcp, view, 'next()');
  const newName = 'advance';
  const prepared = await own.editor('prepareRename');
  const edit = await own.editor('rename', { newName });
  const plan = (await own.agent('template-rename', { newName })).value;
  assert.equal(prepared.placeholder, 'next');
  assert.ok(prepared.selectionKey);
  assert.equal(edit.aureliaRename.selectionKey, prepared.selectionKey);
  assert.equal(plan.status, 'available');
  const edits = edit.documentChanges.flatMap(({ textDocument, edits }) =>
    edits.map(item => [...location(textDocument.uri, item.range), item.newText]));
  const expected = [owner, view].map(file => {
    const start = text(file).indexOf('next()');
    assert.ok(start >= 0);
    return [relative(file), start, start + 4, newName];
  });
  assert.deepEqual(edits.sort(), expected.sort());
  assert.deepEqual(plan.edits.map(e => [e.source.path, e.source.start, e.source.end, e.newText]).sort(), edits);
  return { prepare, rename, refusal: agent.reason, matches: Boolean(denied), member: edits };
}

async function compare() {
  const editor = result.editor = await inspectEditor(values.candidate);
  const artifact = result.artifact = archive(values.tarball, values.sha256);
  const directory = mkdtempSync(path.join(tmpdir(), 'registration MCP-'));
  write(path.join(directory, 'package.json'), { private: true, type: 'module', dependencies: {
    '@aurelia-ls/mcp': artifact.specifier, typescript: values.typescript,
  } });
  install(directory, values.offline);
  const tool = result.tool = inspect(directory, artifact);
  assert.equal(tool.analyzer, values.typescript);
  const mismatches = result.mismatches = [];
  const lsp = await connectEditor(editor, root);
  try {
    for (const file of [view, child, peer]) await lsp.open(file);
    const mcp = await connectMcp(tool, root, artifact);
    try {
      assert.ok(mcp.tasks, 'Use a task candidate for registration');
      result.menus = mcp.menus;
      for (const [i, row] of cases.entries()) {
        const phase = result.phases[i];
        if (set(row)) {
          await lsp.change(view, text(view));
          await lsp.save(view);
        }
        assert.deepEqual(digests(), phase.digests);
        const evidence = phase.hosts = {};
        evidence.root = await select(lsp, mcp, view, 'release-card', row.root);
        evidence.child = await select(lsp, mcp, child, 'release-card', row.child);
        if (row.registry === 'selective' || row.alias) {
          evidence.other = await select(lsp, mcp, view, 'other-card', row.other);
          evidence.nested = await select(lsp, mcp, child, 'other-card');
        }
        if (row.global || row.id === 'namespace' || row.id === 'restored') {
          evidence.sibling = await select(lsp, mcp, peer, 'release-card');
        }
        if (row.id === 'named' || row.id === 'namespace' || row.id === 'restored') {
          evidence.rights = await rights(lsp, mcp);
        }
        assert.deepEqual(digests(), phase.digests);
        const issues = Object.keys(evidence).filter(key => !evidence[key].matches);
        if (issues.length) mismatches.push({ id: row.id, issues });
        console.log(row.id, 'installed', issues.length ? issues : 'OK');
        save();
      }
    } finally { await mcp.close(); }
  } finally { await lsp.close(); }
  assert.deepEqual(mismatches, []);
  result.verified = true;
}

try {
  await native();
  if (!witnessOnly) await compare();
} finally { save(); }
