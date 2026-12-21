import path from 'node:path';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  createSemanticRuntime, NodeSemanticRuntimeProjectInputHost, SemanticAppQueryKind, SemanticRuntimeProjectInputAuthority,
  type SemanticTemplateCodeActionsResult, type SemanticTemplateCursorInfoResult, type SemanticTemplateReferencesResult, type SemanticTemplateRenameResult,
} from '../src/index.js';

const root = path.resolve(import.meta.dirname, '../fixtures/pressure/app-pattern-minimal-app');
const html = path.join(root, 'src/app.html');
const ts = path.join(root, 'src/app.ts');

async function appFor(template: string, fields: string, unknown: boolean | 'alternate' | 'explicit-freeze' = true) {
  const script = readFileSync(ts, 'utf8').replace("message = 'Hello semantic runtime';", fields);
  const files = new Map([[html, template], [ts, script]]);
  if (unknown === 'explicit-freeze') files.set(path.join(root, 'aurelia.project.json'),
    JSON.stringify({ version: 2, frameworkProfile: 'freeze-5ca34bb1f0' }));
  class Host extends NodeSemanticRuntimeProjectInputHost {
    override readFile(file: string) {
      const current = super.readFile(file);
      if (current && unknown === 'alternate' && file.replaceAll('\\', '/').endsWith('/template-compiler/dist/esm/index.dev.mjs')) {
        return current + '\n/* altered dev output */';
      }
      if (current && unknown === true && file.replaceAll('\\', '/').endsWith('/template-compiler/package.json')) {
        const manifest = JSON.parse(current);
        if (manifest.name === '@aurelia/template-compiler') return JSON.stringify({ ...manifest, version: '9.0.0' });
      }
      return current;
    }
  }
  const runtime = await createSemanticRuntime({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new Host({
      readFile: f => files.get(path.resolve(f)), fileExists: f => files.has(path.resolve(f)) || undefined,
    })),
  });
  const app = await runtime.openApp({ analysisDepth: 'binding-observation' });
  function cursor(file: string, marker: string) {
    const source = files.get(file)!;
    const offset = source.indexOf(marker);
    if (offset < 0) throw new Error('Missing ' + marker);
    const prefix = source.slice(0, offset + 1).split('\n');
    return { filePath: file, offset: offset + 1, line: prefix.length - 1, character: prefix.at(-1)!.length };
  }
  const rename = (file: string, marker: string, newName?: string) => app.ask({
    kind: file === ts ? SemanticAppQueryKind.TemplateRenameFromTypeScript : SemanticAppQueryKind.TemplateRename,
    cursor: cursor(file, marker), newName,
  }).value as SemanticTemplateRenameResult;
  const refs = (file: string, marker: string, size = 100) => {
    const result = app.ask({ kind: SemanticAppQueryKind.TemplateReferences, cursor: cursor(file, marker), page: { size } });
    return { coverage: result.coverage, ...result.value as SemanticTemplateReferencesResult };
  };
  const lookup = (marker: string) => {
    const result = app.ask({ kind: SemanticAppQueryKind.TemplateCursorInfo, cursor: cursor(html, marker) });
    return { coverage: result.coverage, ...result.value as SemanticTemplateCursorInfoResult };
  };
  const actions = (marker: string) => (app.ask({
    kind: SemanticAppQueryKind.TemplateCodeActions, cursor: cursor(html, marker),
  }).value as SemanticTemplateCodeActionsResult).rows;
  return { app, rename, refs, lookup, actions, dispose: () => runtime.retireWorkspaceIncarnation() };
}

const stop = { status: 'not-available', reason: 'unresolved-candidates', edits: [] };
const body = '<let gate_code.bind="gate" stable-name.bind="gate"></let>';
test('a disputed let token and its possible script owner share an edit blocker, not a declaration', async () => {
  const { lookup, refs, rename, dispose } = await appFor(body + '<p>${gateCode} / ${stableName}</p>',
    "gate = 'A4'; gateCode = 'H9';");
  try {
    const editBlocker = 'let-target-unverified';
    for (const marker of ['gate_code.bind', 'gateCode}']) {
      const info = lookup(marker);
      expect(info).toMatchObject({ uncertainty: { category: editBlocker }, selectedMember: null });
      expect.soft(refs(html, marker, 0)).toMatchObject({
        coverage: 'open', displayText: info.displayText, editBlocker, targetSource: null, rows: [],
      });
      expect(rename(html, marker, 'spare')).toMatchObject({
        ...stop, displayText: info.displayText, editBlocker, activeSource: info.activeSource,
      });
    }
    expect.soft(refs(ts, 'gateCode =')).toMatchObject({ coverage: 'open', editBlocker });
    expect(refs(html, 'stableName}')).not.toHaveProperty('editBlocker');
    expect(rename(html, 'stableName}', 'badge')).toMatchObject({ status: 'available' });
  } finally { dispose(); }
}, 90_000);

test('do not offer to declare a VM member where the other compiler sees a local', async () => {
  const { actions, dispose } = await appFor(body + '<p>${gateCode} / ${ordinaryMissing}</p>', "gate = 'A4';");
  try {
    expect(actions('ordinaryMissing}').map(row => row.title)).toContain("Declare member 'ordinaryMissing' on App");
    expect(actions('gateCode}').map(row => row.title)).not.toContain("Declare member 'gateCode' on App");
  } finally { dispose(); }
}, 90_000);

test('a member rename under a hidden receiver cannot fall through as TypeScript-only', async () => {
  const { rename, dispose } = await appFor(
    '<let gate_info.bind="gate"></let><p>${gateInfo.code}</p>',
    "gate = { code:'A4' }; gateInfo = { code:'H9' }; other = { code:'Y7' };",
  );
  try {
    for (const token of ["code:'H9'", "code:'A4'"]) {
      const request = rename(ts, token, 'label');
      expect(request, request.displayText).toMatchObject(stop);
    }
    expect(rename(ts, "code:'Y7'", 'label').reason).toBe('no-aurelia-references');
  } finally { dispose(); }
}, 90_000);

test('a later let can affect a listener in the same scope; a child scope cannot affect the parent', async () => {
  const { rename, lookup, dispose } = await appFor([
    '<button click.trigger="gateCode = gate"></button>',
    body,
    '<p repeat.for="gateCode of items">${gateCode}</p>',
    '<p>${items.map(gateCode => gateCode)}</p>',
    '<template repeat.for="row of items"><let other_name.bind="row"></let><p>${row}</p></template>',
    '<p>${otherName + gate}</p>',
  ].join('\n'), "gate = 'A4'; gateCode = 'H9'; otherName = 'safe'; items = ['A4'];");
  try {
    expect(rename(ts, 'gateCode =', 'reserveGate')).toMatchObject(stop);
    expect(rename(ts, 'otherName =', 'spare').edits).toHaveLength(2);
    expect(lookup('gateCode}').selectedMember?.name).toBe('gateCode');
    expect(lookup('gateCode)').selectedMember?.name).toBe('gateCode');
  } finally { dispose(); }
}, 90_000);

test('an uncertain let write to the binding context participates even with no later read', async () => {
  const template = '<let to-binding-context gate_code.bind="gate"></let>';
  const { rename, refs, dispose } = await appFor(template,
    "gate = 'A4'; gateCode = 'H9'; spare = 'other';");
  try {
    expect(rename(ts, 'gateCode =', 'reserveGate')).toMatchObject(stop);
    expect(rename(ts, 'spare =', 'gateCode')).toMatchObject(stop);
    expect(rename(ts, 'spare =', 'backup')).toMatchObject({ reason: 'no-aurelia-references' });
    const start = template.indexOf('gate_code');
    const candidateRows = [{ candidateReason: 'target-open', source: { start, end: start + 'gate_code'.length } }];
    expect(refs(ts, 'gateCode =')).toMatchObject({ coverage: 'open', editBlocker: 'let-target-unverified', rows: [], candidateRows });
    expect(rename(ts, 'gateCode =')).toMatchObject({ ...stop, editBlocker: 'let-target-unverified', candidateRows });
    // A proposed spelling can conflict without changing the existing family.
    expect(refs(ts, 'spare =')).not.toHaveProperty('editBlocker');
  } finally { dispose(); }
}, 90_000);

test.each([false, 'alternate'] as const)('a selected spelling is not an edit guarantee across a different dev export: %s', async mode => {
  const { app, rename, dispose } = await appFor(body + '<p>${gateCode}</p>', "gate = 'A4'; gateCode = 'H9';", mode);
  try {
    const rule = app.emission.framework.rules.find(r => r.id === 'let-underscores');
    expect(rule?.state).toBe('enabled');
    expect(Boolean(rule?.unverifiedTarget)).toBe(mode === 'alternate');
    const readings = app.emission.framework.observations.filter(row => row.rule === 'let-underscores');
    expect(readings.map(row => [row.value, row.unverifiedTarget])).toEqual([
      ['gate_code', mode === 'alternate' ? true : undefined],
      ['stableName', undefined],
    ]);
    const plan = rename(ts, 'gateCode =', 'reserveGate');
    if (mode === 'alternate') expect(plan).toMatchObject(stop);
    else expect(plan.edits).toHaveLength(2);
  } finally { dispose(); }
}, 90_000);

test('config alone does not turn an explicit preview reading into edit authority', async () => {
  const { app, rename, lookup, dispose } = await appFor(body + '<p>${gateCode} ${stableName} ${spare}</p>',
    "gate = 'A4'; gateCode = 'H9'; spare = 'other';", 'explicit-freeze');
  try {
    expect(app.emission.framework.rules.find(r => r.id === 'let-underscores')).toMatchObject({
      state: 'enabled', basis: 'explicit', unverifiedTarget: true,
    });
    expect(rename(ts, 'gateCode =', 'reserveGate')).toMatchObject(stop);
    expect(rename(ts, 'spare =', 'gate_code')).toMatchObject(stop);
    expect(rename(ts, 'spare =', 'backup')).toMatchObject({ status: 'available' });
    expect(lookup('gateCode}')).toMatchObject({ selectedMember: null, coverage: 'open' });
    expect(lookup('stableName}').selectedMember?.scopeRole).toBe('let-local');
  } finally { dispose(); }
}, 90_000);

test('guard the selected member of a receiver which may be a let local', async () => {
  const { lookup, rename, dispose } = await appFor(
    '<let gate_info.bind="gate"></let><p>${gateInfo.code}</p>',
    "gate = { code:'A4' }; gateInfo = { code:'H9' };",
  );
  try {
    expect(lookup('code}')).toMatchObject({ selectedMember: null, coverage: 'open' });
    expect(rename(html, 'code}', 'label')).toMatchObject(stop);
  } finally { dispose(); }
}, 90_000);

test('do not use an editor fallback target as proof for let references, navigation or rename', async () => {
  const template = body + '<p>${gateCode} / ${gate_code} / ${safe} / ${stableName}</p>';
  const { app, lookup, refs, rename, dispose } = await appFor(template, "gate = 'A4'; gateCode = 'H9'; gate_code = 'key'; safe = 1;");
  try {
    expect(app.emission.framework.observations.find(row => row.rule === 'let-underscores')?.state).toBe('unknown');
    for (const name of ['gateCode', 'gate_code']) {
      const marker = name + '}';
      for (const [file, token] of [[ts, name + ' ='], [html, marker]] as const) {
        expect(rename(file, token, 'reserveGate')).toMatchObject(stop);
        expect(rename(file, token)).toMatchObject(stop);
        expect(refs(file, token, 0).coverage).toBe('open');
        const result = refs(file, token);
        expect(result.rows.some(row => row.source?.start === template.indexOf(marker))).toBe(false);
      }
      expect(lookup(marker)).toMatchObject({ coverage: 'open', selectedMember: null });
    }
    expect(rename(ts, 'safe =', 'samples').edits).toHaveLength(2);
    expect(lookup('stableName}').selectedMember?.scopeRole).toBe('let-local');
  } finally { dispose(); }
}, 90_000);

test('protect the destination, not just reads of the old member', async () => {
  const { rename, dispose } = await appFor(body + '<p>${reserveGate}</p>', "gate = 'A4'; reserveGate = 'H9';");
  try {
    for (const [f, name] of [[ts, 'reserveGate ='], [html, 'reserveGate}']] as const) {
      for (const target of ['gateCode', 'gate_code']) expect(rename(f, name, target)).toMatchObject(stop);
      expect(rename(f, name, 'other').edits).toHaveLength(2);
    }
  } finally { dispose(); }
}, 90_000);

test('a shadowed member may still be required through parent fallback, including in an assigned control', async () => {
  const { rename, refs, dispose } = await appFor(
    '<main><template repeat.for="lane of lanes"><let gate_code.bind="lane"></let><input value.bind="gate_code"></template></main>',
    "gate_code = 'H9'; lanes = ['A4'];",
  );
  try {
    expect(rename(ts, 'gate_code =', 'newGate')).toMatchObject(stop);
    expect(refs(ts, 'gate_code =')).toMatchObject({ coverage: 'open' });
    const unaffected = rename(ts, 'lanes =', 'platforms');
    expect(unaffected.status, unaffected.displayText).toBe('available');
    expect(unaffected.edits).toHaveLength(2);
  } finally { dispose(); }
}, 90_000);

test('a confirmed local still has a definition and an HTML-safe rename spelling', async () => {
  const { lookup, rename, dispose } = await appFor(
    body + '<p>${gate_code}</p>', "gate = 'A4'; gateCode = 'spare';", false,
  );
  try {
    expect(lookup('gate_code}').selectedMember).toMatchObject({ name: 'gate_code', scopeRole: 'let-local' });
    expect(rename(ts, 'gateCode =', 'reserveGate')).toMatchObject({ reason: 'no-aurelia-references' });
    const plan = rename(html, 'gate_code}', 'reserveGate');
    expect(plan.edits.map(edit => edit.newText)).toEqual(['reserve-gate', 'reserveGate']);
  } finally { dispose(); }
}, 90_000);

test('do not introduce version-dependent spelling into a stable let declaration', async () => {
  const { rename, dispose } = await appFor(
    '<let alias.bind="value"></let><p>${alias}</p>', "value = 'A4';",
  );
  try {
    expect(rename(html, 'alias}', 'new_alias')).toMatchObject(stop);
    const plan = rename(html, 'alias}', 'newAlias');
    expect(plan.edits.map(edit => edit.newText)).toEqual(['new-alias', 'newAlias']);
  } finally { dispose(); }
}, 90_000);
