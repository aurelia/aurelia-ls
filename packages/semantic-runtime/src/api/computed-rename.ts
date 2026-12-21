import ts from 'typescript';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { resolveValueAlias } from '../evaluation/import-bindings.js';
import { hasStaticModifier, readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import { ExpressionParser } from '../expression/expression-parser.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { ComputedObservationDependencyMode } from '../observation/computed-observation.js';
import { computedGetterObservation } from '../observation/computed-observation-recognition.js';
import { notificationDecorator } from '../observation/notification-decorator.js';
import { untrustedObservationImport } from '../observation/rc-observation-authority.js';
import { readTrackableMethodDependency } from '../observation/trackable-method-dependency-recognition.js';
import { checkerLocalSymbol } from '../type-system/checker-node-helpers.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import {
  dependencyKeyValues, memberDependencyOwner, visitDependencyExpression, visitDependencySelector, type DependencyOccurrence,
} from './dependency-occurrence.js';
import { sourceReferenceForProjectTsNode, sourceReferenceForProjectTypeScriptSpan, type SemanticSourceReference } from './source-reference.js';

type Owner = ts.ClassLikeDeclarationBase;
type Member = ts.GetAccessorDeclaration | ts.MethodDeclaration;
interface Key {
  readonly text: string;
  readonly source: SemanticSourceReference;
  /** A direct, unescaped literal can locate individual expression tokens. */
  readonly contentStart?: number;
}
interface Site {
  readonly checker: ts.TypeChecker;
  readonly member: Member;
  readonly receivers: readonly ts.Type[];
  readonly keys: Key[];
  readonly selectors: ts.FunctionLikeDeclaration[];
  readonly unknown: SemanticSourceReference[];
  readonly open: boolean;
}

// Analyze the decorator once per app interpretation, not once per declaration
// in a rename. This cannot be shared across checker or compiler replacements.
const sitesByEmission = new WeakMap<AureliaAppWorldProjectEmission, readonly Site[]>();

/** One inherited decorator can execute on multiple concrete receivers. */
function computedSites(emission: AureliaAppWorldProjectEmission): readonly Site[] {
  const cached = sitesByEmission.get(emission);
  if (cached) return cached;
  const owners = new Map<Owner, Set<Owner>>();
  function visit(node: ts.Node) {
    if (ts.isClassLike(node)) {
      for (const base of emission.typeSystem.readClassPrototypeChain(node)) {
        const receivers = owners.get(base);
        if (receivers) receivers.add(node);
        else owners.set(base, new Set([base, node]));
      }
    }
    ts.forEachChild(node, visit);
  }
  for (const file of emission.typeSystem.readProjectEditableProgramSourceFiles()) {
    if (!file.isDeclarationFile) visit(file);
  }
  const sites: Site[] = [];
  for (const [owner, instances] of owners) {
    for (const member of owner.members) {
      if ((!ts.isGetAccessorDeclaration(member) && !ts.isMethodDeclaration(member)) || hasStaticModifier(member)) continue;
      const decorators = ts.getDecorators(member);
      if (!decorators?.length) continue;
      const site = computedSite(emission, member, instances, decorators);
      if (site) sites.push(site);
    }
  }
  sitesByEmission.set(emission, sites);
  return sites;
}

function initializer(expression: ts.Expression, checker: ts.TypeChecker): ts.Expression | undefined {
  const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
  if (!ts.isIdentifier(name)) return;
  const local = checkerLocalSymbol(checker, name);
  const target = resolveValueAlias(checker, local)?.valueDeclaration;
  if (target && (ts.isVariableDeclaration(target) || ts.isPropertyDeclaration(target) || ts.isPropertyAssignment(target))) {
    return target.initializer;
  }
}

function computedSite(
  emission: AureliaAppWorldProjectEmission, member: Member, instances: ReadonlySet<Owner>, decorators: readonly ts.Decorator[],
): Site | undefined {
  const { project, typeSystem } = emission;
  const file = member.getSourceFile();
  const program = typeSystem.forSourceFile(file.fileName);
  const checker = program.checker;
  const framework = emission.preTemplate.framework;
  // Standard decorators apply in reverse order. A second wrapper is
  // evidence to review, not authority to replace another invocation's literal.
  for (const decorator of decorators) {
    const expression = unwrapExpression(decorator.expression);
    const shared = !ts.isCallExpression(expression);
    const factory = shared ? initializer(expression, checker) : expression;
    const call = factory && unwrapExpression(factory);
    if (!call || !ts.isCallExpression(call)) continue;
    const kind = notificationDecorator(program, call.expression);
    if (kind !== 'computed' && kind !== 'astTrack' && kind !== 'wrapped-computed' && kind !== 'wrapped-astTrack') continue;
    if (!call.arguments.length) return;
    const config = { call, decoratorName: 'computed', directDecorator: false };
    const dependency = ts.isMethodDeclaration(member) && readTrackableMethodDependency(member, checker)
      || computedGetterObservation(config, checker, framework).dependency;
    const unresolved = dependency === 'unverified-provider' || dependency.dependencyMode === ComputedObservationDependencyMode.Open;
    const site: Site = {
      member, checker, receivers: [...instances].map(instance => checker.getTypeAtLocation(instance)),
      keys: [], selectors: [], unknown: [],
      open: unresolved || shared || decorators.length > 1 || kind.startsWith('wrapped-')
        || untrustedObservationImport(call.expression, checker, framework)
        || project.compilerOptions.optionsForFile(file.fileName).experimentalDecorators === true,
    };
    if (unresolved || shared) {
      for (const argument of call.arguments) collectPossibleInputs(emission, site, argument, shared ? expression : undefined);
    } else {
      site.selectors.push(...dependency.dependencyFunctions);
      for (const { key, start, end } of dependency.dependencyKeyReads) {
        if (start == null || end == null) {
          site.unknown.push(sourceReferenceForProjectTsNode(project, call));
          continue;
        }
        site.keys.push({
          text: key, source: sourceReferenceForProjectTypeScriptSpan(project, file.fileName, start, end),
          contentStart: file.text.slice(start + 1, end - 1) === key ? start + 1 : undefined,
        });
      }
    }
    return site;
  }
}

/** Open options still carry evidence. A dynamic sibling cannot erase a
 * nested path. Never edit a const, spread or shared decorator by inference. */
function collectPossibleInputs(
  emission: AureliaAppWorldProjectEmission, site: Site, expression: ts.Expression, use?: ts.Expression,
  seen = new Set<ts.Node>(),
): void {
  const node = unwrapExpression(expression);
  if (seen.has(node)) return;
  seen.add(node);
  const next = (value: ts.Expression, origin = use) => collectPossibleInputs(emission, site, value, origin, seen);
  const source = sourceReferenceForProjectTsNode(emission.project, use ?? node);
  if (ts.isObjectLiteralExpression(node)) {
    for (const item of node.properties) {
      if (ts.isSpreadAssignment(item)) next(item.expression);
      else if (ts.isPropertyAssignment(item) && readPropertyName(item.name) === 'deps') next(item.initializer);
      else if (ts.isShorthandPropertyAssignment(item) && item.name.text === 'deps') next(item.name);
      else if (ts.isComputedPropertyName(item.name)) site.unknown.push(source);
    }
  } else if (ts.isArrayLiteralExpression(node)) {
    for (const item of node.elements) next(item);
  } else if (ts.isSpreadElement(node)) next(node.expression);
  else if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) site.selectors.push(node);
  else {
    const keys = dependencyKeyValues(node, site.checker);
    if (keys.length) {
      for (const text of keys) {
        site.keys.push({ text, source, contentStart: !use && ts.isStringLiteralLike(node)
          && node.getText().slice(1, -1) === text ? node.getStart() + 1 : undefined });
      }
    } else {
      const value = initializer(node, site.checker);
      if (value) next(value, use ?? node);
      else site.unknown.push(source);
    }
  }
}

export function computedRename(
  emission: AureliaAppWorldProjectEmission, target: SemanticSourceReference,
  family: TypeSystemRelatedMemberFamily | null | undefined, oldName: string, newName: string | null,
): readonly DependencyOccurrence[] {
  const owns = memberDependencyOwner(emission, target, family, oldName);
  const rows: DependencyOccurrence[] = [];
  const { project } = emission;
  for (const { member, checker, receivers, keys, selectors, unknown, open } of computedSites(emission)) {
    const matches = (type: ts.Type) => owns(type, checker);
    const file = member.getSourceFile();
    const evidence = new Map<number, DependencyOccurrence[]>();
    const uncertain = (reason: string, source: SemanticSourceReference) =>
      rows.push({ state: 'uncertain', kind: 'computed', source, reason });
    for (const receiver of receivers) {
      const root = matches(receiver);
      const involved = root === 'selected' || root === 'ambiguous';
      for (const { text, source: literal, contentStart } of keys) {
        visitDependencyExpression(checker, receiver, member, text, matches, (match, property, from, to, unsafe) => {
          if (property !== oldName && property !== newName) {
            rows.push({ kind: 'computed', state: 'receiver', source: literal });
            return;
          }
          if (contentStart == null || text.slice(from, to) !== property) {
            uncertain('Verify the indirect or escaped key. Write the property explicitly at the dependency site before retrying.', literal);
            return;
          }
          const start = contentStart + from;
          const source = sourceReferenceForProjectTypeScriptSpan(project, file.fileName, start, contentStart + to);
          if (open || unsafe || match !== 'selected') {
            uncertain(unsafe ?? 'Verify the computed decorator, its complete dependency list and the property selected on every receiver.', source);
            return;
          }
          if (property !== oldName) {
            rows.push({ state: 'capture', kind: 'computed', source });
            return;
          }
          if (newName != null) {
            const parsed = new ExpressionParser().parse(newName, 'IsProperty');
            if (parsed.kind !== ExpressionParseResultKind.ExpressionSuccess || parsed.ast.$kind !== 'AccessScope'
              || parsed.ast.name.name !== newName) {
              uncertain('Choose a name that will still read a property in the dependency expression.', source);
              return;
            }
          }
          const sites = evidence.get(start) ?? [];
          sites.push({ state: 'exact', kind: 'computed', source });
          evidence.set(start, sites);
        }, message => uncertain(message, literal), root);
      }
      if (involved) for (const source of unknown) uncertain('Check the computed options and name each dependency explicitly before retrying.', source);
      for (const fn of selectors) {
        visitDependencySelector(checker, fn, matches, involved, family, oldName, newName,
          node => uncertain('Give the computed selector an explicit receiver type and a direct property read.',
            sourceReferenceForProjectTsNode(project, node)),
          node => rows.push({ state: 'receiver', kind: 'computed', source: sourceReferenceForProjectTsNode(project, node) }));
      }
    }
    for (const sites of evidence.values()) {
      const first = sites[0]!;
      rows.push(sites.length === receivers.length ? first : {
        ...first, state: 'uncertain', reason: 'One inherited dependency can read different members on different receivers.',
      });
    }
  }
  return rows;
}
