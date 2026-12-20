import ts from 'typescript';
import { expect, test } from 'vitest';

import { collectBatchOpenings } from '../src/observation/nested-index-batch.js';

// These are compiler nodes passed to the existing narrow collector. Whether
// a real template has an eligible peer remains an application-level test.
function candidates(before: string, open: string, after: string) {
  const name = 'nested-index.ts';
  const file = ts.createSourceFile(name, `
    declare function run(action: () => void): void;
    class Queue {
      jobs: any; other: any;
      expanded = false;
      add() { return this.jobs.unshift(1); }
      remove() { const previous = this.jobs.shift(); return previous; }
      delayed() { return; this.jobs.shift(); }
      async later() { this.jobs.shift(); }
      *generator() { this.jobs.shift(); }
      action() { run(() => { ${before} run(() => { ${open} }); ${after} }); }
    }
  `, ts.ScriptTarget.Latest, true);
  const options = { noLib: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = path => path === name ? file : undefined;
  const program = ts.createProgram([name], options, host);
  const checker = program.getTypeChecker();
  const writes = new Map<ts.Declaration, Map<ts.Declaration, 'known'|'unknown'>>();
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'run') {
      const inner = node.arguments[0]!;
      const outer = ts.findAncestor(node, ts.isArrowFunction);
      if (outer && ts.isArrowFunction(outer) && ts.isArrowFunction(inner)) {
        collectBatchOpenings(node, inner, outer, checker, writes, 'known');
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return [...writes].map(([gate, rows]) => [gate.getText(), ...[...rows.keys()].map(row => row.getText())]);
}

test('count synchronous helper mutations, not deferred calls or unreachable statements', () => {
  const before = 'this.add();';
  const open = 'this.expanded = true;';
  const after = 'this.remove();';
  const pair = [['expanded = false;', 'jobs: any;']];
  expect(candidates(before, open, after)).toEqual(pair);
  expect(candidates(before, 'return ' + open, after)).toEqual(pair);
  expect(candidates('const n = this.jobs.push(1);', open, 'return this.jobs.pop();')).toEqual(pair);
  for (const skipped of ['delayed', 'later', 'generator']) {
    expect(candidates(before, open, 'this.' + skipped + '();')).toEqual([]);
  }
  expect(candidates(before, open, 'let removed; removed = this.other.pop();')).toEqual([]);
  expect(candidates(before + ' return;', open, after)).toEqual([]);
  expect(candidates(before, 'return; ' + open, after)).toEqual([]);
  expect(candidates(before, open, 'throw 1; ' + after)).toEqual([]);
});
