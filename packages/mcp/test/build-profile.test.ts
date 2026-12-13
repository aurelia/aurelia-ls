import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import type {
  SemanticAppOverviewResult,
  SemanticBuildProfile,
  SemanticRuntimeAnswer,
  SemanticRuntimeAppQueryBatchResult,
  SemanticRuntimeSummary,
} from '@aurelia-ls/semantic-runtime';

const server = process.env.AURELIA_MCP_REVIEW_SERVER ?? fileURLToPath(new URL('../out/server.js', import.meta.url));
const imports = `import { defineConfig } from 'vite';
import official from '@aurelia/vite-plugin';
import { aureliaAot as preset } from '@aurelia-ls/aot-vite';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
`;
const strict = "preset({ provider: new SemanticAotArtifactProvider(), compilationMode: 'strict' })";
const split = imports + `export default defineConfig(({ command }) => ({
  plugins: command === 'serve' ? [official()] : ${strict},
}));`;
const jit = imports + 'export default { plugins: [official()] };';

test('stdio reads the selected Vite command and saved revisions without executing configuration', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'aurelia-mcp-vite-'));
  const client = new Client({ name: 'build-profile', version: '1' });
  const config = path.join(workspaceRoot, 'first/vite.config.mjs');
  const sentinel = path.join(workspaceRoot, 'unexpected-execution');
  const projectTool = 'aurelia_project_configurations';
  const invoke = async (name: string, args: Record<string, unknown>) =>
    await client.callTool({ name, arguments: { workspaceRoot, ...args } }) as CallToolResult;
  async function ask<T>(name: string, args: Record<string, unknown>) {
    const reply = await invoke(name, args);
    const text = reply.content.map(item => item.type === 'text' ? item.text : '').join('\n');
    expect(reply.isError, text).not.toBe(true);
    const answer = reply.structuredContent!.value as SemanticRuntimeAnswer<T>;
    expect(answer.result, text).toBe('answered');
    return { answer, text };
  }
  const read = (projectKey: string, view: 'build' | 'serve' = 'build') =>
    ask<SemanticBuildProfile>(projectTool, { projectKey, view });

  try {
    for (const name of ['first', 'second']) {
      const root = path.join(workspaceRoot, name);
      mkdirSync(root);
      writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name, type: 'module', dependencies: { '@aurelia/runtime-html': '2.0.0-rc.2' } }));
      writeFileSync(path.join(root, 'vite.config.mjs'), name === 'first' ? split : jit);
    }
    const app = path.dirname(config);
    const dependencies = fileURLToPath(new URL('../../semantic-runtime/node_modules/@aurelia/', import.meta.url)).replaceAll('\\', '/');
    writeFileSync(path.join(app, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
      target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', types: [], skipLibCheck: true,
      paths: { '@aurelia/*': [dependencies + '*/dist/types/index.d.ts'] },
    } }));
    writeFileSync(path.join(app, 'main.ts'), `import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
@customElement({ name: 'profile-app', template: '<p>Hello</p>' }) export class App {}
new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: workspaceRoot }));
    const listed = await client.listTools();
    expect(listed.tools.find(t => t.name === projectTool)?.description).toContain('build/serve');
    const { answer: workspace, text: map } = await ask<SemanticRuntimeSummary>('aurelia_workspace_overview', { projectPage: { size: 10 } });
    for (const { projectKey, rootDir } of workspace.value.projects) {
      expect(map).toContain(JSON.stringify({ projectKey, rootDir }));
    }
    const key = (name: string) => workspace.value.projects.find(p => path.resolve(p.rootDir) === path.join(workspaceRoot, name))!.projectKey;
    const projectKey = key('first');
    const second = key('second');
    const before = await read(projectKey);
    expect(before.answer.value).toMatchObject({
      projectKey, command: 'build', status: 'aot', providerModule: '@aurelia-ls/aot-vite', diagnostics: [],
      options: { compilationMode: 'strict', compilerTarget: 'rc2', runtimeConfiguration: 'preserve' },
    });
    const selection = before.answer.value.source!;
    expect(split.slice(selection.start, selection.end)).toBe(strict);
    const provider = before.answer.value.providerImport!;
    expect(split.slice(provider.start, provider.end)).toContain('aureliaAot');
    expect(path.resolve(before.answer.value.configPath!)).toBe(config);
    expect(before.text).toContain(before.answer.value.summary);
    expect((await read(projectKey, 'serve')).answer.value).toMatchObject({ command: 'serve', status: 'jit' });
    const neighbor = (await read(second)).answer.value;
    expect(neighbor).toMatchObject({ projectKey: second, status: 'jit', providerModule: '@aurelia/vite-plugin' });
    const overview = await ask<SemanticAppOverviewResult>('aurelia_app_overview', { projectKey, appRetention: 'retain-app' });
    expect(overview.answer.value.buildProfile).toEqual(before.answer.value);
    expect(overview.text).toContain(before.answer.value.summary);

    const conflict = imports + `export default { plugins: [official(), ${strict}] };`;
    writeFileSync(config, conflict);
    const changed = await read(projectKey);
    expect(changed.answer.value.status).toBe('conflict');
    expect(changed.answer.analysisBasis?.revision).not.toBe(before.answer.analysisBasis?.revision);
    const diagnostic = changed.answer.value.diagnostics.find(d => d.code === 'AOT_PROVIDER_CONFLICT')!;
    expect(path.resolve(diagnostic.source!.filePath)).toBe(config);
    expect(conflict.slice(diagnostic.source!.start, diagnostic.source!.end)).toMatch(/official|preset/);
    expect(changed.text).toContain(diagnostic.code);
    const batch = await ask<SemanticRuntimeAppQueryBatchResult>('aurelia_app_query_batch', {
      projectKey, queries: [{ kind: 'app-overview' }],
    });
    expect((batch.answer.value.rows[0]!.answer.value as SemanticAppOverviewResult).buildProfile).toEqual(changed.answer.value);
    expect(batch.text).toContain(diagnostic.code);

    const hybrid = imports + 'export default { plugins: ' + strict.replace("compilationMode: 'strict'",
      "compilationMode: 'hybrid', runtimeTemplates: ['src/panel.html'], runtimeConfiguration: 'require-replaceable'") + ' };';
    writeFileSync(config, hybrid);
    const invalid = await read(projectKey);
    expect(invalid.answer.value).toMatchObject({
      status: 'aot', options: { compilationMode: 'hybrid', runtimeTemplates: ['src/panel.html'], runtimeTemplateCount: 1 },
    });
    const issue = invalid.answer.value.diagnostics.find(d => d.code === 'AOT_HYBRID_CONFIGURATION')!;
    expect(hybrid.slice(issue.source!.start, issue.source!.end)).toContain('require-replaceable');
    expect(invalid.text).toContain(issue.code);
    expect(invalid.text).toContain('preserve');
    writeFileSync(config, hybrid.replace('require-replaceable', 'preserve'));
    expect((await read(projectKey)).answer.value).toMatchObject({
      status: 'aot', options: { compilationMode: 'hybrid', runtimeConfiguration: 'preserve' }, diagnostics: [],
    });
    writeFileSync(config, imports + `const unused = ${strict}; export default { plugins: [] };`);
    expect((await read(projectKey)).answer.value).toMatchObject({ status: 'inactive', providerModule: null });
    writeFileSync(config, imports + 'import plugins from "opaque-plugin-list"; export default { plugins };');
    const unresolved = (await read(projectKey)).answer.value;
    expect(unresolved.status).toBe('unknown');
    expect(unresolved.options).toBeNull();
    expect(unresolved.diagnostics.length).toBeGreaterThan(0);
    const inert = `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(sentinel)}, 'ran'); export default { plugins: [] };`;
    writeFileSync(config, inert);
    await read(projectKey);
    expect(existsSync(sentinel)).toBe(false);
    expect(readFileSync(config, 'utf8')).toBe(inert);
    writeFileSync(config, split);
    const repaired = await read(projectKey);
    expect(repaired.answer.value).toEqual(before.answer.value);
    expect((await read(second)).answer.value).toEqual(neighbor);
    const single = await ask<SemanticAppOverviewResult>('aurelia_app_query', { projectKey, queryKind: 'app-overview' });
    expect(single.answer.value.buildProfile).toEqual(before.answer.value);
    for (const args of [
      { view: 'serve' }, { projectKey, view: 'build', sourceFilePaths: [] },
      { projectKey, view: 'serve', page: { size: 1 } }, { projectKey, view: 'build', configPath: config },
      { projectKey: 'not-a-project', view: 'build' },
    ]) expect((await invoke(projectTool, args)).isError).toBe(true);
    expect((await ask(projectTool, { projectKey })).answer.value).toMatchObject({ rows: [] });
  } finally {
    await client.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 120_000);
