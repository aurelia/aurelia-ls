import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { AURELIA_MCP_SERVER_INSTRUCTIONS } from './orientation.js';
import { registerAureliaSemanticRuntimePrompts } from './prompts.js';
import { registerAureliaSemanticRuntimeResources } from './resources.js';
import { AureliaMcpSemanticRuntimeAdapter } from './runtime-adapter.js';
import { SemanticRuntimeSessionRegistry } from './session-registry.js';
import { AURELIA_TASK_INSTRUCTIONS, registerAureliaTaskOrientation } from './task-orientation.js';
import { aureliaTaskOperations } from './tasks/index.js';
import { AURELIA_MCP_SERVER_NAME, AURELIA_MCP_SERVER_VERSION } from './tool-contracts.js';
import { aureliaToolOperations } from './tools.js';

export type AureliaMcpSurface = 'tasks' | 'expert';

/** Select once per connection or CLI process. A failed operation must never
 * retry against a different schema or change the meaning of a continuation. */
export function createAureliaToolSession(surface: AureliaMcpSurface = 'tasks') {
  const registry = new SemanticRuntimeSessionRegistry();
  const operations = surface === 'expert'
    ? aureliaToolOperations(new AureliaMcpSemanticRuntimeAdapter(registry))
    : aureliaTaskOperations(registry);
  return { operations, dispose: () => registry.disposeAll() };
}

/** The tool menu, instructions, prompts and resources are one contract. */
export function createAureliaMcpServer(surface: AureliaMcpSurface = 'tasks') {
  const { operations, dispose } = createAureliaToolSession(surface);
  const server = new McpServer({
    name: AURELIA_MCP_SERVER_NAME,
    version: AURELIA_MCP_SERVER_VERSION,
  }, {
    instructions: surface === 'expert' ? AURELIA_MCP_SERVER_INSTRUCTIONS : AURELIA_TASK_INSTRUCTIONS,
  });
  if (surface === 'expert') {
    registerAureliaSemanticRuntimePrompts(server);
    registerAureliaSemanticRuntimeResources(server);
  } else {
    registerAureliaTaskOrientation(server);
  }
  for (const operation of operations) operation.register(server);
  return { server, dispose };
}
