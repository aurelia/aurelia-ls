// Diagnostic sibling only. Distinguish an attempted proof, a fresh child
// prepared with replacement declarations, and its owning run actually committing.
// No key, read, application identity or subject is copied into the recording.
import assert from 'node:assert/strict';

export const renewalReasons = {
  keys: ['configuration/app-world-project-pass', 'configuration/app-analysis-computation',
    'kernel/computation-lifecycle', 'resources/template-renewal', 'kernel/publication',
    'resources/resource-recognition-project-pass'],
  instrument(key, body, mark) {
    const replace = (anchor, value) => {
      assert.equal(body.split(anchor).length, 2, 'Renewal hook drift: ' + key + ' ' + anchor.slice(0, 60));
      body = body.replace(anchor, () => value);
    };
    const after = (anchor, value) => replace(anchor, anchor + '\n' + value);
    const before = (anchor, value) => replace(anchor, value + '\n' + anchor);
    const reject = (condition, indent, reason, result) => {
      const statement = 'return ' + result + ';';
      replace(condition + '\n' + ' '.repeat(indent) + statement,
        condition + ' { ' + mark(reason) + ' ' + statement + ' }');
    };

    if (key === 'configuration/app-world-project-pass') {
      before('const renewed = previous && this.tryRenewResources(',
        'if (!previous) { ' + mark('renewal.absent') + ' }');
      after('tryRenewResources(locus, previous, app, tooling, deferSpelling) {', mark('renewal.attempt'));
      // Keep short-circuit order. In particular, do not inspect bindings on
      // a request which was already ineligible by generation or target.
      const gates = [
        ['current === previous.project.inputGeneration || this.support.buildCompilerTarget != null', 'policy'],
        ['!previous.resources.canRenew', 'recognition'],
        ['previous.project.observedRevision !== this.project.observedRevision', 'revision'],
        ['previous.nominatedEntry || this.nominatedEntry', 'entry'],
        ['previous.conventionTransformAdmissions.length || this.conventionTransformAdmissions.length', 'transforms'],
        ['previous.conventionToolingEvaluationGeneration !== this.conventionToolingEvaluation.generation', 'tooling'],
        ['previous.typeSystemGeneration !== this.typeSystemProject', 'checker'],
        ['previous.framework.profile !== this.frameworkProfile', 'profile'],
        ['previous.packageCapture.deferSpelling !== deferSpelling', 'spelling'],
      ];
      replace('if (' + gates.map(([condition]) => condition).join('\n            || ') + ')\n            return null;',
        gates.map(([condition, reason]) =>
          'if (' + condition + ') { ' + mark('renewal.refused.' + reason) + ' return null; }').join('\n'));
      for (const [condition, reason, indent = 12, result = 'null'] of [
        ['if (!prior || !prior.includes(previous.evaluationGeneration))', 'predecessor'],
        ['if (!grant)', 'evaluation', 16],
        ['allowed.get(old.sourceFile) !== source.sourceFile);\n        }))', 'sources'],
        ["if (text == null || typeof input.value !== 'string')", 'html', 16],
        ['if (!changed.size || [...imported].some(file => !changed.has(file)))', 'coverage'],
        ['if (packages.graph !== capture.graph)', 'packages'],
        ['if (!result)', 'definitions', 12, 'reject()'],
        ['else if (seen.get(next.readKey) !== next.observedRevision)', 'inputs', 16, 'reject()'],
        ['if (!this.publication.tryReissueChild(locus, replacements, updates, [], read => current.rebaseComputationRead(read)))',
          'kernel', 12, 'reject()'],
      ]) reject(condition, indent, 'renewal.refused.' + reason, result);
      before('for (const { before, after } of grant) {', mark('renewal.html-grant', 'grant.length'));
      before('return { resources: result.resources, packages };', mark('renewal.reissued'));
      after('publishResources(locus, read) {', mark('renewal.fresh'));

      // A graph can be reconstructed after refusal even when no resources
      // carry. Count each call, including retries in the same request.
      after('const prior = previous?.packageCapture;',
        'if (prior) { ' + mark('packages.attempt') + ' } else { ' + mark('packages.absent') + ' }');
      const accept = 'return { ...prior, inputs: current };';
      replace('if (current.length === prior.inputs.length)\n                ' + accept + '\n        }',
        'if (current.length === prior.inputs.length) { ' + mark('packages.reused') + ' ' + accept + ' }\n'
        + mark('packages.refused.inputs') + '\n        } else if (prior) { ' + mark('packages.refused.context') + ' }');
      before('return { graph, inputs: scope.readRegisteredInputs(), factories, webpack, deferSpelling };', mark('packages.built'));
    }

    if (key === 'resources/resource-recognition-project-pass') {
      // Replaying is real recognition work. Count the drivers entered, not
      // the planned set, even if a later definition or environment refuses.
      before('const active = !packages.sources.size && !activity.blocked',
        '{ const __recorded = activity.reads.length; ' + mark('active.recorded', '__recorded') + ' }');
      after('const active = new RecognitionActivity();', 'let __drivers = 0; try {');
      after('active.driver = source.moduleKey;', '__drivers++;');
      after('&& calls.every((node, at) => node === row.calls[at]);\n        });', [
        '} finally {',
        mark('active.source', '__drivers'),
        'const __operations = active.reads.length;',
        mark('active.operation', '__operations'),
        '}',
      ].join('\n'));
    }

    if (key === 'resources/template-renewal') {
      reject('if (before.activeConsumers && !verifyActiveConsumers(before.activeConsumers, project, sources, current))',
        8, 'definitions.consumers', 'null');
      reject('if (seen.size !== changed.size)', 8, 'definitions.unmatched', 'null');
      reject('const fresh = bindings(source);\n            if (!fresh)', 16, 'definitions.callables', 'null');
      reject('|| prior.contributions.length !== 1 || prior.contributions[0].template !== prior.template)',
        20, 'definitions.template', 'null');
      before('return { resources, records, definitions };',
        mark('definitions.replaced', 'definitions.length') + mark('definitions.resized', 'records.length'));
    }

    if (key === 'configuration/app-analysis-computation') {
      before('return attempt(false);', mark('renewal.retry-fresh'));
      after('if (committedGeneration != null) {', mark('app.accepted'));
      after('const generation = authority.acceptOwnership(run, candidate);', mark('app.ownership-accepted'));
    }

    if (key === 'kernel/publication') {
      // Compiler siblings can ask for one owner many thousands of times.
      // Count only completed snapshot lookups and preview requests. Keep
      // the counters local to their candidate, including aborted runs.
      after('export class StagedKernelPublicationContext {',
        '#traceCounts = { repeats: 0, snapshots: 0, previews: 0, batches: 0 };');
      replace('if (previousRead)\n            return previousRead;',
        'if (previousRead) { this.#traceCounts.repeats++; return previousRead; }');
      after('this.ownerBase.set(ownerHandle, result);', 'this.#traceCounts.snapshots++;');
      after('toDecisionPreviewCandidate(label, targets, prospectiveCarry = null, installRecords = false) {',
        'this.#traceCounts.previews++; if (installRecords) this.#traceCounts.batches++;');
      after('this.candidateBindingsFinished = true;', [
        'const __counts = this.#traceCounts;',
        'if (__counts.repeats || __counts.snapshots) {',
        mark('materializations.repeats', '__counts.repeats'), mark('materializations.snapshots', '__counts.snapshots'), '}',
        'if (__counts.previews) {', mark('preview.requests', '__counts.previews'),
        mark('preview.record-batches', '__counts.batches'), '}',
      ].join('\n'));
    }

    if (key === 'kernel/computation-lifecycle') {
      // A later commit in this request need not be the same run. A weak
      // identity match also covers a discarded, replaced or retried attempt.
      before('export class ComputationRun {', 'const __reissued = new WeakSet();');
      after('tryReissueChild(locus, replacements, changed, additional, rebaseRead) {',
        mark('reissue.changed', 'changed.length') + mark('reissue.additional', 'additional.length'));
      for (const [condition, reason, indent = 12] of [
        ['if (!prior || !this.hasClosedWriters(prior))', 'predecessor'],
        ['|| outputs.some(output => this.registry.childProducerFor(output.readKey) !== prior.childId))', 'occupancy'],
        ['if (updates.size !== changed.length)', 'duplicates', 16],
        ['|| SealedComputationRead.hasKernelRebaseAuthority(SealedComputationRead.sourceOf(replacement)))', 'authority', 24],
        ['if (next.domain !== read.domain || next.readKey !== read.readKey || !include(next))', 'changed', 24],
        ['if (!this.readsByKey.has(next.readKey) && !next.validate().isCurrent)', 'validation', 24],
        ['if (!next || !include(next))', 'rebase', 24],
        ['if (updates.size)', 'missing', 16],
        ['|| !include(next) || (!this.readsByKey.has(next.readKey) && !next.validate().isCurrent))', 'additional', 20],
        ['if (!unchanged)', 'payload'],
      ]) reject(condition, indent, 'reissue.refused.' + reason, 'false');
      after('this.publications.carryFrom(prior.childId, unchanged);\n        });', '__reissued.add(this);');
      after('this.registry.finishRun(this);', 'if (__reissued.delete(this)) { if (committed) { '
        + mark('reissue.committed') + ' } else { ' + mark('reissue.not-committed') + ' } }');
    }
    return body;
  },
};
