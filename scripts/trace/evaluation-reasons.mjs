// Build-time only, before wrapping method bodies. mark(fixedName) returns a JS statement.
// Each replacement is anchored once against ordinary tsc output, not minified JS.
export const evaluationKeys = ['kernel/project-input','evaluation/module-host','evaluation/project-evaluation','configuration/app-analysis-computation'];

export function instrumentEvaluation(key, source, mark) {
  function once(anchor, replacement) {
    const at = source.indexOf(anchor);
    if (at < 0 || source.indexOf(anchor,at+1) >= 0) throw Error('Evaluation hook drift: '+key+' '+anchor.slice(0,55));
    source = source.slice(0,at) + replacement + source.slice(at+anchor.length);
  }
  const insert = (anchor, statement) => once(anchor,anchor+'\n'+statement+';\n');
  const hit = name => '{'+mark(name)+';}';
  function publication(label) {
    return ['committed','rejected-inputs-changed','rejected-currentness-changed','rejected-superseded']
      .map(s=>'if (commit.state === '+JSON.stringify(s)+') '+hit(label+'.'+s)).join(' else ')+' else '+hit(label+'.other');
  }
  if (key === 'kernel/project-input') {
    // All rebases, not just evaluation. Only label these as evaluator losses inside its own rebase scope.
    function lost(reason) {
      const why = type => hit('rebase.'+reason+'.'+type);
      return "if (read.kind === 'file-content') { switch(path.extname(read.descriptor.fileName).toLowerCase()) {"+
        "case '.html': "+why('html')+" break; case '.json': "+why('json')+" break;"+
        "case '.ts': case '.js': case '.tsx': case '.jsx': case '.mts': case '.cts': case '.mjs': case '.cjs': "+why('script')+
        " break; default: "+why('other')+" } } else if (read.kind === 'file-existence') "+why('exists')+" else "+why('topology');
    }
    insert('if (!read.canAttemptRebaseForGeneration(currentnessAuthority)) {',lost('revoked'));
    const retry = 'read.tryRebaseForGeneration(this.generation.currentnessWitness, this.authority.currentEventSequence, currentnessAuthority);';
    // Match the exact null outcome, never compare or read the host a second time.
    const a=source.indexOf(retry), b=source.indexOf('if (rebased == null) {',a);
    if(a<0 || b<a || b-a>retry.length+100)throw Error('Missing recapture decision');
    insert(source.slice(a,b+'if (rebased == null) {'.length),lost('recapture'));
    const same = 'current.kind === read.kind && sameProjectInputReadValue(current.value, read.value)';
    once('return '+same+'\n            ? current\n            : null;',
      'if ('+same+') return current; '+lost('different')+' return null;');
    insert('if (!generation.validate(validationScope).isCurrent) {',hit('rebase.generation'));
  } else if (key === 'evaluation/project-evaluation') {
    insert('current(project, profile, validationScope) {\n        const generation = this.committedGeneration();',
      "if (profile.key === 'aurelia-app') "+hit('evaluation.app')+' else '+hit('evaluation.other')+
      ' if (generation == null) '+hit('evaluation.empty'));
    // Keep short circuiting and order. The last condition transitively enters the rebase probes.
    const checks = [
      ['key', 'project.projectKey !== this.projectFrame.projectKey'],
      ['revision', 'project.observedRevision !== this.projectFrame.observedRevision'],
      ['profile', 'profile.key !== this.profileKey'],
      ['profile-revision', 'profile.revision !== this.profileRevision'],
      ['retired', '!this.owner.isAdmitted(this)'],
      ['boot', '!project.readRegisteredInputs().every((read) => validationScope.validate(read).isCurrent)'],
      ['baseline', '!this.baseline.tryRebaseCurrentInputGeneration(project, validationScope)'],
    ];
    const rebaseGate = 'if ('+checks.map(([,test])=>test).join('\n            || ')+') {\n            return false;\n        }';
    const tail='\n        this.projectFrame = project;\n        ';
    once(rebaseGate+tail+'return validationScope.validate(this).isCurrent;',
      checks.map(([label,test])=>'if ('+test+') { '+hit('evaluation.miss.'+label)+' return false; }').join('\n')+tail+
      'const traceCurrent = validationScope.validate(this).isCurrent; if(traceCurrent) '+hit('evaluation.reused')+
      ' else '+hit('evaluation.miss.validation')+' return traceCurrent;');
    insert('this.replacementProofs.set(replacementProof, {\n            project,\n            profile,\n            projectKey: project.projectKey,\n            profileKey: profile.key,\n            incumbent,\n        });',hit('evaluation.proof.issued'));
    for (const [args,label] of [['project, profile, validationScope','before'],['project, profile','during']]) {
      const recover='return this.acquire('+args+');';
      const check='if (authority.committedGeneration() !== proof.incumbent) {\n            ';
      once(check+recover,check+hit('evaluation.proof.superseded-'+label)+' '+recover);
    }
    const spend='return this.computeReplacement(project, profile, validationScope, authority, ambient, started);';
    once(spend,hit('evaluation.proof.spent')+' '+spend);
    const commit='const commit = run.commit();';
    const gate='\n            if (commit.state !== ComputationCommitState.Committed) {\n                throw computationCommitCurrentnessError(commit, `Static project evaluation';
    once(commit+gate,commit+publication('evaluation')+gate);
  } else if (key === 'evaluation/module-host') {
    const anchor = 'this.sourceFileParseMilliseconds += performance.now() - parseStarted;';
    once(anchor, 'if (sourceFile === previous) ' + hit('syntax.reused') + ' else ' + hit('syntax.parsed') + anchor);
  } else if (key === 'configuration/app-analysis-computation') {
    insert('commitAndAccept() {\n        const commit = this.run.commit();',publication('app'));
    const lend='return currentProbe?.replacementProof ?? undefined;';
    once(lend,'if (currentProbe?.replacementProof != null) '+hit('evaluation.proof.lent')+' '+lend);
  }
  return source;
}

export const evaluationReasons = { keys: evaluationKeys, instrument: instrumentEvaluation };
