import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { ManagedSemanticWorkspaceSession } from '../src/api/managed-workspace-session.js';
import { NodeSemanticRuntimeProjectInputHost, SemanticRuntimeProjectInputAuthority } from '../src/kernel/project-input.js';

// Only the catalog data is synthetic. Resolve actual files through the
// project host, including their text digests, realpaths and receipts.
const kit = vi.hoisted(() => {
  const name = '@aurelia/runtime-html';
  const version = '2.0.0-rc.2';
  const entry = 'dist/esm/index.mjs';
  const alternate = 'dist/esm/index.dev.mjs';
  const exports = { '.': { types: './index.d.ts', development: './' + alternate, default: './' + entry } };
  return { name, version, entry, alternate, exports };
});

vi.mock('../src/framework/build-catalog.js', async () => {
  const { createHash } = await import('node:crypto');
  const { name, version, entry, alternate, exports } = kit;
  const catalog = (text: string) => ({ [createHash('sha256').update(text).digest('base64url')]: [version] });
  return {
    declarationBuilds: {},
    frameworkBuilds: { [name + '/' + entry]: catalog('throw 0'), [name + '/' + alternate]: catalog('throw 1') },
    entryLayouts: [{ packages: [name + '@' + version], fields: [null, null, null, exports] }],
  };
});

test('reviewing another entry tracks its exact content without widening later editor reads', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'entry-review-'));
  const { name, version, entry, alternate, exports } = kit;
  const pkg = path.join(root, 'node_modules', name);
  const other = path.join(pkg, alternate);
  const selected = path.join(pkg, entry);
  const projectKey = 'counter';
  mkdirSync(path.dirname(other), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: projectKey, type: 'module' }));
  writeFileSync(path.join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [] },
  }));
  writeFileSync(path.join(root, 'app.ts'), `
    import { Aurelia, StandardConfiguration, customElement } from '@aurelia/runtime-html';
    @customElement({ name: 'my-app', template: '<p>Hi</p>' }) class App {}
    new Aurelia().register(StandardConfiguration).app({ host: document.body, component: App }).start();`);
  writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name, version, type: 'module', exports }));
  writeFileSync(path.join(pkg, 'index.d.ts'), 'export declare const Aurelia: any, StandardConfiguration: any, customElement: any;');
  writeFileSync(selected, 'throw 0');
  writeFileSync(other, 'throw 1');
  let alternateReads = 0;
  let redirected = false;
  class Host extends NodeSemanticRuntimeProjectInputHost {
    override readFile(file: string) {
      if (path.resolve(file) === other) alternateReads++;
      return super.readFile(file);
    }
    override realpath(file: string) {
      if (path.resolve(file) === other) {
        alternateReads++;
        if (redirected) return selected;
      }
      return super.realpath(file);
    }
  }
  const session = new ManagedSemanticWorkspaceSession({
    workspaceRoot: root, projectInputAuthority: new SemanticRuntimeProjectInputAuthority(new Host()),
  });
  const review = () => session.runWithReceipt(({ runtime }) => runtime.frameworkReport({
    projectKey, compareTo: '2.0.0-rc.1', inquiryProfile: 'mcp-orientation',
  }).value.active.packages.find(pkg => pkg.name === name)?.build);
  const diagnose = () => session.runWithReceipt(({ runtime }) => runtime.answerAppQuery({
    projectKey, kind: 'app-diagnostics', appRetention: 'retain-app', page: { size: 0 },
  }));
  try {
    (await diagnose()).receipt.dispose();
    expect(alternateReads).toBe(0);
    const first = await review();
    try {
      expect(first.value?.state).toBe('matched');
      expect(first.value?.variantIssues).toBeUndefined();
      expect(alternateReads).toBeGreaterThan(0);
      alternateReads = 0;
      const live = await diagnose();
      try {
        expect(alternateReads).toBe(0);
        writeFileSync(other, 'throw 2');
        expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(live.receipt))).toBe(true);
        expect(alternateReads).toBe(0);
        expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(first.receipt))).toBe(false);
      } finally { live.receipt.dispose(); }
    } finally { first.receipt.dispose(); }
    const changed = await review();
    try {
      expect(changed.value).toMatchObject({ state: 'matched', variantIssues: [alternate] });
      writeFileSync(other, 'throw 1');
      alternateReads = 0;
      (await diagnose()).receipt.dispose();
      expect(alternateReads).toBe(0);
      expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(changed.receipt))).toBe(false);
    } finally { changed.receipt.dispose(); }
    const restored = await review();
    try {
      expect(restored.value).toEqual(first.value);
      redirected = true;
      expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(restored.receipt))).toBe(false);
    } finally { restored.receipt.dispose(); }
    const swapped = await review();
    try {
      expect(swapped.value).toMatchObject({ state: 'matched', variantIssues: [alternate] });
      writeFileSync(selected, 'throw 3');
      expect(await session.run(({ tryAbsorbReceipt }) => tryAbsorbReceipt(swapped.receipt))).toBe(false);
    } finally { swapped.receipt.dispose(); }
  } finally {
    await session.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
