import ts from 'typescript';
import { unwrapExpression } from '../evaluation/ts-syntax.js';

interface ExceptionalToken {
  readonly node: ts.Node;
  readonly receiver?: ts.Expression;
  readonly indirect?: boolean;
  readonly alternatives?: boolean;
}

// FindAllReferences can miss the same token in both Reference and Rename
// mode. Keep a sparse index of the other spellings, not another all-symbol
// index. A reused SourceFile is not authority for an imported key's type.
const exceptionalByProgram = new WeakMap<ts.TypeChecker, WeakMap<ts.SourceFile, Map<string, ExceptionalToken[]>>>();

export function exceptionalMemberTokens(checker: ts.TypeChecker, file: ts.SourceFile, name: string): readonly ExceptionalToken[] {
  let files = exceptionalByProgram.get(checker);
  if (!files) exceptionalByProgram.set(checker, files = new WeakMap());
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
  const visit = (node: ts.Node) => {
    if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;
      if (ts.isStringLiteralLike(key)) add(key.text, { node: key, receiver: node.expression });
      else if (!ts.isNumericLiteral(key)) {
        const literal = literalKey(key);
        if (literal != null) {
          add(literal, { node: key, receiver: node.expression, indirect: true });
          ts.forEachChild(node, visit);
          return;
        }
        const type = checker.getTypeAtLocation(key);
        for (const t of type.isUnion() ? type.types : [type]) {
          if (t.isStringLiteral()) add(t.value, { node: key, receiver: node.expression, indirect: true, alternatives: type.isUnion() });
        }
      }
    } else if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node))
      && node.end - node.getStart(file) > node.text.length + (ts.isIdentifier(node) ? 0 : 2)
      && !ts.isElementAccessExpression(node.parent)) {
      add(node.text, { node });
    }
    ts.forEachChild(node, visit);
  };
  if (file.text.includes('[') || file.text.includes('\\')) visit(file);
  return tokens;
}

// JS erases assertions without changing the property being read. Only
// combine literal strings; don't execute a getter or coerce a user value.
function literalKey(expression: ts.Expression): string | null {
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
