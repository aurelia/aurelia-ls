import { hash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Rolldown } from 'vite';
import type { AotBuildRequest } from './contracts.js';
import { AotViteError } from './aot-vite-error.js';

const compilerPackages = new Set([
  'aurelia', '@aurelia/kernel', '@aurelia/expression-parser', '@aurelia/template-compiler',
  '@aurelia/runtime', '@aurelia/runtime-html', '@aurelia/vite-plugin', '@aurelia/plugin-conventions',
]);

// Negative evidence only. These are the freeze-5ca34bb1f0 JS entries that differ
// from BOTH qualified graphs (SHA-256 base64url; CJS, CJS dev, ESM dev, ESM).
// The umbrella, parser, kernel and tooling all share entries with at least one
// of them. The adapter ships independently of the semantic provider.
const frozenEntries = new Map<string, readonly string[]>([
  ['@aurelia/runtime', [
    '4vx710EiYh69w3qDfLQZxIE0VmFIyKdtn3YHyE4Bid8',
    'I2FsuGfSSSTv9cBCPUjiMQsJwrUySR0T1A4l438lLMA',
    'Q4689NYxh28LHVpi5aiA0Fu3lRP1KbAHD0KubQyqckg',
    'HIX5HI578NkHj-txVb_ErvDrtVMJv03XjUhi1YkR36U',
  ]],
  ['@aurelia/runtime-html', [
    'HiqnxpKzcwmrPZxf2kQnwVvdET94y0-fb-JEHCUVNlY',
    'PmcF5tZb4Y4DIUivL5b66DwNFyRyrsJnKQx9Nn1v4cQ',
    'alqEcF19oWKvSlD1bE4sprpdI7NHn_ZoVOWfDTd0M_w',
    'S1Dmc_SUAeiyKgjaXK2Cd38rGAFgvphdOi5laVje8cU',
  ]],
  ['@aurelia/template-compiler', [
    'kmSpd7ZiL3QlsmiuhVSUlP77b3OmYlIbgh-jFpmqh74',
    'cSDPd8Y6zMmo8_UpbKeedMFbnmYgzbkQwLAEOZ2ad7Q',
    '8M493XLkYMhxxUidyIMZgggC4Zm8pBZ7gnx7j7iiodc',
    'y6Z0lw40ZFN0yT0DoclM7Y6YR94RbmDm87ImkIlFnJ8',
  ]],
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

interface ModuleOwner {
  readonly name: string;
  readonly manifest?: string;
}

interface Delivery {
  readonly bundle: Rolldown.OutputBundle;
  read(id: string): Pick<Rolldown.ModuleInfo, 'code' | 'exports'> | null;
  resourceSource(id: string): string | undefined;
}

/**
 * Version admission follows resolved compiler inputs. Instance checks concern code
 * retained together in a browser entry, not every file the build visited.
 * No range, lockfile, workspace-wide require.resolve, or digest can choose a published lowering.
 * Both qualified laboratory graphs report RC.2; only the caller can identify an unpublished preview.
 */
export function checkCompilerPackages(
  ids: Iterable<string>, target: AotBuildRequest['compilerTarget'], delivery?: Delivery,
): void {
  const manifests = new Map<string, ModuleOwner | null>();
  const entries = new Map<string, ModuleOwner>();
  for (const id of [plugin, conventionsEntry, ...ids]) {
    if (!isAbsolute(id)) continue;
    // Normalize only for package discovery. Vite can evaluate two spellings
    // of one physical file separately, so the instance key must remain id.
    const file = normalize(id.replace(/[?#].*$/u, ''));
    const candidate = process.platform === 'win32' ? file.toLowerCase() : file;
    if (!/[/\\]dist[/\\](?:esm|cjs)[/\\]index(?:\.dev)?\.[cm]js$/u.test(candidate)) continue;
    // A Vite asset proxy can emit the entire source as a string without
    // instantiating any of its exports. A query alone is not such evidence.
    if (delivery && /[?&](?:raw|url|worker|sharedworker)(?:[=&#]|$)/u.test(id)) {
      const exports = delivery.read(id)?.exports;
      if (exports?.length === 1 && exports[0] === 'default') continue;
    }
    const manifest = resolve(dirname(file), '../../package.json');
    let entry = manifests.get(manifest);
    if (entry === undefined) {
      const { name, version } = existsSync(manifest)
        ? JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string; version?: string }
        : {};
      const compiler = name != null && compilerPackages.has(name);
      if (compiler && version !== '2.0.0-rc.2') {
        throw new AotViteError('AOT_VITE_UNSUPPORTED_BUILD',
          `Resolved ${name}@${version ?? 'unknown'} at ${id}. AOT target '${target ?? 'rc2'}' has only been verified with the 2.0.0-rc.2 package line. Install a matching set or use the official JIT plugin.`, manifest);
      }
      // Router DI keys require one implementation, not a compiler-version pin.
      entry = compiler || name === '@aurelia/router' ? { name, manifest } : null;
      manifests.set(manifest, entry);
    }
    if (!entry || id === plugin || id === conventionsEntry) continue;
    const frozen = frozenEntries.get(entry.name);
    if (frozen) {
      // A single manifest can serve different implementations. Use the actual
      // module supplied to Vite, or the resolved file for server preflight.
      const code = delivery?.read(id)?.code ?? (existsSync(file) ? readFileSync(file) : null);
      if (code != null && frozen.includes(hash('sha256', code, 'base64url'))) {
        throw new AotViteError('AOT_VITE_UNSUPPORTED_BUILD',
          `Resolved ${entry.name} at ${id} matches freeze-5ca34bb1f0, not AOT target '${target ?? 'rc2'}'. `
            + 'Install the matching compiler and runtime packages or use the official JIT plugin.', file);
      }
    }
    entries.set(id, entry);
  }
  if (!delivery) return checkInstances(entries.keys(), entries);
  checkDelivery(entries, delivery);
}

function checkDelivery(entries: Map<string, ModuleOwner>, delivery: Delivery): void {
  const chunks = Object.values(delivery.bundle).filter(chunk => chunk.type === 'chunk');
  const retained = new Map<string, string[]>();
  const physical = new Set<string>();
  const unclaimed = new Set<string>();
  for (const chunk of chunks) {
    const modules: string[] = [];
    for (const [id, mod] of Object.entries(chunk.modules)) {
      if (!mod.renderedLength) continue;
      if (entries.has(id)) physical.add(id);
      else {
        const source = isAbsolute(id) && delivery.resourceSource(id);
        if (source) entries.set(id, { name: source });
        else unclaimed.add(id);
      }
      modules.push(id);
    }
    retained.set(chunk.fileName, modules);
  }

  // Plugins can return virtual code even for absolute IDs. Compare transformed
  // source once per retained ID; tree-shaking can differ between exact copies.
  if (unclaimed.size && physical.size) {
    const sources = new Map<string, ModuleOwner>();
    for (const id of physical) {
      const code = delivery.read(id)?.code;
      if (code) sources.set(code, entries.get(id)!);
    }
    for (const id of unclaimed) {
      const code = delivery.read(id)?.code;
      const entry = code && sources.get(code);
      if (entry) entries.set(id, entry);
    }
  }

  // The common case needs no per-entry walk, even with many shared chunks.
  if (new Set(Array.from(entries.values(), entry => entry.name)).size === entries.size) return;

  // Each HTML/library entry has its own execution graph. Lazy imports join
  // that same graph; shared chunks and cycles must not count twice.
  for (const root of chunks) {
    if (!root.isEntry) continue;
    const reachable = new Set([root.fileName]);
    for (const name of reachable) {
      const chunk = delivery.bundle[name];
      if (chunk?.type !== 'chunk') continue;
      for (const file of chunk.imports) reachable.add(file);
      for (const file of chunk.dynamicImports) reachable.add(file);
    }
    checkInstances(Array.from(reachable).flatMap(name => retained.get(name) ?? []), entries);
  }
}

function checkInstances(ids: Iterable<string>, entries: ReadonlyMap<string, ModuleOwner>): void {
  const instances = new Map<string, string>();
  for (const id of ids) {
    const entry = entries.get(id);
    if (!entry) continue;
    const previous = instances.get(entry.name);
    if (previous != null && previous !== id) {
      const pair = `${JSON.stringify(previous)} and ${JSON.stringify(id)}`;
      if (!entry.manifest) {
        throw new AotViteError('AOT_VITE_SOURCE_AUTHORITY',
          `One compiled package resource was retained as two modules: ${pair}. Resolve both imports to the same module ID.`, entry.name);
      }
      throw new AotViteError('AOT_VITE_UNSUPPORTED_BUILD',
        `AOT requires one ${entry.name} instance per entry. Vite retained both ${pair}; align the app and nested package resolutions.`, entry.manifest);
    }
    instances.set(entry.name, id);
  }
}
