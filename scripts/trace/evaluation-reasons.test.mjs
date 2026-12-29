import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { evaluationReasons } from './evaluation-reasons.mjs';

// Tests target emitted methods, as the diagnostic bundle does. No project data or live host.
const source = key => readFileSync(new URL('../../packages/semantic-runtime/out/'+key+'.js', import.meta.url),'utf8').replaceAll('\r\n','\n');
const apply = (key, text = source(key)) => evaluationReasons.instrument(key,text,label=>{
  assert.match(label,/^[a-z0-9._:-]+$/);
  return 'mark('+JSON.stringify(label)+');';
});
function method(key, signature, marks) {
  const body = apply(key);
  const at = body.indexOf('\n    '+signature+' {');
  assert(at>0,signature);
  const fn=body.slice(at,body.indexOf('\n    }',at)+6);
  return Function('mark','path','sameProjectInputReadValue','return ({'+fn+'}).'+signature.split('(')[0])(
    name=>marks.push(name),path,Object.is);
}

test('probe anchors are unique and drift closes the build',()=>{
  for (const key of evaluationReasons.keys) {
    assert.notEqual(apply(key),source(key));
    assert.throws(()=>apply(key,source(key)+'\n'+source(key)));
    assert.throws(()=>apply(key,''));
  }
});

test('one rebase failure, one finite reason, no second host read',()=>{
  for (const reason of ['revoked','recapture','different','hit']) {
    const marks=[];
    const rebase=method('kernel/project-input','rebaseRead(read)',marks);
    const descriptor={kind:'file-content',fileName:'not-a-label.HTML'};
    let pulls=0;
    const read={kind:descriptor.kind,value:'a',descriptor,belongsTo:()=>true,
      canAttemptRebaseForGeneration:()=>reason!=='revoked',
      tryRebaseForGeneration(){pulls++;return reason==='recapture'?null:{kind:this.kind,value:reason==='hit'?'a':'b'};}};
    const context={generation:{requireCurrent(){},observeScopedRead(){}},authority:{currentnessForRead:()=>({})},
      readsByKey:new Map(),registerRead(){}};
    assert.equal(rebase.call(context,read)!=null,reason==='hit');
    assert.equal(pulls,reason==='revoked'?0:1);
    assert.deepEqual(marks,reason==='hit'?[]:['rebase.'+reason+'.html']);
  }
});

test('failed boot short-circuits the baseline; no successful receipt before the final check',()=>{
  const marks=[];
  const gate=method('evaluation/project-evaluation','tryRebaseFor(project, profile, validationScope)',marks);
  let visits=0;
  const frame={readRegisteredInputs:()=>[null]};
  const target={projectFrame:frame,owner:{isAdmitted:()=>true},
    baseline:{tryRebaseCurrentInputGeneration(){visits++;return true;}}};
  for (const stop of ['boot','final','none']){
    assert.equal(gate.call(target,frame,{},{
      validate:read=>({isCurrent:stop!==(read===target?'final':'boot')}),
    }),stop==='none');
  }
  assert.equal(visits,2);
  assert.deepEqual(marks,['evaluation.miss.boot','evaluation.miss.validation','evaluation.reused']);
});
