import assert from 'node:assert/strict';

// Lab transforms for standard tsc JS, before the ordinary duration wrappers.
// Bins are fixed identifiers, never names, read keys, source text or paths.
export const widthKeys = ['api/analysis-receipt', 'framework/installed-packages'];

function once(text, anchor, substitute) {
  assert.equal(text.split(anchor).length, 2, 'Width site drift: ' + anchor);
  return text.replace(anchor, () => substitute);
}

function bin(value, name, limits, mark) {
  return limits.map((limit, i) => (i ? 'else ' : '') + 'if (' + value + ' < ' + limit + ') { '
    + mark(name + '.' + (limits[i - 1] ?? 0) + '-' + (limit - 1)) + ' } ').join('')
    + 'else { ' + mark(name + '.' + limits.at(-1) + '-plus') + ' }';
}

export function markWidth(key, code, mark) {
  assert(!code.includes('__width'), 'Width already instrumented');
  if (key === 'api/analysis-receipt') {
    // At seal, keys are already unique. Count negative *file existence*
    // observations separately; realpath and a missing file read are not these.
    const loop = 'for (const read of projectInputReads) {';
    const end = 'return new SemanticRuntimeAnalysisReceipt(';
    const start = code.indexOf('static seal(');
    const stop = code.indexOf(end, start);
    assert(start >= 0 && stop > start, 'Receipt sealing changed');
    const before = code.slice(start, stop);
    const observed = once(before, loop, 'let __widthMiss = 0;\n' + loop
      + "\nif (read.kind === 'file-existence' && read.value === false) __widthMiss++;");
    return code.slice(0, start) + observed
      + bin('projectInputReads.length', 'basis.inputs', [1, 128, 512, 1024, 2048, 4096, 8192, 16384, 32768], mark)
      + '\n' + bin('__widthMiss', 'basis.file-misses', [1, 32, 128, 512, 2048, 8192], mark) + '\n' + code.slice(stop);
  }
  assert.equal(key, 'framework/installed-packages');
  // Count non-provider selections, not unique specifiers, avoided IOs
  // or guaranteed package instances.
  const start = 'const rows = new Map();';
  const skip = 'if (!edge)\n                        return;';
  const end = 'this.packages = Object.freeze([...rows.values()]';
  code = once(code, start, start + '\nlet __widthUnused = 0;');
  code = once(code, skip, 'if (!edge) { __widthUnused++; return; }');
  return once(code, end, bin('__widthUnused', 'framework.non-provider', [1, 8, 32, 128, 512], mark) + '\n' + end);
}
export const widthHook = { keys: widthKeys, instrument: markWidth };
