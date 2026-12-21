import ts from 'typescript';

import type { SemanticRouterMigrationSource as Source } from '../api/router-migration.js';
import type { AureliaAppWorldProjectEmission as App } from '../configuration/app-world-project-pass.js';
import { TypeScriptAccessMode, typescriptAccessModeForExpression, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { IdentityHandle } from '../kernel/handles.js';
import type { KernelStore } from '../kernel/store.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import { hasLexicalComponentThis } from './imperative-context.js';
import { createImperativeOwnerReader, imperativeOwner, imperativeSource, navigationProgram } from './imperative-owners.js';
import { createImperativeReceiverReader, prematureFieldRead } from './imperative-receivers.js';
import type { ImperativeReceiver } from './imperative-types.js';
import { readString } from './imperative-values.js';
import { receiverSymbol, receiverWrites } from './imperative-writes.js';
import { navigationSource } from './migration-context.js';
import type { RouteContextParameterReadModel as Read } from './model.js';
import { parameterCandidates, parameterMethod } from './parameter-syntax.js';

export interface ParameterTarget {
  readonly read: Read;
  /** A shared base can publish several concrete owners of one expression. Never pick one by name. */
  readonly reads: readonly Read[];
  readonly source: Source;
  readonly selection: Source;
  readonly key: string | null;
  /** Ordinary fields between a consumer and its call; a template may have supplied another value. */
  readonly storageMembers?: readonly string[];
  /** One or more routed owners do not keep this member on the path from the call to the use. */
  readonly partial?: string;
}

interface ReaderEvidence {
  readonly receiver: ImperativeReceiver | null;
  readonly problem: string | null;
}

interface ParameterStorage {
  readonly reads: readonly Read[];
  readonly storageMembers: readonly string[];
  readonly partial?: string;
}

interface ReaderIndex {
  readonly storageFor: (field: ts.PropertyDeclaration) => ParameterStorage | null;
  readonly evidence: Map<Read, ReaderEvidence>;
  readonly targets: Map<string, ParameterTarget[]>;
  readonly keys: Map<Read, Set<string>>;
}

const byEmission = new WeakMap<App, ReaderIndex>();

function receiverProblem(
  receiver: ImperativeReceiver | null, admitted: boolean, options?: string,
): string | null {
  if (!receiver) return 'Check which route context supplies this parameter read.';
  if (receiver.reason) return receiver.reason;
  if (receiver.contract || receiver.context) return 'The supplied context may not be the context of this routed component.';
  if (!admitted) return 'The route context cannot be tied to the declaring component here.';
  return options ?? null;
}

/** Join the published operation, its configured checker and exact use sites once per app generation.
 * No expression is executed and a type argument is never itself a consumption of a key. */
function readerIndex(app: App): ReaderIndex {
  const prior = byEmission.get(app);
  if (prior) return prior;
  const evidence = new Map<Read, ReaderEvidence>();
  const targets = new Map<string, ParameterTarget[]>();
  const keys = new Map<Read, Set<string>>();
  const declared = app.routeContextParameterReads.readRouteContextParameterReads();
  if (!declared.length) return { evidence, targets, keys, storageFor: () => null };
  const storage = new Map<ts.PropertyDeclaration, ParameterStorage | null>();
  const calls = new Map<ts.CallExpression, ParameterTarget>();
  const index = { evidence, targets, keys, storageFor };
  const program = navigationProgram(app);
  const owners = createImperativeOwnerReader(app, program.classes);
  const admitted = new Set(program.sources);
  const writes = receiverWrites(app, admitted);
  const service = createImperativeReceiverReader(app, undefined, program.sources, writes);
  const identity = (row: Read) => row.component?.resolvedIdentityHandle ?? row.component?.identityHandle;
  const instances = new Map(program.classes.map(node => [imperativeOwner(app, node).ownerIdentity, node]));
  const chains = new Map<Read, readonly ts.ClassLikeDeclarationBase[]>();
  const chainFor = (read: Read) => {
    let chain = chains.get(read);
    if (chain) return chain;
    const key = identity(read);
    const node = key && instances.get(key);
    if (!node) return [];
    chain = app.typeSystem.forSourceFile(node.getSourceFile().fileName).readClassPrototypeChain(node);
    chains.set(read, chain);
    return chain;
  };
  // A script access and an HTML backing field consult the very same chain. An inherited
  // declaration can be in a different admitted file and mapped back through its configured checker.
  function origin(node: ts.Node, receiver: ts.Expression, storage?: ts.PropertyDeclaration) {
    let value = unwrapExpression(receiver);
    const seen = new Set<ts.Node>();
    const storageMembers: string[] = [];
    const fields: ts.PropertyDeclaration[] = storage ? [storage] : [];
    if (storage) {
      if (!ts.isIdentifier(storage.name) && !ts.isStringLiteralLike(storage.name)) return;
      storageMembers.push(storage.name.text);
    }
    while (!ts.isCallExpression(value)) {
      if (seen.has(value)) return;
      seen.add(value);
      if (!ts.isIdentifier(value)) {
        if (!ts.isPropertyAccessExpression(value) && !ts.isElementAccessExpression(value)) return;
        if (value.expression.kind !== ts.SyntaxKind.ThisKeyword || !hasLexicalComponentThis(value)) return;
      }
      const file = value.getSourceFile();
      const types = app.typeSystem.forSourceFile(file.fileName);
      const site = receiverSymbol(app, types, value)?.valueDeclaration;
      if (!site || !storage && site.getSourceFile() !== file) return;
      const declaration = site.getSourceFile() === file ? site
        : app.typeSystem.forSourceFile(site.getSourceFile().fileName).readProgramDeclaration(site);
      if (!declaration || !admitted.has(declaration.getSourceFile())) return;
      if (ts.isVariableDeclaration(declaration)) {
        if (!(declaration.parent.flags & ts.NodeFlags.Const) || !ts.isIdentifier(declaration.name) || writes.has(declaration)) return;
      } else if (ts.isPropertyDeclaration(declaration)) {
        if (prematureFieldRead(value, declaration)) return;
        fields.push(declaration);
        if (ts.isIdentifier(declaration.name) || ts.isStringLiteralLike(declaration.name)) storageMembers.push(declaration.name.text);
      } else return;
      if (!declaration.initializer) return;
      value = unwrapExpression(declaration.initializer);
    }
    const target = calls.get(value);
    if (!target) return;
    const consumers = storage ? null : owners(node);
    const reads = target.reads.filter(row => {
      if (consumers && identity(row) && !consumers.some(owner => owner.ownerIdentity === identity(row))) return false;
      return fields.every(field => {
        const write = writes.get(field);
        const chain = chainFor(row);
        if (write && (write.repeated || !write.constructorOwner || !chain.length || chain.includes(write.constructorOwner))) return false;
        if (!chain.length || ts.isPrivateIdentifier(field.name)) return true;
        const instance = chain[0]!;
        const owner = app.typeSystem.forSourceFile(instance.getSourceFile().fileName);
        const type = owner.readProgramTypeAtLocation(instance);
        const name = field.name;
        if (!type || !ts.isIdentifier(name) && !ts.isStringLiteralLike(name)) return false;
        const actual = checkerPropertySymbol(owner.checker, type, name.text)?.valueDeclaration;
        return !!actual && app.typeSystem.forSourceFile(field.getSourceFile().fileName).readProgramDeclaration(actual) === field;
      });
    });
    if (reads.length) return { reads, storageMembers, target };
  }

  // A template can be the only consumer of an alias. Resolve just the selected declaration and
  // memoize positive and negative proofs in this app; never enumerate all possible VM fields.
  function storageFor(field: ts.PropertyDeclaration): ParameterStorage | null {
    if (storage.has(field)) return storage.get(field) ?? null;
    const result = field.initializer && admitted.has(field.getSourceFile()) ? origin(field, field.initializer, field) : null;
    const entry = result ? { reads: result.reads, storageMembers: result.storageMembers } : null;
    storage.set(field, entry);
    return entry;
  }

  const declarations = new Map<string, Map<number, Read[]>>();
  for (const read of declared) {
    if (!read.call) continue;
    const { filePath, start } = read.call;
    let file = declarations.get(filePath);
    if (!file) declarations.set(filePath, file = new Map<number, Read[]>());
    const rows = file.get(start);
    if (rows) rows.push(read);
    else file.set(start, [read]);
  }
  for (const [filePath, rows] of declarations) {
    const types = app.typeSystem.forSourceFile(filePath);
    const file = types.readProjectEditableProgramSourceFileByHostPath(filePath);
    if (!file || !admitted.has(file)) continue;
    const sites: ParameterTarget[] = [];
    targets.set(filePath, sites);

    // Only the call matched by the materializer, never a structurally compatible local method.
    parameterCandidates(file, (node, token, receiver) => {
      if (ts.isCallExpression(node)) {
        const method = parameterMethod(node);
        const source = imperativeSource(node);
        const reads = rows.get(source.start)?.filter(row => row.call?.end === source.end) ?? [];
        const read = reads[0];
        if (!read || !method) return;
        const serviceRead = service(method.expression);
        const resolved = serviceRead?.receiver === 'IRouteContext' ? serviceRead : null;
        const admitted = owners(node);
        const field = ts.findAncestor(node, ts.isPropertyDeclaration);
        for (const row of reads) {
          const owner = admitted.find(candidate => candidate.ownerIdentity && candidate.ownerIdentity === identity(row));
          // A base field initializer still runs in super(), before a derived field of the same name.
          // A caller which reads storage later needs a second check against the concrete instance.
          const initializer = !!field && ts.isPropertyDeclaration(field) && !!field.initializer
            && unwrapExpression(field.initializer) === node && chainFor(row).includes(field.parent);
          const problem = receiverProblem(resolved, initializer || !!owner && !owner.receiverOverride, row.runtimeOptionsProblem);
          evidence.set(row, { receiver: resolved, problem });
        }
        const target = { read, reads, source, selection: imperativeSource(token), key: null };
        calls.set(node, target);
        sites.push(target);
        return;
      }
      if (!receiver || !ts.isBindingElement(node) && typescriptAccessModeForExpression(node) !== TypeScriptAccessMode.Read) return;
      const result = origin(node, receiver);
      if (!result) return;
      const { reads, storageMembers, target } = result;
      const read = reads[0]!;
      const key = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isBindingElement(node) && (ts.isIdentifier(token) || ts.isStringLiteralLike(token)) ? token.text
        : readString(app, token);
      if (key == null) return;
      const selection = imperativeSource(token);
      const source = ts.isBindingElement(node) ? selection : imperativeSource(node);
      const partial = reads.length < target.reads.length
        ? 'This use may read a different field on another routed component. Check its declaration and assignments.' : undefined;
      sites.push({ read, reads, source, selection, key, storageMembers, partial });
      for (const row of reads) {
        const known = keys.get(row);
        if (known) known.add(key);
        else keys.set(row, new Set([key]));
      }
    });
  }
  byEmission.set(app, index);
  return index;
}

/** Resolve one checker-proved template backing declaration, even when no script reads it. */
export function parameterStorageReads(app: App, field: ts.PropertyDeclaration, owner: IdentityHandle): ParameterStorage | null {
  const types = app.typeSystem.forSourceFile(field.getSourceFile().fileName);
  const declaration = types.readProgramDeclaration(field);
  if (!declaration || declaration.getSourceFile().text !== field.getSourceFile().text) return null;
  const entry = readerIndex(app).storageFor(declaration);
  if (!entry) return null;
  const reads = entry.reads.filter(row => (row.component?.resolvedIdentityHandle ?? row.component?.identityHandle) === owner);
  return reads.length ? { ...entry, reads } : null;
}

export function parameterReadReceiver(app: App, read: Read): ImperativeReceiver | null {
  return readerIndex(app).evidence.get(read)?.receiver ?? null;
}

/** Requested keys in source, not a claim that a particular execution read them or found a value. */
export function parameterReadKeys(app: App, read: Read): readonly string[] {
  return [...readerIndex(app).keys.get(read) ?? []];
}

export function parameterReadProblem(app: App, read: Read): string | null {
  const row = readerIndex(app).evidence.get(read);
  return row ? row.problem : 'The parameter read is not in this active source program.';
}

export function parameterTargetAt(store: KernelStore, app: App, at: { filePath: string; offset: number }): ParameterTarget | null {
  const target = readerIndex(app).targets.get(at.filePath)?.find(({ selection }) =>
    selection.start <= at.offset && at.offset < selection.end);
  if (!target) return null;
  const source = navigationSource(store, app, target.read.sourceAddressHandle);
  const call = target.read.call;
  return source && call && source.filePath === call.filePath && source.start === call.start && source.end === call.end
    ? target : null;
}
