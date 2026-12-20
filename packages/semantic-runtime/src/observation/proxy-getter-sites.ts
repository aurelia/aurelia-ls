import path from 'node:path';
import ts from 'typescript';

import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import { readEffectiveObjectProperty, unwrapExpression } from '../evaluation/ts-syntax.js';
import { implementationContradicted } from '../framework/service-provider.js';
import type { SemanticFrameworkObservation, SemanticFrameworkSelection } from '../framework/versions.js';
import { sourceFileAddressForAddress } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { isRuntimeArrayInstanceType } from '../type-system/checker-collection-types.js';
import { checkerPropertySymbol, checkerValueImportName } from '../type-system/checker-node-helpers.js';
import type { TypeSystemProject } from '../type-system/project.js';
import { canonicalTypeSystemPath, isDefaultLibrarySourceFile } from '../type-system/source-file-path.js';
import { observeRule } from './release-observation.js';
import { RuntimeObservedDependencyKind, type RuntimeObservedDependencyOccurrence } from './runtime-observed-dependency.js';

const recordKeys = new Set(['__raw__', 'constructor', '__proto__']);

function arrayArguments(method: string, args: readonly ts.Expression[]): [string, string] | null {
  if (args.some(ts.isSpreadElement)) return null;
  switch (method) {
    case 'indexOf':
    case 'lastIndexOf':
    case 'includes':
      return args.length > 1 ? ['ignores the search offset.', 'honors the search offset.'] : null;
    case 'flat':
      return args.length ? ['uses the default depth.', 'uses the supplied depth.'] : null;
    case 'find':
      return args.length > 1 && !ts.isArrowFunction(args[0]!)
        ? ['does not pass the receiver to the predicate.', 'passes the supplied receiver to the predicate.'] : null;
    case 'reduce':
    case 'reduceRight':
      return args.length === 1
        ? ['supplies an undefined initial value.', 'omits the initial value. An empty array now throws unless handled.'] : null;
    default: return null;
  }
}

type Member = ts.PropertyAccessExpression | ts.ElementAccessExpression;

function propertyName(node: Member): string | null {
  return ts.isPropertyAccessExpression(node) ? node.name.text
    : ts.isStringLiteralLike(node.argumentExpression) ? node.argumentExpression.text : null;
}

function memberSymbol(owner: TypeSystemProject, node: Member, name: string): ts.Symbol | null {
  const receiver = owner.readProgramTypeAtLocation(node.expression);
  return receiver && checkerPropertySymbol(owner.checker, receiver, name);
}

function fieldInitializer(node: ts.Expression, owner: TypeSystemProject): ts.Expression | null {
  const value = unwrapExpression(node);
  if (!ts.isPropertyAccessExpression(value) && !ts.isElementAccessExpression(value)) return null;
  const name = propertyName(value);
  if (!name) return null;
  const decl = memberSymbol(owner, value, name)?.valueDeclaration;
  return decl && ts.isPropertyDeclaration(decl) && decl.initializer ? unwrapExpression(decl.initializer) : null;
}

function objectCall(node: ts.Expression | null, method: string, owner: TypeSystemProject): node is ts.CallExpression {
  if (!node || !ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)
    || node.expression.name.text !== method) return false;
  const object = node.expression.expression;
  if (!ts.isIdentifier(object) || object.text !== 'Object') return false;
  const decl = owner.readProgramSymbolAtLocation(object)?.valueDeclaration;
  return !!decl && isDefaultLibrarySourceFile(canonicalTypeSystemPath(decl.getSourceFile().fileName));
}

const kernel = new Set(['aurelia', '@aurelia/kernel']);
const router = new Set(['@aurelia/router']);

// Recognize an input to proxy wrapping, not a particular value at every
// invocation. A declared Record, a method name or a direct template read is
// insufficient. Never evaluate an initializer to manufacture evidence.
function dictionarySource(
  initializer: ts.Expression, owner: TypeSystemProject, selection: SemanticFrameworkSelection,
): string | null {
  let init = initializer;
  if (objectCall(init, 'assign', owner)) {
    const [target, ...sources] = init.arguments;
    if (!target || sources.some(source => !ts.isObjectLiteralExpression(source)
      || readEffectiveObjectProperty(source, 'constructor') !== undefined)) return null;
    init = unwrapExpression(target);
  }
  if (objectCall(init, 'create', owner) && init.arguments.length === 1
    && init.arguments[0]!.kind === ts.SyntaxKind.NullKeyword) return 'this null-prototype object';

  if (!ts.isCallExpression(initializer) || !ts.isPropertyAccessExpression(initializer.expression)
    || initializer.expression.name.text !== 'getRouteParameters') return null;
  const receiver = unwrapExpression(initializer.expression.expression);
  const call = fieldInitializer(receiver, owner) ?? receiver;
  if (!ts.isCallExpression(call) || checkerValueImportName(call.expression, owner.checker, kernel) !== 'resolve'
    || call.arguments.length !== 1 || checkerValueImportName(call.arguments[0]!, owner.checker, router) !== 'IRouteContext') return null;
  const decl = owner.readProgramResolvedSignature(initializer)?.getDeclaration();
  if (!decl || (!ts.isMethodDeclaration(decl) && !ts.isMethodSignature(decl))) return null;
  const methodOwner = canonicalTypeSystemPath(decl.getSourceFile().fileName);
  const source = canonicalTypeSystemPath(call.getSourceFile().fileName);
  const imports = selection.packages.filter(edge => edge.specifier === '@aurelia/router' && edge.kind === 'value'
    && canonicalTypeSystemPath(edge.importer) === source);
  const edge = imports[0];
  if (!edge || imports.length !== 1 || !edge.manifest || !edge.runtimeFile || edge.status !== 'resolved'
    || edge.viteAliasRisk || implementationContradicted(edge)) return null;
  const root = canonicalTypeSystemPath(path.dirname(edge.manifest));
  return methodOwner === root + '/dist/types/route-context.d.ts' || methodOwner === root + '/src/route-context.ts'
    ? 'a null-prototype route parameter snapshot' : null;
}

/** Keep the operation, source file and checker together. A dependency
 * can be inside a helper rather than the getter that observed it. */
export function proxyReadSites(
  store: KernelStoreReadView,
  typeSystem: TypeSystemProject,
  selection: SemanticFrameworkSelection,
  reads: readonly RuntimeObservedDependencyOccurrence[],
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const seen = new Set<string>();
  for (const dep of reads) {
    if (dep.dependencyKind !== RuntimeObservedDependencyKind.ProxyCollectionRead
      && dep.dependencyKind !== RuntimeObservedDependencyKind.ProxyPropertyRead) continue;
    if (dep.spanStart == null || dep.spanEnd == null) continue;
    const source = sourceFileAddressForAddress(store, dep.sourceFileAddressHandle);
    if (!source) continue;
    const key = JSON.stringify([source.handle, dep.spanStart, dep.spanEnd, dep.dependencyKind]);
    if (seen.has(key)) continue;
    seen.add(key);
    const filePath = sourceFileAddressHostPath(typeSystem.project.workspaceRootDir, source);
    const owner = typeSystem.forSourceFile(filePath);
    const file = owner.readProgramSourceFileForAddress(source);
    if (!file || file.isDeclarationFile) continue;

    function record(node: ts.Node, id: string, before: string, after: string) {
      const rule = selection.rules.find(candidate => candidate.id === id);
      if (rule) rows.push(observeRule({ filePath, start: node.getStart(), end: node.end }, rule, before, after));
    }
    const node = memberAt(file, dep.spanStart, dep.spanEnd);
    if (!node) continue;
    const field = propertyName(node);
    if (!field) continue;
    if (dep.methodName === field && ts.isCallExpression(node.parent) && node.parent.expression === node) {
      const change = arrayArguments(field, node.parent.arguments);
      const receiver = change && owner.readProgramTypeAtLocation(node.expression);
      if (change && receiver && isRuntimeArrayInstanceType(owner.checker, receiver)) {
        const label = 'When proxy-observed, Array.' + field + ' ';
        record(node.parent, 'observed-array-arguments', label + change[0], label + change[1]);
      }
    } else if (dep.memberName === field) {
      if (recordKeys.has(field)
        && memberSymbol(owner, node, field)?.declarations
          ?.some(d => ts.isPropertyDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertySignature(d))
        && !objectCall(fieldInitializer(node.expression, owner), 'freeze', owner)) {
        record(node, 'observed-record-keys',
          'An own ' + field + ' field can be hidden or skipped by proxy observation.',
          'Proxy observation preserves an own ' + field + ' field. Check observation separately for frozen or non-writable fields.');
      }
      const init = fieldInitializer(node, owner);
      const dictionary = init && dictionarySource(init, owner, selection);
      if (dictionary) record(node, 'observed-null-prototype',
        'Wrapping ' + dictionary + ' for proxy observation can throw when it has no constructor.',
        'Proxy observation accepts ' + dictionary + ' without a constructor. This does not make a snapshot live.');
    }
  }
  return rows;
}

function memberAt(node: ts.Node, start: number, end: number): Member | undefined {
  if (node.pos > start || node.end < end) return;
  if ((ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
    && node.end === end && node.getStart() === start) return node;
  return ts.forEachChild(node, child => memberAt(child, start, end));
}
