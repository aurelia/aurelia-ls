import { writeSync } from 'node:fs';
import ts from 'typescript';

// Executables import this before semantic-runtime initializes its TypeScript
// constants. Some package managers warn about an incompatible peer but still
// install it. Check the actual API, not an app manifest or an alias's version.
if (typeof ts.createProgram !== 'function') {
  writeSync(2, 'Aurelia MCP requires the TypeScript compiler API (>=5.9 <7). '
    + 'For a TypeScript 7 app, install this tool with TypeScript 6 in a separate tools directory. '
    + 'Keep workspaceRoot pointed at the app.\n');
  process.exit(1);
}
