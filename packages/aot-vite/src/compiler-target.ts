import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AotBuildRequest } from './contracts.js';
import { AotViteError } from './aot-vite-error.js';

const compilerPackages = new Set([
  'aurelia', '@aurelia/kernel', '@aurelia/expression-parser', '@aurelia/template-compiler',
  '@aurelia/runtime', '@aurelia/runtime-html', '@aurelia/vite-plugin', '@aurelia/plugin-conventions',
]);

// index.ts imports the ESM plugin. Its CJS sibling can have a different
// node_modules ancestor. Use the same package for validation and style pairing.
function pluginImporter(): string {
  try {
    return fileURLToPath(import.meta.resolve('@aurelia/vite-plugin'));
  } catch (error) {
    // Vite's module runner need not implement import.meta.resolve. The supported
    // package ships paired entries; never use the require branch as the importer.
    const cjs = createRequire(import.meta.url).resolve('@aurelia/vite-plugin');
    const esm = resolve(dirname(cjs), '../esm/index.mjs');
    if (!/[/\\]dist[/\\]cjs[/\\]index\.cjs$/u.test(cjs) || !existsSync(esm)) throw error;
    return esm;
  }
}

const plugin = pluginImporter();
export const conventionsEntry = createRequire(plugin).resolve('@aurelia/plugin-conventions');

/**
 * Inspect the entries that actually won Vite resolution, including nested dependencies and aliases.
 * No range, lockfile, workspace-wide require.resolve, or digest can choose a published lowering.
 * Both qualified laboratory graphs report RC.2; only the caller can identify an unpublished preview.
 */
export function checkCompilerPackages(ids: Iterable<string>, target: AotBuildRequest['compilerTarget']): void {
  const instances = new Map<string, string>();
  // Build tools don't occur in the client graph. Follow the adapter's own dependency, then the
  // plugin's dependency; an application can have a completely different top-level installation.
  for (const id of [plugin, conventionsEntry, ...ids]) {
    if (!isAbsolute(id) || !/[/\\]dist[/\\](?:esm|cjs)[/\\]index(?:\.dev)?\.[cm]js$/u.test(id)) continue;
    const manifest = resolve(dirname(id), '../../package.json');
    if (!existsSync(manifest)) continue;
    const { name, version } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string; version?: string };
    if (!name || !compilerPackages.has(name)) continue;
    if (version !== '2.0.0-rc.2') {
      throw new AotViteError('AOT_VITE_UNSUPPORTED_BUILD',
        `Resolved ${name}@${version ?? 'unknown'} at ${id}. AOT target '${target ?? 'rc2'}' has only been verified with the 2.0.0-rc.2 package line. Install a matching set or use the official JIT plugin.`, manifest);
    }
    const previous = instances.get(name);
    if (previous != null && previous !== id) {
      throw new AotViteError('AOT_VITE_UNSUPPORTED_BUILD',
        `AOT requires one ${name} instance. Vite resolved both ${previous} and ${id}; align the app and nested package resolutions.`, manifest);
    }
    instances.set(name, id);
  }
}
