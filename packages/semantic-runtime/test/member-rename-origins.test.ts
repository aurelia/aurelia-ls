import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime, type SemanticTemplateRenameResult, type SemanticTemplateReferencesResult } from '../src/index.js';
import { routerReviewApp } from './support/router-review-app.js';

function setup(members: string, extra = '', inherits = '') {
  const fixture = routerReviewApp();
  const script = `import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
import template from './app.html';
${extra}
@customElement({name:'app-root',template})
export class App ${inherits} { ${members} }
new Aurelia().register(StandardConfiguration).app({component:App,host:document.body}).start();`;
  fixture.save('app.ts', script);
  fixture.save('app.html', '<button click.trigger="hold()">Hold</button>');
  const run = async () => {
    const runtime = await createSemanticRuntime({ workspaceRoot: fixture.root });
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    function cursor(marker: string) {
      expect(script.indexOf(marker)).toBeGreaterThan(-1);
      const offset = script.indexOf(marker) + Math.max(marker.indexOf('hold'), 0) + 1;
      const prefix = script.slice(0, offset).split('\n');
      return { filePath: path.join(fixture.root, 'app.ts'), offset, line: prefix.length - 1, character: prefix.at(-1)!.length };
    }
    const rename = (marker: string, newName?: string) =>
      app.ask({ kind: 'template-rename-from-typescript', cursor: cursor(marker), newName }).value as SemanticTemplateRenameResult;
    const refs = (marker: string) =>
      app.ask({ kind: 'template-references', cursor: cursor(marker) }).value as SemanticTemplateReferencesResult;
    return { rename, refs, script, dispose: () => { runtime.retireWorkspaceIncarnation(); fixture.dispose(); } };
  };
  return run();
}

test('recognize quoted TS usages without claiming unrelated literal text or consuming the delimiters', async () => {
  const { rename, refs, script, dispose } = await setup(
    'hold() {} run() { this["hold"](); this[`hold`](); }',
    "const message = 'hold'; type Handler = App['hold']; class Other { hold(){} run() { this['hold']() } }",
  );
  try {
    for (const marker of ['this["hold"]', 'this[`hold`]', "App['hold']"]) {
      const prepared = rename(marker);
      expect.soft(prepared.status, marker + ': ' + prepared.displayText).toBe('available');
      expect.soft(prepared.activeSource && script.slice(prepared.activeSource.start, prepared.activeSource.end)).toBe('hold');
      const result = rename(marker, 'pause');
      expect.soft(result.status, result.displayText).toBe('available');
      expect.soft(result.edits).toHaveLength(5);
      expect.soft(result.edits.filter(edit => edit.source?.path?.endsWith('app.html'))).toHaveLength(1);
      expect.soft(result.edits.every(edit => edit.oldText === 'hold' && edit.newText === 'pause')).toBe(true);
      expect.soft(refs(marker).rows.some(row => row.source?.path?.endsWith('app.html'))).toBe(true);
    }
    expect(rename("message = 'hold'", 'pause').reason).toBe('no-source-backed-member');
    expect(rename("this['hold']", 'pause').reason).toBe('no-aurelia-references');
  } finally { dispose(); }
}, 90_000);

test.each(['"hold"', '["hold"]'])('a literal declaration %s must not let TS leave a real listener behind', async key => {
  const { rename, dispose } = await setup(key + '() {} run() { this.hold(); }');
  try {
    for (const marker of [key, 'this.hold']) {
      const plan = rename(marker, 'pause');
      expect(plan, plan.displayText).toMatchObject({ status: 'not-available', reason: 'typescript-symbol-unavailable', edits: [] });
    }
  } finally { dispose(); }
}, 90_000);

test.each([
  ['interface Handler { hold(): void }', 'implements Handler', 'hold(): void'],
  ['class Handler { hold() {} }', 'extends Handler', 'Handler { hold()'],
])('do not leave the implementing class template behind from %s', async (owner, inherits, marker) => {
  const { rename, refs, dispose } = await setup('hold() {}', owner, inherits);
  try {
    const plan = rename(marker, 'pause');
    expect(plan.status, plan.displayText).toBe('available');
    expect(plan.edits.map(row => row.oldText)).toEqual(['hold', 'hold', 'hold']);
    expect(plan.edits.some(row => row.source?.path?.endsWith('app.html'))).toBe(true);
    expect(refs(marker).rows.some(row => row.source?.path?.endsWith('app.html'))).toBe(true);
  } finally { dispose(); }
}, 90_000);

test('reject an escaped selection that TypeScript would silently omit from its own rename', async () => {
  const { rename, dispose } = await setup(String.raw`hold() {} run() { this["h\u006fld"](); }`);
  try {
    expect(rename(String.raw`h\u006fld`, 'pause')).toMatchObject({
      status: 'not-available', reason: 'typescript-rename-not-allowed', edits: [],
    });
  } finally { dispose(); }
}, 90_000);
