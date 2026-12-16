import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

// Exercise the actual unflagged entry, not an in-process registry or a
// private launch path that could keep working while the default breaks.
export async function withTaskClient(verify) {
  const client = new Client({ name: 'aurelia-task-contract', version: '1' });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../out/server.js', import.meta.url))],
    }));
    const { tools } = await client.listTools();
    const names = new Set(tools.map(tool => tool.name));
    const call = async (request, { reject = false } = {}) => {
      if (!reject) assert(names.has(request.name), 'Unadvertised follow-up: ' + request.name);
      const reply = await client.callTool(request);
      const text = reply.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
      assert(text.length > 0, 'No readable result for ' + request.name);
      assert.equal(reply.isError === true, reject, request.name + ': ' + text.slice(0, 400));
      if (!reject) assert.equal(reply.structuredContent?.tool, request.name);
      return { text, data: reply.structuredContent?.value };
    };
    return await verify({ client, tools, names, call });
  } finally {
    await client.close();
  }
}
