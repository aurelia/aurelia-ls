#!/usr/bin/env node
import './check-compiler-api.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { serve } from './serve.js';
import { SemanticRuntimeSessionRegistry } from './session-registry.js';
import { aureliaTaskOperations } from './tasks/index.js';
import { AURELIA_MCP_SERVER_VERSION } from './tool-contracts.js';

const server = new McpServer({ name: 'au-tasks', version: AURELIA_MCP_SERVER_VERSION }, {
  instructions: 'Aurelia tools inspect saved sources without executing or editing the project. Use an absolute workspaceRoot for project tasks. Positions are zero-based UTF-16.',
});
const sessions = new SemanticRuntimeSessionRegistry();
for (const tool of aureliaTaskOperations(sessions)) tool.register(server);
await serve(server, () => sessions.disposeAll());
