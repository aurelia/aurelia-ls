import path from 'node:path';

/** Lexical eligibility only. The build must still select one admitted, file-owned template. */
export function isExactRuntimeTemplatePath(selector: unknown): selector is string {
  return typeof selector === 'string' && selector.endsWith('.html') && !path.win32.isAbsolute(selector)
    && !/[:*?#\0]/u.test(selector) && !selector.split(/[\\/]/u).includes('..');
}
