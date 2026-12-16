import { writeSync } from 'node:fs';
import ts from 'typescript';

// Executables import this before semantic-runtime initializes its TypeScript
// constants. Some package managers warn about an incompatible peer but still
// install it. Check the actual API, not an app manifest or an alias's version.
export function supportsCompilerApi(api: { version?: unknown; createProgram?: unknown }): boolean {
  if (typeof api.createProgram !== 'function' || typeof api.version !== 'string') return false;
  // Match the shipped peer range >=5.9 <7. Prereleases are not in that
  // range; build metadata does not change a stable version's precedence.
  const parts = /^(5|6)\.(0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/iu.exec(api.version);
  return parts != null && (parts[1] === '6' || Number(parts[2]) >= 9);
}

if (!supportsCompilerApi(ts)) {
  const version = typeof ts.version === 'string' && /^[\da-z.+-]+$/iu.test(ts.version)
    ? `This process loaded TypeScript ${ts.version}. ` : '';
  writeSync(2, 'Aurelia MCP requires the TypeScript compiler API (>=5.9 <7). '
    + version + 'Check the compiler resolved by the server or CLI, not just the app. '
    + 'You can install this tool with TypeScript 6 in a separate tools directory. '
    + 'Keep workspaceRoot pointed at the app.\n');
  process.exit(1);
}
