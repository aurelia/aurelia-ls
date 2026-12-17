import ts from 'typescript';
import { isRuntimeArrayInstanceType } from '../type-system/checker-collection-types.js';

/** Require the built-in collection, not a string, array-like, structural
 * ReadonlyMap or user class named Set. A declaration is not runtime identity. */
export function countCollection(type: ts.Type, checker: ts.TypeChecker, property: string): 'Array' | 'Map' | 'Set' | null {
  if (property === 'length') return isRuntimeArrayInstanceType(checker, type) ? 'Array' : null;
  if (property !== 'size' || type.isUnionOrIntersection()) return null;
  const symbol = type.getSymbol();
  const name = symbol?.name;
  if (symbol == null || (name !== 'Map' && name !== 'Set')) return null;
  return checker.resolveName(name, undefined, ts.SymbolFlags.Type, false) === symbol ? name : null;
}
