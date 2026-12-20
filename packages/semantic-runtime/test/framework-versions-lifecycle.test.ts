import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration, type SemanticMigrationRow } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE, type SemanticFrameworkProfile } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const entry = path.join(workspaceRoot, 'src/main.ts');
const view = path.join(workspaceRoot, 'src/app.html');
const component = path.join(workspaceRoot, 'src/app.ts');
const rules = [
  'hydrate-lifecycle', 'hydration-nested-targets', 'portal-callback-types',
  'portal-deactivation-target', 'repeat-row-reattach', 'with-view-reattach', 'promise-after-detach', 'if-dispose-uncached',
];
const script = readFileSync(entry, 'utf8') + `
import { Aurelia as Runtime } from "@aurelia/runtime-html";
import type { PortalLifecycleCallback, PortalLifecycleCallback as Leaving, PortalTarget } from "@aurelia/runtime-html";
import type * as Html from "@aurelia/runtime-html";
export type First = Parameters<PortalLifecycleCallback>[0];
export type Moved = Parameters<Leaving>[0];
export type Both = [Html.PortalLifecycleCallback, PortalTarget];
export type Shadow<Leaving> = Parameters<() => Leaving>;
export function restore(config: any) {
  const au = new Aurelia();
  au.hydrate(config);
  new Runtime().hydrate({ ...config, ssrScope: { name: "app-root", children: [] } });
}
const unrelated = { hydrate(config: any) {} };
unrelated.hydrate({});
function shadow(Aurelia: new () => typeof unrelated, config: any) {
  new Aurelia().hydrate(config);
}
`;
const markup = [
  '<!-- 😀 -->',
  '<div if.bind="open"><template promise.bind="result"><i pending>Please wait</i><b then>OK</b></template></div>',
  '<div show.bind="open"><template promise.bind="result"><b then>OK</b></template></div>',
  '<div if.bind="open"><b with.bind="model">Name</b><i repeat.for="item of items">Row</i></div>',
  '<span portal="target.bind: target; deactivating.bind: log; deactivated.bind: log"></span>',
  '<span portal="target.bind: target; activated.bind: log"></span>',
  '<span portal="target: body; deactivating.bind: log"></span>',
  '<span portal="target.one-time: target; deactivated.bind: log"></span>',
  '<span portal="target.bind: target; deactivated.bind: null"></span>',
  '<div show.bind="open"><b with.bind="model"></b><i repeat.for="item of items"></i></div>',
  '<div if="value.bind: open; cache: false"><b with.bind="model"></b><i repeat.for="item of items"></i></div>',
  '<div if="value.bind: open; cache.bind: false"><b with.bind="model"></b></div>',
  '<div if.bind="true"><b with.bind="model"></b></div>',
  '<div if.one-time="open"><i repeat.for="item of items"></i></div>',
  '<div if.bind="open"><div with.bind="model"><i repeat.for="item of items"></i></div></div>',
].join('\n');

async function open(frozen = false) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(entry, script);
  overlay.write(view, markup);
  overlay.write(component, readFileSync(component, 'utf8').replace('message =',
    'open = true; result = Promise.resolve(1); keep = true; items = [1]; model = { items: [2] }; target = "body"; log() {} message ='));
  if (frozen) overlay.write(path.join(workspaceRoot, 'aurelia.project.json'),
    JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
  const runtime = await createSemanticRuntime({ workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  function compare(compareTo: SemanticFrameworkProfile) {
    return assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo }))
      .rows.filter(row => row.source && rules.includes(row.rule));
  }
  return { runtime, overlay, compare };
}

// Anchor both sides independently of the analyzer. A syntactically valid
// report can still direct the user to the wrong file or the wrong teardown.
function checkHydration(rows: readonly SemanticMigrationRow[], throughStart: boolean) {
  const started = expect.stringContaining('emits au-started');
  const standalone = expect.stringContaining('outside start');
  const start = script.indexOf('hydrate(config)');
  const located = rows.filter(row => row.rule === 'hydrate-lifecycle' && row.source?.start === start);
  expect(located).toEqual([expect.objectContaining({
    source: { filePath: entry, start, end: start + 'hydrate'.length },
    status: 'changed',
    before: throughStart ? standalone : started,
    after: throughStart ? started : standalone,
    why: expect.stringContaining(throughStart ? 'owns the hydrated root' : 'stop() alone'),
    review: expect.stringContaining(throughStart ? 'au.stop(true)' : 'root.deactivate()'),
  })]);
  const disposals = rows.filter(row => row.rule === 'if-dispose-uncached');
  expect(disposals.length).toBeGreaterThan(0);
  for (const row of disposals) {
    expect(row.before).toContain(throughStart ? 'without disposing' : 'disposed after deactivation');
    expect(row.after).toContain(throughStart ? 'disposed after deactivation' : 'without disposing');
    expect(row.why).toContain(throughStart ? 'twice' : 'remain active');
    expect(row.review).toContain('subscription');
  }
}

test('hydration, portal and retained views use the exact receiver, controller and owning if', async () => {
  const { runtime, overlay, compare } = await open();
  try {
    const rows = compare(FREEZE_PROFILE);
    const starts = (id: string) => rows.filter(row => row.rule === id).map(row => row.source!.start).sort((a, b) => a - b);
    expect(starts('promise-after-detach')).toEqual([markup.indexOf('promise.bind')]);
    expect(starts('if-dispose-uncached')).toEqual([markup.indexOf('if="value.bind: open; cache: false'), markup.indexOf('if="value.bind: open; cache.bind: false')]);
    expect(starts('hydrate-lifecycle')).toEqual([script.indexOf('hydrate(config)'), script.indexOf('hydrate({ ...config')]);
    expect(starts('hydration-nested-targets')).toEqual([script.indexOf('hydrate(config)')]);
    expect(starts('portal-callback-types')).toEqual([
      script.indexOf('PortalLifecycleCallback>'), script.indexOf('Leaving>'), script.indexOf('PortalLifecycleCallback, PortalTarget'),
    ]);
    expect(starts('portal-deactivation-target')).toEqual([markup.indexOf('portal=')]);
    expect(starts('repeat-row-reattach')).toEqual([markup.indexOf('repeat.for')]);
    expect(starts('with-view-reattach')).toEqual([markup.indexOf('with.bind'), markup.lastIndexOf('with.bind')]);
    expect(rows.every(row => row.status === 'changed')).toBe(true);
    checkHydration(rows, true);
    expect(rows.find(row => row.rule === 'portal-callback-types')?.before).toContain('as PortalTarget');
    expect(rows.find(row => row.rule === 'portal-callback-types')?.after).toContain('as Element');
    expect(rows.find(row => row.rule === 'hydration-nested-targets')?.before).toContain('If');
    expect(rows.find(row => row.rule === 'repeat-row-reattach')?.after).toContain('same position');
    expect(rows.find(row => row.rule === 'with-view-reattach')?.after).toContain('while hidden');

    const historical = compare('master-af62886741');
    expect(historical.filter(row => row.status === 'changed').map(row => row.rule).sort())
      .toEqual(['hydrate-lifecycle', 'hydrate-lifecycle', 'if-dispose-uncached', 'if-dispose-uncached', 'portal-callback-types', 'portal-callback-types',
        'portal-callback-types', 'portal-deactivation-target', 'promise-after-detach', 'repeat-row-reattach']);

    overlay.write(view, '<div if="value.bind: open; cache.bind: keep"><b with.bind="model"></b></div>');
    expect(compare(FREEZE_PROFILE).filter(row => row.source?.filePath === view).map(row => row.status)).toEqual(['unknown']);
    overlay.write(view, markup);
    expect(compare(FREEZE_PROFILE).map(row => row.rule)).toEqual(rows.map(row => row.rule));

    overlay.write(component, `
      import { customAttribute, customElement } from 'aurelia';
      import template from './app.html';
      @customAttribute({ name: 'with', isTemplateController: true }) class LocalWith {}
      @customElement({ name: 'app-root', template, dependencies: [LocalWith] })
      export class App { open = true; items = [1]; model = {}; target = 'body'; log() {} }
    `);
    const shadowed = compare(FREEZE_PROFILE);
    expect(shadowed.some(row => row.rule === 'with-view-reattach')).toBe(false);
    expect(shadowed.some(row => row.rule === 'repeat-row-reattach' && row.status === 'changed')).toBe(true);

    overlay.write(path.join(workspaceRoot, 'package.json'), JSON.stringify({
      private: true, type: 'module',
      dependencies: { aurelia: '^2.0.0-rc.2', '@aurelia/runtime-html': 'https://pkg.pr.new/@aurelia/runtime-html@review' },
    }));
    const preview = compare(FREEZE_PROFILE);
    expect(preview.find(row => row.rule === 'hydrate-lifecycle'
      && row.source?.start === script.indexOf('hydrate({ ...config'))?.status).toBe('unknown');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('rollback preserves the lifecycle distinctions and the frozen self-comparison', async () => {
  const { runtime, compare } = await open(true);
  try {
    const control = compare(FREEZE_PROFILE);
    expect(control).toHaveLength(13);
    expect(control.every(row => row.status === 'unchanged')).toBe(true);
    for (const target of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const) {
      const rows = compare(target);
      checkHydration(rows, false);
      expect(rows).toHaveLength(control.length);
      expect(rows.every(row => row.status === 'changed')).toBe(true);
      expect(rows.find(row => row.rule === 'portal-deactivation-target')?.after).toContain('destination');
      expect(rows.find(row => row.rule === 'hydrate-lifecycle')?.before).toContain('AUR0771');
    }
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('view lifetime follows the detach edge, not the frequency of a value binding', async () => {
  const { runtime, overlay, compare } = await open();
  const cases = [
    '<div if.bind="open"><section with.one-time="model">draft</section></div>',
    '<div if.bind="!open">other</div><div else><section with.bind="model">draft</section></div>',
    '<div if.bind="open"><template promise.one-time="result"><i then>ok</i></template></div>',
    '<div if.bind="open"><section with.bind="model"><template promise.bind="result"><i then>ok</i></template></section></div>',
    '<span portal="target: .slot; render-context.bind: model; deactivating.bind: log">move</span>',
    '<span portal="target: #${target}; deactivated.bind: log">move</span>',
    '<div if="value.bind: open; cache:"><section with.bind="model">draft</section></div>',
    '<div if="value.bind: open; cache: false; cache.bind: keep"><section with.bind="model">draft</section></div>',
    '<span portal="target: .slot; position.bind: target; deactivating.bind: log"></span>',
    '<div if.one-time="open"><section with.one-time="model"></section></div>',
    '<div if="value.bind: open; cache: false"></div><div else><section with.one-time="model"></section></div>',
    '<div if.bind="open"><template promise.bind="null"><i then>ok</i></template></div>',
  ];
  try {
    const source = cases.join('\n');
    overlay.write(view, source);
    const expected = [
      ['with-view-reattach', 0, 'with.one-time'],
      ['with-view-reattach', 1, 'with.bind'],
      ['promise-after-detach', 2, 'promise.one-time'],
      ['with-view-reattach', 3, 'with.bind'],
      ['promise-after-detach', 3, 'promise.bind'],
      ['portal-deactivation-target', 4, 'portal='],
      ['portal-deactivation-target', 5, 'portal='],
      ['with-view-reattach', 6, 'with.bind'],
      ['with-view-reattach', 7, 'with.bind'],
      ['if-dispose-uncached', 10, 'if='],
    ] as const;
    const rows = compare(FREEZE_PROFILE).filter(row => row.source?.filePath === view)
      .sort((a, b) => a.source!.start - b.source!.start);
    expect(rows.map(row => [row.rule, row.source!.start, row.status])).toEqual(expected.map(([rule, line, attr]) =>
      [rule, cases.slice(0, line).join('\n').length + Number(line > 0) + cases[line]!.indexOf(attr), line === 7 ? 'unknown' : 'changed']));
    expect(rows.find(row => row.rule === 'portal-deactivation-target')?.after).toContain('element being left');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
