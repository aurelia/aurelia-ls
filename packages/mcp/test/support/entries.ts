import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Use the very same pair for both menus. An installed override must
// never silently compare one archived tool to another from the checkout.
const serverPath = process.env.AURELIA_MCP_REVIEW_SERVER;
const cliPath = process.env.AURELIA_MCP_REVIEW_CLI;
export const server = serverPath ?? (cliPath == null
  ? fileURLToPath(new URL('../../out/server.js', import.meta.url))
  : path.join(path.dirname(cliPath), 'au-mcp.js'));
export const cli = cliPath ?? (serverPath == null
  ? fileURLToPath(new URL('../../out/query.js', import.meta.url))
  : path.join(path.dirname(serverPath), 'au-query.js'));
