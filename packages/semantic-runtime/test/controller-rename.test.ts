import path from 'node:path';
import { expect, test } from 'vitest';
import { createSemanticRuntime, type SemanticApp } from '../src/api/runtime.js';
import type { SemanticTemplateRenameResult } from '../src/api/contracts.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';
import { routerReviewApp } from './support/router-review-app.js';

const view = '<span>${busy} ${inherited} ${details.busy}</span><button click.trigger="refresh()">Check</button>';
const model = `import {customElement} from '@aurelia/runtime-html';
  import template from './board.html';
  class Base { inherited = false; }
  @customElement({name:'departure-board', template})
  export class Board extends Base {
    busy = false;
    details = { busy: false };
    refresh() { this.busy = true; }
  }`;
const direct = "{path:'departures',component:Page}";
const shell = (route = direct, fallback = '') => `import { route, RouterConfiguration } from '@aurelia/router';
  import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
  import { Board as Page } from './board';
  import template from './app.html';
  @customElement({name:'office-page', template:'<departure-board></departure-board>', dependencies:[Page]})
  class Office {}
  @route({routes:[{path:'',component:Office},${route}]${fallback}})
  @customElement({name:'station-app', template}) class App { busy = false; }
  new Aurelia().register(StandardConfiguration, RouterConfiguration).app({host:document.body, component:App}).start();`;

async function setup(script = model, markup = view) {
  const { root, save, dispose } = routerReviewApp();
  save('app.ts', shell());
  save('app.html', '<b>${busy}</b><au-viewport></au-viewport>');
  save('board.ts', script);
  save('board.html', markup);
  const overlay = new MutableProjectSourceOverlay();
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  return {
    open(code = shell()) {
      overlay.write(path.join(root, 'app.ts'), code);
      return runtime.openApp({ analysisDepth: 'binding-observation', includeAuthoringTemplates: true });
    },
    close() { runtime.retireWorkspaceIncarnation(); dispose(); },
  };
}

function rename(app: SemanticApp, filePath: string, text: string, token: string, newName?: string) {
  const offset = text.indexOf(token);
  expect(offset, token).toBeGreaterThanOrEqual(0);
  return app.ask({
    kind: filePath.endsWith('.html') ? 'template-rename' : 'template-rename-from-typescript',
    cursor: { filePath, line: 0, character: 0, offset: offset + 1 }, newName,
  }).value as SemanticTemplateRenameResult;
}

const refused = { status: 'not-available', reason: 'name-conflict', edits: [] };
const allowed = { status: 'available' };

test('a route-only edit adds and withdraws hook capture on the same embedded component and template', async () => {
  const fixture = await setup();
  const plans = (app: SemanticApp, name: string) => [
    rename(app, 'board.ts', model, 'busy', name),
    rename(app, 'board.html', view, 'busy', name),
  ];
  try {
    const embedded = await fixture.open(shell(''));
    for (const plan of plans(embedded, 'loading')) expect(plan).toMatchObject(allowed);
    const routed = await fixture.open();
    expect(embedded.isCurrent()).toBe(false);
    for (const plan of plans(routed, 'loading')) {
      expect(plan).toMatchObject(refused);
      expect(plan.displayText).toMatch(/route.*app\.ts@.*departure-board.*loading.*router hook/i);
    }
    for (const plan of plans(routed, 'isLoading')) expect(plan).toMatchObject(allowed);
    expect(rename(routed, 'board.ts', model, 'inherited', 'unloading')).toMatchObject(refused);
    expect(rename(routed, 'board.html', view, 'inherited', 'canLoad')).toMatchObject(refused);
    expect(rename(routed, 'board.html', view, 'refresh', 'loaded')).toMatchObject(refused);
    expect(rename(routed, 'board.html', view, 'busy}', 'canUnload')).toMatchObject(refused);
    expect(rename(routed, 'board.html', view, 'busy}</span>', 'loading')).toMatchObject(allowed);
    expect(rename(routed, 'app.ts', shell(), 'busy', 'loading')).toMatchObject(allowed);
    const fallback = await fixture.open(shell('', ',fallback:Page'));
    for (const plan of plans(fallback, 'loading')) {
      expect(plan).toMatchObject(refused);
      expect(plan.displayText).toMatch(/fallback/i);
    }
    const restored = await fixture.open(shell(''));
    for (const plan of plans(restored, 'loading')) expect(plan).toMatchObject(allowed);
  } finally { fixture.close(); }
}, 90_000);

test('a routed hook also called by a button must not be silently renamed or passed on to native rename', async () => {
  const script = model.replace('refresh()', 'loading()').replace('busy = false;', 'busy = false; canUnload() { return false; }');
  const markup = view.replace('refresh()', 'loading()');
  const fixture = await setup(script, markup);
  try {
    const app = await fixture.open();
    for (const newName of [undefined, 'refresh']) {
      expect(rename(app, 'board.ts', script, 'loading', newName)).toMatchObject(refused);
      expect(rename(app, 'board.html', markup, 'loading', newName)).toMatchObject(refused);
      expect(rename(app, 'board.ts', script, 'loading', newName).displayText)
        .toMatch(/router looks up 'loading'.*hook.*rename conflicting data/i);
      expect(rename(app, 'board.ts', script, 'canUnload', newName)).toMatchObject(refused);
    }
    const noRouter = await fixture.open(shell().replace(', RouterConfiguration)', ')'));
    expect(rename(noRouter, 'board.html', markup, 'loading', 'refresh')).toMatchObject(allowed);
  } finally { fixture.close(); }
}, 60_000);

test('resolves lazy route components by owner and keeps a dynamic selection open', async () => {
  const fixture = await setup();
  try {
    const lazy = await fixture.open(shell("{path:'board', component:import('./board').then(m => m.Board)}"));
    expect(rename(lazy, 'board.html', view, 'busy', 'loading')).toMatchObject(refused);
    const dynamic = await fixture.open(shell("{path:'board', component:choosePage()}"));
    const result = dynamic.ask({
      kind: 'template-rename-from-typescript', newName: 'loading',
      cursor: { filePath: 'board.ts', offset: model.indexOf('busy') + 1, line: 0, character: 0 },
    });
    expect(result).toMatchObject({
      coverage: 'open', value: { ...refused, reason: 'unresolved-candidates', displayText: expect.stringMatching(/unresolved.*loading/i) },
    });
    expect(rename(dynamic, 'board.html', view, 'busy', 'isLoading')).toMatchObject(allowed);
  } finally { fixture.close(); }
}, 60_000);

test('controller hooks follow the member on a custom element or attribute, not coincidental spellings', async () => {
  const { root, save, dispose } = routerReviewApp();
  const script = `import { Aurelia, StandardConfiguration, customElement, customAttribute } from '@aurelia/runtime-html';
    import template from './app.html';
    @customAttribute('badge') class Badge { pending = false; created() {} }
    @customElement({ name: 'station-app', dependencies: [Badge], template })
    class Station {
      busy = false;
      details = { busy: false };
      attached() {}
    }
    new Aurelia().register(StandardConfiguration).app({host:document.body, component:Station}).start();`;
  const html = '<p badge>${busy} ${details.busy}</p><button click.trigger="attached()">Refresh</button>';
  save('app.ts', script);
  save('app.html', html);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    for (const name of ['binding', 'hydrating', 'attached']) {
      expect(rename(app, 'app.ts', script, 'busy', name)).toMatchObject({
        ...refused, displayText: expect.stringContaining(`'${name}' lifecycle hook`),
      });
      expect(rename(app, 'app.html', html, 'busy', name)).toMatchObject(refused);
    }
    expect(rename(app, 'app.html', html, 'attached', 'refresh')).toMatchObject(refused);
    expect(rename(app, 'app.html', html, 'busy}</p>', 'binding')).toMatchObject(allowed);
    expect(rename(app, 'app.ts', script, 'busy', 'loading')).toMatchObject(allowed);
    expect(rename(app, 'app.ts', script, 'pending', 'bound')).toMatchObject({
      ...refused, displayText: expect.stringContaining("attribute 'badge'"),
    });
    expect(rename(app, 'app.ts', script, 'created', 'refresh')).toMatchObject(refused);
    // Not a hydration hook for an attribute; no template consumer to claim this script rename.
    expect(rename(app, 'app.ts', script, 'pending', 'hydrating').reason).toBe('no-aurelia-references');
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
