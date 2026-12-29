import path from 'node:path';
import { expect, test } from 'vitest';

import { previewLocalMember } from '../src/api/local-template-member.js';

const file = (name: string) => path.resolve('local-preview', name);
const declaration = `import { customElement as ce } from '@aurelia/runtime-html';
import template from './desk.html';
import type { Row } from './row';
@ce({ name:'desk-app', template })
export class Desk {
  title = 'Ready';
  get count() { return 3; }
  row!: Row;
  rows: Row[] = [];
  constructor(public readonly $status: string) {}
}`;
const model = 'export interface Row { label: string; }';
const markup = '<p>📍 ${row.label}</p>';

function read(html: string, word: string, component = declaration, row = model) {
  return previewLocalMember({
    template: { path: file('desk.html'), text: html },
    scripts: [{ path: file('desk.ts'), text: component }, { path: file('row.ts'), text: row }],
    offset: html.lastIndexOf(word) + 1,
  });
}

test('show a local declaration at the member, never a project interpretation or cached type', () => {
  const name = 'label';
  const start = markup.indexOf(name);
  const target = model.indexOf(name);
  const first = read(markup, name);
  expect(first).toEqual({
    kind: 'local-member', owner: 'Desk', basis: 'explicit', expression: 'row.label', name, type: 'string',
    start, end: start + name.length,
    declaration: { path: file('row.ts'), start: target, end: target + name.length },
  });
  expect(read(markup, name, declaration, model.replace('string', 'number'))?.type).toBe('number');
  expect(read(markup, name, declaration, '')).toBeNull();
  expect(read(markup, name)).toEqual(first);
  expect(read('<input value.bind="title">', 'title')).toMatchObject({ type: 'string', basis: 'explicit' });
  expect(read('<p>${count}</p>', 'count')).toMatchObject({ type: 'number' });
  expect(read('<p>${$status}</p>', '$status')).toMatchObject({ type: 'string' });
  expect(read('<p repeat.for="r of rows">${r.label}</p>', name)).toMatchObject({ expression: 'r.label', type: 'string' });
  expect(read('<p>${title}</p>', 'title', 'export class Desk { title = 42; }'))
    .toMatchObject({ type: 'number', basis: 'convention' });
});

test('decline shared, ambiguous and unsupported local readings', () => {
  expect(read(markup, 'label', declaration + '\n@ce({template}) class Second {}')).toBeNull();
  expect(read(markup, 'label', declaration.replace('./desk.html', './other.html'))).toBeNull();
  expect(read(markup, 'label', declaration.replace('row!: Row', 'row: any'))).toBeNull();
  for (const html of [
    '<div with.bind="other">' + markup + '</div>',
    '<let row.bind="something"></let>' + markup,
    '<p repeat.for="row of other">${row.label}</p>',
    '<template as-custom-element="cell-view">' + markup + '</template>',
    '<p>${row["label"]}</p>',
    '<p><!-- ${row.label} --></p>',
    '<input label.bind>',
  ]) expect(read(html, 'label')).toBeNull();
  expect(read('<p>${row.lab&#101;l}</p>', 'lab')).toBeNull();
});

test('use supplied model declarations but decline conflicting JS spellings and optional repeat sources', () => {
  const component = declaration.replace("'./row'", "'./row.js'");
  expect(read(markup, 'label', component)?.type).toBe('string');
  const scripts = [
    { path: file('desk.ts'), text: component },
    { path: file('row.ts'), text: model },
    { path: file('row.js'), text: 'export class Row { label = 42; }' },
  ];
  expect(previewLocalMember({
    template: { path: file('desk.html'), text: markup }, scripts, offset: markup.indexOf('label'),
  })).toBeNull();
  const loop = '<p repeat.for="r of rows">${r.label}</p>';
  const items = (body: string) => read(loop, 'label', declaration.replace('rows: Row[] = [];', body));
  expect(items('rows: readonly Row[] = [];')?.type).toBe('string');
  expect(items('get rows(): readonly Row[] { return []; }')?.type).toBe('string');
  expect(items('rows?: Row[];')).toBeNull();
  expect(items('private rows: readonly Row[] = [];')).toBeNull();
});

test('do not treat dot-prefixed bare names or competing case and JSX models as a supplied relative declaration', () => {
  function from(name: string, names: string[]) {
    return previewLocalMember({
      template: { path: file('desk.html'), text: markup }, offset: markup.indexOf('label'),
      scripts: [
        { path: file('desk.ts'), text: declaration.replace('./row', name) },
        ...names.map(peer => ({path: file(peer), text: peer.endsWith('.js') ? 'export class Row { label = 1; }' : model})),
      ],
    });
  }
  expect(from('.row', ['.row.ts'])).toBeNull();
  expect(from('./row.js', ['row.js', 'Row.ts'])).toBeNull();
  expect(from('./row.js', ['row.js', 'row.tsx'])).toBeNull();
  expect(from('./row', ['row.tsx', 'row.d.ts'])).toBeNull();
  expect(from('./row.js', ['row.ts'])?.type).toBe('string');
});
