import path from 'node:path';
import { defaultTreeAdapter, parseFragment, type DefaultTreeAdapterTypes, type Token } from 'parse5';

import type { ProjectBootFrame } from '../boot/frames.js';
import { closedStaticValueMemberValue, readStaticValueProperty } from '../evaluation/property-access.js';
import { EvaluationValueKind, type EvaluationValue } from '../evaluation/values.js';
import type { SemanticFrameworkObservation } from '../framework/versions.js';
import { SourceFileRole } from '../kernel/address.js';
import { decodeHtmlCharacterData } from '../template/html-character-data.js';
import { readHtmlTemplateMetadata } from './html-template-metadata.js';
import type { SelectedVitePreset } from './resource-convention-transform-admission.js';

// The official JIT preset owns this list. These are source attributes, not DOM
// properties or an assertion that the browser will request the selected file.
const attributes = new Map<string, readonly string[]>([
  ['audio', ['src']], ['embed', ['src']], ['img', ['src', 'srcset']], ['image', ['href', 'xlink:href']],
  ['input', ['src']], ['link', ['href', 'imagesrcset']], ['meta', ['content']], ['object', ['data']],
  ['source', ['src', 'srcset']], ['track', ['src']], ['use', ['href', 'xlink:href']], ['video', ['src', 'poster']],
]);

function assetMeta(values: ReadonlyMap<string, string>): boolean {
  return /^(?:twitter:image|msapplication-(?:tileimage|config|square70x70logo|square150x150logo|wide310x150logo|square310x310logo))$/i
    .test(values.get('name')?.trim() ?? '')
    || /^og:(?:image:url|(?:image|video|audio)(?::secure_url)?)$/i.test(values.get('property')?.trim() ?? '');
}

type Policy = 'disabled' | 'ignore' | 'warn' | 'error' | null;
function policy(supported: boolean | null, option: EvaluationValue | null): Policy {
  if (supported == null) return null;
  if (!supported || (option?.kind === EvaluationValueKind.Boolean && !option.value)) return 'disabled';
  if (option?.kind === EvaluationValueKind.Boolean || option?.kind === EvaluationValueKind.Undefined) return 'warn';
  if (option?.kind !== EvaluationValueKind.Object) return null;
  const missing = closedStaticValueMemberValue(readStaticValueProperty(option, 'onMissing', option.node));
  if (missing?.kind === EvaluationValueKind.Undefined) return 'warn';
  if (missing?.kind === EvaluationValueKind.String
    && (missing.value === 'ignore' || missing.value === 'warn' || missing.value === 'error')) return missing.value;
  return null;
}

/** Never split commas in data URLs, filenames or parenthesized descriptors. */
function* candidates(value: string, multiple: boolean): Generator<{ start: number; url: string }> {
  if (!multiple) {
    yield { start: 0, url: value };
    return;
  }
  const token = /[^\t\n\f\r ,][^\t\n\f\r ]*/g;
  for (let match; (match = token.exec(value)) != null;) {
    const url = match[0].replace(/,+$/, '');
    yield { start: match.index, url };
    if (url !== match[0]) continue;
    let descriptor = false;
    while (token.lastIndex < value.length) {
      const c = value[token.lastIndex++];
      if (c === '(') descriptor = true;
      if (c === ')') descriptor = false;
      if (c === ',' && !descriptor) break;
    }
  }
}

function attributeValue(text: string, loc: Token.Location, value: string) {
  const raw = text.slice(loc.startOffset, loc.endOffset);
  const prefix = /^[^=]*=\s*(["']?)/u.exec(raw);
  if (!prefix) return null;
  const body = raw.slice(prefix[0].length, raw.length - prefix[1]!.length);
  const decoded = decodeHtmlCharacterData(body, 'attribute');
  if ((decoded?.value ?? body) !== value) return null;
  return { start: loc.startOffset + prefix[0].length, offsets: decoded?.offsets };
}

function relativeAsset(url: string) {
  if (url.includes('${') || /^(?:[/#]|[a-z][a-z\d+.-]*:)/i.test(url)) return null;
  const [, encoded, query, fragment] = /^([^?#]+)(\?[^#]*)?(#.*)?$/s.exec(url) ?? [];
  if (!encoded) return null;
  try {
    const file = decodeURIComponent(encoded);
    return { file, flags: query?.slice(1).split('&') ?? [], fragment };
  } catch {
    return null; // Malformed escapes are preserved, not missing-file diagnostics.
  }
}

// The hook checks local files via its node host, not arbitrary plugin-provided
// resources. Capture existence only, never read assets as source or run Vite.
function present(project: ProjectBootFrame, template: string, file: string): boolean | null {
  if (file.includes('\0') || /^(?:[/\\]|[a-z]:)/i.test(file)) return null;
  const candidate = path.resolve(path.dirname(template), file);
  const { host } = project.inputGeneration;
  if (!project.authoredSources.contains(candidate) || !project.authoredSources.contains(host.realpath(candidate))) return null;
  return host.fileExists(candidate) && !host.directoryExists(candidate);
}

type Outcome = readonly [value: string | null, message: string];

function assess(asset: NonNullable<ReturnType<typeof relativeAsset>>, mode: Policy, exists: boolean | null): Outcome {
  if (mode === 'disabled') return ['literal', 'No built-in template asset pass changes this URL.'];
  if (mode == null || exists == null) return [null, 'Check the HTML hook, filters, asset options and file location.'];
  if (!exists) {
    if (mode === 'error') return ['missing-error', 'The missing relative file stops the template transform. Check the path from the HTML file.'];
    if (mode === 'ignore') return ['literal', 'The missing relative file leaves the URL unchanged without a warning.'];
    return ['missing-warning', 'The missing relative file causes a warning. Its URL remains unchanged.'];
  }
  if (/[?#]/.test(asset.file)) return ['filename-error', 'The decoded filename contains a Vite delimiter (# or ?). The transform rejects it.'];
  if (asset.flags.includes('raw')) return ['raw-error', 'The template transform rejects ?raw here. Use a URL or import source text separately.'];
  if (asset.fragment && /\.svg$/i.test(asset.file) && !asset.flags.includes('inline')) {
    return ['svg-fragment', 'The plugin requests an external SVG URL and appends the fragment. Verify the referenced symbol.'];
  }
  return ['url', 'The plugin requests a URL import relative to the template. Vite determines the final URL.'];
}

export function templateAssetObservations(
  project: ProjectBootFrame,
  templates: ReadonlySet<string>,
  preset: SelectedVitePreset,
  supported: boolean | null,
  option: EvaluationValue | null,
  uncertain: boolean,
): SemanticFrameworkObservation[] {
  const rows: SemanticFrameworkObservation[] = [];
  const { call } = preset.plugin;
  // A factory can select different options at the same authored call in
  // build and serve. Never pair a served literal with a build-only import.
  const placement = preset.command == null ? null : {
    key: 'vite:' + preset.command, label: 'Vite ' + preset.command,
    filePath: path.resolve(project.rootDir, call.getSourceFile().fileName),
    start: call.getStart(), end: call.end,
  };
  const visited = new Set<string>();
  // Only follow imports emitted from an admitted template, never discovered HTML in general.
  // The set can grow as we consume it. Project ownership bounds the closure, including cycles.
  const modules = new Set(templates);
  for (const candidate of modules) {
    const admission = project.sourceOwnership.admissionForHostPath(candidate);
    if (admission?.role !== SourceFileRole.Template || !admission.path.endsWith('.html')) continue;
    if (visited.has(admission.path)) continue;
    visited.add(admission.path);
    const filePath = path.resolve(project.rootDir, admission.path);
    // Virtual template loads bypass the direct HTML filter. Do not promise
    // both commands when the configured filter only covers the script.
    const html = preset.scriptFilter?.(filePath);
    if (!html && preset.command === 'serve') continue;
    const mode = uncertain || (!html && preset.command !== 'build') ? null : policy(supported, option);
    const text = project.inputGeneration.host.readFile(filePath);
    if (text == null || !/(?:au-vite-ignore|<(?:import|require|audio|embed|img|image|input|link|meta|object|source|track|use|video)\b)/i.test(text)) continue;
    const prefix = preset.command == null ? 'Vite: ' : 'Vite ' + preset.command + ': ';
    const first = rows.length;
    let failed = false;
    function record(start: number, end: number, [value, message]: Outcome) {
      if (failed) {
        value = null;
        message = 'A preceding asset stops this template transform. Resolve it and recheck this reference.';
      } else if (value?.endsWith('-error')) {
        // The plugin emits no imports or transformed markup on a failed
        // template. Preserve the actual error, not hypothetical output.
        failed = true;
        for (let index = first; index < rows.length; index++) {
          rows[index] = { ...rows[index]!, value: 'unknown', state: 'unknown',
            message: prefix + 'This template transform fails on another asset. Resolve it and recheck this reference.' };
        }
      }
      rows.push({ rule: 'vite-template-assets', filePath, start, end, value: value ?? 'unknown',
        state: value == null ? 'unknown' : 'known', message: prefix + message, ...(placement ? { placement } : {}) });
    }

    const files = new Map<string, boolean | null>();
    const pending: DefaultTreeAdapterTypes.ChildNode[] = [...parseFragment(text, { sourceCodeLocationInfo: true }).childNodes].reverse();
    while (pending.length) {
      const node = pending.pop()!;
      if (!defaultTreeAdapter.isElementNode(node)) continue;
      const children = 'content' in node ? node.content.childNodes : node.childNodes;
      for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]!);
      const locations = node.sourceCodeLocation?.attrs;
      if (!locations) continue;
      const ignore = locations['au-vite-ignore'];
      if (ignore) {
        record(ignore.startOffset, ignore.endOffset, mode == null ? [null, 'Check whether Vite removes the ignore marker.']
          : mode === 'disabled' ? ['literal', 'The plugin retains the marker.']
            : ['remove', 'The plugin removes the marker and skips asset processing on this element.']);
        continue;
      }
      const names = attributes.get(node.tagName);
      if (!names) continue;
      const values = new Map(node.attrs.map(a => [a.prefix ? a.prefix + ':' + a.name : a.name, a.value]));
      if (node.tagName === 'meta' && !assetMeta(values)) continue;
      for (const name of names) {
        const value = values.get(name);
        const loc = locations[name];
        if (!value || !loc) continue;
        const span = attributeValue(text, loc, value);
        if (!span) continue;
        for (const { start, url } of candidates(value, name.endsWith('srcset'))) {
          const asset = relativeAsset(url);
          if (!asset) continue;
          // The hook caches existence and reports a missing file once per
          // relative path per template, even across different query strings.
          const key = asset.file.startsWith('.') ? asset.file : './' + asset.file;
          const cached = files.has(key);
          if (!cached) files.set(key, failed || mode == null || mode === 'disabled'
            ? null : present(project, filePath, asset.file));
          const exists = files.get(key) ?? null;
          record(span.start + (span.offsets?.[start] ?? start),
            span.start + (span.offsets?.[start + url.length] ?? start + url.length),
            assess(asset, cached && exists === false ? 'ignore' : mode, exists));
        }
      }
    }
    if (!failed && mode != null && /<(?:import|require)\b/i.test(text)) {
      for (const { specifier } of readHtmlTemplateMetadata(text).imports) {
        if (/^\.\.?\//u.test(specifier) && specifier.endsWith('.html') && !/[?#%\\\0]/u.test(specifier)) {
          modules.add(path.resolve(path.dirname(filePath), specifier));
        }
      }
    }
  }
  return rows;
}
