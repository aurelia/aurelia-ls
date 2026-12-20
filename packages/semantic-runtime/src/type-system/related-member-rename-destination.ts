import ts from 'typescript';

import { checkerPropertySymbol, firstSymbolDeclaration } from './checker-node-helpers.js';
import { exceptionalMemberTokens, receiverHasMember } from './related-member-keys.js';

/** Check the proposed name against TypeScript receivers that a related-member rename changes. */
export function relatedMemberRenameDestinationConflict(
  checker: ts.TypeChecker,
  editableSources: readonly ts.SourceFile[],
  oldName: string,
  newName: string,
  symbols: readonly ts.Symbol[],
  references: readonly ts.Node[],
): ts.Node | null {
  const declarations = new Set(symbols.flatMap(symbol => symbol.declarations ?? []));
  const checkedTypes = new Set<ts.Type>();
  function occupied(type: ts.Type, site: ts.Node): ts.Node | null {
    const receiver = checker.getNonNullableType(type);
    if (checkedTypes.has(receiver)) return null;
    checkedTypes.add(receiver);
    if (receiver.isUnion()) {
      for (const part of receiver.types) {
        const conflict = occupied(part, site);
        if (conflict != null) return conflict;
      }
      return null;
    }
    const existing = checkerPropertySymbol(checker, receiver, newName);
    return existing == null ? null : firstSymbolDeclaration(existing) ?? site;
  }

  const classSides = new Set<boolean>();
  let literalOwner = false;
  for (const declaration of declarations) {
    const parameter = ts.isParameter(declaration) && ts.isConstructorDeclaration(declaration.parent);
    if (parameter) {
      const existing = declaration.parent.parameters.find(sibling => ts.isIdentifier(sibling.name) && sibling.name.text === newName);
      if (existing != null) return existing;
    }
    const owner = parameter ? declaration.parent.parent : declaration.parent;
    if (ts.isClassLike(owner) || ts.isInterfaceDeclaration(owner)) {
      const isStatic = ts.canHaveModifiers(declaration)
        && ts.getModifiers(declaration)?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword) === true;
      // Both class field syntax and the constructor lifecycle reserve this spelling.
      if (ts.isClassLike(owner) && (newName === 'constructor' || (isStatic && newName === 'prototype'))) return owner;
      classSides.add(isStatic);
      const conflict = occupied(classOrInterfaceType(checker, owner, isStatic), declaration);
      if (conflict != null) return conflict;
    } else if (ts.isTypeLiteralNode(owner) || ts.isObjectLiteralExpression(owner)) {
      literalOwner = true;
      const conflict = occupied(checker.getTypeAtLocation(owner), declaration);
      if (conflict != null) return conflict;
    }
  }

  for (const node of references) {
    const parent = node.parent;
    let receiver: ts.Node;
    if ((ts.isPropertyAccessExpression(parent) && parent.name === node)
      || (ts.isElementAccessExpression(parent) && parent.argumentExpression === node)) {
      receiver = parent.expression;
    } else if (ts.isBindingElement(parent) && ts.isObjectBindingPattern(parent.parent)) {
      receiver = parent.parent;
    } else if (ts.isObjectLiteralElementLike(parent) && ts.isObjectLiteralExpression(parent.parent)) {
      receiver = parent.parent;
    } else {
      continue;
    }
    const conflict = occupied(checker.getTypeAtLocation(receiver), node);
    if (conflict != null) return conflict;
  }

  // An unedited fallback is not a TS reference to the old member. Moving
  // that member can capture a lookup even without a competing declaration.
  if (classSides.size || literalOwner) {
    for (const file of editableSources) {
      for (const { node, receiver } of exceptionalMemberTokens(checker, file, newName)) {
        if (receiver && receivesRename(receiver)) return node;
      }
      const conflict = ts.forEachChild(file, visit);
      if (conflict != null) return conflict;
    }
  }
  return null;

  function receivesRename(expression: ts.Expression): boolean {
    return receiverHasMember(checker, expression, oldName,
      member => member.declarations?.some(declaration => declarations.has(declaration)) === true);
  }

  function visit(node: ts.Node): ts.Node | undefined {
    if (ts.isPropertyAccessExpression(node) && node.name.text === newName && receivesRename(node.expression)) {
      return node.name;
    }
    // A derived type need not explicitly reference the inherited old member.
    // Its destination can still shadow the rename through a base reference.
    if ((ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) && node.heritageClauses?.length) {
      // There are separate receiver namespaces for static and instance members.
      for (const isStatic of classSides) {
        if (isStatic && ts.isInterfaceDeclaration(node)) continue;
        const type = classOrInterfaceType(checker, node, isStatic);
        if (checkedTypes.has(type)) continue;
        const inherited = checkerPropertySymbol(checker, type, oldName);
        if (inherited?.declarations?.some(declaration => declarations.has(declaration))) {
          const conflict = occupied(type, node);
          if (conflict != null) return conflict;
        }
      }
    }
    return ts.forEachChild(node, visit);
  }
}

function classOrInterfaceType(
  checker: ts.TypeChecker,
  owner: ts.ClassLikeDeclaration | ts.InterfaceDeclaration,
  isStatic: boolean,
): ts.Type {
  const type = checker.getTypeAtLocation(owner);
  const symbol = type.getSymbol();
  if (symbol == null) return type;
  return isStatic ? checker.getTypeOfSymbolAtLocation(symbol, owner) : checker.getDeclaredTypeOfSymbol(symbol);
}
