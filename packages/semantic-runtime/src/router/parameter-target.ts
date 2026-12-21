import ts from 'typescript';

import type { SemanticRouterMigrationSource as Source } from '../api/router-migration.js';
import type { AureliaAppWorldProjectEmission as App } from '../configuration/app-world-project-pass.js';
import { TypeScriptAccessMode, typescriptAccessModeForExpression, unwrapExpression } from '../evaluation/ts-syntax.js';
import type { KernelStore } from '../kernel/store.js';
import { hasLexicalComponentThis } from './imperative-context.js';
import { createImperativeOwnerReader, imperativeSource, navigationProgram } from './imperative-owners.js';
import { createImperativeReceiverReader } from './imperative-receivers.js';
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

interface ReaderIndex {
  readonly evidence: Map<Read, ReaderEvidence>;
  readonly targets: Map<string, ParameterTarget[]>;
}

const byEmission = new WeakMap<App, ReaderIndex>();

/** Join the published operation, its configured checker and exact use sites once per app generation.
 * No expression is executed and a type argument is never itself a consumption of a key. */
function readerIndex(app: App): ReaderIndex {
  const prior = byEmission.get(app);
  if (prior) return prior;
  const evidence = new Map<Read, ReaderEvidence>();
  const targets = new Map<string, ParameterTarget[]>();
  const index = { evidence, targets };
  const declared = app.routeContextParameterReads.readRouteContextParameterReads();
  if (!declared.length) return index;
  const program = navigationProgram(app);
  const owners = createImperativeOwnerReader(app, program.classes);
  const writes = receiverWrites(app, new Set(program.sources));
  const service = createImperativeReceiverReader(app, undefined, program.sources, writes);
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
    if (!file || !program.sources.includes(file)) continue;
    const sites: ParameterTarget[] = [];
    targets.set(filePath, sites);
    const calls = new Map<ts.CallExpression, ParameterTarget>();

    // Only the call matched by the materializer, never a structurally compatible local method.
    parameterCandidates(file, (node, token, receiver) => {
      if (ts.isCallExpression(node)) {
        const method = parameterMethod(node);
        const source = imperativeSource(node);
        const reads = rows.get(source.start)?.filter(row => row.call?.end === source.end) ?? [];
        const read = reads[0];
        if (!read || !method) return;
        const receiver = service(method.expression);
        const resolved = receiver?.receiver === 'IRouteContext' ? receiver : null;
        const admitted = owners(node);
        for (const row of reads) {
          const identity = row.component?.resolvedIdentityHandle ?? row.component?.identityHandle;
          const owner = identity && admitted.find(candidate => candidate.ownerIdentity === identity);
          const problem = !resolved ? 'Check which route context supplies this parameter read.'
            : resolved.reason ?? (resolved.contract || resolved.context
              ? 'The supplied context may not be the context of this routed component.'
              : !owner || owner.receiverOverride ? 'The route context cannot be tied to a single declaring component here.'
              : row.runtimeOptionsProblem ?? null);
          evidence.set(row, { receiver: resolved, problem });
        }
        const target = { read, reads, source, selection: imperativeSource(token), key: null };
        calls.set(node, target);
        sites.push(target);
        return;
      }
      if (!receiver || !ts.isBindingElement(node) && typescriptAccessModeForExpression(node) !== TypeScriptAccessMode.Read) return;
      let value = receiver;
      const seen = new Set<ts.Node>();
      const storageMembers: string[] = [];
      while (!ts.isCallExpression(value)) {
        if (seen.has(value)) return;
        seen.add(value);
        if (!ts.isIdentifier(value)) {
          if (!ts.isPropertyAccessExpression(value) && !ts.isElementAccessExpression(value)) return;
          if (value.expression.kind !== ts.SyntaxKind.ThisKeyword || !hasLexicalComponentThis(value)) return;
        }
        const declaration = receiverSymbol(app, types, value)?.valueDeclaration;
        if (!declaration || declaration.getSourceFile() !== file || writes.has(declaration)) return;
        if (ts.isVariableDeclaration(declaration)) {
          if (!(declaration.parent.flags & ts.NodeFlags.Const) || !ts.isIdentifier(declaration.name)) return;
        } else if (ts.isPropertyDeclaration(declaration)) {
          if (ts.isIdentifier(declaration.name) || ts.isStringLiteralLike(declaration.name)) storageMembers.push(declaration.name.text);
        } else return;
        if (!declaration.initializer) return;
        value = unwrapExpression(declaration.initializer);
      }
      const target = calls.get(value);
      if (!target) return;
      const key = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isBindingElement(node) && (ts.isIdentifier(token) || ts.isStringLiteralLike(token)) ? token.text
        : readString(app, token);
      if (key == null) return;
      const selection = imperativeSource(token);
      const source = ts.isBindingElement(node) ? selection : imperativeSource(node);
      sites.push({ ...target, source, selection, key, storageMembers });
    });
  }
  byEmission.set(app, index);
  return index;
}

export function parameterReadReceiver(app: App, read: Read): ImperativeReceiver | null {
  return readerIndex(app).evidence.get(read)?.receiver ?? null;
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
