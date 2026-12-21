import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

import { assessFrameworkMigration, type SemanticMigrationRow } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { CANDIDATE_PROFILE, FREEZE_PROFILE, type SemanticFrameworkProfile } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const entry = path.join(workspaceRoot, 'src/main.ts');
const component = path.join(workspaceRoot, 'src/app.ts');
const view = path.join(workspaceRoot, 'src/app.html');
const portal = 'portal-callback-context';
const hydration = 'hydration-child-view';
const previous = ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', FREEZE_PROFILE] as const;

const script = readFileSync(entry, 'utf8') + `
import { Aurelia as Runtime } from '@aurelia/runtime-html';
export function restore(config: any, ssrScope: any, host: HTMLElement) {
  const au = new Runtime();
  au.hydrate(config);
  Aurelia.register().hydrate({ ...config, ssrScope: { name: 'app-root', children: [] } });
  Aurelia.app({ host, component: App, ssrScope }).start();
  au.hydrate({ host, component: App });
  au.hydrate({ ...config, ssrScope: undefined });
  au.hydrate({ ...config, ssrScope: (null) });
  Aurelia.app(config);
  Runtime.app({ ...config, ssrScope });
  Aurelia.hydrate(config);
  const other = { hydrate(arg: unknown) {} };
  other.hydrate(config);
}
`;
const model = readFileSync(component, 'utf8').replace('message =', `
  open = true;
  selected = { log() {} };
  service = {};
  receiver: object | null = null;
  position: InsertPosition = 'beforeend';
  target = 'body';
  log() {}
  message =`);
const implicit = 'portal="target: #sink; activated.bind: log"';
const write = 'portal="target: #sink; callback-context.two-way: receiver"';
const outbound = 'portal="target: #sink; callback-context.from-view: receiver"';
const clear = 'portal="target: #sink; deactivated.bind: log; callback-context.bind: receiver"';
const move = 'portal="target.bind: target; activating.bind: log; callback-context.bind: receiver"';
const reposition = 'portal="target: #sink; position.bind: position; activated.bind: log; callback-context.bind: receiver"';
const markup = [
  '<aside id="sink"></aside>',
  `<div if.bind="open"><section with.bind="selected"><b ${implicit}></b></section></div>`,
  `<span ${write}></span><span ${outbound}></span>`,
  `<span ${clear}></span><span ${move}></span><span ${reposition}></span>`,
  `<div if="value.bind: open; cache: false"><b with.bind="selected"><i ${implicit}></i></b></div>`,
  `<span ${implicit}></span>`,
  '<span portal="target: #sink; activated.bind: log; callback-context.bind: service"></span>',
  '<span portal="target.bind: target; deactivating.bind: log; callback-context.bind: $this"></span>',
  '<span portal="target.bind: target; deactivating.bind: log; callback-context.bind: false"></span>',
  '<span portal="target.bind: target; deactivating.bind: () => log(); callback-context.bind: receiver"></span>',
  '<span portal="target: #sink; callback-context.bind: receiver"></span>',
].join('\n');

async function open(frameworkProfile: SemanticFrameworkProfile) {
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(entry, script);
  overlay.write(component, model);
  overlay.write(view, markup);
  overlay.write(path.join(workspaceRoot, 'aurelia.project.json'), JSON.stringify({ version: 2, frameworkProfile }));
  const runtime = await createSemanticRuntime({ workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const projectKey = runtime.workspace.projects[0]!.projectKey;
  function compare(compareTo: SemanticFrameworkProfile) {
    return assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows.filter(row => row.source);
  }
  return { runtime, overlay, compare };
}

function check(rows: readonly SemanticMigrationRow[], freeze: boolean, rollback: boolean) {
  const forRule = (rule: string) => rows.filter(row => row.rule === rule).sort((a, b) => a.source!.start - b.source!.start);
  const located = (text: string, word: string, match = word) => {
    const start = text.indexOf(match);
    return { filePath: text === script ? entry : view, start, end: start + word.length };
  };
  const inputs = forRule(hydration);
  expect(inputs.map(row => row.source)).toEqual([
    located(script, 'hydrate', 'hydrate(config)'),
    located(script, 'hydrate', 'hydrate({ ...config, ssrScope: {'),
    located(script, 'app', 'app({ host'),
  ]);
  expect(forRule('hydration-nested-targets').map(row => row.source)).toEqual([inputs[0]!.source, inputs[2]!.source]);
  expect(forRule('hydrate-lifecycle').map(row => row.source)).toEqual([
    inputs[0]!.source, inputs[1]!.source,
    located(script, 'hydrate', 'hydrate({ host'),
    located(script, 'hydrate', 'hydrate({ ...config, ssrScope: undefined'),
    located(script, 'hydrate', 'hydrate({ ...config, ssrScope: (null)'),
  ]);
  const callbacks = forRule(portal);
  expect(callbacks.map(row => row.source)).toEqual([implicit, write, outbound, clear, move, reposition]
    .map(attribute => located(markup, attribute)));
  expect(callbacks.every(row => row.area === 'templates' && row.review.includes('override'))).toBe(true);
  const [retained, ...overrides] = callbacks;
  expect(retained!.status).toBe(freeze ? 'changed' : 'unchanged');
  const old = rollback ? 'after' : 'before';
  const next = rollback ? 'before' : 'after';
  expect(retained![old]).toContain(freeze ? 'previous record' : 'current record');
  expect(retained![next]).toContain('current record');
  for (const row of [...inputs, ...overrides]) expect(row.status).toBe('changed');
  for (const row of inputs) {
    expect(row.area).toBe('bindings');
    expect(row.review).toContain('untouched sibling');
    expect(row[old]).toContain('as-element');
    expect(row[next]).toContain('compiled element boundary');
  }
  for (const row of overrides.slice(0, 2)) {
    expect(row[old]).toContain('write the default back');
    expect(row[next]).toContain('no longer writes');
  }
  for (const row of overrides.slice(2)) {
    expect(row[old]).toContain('cleared value');
    expect(row[next]).toContain('null or undefined');
  }
}

test('rollback preserves the distinct RC and retained-view histories', async () => {
  const candidate = await open(CANDIDATE_PROFILE);
  try {
    const control = candidate.compare(CANDIDATE_PROFILE).filter(row => row.rule === hydration || row.rule === portal);
    expect(control).toHaveLength(9);
    expect(control.every(row => row.status === 'unchanged')).toBe(true);
    for (const profile of previous) check(candidate.compare(profile), profile === FREEZE_PROFILE, true);
  } finally { candidate.runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test.each(previous)('adoption and portal effects from %s to the reviewed candidate', async profile => {
  const project = await open(profile);
  try { check(project.compare(CANDIDATE_PROFILE), profile === FREEZE_PROFILE, false); }
  finally { project.runtime.retireWorkspaceIncarnation(); }
}, 90_000);

test('changing the owner, override, scope and package evidence invalidates only the affected readings', async () => {
  const { runtime, compare, overlay } = await open('installed');
  const collect = (rule: string) => compare(CANDIDATE_PROFILE).filter(row => row.rule === rule);
  try {
    const callbacks = collect(portal);
    expect(callbacks).toHaveLength(6);
    expect(callbacks.find(row => row.source!.start === markup.indexOf(write))?.status).toBe('changed');
    overlay.write(view, markup.replace('if.bind="open"', 'if="value.bind: open; cache.bind: selected.cache"')
      .replace(write, 'portal="target: #sink; callback-context.bind: $this; activated.bind: log"'));
    const changed = collect(portal);
    expect(changed).toHaveLength(5);
    expect(changed.filter(row => row.status === 'unknown').map(row => row.before)).toEqual([expect.stringContaining('reuses the portal')]);
    overlay.write(view, markup);
    expect(collect(portal)).toEqual(callbacks);

    overlay.write(component, model.replace('import { customElement }', 'import { customElement, customAttribute }')
      .replace('@customElement({', `@customAttribute({ name: 'portal', isTemplateController: true }) class LocalPortal {}
        @customElement({ dependencies: [LocalPortal],`));
    expect(collect(portal)).toEqual([]);
    overlay.write(component, model);
    expect(collect(portal)).toEqual(callbacks);

    const adopted = collect(hydration);
    expect(adopted).toHaveLength(3);
    overlay.write(entry, script.replace('hydrate(config)', 'hydrate({ ...config, ssrScope: void 0 })'));
    expect(collect(hydration)).toHaveLength(2);
    overlay.write(entry, script);
    expect(collect(hydration)).toEqual(adopted);
    overlay.write(path.join(workspaceRoot, 'package.json'), JSON.stringify({
      private: true, type: 'module',
      dependencies: { aurelia: '^2.0.0-rc.2', '@aurelia/runtime-html': 'https://pkg.pr.new/@aurelia/runtime-html@review' },
    }));
    expect(collect(hydration).find(row => row.source!.start === script.indexOf('hydrate(config)'))?.status).toBe('unknown');
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 90_000);
