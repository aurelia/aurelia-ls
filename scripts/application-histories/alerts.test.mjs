import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { alertsFixture } from './alerts.mjs';

for (const language of ['ts', 'js']) {
  test(`stage independent membership, assignment and conversion controls in ${language}`, t => {
    const script = 'src/app.' + language;
    const view = 'src/app.html';
    const stage = options => {
      const { root, files, cases, dispose } = alertsFixture({ language, ...options });
      t.after(dispose);
      assert.equal(cases.length, options.matcher === false ? 8 : 9);
      for (const { id, file, token, position, start, end } of cases) {
        const source = readFileSync(path.join(root, file), 'utf8');
        assert.equal(source, files[file]);
        assert.equal(source.slice(start, end), token);
        const cursor = source.split('\n').slice(0, position.line).reduce((n, line) => n + line.length + 1, position.character);
        assert.ok(start <= cursor && cursor < end, id);
      }
      return files;
    };
    const direct = stage({});
    const markup = direct[view];
    assert.match(markup, /model.bind="area" matcher.bind="sameArea" checked.bind="selected"/);
    assert.match(markup, /checked.to-view="managed"/);
    assert.match(markup, /value.bind="lead \| minutes"/);
    for (const mode of ['to-view', 'from-view']) {
      assert.deepEqual(stage({ mode }), {
        ...direct, [view]: markup.replace('checked.bind="selected"', 'checked.' + mode + '="selected"'),
      });
    }
    assert.deepEqual(stage({ matcher: false }), {
      ...direct, [view]: markup.replace(' matcher.bind="sameArea"', ''),
    });
    const multiple = stage({ control: 'multiple' });
    assert.equal(multiple[script], direct[script]);
    assert.match(multiple[view], /<select multiple matcher.bind="sameArea" value.bind="selected">/);
    const copied = stage({ copy: true });
    assert.equal(copied[view], markup.replace('"selected"', '"selected | copy"'));
    assert.match(copied[script], /dependencies: \[Minutes, Copy\]/);
  });
}
