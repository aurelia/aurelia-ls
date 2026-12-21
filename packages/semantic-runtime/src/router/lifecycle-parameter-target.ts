import ts from 'typescript';

import type { AureliaAppWorldProjectEmission as App } from '../configuration/app-world-project-pass.js';
import { hasStaticModifier, unwrapExpression } from '../evaluation/ts-syntax.js';
import { imperativeOwner, imperativeSource, navigationProgram } from './imperative-owners.js';
import { readString } from './imperative-values.js';
import { navigationMutation, receiverSymbol, receiverWrites } from './imperative-writes.js';
import { hookImplementation } from './lifecycle-hook.js';
import { hookArguments } from './lifecycle-parameter-syntax.js';
import { routeConfigContextsByComponentDefinition } from './route-topology-index.js';
import type { SemanticRouterMigrationSource as Source } from '../api/router-migration.js';
import type { IdentityHandle } from '../kernel/handles.js';

/** The component hook and the actual operand it reads. Neither is evidence the callback will run. */
export interface HookRead {
  readonly hook: 'canLoad' | 'loading';
  readonly channel: 'params' | 'next.params';
  readonly ownerIdentity: IdentityHandle;
  readonly owner: string | null;
  readonly ownership: 'direct' | 'inherited';
  readonly source: Source;
  readonly method: Source;
  readonly keys: readonly string[];
  readonly reason: string | null;
}

export interface HookTarget {
  readonly read: HookRead;
  readonly reads: readonly HookRead[];
  readonly source: Source;
  readonly selection: Source;
  readonly key: string | null;
  readonly partial?: string;
}

interface HookIndex {
  readonly reads: HookRead[];
  readonly selections: Map<string, Map<number, HookTarget>>;
}

const byApp = new WeakMap<App, HookIndex>();

/** ComponentAgent invokes instance hooks only on routed children. A global or component-local hook
 * object receives the VM before the parameters; never classify one by its method spelling alone. */
function indexFor(app: App): HookIndex {
  const prior = byApp.get(app);
  if (prior) return prior;
  const index: HookIndex = { reads: [], selections: new Map() };
  const placements = routeConfigContextsByComponentDefinition(app.routeContexts);
  const { classes, sources } = navigationProgram(app);
  const admitted = new Set(sources);
  let writes: ReturnType<typeof receiverWrites> | undefined;
  for (const component of classes) {
    const owner = imperativeOwner(app, component);
    const ownerIdentity = owner.ownerIdentity;
    if (!ownerIdentity || !placements.get(ownerIdentity)?.some(row => row.depth > 0 && row.appRoot != null)) continue;
    const types = app.typeSystem.forSourceFile(component.getSourceFile().fileName);
    const chain = types.readClassPrototypeChain(component);
    for (const hook of ['canLoad', 'loading'] as const) {
      const implementation = hookImplementation(chain, hook);
      const fn = implementation?.fn;
      if (!implementation || !fn?.body || fn.asteriskToken) continue;
      const member = implementation.member;
      const sourceFile = member.getSourceFile();
      const checker = app.typeSystem.forSourceFile(sourceFile.fileName);
      const file = checker.readProgramSourceFileByHostPath(sourceFile.fileName);
      if (!file || !admitted.has(file)) continue;
      const active = checker.readProgramNode(fn);
      const site = checker.readProgramNode(member);
      if (!active || !site) continue;
      const slots = hookArguments(site, active, {
        declaration: name => receiverSymbol(app, checker, name)?.valueDeclaration,
        key: node => readString(app, node),
        mutation: (call, write) => navigationMutation(app, checker, call, write),
      });
      if (!slots.length) continue;
      // The one direct constructor assignment can establish a callback. It cannot rule out
      // a later assignment, including through a key alias or Object.assign on that instance.
      const declaration = ts.isBinaryExpression(site)
        ? receiverSymbol(app, checker, unwrapExpression(site.left))?.valueDeclaration : site;
      const write = declaration && (writes ??= receiverWrites(app, admitted)).get(declaration);
      const replacement = write && (!ts.isBinaryExpression(site) || write.repeated);
      const computed = chain.some(type => type.members.some(candidate => {
        if (!candidate.name || !ts.isComputedPropertyName(candidate.name)
          || ts.isStringLiteralLike(candidate.name.expression) || hasStaticModifier(candidate)) return false;
        const key = readString(app, candidate.name.expression);
        return key == null || key === hook;
      }));
      const problem = replacement || computed ? 'The component can replace this hook. Verify the callback in use.'
        : ts.canHaveDecorators(site) && ts.getDecorators(site)?.length
          ? 'Check whether the decorator replaces this lifecycle method.' : null;
      for (const slot of slots) {
        const method = imperativeSource(slot.operand);
        const read: HookRead = {
          hook, channel: slot.channel, ownerIdentity, owner: owner.ownerName,
          ownership: ts.findAncestor(member, ts.isClassLike) === component ? 'direct' : 'inherited',
          source: method, method, keys: [...slot.keys], reason: problem ?? slot.problem,
        };
        index.reads.push(read);
        for (const use of slot.uses) {
          const selection = imperativeSource(use.node);
          let targets = index.selections.get(selection.filePath);
          if (!targets) index.selections.set(selection.filePath, targets = new Map<number, HookTarget>());
          const existing = targets.get(selection.start);
          const reads = existing ? [...existing.reads, read] : [read];
          targets.set(selection.start, { read: reads[0]!, reads, selection, source: selection, key: use.key });
        }
      }
    }
  }
  byApp.set(app, index);
  return index;
}

export function hookReads(app: App): readonly HookRead[] {
  return indexFor(app).reads;
}

export function hookTargetAt(app: App, at: { filePath: string; offset: number }): HookTarget | null {
  const targets = indexFor(app).selections.get(at.filePath);
  if (targets) {
    for (const target of targets.values()) {
      if (target.selection.start <= at.offset && at.offset < target.selection.end) return target;
    }
  }
  return null;
}
