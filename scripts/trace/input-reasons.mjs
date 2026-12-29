// Opt-in lab transform. Apply to kernel/project-input.js BEFORE ordinary method
// instrumentation. Contiguous descriptor kinds become nested clock intervals.
// A first contradiction is a decision point, not the cost of the new answer.
const kinds = [
  'directory-entries', 'directory-existence', 'file-content',
  'file-existence', 'matched-files', 'realpath', 'other',
];
export const orderedLabels = Object.freeze(['world', 'answer'].flatMap(b =>
  kinds.flatMap(k => ['proof.' + b + '.' + k, 'proof.' + b + '.' + k + '.miss'])));

export function instrumentOrdered(source) {
  const start = "static validateOrdered(reads, changed, use = 'answer') {";
  const i = source.indexOf(start);
  const end = source.indexOf('adjacentSample(scope) {', i);
  const j = source.lastIndexOf('}', end);
  if (i < 0 || j <= i || end < 0 || i !== source.lastIndexOf(start)) throw Error('Ordered validator shape changed');
  const first = 'const first = reads[i];';
  const original = source.slice(i + start.length, j);
  if (original.includes('__proofKind') || original.split(first).length !== 2 ||
      original.split('changed(item,').length !== 3) throw Error('Ordered loop changed');
  const branch = basis => kinds.slice(0, -1).map(k =>
    "first.kind === '" + k + "' ? 'proof." + basis + "." + k + "' : ").join('') + "'proof." + basis + ".other'";
  const body = original.replace(first, first + `
    if (first.kind !== __proofKind) {
      if (__proofMark !== null) __trace.close(__proofMark);
      __proofKind = first.kind;
      __proofLabel = use === 'source-world' ? (${branch('world')}) : (${branch('answer')});
      __proofMark = __trace.open(__proofLabel, 'scope');
    }`).replaceAll('changed(item,', '__proofChanged(item,');
  return source.slice(0, i + start.length) + `
    let __proofKind = null, __proofMark = null, __proofLabel, __proofMiss = false;
    function __proofChanged(read, facets) {
      if (!__proofMiss) {
        __proofMiss = true;
        __trace.mark(__proofLabel + '.miss');
      }
      changed(read, facets);
    }
    try {${body}} finally { if (__proofMark !== null) __trace.close(__proofMark); }
  ` + source.slice(j);
}
function once(code, from, to) {
  if (code.split(from).length !== 2) throw Error('Input decision site changed: ' + from);
  return code.replace(from, () => to);
}

// Count the existing one-shot handoffs on the proof that owns them. One
// summary on exit, no timer or mark per leaf and no additional host pull.
function checkerHandoffs(body, mark) {
  const start = 'recaptures.set(proof, { target, sampled: new Set() });';
  body = once(body, start, 'const __batch = { offered: 0, used: 0 }; recaptures.set(proof, { target, sampled: new Set(), counts: __batch });');
  const ready = 'if (sampled && pending && pending === recaptures.get(validationScope)) {';
  body = once(body, ready, ready + '\npending.counts.offered += sampled.length;');
  body = once(body, 'if (scope && recaptures.get(scope)?.sampled.delete(this)',
    'const __proof = scope && recaptures.get(scope);\nif (scope && __proof?.sampled.delete(this)');
  const first = '&& this.authority.currentEventSequence === this.observedEventSequence) {';
  body = once(body, first, first + '\n__proof.counts.used++;');
  const close = 'recaptures.delete(proof);';
  return once(body, close, close + '\n' + mark('proof.recaptured', '__batch.offered')
    + mark('proof.handed-off', '__batch.used'));
}

// selectionReasons already marks acceptance and re-acquisition.
export const inputReasons = {
  keys: ['kernel/project-input', 'api/runtime', 'api/analysis-receipt'],
  instrument(key, body, mark) {
    if (key === 'kernel/project-input') return checkerHandoffs(instrumentOrdered(body), mark);
    if (key === 'api/analysis-receipt') {
      const gate = 'SemanticRuntimeProjectInputRead.changedNotifiedText(receipt.projectInputReads)';
      return once(body, gate, '(' + gate + ' && (() => { ' + mark('proof.reuse.notified-veto') + 'return true; })())');
    }
    if (key !== 'api/runtime') throw Error('Unexpected input decision owner');
    const select = 'return proposal ? { proposal } : { ordinary: acquire() };';
    return once(body, select, [
      'if (!managedEntry) { ' + mark('proof.plan.ordinary') + ' }',
      'else if (!proposal) { ' + mark('proof.plan.no-candidate') + ' }',
      "else if ('compiler' in proposal) { " + mark('proof.plan.mounted') + ' }',
      'else { ' + mark('proof.plan.app') + ' }',
      select,
    ].join('\n'));
  },
};
