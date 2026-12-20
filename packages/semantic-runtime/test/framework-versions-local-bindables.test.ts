import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { SemanticAppQueryKind, type SemanticTemplateDiagnosticsResult } from '../src/api/contracts.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';

test('effective local attributes use DOM values but identify the second authored token across profiles and saves', async () => {
  const workspaceRoot = mkdtempSync(path.join(realpathSync.native(tmpdir()), 'local-attribute-'));
  const put = (file: string, value: string | object) => {
    const target = path.join(workspaceRoot, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  put('package.json', { name: 'local-review', type: 'module', dependencies: { aurelia: '2.0.0-rc.2' } });
  put('aurelia.project.json', { version: 2, frameworkProfile: FREEZE_PROFILE });
  put('tsconfig.json', { compilerOptions: { types: [], module: 'ESNext', moduleResolution: 'Bundler' } });
  put('src/main.ts', `import Aurelia, { customElement } from 'aurelia';
    import template from './view.html';
    @customElement({ name: 'local-app', template }) class App {}
    Aurelia.app(App).start();`);
  const html = `<template>
    <p>🛒</p><x-cart></x-cart>
    <template as-custom-element="x-cart">
      <bindable name="amount" attribute="unit-price"></bindable>
      <bindable name="unit&#80;rice"></bindable>
    </template>
  </template>`;
  const view = path.join(workspaceRoot, 'src/view.html');
  put('src/view.html', html);
  const runtime = await createSemanticRuntime({ workspaceRoot, projectDiscovery: 'single-root' });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const read = async (text: string) => {
      writeFileSync(view, text);
      const app = await runtime.openApp({ projectKey });
      const answer = app.ask({ kind: SemanticAppQueryKind.TemplateDiagnostics, sourceFile: { filePath: view } });
      return (answer.value as SemanticTemplateDiagnosticsResult).rows.filter(row => row.frameworkErrorCode === 'AUR0712');
    };
    const start = html.indexOf('unit&#80;rice');
    const end = start + 'unit&#80;rice'.length;
    for (const compareTo of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2', 'master-af62886741', FREEZE_PROFILE] as const) {
      const report = runtime.frameworkReport({ projectKey, compareTo }).value;
      const local = (r: { rule: string }) => r.rule === 'local-bindable-attributes';
      expect(report.active.observations.filter(local)).toMatchObject([{ filePath: view, start, end, value: 'AUR0712' }]);
      expect(report.proposed!.observations.filter(local)).toMatchObject([{
        filePath: view, start, end, value: compareTo === FREEZE_PROFILE ? 'AUR0712' : 'accepted',
      }]);
    }
    const issue = await read(html);
    const first = html.indexOf('unit-price');
    expect(issue).toMatchObject([{
      source: { start, end },
      relatedInformation: [{ source: { start: first, end: first + 'unit-price'.length } }],
    }]);
    const pair = (first: string, second: string) => html.replace('name="amount" attribute="unit-price"', first)
      .replace('name="unit&#80;rice"', second);
    const acronym = pair('name="imageURL"', 'name="other" attribute="image-u-r-l"');
    const at = acronym.indexOf('image-u-r-l');
    expect(await read(acronym)).toMatchObject([{ source: { start: at, end: at + 'image-u-r-l'.length } }]);
    expect(await read(acronym.replace('image-u-r-l', 'image-url'))).toEqual([]);
    expect(await read(pair('name="unitPrice" attribute="sale-price"', 'name="amount" attribute="unit-price"'))).toEqual([]);
    expect(await read(pair('name="unitPrice"', 'name="unit-price"'))).toHaveLength(1);
    expect(await read(html.replace('<template as-', '<template><template as-').replace('</template>', '</template></template>'))).toEqual([]);
    expect(await read(html)).toMatchObject([{ source: { start, end } }]);
  } finally {
    runtime.retireWorkspaceIncarnation();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 90_000);
