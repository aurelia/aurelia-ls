// Build-time only, before wrapping method bodies. mark(fixedName) emits one JS statement.
// This is the first blocker at the pre-template gate, not a proof that no other blocker exists.
export const recognitionKeys = ['configuration/app-world-project-pass'];

export function markRecognition(key, source, mark) {
  if (!recognitionKeys.includes(key)) return source;
  const drift = () => { throw new Error('Recognition hook drift: ' + key + ' prepareCompiler'); };
  const once = (text, anchor) => {
    const index = text.indexOf(anchor);
    if (index < 0 || text.indexOf(anchor, index + 1) !== -1) drift();
    return index;
  };
  const start = once(source, 'prepareCompiler(templatePass, catalog = false) {');
  const end = once(source, "const preTemplateInputs = this.project.inputGeneration.createReadScope('aurelia-app-analysis:pre-template');");
  if (end < start) drift();
  let body = source.slice(start, end);
  const gates = [
    ['previous != null', 'no-offer'],
    ['(!previous.appWorld.framework?.pendingSpelling?.size || (!this.includeCompilerOccurrencePrecedents && this.support.buildCompilerTarget == null))', 'pending-spelling'],
    ['previous.project.inputGeneration === this.project.inputGeneration', 'input-generation'],
    ['previous.project.observedRevision === this.project.observedRevision', 'project-revision'],
    ['previous.nominatedEntry == null && this.nominatedEntry == null', 'nominated-entry'],
    ['previous.evaluationGeneration === this.evaluationGeneration', 'evaluation'],
    ['previous.conventionToolingEvaluationGeneration === this.conventionToolingEvaluation.generation', 'tooling'],
    ['previous.typeSystemGeneration === this.typeSystemProject', 'checker'],
  ];
  const candidate = 'const previous = this.ownership?.preTemplate ?? (this.incumbent?.templates.runtimeScope != null ? this.incumbent.preTemplate : null);';
  const first = once(body, 'if (previous != null');
  if (!body.slice(0, first).trim().replace(/\s+/gu, ' ').endsWith(candidate)) drift();
  const plan = once(body, 'const plan = templatePass.reuseAppPlan(');
  const check = once(body, 'if (plan) {');
  const declarations = once(body, 'if (staged) {');
  const carry = 'if (installed || this.publication.tryCarryChild(preTemplateLocus) != null) {';
  if (!(first < plan && plan < check && check < declarations && declarations < once(body, carry))) drift();
  const expected = 'if (' + gates.map(([condition]) => condition).join(' && ') + ') {';
  if (body.slice(first, plan).trim().replace(/\s+/gu, ' ') !== expected) drift();
  const emit = reason => '{' + mark('recognition.' + reason) + '}';
  const reject = reason => '(() => { ' + emit(reason) + ' return false; })()';
  // A full (unscoped) app is not a pre-template candidate in this implementation.
  // Distinguish it from absence at this boundary, not the reason for an earlier retirement.
  const tests = gates.map(([condition, reason], index) => {
    const fallback = index === 0
      ? '(this.incumbent != null ? ' + reject('unscoped') + ' : ' + reject(reason) + ')'
      : reject(reason);
    return '((' + condition + ') || ' + fallback + ')';
  });
  const decision = 'if (' + tests.join(' && ') + ') {\n';
  const after = body.slice(plan)
    .replace('if (plan) {', () => 'if (plan || ' + reject('plan') + ') {')
    .replace('if (staged) {', () => 'if (staged || ' + reject('declarations') + ') {')
    .replace(carry, () => carry.slice(0, -3) + ' || ' + reject('publication') + ') { if (installed) '
      + emit('installed') + ' else ' + emit('carried'));
  body = body.slice(0, first) + decision + after;
  return source.slice(0, start) + body + source.slice(end);
}

export const recognitionReasons = { keys: recognitionKeys, instrument: markRecognition };
