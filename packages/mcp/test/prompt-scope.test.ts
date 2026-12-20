import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { CallToolRequest } from '@modelcontextprotocol/sdk/types.js';
import { expect, test } from 'vitest';
import { server } from './support/entries.js';

test.each([false, true])('stdio prompt scope survives prompts/get through the first call (expert=%s)', async expert => {
  const root = mkdtempSync(path.join(tmpdir(), 'aurelia-prompt-'));
  const client = new Client({ name: 'scope-reader', version: '1' });
  try {
    for (const name of ['current', 'archive']) {
      mkdirSync(path.join(root, name));
      writeFileSync(path.join(root, name, 'package.json'), JSON.stringify({ name }));
      writeFileSync(path.join(root, name, 'app.ts'), 'export class App {}');
    }
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server, ...(expert ? ['--expert'] : [])] }));
    const { prompts } = await client.listPrompts();
    expect(prompts).toHaveLength(expert ? 3 : 2);
    for (const { name, arguments: fields } of prompts) {
      const args: Record<string, string> = { workspaceRoot: root };
      if (fields?.some(f => f.name === 'featureGoal')) args.featureGoal = 'Find the app';
      if (name === 'aurelia_trace_feature') args.filePath = 'archive/app.ts';
      const prompt = (input: Record<string, string>) => client.getPrompt({ name, arguments: { ...args, ...input } });
      for (const field of ['excludedWorkspaceRoot', 'excludedWorkpaceRoots', 'projectRootHint', 'projectkey']) {
        await expect(prompt({ [field]: 'archive' }), name + ': ' + field).rejects.toThrow(/Invalid arguments|unknown|unrecognized/i);
      }
      await expect(prompt({ excludedWorkspaceRoots: 'archive' })).rejects.toThrow(/JSON array/);
      const { messages } = await prompt({ excludedWorkspaceRoots: '["archive"]', projectRootHints: '["current"]' });
      const content = messages[0]!.content;
      if (content.type !== 'text') throw new Error('Expected prompt text');
      const call: CallToolRequest['params'] = JSON.parse(content.text.split('\n').find(line => line.startsWith('{'))!);
      expect(call.arguments).toMatchObject({ workspaceRoot: root, excludedWorkspaceRoots: ['archive'], projectRootHints: ['current'] });
      if (name === 'aurelia_trace_feature' || name === 'aurelia_orient_workspace') {
        const response = await client.callTool(call);
        expect(response.isError).not.toBe(true);
        expect(response.structuredContent).toMatchObject({
          workspaceDescriptor: { excludedWorkspaceRoots: [path.join(root, 'archive')] },
          value: expert ? { value: { projects: [{ projectKey: 'current' }] } } : { selection: 'absent' },
        });
      }
    }
  } finally { await client.close(); rmSync(root, { recursive: true, force: true }); }
}, 90_000);
