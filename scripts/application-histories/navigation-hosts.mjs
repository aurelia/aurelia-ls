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
import { parameterFixture } from './parameters.mjs';
import { lifecycleFixture } from './lifecycle.mjs';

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

function explain(root, site) {
  return { name: 'aurelia_explain', arguments: {
    workspaceRoot: root, filePath: path.join(root, site.file),
    offset: site.start + 1, view: 'navigation', page: { size: 1 },
  } };
}

async function collect(cli, request, total, select) {
  const rows = [];
  let held;
  while (request) {
    const answer = await cli.ask(request);
    assert.equal(answer.result, 'answered', answer.summary);
    const { navigationContext, nextCall } = answer.value;
    const items = select(navigationContext);
    assert.equal(items.length, 1);
    rows.push(...items);
    assert.ok(rows.length <= total, 'Repeated navigation page');
    held ??= nextCall;
    request = nextCall;
  }
  assert.equal(rows.length, total);
  assert.equal(Boolean(held), total > 1);
  return { held, second: rows[1], rows, select };
}

async function replay(cli, prior, changed) {
  if (!prior.held) return;
  const answer = await cli.ask(prior.held);
  if (changed) {
    assert.equal(answer.result, 'invalid');
    assert.equal(answer.page.cursorProblem.kind, 'stale');
    assert.ok(!answer.value.navigationContext && !answer.value.nextCall);
  } else {
    assert.equal(answer.result, 'answered');
    assert.deepEqual(prior.select(answer.value.navigationContext), [prior.second]);
  }
}

async function openApp(t, fixture) {
  const { root, dispose } = fixture;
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
  return { ...fixture, lsp, cli, inputs };
}

test('reassign the layouts while a shared link, a call and a placement page stay open', { timeout: 240_000 }, async t => {
  const { root, files, cases, inputs, lsp, cli } = await openApp(t, navigationFixture());
  const sites = ['dispatch-link', 'dispatch-call'].map(id => cases.find(site => site.id === id));
  const owner = path.join(root, app);
  const branches = files['src/branches.ts'];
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
    for (const prior of previous.values()) await replay(cli, prior, prior.saved !== saved);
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

      const page = await collect(cli, explain(root, site), expected.length, context => {
        assert.equal(context.placementCount, expected.length);
        const [start, end] = selection(site);
        assert.deepEqual(context.selection, { filePath: file, start, end });
        return context.rows;
      });
      check(page.rows, expected, site.kind, root, saved, branches);
      previous.set(site.id, { key: review.evidenceKey, overlay, saved, ...page });
    }
    assert.deepEqual(fixtureInputs(root), before);
  }
  assert.deepEqual(fixtureInputs(root), inputs);
});

// The first visit changes both IDs, not the shape or positions of any links.
// Then change only the policy on the billing read. Checking the link and
// the read in both directions catches stale values and stale source joins.
function accountHistory(files) {
  const links = files['src/app.html'], model = files['src/detail.ts'];
  const edit = links.replace('account-1/details/detail-1', 'account-7/details/detail-8');
  const strategy = model.replaceAll("'parent-first'", "'child-first'");
  assert.notEqual(edit, links);
  assert.notEqual(strategy, model);
  const original = { links, model, account: 'account-1', detail: 'detail-1', parentFirst: true };
  const changed = { ...original, links: edit, account: 'account-7', detail: 'detail-8' };
  const child = { ...changed, model: strategy, parentFirst: false };
  return [
    ['original', original],
    ['incoming draft', original, changed],
    ['incoming saved', changed],
    ['reader draft', changed, child],
    ['reader saved', child],
    ['restored', original],
  ];
}

function parameterId(read, method, root, state) {
  assert.equal(read.owner, 'DetailRoute');
  const token = span(read.method, path.join(root, 'src/detail.ts'), state.model);
  assert.deepEqual(token, [method.start, method.end]);
  assert.equal(read.mergeStrategy, method.id === 'parent' && state.parentFirst ? 'parent-first' : 'child-first');
  const result = read.results.find(row => row.key === 'id');
  assert.equal(result.values.length, 1);
  const [entry] = result.values;
  assert.equal(entry.origin, 'path');
  return [entry.routeId, entry.value];
}

function checkLink(context, sites, root, state) {
  const operation = span(context.source, path.join(root, 'src/app.html'), state.links);
  assert.deepEqual(operation, [sites.first.start - 'load="'.length, sites.first.end + 1]);
  assert.equal(context.rows.length, 1);
  assert.ok(context.rows[0].parameters, 'Expected parameter evidence on the first link');
  const { reads } = context.rows[0].parameters;
  const byMethod = site => reads.find(read =>
    span(read.method, path.join(root, 'src/detail.ts'), state.model)[0] === site.start);
  assert.deepEqual(parameterId(byMethod(sites.child), sites.child, root, state), ['detail', state.detail]);
  assert.deepEqual(parameterId(byMethod(sites.parent), sites.parent, root, state),
    state.parentFirst ? ['account', state.account] : ['detail', state.detail]);
  const query = reads.find(read => read.includeQueryParams);
  assert.deepEqual(query.results.find(row => row.key === 'tag').values.map(value => [value.origin, value.value]),
    [['query', ['a', 'b']]]);
}

function checkInputs(inputs, sites, root, state) {
  const expected = [
    [sites.first, state.account, state.detail],
    [sites.second, 'account-2', 'detail-1'],
    [sites.third, 'account-1', 'detail-2'],
  ];
  const actual = inputs.map(({ source, text, read }) => {
    const [start, end] = span(source, path.join(root, 'src/app.html'), state.links);
    assert.equal(text, state.links.slice(start, end));
    return [start, end, ...parameterId(read, sites.parent, root, state)];
  });
  assert.deepEqual(actual.sort((a, b) => a[0] - b[0]), expected.map(([site, account, detail]) => [
    site.start - 'load="'.length, site.end + 1,
    ...(state.parentFirst ? ['account', account] : ['detail', detail]),
  ]));
}

async function advance(lsp, root, edited, prior, disk, editor) {
  if (!prior) return;
  for (const [field, file] of Object.entries(edited)) {
    const target = path.join(root, file);
    if (prior.editor[field] !== editor[field]) await lsp.change(target, editor[field]);
    if (prior.disk[field] !== disk[field]) {
      writeFileSync(target, disk[field]);
      await lsp.save(target);
    }
  }
}

test('follow the selected id across independent edits to an incoming link and a reader', { timeout: 240_000 }, async t => {
  const { root, files, cases, lsp, cli, inputs } = await openApp(t, parameterFixture());
  const sites = Object.fromEntries(cases.map(item => [item.id, item]));
  const file = site => path.join(root, site.file);
  const review = async site => {
    const answer = await lsp.ask('aurelia/navigationContext', { ...lsp.params(file(site)), position: site.position });
    assert.equal(answer.status, 'review', site.id + ': ' + (answer.reason ?? answer.status));
    assert.equal(answer.selection.documentVersion, lsp.params(file(site)).documentVersion);
    return answer;
  };
  await lsp.open(file(sites.first));
  await lsp.open(file(sites.parent));
  const edited = { links: sites.first.file, model: sites.parent.file };
  let prior;
  for (const [label, disk, editor = disk] of accountHistory(files)) {
    t.diagnostic(label);
    await advance(lsp, root, edited, prior, disk, editor);
    if (prior) await replay(cli, prior.page, prior.disk !== disk);
    checkLink(await review(sites.first), sites, root, editor);
    const selected = await review(sites.parent);
    assert.deepEqual(span(selected.selection, file(sites.parent), editor.model), [sites.parent.start, sites.parent.end]);
    checkInputs(selected.reader.incoming, sites, root, editor);
    const link = await cli.ask(explain(root, sites.first));
    assert.equal(link.result, 'answered', link.summary);
    checkLink(link.value.navigationContext, sites, root, disk);
    const page = await collect(cli, explain(root, sites.parent), 3, context => {
      assert.equal(context.reader.incomingCount, 3);
      return context.reader.incoming;
    });
    checkInputs(page.rows, sites, root, disk);
    prior = { page, disk, editor };
    assert.deepEqual(fixtureInputs(root), {
      ...inputs, 'src/app.html': digest(disk.links), 'src/detail.ts': digest(disk.model),
    });
  }
  assert.deepEqual(fixtureInputs(root), inputs);
});

// Keep the first URL's digits and all call sites at the same offsets while
// exchanging their roles. Finally hide the helper behind a local of the same
// name: the template use disappears, but the code inside loading still exists.
function deliveryHistory(files) {
  const links = files['src/app.html'], main = files['src/main.ts'], view = files['src/item.html'];
  const original = { links, main, view, pathId: '42', queryId: '99', queries: true };
  const flipped = { ...original, pathId: '99', queryId: '42',
    links: links.replace('items/42?itemId=99', 'items/99?itemId=42') };
  const disabled = { ...flipped, queries: false,
    main: main.replace('treatQueryAsParameters: true', 'treatQueryAsParameters: false') };
  const shadow = { ...disabled, hidden: true,
    view: view.replace('<h2 data-page="ItemRoute">', '<h2 data-page="ItemRoute" repeat.for="routeParams of recent">') };
  return [
    ['original', original],
    ['draft link', original, flipped],
    ['saved link', flipped],
    ['draft setting', flipped, disabled],
    ['saved setting', disabled],
    ['draft shadow', disabled, shadow],
    ['saved shadow', shadow],
    ['restored', original],
  ];
}

function deliveryReads(context, state, root, model) {
  const { pathId, queryId, queries } = state;
  assert.equal(context.rows.length, 1);
  const values = (read, key) => read.results.find(row => row.key === key)?.values.map(v => [v.origin, v.value]) ?? [];
  const reads = context.rows[0].parameters.reads;
  assert.equal(reads.length, 4);
  const token = read => model.slice(...span(read.method, path.join(root, 'src/item.ts'), model));
  for (const [channel, name] of [['params', 'params'], ['next.params', 'next']]) {
    const read = reads.find(item => item.channel === channel);
    assert.equal(read.hook, 'loading');
    assert.equal(token(read), name);
    assert.deepEqual(values(read, 'itemId'), [['path', pathId]]);
    assert.deepEqual(values(read, 'ref'), channel === 'params' && queries ? [['query', 'nav']] : []);
  }
  const helpers = reads.filter(read => !read.hook);
  // The call inside loading has no receiving field. Distinguish it by
  // source position instead of treating its enclosing method as a variable.
  const calls = [...model.matchAll(/getRouteParameters/g)].map(match => match.index);
  assert.deepEqual(helpers.map(read => span(read.method, path.join(root, 'src/item.ts'), model)[0])
    .sort((a, b) => a - b), calls);
  assert.equal(helpers.filter(read => read.label === 'routeParams').length, 1);
  for (const read of helpers) {
    assert.equal(token(read), 'getRouteParameters');
    assert.deepEqual(values(read, 'itemId'), queries ? [['query', queryId]] : [['path', pathId]]);
  }
}

function deliveryExamples(inputs, state, root, sites, channel) {
  const values = inputs.map(({ source, read }) => {
    const [start] = span(source, path.join(root, 'src/app.html'), state.links);
    if (channel === 'params') {
      assert.equal(read.hook, 'loading');
      assert.equal(read.channel, 'params');
    } else assert.equal(read.label, 'routeParams');
    const id = read.results.find(item => item.key === 'itemId');
    return [start, id.values.map(row => [row.origin, row.value])];
  });
  const expected = [
    [sites.first, state.pathId, state.queryId],
    [sites.second, '43', '98'],
    [sites.query, '42', '97'],
    [sites.plain, '44', null],
    [sites.repeated, '45', ['one', 'two']],
  ];
  const include = channel === 'template' && state.queries;
  assert.deepEqual(values.sort((a, b) => a[0] - b[0]), expected.map(([site, pathId, query]) => [
    site.start - 'load="'.length, [include && query != null ? ['query', query] : ['path', pathId]],
  ]));
}

function templateInputs(reader) {
  assert.equal(reader.key, 'itemId');
  assert.equal(reader.read.label, 'routeParams');
  return reader.incoming;
}

function storedSite(site, view) {
  const anchor = 'id="stored">${routeParams.';
  const at = view.indexOf(anchor);
  assert.ok(at >= 0);
  const start = at + anchor.length;
  assert.equal(view.slice(start, start + site.token.length), site.token);
  const lines = view.slice(0, start + 1).split('\n');
  return { ...site, start, position: { line: lines.length - 1, character: lines.at(-1).length } };
}

test('distinguish the loading record from a template helper through registration and scope edits',
  { timeout: 240_000 }, async t => {
    const { root, files, cases, lsp, cli, inputs } = await openApp(t, lifecycleFixture());
    const sites = Object.fromEntries(cases.map(item => [item.id, item]));
    const edited = { links: sites.first.file, main: 'src/main.ts', view: sites.stored.file };
    const inspect = site => lsp.ask('aurelia/navigationContext', {
      ...lsp.params(path.join(root, site.file)), position: site.position,
    });
    for (const file of [...Object.values(edited), sites.loaded.file]) await lsp.open(path.join(root, file));
    let prior;
    for (const [label, disk, editor = disk] of deliveryHistory(files)) {
      t.diagnostic(label);
      await advance(lsp, root, edited, prior, disk, editor);
      const old = prior?.page;
      if (old && disk.hidden) {
        const response = await cli.ask(old.held);
        assert.equal(response.result, 'invalid');
        assert.ok(!response.value.navigationContext && !response.value.nextCall);
      } else if (old) await replay(cli, old, prior.disk !== disk);

      const link = await inspect(sites.first);
      deliveryReads(link, editor, root, files['src/item.ts']);
      const selected = await inspect(sites.loaded);
      assert.equal(selected.reader.key, 'itemId');
      deliveryExamples(selected.reader.incoming, editor, root, sites, 'params');
      const current = await inspect(storedSite(sites.stored, editor.view));
      if (editor.hidden) assert.equal(current.status, 'not-at-route');
      else deliveryExamples(templateInputs(current.reader), editor, root, sites, 'template');

      const saved = await cli.ask(explain(root, sites.first));
      deliveryReads(saved.value.navigationContext, disk, root, files['src/item.ts']);
      const request = explain(root, storedSite(sites.stored, disk.view));
      let page;
      if (disk.hidden) {
        const answer = await cli.ask(request);
        assert.equal(answer.selection, 'absent');
        assert.ok(!answer.value.navigationContext?.reader);
      } else {
        page = await collect(cli, request, 5, context => templateInputs(context.reader));
        deliveryExamples(page.rows, disk, root, sites, 'template');
      }
      prior = { page, disk, editor };
      const expected = Object.fromEntries(Object.entries(edited).map(([field, file]) => [file, digest(disk[field])]));
      assert.deepEqual(fixtureInputs(root), { ...inputs, ...expected });
    }
    assert.deepEqual(fixtureInputs(root), inputs);
  });
