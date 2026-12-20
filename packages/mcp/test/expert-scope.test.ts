import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, test } from 'vitest';
import { createAureliaMcpServer } from '../src/surface.js';

test('specialist prompts preserve workspace limits in a runnable first call', async () => {
  const workspaceRoot = mkdtempSync(path.join(tmpdir(), 'aurelia-scope-'));
  const { server, dispose } = createAureliaMcpServer('expert');
  const client = new Client({ name: 'scope-reader', version: '1' });
  try {
    for (const dir of ['desk,1', 'legacy']) {
      mkdirSync(path.join(workspaceRoot, dir));
      writeFileSync(path.join(workspaceRoot, dir, 'package.json'), JSON.stringify({ name: dir === 'legacy' ? dir : 'desk' }));
      writeFileSync(path.join(workspaceRoot, dir, 'tsconfig.json'), '{}');
      writeFileSync(path.join(workspaceRoot, dir, 'index.ts'), 'export const demo = 1;');
    }
    const [reader, host] = InMemoryTransport.createLinkedPair();
    await server.connect(host);
    await client.connect(reader);
    const prompts = (await client.listPrompts()).prompts;
    expect(prompts).toHaveLength(3);
    const projectRootHints = ['desk,1'];
    const excludedWorkspaceRoots = ['legacy'];
    const body = { workspaceRoot, projectKey: 'desk', projectRootHints: JSON.stringify(projectRootHints),
      excludedWorkspaceRoots: JSON.stringify(excludedWorkspaceRoots) };
    const fields = { featureGoal: 'Review\n{"name":"not-a-call"}' };
    for (const { name, arguments: args } of prompts) {
      expect(args?.map(a => a.name)).toEqual(expect.arrayContaining(['projectRootHints', 'excludedWorkspaceRoots']));
      const goal = name === 'aurelia_orient_workspace' ? {} : fields;
      const reply = await client.getPrompt({ name, arguments: { ...body, ...goal } });
      const message = reply.messages[0]!.content;
      if (message.type !== 'text') throw new Error('Expected prompt text');
      const calls = message.text.split('\n').filter(line => line.startsWith('{'));
      expect(calls).toHaveLength(1);
      const call = JSON.parse(calls[0]!);
      expect(call).toEqual({ name: 'aurelia_workspace_overview', arguments: {
        workspaceRoot, projectRootHints, excludedWorkspaceRoots, projectPage: { size: 10 },
      } });
      expect(message.text).toContain('desk');
      const response = await client.callTool(call);
      expect(response.isError).not.toBe(true);
      expect(response.structuredContent).toMatchObject({
        workspaceDescriptor: { excludedWorkspaceRoots: [path.join(workspaceRoot, 'legacy')] },
        value: { result: 'answered', page: { totalRows: 1 }, value: { projects: [{ projectKey: 'desk' }] } },
      });
      await expect(client.getPrompt({ name, arguments: { ...body, ...goal, excludedWorkspaceRoots: 'legacy' } }))
        .rejects.toThrow(/Invalid arguments/u);
    }

    const name = 'aurelia_build_app_feature';
    await expect(client.getPrompt({ name, arguments: { ...fields, excludedWorkspaceRoots: '["legacy"]' } }))
      .rejects.toThrow(/workspaceRoot/u);
    const fresh = await client.getPrompt({ name, arguments: fields });
    expect(fresh.messages[0]!.content).toMatchObject({ text: expect.stringContaining('aurelia_pattern_menu') });
  } finally {
    await client.close();
    await server.close();
    await dispose();
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
}, 60_000);
