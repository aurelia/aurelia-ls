import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { collectImperativeNavigation } from '../src/router/imperative.js';
import { linkedRouterReviewApp } from './support/router-review-app.js';

const changes = {
  key: "const key = 'router'; this[key] = this.local;",
  alias: "const patch = { router: this.local }; Object.assign(this, patch);",
  copied: "const owner = this; Object.assign(owner, { router: this.local });",
  computed: "Object.assign(this, { ['rou' + 'ter']: this.local });",
  branch: "this[flag ? 'router' : 'backup'] = this.local;",
  dynamic: 'Object.assign(this, options);',
  defined: "Object.defineProperty(this, 'router', { value: this.local });",
  descriptors: 'Object.defineProperties(this, { router: { value: this.local } });',
  reflect: "Reflect.set(this, 'router', this.local);",
  removed: "Reflect.deleteProperty(this, 'router');",
  loop: 'for (this.router of [this.local]) {}',
  pattern: 'for ([this.router] of [[this.local]]) {}',
  object: 'for (this.router in options) {}',
};
const controls = {
  unrelated: "const key = 'backup'; this[key] = this.local;",
  copy: 'Object.assign({}, this, { router: this.local });',
  sibling: 'const patch = { backup: this.local }; Object.assign(this, patch);',
  other: 'const other = { router: this.router }; Object.assign(other, { router: this.local });',
  unrelatedLoop: 'for (this.backup of [this.local]) {}',
  untouched: '',
};

function source() {
  const cases = { ...changes, ...controls, context: "Object.assign(this, { context: options });" };
  return [
    "import {resolve} from '@aurelia/kernel';",
    "import {IRouter, IContextRouter, IRouteContext} from '@aurelia/router';",
    "import {customElement} from '@aurelia/runtime-html';",
    ...Object.entries(cases).map(([name, write], i) => `
      @customElement({ name: 'review-${i}',template:'Review' })
      export class Case${i} {
        router = resolve(IRouter); backup = resolve(IRouter); local = resolve(IContextRouter);
        context = resolve(IRouteContext); #safe = resolve(IRouter);
        go(flag, options) {
          ${write}
          ${name === 'dynamic' ? "this.#safe.load('private');" : ''}
          ${name === 'untouched' ? "const field = 'router'; this[field].load('by-name');" : ''}
          return this.router.load('${name}'${name === 'context' ? ', { context:this.context }' : ''});
        }
      }`),
  ].join('\n');
}

test.each(['ts', 'js'])('receiver writes in .%s follow the destination, not the key variable, copy source or namesake', async ext => {
  const fixture = linkedRouterReviewApp();
  const file = 'views.' + ext;
  fixture.save('tsconfig.json', JSON.stringify({
    compilerOptions: { allowJs: true, module: 'ESNext', target: 'ES2022', moduleResolution: 'Bundler', types: [] },
  }));
  const original = source();
  fixture.save(file, original);
  const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root, projectDiscovery: 'single-root' });
  try {
    async function read() {
      const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
      const calls = collectImperativeNavigation(runtime.workspace.store, app.emission);
      return (name: string) => calls.find(row => row.text === "'" + name + "'")!;
    }
    const at = await read();
    for (const name of Object.keys(changes)) {
      expect.soft(at(name), name).toMatchObject({ context: 'unknown', ownership: 'gap', reason: expect.stringMatching(/reassigned/) });
      expect.soft(at(name).selection, name).toBeUndefined();
    }
    for (const name of [...Object.keys(controls), 'private', 'by-name']) {
      const row = at(name);
      expect.soft(row, name).toMatchObject({ context: 'root', reason: null, ownership: 'router' });
      expect.soft(row.selection, name).toEqual(row.source);
    }
    expect(at('by-name').serviceMembers).toEqual(['router']);
    expect(at('context')).toMatchObject({ context: 'unknown', reason: expect.stringMatching(/reassigned/), explicitContext: true });
    const retained = at('unrelated').source;
    for (const key of ['router', 'backup']) {
      fixture.save(file, original.replace("const key = 'backup'", "const key = '" + key + "'"));
      const updated = await read();
      expect(updated('unrelated').source).toEqual(retained);
      expect(updated('unrelated').context).toBe(key === 'router' ? 'unknown' : 'root');
      expect(updated('untouched').context).toBe('root');
    }
  } finally { runtime.retireWorkspaceIncarnation(); fixture.dispose(); }
}, 90_000);
