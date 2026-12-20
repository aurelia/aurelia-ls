import ts from 'typescript';

import { sourceFileAddressHostPath } from '../boot/source-ownership.js';
import type { SemanticFrameworkObservation, SemanticFrameworkRule } from '../framework/versions.js';
import type { HotDetailHandle } from '../kernel/handles.js';
import type { HotDetailReadView } from '../kernel/hot-details.js';
import { authoredSourceAddressForAnchorHandle } from '../kernel/source-address.js';
import type { KernelStoreReadView } from '../kernel/store.js';
import { isRuntimeArrayInstanceType } from '../type-system/checker-collection-types.js';
import { checkerPropertyReceiverType, checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import { TypeSystemHotDetails } from '../type-system/product-details.js';
import { ComputedObservationDependencyMode } from './computed-observation.js';
import type { ComputedObserverSource } from './computed-observer-source.js';
import { observeRule } from './release-observation.js';
import { RuntimeObservedDependencyKind } from './runtime-observed-dependency.js';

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

/** A tracked getter read admits the proxy operation, not a direct template
 * call, an arbitrary method body, or a getter with explicit dependencies.
 * Rejoin the exact authored callee to inspect arity; no text matching. */
export function proxyGetterSites(
  store: KernelStoreReadView & HotDetailReadView,
  workspaceRootDir: string,
  rules: readonly SemanticFrameworkRule[] | undefined,
  getter: ComputedObserverSource,
  member: HotDetailHandle,
): SemanticFrameworkObservation[] {
  if (getter.dependencyMode !== ComputedObservationDependencyMode.ProxyAutoTrack) return [];
  const observed = getter.observedDependencies.map(row => row.occurrence).filter(dep =>
    dep.dependencyKind === RuntimeObservedDependencyKind.ProxyCollectionRead
    || (dep.dependencyKind === RuntimeObservedDependencyKind.ProxyPropertyRead && recordKeys.has(dep.memberName ?? '')));
  if (!observed.length) return [];
  const owner = store.readHotDetail(TypeSystemHotDetails.TypeMember, member)?.carrier;
  const declaration = owner?.declarations.find(ts.isGetAccessorDeclaration);
  if (!owner || !declaration?.body) return [];
  const { checker } = owner;
  const source = authoredSourceAddressForAnchorHandle(store, getter.sourceAddressHandle);
  if (!source?.sourceFile) return [];
  const filePath = sourceFileAddressHostPath(workspaceRootDir, source.sourceFile);
  const rows: SemanticFrameworkObservation[] = [];

  function record(node: ts.Node, id: string, before: string, after: string) {
    const rule = rules?.find(candidate => candidate.id === id);
    if (!rule) return;
    rows.push(observeRule({ filePath, start: node.getStart(), end: node.end }, rule, before, after));
  }

  function visit(node: ts.Node): void {
    if (ts.isPropertyAccessExpression(node)) {
      const field = node.name.text;
      const match = observed.find(dep => dep.spanStart === node.getStart() && dep.spanEnd === node.end);
      if (match?.methodName === field && ts.isCallExpression(node.parent) && node.parent.expression === node) {
        const change = arrayArguments(field, node.parent.arguments);
        if (change && isRuntimeArrayInstanceType(checker, checkerPropertyReceiverType(checker, node))) {
          const label = 'In this observed getter Array.' + field + ' ';
          record(node.parent, 'observed-array-arguments', label + change[0], label + change[1]);
        }
      } else if (match?.memberName === field && recordKeys.has(field)
        && checkerPropertySymbol(checker, checkerPropertyReceiverType(checker, node), field)?.declarations
          ?.some(d => ts.isPropertyDeclaration(d) || ts.isPropertyAssignment(d) || ts.isPropertySignature(d))) {
        record(node, 'observed-record-keys',
          'An own ' + field + ' field can be hidden or skipped by proxy observation.',
          'Proxy observation preserves an own ' + field + ' field and tracks changes to it.');
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(declaration.body);
  return rows;
}
