// From the repo root, after building the framework checkout and both hosts:
// node --test scripts/application-histories/navigation-hosts.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { digest, fixtureInputs, read } from '../release-hosts/install.mjs';
import { connectEditor, uri } from '../release-hosts/lsp.mjs';
import { offset } from '../release-hosts/review.mjs';
import { navigationFixture } from './navigation.mjs';

const version = '2.0.0-rc.2';
const app = 'src/app.ts';
const initial = [['north', 'North'], ['south', 'South']];
const swapped = [['north', 'South'], ['south', 'North']];
const single = [['north', 'South']];

// Only the mount table changes. The address set, both symbols, component
// declarations, the selected files and even the size of the first edit
// are the same. A stale answer can look plausible in either direction.
function history(original) {
  const draft = original.replace("path: 'north', component: North", "path: 'north', component: South")
    .replace("path: 'south', component: South", "path: 'south', component: North");
  const one = draft.replace("  { path: 'south', component: North },\n", '');
  assert.notEqual(draft, original);
  assert.equal(draft.length, original.length);
  assert.notEqual(one, draft);
  return [
    { id: 'initial', saved: original, disk: initial },
    { id: 'swap draft', saved: original, disk: initial, draft, overlay: swapped },
    { id: 'swap saved', saved: draft, disk: swapped },
    { id: 'one placement', saved: one, disk: single },
    { id: 'restore draft', saved: one, disk: single, draft: original, overlay: initial },
    { id: 'restored', saved: original, disk: initial },
  ];
}

function stageFramework(root) {
  // A declaration alias can typecheck a call without proving which router
  // service owns it. Link the built packages as in linkedRouterReviewApp.
  const packages = path.join(root, 'node_modules/@aurelia');
  mkdirSync(packages, { recursive: true });
  for (const name of ['router', 'kernel', 'runtime-html']) {
    const dir = realpathSync(path.resolve('aurelia/packages', name));
    const pkg = read(path.join(dir, 'package.json'));
    assert.equal(pkg.name, '@aurelia/' + name);
    assert.equal(pkg.version, version);
    realpathSync(path.join(dir, pkg.types));
    symlinkSync(dir, path.join(packages, name), 'junction');
  }
}

function span(location, file, text) {
  if (location.uri) {
    assert.equal(location.uri, uri(file));
    assert.equal(location.contentRevision, 'sha256:' + digest(text));
    return [offset(text, location.range.start), offset(text, location.range.end)];
  }
  assert.equal(location.filePath, file);
  return [location.start, location.end];
}

function selection(site) {
  // The TS expression includes its quotes. The template value does not.
  return site.kind === 'call' ? [site.start - 1, site.end + 1] : [site.start, site.end];
}

function check(rows, mounts, kind, root, table, branches) {
  // Compare entire placement tuples, not independently sorted columns.
  const actual = rows.map(row => {
    assert.equal(row.status, 'planned', row.reason);
    assert.equal(row.activeProfile, version);
    assert.equal(row.receiver, kind === 'link' ? 'template' : 'IContextRouter');
    assert.equal(row.origin.component, 'Dispatch');
    assert.equal(row.prefix, 'parent');
    assert.equal(row.parentSteps, 1);
    const { destination, address, href, reload } = row.outcome;
    assert.equal(href, kind === 'link' ? address : null);
    const layout = row.chain[1];
    const registration = span(layout.source, path.join(root, app), table);
    const segment = address.split('/')[1];
    assert.equal(table.slice(...registration), "{ path: '" + segment + "', component: " + layout.component + ' }');
    // Both destinations are spelled 'reports'. Check the actual declaration,
    // not just the spelling at the returned source address.
    const expected = branches.indexOf("'reports', component: " + destination.component + ' }');
    assert.ok(expected >= 0);
    const target = span(destination.declaration, path.join(root, 'src/branches.ts'), branches);
    assert.deepEqual(target, [expected, expected + "'reports'".length]);
    assert.equal(reload.component, destination.component);
    return [address, row.chain.map(level => level.component), row.start.component, row.matched.component, destination.component];
  });
  assert.deepEqual(actual.sort(), mounts.map(([segment, layout]) => [
    '/' + segment + '/reports', ['App', layout, 'Dispatch'], layout, layout, layout + 'Reports',
  ]));
}

function connectCli(root) {
  const child = spawn(process.execPath, [path.resolve('packages/mcp/out/query.js'), '--jsonl'],
    { cwd: root, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  return {
    async ask(request) {
      child.stdin.write(JSON.stringify(request) + '\n');
      const line = await lines.next();
      assert.ok(!line.done, 'Query CLI exited without answering');
      const response = JSON.parse(line.value);
      assert.equal(response.tool, request.name, line.value);
      return response.value;
    },
    async close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      try { assert.equal((await exit)[0], 0); } finally { clearTimeout(timer); }
    },
  };
}

async function savedReview(cli, root, site, expected, saved, branches) {
  const filePath = path.join(root, site.file);
  let request = { name: 'aurelia_explain', arguments: {
    workspaceRoot: root, filePath, offset: site.start + 1, view: 'navigation', page: { size: 1 },
  } };
  const rows = [];
  let held;
  while (request) {
    const answer = await cli.ask(request);
    assert.equal(answer.result, 'answered', answer.summary);
    const { navigationContext, nextCall } = answer.value;
    assert.equal(navigationContext.placementCount, expected.length);
    assert.equal(navigationContext.rows.length, 1);
    const [start, end] = selection(site);
    assert.deepEqual(navigationContext.selection, { filePath, start, end });
    rows.push(...navigationContext.rows);
    assert.ok(rows.length <= expected.length, 'Repeated placement page');
    held ??= nextCall;
    request = nextCall;
  }
  check(rows, expected, site.kind, root, saved, branches);
  assert.equal(Boolean(held), expected.length > 1);
  return { held, second: rows[1] };
}

test('reassign the layouts while a shared link, a call and a placement page stay open', { timeout: 240_000 }, async t => {
  const { root, files, cases, dispose } = navigationFixture();
  const sites = ['dispatch-link', 'dispatch-call'].map(id => cases.find(site => site.id === id));
  const owner = path.join(root, app);
  const branches = files['src/branches.ts'];
  const sessions = [];
  t.after(async () => {
    try { await Promise.all(sessions.map(session => session.close())); } finally { dispose(); }
  });
  stageFramework(root);
  const inputs = fixtureInputs(root);
  const lsp = await connectEditor({ server: path.resolve('packages/language-server/out/main.js') }, root);
  sessions.push(lsp);
  const cli = connectCli(root);
  sessions.push(cli);
  await lsp.open(owner);
  for (const { file } of sites) await lsp.open(path.join(root, file));
  const previous = new Map();
  let disk = files[app], buffer = disk;
  for (const { id, saved, disk: expected, draft = saved, overlay = expected } of history(disk)) {
    t.diagnostic(id);
    if (buffer !== draft) {
      await lsp.change(owner, draft);
      buffer = draft;
    }
    if (disk !== saved) {
      writeFileSync(owner, saved);
      disk = saved;
      await lsp.save(owner);
    }
    const before = { ...inputs, [app]: digest(saved) };
    assert.deepEqual(fixtureInputs(root), before);
    // Replay both held pages before any fresh CLI request.
    for (const prior of previous.values()) {
      if (!prior.held) continue;
      const replay = await cli.ask(prior.held);
      if (prior.saved !== saved) {
        assert.equal(replay.result, 'invalid');
        assert.equal(replay.page.cursorProblem.kind, 'stale');
        assert.ok(!replay.value.navigationContext && !replay.value.nextCall);
      } else {
        assert.equal(replay.result, 'answered');
        assert.deepEqual(replay.value.navigationContext.rows, [prior.second]);
      }
    }
    for (const site of sites) {
      const file = path.join(root, site.file);
      const review = await lsp.ask('aurelia/navigationContext', { ...lsp.params(file), position: site.position });
      assert.equal(review.status, 'review', site.id + ': ' + (review.reason ?? review.status));
      assert.equal(review.selection.documentVersion, 1);
      assert.deepEqual(span(review.selection, file, files[site.file]), selection(site));
      check(review.rows, overlay, site.kind, root, draft, branches);
      for (const row of review.rows) {
        assert.equal(row.chain[1].source.documentVersion, lsp.params(owner).documentVersion);
      }
      const prior = previous.get(site.id);
      assert.ok(review.evidenceKey);
      if (prior && prior.overlay !== overlay) assert.notEqual(review.evidenceKey, prior.key);

      const page = await savedReview(cli, root, site, expected, saved, branches);
      previous.set(site.id, { key: review.evidenceKey, overlay, saved, ...page });
    }
    assert.deepEqual(fixtureInputs(root), before);
  }
  assert.deepEqual(fixtureInputs(root), inputs);
});
