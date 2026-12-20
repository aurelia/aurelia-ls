import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';

const binding = 'property-binding-ast-types';
const attribute = 'attribute-link-target-types';
const match = 'recognizer-match-types';
const viewport = 'viewport-component-types';
const symbol = 'symbol-predicate-types';
const repeat = 'repeat-double-types';
const rules = new Set([binding, attribute, match, viewport, symbol, repeat]);

// A library without an app, template, RouterConfiguration or DI setup.
// Use the pinned RC.2 declaration trees; avoid synthesizing a lookalike
// checker symbol or pairing a changed manifest with another build.
const script = `
import type { ViewportInstruction as V, ITypedNavigationInstruction_string as N } from '@aurelia/router';
import { RouteRecognizer as Table, RecognizedRoute as Match, type Endpoint } from './routes';
import type { RecognizedRoute as ErasedMatch } from './routes';
import { isSymbol as tagged } from '@aurelia/kernel';
import * as K from '@aurelia/kernel/development';
import { CustomAttribute, type CustomAttributeDefinition, type Repeat, PropertyBinding } from '@aurelia/runtime-html';
import type { IAttributeComponentDefinition, HydrateAttributeInstruction } from '@aurelia/template-compiler';
import { astVisit, Unparser, CustomExpression, type IsExpressionOrStatement as Legacy } from '@aurelia/expression-parser';

declare const binding: PropertyBinding;
Unparser.unparse(binding.ast);
const narrower: Legacy = binding.ast;
binding.ast = new CustomExpression('id');
astVisit(binding.ast, new Unparser());
new PropertyBinding(null!, null!, null!, new CustomExpression('ok'), {}, 'result', 1, true);
const Marker = CustomAttribute.define('marker', class Marker {});
const def = CustomAttribute.getDefinition(Marker);
const slot: IAttributeComponentDefinition = def;
type Hydrated = HydrateAttributeInstruction<CustomAttributeDefinition>;
CustomAttribute.define(def, class Other {});
declare const endpoint: Endpoint<number>;
const table = new Table<number>();
const m = table.recognize('x');
if (m) console.log(m.endpoint);
new Match(endpoint, { id: '7' });
const multiple = table['recognize']('data');
const optional = table.recognize('book')?.endpoint;
export const component = (n: V) => n.component;
export const stable = (n: V): V['component'] => n.component;
export const tag = (n: N) => n.type;
export const kind = (n: V) => n.component.type;
declare const x: unknown;
if (tagged(x)) console.log(x.toUpperCase());
if (K.isSymbol(x)) console.log(x.description);
declare const double: Pick<Repeat, keyof Repeat>;
const row: Repeat = double;
declare const partial: Pick<Repeat, 'items'>;
const notComplete: Repeat = partial;

const other = { recognize(_: string) {}, isSymbol(_: unknown) {}, unparse(_: unknown) {} };
other.recognize('x');
other.isSymbol('x');
other.unparse(binding.ast);
Unparser.unparse({ast: null!}.ast);
const fabricated = { component: { type: 1 } };
export const local = () => fabricated.component.type;
class RecognizedRoute { constructor(a: number, b: string) {} }
new RecognizedRoute(12, 'foo');
new ErasedMatch(endpoint, 'data', {});
`;

test('review declaration consumers at their real operations and keep inference separate from emit', async () => {
  const workspaceRoot = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'au-declaration-callers-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  function config(exactOptionalPropertyTypes: boolean) {
    put('tsconfig.json', { compilerOptions: {
      target: 'ESNext', module: 'ESNext', moduleResolution: 'Bundler', types: [],
      strict: true, exactOptionalPropertyTypes, skipLibCheck: true, declaration: true,
    }, include: ['src'] });
  }
  put('package.json', { name: 'declaration-consumers', private: true, type: 'module' });
  config(true);
  put('src/main.ts', script);
  put('src/routes.ts', "export { RouteRecognizer, RecognizedRoute, type Endpoint } from '@aurelia/route-recognizer';");
  for (const name of ['runtime-html', 'kernel', 'template-compiler', 'expression-parser', 'route-recognizer', 'router']) {
    const source = path.resolve(import.meta.dirname, '../../../aurelia/packages', name);
    const target = path.join(workspaceRoot, 'node_modules/@aurelia', name);
    for (const file of ['package.json', 'dist/types', 'dist/esm/index.mjs', 'dist/esm/index.dev.mjs']) {
      cpSync(path.join(source, file), path.join(target, file), { recursive: true });
    }
  }

  const peer = 'src/peer/';
  cpSync(path.join(workspaceRoot, 'node_modules/@aurelia/kernel'),
    path.join(workspaceRoot, peer, 'node_modules/@aurelia/kernel'), { recursive: true });
  put(peer + 'types.ts', "export type Predicate = typeof import('@aurelia/kernel').isSymbol;");
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    type Target = typeof FREEZE_PROFILE | '2.0.0-rc.2' | '2.0.0-rc.1' | '2.0.0-rc.0' | 'master-af62886741' | 'installed';
    const review = (compareTo: Target) => assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo }))
      .rows.filter(row => row.source && rules.has(row.rule)).sort((a, b) => a.source!.start - b.source!.start);
    const forward = review(FREEZE_PROFILE);
    const sites = (id: string) => forward.filter(row => row.rule === id)
      .map(row => script.slice(row.source!.start, row.source!.end));
    expect(sites(binding)).toEqual(['ast', 'ast', 'ast', 'PropertyBinding']);
    expect(sites(attribute)).toEqual(['def', 'CustomAttributeDefinition', 'def']);
    expect(sites(match)).toEqual(['recognize', 'Match', "'recognize'", 'recognize']);
    expect(sites(viewport)).toEqual(['component', 'type', 'type']);
    expect(sites(symbol)).toEqual(['tagged', 'isSymbol']);
    expect(sites(repeat)).toEqual(['double']);
    const relay = forward.find(row => row.rule === viewport)!;
    expect(relay.source!.start).toBe(script.indexOf('component;', script.indexOf('export const component')));
    expect(relay.before).toContain('inaccessible');
    expect(relay.status).toBe('unchanged');
    for (const row of forward) {
      expect(row.area).toBe('declarations');
      if (row !== relay) expect(row.status).toBe(row.rule === match || row.rule === symbol ? 'unchanged' : 'changed');
    }

    for (const target of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', 'master-af62886741'] as const) {
      const current = review(target);
      expect(current.map(row => row.source!.start)).toEqual(forward.map(row => row.source!.start));
      for (const row of current) {
        const changed = target === '2.0.0-rc.0' ? row.rule === match || row.rule === symbol
          : target === 'master-af62886741' && (row.rule === binding || row.rule === attribute || row.rule === repeat);
        expect(row.status, target + ':' + row.rule).toBe(changed ? 'changed' : 'unchanged');
      }
    }

    put('aurelia.project.json', { version: 2, frameworkProfile: FREEZE_PROFILE });
    const describe = (rows: typeof forward) => rows.map(row => [row.status, row.source!.start, row.before, row.after]);
    expect(describe(review('installed'))).toEqual(forward.map(row => [row.status, row.source!.start, row.after, row.before]));
    expect(review(FREEZE_PROFILE).every(row => row.status === 'unchanged')).toBe(true);
    config(false);
    expect(describe(review('installed'))).toEqual(forward.filter(row => row.rule !== attribute)
      .map(row => [row.status, row.source!.start, row.after, row.before]));

    const leaf = 'node_modules/@aurelia/kernel/dist/types/utilities.d.ts';
    const original = readFileSync(path.join(workspaceRoot, leaf), 'utf8');
    put(leaf, original.replace('v is symbol;', 'v is string;'));
    const uncertain = review('installed').filter(row => row.status === 'unknown');
    expect(uncertain.map(row => row.rule)).toEqual([symbol, symbol]);
    put(leaf, original);
    expect(review('installed').some(row => row.status === 'unknown')).toBe(false);

    // The second package shares the checker's ID, even for an inline
    // query with no JS import. A first-tree shape is no longer enough.
    const peers = runtime.frameworkReport({ projectKey }).value.active.packages
      .filter(row => row.name === '@aurelia/kernel').map(row => row.manifest);
    expect(new Set(peers).size).toBe(2);
    expect(review('installed').some(row => row.status === 'unknown')).toBe(false);
    put(peer + leaf, original.replace('v is symbol;', 'v is string;'));
    const captured = await runtime.openApp({ projectKey, analysisDepth: 'binding-observation' });
    expect(captured.emission.appWorld.framework?.divergentDeclarations?.size).toBe(2);
    expect(review('installed').filter(row => row.status === 'unknown').map(row => row.rule)).toEqual([symbol, symbol]);
    put(peer + leaf, original);
    expect(review('installed').some(row => row.status === 'unknown')).toBe(false);
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 120_000);
