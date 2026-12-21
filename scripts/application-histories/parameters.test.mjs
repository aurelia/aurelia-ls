import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { parameterFixture } from './parameters.mjs';

for (const language of ['ts', 'js']) {
  test('account and detail share id, not a cursor or a parameter policy: ' + language, t => {
    const { root, cases, files, dispose } = parameterFixture({ language });
    t.after(dispose);
    const markers = new Map(cases.map(item => [item.id, item]));
    assert.equal(markers.size, cases.length);
    for (const { id, file, token, start, end, position } of cases) {
      const actual = readFileSync(path.join(root, file), 'utf8');
      assert.equal(actual, files[file]);
      assert.equal(actual.slice(start, end), token);
      const lines = actual.split('\n');
      const cursor = lines.slice(0, position.line).reduce((n, line) => n + line.length + 1, position.character);
      assert.ok(cursor >= start && cursor < end, id);
    }
    const script = 'src/detail.' + language;
    const source = ts.createSourceFile(script, files[script], ts.ScriptTarget.Latest, true);
    assert.deepEqual(source.parseDiagnostics, []);
    const found = [];
    function inspect(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.name.text === 'getRouteParameters') {
        const name = ts.findAncestor(node, ts.isPropertyDeclaration).name.text;
        const marker = cases.find(item => item.start === node.expression.name.getStart() && item.file === script);
        assert.equal(marker.kind, 'reader');
        const options = node.arguments[0]?.properties.map(option => [option.name.text, option.initializer.getText()]);
        found.push([marker.id, name, options]);
      }
      ts.forEachChild(node, inspect);
    }
    inspect(source);
    assert.deepEqual(found, [
      ['child', 'current', undefined],
      ['parent', 'billing', [['mergeStrategy', "'parent-first'"]]],
      ['append', 'trail', [['mergeStrategy', "'append'"]]],
      ['by-route', 'sources', [['mergeStrategy', "'by-route'"]]],
      ['query', 'search', [['includeQueryParams', 'true']]],
    ]);
    for (const [id, field] of found) {
      const start = markers.get(id + '-id').start;
      assert.equal(start, files[script].indexOf('this.' + field + '.id') + field.length + 6);
    }
    const [account, detail] = ['account-path', 'detail-path'].map(id => markers.get(id));
    assert.equal(account.token, 'id');
    assert.equal(detail.token, 'id');
    assert.notEqual(account.file, detail.file);
    assert.doesNotMatch(files['src/detail.html'], /account-[12]|detail-[12]/);
  });
}

test('isolate a query shadow and a different route to the same reader from the ordinary links', t => {
  const ordinary = parameterFixture();
  t.after(ordinary.dispose);
  const challenge = parameterFixture({ challenge: true });
  t.after(challenge.dispose);
  const links = fixture => fixture.cases.filter(row => row.kind === 'link')
    .map(row => [row.id, row.token]);
  assert.deepEqual(links(ordinary), [
    ['first', 'accounts/account-1/details/detail-1?mode=compact&tag=a&tag=b#details'],
    ['second', 'accounts/account-2/details/detail-1?mode=compact&tag=a&tag=b#details'],
    ['third', 'accounts/account-1/details/detail-2'],
  ]);
  assert.deepEqual(links(challenge), [
    ...links(ordinary),
    ['collision', 'accounts/account-2/details/detail-2?id=query-3&tag=b&tag=a'],
    ['standalone', 'requests/detail-3'],
    ['dynamic', 'next'],
  ]);
  assert.match(challenge.files['src/app.ts'], /path: 'requests\/:request', component: DetailRoute/);
  assert.match(challenge.files['src/app.html'], /load\.bind="next"/);
  for (const file of ['src/detail.ts', 'src/detail.html', 'src/account.ts']) {
    assert.equal(challenge.files[file], ordinary.files[file]);
  }
});
