import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import {
  ManagedSemanticWorkspaceSession, type ManagedSemanticWorkspaceOperationReceipt,
} from '../src/api/managed-workspace-session.js';
import { ResolvedSemanticSourceWorld } from '../src/boot/source-world.js';
import {
  NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority,
  SemanticRuntimeProjectInputChange, SemanticRuntimeProjectInputChangeKind,
} from '../src/kernel/project-input.js';
import { observeSemanticRuntimePhases } from '../src/telemetry/phase.js';
import { routerReviewApp } from './support/router-review-app.js';

afterEach(() => vi.restoreAllMocks());

test('a later delivery check still sees an unannounced ambient type edit outside the template and owner', async () => {
  const app = routerReviewApp();
  const inputs = new SemanticRuntimeProjectInputAuthority();
  const session = new ManagedSemanticWorkspaceSession({ workspaceRoot: app.root, projectInputAuthority: inputs });
  const template = '<p>${invoice.amount}</p>';
  const owner = `import { customElement, Aurelia, StandardConfiguration } from '@aurelia/runtime-html';
import template from './app.html';
@customElement({name:'desk-app',template}) export class App { invoice!: Invoice; }
new Aurelia().register(StandardConfiguration).app({host:document.body, component:App}).start();`;
  const ambient = path.join(app.root, 'invoice.d.ts');
  const filePath = path.join(app.root, 'app.html');
  const position = template.indexOf('amount');
  const receipts: ManagedSemanticWorkspaceOperationReceipt[] = [];
  async function render(typeDisplay: string) {
    const { value, receipt } = await session.runWithReceipt(({ runtime }) => runtime.answerAppQuery({
      kind: 'template-cursor-info', sourceFilePath: filePath,
      cursor: { filePath, line: 0, character: position + 1, offset: position + 1 },
      analysisDepth: 'binding-observation', appRetention: 'retain-app', inquiryProfile: 'lsp-cursor',
      diagnosticProjection: 'type-projection', includeAuthoringTemplates: true,
    }));
    receipts.push(receipt);
    expect(value).toMatchObject({
      result: 'answered', value: {
        activeSource: { path: 'app.html', start: position, end: position + 6 },
        selectedMember: { name: 'amount', typeDisplay }, diagnostics: [],
      },
    });
    expect(session.isCurrentForDelivery(receipt)).toBe(true);
    return receipt;
  }
  function save(type: 'string' | 'number') {
    writeFileSync(ambient, 'interface Invoice { amount: ' + type + '; }');
    utimesSync(ambient, 1_700_000_000, 1_700_000_000);
  }
  try {
    app.save('app.html', template);
    app.save('app.ts', owner);
    save('number');
    const first = await render('number');
    save('string');
    expect(session.isCurrentForDelivery(first)).toBe(false);
    const second = await render('string');
    save('number');
    expect(session.isCurrentForDelivery(second)).toBe(false);
    await render('number');
    expect(inputs.currentEventSequence).toBe(0);
  } finally {
    for (const receipt of receipts) receipt.dispose();
    await session.dispose();
    app.dispose();
  }
});

// A mapping input can be outside the project. Its bytes (or absence) and
// the workspace plan are independent obligations; later reads aren't either.
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'managed-input-delivery-'));
  const workspaceRoot = path.join(root, 'workspace');
  mkdirSync(workspaceRoot);
  writeFileSync(path.join(workspaceRoot, 'main.ts'), 'export const start = true;');
  const host = new NodeSemanticRuntimeProjectInputHost();
  const inputs = new SemanticRuntimeProjectInputAuthority(host);
  const sessions: ManagedSemanticWorkspaceSession[] = [];
  const receipts: ManagedSemanticWorkspaceOperationReceipt[] = [];
  function open() {
    const session = new ManagedSemanticWorkspaceSession({
      workspaceRoot, projects: [{ rootDir: workspaceRoot }], projectInputAuthority: inputs,
    });
    sessions.push(session);
    return session;
  }
  const session = open();
  const source = path.join(root, 'source.map');
  const read = async (file = source) => {
    const result = await session.runWithReceipt(({ readSourceText }) => readSourceText(file));
    receipts.push(result.receipt);
    return result;
  };
  return {
    session, source, root, workspaceRoot, host, inputs, open, read,
    async close() {
      for (const receipt of receipts) receipt.dispose();
      await Promise.all(sessions.map(s => s.dispose()));
      rmSync(root, { force: true, recursive: true });
    },
  };
}

test('revalidates only the sealed mapping reads, including absence, and never starts reconciliation', async () => {
  const { session, read, root, workspaceRoot, source, host, close } = fixture();
  try {
    const later = path.join(root, 'other.map');
    writeFileSync(later, 'separate');
    const first = await read();
    expect(first.value).toBeUndefined();
    const second = await read(later);
    writeFileSync(later, 'changed');
    const resolve = vi.spyOn(ResolvedSemanticSourceWorld.prototype, 'resolveCurrent');
    const reads = vi.spyOn(host, 'readFile');
    expect(session.isCurrentForDelivery(first.receipt)).toBe(true);
    const observed = reads.mock.calls.map(([file]) => path.resolve(file));
    expect(observed).toContain(source);
    expect(observed).not.toContain(later);
    expect(session.isCurrentForDelivery(second.receipt)).toBe(false);
    writeFileSync(source, 'created');
    expect(session.isCurrentForDelivery(first.receipt)).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
    const { receipt, value } = await read();
    expect(value).toBe('created');
    writeFileSync(path.join(workspaceRoot, 'aurelia.project.json'), '{"version":1}');
    resolve.mockClear();
    expect(session.isCurrentForDelivery(receipt)).toBe(false);
    expect(resolve).not.toHaveBeenCalled();
    expect(session.isCurrentForDelivery((await read()).receipt)).toBe(true);
  } finally { await close(); }
});

test('same portable basis cannot cross session, same-plan rebind, queued clear, disposal or retirement', async () => {
  const { session, read, source, workspaceRoot, close, open } = fixture();
  try {
    const first = await read();
    const other = open();
    await other.run(({ readSourceText }) => readSourceText(source));
    expect(other.isCurrentForDelivery(first.receipt)).toBe(false);
    expect(session.isCurrentForDelivery(first.receipt)).toBe(true);
    writeFileSync(path.join(workspaceRoot, 'README.md'), 'same plan');
    const rebound = await read();
    expect(rebound.receipt.analysisBasis.sourceWorldRevision).toBe(first.receipt.analysisBasis.sourceWorldRevision);
    expect(session.isCurrentForDelivery(first.receipt)).toBe(false);
    expect(session.isCurrentForDelivery(rebound.receipt)).toBe(true);
    const clear = session.clearAnalysisCache({}, () => undefined);
    expect(session.isCurrentForDelivery(rebound.receipt)).toBe(false);
    await clear;
    expect(session.isCurrentForDelivery(rebound.receipt)).toBe(false);
    const fresh = await read();
    expect(session.isCurrentForDelivery(fresh.receipt)).toBe(true);
    fresh.receipt.dispose();
    expect(session.isCurrentForDelivery(fresh.receipt)).toBe(false);
    const last = await read();
    const retirement = session.dispose();
    expect(session.isCurrentForDelivery(last.receipt)).toBe(false);
    await retirement;
    expect(session.isCurrentForDelivery(last.receipt)).toBe(false);
  } finally { await close(); }
});

test('a concurrent reader need not block delivery, but a callback cannot authorize its own session', async () => {
  const { session, read, close } = fixture();
  let mark!: () => void;
  const started = new Promise<void>(resolve => { mark = resolve; });
  let release!: () => void;
  const end = new Promise<void>(resolve => { release = resolve; });
  try {
    const first = await read();
    const reader = session.run(async () => {
      mark();
      await end;
      return session.isCurrentForDelivery(first.receipt);
    });
    await Promise.race([started, reader]);
    try { expect(session.isCurrentForDelivery(first.receipt)).toBe(true); }
    finally { release(); }
    expect(await reader).toBe(false);
    expect(session.isCurrentForDelivery(first.receipt)).toBe(true);
  } finally { await close(); }
});

test('a live host cannot recursively authorize the receipt being checked', async () => {
  const { session, read, source, host, close } = fixture();
  try {
    const first = await read();
    const live = host.readFile.bind(host);
    let nested: boolean | undefined;
    let entered = false;
    vi.spyOn(host, 'readFile').mockImplementation(file => {
      if (!entered && path.resolve(file) === source) {
        entered = true;
        nested = session.isCurrentForDelivery(first.receipt);
      }
      return live(file);
    });
    session.isCurrentForDelivery(first.receipt);
    expect(nested).toBe(false);
    expect(session.isCurrentForDelivery(first.receipt)).toBe(true);
  } finally { await close(); }
});

test('a change at validation completion still vetoes delivery after both live proofs ran', async () => {
  const { session, read, source, inputs, close } = fixture();
  try {
    writeFileSync(source, 'before');
    const first = await read();
    let changes = 0;
    const stop = observeSemanticRuntimePhases((phase, status) => {
      if (phase !== 'operation-validation' || status !== 'completed' || changes++) return;
      writeFileSync(source, 'after');
      inputs.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, source)]);
    });
    try { expect(session.isCurrentForDelivery(first.receipt)).toBe(false); }
    finally { stop(); }
    expect(changes).toBe(1);
    expect((await read()).value).toBe('after');
  } finally { await close(); }
});

test.each(['advance', 'queue clear', 'retire receipt', 'fault'] as const)('a host callback during delivery can veto the result: %s', async mode => {
  const { session, read, source, host, inputs, close } = fixture();
  try {
    writeFileSync(source, 'before');
    const first = await read();
    const live = host.readFile.bind(host);
    let injected = false;
    let pending: Promise<void> | undefined;
    vi.spyOn(host, 'readFile').mockImplementation(file => {
      const result = live(file);
      if (injected || path.resolve(file) !== source) return result;
      injected = true;
      if (mode === 'fault') throw new Error('host unavailable');
      if (mode === 'queue clear') pending = session.clearAnalysisCache({}, () => undefined);
      else if (mode === 'retire receipt') first.receipt.dispose();
      else {
        writeFileSync(source, 'after');
        inputs.advance([new SemanticRuntimeProjectInputChange(SemanticRuntimeProjectInputChangeKind.FileValue, source)]);
      }
      return result;
    });
    expect(session.isCurrentForDelivery(first.receipt)).toBe(false);
    expect(injected).toBe(true);
    expect(pending != null).toBe(mode === 'queue clear');
    await pending;
    const fresh = await read();
    expect(fresh.value).toBe(mode === 'advance' ? 'after' : 'before');
    expect(session.isCurrentForDelivery(fresh.receipt)).toBe(true);
  } finally { await close(); }
});
