import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { ResourceDefinitionKind } from '../src/resources/resource-kind.js';
import { imperativeSources } from '../src/router/imperative-owners.js';
import { readNavigationValue, readString } from '../src/router/imperative-values.js';

const sources: Readonly<Record<string, string>> = {
  'targets.ts': [
    "import { customElement, CustomElement } from '@aurelia/runtime-html';",
    "@customElement({ name: 'archive', template: 'Archive' }) export class Archive {}",
    "export const Defined = CustomElement.define({ name: 'catalog-view', template: 'Catalog' }, class Catalog {});",
    "export const ID = 'rep\\u006frts';",
    "export const VIEWPORT = 'summary';",
    "export const exported = { component: 'reports' } as const;",
    "export default 'reports';",
  ].join('\n'),
  'barrel.ts': [
    "export { ID as target, VIEWPORT, Archive as Destination, exported } from './targets';",
    "export type { ID as erased } from './targets';",
  ].join('\n'),
  'erased.ts': "export type * from './targets';",
  'star.ts': "export * from './targets';",
  'main.ts': [
    "import def, { Defined } from './targets';",
    "import { target as name, VIEWPORT, Destination, erased, exported } from './barrel';",
    "import type { ID as typeOnly } from './targets';",
    "import { ID as erasedStar } from './erased';",
    "import { ID as valueStar } from './star';",
    "import * as ids from './barrel';",
    "import { asserted } from 'external';",
    "declare function send(label: string, value: unknown): void;",
    "export function neverCalled(input: string, selected: 'reports') {",
    "  const copy = name;",
    "  send('alias', copy);",
    "  send('valueStar', valueStar);",
    "  send('bracket', ids['target']);",
    "  send('namespace', ids.target);",
    "  send('default', def);",
    "  send('escaped', 'rep\\x6frts');",
    "  send('paired', 'rep\\ud83c\\udf31rts');",
    "  send('unpaired', 'rep\\ud83crts');",
    "  send('unpairedValue', { component:'reports', params: { id: '\\udf31' }});",
    "  send('template', `../../${copy}/${21 + 21}`);",
    "  send('concat', 'open/' + (name as string));",
    "  send('empty', '');",
    "  send('directClass', Destination);",
    "  send('defined', { component: Defined });",
    "  { const Defined = compute(); send('localShadow', Defined); }",
    "  send('classObject', { component: ids.Destination, params: { x: 1 }, viewport: VIEWPORT });",
    "  const params = { id: 42, filter: false, q: 'a+b' };",
    "  const field = 'route';",
    "  const raw = { [field]: name, params, viewport: 'details', children: [name, { path: 'report/:id', params: {id:'7'} }] } as const;",
    "  const object = raw;",
    "  send('object', object);",
    "  send('array', ['reports', ...[{component:'archive'}, {route: 'Details', children: []}], selected]);",
    "  send('overridden', {...{path: 'archive'}, path: 'reports', params: { }});",
    "  send('pathChildren', { path: 'reports', children: [] });",
    "  send('typeOnly', typeOnly);",
    "  send('erased', erased);",
    "  send('erasedStar', erasedStar);",
    "  send('external', asserted);",
    "  send('cast', input as 'reports');",
    "  send('literalType', selected);",
    "  send('call', compute());",
    "  send('exported', exported);",
    "  let changed = name;",
    "  changed = 'another';",
    "  send('mutable', changed);",
    "  const origin = { route: 'reports' } as const;",
    "  mutate(origin);",
    "  send('escapedObject', origin);",
    "  const array = [name];",
    "  array.push('archive');",
    "  send('mutableArray', array);",
    "  send('conflicting', { route: name, path: name });",
    "  send('dynamic', { component: `reports/${input}` });",
    "  send('missingParam', { route: name, params: { id: undefined } });",
    "  send('dynamicSpread', { route: name, ...input });",
    "  send('accessor', { get route() { throw Error('do not run'); } });",
    "  send('declaredClass', Absent);",
    "  send('cycle', cyclic);",
    "  const cyclic = cyclic;",
    "  function compute(){ throw Error('do not run'); }",
    "}",
    "declare class Absent {}",
  ].join('\n'),
  'calls.js': [
    "import { target as route } from './barrel';",
    "export function pending(){ send('javascript', { route, params: {id: 42} }); }",
    "class Replaced {}",
    "export function move(){ Replaced = class Other {}; send('replaced', Replaced); }",
  ].join('\n'),
};

test('reads value declarations at never-executed TS and JS sites, without replay or type-based guesses', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'au-imperative-values-'));
  const write = (file: string, contents: string | object) => {
    const target = path.join(root, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof contents === 'string' ? contents : JSON.stringify(contents));
  };
  try {
    write('package.json', { name: 'imperative-values', type: 'module' });
    write('tsconfig.json', { compilerOptions: {
      noEmit: true, module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022',
      types: [], noLib: true, allowJs: true, checkJs: true,
    }, include: ['src'] });
    write('node_modules/external/package.json', { name: 'external', types: 'index.d.ts' });
    write('node_modules/external/index.d.ts', "export declare const asserted: 'reports';");
    write('node_modules/external/index.js', "throw Error('do not execute');");
    for (const [file, text] of Object.entries(sources)) write('src/' + file, text);
    const runtime = await createSemanticRuntime({ workspaceRoot: root, projectDiscovery: 'single-root' });
    try {
      const { emission } = await runtime.openApp({
        projectKey: runtime.workspace.projects[0]!.projectKey, analysisDepth: 'binding-observation',
      });
      const argumentsByLabel = new Map<string, ts.Expression>();
      const visit = (node: ts.Node) => {
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'send'
          && node.arguments.length === 2 && ts.isStringLiteral(node.arguments[0]!)) {
          argumentsByLabel.set(node.arguments[0]!.text, node.arguments[1]!);
        }
        ts.forEachChild(node, visit);
      };
      for (const script of imperativeSources(emission)) visit(script);
      const value = (label: string) => readNavigationValue(emission, argumentsByLabel.get(label)!);
      for (const label of ['alias', 'namespace', 'default', 'escaped', 'valueStar', 'bracket']) {
        expect(value(label), label).toEqual({ kind: 'string', value: 'reports' });
        expect(readString(emission, argumentsByLabel.get(label)!)).toBe('reports');
      }
      expect(value('template')).toEqual({ kind: 'string', value: '../../reports/42' });
      expect(value('concat')).toEqual({ kind: 'string', value: 'open/reports' });
      expect(value('empty')).toEqual({ kind: 'string', value: '' });
      expect(value('paired')).toEqual({ kind: 'string', value: 'rep🌱rts' });
      const identity = emission.resourceIndex.entries.find(row => row.localName === 'Archive')!.definition.target.identityHandle;
      expect(identity).not.toBeNull();
      expect(value('directClass')).toEqual({ kind: 'component', name: 'Archive', identity });
      const defined = emission.resourceIndex.entries.find(row =>
        row.definition.type === ResourceDefinitionKind.CustomElement && row.definition.name === 'catalog-view')!.definition;
      expect(defined.target.identityHandle).not.toBeNull();
      expect(value('defined')).toMatchObject({
        kind: 'component', slot: 'component', identity: defined.target.identityHandle,
      });
      expect(value('classObject')).toMatchObject({
        kind: 'component', slot: 'component', name: 'Archive', identity, params: { x: '1' }, viewport: 'summary',
      });
      expect(value('object')).toMatchObject({
        kind: 'object', slot: 'route', value: 'reports', viewport: 'details', hasParams: true,
        params: { id: '42', filter: 'false', q: 'a+b' }, hasChildren: true, children: [
          { kind: 'string', value: 'reports' },
          { kind: 'object', slot: 'path', value: 'report/:id', params: {id: '7'} },
        ],
      });
      expect(value('array')).toMatchObject({
        kind: 'array', items: [
          { kind: 'string', value: 'reports' }, { kind: 'object', slot: 'component', value: 'archive' },
          { kind: 'object', slot: 'route', value: 'Details', hasChildren: true, hasParams: false }, { kind: 'unknown' },
        ],
      });
      expect(value('overridden')).toMatchObject({ kind: 'object', slot: 'path', value: 'reports', hasParams: true });
      expect(value('javascript')).toMatchObject({ kind: 'object', slot: 'route', value: 'reports', params: { id: '42' } });
      for (const label of [
        'pathChildren', 'typeOnly', 'erased', 'external', 'cast', 'literalType', 'call', 'exported', 'mutable',
        'escapedObject', 'mutableArray', 'conflicting', 'dynamic', 'missingParam', 'dynamicSpread', 'accessor', 'cycle',
        'declaredClass', 'erasedStar', 'replaced', 'localShadow', 'unpaired', 'unpairedValue',
      ]) expect(value(label), label).toMatchObject({ kind: 'unknown', reason: expect.any(String) });
    } finally { runtime.retireWorkspaceIncarnation(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
