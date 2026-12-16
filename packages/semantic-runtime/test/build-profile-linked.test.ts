import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test } from 'vitest';

import { semanticRuntimeAnalysisReceiptFor } from '../src/api/analysis-receipt.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { aureliaAppProjectEvaluationProfile } from '../src/configuration/aurelia-project-evaluation.js';
import { resourceConventionToolingEvaluationProfile } from '../src/resources/resource-convention-transform-admission.js';

const preset = '@aurelia-ls/aot-vite';
const provider = '@aurelia-ls/aot';

function fixture(preserveSymlinks: boolean) {
  const root = mkdtempSync(path.join(tmpdir(), 'sr-linked-vite-'));
  const app = path.join(root, 'app');
  const write = (file: string, value: string | object) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
  };
  function linked(name: string, types: string, body: string) {
    const dir = path.join(root, 'packages', path.basename(name));
    write(path.join(dir, 'package.json'), {
      name, version: '0.1.0', type: 'module', exports: { '.': { types: './out/index.d.ts', import: './out/index.js' } },
    });
    write(path.join(dir, 'out/index.d.ts'), types);
    write(path.join(dir, 'out/index.js'), 'throw Error("do not run a linked package");');
    write(path.join(dir, 'src/index.ts'), body);
    const link = path.join(app, 'node_modules', name);
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(dir, link, 'junction');
    return dir;
  }
  write(path.join(app, 'package.json'), { name: 'desk', type: 'module' });
  const paths = (aliases: Record<string, string[]>) => write(path.join(app, 'tsconfig.json'), {
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [], noLib: true, preserveSymlinks, paths: aliases },
    include: ['src'],
  });
  paths({});
  const adapter = linked(preset, 'export declare function aureliaAot(input: unknown): unknown[];',
    'import "./internals"; export function aureliaAot() { return [{name:"adapter internals"}]; }');
  write(path.join(adapter, 'src/internals.ts'), 'export const implementation = "not configuration";');
  linked(provider, 'export declare class SemanticAotArtifactProvider {}',
    'export class SemanticAotArtifactProvider {}');
  write(path.join(app, 'src/app.ts'), 'import {aureliaAot} from "@aurelia-ls/aot-vite"; export const api = aureliaAot;');
  const shared = path.join(app, 'shared.ts');
  write(shared, [
    'import {aureliaAot as preset} from "@aurelia-ls/aot-vite";',
    'import {SemanticAotArtifactProvider as Provider} from "@aurelia-ls/aot";',
    'export const plugins = preset({provider:new Provider(), compilationMode:"compatible"});',
  ].join('\n'));
  write(path.join(app, 'vite.config.ts'), 'import {plugins} from "./shared"; export default { plugins,server:{watch:null} };');
  return { root, app, paths, write, shared, adapter };
}

test.each([false, true])('linked AOT packages keep their public tooling model without swallowing a local helper (preserveSymlinks=%s)', async preserve => {
  const { root, app, shared } = fixture(preserve);
  const projectKey = 'desk';
  const runtime = await createSemanticRuntime({ workspaceRoot: app, projects: [{ projectKey, rootDir: app }] });
  try {
    const project = runtime.workspace.projects[0]!;
    const sources = (tooling: boolean) => {
      const evaluation = tooling ? runtime.projectEvaluations.acquire(project, resourceConventionToolingEvaluationProfile)
        : runtime.projectEvaluations.acquire(project, aureliaAppProjectEvaluationProfile);
      return evaluation.readBaseline().readEvaluatedSources().map(row => path.basename(row.sourceFile.fileName)).sort();
    };
    expect(sources(true)).toEqual(['shared.ts', 'vite.config.ts']);
    expect(runtime.buildProfile({ projectKey }).value).toMatchObject({
      status: 'aot', diagnostics: [], providerImport: { filePath: shared }, source: { filePath: shared },
      options: { compilationMode: 'compatible' },
    });
    expect(runtime.buildProfile({ projectKey, command: 'serve' }).value.diagnostics.map(row => row.code))
      .toEqual(['AOT_SERVE_WATCH_DISABLED']);
    // A build helper can be admitted independently as application source.
    // Do not reopen the compiler here or grant its markers to the app.
    expect(sources(false)).toEqual(['app.ts', 'shared.ts']);
  } finally { runtime.retireWorkspaceIncarnation(); rmSync(root, { force: true, recursive: true }); }
}, 30_000);

test('only the resolved public package root supplies a marker; subpaths and replacement owners keep their source', async () => {
  const { root, app, shared, adapter, write } = fixture(false);
  const manifest = path.join(adapter, 'package.json');
  const identify = (name: string) => write(manifest, {
    name, version: '0.1.0', type: 'module', exports: {
      '.': { types: './out/index.d.ts', import: './out/index.js' }, './extra': './src/extra.ts',
    },
  });
  identify(preset);
  write(path.join(adapter, 'src/extra.ts'), 'export const mode = "compatible";');
  write(shared, [
    'export {aureliaAot as preset} from "@aurelia-ls/aot-vite";',
    'export {SemanticAotArtifactProvider as Provider} from "@aurelia-ls/aot";',
    'export {mode} from "@aurelia-ls/aot-vite/extra";',
  ].join('\n'));
  const config = path.join(app, 'vite.config.ts');
  write(config, 'import {preset, Provider, mode} from "./shared"; '
    + 'export default {plugins:preset({provider:new Provider(), compilationMode:mode})};');
  const projectKey = 'desk';
  const runtime = await createSemanticRuntime({ workspaceRoot: app, projects: [{ projectKey, rootDir: app }] });
  try {
    const first = runtime.buildProfile({ projectKey });
    expect(first.value).toMatchObject({
      status: 'aot', diagnostics: [], providerImport: { filePath: shared }, source: { filePath: config },
      options: { compilationMode: 'compatible' },
    });
    identify('@local/aurelia-lookalike');
    expect(semanticRuntimeAnalysisReceiptFor(first)?.isCurrent()).toBe(false);
    expect(runtime.buildProfile({ projectKey }).value.status).toBe('inactive');
    identify(preset);
    expect(runtime.buildProfile({ projectKey }).value).toEqual(first.value);
  } finally { runtime.retireWorkspaceIncarnation(); rmSync(root, { force: true, recursive: true }); }
}, 30_000);

test('authored paths remain authoritative even when the real packages are linked', async () => {
  const { root, app, paths, write } = fixture(false);
  write(path.join(app, 'replace.ts'), 'export function aureliaAot() { return [{ name:"different" }]; }');
  write(path.join(app, 'local-provider.ts'), 'export class SemanticAotArtifactProvider {}');
  const projectKey = 'desk';
  async function inspect() {
    const runtime = await createSemanticRuntime({ workspaceRoot: app, projects: [{ projectKey, rootDir: app }] });
    try { return runtime.buildProfile({ projectKey }).value; }
    finally { runtime.retireWorkspaceIncarnation(); }
  }
  try {
    paths({ [preset]: ['./replace.ts'] });
    expect(await inspect()).toMatchObject({ status: 'inactive' });
    paths({ [provider]: ['./local-provider.ts'] });
    expect(await inspect()).toMatchObject({ status: 'aot', diagnostics: [{ code: 'AOT_PROVIDER_UNRESOLVED' }] });
    paths({});
    expect(await inspect()).toMatchObject({ status: 'aot', diagnostics: [] });
  } finally { rmSync(root, { force: true, recursive: true }); }
}, 30_000);
