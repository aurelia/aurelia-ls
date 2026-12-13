import { expect, test } from 'vitest';
import { createSemanticRuntime } from '../src/api/runtime.js';
import type { SemanticTemplateCompletionResult, SemanticTemplateCursorInfoResult } from '../src/api/contracts.js';
import { LATEST_ROUTER_MIGRATION_TARGET as current, type SemanticRouterMigrationTarget } from '../src/framework/versions.js';
import { declarations, links, routerReviewApp } from './support/router-review-app.js';

const request = { inquiryProfile: 'lsp-cursor', appRetention: 'retain-app', includeAuthoringTemplates: true } as const;
const cursor = (line: number) => ({ filePath: 'app.html', line, character: line === 1 ? 17 : 10 });

test('a route completion replaces only the selected authored component, including the end caret', async () => {
  const cases = [
    ['re|p?ref=123#frag', 'rep'], ['rep|?ref=123#frag', 'rep'], ['./rep|orts?ref=1#frag', 'reports'],
    ['../rep|orts', 'reports'], ['/rep|orts', 'reports'], ['rep|@default', 'rep'], ['rep|orts@default?x=3', 'reports'],
    ['route: re|ports; params.bind: {}', 'reports'], ['route: reports|; params.bind: {}', 'reports'],
    ['route: arch|ive; active.bind: active', 'archive'], ['|', ''], ['rep|', 'rep'],
    ['reports?re|f=1', null], ['reports#fr|ag', null], ['reports@def|ault', null], ['rep(other|Id)', null],
    ['reports+ot|her', null], ['.|/reports', null], ['re|&#112;orts', null],
    ['route: reports; par|ams.bind: {}', null], ['route: reports; active.bind: act|ive', null],
  ] as const;
  const lines = cases.map(([input]) => `  <a load="${input.replace('|', '')}">go</a>`);
  const html = ['<!-- 🧭 -->', ...lines, '<au-viewport></au-viewport>'].join('\r\n');
  const { root, save, dispose } = routerReviewApp('installed');
  save('app.html', html);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
    for (const [i, [raw, token]] of cases.entries()) {
      const start = html.split('\r\n').slice(0, i + 1).reduce((sum, line) => sum + line.length + 2, '  <a load="'.length);
      const result = app.ask({ kind: 'template-completions', cursor: {
        filePath: 'app.html', line: i + 1, character: '  <a load="'.length + raw.indexOf('|'),
      } });
      const routes = (result.value as SemanticTemplateCompletionResult).candidates.filter(row => row.candidateKind === 'router-route');
      if (token == null) {
        expect(routes, raw).toEqual([]);
        continue;
      }
      const edit = routes.find(row => row.name === 'reports')?.edit;
      const offset = start + raw.replace('|', '').indexOf(token);
      expect(edit, raw).toMatchObject({ newText: 'reports', source: { path: 'app.html', start: offset, end: offset + token.length } });
      for (const row of routes) expect(row.edit.source, raw).toEqual(edit!.source);
    }
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('only explicit hover opts into the corrected disabled-href rule; it does not change the active link', async () => {
  const { root, save, dispose } = routerReviewApp('installed');
  save('app.ts', declarations.replace(',RouterConfiguration)', ",RouterConfiguration.customize({basePath:'/app/',useHref:false,useUrlFragmentHash:true}))"));
  save('app.html', '<a href="reports">Relative</a>\n' + links);
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    const inspect = async (target?: SemanticRouterMigrationTarget, line = 0) => {
      const result = await runtime.answerAppQuery({
        ...request, kind: 'template-cursor-info', cursor: { filePath: 'app.html', line, character: 10 }, routerComparison: target,
      });
      expect(result.result).toBe('answered');
      return result.value as SemanticTemplateCursorInfoResult;
    };
    const active = await inspect();
    const old = await inspect('redesign-2595');
    const next = await inspect(current);
    expect(next.routerComparison).toMatchObject({
      target: current, status: 'changed', slot: 'href', alternatives: [],
      assessment: {
        before: { href: '/app/#/reports', destination: null },
        after: { href: 'reports', destination: null, disposition: 'native-literal' },
      },
    });
    expect(next.routerComparison?.hoverLines.join(' ')).toMatch(/a46dfd2565.*useHref: false.*[Bb]rowser/);
    expect(next.routerComparison?.hoverLines.every(line => line.length <= 160)).toBe(true);
    expect(old.routerComparison?.target).toBe('redesign-2595');
    expect((await inspect('redesign-2595')).routerComparison).toEqual(old.routerComparison);
    expect(await inspect()).toEqual(active);
    const load = await inspect(current, 1);
    expect(load.routerComparison?.assessment).toMatchObject({
      before: { destination: { component: 'Archive' } }, after: { destination: { component: 'Report' } },
    });
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);

test('only the active registration, not a hover proposal, splits primary path and explicit id completion', async () => {
  const { root, save, dispose } = routerReviewApp('installed');
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    for (const profile of ['installed', current, 'redesign-2595', 'installed']) {
      save('aurelia.project.json', JSON.stringify({ version: 2, frameworkProfile: profile }));
      const split = profile !== 'installed';
      for (const line of [0, 1]) {
        const locus = { ...request, cursor: cursor(line) };
        const hover = (await runtime.answerAppQuery({ ...locus, kind: 'template-cursor-info', routerComparison: current }))
          .value as SemanticTemplateCursorInfoResult;
        const expected = split && line === 0 ? 'Report' : 'Archive';
        expect(hover.selectedRouteTarget?.routeConfigId).toBe(expected === 'Report' ? 'report-list' : 'reports');
        const result = (await runtime.answerAppQuery({ ...locus, kind: 'template-completions' })).value as SemanticTemplateCompletionResult;
        const choices = result.candidates.filter(row => row.candidateKind === 'router-route');
        expect(choices.filter(row => row.name === 'reports')).toMatchObject([{ summary: expect.stringContaining(expected) }]);
        expect(choices.some(row => row.name === 'report-list')).toBe(!split || line === 1);
        expect(choices.some(row => row.name === 'archive')).toBe(!split || line === 0);
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 90_000);

test('a same-named local attribute never acquires the built-in review, including after withdrawal and undo', async () => {
  const { root, save, dispose } = routerReviewApp('installed');
  const local = declarations.replace('@route(', "@customAttribute('load') class LocalLoad {}\n@route(")
    .replace("name:'router-app',", "name:'router-app', dependencies:[LocalLoad],");
  const runtime = await createSemanticRuntime({ workspaceRoot: root });
  try {
    for (const script of [local, declarations, local]) {
      save('app.ts', script);
      const read = await runtime.answerAppQuery({ ...request, kind: 'template-cursor-info', cursor: cursor(0), routerComparison: current });
      const site = read.value as SemanticTemplateCursorInfoResult;
      if (script === local) {
        expect(site.routerComparison).toBeUndefined();
        expect(site.selectedRouteTarget).toBeNull();
      } else {
        expect(site.routerComparison).toMatchObject({ status: 'changed', alternatives: [] });
        expect(site.routerComparison?.hoverLines.join(' ')).toMatch(/a46dfd2565.*Archive.*Report/);
      }
    }
  } finally { runtime.retireWorkspaceIncarnation(); dispose(); }
}, 60_000);
