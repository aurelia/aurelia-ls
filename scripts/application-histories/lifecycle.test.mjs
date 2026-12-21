import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { lifecycleFixture } from './lifecycle.mjs';

function stage(t, options) {
  const app = lifecycleFixture(options);
  t.after(app.dispose);
  const ids = new Set();
  for (const { id, file, token, position, start, end } of app.cases) {
    assert.ok(!ids.has(id), id);
    ids.add(id);
    const text = readFileSync(path.join(app.root, file), 'utf8');
    assert.equal(text, app.files[file]);
    assert.equal(text.slice(start, end), token);
    const cursor = text.split('\n').slice(0, position.line).reduce((n, line) => n + line.length + 1, position.character);
    assert.ok(start <= cursor && cursor < end, id);
  }
  return app;
}

for (const language of ['ts', 'js']) {
  test('isolate a loaded data field from a callable hook in ' + language, t => {
    const healthy = stage(t, { language });
    const broken = stage(t, { language, loaded: 'collision' });
    const callable = stage(t, { language, loaded: 'method' });
    const script = 'src/item.' + language;
    for (const [file, text] of Object.entries(healthy.files)) {
      assert.equal(broken.files[file], text.replaceAll('loadedId', 'loaded'));
    }
    for (const [app, id, declaration] of [
      [broken, 'collision', ts.isPropertyDeclaration], [callable, 'method', ts.isMethodDeclaration],
    ]) {
      const source = ts.createSourceFile(script, app.files[script], ts.ScriptTarget.Latest, true);
      assert.deepEqual(source.parseDiagnostics, []);
      const member = source.statements.find(ts.isClassDeclaration).members.find(m => m.name.text === 'loaded');
      assert.ok(declaration(member));
      assert.equal(app.cases.find(row => row.id === id).start, member.name.getStart());
    }
  });

  test('locate the loading argument, next node, fresh and stored calls and a shadow in ' + language, t => {
    const { files, cases } = stage(t, { language });
    const file = 'src/item.' + language;
    const source = ts.createSourceFile(file, files[file], ts.ScriptTarget.Latest, true);
    assert.deepEqual(source.parseDiagnostics, []);
    const item = source.statements.find(ts.isClassDeclaration);
    // A data field named 'loaded' typechecked but broke real activation.
    assert.ok(!item.members.some(member => member.name.text === 'loaded'));
    const hook = item.members.find(member => member.name.text === 'loading');
    const markers = Object.fromEntries(cases.map(row => [row.id, row]));
    assert.equal(markers.hook.start, hook.name.getStart());
    assert.equal(markers.params.start, hook.parameters[0].name.getStart());
    const members = new Map();
    function visit(node) {
      if (ts.isPropertyAccessExpression(node)) members.set(node.name.getStart(), node.getText());
      ts.forEachChild(node, visit);
    }
    visit(item);
    assert.equal(members.get(markers.loaded.start), 'params.itemId');
    assert.equal(members.get(markers.ref.start), 'params.ref');
    assert.equal(members.get(markers.next.start), 'next.params.itemId');
    assert.equal(members.get(markers.fresh.start), 'this.context.getRouteParameters');
    assert.equal(members.get(markers.reader.start), 'resolve(IRouteContext).getRouteParameters');
    const template = files['src/item.html'];
    const shadow = template.indexOf('repeat.for="routeParams of recent"');
    for (const id of ['stored', 'shadow']) {
      const start = markers[id + '-receiver'].start;
      assert.equal(template.slice(start, markers[id].end), 'routeParams.itemId');
      assert.equal(start > shadow, id === 'shadow');
      assert.equal(markers[id].kind === 'negative', id === 'shadow');
    }
    assert.equal(cases.filter(row => row.kind === 'link').length, 5);
  });
}

test('isolate registration, parent-only and repeated-query controls', t => {
  const on = stage(t, {});
  const off = stage(t, { includeQuery: false });
  const nested = stage(t, { nested: true });
  const changed = fixture => Object.keys(on.files).filter(file => on.files[file] !== fixture.files[file]);
  assert.deepEqual(changed(off), ['src/main.ts']);
  assert.deepEqual(on.cases, off.cases);
  assert.match(off.files['src/main.ts'], /treatQueryAsParameters: false/);
  assert.match(on.files['src/main.ts'], /treatQueryAsParameters: true/);
  assert.deepEqual(changed(nested).sort(), ['src/app.html', 'src/app.ts']);
  assert.match(nested.files['src/app.ts'], /path: 'open', component: ItemRoute/);
  assert.match(nested.files['src/app.ts'], /path: 'queues\/:itemId', component: QueueRoute/);
  const url = id => new URL(nested.cases.find(row => row.id === id).token, 'https://review.invalid/');
  assert.equal(url('first').pathname, '/items/42');
  assert.equal(url('first').searchParams.get('itemId'), '99');
  assert.equal(url('query').pathname, url('first').pathname);
  assert.equal(url('query').searchParams.get('itemId'), '97');
  assert.ok(!url('plain').search);
  assert.deepEqual(url('repeated').searchParams.getAll('itemId'), ['one', 'two']);
  assert.equal(url('queue').pathname, '/queues/46/open');
});
