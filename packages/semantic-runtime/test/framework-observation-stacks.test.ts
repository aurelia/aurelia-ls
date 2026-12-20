import path from 'node:path';
import ts from 'typescript';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { readTrackableMethodDependency } from '../src/observation/trackable-method-dependency-recognition.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const file = path.join(root, 'src/app.ts');
const code = `import { customElement } from '@aurelia/runtime-html';
import { computed, astTrack } from '@aurelia/runtime';
import template from './app.html';

const opts = {deps:['b']};
const deps = ['a'];
function replace(_:Function){return () => 1}
@customElement({ name: 'app-root', template })
export class App {
  a = 1; b = 2; xs = [1, 0, 1];
  @computed('a') @computed('b') read(){return this.a+this.b}
  @astTrack('a') @computed('b') cross(){return this.a+this.b}
  @computed({deps:[]}) @astTrack('b') disabled(){return this.b}
  @computed('b') @replace wrapped(){return this.a}
  @astTrack((v:App)=>v.a,'b') first(){return this.a+this.b}
  @astTrack('b',(v:App)=>v.a) second(){return this.a+this.b}
  @astTrack({deps}) shorthand(){return this.b}
  @computed({...opts}) spread(){return this.b}
  @computed({deps:['a'],...opts}) overridden(){return this.a}
  @computed() @computed('a') get stacked(){return this.a+this.b}
  @computed({ ...{deps:['xs']} }) get index(){return this.xs.indexOf(1,1)}
  @computed({deps}) get shorthandGetter(){return this.b}
  get calls(){return [this.read(),this.cross()]}
  @computed() get positive(){return this.a+this.b}
}`;

test('only the last applied method marker wins; proxying through getter wrappers or open options is not proven', async () => {
  const sources = new MutableProjectSourceOverlay();
  sources.write(file, code);
  sources.write(path.join(root, 'src/app.html'), '<p>${read()} ${index} ${stacked} ${positive}</p>');
  sources.write(path.join(root, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
  const runtime = await createSemanticRuntime({ workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(sources)) });
  try {
    const { typeSystem, project, computedObserverSources } = (await runtime.openApp({analysisDepth:'binding-observation'})).emission;
    const checker = typeSystem.forSourceFile(file).checker;
    const sf = typeSystem.readProgramSourceFileByProjectPath('src/app.ts')!;
    const methods = sf.statements.filter(ts.isClassDeclaration).flatMap(d => d.members.filter(ts.isMethodDeclaration));
    const read = (name:string) => readTrackableMethodDependency(methods.find(m => m.name.getText() === name)!, checker);
    for (const name of ['read', 'cross']) expect(read(name)).toMatchObject({ dependencyKeys: ['a'] });
    expect(read('disabled')).toMatchObject({ dependencyMode:'disabled' });
    expect(read('first')).toMatchObject({ dependencyFunctionCount:1, dependencyKeys:[] });
    expect(read('second')).toMatchObject({ dependencyFunctionCount:1, dependencyKeys:['b'] });
    for (const name of ['wrapped', 'shorthand', 'spread', 'overridden']) expect(read(name)).toMatchObject({ dependencyMode:'open' });
    const observer = (name: string) => computedObserverSources.computedObservers.find(o => o.memberName === name)!;
    for (const name of ['stacked', 'index', 'shorthandGetter']) {
      expect(observer(name).dependencyMode).toBe('open');
      expect(observer(name).observedDependencies).toHaveLength(0);
    }
    expect(observer('positive').dependencyMode).toBe('proxy-auto-track');
    const names = observer('calls').observedDependencies.map(row => row.occurrence.sourceName);
    expect(names).toContain('a');
    expect(names).not.toContain('b');
    const report = runtime.frameworkReport({projectKey:project.projectKey,compareTo:'2.0.0-rc.2'}).value;
    for (const reading of [report.active, report.proposed!]) {
      expect(reading.observations.filter(o => o.rule === 'observed-array-arguments')).toHaveLength(0);
      expect(reading.observations.find(o => o.rule === 'computed-getter-options' && o.start === code.indexOf('@computed() @computed'))?.state)
        .toBe('unknown');
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
