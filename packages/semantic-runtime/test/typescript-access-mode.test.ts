import ts from 'typescript';
import { expect, test } from 'vitest';
import { TypeScriptAccessMode, typescriptAccessModeForExpression } from '../src/evaluation/ts-syntax.js';

test('object shorthand carries assignment to the binding but not a default value or a key expression', () => {
  const script = ts.createSourceFile('order.ts', `
    const copy = { draft };
    ({draft} = copy);
    ({draft = fallback} = copy);
    ([{draft}] = list);
    for ({draft} of list) {}
    ({[draft]: target} = copy);
  `, ts.ScriptTarget.Latest, true);
  const sites: [string, TypeScriptAccessMode][] = [];
  function visit(node: ts.Node) {
    if (ts.isIdentifier(node) && ['draft','fallback','target'].includes(node.text)) {
      sites.push([node.text, typescriptAccessModeForExpression(node)]);
    }
    ts.forEachChild(node, visit);
  }
  visit(script);
  const read = TypeScriptAccessMode.Read, write = TypeScriptAccessMode.Write;
  expect(sites).toEqual([
    ['draft',read], ['draft',write], ['draft',write], ['fallback',read],
    ['draft',write], ['draft',write], ['draft',read], ['target',write],
  ]);
});
