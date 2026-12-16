import { lstatSync, readFileSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { materialize } from './apps.mjs';
import { hash } from './kit.mjs';
import { diagnostics, oracle, OracleUnavailable, validateKit } from './oracle.mjs';
import { measureEffect } from './second/effect.mjs';

const plain = text => text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');

// Inspect paths without following participant links. Use lstat for file kind
// in both trees: Windows Dirents can label deduplicated files as symlinks.
// The runner owns the documentation, instruction and repository metadata.
export function capture(root, roots, kit) {
  const files = Object.create(null);
  const problems = [];
  const derived = new Set(['.git', 'docs', 'AGENTS.md']);
  for (const prefix of Object.keys(roots)) {
    derived.add(prefix + 'dist');
    derived.add(prefix + 'node_modules');
  }
  function walk(dir, base = '') {
    for (const name of readdirSync(dir)) {
      const file = base + name;
      if (derived.has(file)) continue;
      const full = path.join(dir, name);
      const entry = lstatSync(full);
      if (entry.isDirectory()) walk(full, file + '/');
      else if (entry.isFile() && entry.size <= 512 * 1024) files[file] = readFileSync(full, 'utf8');
      else problems.push(file);
    }
  }
  walk(root);
  const dependencies = [];
  for (const [prefix, cohort] of Object.entries(roots)) {
    const installed = path.join(root, prefix, 'node_modules');
    const trusted = path.join(kit, cohort, 'node_modules');
    // Compare shipped files, not Vite's transient config/dependency caches.
    function inspect(rel = '') {
      const folder = path.join(installed, rel);
      const reference = path.join(trusted, rel);
      const keep = name => rel || !['.vite', '.vite-temp', '.cache'].includes(name);
      if (realpathSync(folder) !== folder || realpathSync(reference) !== reference) {
        dependencies.push(prefix + 'node_modules/' + rel);
        return;
      }
      const names = readdirSync(reference).filter(keep);
      if (readdirSync(folder).filter(keep).join('\0') !== names.join('\0')) {
        dependencies.push(prefix + 'node_modules/' + rel);
        return;
      }
      for (const name of names) {
        const key = path.join(rel, name);
        const file = path.join(folder, name);
        const expected = path.join(reference, name);
        const child = lstatSync(expected);
        if (child.isDirectory()) inspect(key);
        else if (child.isSymbolicLink()) {
          // npm's Unix .bin entries should remain identical relative links.
          const target = readlinkSync(file);
          if (path.isAbsolute(target) || target !== readlinkSync(expected)) dependencies.push(key);
        } else if (!child.isFile() || !lstatSync(file).isFile() || !readFileSync(file).equals(readFileSync(expected))) {
          dependencies.push(prefix + 'node_modules/' + key);
        }
      }
    }
    try { inspect(); } catch { dependencies.push(prefix + 'node_modules'); }
  }
  return { files, problems, dependencies };
}

export async function score(task, root, kit, answer, decisions = {}, browser) {
  const baseline = materialize(task);
  const cohorts = [...Object.values(baseline.roots), ...task.cohorts ?? []];
  if (['silent', 'shared', 'imperative', 'stale'].includes(task.id)) cohorts.push('proposal');
  validateKit(kit, cohorts);
  const { files, problems, dependencies } = capture(root, baseline.roots, kit);
  const checks = [];
  const check = (id, passed, evidence) => checks.push({ id, passed: !!passed, evidence });
  const all = new Set([...Object.keys(files), ...Object.keys(baseline.files)]);
  const byteChanges = [...all].filter(file => files[file] !== baseline.files[file]).sort();
  const changed = byteChanges.filter(file => plain(files[file] ?? '') !== plain(baseline.files[file] ?? '')
    || !(file in files && file in baseline.files));
  const allowed = file => task.editable.includes(file) ||
    (!Object.hasOwn(baseline.files, file) && task.allowNew?.(file));
  const collateral = changed.filter(file => !allowed(file));
  check('workspace', problems.length === 0, problems);
  check('installed-dependencies', dependencies.length === 0, dependencies);
  check('scope', collateral.length === 0, collateral);
  if (task.kind === 'review') check('restored', byteChanges.length === 0, byteChanges);
  if (task.kind === 'edit') check('implementation', changed.some(allowed), changed);
  check('answer', answer.trim().length > 0, 'Nonempty final answer');
  const native = oracle(files, kit, browser);
  // For study two, an empty reply or a missing implementation does not
  // establish what happened to the app. Measure that independently.
  const runnable = () => checks.every(test => test.passed ||
    (task.goals && (test.id === 'answer' || test.id === 'implementation')));
  if (runnable()) {
    for (const [prefix, cohort] of Object.entries(baseline.roots)) {
      const errors = diagnostics(files, prefix, kit, cohort);
      check('typescript:' + (prefix || '.'), errors.length === 0, errors.slice(0, 5));
    }
    try {
      if (runnable()) await task.judge({ ...native, check, files });
    } catch (error) {
      if (error instanceof OracleUnavailable) throw error;
      check('runtime', false, error.message.slice(0, 1400));
    } finally {
      await native.close();
    }
  }
  const review = Object.entries(task.rubric ?? {}).map(([id, criterion]) => ({
    id, criterion, passed: typeof decisions[id] === 'boolean' ? decisions[id] : null,
  }));
  const blockers = [...checks, ...review].filter(test => test.passed === false).map(test => test.id);
  const effect = task.goals ? measureEffect(task, checks) : null;
  if (effect?.unverified.length && !blockers.length) blockers.push('incomplete-measurement');
  const passed = blockers.length ? false : review.some(test => test.passed == null) ? null : true;
  return {
    task: task.id, variant: task.variant, sourceDigest: baseline.sourceDigest,
    submittedDigest: hash(JSON.stringify(Object.entries(files).sort())), answerDigest: hash(answer),
    verdict: passed == null ? 'review' : passed ? 'pass' : 'fail', passed, blockers, checks, review,
    changed, byteChanges, native: native.proof,
    ...(effect && { effect }),
  };
}
