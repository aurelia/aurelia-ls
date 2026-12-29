// node scripts/trace/run.mjs --help
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { buildPair, digest, root } from './build.mjs';
import { makeFixture, scenarios } from './history.mjs';
import { serve } from './stdio.mjs';
import { mapFrames } from './profile.mjs';
import { checkReport, readReport, schema } from './report.mjs';
import { render } from './view.mjs';
import { prepareWorkspaceDependencies } from '../../packages/vscode/scripts/collect-extension-host-tails.mjs';

const { values } = parseArgs({ options: {
  scenario: { type: 'string' },
  sample: { type: 'string' },
  expectServer: { type: 'string' },
  code: { type: 'string' }, version: { type: 'string' },
  out: { type: 'string' }, help: { type: 'boolean' },
} });
if (values.help) {
  console.log('node scripts/trace/run.mjs [--scenario edit|tag|cancel] [--sample cpu|allocation|both] [--out NEW_DIRECTORY]');
  console.log('node scripts/trace/run.mjs --code PATH_TO_CODE --version X.Y.Z [--out NEW_DIRECTORY]');
  console.log('Both accept --expectServer SHA256 to require byte identity with an installed server.');
  process.exit();
}
assert(scenarios.includes(values.scenario ?? 'edit'), 'Unknown trace scenario');
assert(!values.sample || ['cpu', 'allocation', 'both'].includes(values.sample), 'Unknown profiling mode');
assert(!values.code || (!values.sample && !values.scenario && /^\d+\.\d+\.\d+$/.test(values.version)), 'Editor needs --version, no sampling or stdio scenario');
const temp = realpathSync.native(tmpdir());
assert.notEqual(path.parse(temp).root, temp, 'Use an OS temp directory, not a drive root');
const scratch = mkdtempSync(path.join(temp, 'au-trace-'));
if (values.out) mkdirSync(values.out);
const output = values.out ? realpathSync.native(values.out) : scratch;
console.log('Evidence:', output);
if (output !== scratch) console.log('Private staging:', scratch);
const write = (name, data) => writeFileSync(path.join(output, name + '.json'), JSON.stringify(data) + '\n', { flag: 'wx' });
const child = name => {
  const dir = path.join(scratch, name);
  mkdirSync(dir);
  return dir;
};
const observed = values.code && child('workbench-on');
const pair = await buildPair(scratch, { workerDirectory: observed, expectHash: values.expectServer?.toLowerCase() });
const ticks = () => cpus().reduce(({ idle, total }, { times }) => ({
  idle: idle + times.idle, total: total + Object.values(times).reduce((a, b) => a + b, 0),
}), { idle: 0, total: 0 });
// Context for interference, not a process CPU measurement or a quiet-host assertion.
async function contextualize(run) {
  const before = ticks(), data = await run(), after = ticks();
  const total = after.total - before.total;
  return { ...data, hostBusy: total > 0 ? 1 - (after.idle - before.idle) / total : null };
}
const finish = () => {
  const evidence = readReport(output);
  const { report, profiles } = evidence;
  write('calls', evidence.calls);
  write('report', { ...report, profiles });
  writeFileSync(path.join(output, 'index.html'), render(evidence), { flag: 'wx' });
  console.log('Trace:', report.used, 'events;', report.open, 'open spans.');
  checkReport(evidence);
  return report;
};
const meta = { schema, node: process.version, hashes: pair.hashes };
if (values.code) {
  const { runEditor } = await import('./editor.mjs');
  const code = realpathSync.native(values.code);
  const options = { root, code, version: values.version, control: pair.control };
  write('build', { ...meta, editor: values.version });
  const control = await contextualize(() => runEditor({ ...options, directory: child('workbench-off'), server: null }));
  write('baseline', control);
  const client = await contextualize(() => runEditor({ ...options, directory: observed, server: pair.server }));
  write('client', client);
  const trace = JSON.parse(readFileSync(path.join(observed, 'trace.json')));
  write('recording', trace);
  const { join } = finish();
  for (const gesture of join.gestures) {
    const read = join.reads.find(x => x.logicalRequest === gesture.logicalRequest);
    console.log(gesture.name, gesture.elapsedMs.toFixed(1), 'ms visible;', read.attempts.length, 'attempt(s)');
  }
} else {
  const scenario = values.scenario ?? 'edit';
  const profiles = values.sample === 'both' ? ['cpu', 'allocation'] : values.sample ? [values.sample] : [];
  const fixture = makeFixture(path.join(child('case'), 'workspace'));
  prepareWorkspaceDependencies({ outputRoot: scratch, sampleRoot: path.dirname(fixture.root), workspaceRoot: fixture.root });
  const typescript = realpathSync.native(path.join(root, 'packages/vscode/node_modules/typescript'));
  symlinkSync(typescript, path.join(child('node_modules'), 'typescript'), process.platform === 'win32' ? 'junction' : 'dir');
  const version = JSON.parse(readFileSync(path.join(typescript, 'package.json'))).version;
  write('build', { ...meta, scenario, profiles, typescript: version, history: digest(readFileSync(new URL('./history.mjs', import.meta.url))) });
  const execute = async mode => {
    const result = await contextualize(() => serve({ server: mode === 'trace' ? pair.server : pair.control, fixture, scenario, mode }));
    const { trace, samples, ...host } = result;
    write(mode, host);
    if (trace) write('recording', trace);
    if (samples) {
      const map = readFileSync(pair.control + '.map');
      assert.equal(digest(map), pair.hashes.controlMap);
      write(mode + '-samples', { ...samples, mapped: mapFrames(samples.frames, JSON.parse(map)), mapHash: pair.hashes.controlMap });
    }
    return host;
  };
  const plain = await execute('plain');
  await execute('trace');
  for (const mode of profiles) await execute(mode);
  const ledger = finish();
  const { join } = ledger;
  console.table(join.slice(1).map((call, i) => {
    const before = plain.requests[i + 1], cost = ledger.rows.find(r => r.slot === call.slot)?.cost;
    return {
      step: call.step, outcome: plain.results[i].outcome, 'control ms': +(before.end - before.start).toFixed(2),
      'observed ms': +call.clientMs.toFixed(2), 'handler ms': cost && +cost.elapsedMs.toFixed(2),
      'gap ms': cost && +cost.gapMs.toFixed(2), 'fs subset ms': cost && +cost.fsMs.toFixed(2),
    };
  }));
}
