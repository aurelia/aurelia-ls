import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { instructions, read, sha256 } from './design.mjs';
import { checkAssignment } from './screen.mjs';

export function rows(plan) {
  const cases = [];
  const tickets = new Set();
  const stacks = new Set();
  for (const job of readdirSync(plan.records).sort()) {
    const at = part => path.join(plan.records, job, part);
    if (job.startsWith('stage-')) continue;
    if (!existsSync(at('input.json')) || !existsSync(at('outcome.json')) || !existsSync(at('score.json'))) {
      throw new Error('Unfinished trial or score: ' + job);
    }
    const input = read(at('input.json'));
    checkAssignment(plan, input);
    if (!Object.hasOwn(plan.arms, input.name)) throw new Error('Unexpected condition: ' + job);
    const arm = plan.arms[input.name];
    if (!input.runAgent || input.job !== job || input.prompt !== instructions(input.definition, arm)
      || (arm.digest ?? null) !== input.toolHash || plan.timeout !== input.timeout
      || (input.condition && input.condition !== sha256(JSON.stringify(arm)))) {
      throw new Error('Condition changed: ' + job);
    }
    stacks.add(JSON.stringify([input.client, input.clientHash, input.kitHash]));
    const score = read(at('score.json'));
    if (!score.ticket || tickets.has(score.ticket)) throw new Error('Missing or duplicate ticket: ' + job);
    tickets.add(score.ticket);
    const outcome = read(at('outcome.json'));
    const answer = readFileSync(at('answer.md'), 'utf8');
    if (sha256(answer) !== score.answerDigest || input.definition.sourceDigest !== score.sourceDigest) {
      throw new Error('Artifact drift: ' + job);
    }
    const raw = existsSync(at('trace.jsonl')) ? readFileSync(at('trace.jsonl'), 'utf8') : '';
    if (outcome.traceHash && outcome.traceHash !== sha256(raw)) throw new Error('Trace changed: ' + job);
    if (outcome.inputHash && outcome.inputHash !== sha256(readFileSync(at('input.json')))) throw new Error('Inputs changed: ' + job);
    const trace = raw.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
    cases.push({ input, score, outcome, answer, trace });
  }
  if (stacks.size > 1) throw new Error('Mixed client builds or package kits in one report');
  return cases;
}

// Do not compare unequal task mixes, or a variant with a different set of
// documents under one arm. A fixed schedule also catches a whole missing block.
export function blocks(cases, arms, jobs) {
  if (jobs) {
    const observed = new Set(cases.map(row => row.input.job));
    if (cases.length !== jobs.length || !jobs.every(job => observed.has(job))) {
      throw new Error('Assigned screen incomplete or contains unassigned trials');
    }
  }
  const groups = new Map();
  for (const { input } of cases) {
    const key = [input.task, input.variant, input.rep].join('.');
    const group = groups.get(key) ?? [];
    group.push(input);
    groups.set(key, group);
  }
  return [...groups].map(([key, group]) => {
    const inputs = new Set(group.map(row => JSON.stringify([row.definition.sourceDigest, row.definition.prompt, row.initial.docs])));
    const sequence = group.sort((a, b) => a.started.localeCompare(b.started)).map(row => row.name);
    if (inputs.size !== 1 || sequence.length !== arms.length || !arms.every(name => sequence.includes(name))) {
      throw new Error('Unmatched conditions for ' + key);
    }
    return { key, sequence };
  });
}

// This is an identity mask, not a guarantee of blinding. Participants can
// describe their own workflow. Review such cases explicitly.
export function packet({ input, score, answer }) {
  const body = answer.replaceAll(input.root, '<app>').replaceAll(input.root.replaceAll('\\', '/'), '<app>')
    .replace(/\b(?:au-mcp|au-query|au-tasks)(?:\.js)?\b|\baurelia_[\w_]+|\bMCP\b|\bCLI\b|\bAGENTS\.md\b/giu, '[tool]');
  return {
    id: score.ticket, task: input.task, prompt: input.definition.prompt,
    criteria: score.review.filter(c => c.id !== 'trace').map(({ id, criterion }) => ({ id, criterion })),
    response: body,
  };
}

export function verdict({ score }, decisions) {
  const misses = [...score.blockers];
  const pending = [];
  for (const criterion of score.review) {
    const vote = decisions[score.ticket]?.[criterion.id];
    if (vote === false) misses.push(criterion.id);
    else if (vote !== true) pending.push(criterion.id);
  }
  return { status: misses.length ? 'fail' : pending.length ? 'review' : 'pass', misses, pending };
}

export function report(cases, decisions = {}) {
  const data = cases.map(row => {
    const { input, score, outcome, trace } = row;
    const { name: arm, task, rep, variant } = input;
    const tool = trace.find(e => e.type === 'mcp_tool_call' || e.type === 'mcp_started');
    const cliCalls = trace.filter(e => e.type === 'command_execution'
      && /\bau-query(?:\.js)?\b/u.test(e.command)).length;
    return {
      ticket: score.ticket, arm, task, rep, variant,
      ...verdict(row, decisions), ...outcome.metrics, cliCalls, elapsed: outcome.elapsed,
      deterministicChecksPassed: score.blockers.length === 0,
      unreadable: outcome.unreadable, stdinFailure: outcome.stdinFailure,
      firstTool: tool?.tool ?? null, timedOut: outcome.timedOut, completed: outcome.turnCompleted,
      approvals: outcome.approvalFailures, changed: score.changed,
      source: score.sourceDigest, answer: score.answerDigest,
    };
  });
  const result = {};
  const variants = new Set(data.map(row => row.variant));
  if (variants.size > 1) throw new Error('Keep main and holdout trials in separate reports');
  for (const arm of new Set(data.map(row => row.arm))) {
    const part = data.filter(row => row.arm === arm);
    const count = status => part.filter(row => row.status === status).length;
    const sum = key => part.every(row => Number.isSafeInteger(row[key]))
      ? part.reduce((total, row) => total + row[key], 0) : null;
    result[arm] = {
      attempted: part.length, passed: count('pass'), failed: count('fail'), ungraded: count('review'),
      deterministicChecksPassed: part.filter(row => row.deterministicChecksPassed).length,
      usedMcp: part.filter(row => row.mcpCalls > 0).length,
      attemptedMcp: part.filter(row => row.firstTool != null).length,
      mentionsCliInCommand: part.filter(row => row.cliCalls > 0).length,
      incomplete: part.filter(row => !row.completed || row.unreadable || row.stdinFailure).length,
      input: sum('input'), cached: sum('cached'), output: sum('output'),
      commands: sum('commands'), mcpCalls: sum('mcpCalls'), mcpErrors: sum('mcpErrors'),
    };
  }
  return { summary: result, data };
}
