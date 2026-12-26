import path from 'node:path';
import { expect, test } from 'vitest';
import { semanticRuntimeAnalysisReceiptFor as receipt } from '../src/api/analysis-receipt.js';
import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { routerReviewApp } from './support/router-review-app.js';

const dormant = `import {customElement} from '@aurelia/runtime-html';
import template from './latent.html';
import {Base} from './base';
@customElement({name:'latent-card',template}) export class Latent extends Base {}`;
const model = "export class Base { label = 'a'; }";
const markup = '<p>${label}</p>';

function project() {
  const app = routerReviewApp('installed');
  app.save('app.ts', `import {Aurelia, StandardConfiguration, customElement} from '@aurelia/runtime-html';
    import template from './app.html';
    import './latent';
    import {Base} from './base';
    @customElement({name:'app-root',template}) export class App extends Base {}
    new Aurelia().register(StandardConfiguration).app({component:App,host:document.body}).start();`);
  app.save('base.ts', model);
  app.save('app.html', markup);
  app.save('latent.ts', dormant);
  app.save('latent.html', '<em>${label}</em>');
  return app;
}

function query(root: string, fromScript = true) {
  const filePath = path.join(root, fromScript ? 'base.ts' : 'app.html');
  return {
    kind: fromScript ? 'template-rename-from-typescript' as const : 'template-rename' as const,
    cursor: { filePath, line: 0, character: (fromScript ? model : markup).indexOf('label') + 1 },
    newName: 'caption',
  };
}
const request = {
  inquiryProfile: 'lsp-cursor', analysisDepth: 'binding-observation', includeAuthoringTemplates: true, appRetention: 'retain-app',
} as const;
const blocked = {
  coverage: 'truncated', value: { status: 'not-available', reason: 'incomplete-template-coverage', edits: [] },
};

test('a project selector is not a consumer filter; edits and references include dormant owners on cold, mixed and warm reads', async () => {
  const { root, dispose } = project();
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const limited = await runtime.openApp({ ...request, authoringTemplateLimit: 0 });
    expect(limited.ask(query(root))).toMatchObject(blocked);
    for (const script of [true, false]) {
      const { cursor, ...input } = query(root, script);
      const route = { ...request, ...input, cursor, sourceFilePath: cursor.filePath };
      const first = await runtime.answerAppQuery(route);
      expect(first.coverage).toBe('complete');
      const plan = first.value as SemanticTemplateRenameResult;
      expect(plan.edits.map(edit => edit.source?.path)).toEqual(['app.html', 'base.ts', 'latent.html']);
      const batch = await runtime.answerAppQueries({
        ...request, queries: [{ kind: 'template-references', cursor }, { ...input, cursor }],
      });
      expect(batch.value.rows[0]!.answer).toMatchObject({ coverage: 'complete', page: { totalRows: 2 } });
      expect(batch.value.rows[1]!.answer.value).toEqual(plan);
      const scope = { authoringTemplateSourceFiles: ['app.html'] };
      // An existing wider graph may answer ordinary cursor requests. It must not grant an
      // edit under an explicit scope that would have omitted consumers in a cold session.
      expect(await runtime.answerAppQuery({ ...route, ...scope })).toMatchObject(blocked);
      runtime.clearAnalysisCache();
      expect(await runtime.answerAppQuery({ ...route, ...scope })).toMatchObject(blocked);
      expect(await runtime.answerAppQuery({ ...route, ...scope, newName: undefined })).toMatchObject(blocked);
      expect(await runtime.answerAppQuery({ ...request, ...scope, kind: 'template-references', cursor }))
        .toMatchObject({ coverage: 'truncated', page: { totalRows: 1 } });
      expect((await runtime.answerAppQuery(route)).value).toEqual(plan);
    }
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('a closed owner edit and its reversal change the eligible family without leaking into a namesake root', async () => {
  const a = project(), b = project();
  const overlay = new Map<string, string>();
  const runtime = await createSemanticRuntime({
    workspaceRoot: path.dirname(a.root),
    projects: [{ projectKey: 'alpha', rootDir: a.root }, { projectKey: 'beta', rootDir: b.root }],
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
      readFile: file => overlay.get(path.resolve(file)),
      fileExists: file => overlay.has(path.resolve(file)) ? true : undefined,
    })),
  });
  const ask = (root: string) => runtime.answerAppQuery({ ...request, ...query(root) });
  try {
    const alpha = await ask(a.root);
    const beta = await ask(b.root);
    const betaReferences = await runtime.answerAppQuery({
      ...request, kind: 'template-references', cursor: query(b.root).cursor,
    });
    expect(betaReferences).toMatchObject({ result: 'answered', coverage: 'complete' });
    const files = (answer: typeof alpha) => (answer.value as SemanticTemplateRenameResult)
      .edits.map(edit => path.resolve(runtime.workspace.rootDir, edit.source!.path!));
    for (const [result, root] of [[alpha, a.root], [beta, b.root]] as const) {
      expect(files(result)).toEqual(['app.html', 'base.ts', 'latent.html'].map(name => path.join(root, name)));
    }
    const owner = path.join(a.root, 'latent.ts');
    overlay.set(owner, dormant.replace('extends Base {}', "{ label = 'local'; }"));
    expect(receipt(alpha)!.isCurrent()).toBe(false);
    // The local reference set does not read alpha. The edit also proves
    // that alpha does not import beta's declaration, so recheck that proof.
    expect(receipt(betaReferences)!.isCurrent()).toBe(true);
    expect(receipt(beta)!.validate()).toMatchObject({
      isCurrent: false, changedReadKeys: [runtime.workspace.projectInputAuthority.fileContentReadKey(owner)],
    });
    const narrowed = await ask(a.root);
    expect(files(narrowed)).toEqual(['app.html', 'base.ts'].map(name => path.join(a.root, name)));
    const rechecked = await ask(b.root);
    expect(rechecked.value).toEqual(beta.value);
    expect(receipt(rechecked)!.isCurrent()).toBe(true);
    overlay.delete(owner);
    expect(receipt(narrowed)!.isCurrent()).toBe(false);
    expect((await ask(a.root)).value).toEqual(alpha.value);
    const restored = await ask(b.root);
    expect(restored.value).toEqual(beta.value);

    // The very same closed file can instead become a real consumer of
    // beta's member. Its template is outside beta's edit authority.
    const peer = path.relative(a.root, path.join(b.root, 'base')).replaceAll('\\', '/');
    overlay.set(owner, dormant.replace('./base', peer));
    expect(receipt(restored)!.isCurrent()).toBe(false);
    const shared = await ask(b.root);
    expect(shared).toMatchObject({
      coverage: 'open', value: { status: 'not-available', reason: 'shared-template-targets', edits: [] },
    });
    expect(receipt(betaReferences)!.isCurrent()).toBe(true);
    overlay.delete(owner);
    expect(receipt(shared)!.isCurrent()).toBe(false);
    expect((await ask(b.root)).value).toEqual(beta.value);
    expect(receipt(betaReferences)!.isCurrent()).toBe(true);
  } finally { runtime.retireWorkspaceIncarnation(); a.dispose(); b.dispose(); }
}, 90_000);

test('a project file cutoff is not authority for a TypeScript-only fallback', async () => {
  const app = project();
  const runtime = await createSemanticRuntime({
    workspaceRoot: app.root, projects: [{ rootDir: app.root, sourceDiscoveryOptions: { maxFiles: 6 } }],
  });
  try {
    for (const script of [true, false]) {
      const input = query(app.root, script);
      const result = await runtime.answerAppQuery({ ...request, ...input });
      expect(result).toMatchObject(blocked);
      expect(result.summary).toContain('maxFiles=6');
      const references = await runtime.answerAppQuery({ ...request, kind: 'template-references', cursor: input.cursor });
      expect(references.coverage).toBe('truncated');
    }
  } finally { runtime.retireWorkspaceIncarnation(); app.dispose(); }
}, 60_000);
