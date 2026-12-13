/* global document */
// This function runs verbatim inside a fresh browser page. No benchmark pages,
// timers, heap sampling, fake scheduler or direct calls to a renderer.
export async function repeatJourney({ app, diagnostics, dataOnly = false }) {
  const transcript = [], calls = [];
  let counts = {}, detail = {};
  function reset() { counts = {}; detail = {}; }
  if (diagnostics) globalThis.__repeatHit = (key, name) => {
    counts[key] = (counts[key] ?? 0) + 1;
    if (typeof name !== 'string') return;
    const bucket = detail[key] ??= Object.create(null);
    bucket[name] = (bucket[name] ?? 0) + 1;
  };
  const { start, tasksSettled, CustomElement } = await import('/app.js');
  const { assertDirectRows, assertRealisticRows, assertRealisticOpenEvent } = await import('/utils/assert-render.js');
  const { createRealisticRecords, createRefreshedRealisticRecords, createMixedRealisticRecords } =
    await import('/utils/realistic-data.js');
  const ensure = (condition, message) => { if (!condition) throw new Error(app + ': ' + message); };
  const host = document.body.appendChild(document.createElement('div'));
  host.id = 'app';
  const lifecycle = [];
  for (const name of ['au-started', 'au-stopped']) host.addEventListener(name, () => lifecycle.push(name));
  let au, vm;

  // Capture synchronous state before any await. The second drain detects work
  // spuriously deferred beyond the framework's own settled boundary.
  async function step(name, perform, verify, beforeFlush) {
    reset();
    const pending = perform();
    const immediate = beforeFlush?.() ?? null;
    if (pending && typeof pending.then === 'function') await pending;
    const settled = await tasksSettled();
    ensure(await tasksSettled() === false, name + ': work left after settling');
    if (diagnostics) calls.push({ name, counts, detail });
    reset();
    const observed = verify();
    transcript.push({ name, immediate, settled, observed });
  }
  function mount(input) {
    au = start(host, input);
    ensure(lifecycle[0] === 'au-started', 'startup did not complete synchronously');
    vm = au.root.controller.viewModel;
  }
  function empty() {
    ensure(host.childNodes.length === 0, 'unbound host still has children');
    return { empty: true, lifecycle: lifecycle.slice() };
  }
  function rebind() {
    const result = au.start();
    ensure(!result?.then && au.root.controller.viewModel === vm, 'restart did not resume root');
  }
  function finish() {
    ensure(lifecycle.join(' ') === 'au-started au-stopped au-started au-stopped', 'lifecycle order');
    au.dispose();
    host.remove();
  }
  async function nestedScope() {
    // The same i.message is an inherited local in <b> and a shadowing
    // local in <span>; <em> is the explicit ancestor spelling.
    const child = { id: 11, message: 'a1' };
    const a = { id: 1, message: 'A', children: [child, { id: 12, message: 'a2' }] };
    const b = { id: 2, message: 'B', children: [{ id: 21, message: 'b1' }] };
    const check = () => {
      const actual = Array.from(host.children, section => [
        section.querySelector('p').textContent,
        ...['b', 'small', 'span', 'em'].map(sel => Array.from(section.querySelectorAll(sel), el => el.textContent)),
      ]);
      const expected = vm.groups.map(group => {
        const outer = group.children.map(() => group.message);
        const inner = group.children.map(entry => entry.message);
        return [group.message, outer, inner, inner, outer];
      });
      ensure(JSON.stringify(actual) === JSON.stringify(expected), 'nested scope resolution ' + JSON.stringify(actual));
      return actual;
    };
    await step('mount', () => mount([a, b]), check, check);
    const section = host.firstElementChild, span = host.querySelector('span');
    await step('root-shadow', () => { vm.i.message = 'still wrong'; }, check);
    await step('parent-write', () => { a.message = 'new A'; }, check);
    await step('child-write', () => { child.message = 'local'; }, check);
    await step('child-reverse', () => { a.children = a.children.slice().reverse(); }, check);
    ensure(section.querySelectorAll('span')[1] === span, 'child movement replaced the retained node');
    const replacement = { id: 1, message: 'fresh', children: [{ id: 11, message: 'fresh child' }] };
    await step('replace-both-levels', () => { vm.groups = [b, replacement]; }, check);
    ensure(host.lastElementChild === section && section.querySelector('span') === span, 'retained key identity lost');
    await step('stale-inputs', () => { a.message = 'stale'; child.message = 'gone'; }, check);
    await step('stop', () => au.stop(), empty);
    await step('stopped-write', () => { replacement.message = 'resume'; }, empty);
    await step('restart', rebind, check);
    await step('stop-dispose', () => au.stop(true), empty);
    finish();
  }

  async function simpleRepeat() {
    const texts = () => Array.from(host.children, el => el.textContent);
    const rows = (...messages) => () => {
      assertDirectRows(host, messages.length, 'div', messages.map(value => 'hello ' + value + ' item'));
      return texts();
    };
    const initial = rows('item 0', 'item 1', 'item 2', 'item 3', 'item 4');
    await step('mount', () => mount(5), initial, initial);
    const original = vm.items.slice();
    const updated = rows('updated item 6', 'updated item 5', 'updated item 4', 'updated item 3', 'updated item 2');
    await step('authored-update', () => vm.updateItems(), updated, initial);
    const shared = original[0], neighbor = original[2];
    await step('same-object-twice', () => {
      vm.items = [shared, neighbor, shared];
    }, rows('updated item 6', 'updated item 4', 'updated item 6'));
    const before = Array.from(host.children);
    await step('aliased-two-writes', () => {
      shared.message = 'intermediate';
      shared.message = 'same';
    }, rows('same', 'updated item 4', 'same'), rows('updated item 6', 'updated item 4', 'updated item 6'));
    ensure(before.every((node, i) => node === host.children[i]), 'alias writes replaced views');
    await step('remove-one-alias', () => { vm.items.splice(0, 1); }, rows('updated item 4', 'same'));
    await step('remaining-alias', () => { shared.message = 'one'; }, rows('updated item 4', 'one'));
    const list = ['red'];
    const inherited = Object.create({ message: 'inherited' });
    const current = { message: list };
    await step('replace-inputs', () => { vm.items = [current, inherited]; }, rows('red', 'inherited'));
    await step('retired-alias-write', () => {
      shared.message = 'retired';
      neighbor.message = 'not visible';
    }, rows('red', 'inherited'));
    await step('returned-array-push', () => { list.push('blue'); }, rows('red,blue', 'inherited'), texts);
    await step('returned-array-splice', () => { list.splice(0, 1, 'green'); }, rows('green,blue', 'inherited'));
    await step('own-write-over-inherited', () => { inherited.message = 'own'; }, rows('green,blue', 'own'));
    const badge = document.createElement('strong');
    badge.textContent = 'attached';
    document.body.appendChild(badge);
    await step('returned-node', () => { current.message = badge; }, () => {
      ensure(badge.parentNode === host.firstElementChild, 'node was stringified instead of inserted');
      return rows('attached', 'own')();
    }, texts);
    await step('retired-array-push', () => { list.push('stale'); }, rows('attached', 'own'));
    const replacement = document.createTextNode('replaced');
    await step('replace-node', () => { current.message = replacement; }, () => {
      ensure(!badge.isConnected && replacement.parentNode === host.firstElementChild, 'node swap');
      return rows('replaced', 'own')();
    });
    await step('nullish-result', () => { current.message = null; inherited.message = undefined; }, () => {
      ensure(!replacement.isConnected, 'null result did not remove the node');
      return rows('', '')();
    });
    await step('render-node-before-removal', () => { current.message = badge; }, rows('attached', ''));
    await step('queued-write-then-clear', () => {
      current.message = 'pending';
      vm.items = [];
    }, () => {
      ensure(!badge.isConnected, 'node remained attached to live document');
      return rows()();
    });
    // The closed-node contrast substitutes only the *receiver*. Returning a Node,
    // changing an Array and all the ordinary alias writes above remain in both.
    const element = dataOnly ? {} : document.createElement('span');
    element.message = 'node owner';
    await step('null-and-primitive-receivers', () => {
      vm.items = [null, 0, { message: false }, { message: 0 }, element];
    }, rows('', '', 'false', '0', 'node owner'));
    await step(dataOnly ? 'object-source-write' : 'node-source-write',
      () => { element.message = 'node updated'; }, rows('', '', 'false', '0', 'node updated'));
    await step('repopulate', () => vm.newItems(3, 10), rows('item 10', 'item 11', 'item 12'));
    const live = vm.items[0];
    await step('queued-write-then-stop', () => {
      live.message = 'pending stop';
      return au.stop();
    }, empty);
    await step('write-while-stopped', () => { live.message = 'restored'; }, empty);
    await step('restart', rebind, rows('restored', 'item 11', 'item 12'));
    await step('after-restart', () => { live.message = 'again'; }, rows('again', 'item 11', 'item 12'));
    await step('stop-dispose', () => au.stop(true), empty);
    finish();
    await step('post-disposal-write', () => { live.message = 'gone'; }, empty);
  }

  async function keyedRows() {
    const records = createRealisticRecords(10);
    let rows;
    const ids = items => items.map(item => item.id);
    const byId = id => rows.hostById.get(id);
    function check(expected, retained = []) {
      const previous = rows;
      rows = assertRealisticRows(host, expected, CustomElement);
      rows.hostById = new Map(expected.map((item, index) => [item.id, rows.hosts[index]]));
      for (const id of retained) {
        ensure(previous.viewModels[id] === rows.viewModels[id], 'replaced VM for ' + id);
        ensure(previous.hostById.get(id) === byId(id), 'replaced host for ' + id);
      }
      const details = expected.map((item, index) => {
        const detail = rows.hosts[index].querySelector('.detail')?.textContent ?? null;
        ensure(detail === (item.status === 'blocked' ? item.detail : null), 'wrong conditional ' + item.id);
        return detail;
      });
      return {
        ids: ids(expected), retained,
        labels: rows.hosts.map(host => host.querySelector('h3').textContent), details,
        clicks: ids(expected).map(id => rows.viewModels[id].openCount),
        focus: rows.hosts.findIndex(row => row.contains(document.activeElement)),
      };
    }
    const snapshot = () => {
      const row = host.firstElementChild;
      const label = CustomElement.for(row).viewModel.label;
      return [Array.isArray(label) ? [...label] : label, row.querySelector('h3').textContent, row.querySelector('article').title];
    };
    await step('mount', () => mount(records), () => check(records), snapshot);
    const all = ids(records);
    const old = records[0];
    const focused = byId(3).querySelector('button');
    focused.focus();
    await step('click', () => assertRealisticOpenEvent(byId(3), rows.viewModels[3]), () => check(records, all));
    await step('label', () => { old.label = 'revised'; }, () => check(records, all), () => {
      const immediate = snapshot();
      ensure(immediate[0] === 'revised' && immediate[1] === 'Task 0 r0' && immediate[2] === 'Task 0 r0 assigned to Team 0',
        'bindable must change before the scheduled title and text');
      return immediate;
    });
    await step('coalesced-label', () => { old.label = 'first'; old.label = 'final'; }, () => check(records, all), snapshot);
    const fresh = records.map(item => ({ ...item, label: item.label + ' updated' }));
    await step('replace-same-keys', () => { vm.items = fresh; }, () => check(fresh, all), snapshot);
    ensure(document.activeElement === focused, 'same-key replacement lost focused button');
    await step('old-record-write', () => { old.label = 'stale'; old.status = 'blocked'; }, () => check(fresh, all));
    const moved = [...fresh].reverse();
    await step('reverse', () => { vm.items = moved; }, () => check(moved, all));
    await step('moved-record-write', () => { fresh[0].label = 'live'; }, () => check(moved, all));
    await step('restore-order', () => { vm.items = fresh; }, () => check(fresh, all));
    const refresh = createRefreshedRealisticRecords(fresh);
    await step('refresh', () => { vm.items = refresh; }, () => check(refresh, all));
    await step('edit-conditional', () => {
      refresh[0].detail = 'urgent';
      refresh[1].status = 'blocked';
      refresh[1].detail = 'manual';
    }, () => check(refresh, all));
    const mixed = createMixedRealisticRecords(refresh);
    const gone = byId(0), goneButton = gone.querySelector('button'), goneVm = rows.viewModels[0];
    const clicks = goneVm.openCount;
    await step('mixed', () => { vm.items = mixed; }, () => check(mixed, all.slice(1)));
    ensure(!gone.isConnected && rows.viewModels[0] === undefined, 'removed keyed row still live');
    await step('detached-item-and-listener', () => {
      goneButton.click();
      refresh[0].label = 'removed';
      refresh[2].label = 'old object, retained key';
    }, () => check(mixed, ids(mixed)));
    ensure(goneVm.openCount === clicks, 'detached click reached old VM');
    await step('retained-listener', () => assertRealisticOpenEvent(byId(3), rows.viewModels[3]), () => check(mixed, ids(mixed)));
    ensure(rows.viewModels[3].openCount === 2, 'retained row lost event state');
    const first = mixed[0], label = first.label;
    const node = document.createElement('em');
    node.textContent = 'node label';
    await step('node-through-bindable', () => { first.label = node; }, () => {
      const article = host.querySelector('article');
      ensure(rows.viewModels[first.id].label === node && node.parentElement === article.querySelector('h3'), 'node bindable identity');
      ensure(article.title === String(node) + ' assigned to ' + first.owner, 'node title');
      return [article.title, article.querySelector('h3').textContent];
    });
    const list = ['red'];
    await step('array-through-bindable', () => { first.label = list; }, () => {
      ensure(!node.isConnected && rows.viewModels[first.id].label === list, 'array bindable identity');
      ensure(host.querySelector('h3').textContent === 'red', 'array projection');
      return snapshot();
    });
    await step('array-mutation', () => { list.push('blue'); }, () => {
      ensure(host.querySelector('h3').textContent === 'red,blue', 'array mutation lost');
      ensure(host.querySelector('article').title === 'red assigned to ' + first.owner, 'title inferred a collection dependency');
      return snapshot();
    });
    await step('restore-string', () => { first.label = label; }, () => check(mixed, ids(mixed)));
    const button = host.querySelector('button'), previous = rows.viewModels[first.id];
    const n = previous.openCount;
    await step('queued-label-then-stop', () => { first.label = 'pending stop'; return au.stop(); }, empty);
    await step('stopped-click-and-write', () => { button.click(); first.label = 'restored'; }, empty);
    ensure(previous.openCount === n, 'stopped listener still active');
    await step('restart', rebind, () => check(mixed));
    await step('after-restart', () => {
      first.label = 'again';
      assertRealisticOpenEvent(host.firstElementChild, rows.viewModels[first.id]);
    }, () => check(mixed, ids(mixed)));
    const last = rows.viewModels[first.id], lastButton = host.querySelector('button'), lastCount = last.openCount;
    await step('stop-dispose', () => au.stop(true), empty);
    finish();
    await step('post-disposal-write', () => { first.label = 'gone'; lastButton.click(); }, empty);
    ensure(last.openCount === lastCount, 'disposed listener still active');
  }
  if (app === 'app-repeat-renderer') {
    const renders = value => () => {
      ensure(host.textContent === value, 'custom renderer did not own the text instruction');
      return value;
    };
    await step('mount', () => mount([]), renders('custom'));
    await step('custom-source', () => { vm.revised = 'edited'; }, renders('edited'), renders('custom'));
    await step('stop-dispose', () => au.stop(true), empty);
    au.dispose();
    host.remove();
  } else if (app === 'app-repeat-scope') await nestedScope();
  else if (app === 'app-repeat-view') await simpleRepeat();
  else await keyedRows();
  return { transcript, calls };
}
