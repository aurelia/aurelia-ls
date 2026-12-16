import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { SemanticBuildProfile, SemanticRuntimeAnswer } from '@aurelia-ls/semantic-runtime';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import { server } from './support/entries.js';

test('framework reads saved Vite commands, not installed packages, app diagnostics or execution', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'aurelia-task-build-'));
  const client = new Client({ name: 'task-build', version: '1' });
  const filePath = 'one/vite.config.mjs';
  const config = path.join(workspaceRoot, filePath);
  const sentinel = path.join(workspaceRoot, 'unexpected-execution');
  const imports = `import { defineConfig } from 'vite';
import jit from '@aurelia/vite-plugin';
import { aureliaAot as preset } from '@aurelia-ls/aot-vite';
import { SemanticAotArtifactProvider } from '@aurelia-ls/aot';
`;
  const strict = 'preset({provider: new SemanticAotArtifactProvider()})';
  const split = imports + `export default defineConfig(({command}) => ({
    plugins: command === 'build' ? ${strict} : [jit()]
  }));`;
  const ask = (args: object) => client.callTool({
    name: 'aurelia_framework', arguments: { workspaceRoot, ...args },
  }) as Promise<CallToolResult>;
  async function read(view: 'build' | 'serve', selector: object = { filePath }) {
    const reply = await ask({ view, ...selector });
    const text = reply.content.flatMap(item => item.type === 'text' ? item.text : []).join('\n');
    expect(reply.isError, text).not.toBe(true);
    const answer = reply.structuredContent!.value as SemanticRuntimeAnswer<SemanticBuildProfile>;
    expect(answer.value.command, text).toBe(view);
    expect(text).toContain(answer.value.summary);
    return { text, profile: answer.value, revision: answer.analysisBasis!.revision };
  }
  try {
    // Neither same-named root needs a bootstrap or installed plugin to inspect its config.
    for (const dir of ['one', 'two']) {
      const root = path.join(workspaceRoot, dir);
      mkdirSync(root);
      writeFileSync(path.join(root, 'package.json'), JSON.stringify({
        name: 'desk', type: 'module', dependencies: { aurelia: '2.0.0-rc.2' },
      }));
      writeFileSync(path.join(root, 'vite.config.mjs'), dir === 'one' ? split : imports + 'export default {plugins:[jit()]};');
    }
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server], cwd: workspaceRoot }));
    const before = await read('build');
    const { projectKey, source, providerImport } = before.profile;
    expect(before.profile).toMatchObject({
      configPath: config, status: 'aot', providerModule: '@aurelia-ls/aot-vite', diagnostics: [],
      options: { compilationMode: 'strict', compilerTarget: 'rc2', runtimeConfiguration: 'preserve' },
    });
    expect(split.slice(source!.start, source!.end)).toBe(strict);
    expect(split.slice(providerImport!.start, providerImport!.end)).toContain('aureliaAot');
    expect(before.text).toContain(`${filePath}@${source!.start}..${source!.end}`);
    expect(before.text).toContain('actual Vite run');
    const check = await client.callTool({ name: 'aurelia_check', arguments: { workspaceRoot, filePath } }) as CallToolResult;
    expect(check.content[0]).toMatchObject({ text: expect.stringContaining('view=build or serve') });
    const calls = (check.structuredContent!.value as SemanticRuntimeAnswer<Record<string, {
      name: string; arguments: Record<string, unknown>;
    }>>).value;
    for (const [view, status] of [['build', 'aot'], ['serve', 'jit']] as const) {
      const call = calls[view + 'Call']!;
      expect(call).toEqual({ name: 'aurelia_framework', arguments: { workspaceRoot, projectKey, view } });
      const answer = await client.callTool(call) as CallToolResult;
      expect(answer.structuredContent!.value).toMatchObject({ result: 'answered', value: { command: view, status } });
    }
    expect((await read('serve', { projectKey })).profile.status).toBe('jit');
    const peer = await read('build', { filePath: 'two/vite.config.mjs' });
    expect(peer.profile.projectKey).not.toBe(projectKey);
    expect(peer.profile.status).toBe('jit');
    const invalid = await ask({ view: 'build', page: { size: 0 } });
    expect(invalid.isError).toBe(true);
    expect(JSON.stringify(invalid.content)).toContain('Omit page');
    expect((await ask({ projectKey, view: 'preview' })).isError).toBe(true);

    const conflict = imports + `export default {plugins:[jit(), ${strict}]};`;
    writeFileSync(config, conflict);
    const changed = await read('build', { projectKey });
    expect(changed.revision).not.toBe(before.revision);
    expect(changed.profile.status).toBe('conflict');
    const at = changed.profile.diagnostics[0]!.source!;
    expect(conflict.slice(at.start, at.end)).toBe(strict);
    expect(changed.text).toContain(`[error AOT_PROVIDER_CONFLICT] ${filePath}@${at.start}..${at.end}`);

    const templates = Array.from({ length: 9 }, (_, i) => `src/${i}.html`);
    writeFileSync(config, imports + `export default {plugins:preset({provider:new SemanticAotArtifactProvider(),
      compilerTarget:'post-rc2-preview', compilationMode:'hybrid',
      runtimeTemplates:${JSON.stringify(templates)}, runtimeConfiguration:'require-replaceable'})};`);
    const invalidHybrid = await read('build');
    expect(invalidHybrid.profile).toMatchObject({
      status: 'aot', options: { runtimeTemplates: templates.slice(0, 8), runtimeTemplateCount: 9 },
    });
    expect(invalidHybrid.text).toContain('8 of 9');
    expect(invalidHybrid.text).toContain('post-rc2-preview');
    expect(invalidHybrid.text).toContain('AOT_HYBRID_CONFIGURATION');
    expect(invalidHybrid.text).toContain('preserve');

    writeFileSync(config, imports + 'import plugins from "opaque"; export default {plugins};');
    expect((await read('build')).profile).toMatchObject({ status: 'unknown', options: null });
    writeFileSync(config, `import {writeFileSync} from "node:fs";
      writeFileSync(${JSON.stringify(sentinel)}, "ran"); export default {plugins:[]};`);
    expect((await read('build')).profile.status).toBe('inactive');
    expect(existsSync(sentinel)).toBe(false);
    writeFileSync(config, split);
    expect((await read('build')).profile).toEqual(before.profile);
    expect((await read('build', { projectKey: peer.profile.projectKey })).profile).toEqual(peer.profile);
  } finally {
    await client.close();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 90_000);
