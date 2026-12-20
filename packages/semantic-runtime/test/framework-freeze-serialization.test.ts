import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { assessFrameworkMigration } from '../src/api/migration-assessment.js';
import { createSemanticRuntime } from '../src/api/runtime.js';
import { FREEZE_PROFILE } from '../src/framework/versions.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { MutableProjectSourceOverlay } from './support/incremental-conformance.js';

test('review storage of scope guards independently of the parser and the writer on the other end', async () => {
  const workspaceRoot = path.resolve(import.meta.dirname, '../fixtures/pressure/ui-virtualization-template-controller');
  const file = path.join(workspaceRoot, 'src/main.ts');
  const config = path.join(workspaceRoot, 'aurelia.project.json');
  const prefix = readFileSync(file, 'utf8');
  const script = prefix + `
    import { Serializer as Write } from '@aurelia/validation';
    import * as v from '@aurelia/validation';
    import type { Serializer as Only } from '@aurelia/validation';
    import { ExpressionParser } from '@aurelia/expression-parser';
    function restore() {
      const ast = new ExpressionParser().parse('run?.()', 'IsProperty');
      const payload = Write.serialize(ast);
      const restored = v.Deserializer['deserialize'](payload);
      const local = { serialize(_: unknown) {}, deserialize(_: string) {} };
      local.serialize(ast);
      (local as unknown as typeof Write).serialize(ast);
      Only.serialize(ast);
      function shadow(Write: typeof v.Serializer) { return Write.serialize(ast); }
      return restored;
    }
  `;
  const overlay = new MutableProjectSourceOverlay();
  overlay.write(file, script);
  const runtime = await createSemanticRuntime({
    workspaceRoot,
    projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost(overlay)),
  });
  try {
    const projectKey = runtime.workspace.projects[0]!.projectKey;
    const review = (compareTo: '2.0.0-rc.0' | '2.0.0-rc.1' | '2.0.0-rc.2' | typeof FREEZE_PROFILE | 'master-af62886741' | 'installed') =>
      assessFrameworkMigration(runtime.frameworkReport({ projectKey, compareTo })).rows
        .filter(row => row.rule === 'validation-scope-guards' && row.source);
    const forward = review(FREEZE_PROFILE);
    expect(forward.map(row => [row.status, row.source!.start])).toEqual([
      ['changed', script.indexOf('serialize(ast)')], ['changed', script.indexOf("'deserialize'")],
    ]);
    expect(forward[0]?.before).toContain('omits');
    expect(forward[1]?.after).toContain('forwards');
    expect(review('master-af62886741').map(row => row.after)).toEqual(forward.map(row => row.after));
    for (const rc of ['2.0.0-rc.0', '2.0.0-rc.1', '2.0.0-rc.2'] as const) {
      expect(review(rc).map(row => row.status)).toEqual(['unchanged', 'unchanged']);
    }
    overlay.write(config, JSON.stringify({ version: 2, frameworkProfile: FREEZE_PROFILE }));
    expect(review(FREEZE_PROFILE).map(row => row.status)).toEqual(['unchanged', 'unchanged']);
    expect(review('installed').map(row => [row.status, row.before, row.after]))
      .toEqual(forward.map(row => ['changed', row.after, row.before]));
    overlay.write(file, prefix + "\nimport type { Serializer } from '@aurelia/validation';");
    expect(review('installed')).toEqual([]);
  } finally { runtime.retireWorkspaceIncarnation(); }
}, 120_000);
