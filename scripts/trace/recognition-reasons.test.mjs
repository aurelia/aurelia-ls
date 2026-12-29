import test from 'node:test';
import assert from 'node:assert/strict';
import { markRecognition, recognitionKeys } from './recognition-reasons.mjs';

// Static, synthetic guard only. No project files or user-supplied code.
const key = 'configuration/app-world-project-pass';
const example = `
export const reasons = [];
export class Example {
  prepareCompiler(templatePass, catalog = false) {
    const preTemplateLocus = 1;
    const previous = this.ownership?.preTemplate
      ?? (this.incumbent?.templates.runtimeScope != null ? this.incumbent.preTemplate : null);
    if (previous != null
      && (!previous.appWorld.framework?.pendingSpelling?.size
        || (!this.includeCompilerOccurrencePrecedents && this.support.buildCompilerTarget == null))
      && previous.project.inputGeneration === this.project.inputGeneration
      && previous.project.observedRevision === this.project.observedRevision
      && previous.nominatedEntry == null && this.nominatedEntry == null
      && previous.evaluationGeneration === this.evaluationGeneration
      && previous.conventionToolingEvaluationGeneration === this.conventionToolingEvaluation.generation
      && previous.typeSystemGeneration === this.typeSystemProject) {
      const plan = templatePass.reuseAppPlan();
      if (plan) {
        const staged = this.staged;
        if (staged) {
          const installed = this.install;
          if (installed || this.publication.tryCarryChild(preTemplateLocus) != null) {
            return 'previous';
          }
        }
      }
    }
    const preTemplateInputs = this.project.inputGeneration.createReadScope('aurelia-app-analysis:pre-template');
    return 'fresh';
  }
}`;
const render = name => 'reasons.push(' + JSON.stringify(name) + ');';
test('the first failed recognition gate or actual handoff is reported once, never a later failing condition', async () => {
  const js = markRecognition(key, example, render);
  const { Example, reasons } = await import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
  for (const reason of ['no-offer','unscoped','pending-spelling','input-generation','project-revision',
    'nominated-entry','evaluation','tooling','checker','plan','declarations','publication','installed','carried']) {
    reasons.length = 0;
    const inputGeneration = { createReadScope() {} };
    let carries = 0;
    const app = Object.assign(new Example(), {
      project: { inputGeneration, observedRevision: 1 },
      support: { buildCompilerTarget: {} },
      evaluationGeneration: 1, conventionToolingEvaluation: { generation: 1 }, typeSystemProject: 1,
      staged: reason !== 'declarations', install: reason === 'installed',
      publication: { tryCarryChild() { carries++; return reason === 'carried' ? {} : null; } },
    });
    const earlier = {
      project: {
        inputGeneration: reason === 'input-generation' ? {} : inputGeneration,
        get observedRevision() {
          assert.notEqual(reason, 'input-generation');
          return reason === 'project-revision' ? 0 : 1;
        },
      },
      appWorld: { framework: { pendingSpelling: { size: Number(reason === 'pending-spelling') } } },
      nominatedEntry: reason === 'nominated-entry' ? {} : null,
      evaluationGeneration: reason === 'evaluation' ? 0 : 1,
      conventionToolingEvaluationGeneration: reason === 'tooling' ? 0 : 1,
      typeSystemGeneration: reason === 'checker' ? 0 : 1,
    };
    if (reason !== 'no-offer') app.incumbent = {
      templates: { runtimeScope: reason === 'unscoped' ? null : {} }, preTemplate: earlier,
    };
    const result = app.prepareCompiler({ reuseAppPlan: () => reason === 'plan' ? null : {} });
    assert.equal(result, reason === 'installed' || reason === 'carried' ? 'previous' : 'fresh');
    assert.equal(carries, Number(reason === 'publication' || reason === 'carried'));
    assert.deepEqual(reasons, ['recognition.' + reason]);
  }
});

test('rejects guard or admission drift while leaving unrelated sources untouched', () => {
  assert.deepEqual(recognitionKeys, [key]);
  assert.equal(markRecognition('other', example, render), example);
  for (const text of [
    example + example,
    example.replace('&& previous.nominatedEntry', '&& this.extra && previous.nominatedEntry'),
    example.replace('runtimeScope != null', 'runtimeScope === null'),
    example.replace('if (staged)', 'if (other)'),
    example.replace('this.publication.tryCarryChild', 'other'),
    markRecognition(key, example, render),
  ]) assert.throws(() => markRecognition(key, text, render), /Recognition hook drift/);
});
