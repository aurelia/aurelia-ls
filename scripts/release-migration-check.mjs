// Expectations independent of the LS. Test the loaded page and its location,
// not the caller's stringified return value alone.
import assert from 'node:assert/strict';

function arrival(state, url, ...views) {
  assert.equal(state.startup, undefined);
  assert.equal(state.url, url);
  assert.deepEqual(state.views, views);
}

function failure(row, kind, code) {
  assert.equal(row.result.kind, kind);
  assert.ok(row.result.error.includes('AUR' + code + ':'), row.result.error);
  arrival(row.after, row.before.url, ...row.before.views);
}

function success(row, url, ...views) {
  if (row.method) assert.deepEqual(row.result, { kind: 'fulfilled', value: true });
  assert.equal(row.after.events.at(-1), 'end');
  arrival(row.after, url, ...views);
}

function clean(run) {
  for (const row of run.rows) {
    for (const state of [row.before, row.after, row.reload, row.copied]) {
      if (!state) continue;
      if (state === row.after && row.link && state.events.includes('cancel') && row.copied?.startup?.includes('AUR3401')) {
        for (const fault of [...state.errors ?? [], ...state.faults]) assert.match(fault, /AUR3401/);
        continue;
      }
      assert.deepEqual(state.errors ?? [], []);
      assert.deepEqual(state.faults, []);
    }
  }
}

function shell(label, run, legacy = false) {
  clean(run);
  const proposal = label === 'redesign' || label === 'corrected', renamed = label === 'rc1';
  const report = proposal || renamed;
  const archive = ['/archive', 'archive-page'];
  const reports = ['/reports', 'report-page'];
  const bare = report ? reports : archive;
  const named = renamed ? reports : archive;
  const digest = [proposal ? '/summary' : '/digest', 'digest-page'];
  const first = (name, start = '/', owner = undefined) => {
    const matches = run.rows.filter(row => row.method === name && row.start === start && row.owner === owner);
    assert.equal(matches.length, 1, name);
    return matches[0];
  };
  const link = (name, start = '/') => {
    const matches = run.rows.filter(row => row.link === name && row.start === start && !row.destination);
    assert.equal(matches.length, 1, name);
    return matches[0];
  };
  assert.equal(run.rows.length, 84);
  for (const row of run.rows) {
    assert.ok(!row.before.startup, row.before.startup);
    if (row.method) assert.ok(row.result, row.method);
  }
  for (const name of ['bare', 'copy', 'address', 'pending', 'explicit', 'stable', 'alias', 'item']) {
    const row = link(name);
    const address = name === 'stable' || (proposal && name === 'explicit') ? '/archive'
      : name === 'alias' ? '/summary' : name === 'item' ? '/items/42' : '/reports';
    const destination = name === 'explicit' ? named : name === 'stable' ? archive
      : name === 'alias' ? digest : name === 'item' ? ['/items/42', 'item-page'] : bare;
    assert.equal(row.href, address);
    success(row, ...destination);
    const reload = legacy && address === '/reports' ? archive
      : legacy && address === '/summary' ? ['/digest', 'digest-page'] : destination;
    arrival(row.reload, ...reload);
    arrival(row.copied, ...reload);
  }
  success(run.rows.find(row => row.destination === 'archive'), ...archive);
  for (const name of ['bare', 'repeat', 'guard']) success(first(name), ...bare);
  assert.deepEqual(first('guard').after.events, ['start', 'cancel', 'start', 'end']);
  assert.deepEqual(first('deny').result, { kind: 'fulfilled', value: false });
  assert.deepEqual(first('deny').after.events, ['start', 'cancel']);
  success(first('explicit'), ...named);
  success(first('stable'), ...archive);
  success(first('alias'), ...digest);
  success(first('item'), '/items/42?filter=mine', 'item-page');
  assert.equal(first('item').after.item, 'Item 42');
  if (proposal) failure(first('pathAsId'), 'rejected', 3405);
  else success(first('pathAsId'), '/items/42', 'item-page');
  failure(first('missingId'), 'rejected', proposal ? 3405 : 3401);
  failure(first('missingParam'), 'rejected', proposal ? 3166 : 3401);
  failure(first('missingPath'), 'rejected', 3401);
  const child = first('child');
  if (proposal) success(child, '/north/archive', 'north-layout', 'branch-archive');
  else success(child, '/north/reports', 'north-layout', 'branch-report');
  arrival(child.reload, '/north/archive', 'north-layout', 'branch-archive');
  assert.deepEqual(first('generator').result, { kind: label === 'rc2' ? 'fulfilled' : 'returned', value: report ? 'reports' : 'archive' });
  assert.equal(first('namedGenerator').result.value, renamed ? 'reports' : 'archive');
  if (proposal) failure(first('invalidGenerator'), 'threw', 3405);
  else assert.deepEqual(first('invalidGenerator').result, { kind: 'returned', value: 'missing' });
  assert.equal(first('active', '/archive').result.value, false);
  assert.equal(first('namedActive', '/archive').result.value, !renamed);
  for (const [name, suffix] of [['query', '?filter=mine'], ['fragment', '#details']]) {
    success(first(name, '/archive'), (proposal ? '/archive' : '/') + suffix, proposal ? 'archive-page' : 'home-page');
  }
  for (const row of run.rows.filter(r => r.method === 'dynamic' || r.client)) {
    if (row.client === 'local') assert.equal(row.result.value, 'local:reports');
    else success(row, ...(row.args[0] === 'archive' ? archive : bare));
  }
  const js = name => first(name, '/actions', 'action-page');
  success(js('bare'), ...bare);
  success(js('object'), ...named);
  assert.equal(js('generated').result.value, report ? 'reports' : 'archive');
  assert.equal(js('cached').result.value, 'cached:reports');
  assert.equal(js('selected').result.value, false);
  assert.equal(js('active').result.value, false);
  failure(js('conflict'), proposal ? 'rejected' : 'threw', 3400);
  if (proposal) {
    success(js('route'), ...archive);
    success(js('path'), ...reports);
  } else {
    for (const name of ['route', 'path']) failure(js(name), 'threw', 3400);
  }
  for (const branch of ['north', 'south']) {
    const north = branch === 'north';
    const start = '/' + branch + '/new', layout = branch + '-layout';
    const leaf = name => first(name, start, 'leaf-page');
    const sibling = north && !proposal ? ['/north/archive', layout, 'branch-archive'] : ['/' + branch + '/reports', layout, 'branch-report'];
    const ancestor = north ? ['/north/archive', layout, 'branch-archive'] : archive;
    failure(leaf('bare'), 'rejected', 3401);
    for (const name of ['sibling', 'override']) success(leaf(name), ...sibling);
    for (const name of ['rooted', 'reset']) success(leaf(name), ...bare);
    if (proposal) success(leaf('named'), ...ancestor);
    else failure(leaf('named'), 'rejected', 3401);
    assert.equal(leaf('generated').result.value, north && !proposal ? 'archive' : 'reports');
    assert.equal(leaf('relative').result.value, proposal ? 'archive' : 'reports');
    assert.equal(leaf('absolute').result.value, proposal ? ancestor[0].slice(1) : branch + '/new/reports');
    assert.equal(leaf('active').result.value, true);
    success(leaf('parent'), '/' + branch, layout, ...(proposal ? [] : ['leaf-page']));
    arrival(leaf('parent').reload, '/' + branch, layout);
    for (const name of ['parent', 'leaf-href', 'local']) {
      const row = link(name, start);
      assert.equal(row.href, '/' + branch + '/reports');
      success(row, ...sibling);
    }
    if (north) success(first('bare', start, layout), ...sibling);
    if (!renamed) success(link('from-root', start), ...bare);
    if (proposal) success(link('by-name', start), ...ancestor);
    for (const name of ['child', ...(!proposal ? ['by-name'] : []), ...(renamed ? ['from-root'] : [])]) {
      const row = link(name, start);
      assert.equal(row.href, start + '/reports');
      arrival(row.after, start, layout, 'leaf-page');
      assert.ok(row.after.events.includes('cancel'));
      assert.match(row.copied.startup, /AUR3401/);
    }
  }
  const local = run.rows.find(row => row.start === '/north/local');
  assert.equal(local.before.title, 'Local load');
  const lost = name => first(name, '/lost', 'lost-layout');
  success(lost('missing'), '/lost/nowhere', 'lost-layout', 'branch-archive');
  if (proposal) failure(lost('identity'), 'rejected', 3405);
  else success(lost('identity'), '/lost/nowhere', 'lost-layout', 'branch-archive');
}

function controls(label, run, legacy = false) {
  const proposal = label === 'redesign' || label === 'corrected';
  const current = label === 'master' || proposal;
  const oldEntry = !proposal || legacy;
  const group = name => {
    const test = run.controls[name + (legacy ? '-legacy' : '')];
    clean(test);
    return test.rows;
  };
  const [context] = group('eager-context');
  assert.match(context.before.startup, label === 'rc1' ? /AUR0009:.*IContextRouter/ : /AUR0012:IContextRouter/);
  const [raw, managed] = group('native');
  assert.equal(raw.attribute, label === 'corrected' ? 'reports' : 'https://navigation.test/reports');
  assert.equal(raw.before.objectAttribute, label === 'corrected' ? '[object Object]' : 'https://navigation.test/archive');
  assert.equal(raw.documentNavigation, true);
  assert.equal(managed.attribute, 'https://navigation.test/reports');
  assert.equal(managed.documentNavigation, false);
  assert.deepEqual(raw.after.views, [oldEntry ? 'archive-page' : 'report-page']);
  assert.deepEqual(managed.after.views, [proposal ? 'report-page' : 'archive-page']);
  const [suffix, address, plain, call, grammar, active, original, encoded] = group('named');
  const item = proposal ? 'Item 42@main' : 'Item 42';
  for (const row of [suffix, address, call]) {
    success(row, legacy ? '/items/42%40main' : '/items/42@main', 'item-page');
    assert.equal(row.after.item, item);
    assert.equal(row.reload.item, item);
    if (row.link) {
      assert.equal(row.href, '/items/42@main');
      assert.equal(row.copied.item, legacy ? 'Item 42' : item);
    }
  }
  assert.equal(original.before.item, legacy ? 'Item 42' : item);
  assert.equal(encoded.before.item, 'Item 42@main');
  assert.equal(plain.after.item, 'Item 42');
  assert.equal(active.result.value, false);
  if (proposal) failure(grammar, 'rejected', 3401);
  else assert.equal(grammar.after.item, 'Item 42');
  const [explicit, bare, archived, reported] = group('chain');
  success(explicit, '/archive', 'archive-page');
  assert.equal(explicit.href, proposal ? '/archive' : '/reports');
  assert.deepEqual(explicit.reload.views, archived.before.views);
  assert.deepEqual(explicit.copied.views, [legacy ? 'further-page' : 'archive-page']);
  assert.deepEqual(archived.before.views, [oldEntry ? 'further-page' : 'archive-page']);
  assert.deepEqual(reported.before.views, [oldEntry ? 'archive-page' : 'report-page']);
  assert.deepEqual(bare.copied.views, reported.before.views);
  const [path, identity, other, generator] = group('duplicate');
  success(other, '/more', 'further-page');
  if (proposal) {
    success(path, '/reports', 'report-page');
    failure(identity, 'rejected', 3406);
    failure(generator, 'threw', 3406);
    if (legacy) assert.match(path.reload.startup, /AUR3406/);
  } else {
    success(identity, '/archive', 'archive-page');
    assert.equal(generator.result.value, 'archive');
  }
  const [best, loaded, guard, lazy] = group('selection');
  const chosen = proposal ? 'edit/7/view' : 'edit/7?tab=view';
  assert.equal(best.result.value, chosen);
  success(loaded, '/' + chosen, 'further-page');
  if (proposal) success(guard, '/reports', 'report-page');
  else success(guard, '/archive', 'archive-page');
  success(lazy, '/deferred', 'report-page');
  assert.deepEqual([lazy.before.calls, lazy.after.calls], [current ? 0 : 1, 1]);
  const [siblings, parallel] = group('siblings');
  if (proposal) failure(siblings, 'rejected', 3401);
  else success(siblings, '/archive@left+archive@right', 'archive-page', 'archive-page');
  const url = proposal ? legacy ? '/archive+reports' : '/archive'
    : current ? '/archive@left+reports@right' : '/reports@left+reports@right';
  success(parallel, url, current ? 'archive-page' : 'report-page', 'report-page');
  assert.deepEqual(parallel.reload.views, oldEntry ? ['archive-page', 'archive-page'] : ['archive-page']);
}

export function verifyMigration({ runs }) {
  for (const [label, run] of Object.entries(runs)) {
    shell(label, run);
    controls(label, run);
    if (label === 'rc1') continue; // Alternate id in the sibling app.
    assert.deepEqual(run.proof.inputs, runs.rc2.proof.inputs);
    if (label === 'redesign' || label === 'corrected') {
      shell(label, run.legacy, true);
      controls(label, run, true);
      assert.deepEqual(run.inbound['/reports'].views, ['report-page']);
      assert.deepEqual(run.legacy.inbound['/reports'].views, ['archive-page']);
      assert.equal(run.controls.named.inbound['/items/42@main'].item, 'Item 42@main');
      assert.equal(run.controls['named-legacy'].inbound['/items/42@main'].item, 'Item 42');
    }
  }
}
