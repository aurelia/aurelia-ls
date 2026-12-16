#!/usr/bin/env node
import './check-compiler-api.js';
import { serve } from './serve.js';
import { createAureliaMcpServer } from './surface.js';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--expert')) {
  process.stderr.write('Usage: au-mcp [--expert] (stdio). Omit --expert for the Aurelia task tools.\n');
  process.exitCode = 1;
} else {
  const { server, dispose } = createAureliaMcpServer(args[0] === '--expert' ? 'expert' : 'tasks');
  await serve(server, dispose);
}
