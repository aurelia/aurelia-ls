import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compilerReasons } from './compiler-reasons.mjs';

const source = key => readFileSync(new URL('../../packages/semantic-runtime/out/'+key+'.js', import.meta.url),'utf8').replaceAll('\r\n','\n');
const apply=(key,text=source(key))=>compilerReasons.instrument(key,text,label=>{
  assert.match(label,/^compiler\.[a-z0-9.-]+$/);
  return 'mark('+JSON.stringify(label)+');';
});

test('reject compiler anchor drift or ambiguity in every owner',()=>{
  for (const key of compilerReasons.keys) {
    assert.notEqual(source(key),apply(key));
    assert.throws(()=>apply(key,''));
    assert.throws(()=>apply(key,source(key)+'\n'+source(key)));
  }
});

test('a base acquisition does not re-read host input to explain a miss',()=>{
  const text=apply('type-system/project');
  const start=text.indexOf('\n    tryRebaseCurrentInputGeneration(');
  assert(start>0);
  const method=text.slice(start,text.indexOf('\n    }',start)+6);
  for(const [rev,current,label,reads] of [
    [0,true,'revision-miss',0],[1,false,'host-miss',1],[1,true,'same-evaluator',1],
  ]){
    const hits=[];
    let n=0;
    // The rebound project carries a private admitted-source index, so the
    // isolated emitted method needs its original lexical class boundary.
    const Project=Function('mark','return class { #admissionPaths; '+method+' }')(x=>hits.push(x));
    const host=Object.assign(new Project(), {
      evaluation:{},evaluatedSourceRevision:1,inputReadScope:{tryRebaseCurrentInScope(){n++;return current}},
    });
    const answer=host.tryRebaseCurrentInputGeneration({}, {revision:rev,evaluation:host.evaluation},{});
    assert.equal(answer,label==='same-evaluator'?host:null);
    assert.equal(n,reads);
    assert.deepEqual(hits,['compiler.base.'+label]);
  }
});

test('a Program offer is not an acceptance; configured and aggregate are separate',()=>{
  const text=apply('type-system/project');
  const start=text.indexOf("if (buildOptions.templateImportBase != null) {");
  assert(start>0);
  const stop=text.indexOf("const program = measureTypeSystemProjectPhase(phases, 'program',",start);
  assert(stop>start);
  const run=Function('config','buildOptions','previousProgram','mark',text.slice(start,stop));
  const hits=[];
  run(null,{},null,x=>hits.push(x));
  run({},{templateImportBase:{}},{},x=>hits.push(x));
  assert.deepEqual(hits,['compiler.project.aggregate','compiler.overlay.configured','compiler.program.previous-offered']);
});

test('checked, empty and cold origins are distinguished without an extra lookup',()=>{
  const text=apply('type-system/diagnostics');
  const start=text.indexOf('const __traceNeedsOverlay');
  const stop=text.indexOf('const rows = __traceNeedsOverlay',start);
  assert(start>0&&stop>start);
  const run=Function('selected','checked','mark',text.slice(start,stop)+';return __traceNeedsOverlay;');
  for(const [keys,miss,label,reads] of [[[],false,'no-selected',0],[[1],false,'checked',1],[[1,2,3],true,'check-miss',2]]){
    const hits=[];
    let n=0;
    assert.equal(run(keys.map(originKey=>({originKey})),{has(k){n++;return k===1}},x=>hits.push(x)),miss);
    assert.equal(n,reads);
    assert.deepEqual(hits,['compiler.overlay.'+label]);
  }
});
