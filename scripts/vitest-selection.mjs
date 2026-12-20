import { realpathSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

// Vitest file filters are OR-ed substrings. An existing sibling can hide a
// misspelled or excluded file; preflight alone cannot tell what Vitest ran.
function identity(file) {
  return realpathSync.native(path.resolve(file));
}

export function selectionPlan({ filter, options }) {
  const root = path.resolve(options.root ?? ".");
  const files = [];
  for (const selector of filter) {
    const file = selector.replace(/:\d+$/u, "");
    if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/iu.test(file) || /[*?]/u.test(file)) continue;
    const candidate = path.resolve(root, file);
    if (statSync(candidate, { throwIfNoEntry: false })?.isFile()) {
      files.push({ selector, id: identity(candidate) });
    } else if (path.basename(file) === file) {
      // A bare basename can target a file several directories below root.
      files.push({ selector, basename: file });
    } else {
      throw new Error(`Missing explicit Vitest file: ${selector} (root ${root})`);
    }
  }
  if (!files.length) return null;
  return {
    root, files, onlyFiles: files.length === filter.length,
    sharded: Boolean(options.shard),
    subset: Boolean(options.changed != null || options.exclude?.length || options.project?.length),
    focused: options.testNamePattern != null || files.some(({ selector }) => /:\d+$/u.test(selector)),
    allowEmpty: options.passWithNoTests === true,
  };
}

// A reporter, not a reconstruction from console lines or Vitest's disk cache.
// In Vitest 4 run-start still includes the other shards. Queue events identify
// the modules actually selected for this worker pool, before test outcomes.
export default class SelectionReporter {
  selected = [];

  onTestRunStart(specifications) {
    this.discovered = specifications.map(spec => identity(spec.moduleId));
  }

  onTestModuleQueued(module) {
    this.selected.push(identity(module.moduleId));
  }

  onTestRunEnd(modules, _errors, reason) {
    const completed = modules.map(module => ({
      file: identity(module.moduleId),
      state: module.state(),
      tests: Array.from(module.children.allTests(), test => ({ name: test.fullName, state: test.result().state })),
    }));
    writeFileSync(process.env.AURELIA_LS_VITEST_SELECTION, JSON.stringify({
      reason, discovered: this.discovered, selected: this.selected, completed,
    }), { flag: "wx" });
  }
}

export function verifySelection(plan, { reason, discovered, selected, completed }) {
  const relative = file => path.relative(plan.root, file).split(path.sep).join("/");
  const matches = (file, request) => request.id === file || request.basename === path.basename(file);
  const omitted = plan.files.filter(request => !discovered.some(file => matches(file, request)));
  const deferred = discovered.filter(file => !selected.includes(file));
  const errors = [];
  if (reason !== "passed") errors.push(`Vitest ended: ${reason}`);
  if (!plan.subset) {
    for (const { selector } of omitted) errors.push(`File not selected: ${selector}`);
  }
  if (plan.onlyFiles) {
    for (const file of discovered) {
      if (!plan.files.some(request => matches(file, request))) errors.push(`Unexpected file: ${relative(file)}`);
    }
  }
  if (!plan.sharded) {
    for (const file of deferred) errors.push(`Not queued: ${relative(file)}`);
  }
  const finished = completed.map(row => row.file);
  for (const file of selected) {
    if (!discovered.includes(file)) errors.push(`Not discovered: ${relative(file)}`);
    const index = finished.indexOf(file);
    if (index < 0) errors.push(`No completion: ${relative(file)}`);
    else finished.splice(index, 1);
  }
  for (const file of finished) errors.push(`Unselected result: ${relative(file)}`);
  const executed = [];
  const skipped = [];
  for (const { file, state, tests } of completed) {
    const name = relative(file);
    if (!["passed", "skipped"].includes(state)) errors.push(`${state} module: ${name}`);
    if (!tests.length && state !== "skipped" && !plan.allowEmpty) errors.push(`No test cases: ${name}`);
    const ran = tests.filter(test => test.state === "passed" || test.state === "failed");
    const skips = tests.filter(test => test.state === "skipped");
    if (ran.length + skips.length !== tests.length) errors.push(`Unfinished tests: ${name}`);
    if (ran.length) executed.push({ file: name, count: ran.length, ...(plan.focused && { tests: ran.map(test => test.name) }) });
    if (skips.length || state === "skipped") skipped.push({ file: name, tests: skips.map(test => test.name) });
  }
  if (!executed.length && !plan.allowEmpty && selected.length && (plan.focused || !skipped.length)) {
    errors.push("No tests executed for the requested selection.");
  }
  return {
    requested: plan.files.map(f => f.selector),
    selected: selected.map(relative),
    deferred: deferred.map(relative),
    executed, skipped, omitted: omitted.map(f => f.selector), errors,
  };
}
