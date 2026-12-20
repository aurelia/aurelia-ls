import path from 'node:path';
import type { McpServer, PromptCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod/v4';
import { oneLine } from './router-migration.js';

// registerPrompt takes a raw shape and constructs a stripping object.
// Install the strict object on the public prompt registration before
// serving requests: by callback time a misspelled exclusion is gone.
export function registerScopedPrompt<Shape extends z.ZodRawShape>(
  server: McpServer, name: string,
  config: { title: string; description: string; argsSchema: Shape },
  callback: PromptCallback<Shape>,
) {
  const prompt = server.registerPrompt(name, config, callback);
  prompt.argsSchema = z.strictObject(config.argsSchema);
}

export const workspaceRoot = z.string().refine(value => path.isAbsolute(value), 'Expected an absolute workspaceRoot.')
  .describe('Absolute path to the saved workspace.');

// MCP prompt arguments are strings; tool arguments are typed. Never silently
// drop a supplied exclusion or split a path at a comma.
export const nonemptyPath = z.string().refine(value => value.trim().length > 0, 'Expected a nonempty path.');
const paths = z.string().transform((text, ctx) => {
  try {
    return z.array(nonemptyPath).parse(JSON.parse(text));
  } catch {
    ctx.addIssue({ code: 'custom', message: 'Expected a JSON array of nonempty paths.' });
    return z.NEVER;
  }
}).optional();

export const scopeFields = {
  projectKey: z.string().min(1).optional().describe('A project key returned for this workspace. Omit if unknown.'),
  projectRootHints: paths.describe('Additional discovery roots as a JSON array of paths, e.g. ["apps/shop"].'),
  excludedWorkspaceRoots: paths.describe('Excluded subtrees as a JSON array of paths, e.g. ["archive"].'),
};

export function request(lines: string[]) {
  return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text: lines.map(oneLine).join('\n') } }] };
}
