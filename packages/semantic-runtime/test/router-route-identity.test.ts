import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { createSemanticRuntime } from '../src/api/runtime.js';
import { describeAddress } from '../src/api/source-reference.js';
import {
  NodeSemanticRuntimeProjectInputHost,
  SemanticRuntimeProjectInputAuthority,
} from '../src/kernel/project-input.js';
import { readFieldProvenance } from '../src/kernel/provenance.js';
import { RouteConfigStageKind, RouterIssueKind } from '../src/router/model.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

test('RC.2 applies mount ids, then component ids, and only re-derives convention ids', async () => {
  const root = fileURLToPath(new URL('../fixtures/pressure/router-instruction-errors/', import.meta.url));
  const source = `
    import { route } from '@aurelia/router';
    import { customElement } from '@aurelia/runtime-html';
    @route({ id: 'inherited', path: 'own' })
    @customElement({ name: 'child-explicit', template: '' }) export class Explicit {}

    @route(['first', 'second'])
    @customElement({ name: 'child-implicit', template: '' }) export class Implicit {}

    @route('component-path')
    @customElement({ name: 'child-static', template: '' })
    export class Static { static id = 'from-static'; }

    @customElement({ name: 'child-convention', aliases: ['other-name'], template: '' }) export class Convention {}
    @customElement({ name: 'child-dynamic', template: '' })
    export class Dynamic { getRouteConfig() { return { id: location.hash }; } }

    @route({ fallback: 'inherited', routes: [
      { path: 'archive', component: Explicit },
      { path: 'another', id: 'mount', component: Explicit },
      { path: 'reports', component: Implicit },
      { path: 'records', component: Static },
      { path: ['primary', 'alias'], component: Convention },
      { path: [], component: Convention },
      { path: 'uncertain', id: location.hash, component: Convention },
      { path: 'dynamic', component: Dynamic, fallback: 'unknown-children' },
      { path: 'parent', component: Convention, fallback: 'inner', routes: [
        { id: 'not-inner', path: 'inner', component: Convention },
      ] },
      { path: 'leaf', component: Convention, fallback: 'not-registered' },
    ] })
    @customElement({ name: 'router-instruction-errors-app', template: '<au-viewport></au-viewport>' })
    export class RouterInstructionErrorsApp {}
  `;
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(path.join(root, 'src/router-instruction-errors-app.ts'), source);
  const runtime = await createSemanticRuntime({
    workspaceRoot: root,
    storeKey: 'router-applied-id-origin',
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  const { routes, routeRecognition } = (await runtime.openApp()).emission;
  const applied = routes.readRouteConfigs().filter((route) => route.stage === RouteConfigStageKind.Applied);
  const at = (routePath: string) => applied.find((route) => route.paths[0] === routePath)!;
  for (const [routePath, id, idOrigin] of [
    ['archive', 'inherited', 'component-id'],
    ['another', 'mount', 'mount-id'],
    ['reports', 'first', 'component-path'],
    ['records', 'from-static', 'component-id'],
    ['primary', 'primary', 'mount-path'],
  ] as const) {
    const route = at(routePath);
    expect(route).toMatchObject({ id, idOrigin });
    const token = describeAddress(runtime.workspace.store, route.idSourceAddressHandle);
    expect(source.slice(token?.start, token?.end)).toBe(`'${id}'`);
    const idEvidence = readFieldProvenance(route.fieldProvenance, 'id');
    expect(idEvidence).not.toBeNull();
    expect(idEvidence === readFieldProvenance(route.fieldProvenance, 'path')).toBe(idOrigin === 'mount-path');
  }
  expect(at('dynamic').idOrigin).toBe('open');
  expect(at('uncertain').idOrigin).toBe('open');
  expect(at('child-convention')).toMatchObject({
    id: 'child-convention',
    idOrigin: 'convention',
    paths: ['child-convention', 'other-name'],
  });
  expect(routeRecognition.readIssues().filter((issue) => issue.issueKind === RouterIssueKind.RouteableComponentNotFound)
    .map((issue) => issue.actual)).toEqual(['not-registered']);
}, 60_000);
