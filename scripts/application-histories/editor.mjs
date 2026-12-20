import { realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connectEditor, text, uri } from '../release-hosts/lsp.mjs';
import { createDispatchWorld, observeDispatch } from './dispatch-world.mjs';

const server = fileURLToPath(new URL('../../packages/language-server/out/main.js', import.meta.url));
const note = '\r\n<!-- 📎 --> <p>${draftMissing}</p>';

function span(code, token, marker) {
  const offset = code.indexOf(marker);
  if (offset < 0 || offset !== code.lastIndexOf(marker)) throw new Error('Missing unique dispatch token');
  const lines = code.slice(0, offset + marker.indexOf(token)).split('\n');
  const start = { line: lines.length - 1, character: lines.at(-1).length };
  return { start, end: { ...start, character: start.character + token.length } };
}

function sameRange(left, right) {
  return ['start', 'end'].every(p => left?.[p]?.line === right[p].line && left[p].character === right[p].character);
}

// Keep the package file and its editor presentation separate. The package
// locator under node_modules isn't an authored URI. A link under src lets
// the application own a view while switching who supplies it on disk.
function presentation(world) {
  const active = path.join(world.root, 'src/active');
  symlinkSync(world.link, active, process.platform === 'win32' ? 'junction' : 'dir');
  const config = path.join(world.root, 'tsconfig.json');
  const body = JSON.stringify({
    compilerOptions: { allowJs: true, module: 'ESNext', moduleResolution: 'Bundler', target: 'ES2022',
      strict: true, skipLibCheck: true, preserveSymlinks: true, noEmit: true },
    include: ['src'],
  });
  writeFileSync(config, body, { flag: 'wx' });
  return { file: path.join(active, 'shift.html'), script: path.join(active, 'index.js'),
    validate(input) {
      if (text(config) !== body) throw new Error('Dispatch checker configuration changed');
      if (input.provider === 'detached') return;
      const owner = input.provider === 'day' ? world.entry : world.night;
      if (realpathSync.native(active) !== path.dirname(owner)) throw new Error('Expected the current dispatch link');
    } };
}

async function apply(world, view, editor, action) {
  const before = observeDispatch(world);
  world.apply(action);
  const state = observeDispatch(world);
  if (state.digest === before.digest) return;
  const night = path.dirname(world.night);
  const paths = [];
  if (before.preserve !== state.preserve) paths.push(world.config);
  if (before.project !== state.project) paths.push(path.join(night, 'package.json'));
  if (before.script !== state.script) paths.push(world.night);
  if (before.view !== state.view) paths.push(path.join(night, 'shift.html'));
  if (before.provider !== state.provider) paths.push(view.file, view.script);
  await editor.send('workspace/didChangeWatchedFiles', { changes: paths.map(file => ({ uri: uri(file), type: 2 })) });
}

async function inspect(world, view, editor, open, closedVersion, issues) {
  const input = observeDispatch(world);
  view.validate(input);
  const row = { ...input, pinned: open?.provider ?? null, draft: open?.draft ?? false };
  issues.push(row);
  const active = await editor.ask('aurelia/checkActiveFile', editor.params(world.main));
  row.main = active.status;
  if (active.status !== 'checked' || active.owner.projectKey !== 'dispatch-counter') return 'main:lost-owner';
  // Ask for the version that could actually be left behind. A wrong
  // version would also be stale with the draft still open.
  if (!open) {
    row.requestedVersion = closedVersion;
    const status = await editor.ask('aurelia/checkActiveFile', { uri: uri(view.file), documentVersion: closedVersion });
    row.status = status.status;
    return row.status === 'stale' ? null : 'closed:claimed';
  }

  const check = await editor.ask('aurelia/checkActiveFile', editor.params(view.file));
  const report = await editor.diagnostics(view.file);
  const cursor = { textDocument: { uri: uri(view.file) },
    position: span(open.text, open.key, '${' + open.key + '}').start };
  const definitions = await editor.ask('textDocument/definition', cursor);
  row.status = check.status;
  row.codes = report.items?.map(i => i.code ?? null) ?? null;
  row.definitions = definitions?.length ?? 0;
  if (open.provider !== input.provider) {
    if (check.status !== 'stale' || row.definitions) return 'moved:borrowed-target';
    // Disconnection may leave no project to own a notice. Neither an old
    // author diagnostic nor a new provider's findings belong to this draft.
    if (input.provider === 'detached' && row.codes?.length === 0) return null;
    if (row.codes?.length === 1 && row.codes[0] === 'retargeted-open-document'
      && report.items[0].severity === 3 && report.items[0].source === 'aurelia') return null;
    return open.draft ? 'moved:lost-draft' : 'moved:lost-buffer';
  }

  if (check.status !== 'checked') return 'open:lost-owner';
  // This is an independently discovered provider project. Its name can
  // be numbered after a re-key; compare its actual source, not a suffix.
  const ownerFile = path.resolve(fileURLToPath(check.owner.rootUri), check.owner.projectPath);
  const declaration = input.provider === 'day' ? world.entry : world.night;
  const providerView = path.join(path.dirname(declaration), 'shift.html');
  if (check.owner.role !== 'template' || realpathSync.native(ownerFile) !== providerView) return 'open:wrong-owner';
  const field = input.provider === 'day' ? 'driver' : input.script;
  const missing = field !== open.key;
  const ranges = [];
  if (missing) ranges.push(span(open.text, open.key, '${' + open.key + '}'));
  if (open.draft) ranges.push(span(open.text, 'draftMissing', 'draftMissing'));
  for (const findings of [report.items, check.findings]) {
    if (findings?.length !== ranges.length || !ranges.every(range => findings.some(finding =>
      finding.code === 'missing-expression-member' && sameRange(finding.range, range)))) {
      return 'open:wrong-locus';
    }
  }
  if (missing) return row.definitions ? 'missing:wrong-target' : null;
  const definition = definitions?.[0];
  const target = definition?.targetUri ?? definition?.uri;
  if (row.definitions !== 1 || !target || realpathSync.native(fileURLToPath(target)) !== declaration ||
    !sameRange(definition.targetSelectionRange ?? definition.range, span(text(declaration), field, field + ' ='))) {
    return 'open:wrong-target';
  }
  return null;
}

export async function replay(steps) {
  const world = createDispatchWorld();
  const evidence = [];
  const invalid = () => ({ status: 'invalid', evidence });
  let editor, open;
  let closedVersion = 1;
  try {
    const view = presentation(world);
    for (const action of steps) {
      if (open && (action === 'restart' || action === 'close')) {
        closedVersion = editor.params(view.file).documentVersion;
      }
      if (action === 'restart') {
        await editor?.close();
        editor = open = undefined;
        continue;
      }
      if (!editor) {
        editor = await connectEditor({ server }, world.root);
        await editor.open(world.main);
      }
      if (action === 'open') {
        const input = observeDispatch(world);
        if (open || input.provider === 'detached') return invalid();
        view.validate(input);
        open = { provider: input.provider, text: text(view.file),
          key: input.provider === 'day' ? 'driver' : input.view, draft: false };
        await editor.open(view.file);
        // didOpen is a notification. Do not retarget the directory on
        // disk before the server has actually captured this editor.
        const admitted = await editor.ask('aurelia/checkActiveFile', editor.params(view.file));
        if (admitted.status !== 'checked') {
          return { status: 'fail', signature: 'editor:open:not-admitted', evidence: [...evidence,
            { ...input, status: admitted.status }] };
        }
      } else if (action === 'draft') {
        if (!open) return invalid();
        if (!open.draft) {
          open.text += note;
          open.draft = true;
          await editor.change(view.file, open.text);
        }
      } else if (action === 'close') {
        if (!open) return invalid();
        await editor.send('textDocument/didClose', { textDocument: { uri: uri(view.file) } });
        open = undefined;
      } else if (action === 'inspect') {
        const problem = await inspect(world, view, editor, open, closedVersion, evidence);
        if (problem) return { status: 'fail', signature: 'editor:' + problem, evidence };
      } else {
        await apply(world, view, editor, action);
      }
    }
    return evidence.length === 0 ? invalid() : { status: 'pass', evidence };
  } finally {
    try { await editor?.close(); } finally { world.dispose(); }
  }
}
