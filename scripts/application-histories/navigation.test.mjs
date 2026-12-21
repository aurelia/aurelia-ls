import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';
import { navigationFixture } from './navigation.mjs';

function stage(t, options) {
  const fixture = navigationFixture(options);
  t.after(fixture.dispose);
  const { root, files } = fixture;
  assert.equal(path.dirname(root), realpathSync.native(tmpdir()));
  for (const [file, contents] of Object.entries(files)) {
    assert.equal(readFileSync(path.join(root, file), 'utf8'), contents, file);
  }
  assert.ok(!existsSync(path.join(root, 'node_modules')));
  return fixture;
}

// Read the actual call expressions independently of the marker collector.
// The same literal appears in a template, multiple classes and a non-router.
function calls(file, code) {
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  assert.deepEqual(source.parseDiagnostics, []);
  const rows = new Map();
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'load') {
      let target = node.arguments[0];
      if (ts.isObjectLiteralExpression(target)) target = target.properties[0].initializer;
      if (ts.isPropertyAccessExpression(target)) target = target.name;
      const owner = ts.findAncestor(node, ts.isClassDeclaration).name.text;
      const method = ts.findAncestor(node, ts.isMethodDeclaration).name.text;
      const receiver = node.expression.expression.getText();
      const quote = ts.isStringLiteral(target) ? 1 : 0;
      rows.set(target.getStart() + quote, { owner, method, receiver, end: target.end - quote });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return rows;
}

for (const language of ['ts', 'js']) {
  test('navigation cursors index actual links and calls by owner, not the first matching text: ' + language, t => {
    const { files, cases } = stage(t, { language });
    const parsed = new Map(Object.entries(files).filter(([name]) => name.endsWith('.' + language))
      .map(([name, text]) => [name, calls(name, text)]));
    const templates = Object.entries(files).filter(([name]) => name.endsWith('.html')).map(([, text]) => text).join('\n');
    const ids = [...templates.matchAll(/<(?:a|button) id="(.*?)"/g)].map(match => match[1]);
    assert.equal(ids.length, 26);
    assert.deepEqual(cases.map(item => item.id).sort(), ids.sort());
    const owners = {};
    for (const { id, file, start, end, position, token, selector, kind, visits } of cases) {
      const text = files[file];
      assert.equal(text.slice(start, end), token);
      assert.equal(selector, '#' + id);
      assert.equal(templates.split('id="' + id + '"').length, 2, id);
      assert.deepEqual(visits, id.startsWith('dispatch-') ? ['/north/dispatch', '/south/dispatch']
        : id.includes('admins') || id.startsWith('members-') ? ['/users/members'] : ['/account/profile']);
      const lines = text.split('\n');
      const cursor = lines.slice(0, position.line).reduce((n, line) => n + line.length + 1, position.character);
      assert.ok(cursor >= start && cursor < end, id);
      if (kind === 'link') {
        const tag = text.slice(text.lastIndexOf('<', start), text.indexOf('>', end) + 1);
        assert.ok(tag.includes('id="' + id + '"') && tag.includes('load="'), id);
        continue;
      }
      const table = parsed.get(file);
      const call = table.get(start);
      assert.equal(call?.end, end, id);
      table.delete(start);
      owners[id] = call.owner;
      assert.equal(kind, call.receiver === 'this.preferences' ? 'negative' : 'call');
      assert.ok(templates.includes('id="' + id + '" click.trigger="' + call.method + '()"'), id);
    }
    for (const [file, table] of parsed) assert.equal(table.size, 0, 'Unindexed load call: ' + file);
    assert.equal(owners['layout-local'], 'Account');
    assert.equal(owners['profile-local'], 'Profile');
    assert.equal(owners['profile-tab'], 'Profile');
    assert.equal(owners['dispatch-call'], 'Dispatch');
    assert.equal(cases.filter(row => row.kind === 'negative').length, 1);
  });
}

test('published and explicit profiles are isolated; RC.0 omits only the missing receiver', t => {
  const rc0 = stage(t, { version: '2.0.0-rc.0' });
  const published = stage(t);
  const preview = stage(t, { profile: 'freeze-5ca34bb1f0' });
  const config = 'aurelia.project.json';
  assert.equal(published.files[config], undefined);
  assert.equal(rc0.files[config], undefined);
  assert.deepEqual(JSON.parse(preview.files[config]), { version: 2, frameworkProfile: 'freeze-5ca34bb1f0' });
  const { [config]: omitted, ...same } = preview.files;
  assert.ok(omitted);
  assert.deepEqual(same, published.files);
  assert.deepEqual(preview.cases, published.cases);
  const shared = published.cases.filter(row => ![
    'layout-local', 'layout-component', 'profile-local', 'profile-relative', 'profile-object', 'members-local', 'dispatch-call',
  ].includes(row.id));
  const signature = ({ id, token, kind }) => [id, token, kind];
  assert.deepEqual(rc0.cases.map(signature), shared.map(signature));
  assert.doesNotMatch(Object.values(rc0.files).join('\n'), /IContextRouter|this\.local/);
  const target = 'src/account.ts';
  writeFileSync(path.join(preview.root, target), 'unsaved control');
  assert.equal(readFileSync(path.join(published.root, target), 'utf8'), published.files[target]);
});
