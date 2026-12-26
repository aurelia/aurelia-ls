import { performance } from 'node:perf_hooks';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { ManagedSemanticWorkspaceSession, ManagedSemanticWorkspaceOperationStaleError } from '../src/api/managed-workspace-session.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { ComputationRun } from '../src/kernel/computation-lifecycle.js';
import {
  SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange,
  SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import { observeSemanticRuntimePhase, observeSemanticRuntimePhases, measureSemanticRuntimePhase } from '../src/telemetry/phase.js';
import { normalizeSemanticRuntimeTelemetryOptions } from '../src/telemetry/options.js';
import type { KernelTelemetryReadView } from '../src/kernel/store.js';
import { routerReviewApp } from './support/router-review-app.js';

describe('semantic phase observers', () => {
  test.each(['requested', 'unrelated'] as const)('preserves currentness when a terminal observer changes the %s input', async kind => {
    const app = routerReviewApp();
    const authority = new SemanticRuntimeProjectInputAuthority();
    const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root, projectInputAuthority: authority });
    const requested = path.join(app.root, 'app.html');
    app.save('app.html', 'old');
    let changes = 0;
    let callbacks = 0;
    const stop = observeSemanticRuntimePhases((phase, status) => {
      if (phase !== 'operation-validation' || status !== 'completed' || changes++) return;
      const file = kind === 'requested' ? 'app.html' : 'app.ts';
      app.save(file, 'new');
      authority.advance([new SemanticRuntimeProjectInputChange(
        SemanticRuntimeProjectInputChangeKind.FileValue, path.join(app.root, file),
      )]);
    });
    try {
      const read = () => session.run(({ readSourceText }) => { callbacks++; return readSourceText(requested); });
      if (kind === 'requested') await expect(read()).rejects.toMatchObject({ reason: 'analysis-basis-changed' });
      else await expect(read()).resolves.toBe('old');
      expect(changes).toBe(1);
      expect(callbacks).toBe(1);
      stop();
      await expect(read()).resolves.toBe(kind === 'requested' ? 'new' : 'old');
    } finally {
      stop();
      await session.dispose();
      app.dispose();
    }
  });

  test('brackets real diagnostic work, replaying child timings only after leaving publication', async () => {
    const app = routerReviewApp();
    const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root });
    const request = {
      kind: 'app-diagnostics', sourceFile: { filePath: 'app.html' }, inquiryProfile: 'lsp-diagnostics',
      diagnosticProjection: 'type-projection', appRetention: 'retain-app', includeAuthoringTemplates: true,
    } as const;
    const read = () => session.run(({ runtime }) => runtime.answerAppQuery(request));
    const phases = new Set([
      'app-preflight', 'app-construction', 'app-commit', 'child-preparation',
      'overlay-build', 'overlay-diagnostics', 'operation-validation',
    ]);
    const events: string[] = [];
    const delayed: number[] = [];
    let writing = false;
    let clock = 0;
    const commit = ComputationRun.prototype.commit;
    const prepare = ComputationRun.prototype.prepareChildCommit;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    vi.spyOn(ComputationRun.prototype, 'commit').mockImplementation(function (this: ComputationRun) {
      writing = true;
      try { return commit.call(this); } finally { writing = false; }
    });
    vi.spyOn(ComputationRun.prototype, 'prepareChildCommit').mockImplementation(function (this: ComputationRun, ...args) {
      if (this.locus.kind === 'aurelia-app-analysis') clock += 37;
      return prepare.apply(this, args);
    });
    const observerFailure = observeSemanticRuntimePhases(name => {
      if (phases.has(name)) throw new Error('consumer failure');
    });
    const stop = observeSemanticRuntimePhases((name, status, at?: number) => {
      if (!phases.has(name)) return;
      events.push(`${writing ? 'unsafe:' : ''}${name}:${status}`);
      if (at != null) delayed.push(at);
    });
    try {
      const first = await read();
      expect(first.result).toBe('answered');
      expect(events).toEqual([
        'app-preflight:started', 'app-preflight:completed',
        'app-construction:started', 'app-construction:completed',
        'app-commit:started', 'child-preparation:started', 'child-preparation:completed', 'app-commit:completed',
        'overlay-build:started', 'overlay-build:completed',
        'overlay-diagnostics:started', 'overlay-diagnostics:completed',
        'operation-validation:started', 'operation-validation:completed',
      ]);
      expect(delayed).toEqual([0, 37]);
      events.length = 0;
      const repeated = await read();
      expect(repeated.value).toEqual(first.value);
      expect(events).toEqual([
        'app-preflight:started', 'app-preflight:completed',
        'operation-validation:started', 'operation-validation:completed',
      ]);
      events.length = 0;
      await expect(session.run(async ({ runtime }) => {
        await runtime.answerAppQuery(request);
        app.save('app.html', '<p>Changed before publication</p>');
      })).rejects.toBeInstanceOf(ManagedSemanticWorkspaceOperationStaleError);
      expect(events.slice(-2)).toEqual(['operation-validation:started', 'operation-validation:failed']);
    } finally {
      stop();
      observerFailure();
      vi.restoreAllMocks();
      await session.dispose();
      app.dispose();
    }
  }, 60_000);

  test('a rejected commit and a throw inside child preparation each finish exactly once', async () => {
    const app = routerReviewApp();
    const runtime = await createSemanticRuntime({ workspaceRoot: app.root });
    const events: string[] = [];
    const stop = observeSemanticRuntimePhases((name, status) => {
      if (name === 'app-commit' || name === 'child-preparation') events.push(`${name}:${status}`);
    });
    try {
      const owner = await runtime.openApp();
      const service = runtime.appAnalysisComputations;
      const attempt = service.prepare(owner.project);
      events.length = 0;
      const failure = new Error('cancel during preparation');
      vi.spyOn(ComputationRun.prototype, 'prepareChildCommit').mockImplementationOnce(() => { throw failure; });
      expect(() => attempt.commit()).toThrow(failure);
      expect(events).toEqual(['app-commit:started', 'child-preparation:started', 'child-preparation:failed', 'app-commit:failed']);
      expect(owner.isCurrent()).toBe(true);

      const stale = service.prepare(owner.project);
      app.save('app.html', '<p>Revised before commit</p>');
      events.length = 0;
      expect(stale.commit().committedGeneration).toBeNull();
      expect(events).toEqual(['app-commit:started', 'app-commit:failed']);
    } finally {
      stop();
      vi.restoreAllMocks();
      runtime.retireWorkspaceIncarnation();
      app.dispose();
    }
  }, 60_000);

  test('observes entry before synchronous work and preserves nested failures', () => {
    const events: string[] = [];
    const stop = observeSemanticRuntimePhases((name, status) => { events.push(`${name}:${status}`); });
    const stopBroken = observeSemanticRuntimePhases(() => { throw new Error('observer failure'); });
    const failure = new Error('semantic failure');
    try {
      expect(() => observeSemanticRuntimePhase('static-evaluation', () => {
        expect(events).toEqual(['static-evaluation:started']);
        return measureSemanticRuntimePhase([], 'nested', {} as KernelTelemetryReadView,
          normalizeSemanticRuntimeTelemetryOptions(null, 'fixture'), () => { throw failure; });
      })).toThrow(failure);
      expect(events).toEqual(['static-evaluation:started', 'nested:started', 'nested:failed', 'static-evaluation:failed']);
    } finally {
      stopBroken();
      stop();
    }
    expect(observeSemanticRuntimePhase('retired', () => 42)).toBe(42);
    expect(events).toHaveLength(4);
  });
});
