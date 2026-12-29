import { readFileSync, utimesSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import {
  ManagedSemanticWorkspaceSession, type ManagedSemanticWorkspaceOperationReceipt,
} from '../src/api/managed-workspace-session.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';
import { observeSemanticRuntimePhases } from '../src/telemetry/phase.js';
import { deferred } from './support/deferred.js';
import { routerReviewApp } from './support/router-review-app.js';

const template = '<p>${invoice.total} ${invoice.region} ${invoice.missing}</p>';
const owner = `import { customElement, Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({ name: 'invoice-view', template })
export class InvoiceView { invoice!: Invoice; }
`;
const bootstrap = 'new Aurelia().register(StandardConfiguration).app({host:document.body, component:InvoiceView}).start();';
const model = (name: 'Invoice' | 'Archive', type: 'number' | 'string') => `interface ${name} { total: ${type}; region: string }`;

// Neither import scanning nor a change to the user's open document gives
// away which ambient declaration supplies the card. Even the offsets match.
function fixture(onBillingRead?: () => void) {
  const app = routerReviewApp();
  const billing = path.join(app.root, 'billing.d.ts');
  const inputs = new SemanticRuntimeProjectInputAuthority(new NodeSemanticRuntimeProjectInputHost({
    readFile(file) {
      if (path.resolve(file) === billing) onBillingRead?.();
      return undefined;
    },
    fileExists: () => undefined,
  }));
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root, projectInputAuthority: inputs });
  const filePath = path.join(app.root, 'app.html');
  const save = (type: 'string' | 'number', move = false) => {
    for (const [file, owns] of [['billing.d.ts', !move], ['archive.d.ts', move]] as const) {
      app.save(file, model(owns ? 'Invoice' : 'Archive', owns ? type : 'number'));
      utimesSync(path.join(app.root, file), 1_700_000_000, 1_700_000_000);
    }
  };
  app.save('app.html', template);
  app.save('app.ts', owner + bootstrap);
  save('number');
  const base = {
    sourceFilePath: filePath, diagnosticProjection: 'type-projection', analysisDepth: 'binding-observation',
    includeAuthoringTemplates: true, appRetention: 'retain-app',
  } as const;
  const ownership = {
    kind: 'template-document-ownership', sourceFilePath: filePath, inquiryProfile: 'lsp-cursor',
    includeOwnershipAnalysisKind: true, analysisDepth: 'runtime-topology', templateAnalysisBreadth: 'resource-local',
    includeAuthoringTemplates: false, appRetention: 'retain-app',
  } as const;
  const diagnostics = {
    ...base, kind: 'app-diagnostics', inquiryProfile: 'lsp-diagnostics', sourceFile: { filePath }, page: { size: 200 },
  } as const;
  const hover = (name: 'total' | 'region') => {
    const offset = template.indexOf(name) + 1;
    return {
      ...base, kind: 'template-cursor-info', inquiryProfile: 'lsp-cursor', cursor: { filePath, line: 0, character: offset, offset },
    } as const;
  };
  const receipts: ManagedSemanticWorkspaceOperationReceipt[] = [];
  const ask = async (request: typeof diagnostics | typeof ownership | ReturnType<typeof hover>) => {
    const response = await session.runWithReceipt(({ runtime }) => runtime.answerAppQuery(request));
    receipts.push(response.receipt);
    expect(response.value.result).toBe('answered');
    expect(session.isCurrentForDelivery(response.receipt)).toBe(true);
    return response;
  };
  return {
    session, inputs, app, billing, filePath, save, ownership, diagnostics, hover, ask,
    async close() {
      for (const receipt of receipts) receipt.dispose();
      await session.dispose();
      app.dispose();
    },
  };
}

function card(name: 'total' | 'region', typeDisplay: string, path = 'billing.d.ts') {
  const start = template.indexOf(name);
  const position = model('Invoice', 'number').indexOf(name);
  return {
    result: 'answered', value: {
      activeSource: { path: 'app.html', start, end: start + name.length },
      selectedMember: { name, typeDisplay, source: { path, start: position, end: position + name.length } },
      diagnostics: [],
    },
  };
}

const missing = {
  value: { rows: expect.arrayContaining([expect.objectContaining({
    diagnosticKind: 'missing-expression-member',
    source: expect.objectContaining({ path: 'app.html', start: template.indexOf('missing'), end: template.indexOf('missing') + 7 }),
  })]) },
};

test('the first distinct card after diagnostics proves its ambient input at claim and again after mapping', async () => {
  let reads = 0;
  const { session, ask, filePath, billing, diagnostics, hover, close } = fixture(() => { reads++; });
  try {
    expect((await ask(diagnostics)).value).toMatchObject(missing);
    reads = 0;
    const rendered = await session.run(async ({ runtime, readSourceText }) => {
      // The editor chooses the owner before it asks about the token.
      const admission = runtime.authoredSourceOwnership({ sourceFilePath: filePath, inquiryProfile: 'lsp-cursor' });
      expect(admission.value.owners).toHaveLength(1);
      const answer = await runtime.answerAppQuery(hover('total'));
      expect(answer).toMatchObject(card('total', 'number'));
      // No speculative host sweep. Mapping must use the absorbed text.
      expect(reads).toBe(1);
      expect(readSourceText(billing)).toBe(model('Invoice', 'number'));
      expect(reads).toBe(1);
      return answer;
    });
    expect(rendered).toMatchObject(card('total', 'number'));
    expect(reads).toBe(2);
  } finally { await close(); }
}, 60_000);

test('compact ownership, active authoring and library authoring recheck the selected declaration, not just its display', async () => {
  const { session, app, inputs, ask, ownership, diagnostics, hover, save, close } = fixture();
  try {
    const compact = await ask(ownership);
    expect(compact.value).toMatchObject({ value: { projectAnalysisKind: 'app-world' } });
    expect((await ask(diagnostics)).value).toMatchObject(missing);
    const total = await ask(hover('total'));
    expect(total.value).toMatchObject(card('total', 'number'));

    save('number', true);
    expect(session.isCurrentForDelivery(total.receipt)).toBe(false);
    expect((await ask(hover('region'))).value).toMatchObject(card('region', 'string', 'archive.d.ts'));
    expect((await ask(hover('total'))).value).toMatchObject(card('total', 'number', 'archive.d.ts'));

    const active = await ask(ownership);
    expect(active.value).toMatchObject({ value: { projectAnalysisKind: 'app-world' } });
    app.save('app.ts', owner);
    expect(session.isCurrentForDelivery(active.receipt)).toBe(false);
    const library = await ask(ownership);
    expect(library.value).toMatchObject({ value: { projectAnalysisKind: 'resource-library-authoring' } });
    expect((await ask(diagnostics)).value).toMatchObject(missing);
    save('string', true);
    expect((await ask(hover('total'))).value).toMatchObject(card('total', 'string', 'archive.d.ts'));

    app.save('app.ts', owner + bootstrap);
    save('number');
    expect(session.isCurrentForDelivery(library.receipt)).toBe(false);
    expect((await ask(ownership)).value).toMatchObject({ value: { projectAnalysisKind: 'app-world' } });
    expect((await ask(hover('total'))).value).toMatchObject(card('total', 'number'));
    expect(inputs.currentEventSequence).toBe(0);
  } finally { await close(); }
}, 90_000);

test.each(['none', 'receipt', 'mapping'])('never expose a stale first card to the mapper (prior input: %s)', async prior => {
  const { session, inputs, billing, ask, diagnostics, hover, save, close } = fixture();
  try {
    const first = await ask(diagnostics);
    expect(first.value).toMatchObject(missing);
    let callbacks = 0, boundaries = 0, mapped = 0;
    const stop = observeSemanticRuntimePhases((phase, status, at) => {
      if (phase !== 'app-preflight' || status !== 'completed' || at != null) return;
      boundaries++;
      if (boundaries === 1) save('string');
    });
    try {
      const probe = session.run(async ({ runtime, tryAbsorbReceipt, readSourceText }) => {
        callbacks++;
        if (prior === 'receipt') expect(tryAbsorbReceipt(first.receipt)).toBe(true);
        if (prior === 'mapping') expect(readSourceText(billing)).toBe(model('Invoice', 'number'));
        const answer = await runtime.answerAppQuery(hover('total'));
        mapped++;
        return answer;
      });
      if (prior === 'none') {
        // Reacquisition is safe only before the consumer holds a conflicting value.
        await expect(probe).resolves.toMatchObject(card('total', 'string'));
        expect(mapped).toBe(1);
      } else {
        await expect(probe).rejects.toMatchObject({
          code: 'SEMANTIC_RUNTIME_OPERATION_STALE', reason: 'analysis-currentness-changed',
          changedReadKeys: expect.arrayContaining([inputs.fileContentReadKey(billing)]),
        });
        expect(mapped).toBe(0);
      }
    } finally { stop(); }
    expect(callbacks).toBe(1);
    expect(boundaries).toBe(1);
    expect(session.isCurrentForDelivery(first.receipt)).toBe(false);
    expect((await ask(hover('total'))).value).toMatchObject(card('total', 'string'));
    expect(inputs.currentEventSequence).toBe(0);
  } finally { await close(); }
}, 60_000);

test('a concurrent reader cannot lend its fresh answer to a held mapper or inherit its stale receipt', async () => {
  const { session, inputs, billing, ask, diagnostics, hover, save, close } = fixture();
  const read = deferred<void>(), release = deferred<void>();
  try {
    expect((await ask(diagnostics)).value).toMatchObject(missing);
    let calls = 0;
    const pending = session.run(async ({ runtime, readSourceText }) => {
      calls++;
      const first = await runtime.answerAppQuery(hover('total'));
      expect(first).toMatchObject(card('total', 'number'));
      read.resolve();
      await release.promise;
      // Map the span against the answer's own immutable text. The new
      // source can't rescue it, and the old body can't be delivered.
      expect(readSourceText(billing)).toBe(model('Invoice', 'number'));
      return first;
    });
    await Promise.race([read.promise, pending]);
    const settled = pending.then(() => null, (error: unknown) => error);
    save('string');
    const other = await ask(hover('total'));
    expect(other.value).toMatchObject(card('total', 'string'));
    release.resolve();
    expect(await settled).toMatchObject({
      code: 'SEMANTIC_RUNTIME_OPERATION_STALE', reason: 'analysis-basis-changed',
      changedReadKeys: expect.arrayContaining([inputs.fileContentReadKey(billing)]),
    });
    expect(calls).toBe(1);
    expect(session.isCurrentForDelivery(other.receipt)).toBe(true);
    save('number');
    expect(session.isCurrentForDelivery(other.receipt)).toBe(false);
    expect((await ask(hover('total'))).value).toMatchObject(card('total', 'number'));
    expect(inputs.currentEventSequence).toBe(0);
  } finally { release.resolve(); await close(); }
}, 60_000);

test('an unpublished card cannot cross a silent path retarget into a different source world', async () => {
  const { session, app, inputs, ask, diagnostics, hover, close } = fixture();
  try {
    const config = path.join(app.root, 'tsconfig.json');
    const settings = JSON.parse(readFileSync(config, 'utf8'));
    const select = (branch: 'north' | 'south') => {
      settings.compilerOptions.paths['@billing'] = ['./' + branch + '.ts'];
      app.save('tsconfig.json', JSON.stringify(settings));
      utimesSync(config, 1_700_000_000, 1_700_000_000);
    };
    app.save('app.ts', "import type { Invoice } from '@billing';\n" + owner + bootstrap);
    app.save('north.ts', 'export ' + model('Invoice', 'number'));
    app.save('south.ts', 'export ' + model('Invoice', 'string'));
    const member = (path: string, typeDisplay: string) => ({
      value: { selectedMember: { name: 'total', typeDisplay, source: { path, start: 27, end: 32 } } },
    });

    select('north');
    expect((await ask(diagnostics)).value).toMatchObject(missing);
    const first = await ask(hover('total'));
    expect(first.value).toMatchObject(member('north.ts', 'number'));
    let mapped = 0, crossings = 0;
    const stop = observeSemanticRuntimePhases((phase, status, at) => {
      if (phase !== 'app-preflight' || status !== 'completed' || at != null) return;
      if (++crossings === 1) select('south');
    });
    try {
      await expect(session.run(async ({ runtime }) => {
        const answer = await runtime.answerAppQuery(hover('total'));
        mapped++;
        return answer;
      })).rejects.toMatchObject({ code: 'SEMANTIC_RUNTIME_OPERATION_STALE', reason: 'source-world-changed' });
    } finally { stop(); }
    expect(crossings).toBe(1);
    expect(mapped).toBe(0);
    expect(session.isCurrentForDelivery(first.receipt)).toBe(false);
    expect((await ask(hover('total'))).value).toMatchObject(member('south.ts', 'string'));
    select('north');
    expect((await ask(hover('total'))).value).toMatchObject(member('north.ts', 'number'));
    expect(inputs.currentEventSequence).toBe(0);
  } finally { await close(); }
}, 60_000);

test('a named MCP explanation can follow a file check without another project sweep', async () => {
  let reads = 0;
  const { session, billing, filePath, inputs, close, save } = fixture(() => { reads++; });
  const retained = { inquiryProfile: 'mcp-orientation', appRetention: 'retain-app' } as const;
  const pagePolicy = { maxSize: 20, maxRowsJsonBytes: 16 * 1024 };
  const task = (projectKey: string, name: string) => ({
    ...retained, projectKey, kind: 'template-cursor-info', pagePolicy,
    cursor: { filePath, line: 0, character: template.indexOf(name) + 1 },
  } as const);
  try {
    const projectKey = await session.run(async ({ runtime }) => {
      const selection = runtime.authoredSourceOwnership({ sourceFilePath: filePath, inquiryProfile: 'mcp-orientation' });
      const projectKey = selection.value.owners[0]!.projectKey;
      expect(await runtime.answerAppQuery({
        ...retained, projectKey, kind: 'app-diagnostics', sourceFile: { filePath }, page: { size: 8 },
      })).toMatchObject(missing);
      return projectKey;
    });
    reads = 0;
    const first = await session.runWithReceipt(async ({ runtime, readSourceText }) => {
      const owner = runtime.authoredSourceOwnership({ sourceFilePath: filePath, inquiryProfile: 'mcp-orientation' });
      expect(owner.value.owners.map(row => row.projectKey)).toEqual([projectKey]);
      const answer = await runtime.answerAppQuery(task(projectKey, 'total'));
      expect(answer).toMatchObject(card('total', 'number'));
      expect(readSourceText(billing)).toBe(model('Invoice', 'number'));
      expect(reads).toBe(1); // the claim, not also acquisition
      return answer;
    });
    try {
      expect(reads).toBe(2); // independent delivery
      expect(first.receipt.observesProjectInput(inputs.fileContentReadKey(billing))).toBe(true);
      save('number', true); // same display, same sizes and stamps, different declaration
      let mapped = 0;
      const moved = await session.run(async ({ runtime, readSourceText }) => {
        expect(readSourceText(filePath)).toBe(template);
        const query = task(projectKey, 'region');
        const answer = await runtime.answerAppQuery({
          ...query, cursor: { ...query.cursor, offset: query.cursor.character },
        });
        mapped++;
        return answer;
      });
      expect(mapped).toBe(1);
      expect(moved).toMatchObject(card('region', 'string', 'archive.d.ts'));
      expect(session.isCurrentForDelivery(first.receipt)).toBe(false);
      await expect(session.run(async ({ runtime }) => {
        const answer = await runtime.answerAppQuery(task(projectKey, 'total'));
        expect(answer).toMatchObject(card('total', 'number', 'archive.d.ts'));
        mapped++;
        save('string', true);
        return answer;
      })).rejects.toMatchObject({ reason: 'analysis-basis-changed' });
      expect(mapped).toBe(2); // a delivery failure cannot replay the mapper
      expect(await session.run(({ runtime }) => runtime.answerAppQuery(task(projectKey, 'total'))))
        .toMatchObject(card('total', 'string', 'archive.d.ts'));
      expect(inputs.currentEventSequence).toBe(0);
    } finally { first.receipt.dispose(); }
  } finally { await close(); }
}, 60_000);

test('named task admission does not widen a cursor, spend another reader’s turn or borrow an external path', async () => {
  let reads = 0;
  const { session, filePath, app, close } = fixture(() => { reads++; });
  try {
    const projectKey = await session.run(({ runtime }) =>
      runtime.authoredSourceOwnership({ sourceFilePath: filePath }).value.owners[0]!.projectKey);
    const query = {
      projectKey, inquiryProfile: 'mcp-orientation', appRetention: 'retain-app', kind: 'template-cursor-info',
      cursor: { filePath, line: 0, character: template.indexOf('total') + 1 },
    } as const;
    const ask = () => session.run(({ runtime }) => runtime.answerAppQuery(query));
    expect(await ask()).toMatchObject(card('total', 'number'));
    reads = 0;
    expect(await ask()).toMatchObject(card('total', 'number'));
    expect(reads).toBe(2);
    reads = 0;
    expect(await session.run(({ runtime }) => {
      runtime.appQueryCatalog();
      return runtime.answerAppQuery(query);
    })).toMatchObject(card('total', 'number'));
    expect(reads).toBeGreaterThan(2);

    reads = 0;
    let accessed = 0;
    const pagePolicy = { get maxSize() { accessed++; return 10; } };
    expect(await session.run(({ runtime }) => runtime.answerAppQuery({ ...query, pagePolicy })))
      .toMatchObject(card('total', 'number'));
    expect(accessed).toBe(0); // non-paged; do not snapshot a getter
    expect(reads).toBeGreaterThan(2);
    await expect(session.run(({ runtime }) => runtime.answerAppQuery({
      ...query, cursor: { ...query.cursor, filePath: path.join(app.root, 'note.html') },
    }))).rejects.toThrow(/neither an exact project admission/);
  } finally { await close(); }
}, 60_000);

test('another mounted document and a named check page prove their own inputs without reacquiring the app', async () => {
  let reads = 0;
  const { session, app, filePath, inputs, close, save } = fixture(() => { reads++; });
  const peer = path.join(app.root, 'peer.html');
  const view = '<i>${invoice.total} ${firstMissing} ${secondMissing}</i>';
  app.save('peer.html', view);
  app.save('app.html', template + '<peer-view></peer-view>');
  app.save('app.ts', owner.replace("@customElement({ name: 'invoice-view', template })", `
    import peer from './peer.html';
    @customElement({ name: 'peer-view', template: peer }) class Peer { invoice!: Invoice; }
    @customElement({ name: 'invoice-view', template, dependencies: [Peer] })`) + bootstrap);
  try {
    const projectKey = await session.run(({ runtime }) =>
      runtime.authoredSourceOwnership({ sourceFilePath: filePath }).value.owners[0]!.projectKey);
    const task = { projectKey, inquiryProfile: 'mcp-orientation', appRetention: 'retain-app' } as const;
    const cursor = { filePath: peer, line: 0, character: view.indexOf('total') + 1 };
    const check = (file: string, token?: string) => ({
      ...task, kind: 'app-diagnostics', sourceFile: { filePath: file },
      page: { size: 1, cursor: token }, pagePolicy: { maxSize: 20, maxRowsJsonBytes: 8192 },
    } as const);
    await session.run(({ runtime }) => runtime.answerAppQuery(check(filePath)));
    const member = () => session.run(({ runtime }) =>
      runtime.answerAppQuery({ ...task, kind: 'template-cursor-info', cursor }));
    reads = 0;
    expect(await member()).toMatchObject({ value: { selectedMember: { name: 'total', typeDisplay: 'number' } } });
    expect(reads).toBe(2);

    reads = 0;
    const page = await session.run(({ runtime }) => runtime.answerAppQuery(check(peer)));
    expect(page.page).toMatchObject({ returnedRows: 1, totalRows: 2, nextCursor: expect.any(String) });
    expect(reads).toBe(2);
    const more = check(peer, page.page!.nextCursor!);
    reads = 0;
    await session.run(async ({ runtime }) => {
      const answer = await runtime.answerAppQuery(more);
      expect(answer).toMatchObject({ result: 'answered', page: { returnedRows: 1, exhausted: true },
        value: { rows: [{ source: { path: 'peer.html', start: view.indexOf('secondMissing') } }] } });
      expect(reads).toBe(1); // before mapping, not a bypass of the claim
    });
    expect(reads).toBe(2);

    save('string');
    // A changed but equally wide declaration need not change the two diagnostic rows.
    // It still revokes the old page; never rebind it to a new issuer.
    expect(await session.run(({ runtime }) => runtime.answerAppQuery(more))).toMatchObject({
      result: 'invalid', page: { returnedRows: 0, cursorProblem: { kind: 'stale' } },
    });
    expect(await member()).toMatchObject({ value: { selectedMember: { name: 'total', typeDisplay: 'string' } } });
    let mapped = 0;
    await expect(session.run(async ({ runtime }) => {
      const result = await runtime.answerAppQuery(check(peer));
      mapped++;
      save('number');
      return result;
    })).rejects.toMatchObject({ reason: 'analysis-basis-changed' });
    expect(mapped).toBe(1);
    expect(await member()).toMatchObject({ value: { selectedMember: { name: 'total', typeDisplay: 'number' } } });
    expect(inputs.currentEventSequence).toBe(0);
  } finally { await close(); }
}, 90_000);

test('an MCP check borrows only a plain first file request, never a project, another selector or an accessor', async () => {
  let reads = 0;
  const { session, filePath, close } = fixture(() => { reads++; });
  try {
    const projectKey = await session.run(({ runtime }) =>
      runtime.authoredSourceOwnership({ sourceFilePath: filePath }).value.owners[0]!.projectKey);
    const request = {
      projectKey, inquiryProfile: 'mcp-orientation', appRetention: 'retain-app',
      kind: 'app-diagnostic-summary', sourceFile: { filePath }, page: { size: 1 },
    } as const;
    const check = async (extra: object) => {
      reads = 0;
      const result = await session.run(({ runtime }) => runtime.answerAppQuery({ ...request, ...extra }));
      expect(result.result).toBe('answered');
      return reads;
    };
    await check({});
    expect(await check({})).toBe(2);
    expect(await check({ page: { get size() { return 1; } } })).toBeGreaterThan(2);
    expect(await check({ sourceFile: new Proxy({ filePath }, {}) })).toBeGreaterThan(2);
    expect(await check({ sourceFilePath: filePath })).toBeGreaterThan(2);
    reads = 0;
    await session.run(({ runtime }) => {
      runtime.appQueryCatalog();
      return runtime.answerAppQuery(request);
    });
    expect(reads).toBeGreaterThan(2);
    expect(await check({ sourceFile: undefined })).toBeGreaterThan(2);
  } finally { await close(); }
}, 60_000);

test('a document menu borrows the selection, not the pre-edit list or the previous validation', async () => {
  let reads = 0;
  const { session, ask, filePath, billing, diagnostics, hover, save, inputs, close } = fixture(() => { reads++; });
  const menu = {
    kind: 'template-completions', sourceFilePath: filePath, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    cursor: { filePath, line: 0, character: template.indexOf('total') },
    page: { cursor: undefined }, pagePolicy: { templateCompletions: 'all' },
  } as const;
  const choices = (typeDisplay: string) => ({
    result: 'answered', page: null, value: { candidates: expect.arrayContaining([
      expect.objectContaining({ name: 'total', typeDisplay, edit: expect.objectContaining({ newText: 'total' }) }),
      expect.objectContaining({ name: 'region', typeDisplay: 'string' }),
    ]) },
  });
  const query = () => session.run(({ runtime }) => runtime.answerAppQuery(menu));
  try {
    expect((await ask(diagnostics)).value).toMatchObject(missing);
    reads = 0;
    await session.run(async ({ runtime, readSourceText }) => {
      const answer = await runtime.answerAppQuery(menu);
      expect(answer).toMatchObject(choices('number'));
      expect(readSourceText(billing)).toBe(model('Invoice', 'number'));
      expect(reads).toBe(1); // claim; no broad acquisition
    });
    expect(reads).toBe(2); // independent delivery

    save('string', true);
    expect(await query()).toMatchObject(choices('string'));
    reads = 0;
    expect(await session.run(({ runtime }) => runtime.answerAppQuery(hover('total'))))
      .toMatchObject(card('total', 'string', 'archive.d.ts'));
    expect(reads).toBe(2); // the menu's fallback admitted this selection

    let mapped = 0;
    await expect(session.run(async ({ runtime }) => {
      expect(await runtime.answerAppQuery(menu)).toMatchObject(choices('string'));
      mapped++;
      save('number');
    })).rejects.toMatchObject({ reason: 'analysis-basis-changed' });
    expect(mapped).toBe(1);
    expect(await query()).toMatchObject(choices('number'));
    expect(inputs.currentEventSequence).toBe(0);
  } finally { await close(); }
}, 60_000);

test('a document menu proposal never takes a caller page, transport budget or second answer', async () => {
  let reads = 0;
  const { session, ask, filePath, diagnostics, close } = fixture(() => { reads++; });
  const menu = {
    kind: 'template-completions', sourceFilePath: filePath, inquiryProfile: 'lsp-cursor', appRetention: 'retain-app',
    cursor: { filePath, line: 0, character: template.indexOf('total') },
    page: { cursor: undefined }, pagePolicy: { templateCompletions: 'all' },
  } as const;
  try {
    await ask(diagnostics);
    const ordinary = { totalRows: 2, returnedRows: 1 };
    reads = 0;
    const first = await session.run(({ runtime }) => runtime.answerAppQuery({ ...menu, page: { size: 1 } }));
    expect(first.page).toMatchObject(ordinary);
    expect(first.page?.nextCursor).toBeTruthy();
    expect(reads).toBeGreaterThan(2);
    reads = 0;
    const second = await session.run(({ runtime }) => runtime.answerAppQuery({
      ...menu, page: { cursor: first.page!.nextCursor, size: 1 },
    }));
    expect(second.page).toMatchObject({ ...ordinary, exhausted: true });
    expect(reads).toBeGreaterThan(2);
    reads = 0;
    const limited = await session.run(({ runtime }) => runtime.answerAppQuery({
      ...menu, pagePolicy: { ...menu.pagePolicy, maxSize: 1 },
    }));
    expect(limited.page).toMatchObject(ordinary);
    expect(reads).toBeGreaterThan(2);
    reads = 0;
    const all = await session.run(({ runtime }) => {
      runtime.appQueryCatalog();
      return runtime.answerAppQuery(menu);
    });
    expect(all.page).toBeNull();
    expect(reads).toBeGreaterThan(2);
  } finally { await close(); }
}, 60_000);
