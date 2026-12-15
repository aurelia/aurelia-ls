import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { isCliEntry } from '../is-cli-entry.mjs';
import { inspectOwner, inspectTest } from './owner.mjs';
import { checkExecution, checkTests } from './evidence.mjs';
import { readStdio, stdioEnv } from './stdio.mjs';

const root = realpathSync(path.resolve(import.meta.dirname, '../..'));
const require = createRequire(import.meta.url);
const version = name => require(name + '/package.json').version;
const usage = `node scripts/owner-coverage/run.mjs --owner packages/<pkg>/src/<file>.ts --test packages/<pkg>/test/<file>.test.ts
  [--name "unique literal title fragment"] [--hit function] [--miss function] [--out NEW_DIRECTORY]
node scripts/owner-coverage/run.mjs --stdio [--out NEW_DIRECTORY]
node scripts/owner-coverage/run.mjs --verify DIRECTORY`;

export function optionsFor(argv) {
  const string = { type: 'string' }, multiple = { ...string, multiple: true };
  const { values, tokens } = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, tokens: true, options: {
    owner: string, test: string, name: string, hit: multiple, miss: multiple, out: string,
    stdio: { type: 'boolean' }, verify: string, help: { type: 'boolean' },
  } });
  const seen = new Set();
  for (const token of tokens) {
    assert.equal(token.kind, 'option', usage);
    const { name, value } = token;
    if (value !== undefined) assert(value.trim(), 'Empty --' + name);
    if (name !== 'hit' && name !== 'miss') assert(!seen.has(name), 'Repeated --' + name);
    seen.add(name);
  }
  if (values.help || values.verify) {
    assert.equal(seen.size, 1, usage);
    return values;
  }
  const { owner, test, name = null, hit = [], miss = [], out, stdio = false } = values;
  if (stdio) {
    assert([...seen].every(key => ['stdio', 'out'].includes(key)), usage);
    return { out, selection: { stdio, owner: 'packages/language-server/src/handlers/diagnostics.ts',
      test: 'packages/language-server/test/integration/diagnostic-pull-lifecycle.test.ts', name, hit, miss } };
  }
  assert(owner && test, usage);
  assert.equal(new Set([...hit, ...miss]).size, hit.length + miss.length, 'Duplicate function witness');
  return { out, selection: { stdio, owner, test, name, hit, miss } };
}

function prepare(selection) {
  if (selection.stdio) {
    assert.deepEqual(selection, optionsFor(['--stdio']).selection, 'Not the stdio calibration selection');
  }
  const vitest = version('vitest');
  assert.equal(version('@vitest/coverage-v8'), vitest, 'Vitest and V8 provider versions differ');
  const owner = inspectOwner(root, selection.owner);
  const test = inspectTest(root, selection.test);
  const entry = selection.stdio ? inspectOwner(root, 'packages/language-server/src/main.ts') : null;
  return { node: process.version, typescript: version('typescript'), vitest, selection, owner, test, entry };
}

function freshDirectory(out) {
  if (!out) {
    const parent = path.join(root, '.temp', 'owner-coverage');
    mkdirSync(parent, { recursive: true });
    return mkdtempSync(path.join(realpathSync(parent), 'run-'));
  }
  const full = path.resolve(out);
  const dest = path.join(realpathSync(path.dirname(full)), path.basename(full));
  const relative = path.relative(path.join(root, 'coverage'), dest);
  assert(relative.startsWith('..' + path.sep) || path.isAbsolute(relative), 'Do not write inside coverage/');
  mkdirSync(dest);
  return realpathSync(dest);
}

function write(file, value) {
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
}

function collect(selection, out) {
  const request = prepare(selection);
  const directory = freshDirectory(out);
  console.error('Owner coverage:', directory);
  write(path.join(directory, 'request.json'), request);
  const { source, emitted } = request.owner;
  const env = {
    ...process.env,
    NODE_DISABLE_COMPILE_CACHE: '1',
    AURELIA_OWNER_RUN: JSON.stringify({ directory, source, emitted, test: selection.test }),
  };
  delete env.AURELIA_LS_STDIO_COVERAGE_DIRECTORY;
  delete env.NODE_V8_COVERAGE;
  delete env.AURELIA_LS_TEST_SERVER;
  if (selection.stdio) Object.assign(env, stdioEnv(directory), {
    AURELIA_LS_TEST_SERVER: path.resolve(root, request.entry.emitted),
  });
  const args = [path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs'), 'run',
    '--config', path.join(import.meta.dirname, 'vitest.config.mjs'), '--maxWorkers=1', '--no-file-parallelism',
    '--reporter=json', '--outputFile', path.join(directory, 'tests.json')];
  if (selection.name) args.push('-t', selection.name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'));
  const child = spawnSync(process.execPath, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 2, 2] });
  if (child.error) throw child.error;
  const { pid, status, signal } = child;
  write(path.join(directory, 'launch.json'), { pid, status, signal });
  assert(status === 0 && signal === null, 'Vitest failed; see tests.json or stderr');
  const result = evaluate(directory, false);
  write(path.join(directory, 'receipt.json'), result);
  return { directory, ...result };
}

// Re-read and reconcile the actual evidence, not just the saved success flag.
// Local consistency check, not a signature from a trusted external verifier.
function evaluate(directory, replay) {
  const digests = {};
  const read = name => {
    const file = path.join(directory, name);
    const stat = lstatSync(file);
    assert(stat.isFile() && stat.nlink === 1, 'Expected a private regular file: ' + name);
    const bytes = readFileSync(file);
    digests[name] = createHash('sha256').update(bytes).digest('hex');
    return JSON.parse(bytes);
  };
  const request = read('request.json');
  const { selection, owner } = request;
  const expected = ['request.json', 'launch.json', 'tests.json', 'report', 'worker.json', 'execution.json'];
  if (selection.stdio) expected.push('stdio');
  if (replay) expected.push('receipt.json');
  assert.deepEqual(readdirSync(directory).sort(), expected.sort(), 'Missing or extra coverage artifacts');
  const report = path.join(directory, 'report');
  assert(lstatSync(report).isDirectory(), 'Expected report directory');
  assert.deepEqual(readdirSync(report), ['coverage-summary.json'], 'Missing or extra Vitest reports');
  assert(isDeepStrictEqual(request, prepare(selection)), 'Coverage input or version drift');
  const launch = read('launch.json'), tests = read('tests.json');
  const cases = checkTests(root, selection, tests);
  const worker = checkExecution(root, selection, owner, launch, read('worker.json'), read('execution.json'),
    read('report/coverage-summary.json'), tests.coverageMap);
  const stdio = selection.stdio ? readStdio(directory, root) : null;
  if (stdio) {
    assert.equal(stdio.workerPid, worker.pid, 'Wrong stdio parent');
    read('stdio/parent.json');
  }
  return { schema: 'owner-coverage/1', selection, cases, worker, stdio, digests };
}

export function verifyCoverage(dir) {
  assert(lstatSync(dir).isDirectory(), 'Expected coverage directory');
  const directory = realpathSync(dir);
  const result = evaluate(directory, true);
  const receipt = path.join(directory, 'receipt.json');
  const stat = lstatSync(receipt);
  assert(stat.isFile() && stat.nlink === 1, 'Expected a private regular receipt');
  assert(isDeepStrictEqual(JSON.parse(readFileSync(receipt)), result), 'Coverage receipt mismatch');
  return { directory, ...result };
}

if (isCliEntry(import.meta)) {
  try {
    const { help, selection, out, verify } = optionsFor(process.argv.slice(2));
    if (help) console.log(usage);
    else console.log(JSON.stringify(verify ? verifyCoverage(verify) : collect(selection, out), null, 2));
  } catch (error) {
    console.error('Owner coverage unavailable:', error.message);
    process.exitCode = 1;
  }
}
