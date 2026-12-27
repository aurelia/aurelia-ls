import path from 'node:path';
import type { ProjectBootFrame } from '../boot/frames.js';
import { hostPathExists } from '../boot/host-files.js';
import { HtmlNamespaceKind } from '../template/html-ir.js';
import { parseHtmlDocumentDraft, type ParsedHtmlNodeDraft } from '../template/html-parse-materializer.js';
import { TemplateRecoveryPolicy } from '../template/parse-context.js';
import { runtimeAttributeName, runtimeLocalName } from '../template/runtime-dom-name.js';

/** The browser supplies document.baseURI. The configured base wins. In
 * its absence a root index.html can supply evidence, not proof of what a
 * server, a different entry page or a deployment transform will serve. */
export interface RouterDeployment {
  readonly basis: 'configured' | 'index.html' | 'assumed' | 'open';
  readonly pathname: string;
}

const assumed: RouterDeployment = { basis: 'assumed', pathname: '/' };
const open: RouterDeployment = { basis: 'open', pathname: '/' };

function pathname(value: string, basis: 'configured' | 'index.html'): RouterDeployment {
  // A relative <base> needs the document URL. A relative configured
  // pathname, in contrast, is assigned via URL.pathname at the origin.
  if ((basis === 'index.html' && !value.startsWith('/')) || value.startsWith('//')
    || /[^/\w.~%-]/u.test(value) || /%(?![\da-f]{2})/iu.test(value)
    || value.replace(/%2e/giu, '.').split('/').some(part => part === '.' || part === '..')) return open;
  return { basis, pathname: value.startsWith('/') ? value : '/' + value };
}

function firstBase(nodes: readonly ParsedHtmlNodeDraft[]): RouterDeployment | null {
  for (const node of nodes) {
    if (node.namespace !== HtmlNamespaceKind.Html || !node.tagName) continue;
    const tag = runtimeLocalName(node.tagName, node.namespace);
    if (tag === 'base') {
      const field = node.attributes.find(attr => runtimeAttributeName(attr.rawName, node.namespace) === 'href');
      if (field) return field.recoveries.length || node.recoveries.length ? open : pathname(field.value, 'index.html');
    }
    // Never use a base tag from a component's template or from inert markup.
    if (tag === 'html' || tag === 'head') {
      const child = firstBase(node.children);
      if (child) return child;
    }
  }
  return null;
}

export function routerDeployment(project: ProjectBootFrame, configured: string | null): RouterDeployment {
  if (configured != null) return pathname(configured, 'configured');
  const shell = path.join(project.rootDir, 'index.html');
  const host = project.inputGeneration.host;
  if (!hostPathExists(host, shell)) return assumed;
  const text = host.readFile(shell);
  if (text == null) return open;
  if (!/<base\b/iu.test(text)) return assumed;
  return firstBase(parseHtmlDocumentDraft(text, TemplateRecoveryPolicy.Recover).rootNodes) ?? assumed;
}
