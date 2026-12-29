// Build-time decisions only. Run before the scope wrappers. Each mark is a fixed statement.
// Rebinding the evaluator is a candidate, not an accepted reuse until acquire returns.
export const compilerKeys = ['type-system/project-computation','type-system/project','api/template-completion','type-system/diagnostics'];

export function instrumentCompiler(key, source, mark) {
  const once = (a,b) => {
    const i = source.indexOf(a);
    if (i < 0 || source.indexOf(a,i+1) >= 0) throw Error('Compiler hook drift: '+key+' '+a.slice(0,55));
    source = source.slice(0,i) + b + source.slice(i+a.length);
  };
  const emit = tag => '{'+mark('compiler.'+tag)+';}';
  const before = (a,tag) => once(a, emit(tag)+'\n'+a);
  if (key === 'type-system/project-computation') {
    const prior = 'return generation?.tryRebaseFor(project, evaluation, validationScope) === true ? generation : null;';
    once(prior, 'if (generation == null) '+emit('base.no-committed')+'\n'+prior);
    const reads = '|| !project.readRegisteredInputs().every((read) => validationScope.validate(read).isCurrent)) {';
    once(reads,reads+'\n'+emit('base.project-or-owner-miss'));
    const snapshot = 'const snapshot = this.evaluationSources.matchingSnapshot(evaluation, validationScope);';
    once(snapshot,snapshot+'\nif (snapshot == null) '+emit('base.evaluated-input-miss'));
    before('return new TypeSystemProjectAccess(current, TypeSystemProjectAcquisitionKind.Reused,', 'base.reused');
    before('return new TypeSystemProjectAccess(generation, TypeSystemProjectAcquisitionKind.Computed,', 'base.computed');
  }
  if (key === 'type-system/project') {
    for (const [condition,statement,tag] of [
      ['snapshot.revision !== this.evaluatedSourceRevision','return null;', 'base.revision-miss'],
      ['!this.inputReadScope.tryRebaseCurrentInScope(inputGeneration, validationScope)','return null;', 'base.host-miss'],
      ['snapshot.evaluation === this.evaluation','return this;', 'base.same-evaluator'],
    ]) {
      const test = 'if ('+condition+')';
      once(test+'\n            '+statement, test+' { '+emit(tag)+' '+statement+' }');
    }
    before('return rebind(this);','base.rebind-evaluator');
    // The host chooses whether to offer a previous overlay Program. TS then
    // chooses independently whether to reuse any of its structure.
    const pick = 'const previousProgram = templateBase';
    once(pick, 'if (base && !templateBase) ' + emit('hint.ineligible') + '\n' + pick);
    for (const [condition, reason, indent] of [
      ['|| !isDeepStrictEqual(hint.program.getRootFileNames(), rootNames))',
        'if (!hint) ' + emit('hint.absent') + ' else ' + emit('hint.declined-layout'), 8],
      ['if (hint.resolver.readSourceLinks().length)', emit('hint.declined-links'), 8],
      ['|| !isDeepStrictEqual(current.value, before.value))', emit('hint.declined-input'), 12],
    ]) {
      once(condition + '\n' + ' '.repeat(indent) + 'return undefined;',
        condition + ' { ' + reason + ' return undefined; }');
    }
    before('return hint.program;', 'hint.offered');
    const checker = "const checker = measureTypeSystemProjectPhase(phases, 'checker',";
    once(checker, [
      'if (templateBase && previousProgram != null) {',
      '  const state = program.structureIsReused, reuse = ts.StructureIsReused;',
      '  if (typeof state !== "number" || !reuse) ' + emit('structure.unknown'),
      '  else if (state === reuse.Completely) ' + emit('structure.complete'),
      '  else if (state === reuse.SafeModules) ' + emit('structure.safe-modules'),
      '  else if (state === reuse.Not) ' + emit('structure.none'),
      '  else ' + emit('structure.unknown'),
      '}', checker,
    ].join('\n'));
    const start = "const program = measureTypeSystemProjectPhase(phases, 'program',";
    const role = name => 'if (config == null) '+emit(name+'.aggregate')+' else '+emit(name+'.configured');
    once(start,'if (buildOptions.templateImportBase != null) { '+role('overlay')+' } else { '+role('project')+' }\n'
      +'if (previousProgram != null) '+emit('program.previous-offered')+'\n'+start);
  }
  if (key === 'api/template-completion') {
    before('return previous.scan;', 'document.hit');
    before("const scope = generation.createReadScope('document-diagnostics');", 'document.collect');
    before('return cached.result;', 'overlay.hit');
    before("const scope = generation.createReadScope('template-overlay-diagnostics');", 'overlay.no-entry');
    const empty='if (overlaySelections.length === 0) {';
    once(empty,empty+'\n'+emit('overlay.empty'));
  }
  if (key === 'type-system/diagnostics') {
    // At most one mark per demand, not one per source. Reuse the actual short-circuit decision.
    const check='const rows = selected.some(source => !checked.has(source.originKey))';
    once(check,'const __traceNeedsOverlay = selected.some(source => !checked.has(source.originKey));\n'
      +'if (__traceNeedsOverlay) '+emit('overlay.check-miss')+' else if (selected.length === 0) '+emit('overlay.no-selected')
      +' else '+emit('overlay.checked')+'\nconst rows = __traceNeedsOverlay');
  }
  return source;
}
export const compilerReasons = { keys: compilerKeys, instrument: instrumentCompiler };
