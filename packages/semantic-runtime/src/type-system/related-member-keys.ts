import ts from 'typescript';
import { unwrapExpression } from '../evaluation/ts-syntax.js';
import { checkerLocalSymbol, checkerPropertySymbol } from './checker-node-helpers.js';

interface ExceptionalToken {
  readonly node: ts.Node;
  readonly receiver?: ts.Expression;
  readonly indirect?: boolean;
  readonly alternatives?: boolean;
}

// FindAllReferences can miss the same token in both Reference and Rename
// mode. Keep a sparse index of the other spellings, not another all-symbol
// index. A reused SourceFile is not authority for an imported key's type.
const exceptionalByChecker = new WeakMap<ts.TypeChecker, WeakMap<ts.SourceFile, Map<string, ExceptionalToken[]>>>();

export function exceptionalMemberTokens(checker: ts.TypeChecker, file: ts.SourceFile, name: string): readonly ExceptionalToken[] {
  let files = exceptionalByChecker.get(checker);
  if (!files) exceptionalByChecker.set(checker, files = new WeakMap());
  let tokens = files.get(file);
  if (!tokens) files.set(file, tokens = exceptionalTokens(checker, file));
  return tokens.get(name) ?? [];
}

function exceptionalTokens(checker: ts.TypeChecker, file: ts.SourceFile): Map<string, ExceptionalToken[]> {
  const tokens = new Map<string, ExceptionalToken[]>();
  const add = (name: string, token: ExceptionalToken) => {
    const existing = tokens.get(name);
    if (existing) existing.push(token);
    else tokens.set(name, [token]);
  };
  const keyed = (key: ts.Expression, receiver: ts.Expression) => {
    if (ts.isStringLiteralLike(key)) return add(key.text, { node: key, receiver });
    if (ts.isNumericLiteral(key)) return;
    for (const origin of origins(checker, key)) {
      const literal = literalKey(origin);
      if (literal != null) return add(literal, { node: key, receiver, indirect: true });
    }
    const type = checker.getTypeAtLocation(key);
    for (const t of type.isUnion() ? type.types : [type]) {
      if (t.isStringLiteral()) add(t.value, { node: key, receiver, indirect: true, alternatives: type.isUnion() });
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isElementAccessExpression(node)) {
      keyed(node.argumentExpression, node.expression);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword) {
      keyed(node.left, node.right);
    } else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
      for (const binding of node.name.elements) {
        if (binding.dotDotDotToken) continue;
        const key = binding.propertyName ?? binding.name;
        if (ts.isIdentifier(key) || ts.isStringLiteralLike(key)) add(key.text, { node: key, receiver: node.initializer });
        else if (ts.isComputedPropertyName(key)) keyed(key.expression, node.initializer);
      }
    } else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)
      && (unwrapExpression(node.expression) !== node.expression || constInitializer(checker, node.expression))) {
      // An assertion can remove the real owner from both TS reference searches.
      add(node.name.text, { node: node.name, receiver: node.expression });
    } else if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node))
      && node.end - node.getStart(file) > node.text.length + (ts.isIdentifier(node) ? 0 : 2)
      && !ts.isElementAccessExpression(node.parent)) {
      add(node.text, { node });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return tokens;
}

export function receiverHasMember(
  checker: ts.TypeChecker,
  receiver: ts.Expression,
  name: string,
  matches: (member: ts.Symbol) => boolean,
): boolean {
  for (const origin of origins(checker, receiver)) {
    const type = checker.getNonNullableType(checker.getTypeAtLocation(origin));
    for (const part of type.isUnion() ? type.types : [type]) {
      const member = checkerPropertySymbol(checker, part, name);
      if (member && matches(member)) return true;
    }
  }
  return false;
}

// Keep the checker view of an asserted expression as well as its operand.
// Follow only bindings that cannot later be redirected to a different object.
function* origins(checker: ts.TypeChecker, expression: ts.Expression): Generator<ts.Expression> {
  const seen = new Set<ts.Expression>();
  let node: ts.Expression | undefined = expression;
  while (node && !seen.has(node)) {
    seen.add(node);
    yield node;
    const unwrapped = unwrapExpression(node);
    node = node === unwrapped ? constInitializer(checker, node) : unwrapped;
  }
}

function constInitializer(checker: ts.TypeChecker, expression: ts.Expression): ts.Expression | undefined {
  if (!ts.isIdentifier(expression)) return;
  const declaration = checkerLocalSymbol(checker, expression)?.valueDeclaration;
  if (declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
    && ts.isVariableDeclarationList(declaration.parent) && (declaration.parent.flags & ts.NodeFlags.Const)) {
    return declaration.initializer;
  }
}

// JS erases assertions without changing the property being read. Only
// combine literal strings; don't execute a getter or coerce a user value.
export function literalKey(expression: ts.Expression): string | null {
  const node = unwrapExpression(expression);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literalKey(node.left);
    const right = literalKey(node.right);
    return left == null || right == null ? null : left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let key = node.head.text;
    for (const span of node.templateSpans) {
      const part = literalKey(span.expression);
      if (part == null) return null;
      key += part + span.literal.text;
    }
    return key;
  }
  return null;
}
