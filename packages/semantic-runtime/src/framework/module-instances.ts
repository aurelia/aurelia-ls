import ts from 'typescript';

import { viteLookup, type ViteRemap } from '../resources/vite-resolution.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath as canonical } from '../type-system/source-file-path.js';
import type { SemanticFrameworkPackage as Edge } from './versions.js';

interface ModuleGraph {
  readonly packages: readonly Edge[];
  readonly children: ReadonlyMap<Edge, readonly Edge[]>;
  readonly logicalEntries: ReadonlyMap<Edge, string>;
  readonly linkedImporters: ReadonlyMap<string, readonly string[]>;
  readonly typeSystem: TypeSystemProject;
  readonly physical: (file: string) => string;
}

/** A facade can re-export both keys, and two references to it can reach
 * different implementations. Keep the actual requesting import. */
export function interfaceRequest(provider: Edge, service: string): string {
  return JSON.stringify([canonical(provider.importer), provider.specifier, service]);
}

function addId<Key>(map: Map<Key, Set<string>>, key: Key, id: string) {
  const ids = map.get(key) ?? new Set<string>();
  map.set(key, ids);
  const known = ids.has(id);
  ids.add(id);
  return !known;
}

function distinct(left: ReadonlySet<string>, right: ReadonlySet<string>) {
  return left.size !== 1 || right.size !== 1 || !right.has(left.values().next().value!);
}

/**
 * A package's release/bytes do not say which file a command looks up.
 * A single file, in turn, can be instantiated under several module IDs.
 * Carry that ID as the next importer's address, comparing instances only
 * within one command and one admitted application at a time.
 */
function commandInstances(
  graph: ModuleGraph, active: ReadonlySet<Edge>, splits: Set<string>, policy?: ViteRemap, preserve = false,
) {
  const { children, physical, logicalEntries } = graph;
  const changed = new Set<Edge>();
  const possible = new Set<Edge>();
  const modules = new Map<Edge, Set<string>>();
  const registrations = new Map<string, Set<string>>();
  const requests = new Map<string, Map<Edge, Set<string>>>();
  const lookups = new Map<string, ReturnType<typeof viteLookup>>();
  if (policy) for (const edge of graph.packages) {
    if (edge.kind === 'type' || edge.role === 'tooling') continue;
    if (!lookups.has(edge.specifier)) lookups.set(edge.specifier, viteLookup(policy, edge.specifier));
    const alias = lookups.get(edge.specifier)!.alias;
    if (alias === 'redirect') changed.add(edge);
    if (alias === 'possible') possible.add(edge);
  }

  function visit(owner: TypeSystemProject, row: Edge, importer: string, parent?: Edge): void {
    const lookup = lookups.get(row.specifier);
    if (lookup?.alias === 'redirect') return;
    if (!row.runtimeFile) {
      if (lookup?.roots[0]) changed.add(row);
      return;
    }
    for (const root of lookup?.roots ?? [undefined]) {
      let entry = row.runtimeFile;
      let logical = logicalEntries.get(row);
      let sameFile = true;
      if (root || canonical(importer) !== canonical(row.importer)) {
        const mode = row.mode === 'require' ? ts.ModuleKind.CommonJS : ts.ModuleKind.ESNext;
        const candidate = owner.readImplementationPackageEdge(importer, row.specifier, mode, root);
        if (!candidate.runtimeFile) {
          changed.add(row);
          continue;
        }
        entry = candidate.runtimeFile;
        logical = candidate.logicalRuntimeFile ?? undefined;
        sameFile = canonical(physical(entry)) === canonical(physical(row.runtimeFile));
        if (!sameFile) changed.add(row);
      }
      const next = !policy ? entry : preserve ? logical ?? entry : physical(entry);
      const id = canonical(next);
      if (row.status === 'resolved' && !row.tsRemap && !lookup?.alias) {
        if (parent?.role === 'compiler' && parent.name === '@aurelia/runtime-html' && parent.status === 'resolved') {
          addId(registrations, row.specifier, id);
        }
        if (row.role === 'other' && (row.name === '@aurelia/template-compiler' || row.name === '@aurelia/expression-parser')
          && (!parent || parent.name === 'aurelia')) {
          const providers = requests.get(row.name) ?? new Map<Edge, Set<string>>();
          addId(providers, parent ?? row, id);
          requests.set(row.name, providers);
        }
      }
      // A replacement may have the same version but different dependencies.
      // Never follow the old file's graph on behalf of that replacement.
      if (!addId(modules, row, id) || !sameFile) continue;
      for (const child of children.get(row) ?? []) {
        if (active.has(row) || child.role !== 'compiler') visit(owner, child, next, row);
      }
    }
  }

  for (const row of graph.packages) {
    if (row.kind !== 'value' || row.role === 'tooling') continue;
    // An unselected facade can still supply an explicitly imported key,
    // never this application's rendering implementation.
    if (!active.has(row) && row.name !== 'aurelia') continue;
    const owner = graph.typeSystem.forSourceFile(row.importer);
    const linked = policy && graph.linkedImporters.get(canonical(row.importer));
    if (linked) for (const file of linked) visit(owner, row, preserve ? file : physical(file));
    else visit(owner, row, row.importer);
  }

  for (const [service, providers] of requests) {
    const registered = registrations.get(service);
    if (!registered || registered.size !== 1) continue;
    for (const [provider, ids] of providers) {
      if (distinct(ids, registered)) splits.add(interfaceRequest(provider, service));
    }
  }
  // An observer queue split invalidates the batch provider, not the
  // renderer or an unrelated compiler rule.
  const runtime = registrations.get('@aurelia/runtime');
  if (runtime && preserve) {
    const files = new Set([...runtime].map(file => canonical(physical(file))));
    for (const [row, ids] of modules) {
      if (row.role !== 'compiler' && row.name === '@aurelia/runtime' && row.runtimeFile
        && files.has(canonical(physical(row.runtimeFile))) && distinct(ids, runtime)) changed.add(row);
    }
  }
  return { command: policy?.command ?? 'both', changed, possible };
}

type Command = ViteRemap['command'];
function combine(left: Command | undefined, right: Command): Command {
  return left && left !== right ? 'both' : right;
}

/** Reuse the same edge across the project and app roots when the readings
 * agree. Only transport contradictory evidence, not loader addresses. */
export function frameworkModuleProjection(graph: ModuleGraph, policies: readonly ViteRemap[]) {
  const projected = new Map<Edge, Edge[]>();
  return (rows: readonly Edge[], selected = rows) => {
    const active = new Set(selected);
    const splits = new Set<string>();
    const commands = policies.flatMap(policy =>
      (policy.preserveSymlinks == null ? [false, true] : [policy.preserveSymlinks]).map(preserve =>
        commandInstances(graph, active, splits, policy, preserve)));
    if (!commands.length) {
      commandInstances(graph, active, splits);
      return { packages: rows, splits };
    }
    const packages = rows.map(edge => {
      let viteRemap: Command | undefined;
      let viteAliasRisk: Command | undefined;
      for (const { command, changed, possible } of commands) {
        if (changed.has(edge)) viteRemap = combine(viteRemap, command);
        else if (possible.has(edge)) viteAliasRisk = combine(viteAliasRisk, command);
      }
      if (!viteRemap && !viteAliasRisk) return edge;
      const variants = projected.get(edge) ?? [];
      const known = variants.find(row => row.viteRemap === viteRemap && row.viteAliasRisk === viteAliasRisk);
      if (known) return known;
      const result = Object.freeze({ ...edge, ...(viteRemap ? { viteRemap } : {}), ...(viteAliasRisk ? { viteAliasRisk } : {}) });
      variants.push(result);
      projected.set(edge, variants);
      return result;
    });
    return { packages, splits };
  };
}
