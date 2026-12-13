import { statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { AotTemplateAssetResolver, AureliaAotOptions } from './contracts.js';
import { AotViteError } from './aot-vite-error.js';

// Static HTML input policy, as in the post-RC Aurelia Vite plugin. That plugin's string-producing
// transform cannot be applied to compiler-final DOM instructions. Leave URL rendering to Vite.
const assetAttributes = new Map<string, readonly string[]>([
  ['audio', ['src']], ['embed', ['src']], ['img', ['src', 'srcset']], ['image', ['href', 'xlink:href']],
  ['input', ['src']], ['link', ['href', 'imagesrcset']], ['meta', ['content']], ['object', ['data']],
  ['source', ['src', 'srcset']], ['track', ['src']], ['use', ['href', 'xlink:href']], ['video', ['src', 'poster']],
]);

function assetMeta(attributes: ReadonlyMap<string, string>): boolean {
  return /^(?:twitter:image|msapplication-(?:tileimage|config|square70x70logo|square150x150logo|wide310x150logo|square310x310logo))$/i
    .test(attributes.get('name')?.trim() ?? '')
    || /^og:(?:image:url|(?:image|video|audio)(?::secure_url)?)$/i.test(attributes.get('property')?.trim() ?? '');
}

type Replacement = ReturnType<AotTemplateAssetResolver>[number];
type Part = NonNullable<Replacement['parts']>[number];

export function createTemplateAssetResolver(
  options: AureliaAotOptions,
  warn: (file: string, message: string) => void,
  onWatchFile?: (file: string) => void,
): AotTemplateAssetResolver | undefined {
  const policy = options.conventions?.templateAssets ?? (options.compilerTarget === 'post-rc2-preview');
  if (policy === false) return undefined;
  const onMissing = typeof policy === 'object' ? policy.onMissing ?? 'warn' : 'warn';
  if (!['warn', 'error', 'ignore'].includes(onMissing)) {
    throw new AotViteError('AOT_VITE_UNSUPPORTED_BUILD', 'templateAssets.onMissing must be warn, error or ignore.');
  }
  const exists = new Map<string, boolean>();

  function asset(file: string, value: string): Part[] | undefined {
    if (!value || value.includes('${') || /^(?:[/#]|[a-z][a-z\d+.-]*:)/i.test(value)) return;
    const [, encoded, query = '', hash = ''] = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(value)!;
    if (!encoded) return;
    let decoded: string;
    try {
      decoded = decodeURIComponent(encoded);
    } catch {
      return; // As in the official HTML loader, preserve malformed escapes verbatim.
    }
    const source = JSON.stringify(value) + ' referenced by ' + JSON.stringify(file);
    const relative = decoded.startsWith('.') ? decoded : './' + decoded;
    const absolute = resolve(dirname(file), relative).replaceAll('\\', '/');
    const key = file + '\0' + relative;
    if (!exists.has(key)) {
      if (!decoded.includes('\0')) onWatchFile?.(absolute);
      const found = !decoded.includes('\0') && statSync(absolute, { throwIfNoEntry: false })?.isFile() === true;
      exists.set(key, found);
      if (!found) {
        const message = 'Unable to resolve template asset ' + source + '.';
        if (onMissing === 'error') throw new AotViteError('AOT_VITE_RESOLUTION_FAILED', message, file);
        if (onMissing === 'warn') warn(file, message + ' The URL will be left unchanged.');
      }
    }
    if (!exists.get(key)) return;
    if (/[?#]/.test(decoded)) {
      throw new AotViteError('AOT_VITE_RESOLUTION_FAILED',
        'Unsupported template asset filename in ' + source + ': remove encoded Vite ID delimiters.', file);
    }
    const flags = query.slice(1).split('&');
    if (flags.includes('raw')) {
      throw new AotViteError('AOT_VITE_RESOLUTION_FAILED',
        'Template asset ' + source + ' uses ?raw, which imports source text instead of a URL. Remove raw.', file);
    }
    let suffix = flags.includes('url') ? query : '?url' + (query ? '&' + query.slice(1) : '');
    if (hash && /\.svg$/i.test(decoded) && !flags.includes('inline') && !flags.includes('no-inline')) {
      suffix += '&no-inline';
    }
    // A patch payload may be virtual and the TS carrier may be in a different directory.
    return [{ specifier: absolute + suffix }, ...(hash ? [hash] : [])];
  }

  return (file, tag, attributes) => {
    if (attributes.has('au-vite-ignore')) return [{ name: 'au-vite-ignore', parts: null }];
    if (tag === 'meta' && !assetMeta(attributes)) return [];
    const result: Replacement[] = [];
    for (const name of assetAttributes.get(tag) ?? []) {
      const value = attributes.get(name);
      if (!value) continue;
      const parts = name.endsWith('srcset') ? srcset(value, url => asset(file, url)) : asset(file, value);
      if (parts != null) result.push({ name, parts });
    }
    return result;
  };
}

/** Split on HTML URL boundaries, not every comma: data URLs, filenames and descriptors can contain commas. */
function srcset(value: string, asset: (url: string) => Part[] | undefined): Part[] | undefined {
  const parts: Part[] = [];
  let copied = 0;
  const candidate = /[^\t\n\f\r ,][^\t\n\f\r ]*/g;
  for (let match; (match = candidate.exec(value)) != null;) {
    const url = match[0].replace(/,+$/, '');
    const resolved = asset(url);
    if (resolved != null) {
      if (match.index > copied) parts.push(value.slice(copied, match.index));
      parts.push(...resolved);
      copied = match.index + url.length;
    }
    if (url !== match[0]) continue;
    let parentheses = false;
    while (candidate.lastIndex < value.length) {
      const char = value[candidate.lastIndex++];
      if (char === '(') parentheses = true;
      else if (char === ')') parentheses = false;
      else if (char === ',' && !parentheses) break;
    }
  }
  if (!parts.length) return;
  if (copied < value.length) parts.push(value.slice(copied));
  return parts;
}
