import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ordersFixture } from './orders.mjs';

function stage(t, options) {
  const app = ordersFixture(options);
  t.after(app.dispose);
  const { root, files, cases } = app;
  const repeat = options.options === 'fixed' ? [] : ['repeat'];
  assert.deepEqual(cases.map(row => row.id), ['select', ...repeat, 'option', 'detail', 'field']);
  for (const { id, file, token, position, start, end } of cases) {
    const source = readFileSync(path.join(root, file), 'utf8');
    assert.equal(source, files[file]);
    assert.equal(source.slice(start, end), token);
    const cursor = source.split('\n').slice(0, position.line).reduce((n, line) => n + line.length + 1, position.character);
    assert.ok(start <= cursor && cursor < end, id);
  }
  return files;
}

const changed = (a, b) => Object.keys(a).filter(file => a[file] !== b[file]);

for (const language of ['ts', 'js']) {
  test('change one source expression, option channel or preference at a time in ' + language, t => {
    const app = 'src/app.' + language;
    const template = 'src/app.html';
    const base = stage(t, { language });
    const literal = stage(t, { options: 'literal', language });
    const model = stage(t, { options: 'literal', binding: 'model', language });
    const coerce = stage(t, { options: 'coerce', language });
    const text = stage(t, { options: 'string', language });
    assert.deepEqual(changed(base, literal), [template]);
    assert.equal(literal[template], base[template].replace('size of sizes', 'size of [5, 10, 20]'));
    assert.deepEqual(changed(literal, model), [template]);
    assert.equal(model[template], literal[template].replace('value.bind="size"', 'model.bind="size"'));
    const readOnly = stage(t, { options: 'literal', select: 'to-view', language });
    const converted = stage(t, { options: 'literal', select: 'converted', language });
    assert.equal(readOnly[template], literal[template].replace('value.bind="pageSize"', 'value.to-view="pageSize"'));
    assert.equal(converted[template], literal[template].replace('value.bind="pageSize"', 'value.bind="pageSize | digits"'));
    assert.match(converted[app], /dependencies: \[Digits\]/);
    assert.deepEqual(changed(base, coerce), [app]);
    assert.deepEqual(changed(coerce, text), [app]);
    assert.equal(coerce[app], text[app].replace("['5', '10', '20']", '[5, 10, 20]'));
  });
}

test('reuse the same anchor with a native, registered and disabled router', t => {
  const plain = stage(t, {});
  const enabled = stage(t, { router: true });
  const disabled = stage(t, { router: 'disabled' });
  assert.equal(plain['src/app.html'] + '<au-viewport></au-viewport>\n', enabled['src/app.html']);
  assert.ok(!Object.values(plain).some(text => text.includes('@aurelia/router')));
  assert.deepEqual(changed(enabled, disabled), ['src/main.ts']);
  assert.equal(disabled['src/main.ts'], enabled['src/main.ts'].replace(
    'RouterConfiguration).app', 'RouterConfiguration.customize({ useHref: false })).app'));
});

test('keep visible labels and script identical when changing a plain attribute to a binding', t => {
  const bare = stage(t, { options: 'fixed', binding: 'bare' });
  const model = stage(t, { options: 'fixed', binding: 'model' });
  assert.deepEqual(changed(bare, model), ['src/app.html']);
  assert.equal(model['src/app.html'], bare['src/app.html'].replaceAll(' model="', ' model.bind="'));
  assert.match(bare['src/app.html'], /<option model="5">Five<\/option>/);
  const wrapped = stage(t, { options: 'wrapped' });
  assert.match(wrapped['src/app.html'], /<template repeat\.for="[^"]+"><option value\.bind="size">/);
});
