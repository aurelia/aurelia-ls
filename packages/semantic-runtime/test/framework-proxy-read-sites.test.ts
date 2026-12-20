import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const file = path.join(root, 'src/app.ts');
const code = `import { customElement } from '@aurelia/runtime-html';
import { computed, nowrap } from '@aurelia/runtime';
import { resolve } from '@aurelia/kernel';
import { IRouteContext } from '@aurelia/router';
import template from './app.html';

class Nested {
  xs = [1, 0, 1];
  get index(){ return this.xs.indexOf(1, 1); }
}
@customElement({ name: 'app-root', template })
export class App {
  xs = [1, 0, 1];
  @nowrap plain = [1, 0, 1];
  nested = new Nested();
  inline = new class Child { xs = [1, 0, 1]; get index(){return this.xs.indexOf(1, 2);} }();
  record = {constructor: {name: 'new'}};
  readonly dictionary = Object.assign(Object.create(null), {id: 42});
  readonly params = resolve(IRouteContext).getRouteParameters();
  readonly fake = { getRouteParameters(){ return {id: 42} } }.getRouteParameters();
  readonly frozen = Object.freeze({constructor: {name: 'fixed'}});
  readonly direct = Object.create(null);
  readonly untracked = Object.create(null);
  readonly empty = Object.create(null);
  readonly dataWithConstructor = Object.assign(Object.create(null), {constructor: Object, id: 8});
  readonly ordinary = Object.assign({}, {id: 42});
  get newRows(){return this.empty.id + this.ordinary.id + this.dataWithConstructor.id;}
  get id(){ return this.dictionary.id; }
  get routeId(){ return this.params.id; }
  get fakeId(){ return this.fake.id; }
  @computed('xs') get explicit(){return this.untracked.id;}
  get bracket(){return this.xs['indexOf'](1, 1);}
  get field(){return this.record['constructor'].name;}
  get fixed(){return this.frozen.constructor.name;}
  groups = [[[1]]];
  get stacked(){return this.groups.flat(2);}
  get defaultDepth(){return this.groups.flat();}
  get picked(){return this.xs.find(function(this:{min:number},item){ return item >= this.min; }, {min:2});}
  get lexical(){return this.xs.find(item=>item>=2,{min:2});}
  get viaCall(){return this.calculate();}
  calculate(){return this.xs.lastIndexOf(1, 0);}
  @computed method(){return this.xs.includes(1, 1);}
  @computed('xs') raw(){return this.xs.indexOf(1, 7);}
  @computed noWrap(){return this.plain.indexOf(1, 8);}
  @computed notConnected(){return this.xs.indexOf(1, 3);}
  @computed argument(_:number){return true;}
}`;

const markup = '<output>${nested.index} ${inline.index} ${id} ${routeId} ${fakeId} ${direct.id} ${explicit} ${bracket} ${field} ${fixed} '
  + '${stacked} ${defaultDepth} ${picked} ${lexical} ${newRows} ${viaCall} ${method()} ${raw()} ${noWrap()} ${argument(xs.indexOf(1, 4))}</output>'
  + '<button click.trigger="notConnected()"></button><input value.one-time="notConnected()">';

test.each(['installed', FREEZE_PROFILE] as const)('follow actual proxy reads, not ordinary calls or template arguments: %s', async frameworkProfile => {
  const sources = new MutableProjectSourceOverlay();
  sources.write(file, code);
  sources.write(path.join(root, 'src/app.html'), markup);
  sources.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile }));
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)),
  });
  try {
    const { projectKey } = runtime.workspace.projects[0]!;
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', 'master-af62886741', FREEZE_PROFILE] as const) {
      const report = runtime.frameworkReport({ projectKey, compareTo });
      const { observations } = report.value.proposed!;
      const sites = (id: string) => observations.filter(row => row.rule === id && row.filePath === file);
      const positions = (id: string) => sites(id).map(row => code.slice(row.start, row.end)).sort();
      const modern = compareTo === FREEZE_PROFILE;
      const arrays = ["this.xs['indexOf'](1, 1)", 'this.xs.indexOf(1, 1)', 'this.xs.indexOf(1, 2)', 'this.xs.lastIndexOf(1, 0)'];
      arrays.push('this.groups.flat(2)', 'this.xs.find(function(this:{min:number},item){ return item >= this.min; }, {min:2})');
      if (compareTo !== '2.0.0-rc.0') arrays.push('this.xs.includes(1, 1)');
      expect(positions('observed-array-arguments')).toEqual(arrays.sort());
      expect(positions('observed-record-keys')).toEqual(["this.record['constructor']"]);
      expect(positions('observed-null-prototype')).toEqual(['this.dictionary', 'this.empty', 'this.params']);
      for (const row of sites('observed-null-prototype')) {
        expect(row.value).toBe(compareTo.startsWith('2.0.') ? 'disabled' : 'enabled');
      }
      for (const row of sites('observed-array-arguments')) {
        expect(row.value).toBe(modern ? 'enabled' : 'disabled');
      }
      const changed = assessFrameworkMigration(report).rows.find(row =>
        row.rule === 'observed-null-prototype' && row.source?.filePath === file
          && row.source.start === code.indexOf('this.dictionary'));
      const before = frameworkProfile === FREEZE_PROFILE;
      const after = modern || compareTo.startsWith('master');
      expect(changed?.status).toBe(before === after ? 'unchanged' : 'changed');
      expect(changed?.before).toContain(before ? 'accepts' : 'can throw');
      expect(changed?.after).toContain(after ? 'accepts' : 'can throw');
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
