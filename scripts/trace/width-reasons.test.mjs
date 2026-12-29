import test from 'node:test';
import assert from 'node:assert/strict';
import { markWidth, widthKeys } from './width-reasons.mjs';

const mark = reason => 'marks.push(' + JSON.stringify(reason) + ');';
test('width markers summarize each actual seal with fixed vocabulary and keep return paths', () => {
  const owner = `class Receipt {
    static seal(projectInputReads) {
      for (const read of projectInputReads) {
        if (read.err) throw Error('rejected');
      }
      return new SemanticRuntimeAnalysisReceipt(projectInputReads);
    }
  }`;
  const notes = [];
  const source = markWidth('api/analysis-receipt', owner, mark);
  const seal = new Function('marks','SemanticRuntimeAnalysisReceipt',source + ';return Receipt.seal;')(notes, class {
    constructor(reads) { return reads; }
  });
  const inputs = Array.from({length:512},(_,n)=>({kind:n<32?'file-existence':'private-name', value:false}));
  assert.equal(seal(inputs), inputs);
  assert.deepEqual(notes, ['basis.inputs.512-1023','basis.file-misses.32-127']);
  assert.throws(()=>seal([{err:true}]),/rejected/);
  assert.equal(notes.length,2);
  assert.throws(()=>markWidth(widthKeys[0],source,mark));
  assert.throws(()=>markWidth('api/analysis-receipt',source,mark));
});

test('one mark per graph counts rejected providers, not file reads', () => {
  const source = `class Graph {
    constructor(values) {
      const rows = new Map();
      const add = (edge) => {
        if (!edge)
                        return;
        rows.set(edge.name, edge);
      };
      for (const edge of values) add(edge);
      this.packages = Object.freeze([...rows.values()]);
    }
  }`;
  const events=[];
  const Graph=new Function('marks',markWidth('framework/installed-packages',source,mark)+';return Graph;')(events);
  const kept={name:'private-name',instance:{}};
  assert.deepEqual(new Graph([kept]).packages,[kept]);
  assert.deepEqual(new Graph([...Array(8).fill(null),kept]).packages,[kept]);
  assert.deepEqual(events,['framework.non-provider.0-0','framework.non-provider.8-31']);
  assert.throws(()=>markWidth('framework/installed-packages',source+source,mark));
  assert.throws(()=>markWidth('framework/installed-packages',source.replace('!edge','!name'),mark));
});
