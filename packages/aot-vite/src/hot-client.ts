import type { AotHotTemplate } from './contracts.js';

/**
 * Append only to the proved definition/payload, never its re-export bridge. Rendering caches
 * the original HTMLTemplateElement.content and clones it into controller.nodes. Preserve both
 * sequences and their identities; no reconstruction, selectors from source, or instance transfer.
 */
export function appendHotClient(code: string, proof: AotHotTemplate | undefined): string {
  if (proof == null) return code;
  const { key, revision, fields } = proof;
  return code + `
if (import.meta.hot) {
  const hot = import.meta.hot;
  const key = ${JSON.stringify(key)};
  let revision = ${JSON.stringify(revision)};
  let fields = ${JSON.stringify(fields)};
  let active;
  let disposed = false;

  function targets(scope, parent) {
    const ids = new Map();
    for (const element of scope.querySelectorAll('[id]')) {
      const id = element.getAttribute('id');
      ids.set(id, ids.has(id) ? null : element);
    }
    return fields.map(({ id, tag, text }) => {
      const element = ids.get(id);
      if (!(element instanceof HTMLElement) || element.parentNode !== parent
        || element.localName !== tag || element.isContentEditable || element.hasAttribute('is')
        || element.childNodes.length !== 1 || !(element.firstChild instanceof Text)
        || element.firstChild.data !== text) return null;
      return { element, text: element.firstChild };
    });
  }
  const cached = targets(template.content, template.content);
  function started(event) {
    const app = event.detail;
    const root = app?.root;
    const controller = root?.controller;
    if (controller?.definition?.template !== template) return;
    if (active !== undefined || event.target !== root.host) {
      active = null;
      return;
    }
    active = {
      app, root, controller, host: root.host, model: controller.viewModel, nodes: controller.nodes,
      live: targets(document, root.host),
    };
  }
  function stopped(event) {
    if (active && event.detail === active.app) active = undefined;
  }
  function valid(before, after) {
    return before.every((entry, i) => entry && entry.element === after[i]?.element && entry.text === after[i].text);
  }
  function apply(update) {
    if (!active || update.from !== revision || typeof update.to !== 'string'
      || !update.to || update.to === revision || !Array.isArray(update.fields)
      || update.fields.length !== fields.length) return false;
    const { app, root, controller, host, model, nodes, live } = active;
    if (!app.isRunning || app.root !== root || root.host !== host || root.controller !== controller
      || !host.isConnected || host.ownerDocument !== document || !controller.isActive
      || controller.host !== host || controller.viewModel !== model || model.$controller !== controller
      || controller.nodes !== nodes || controller.definition.template !== template
      || controller.definition.needsCompile !== false) return false;
    // Validate the entire transaction before touching even the first node.
    if (!valid(cached, targets(template.content, template.content)) || !valid(live, targets(document, host))) return false;
    const owned = new Set(nodes.childNodes);
    for (const [i, field] of fields.entries()) {
      const next = update.fields[i];
      if (!owned.has(live[i].element) || next?.id !== field.id || next.tag !== field.tag
        || typeof next.text !== 'string' || next.text.length === 0) return false;
    }
    for (const [i, next] of update.fields.entries()) {
      if (fields[i].text === next.text) continue;
      cached[i].text.data = next.text;
      live[i].text.data = next.text;
    }
    fields = update.fields;
    revision = update.to;
    return true;
  }
  function receive(update) {
    if (disposed || update?.key !== key) return;
    try { if (apply(update)) return; } catch { /* lost runtime authority */ }
    dispose();
    location.reload();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    active = undefined;
    document.removeEventListener('au-started', started, true);
    document.removeEventListener('au-stopped', stopped, true);
    hot.off('aurelia-aot:text', receive);
  }
  document.addEventListener('au-started', started, true);
  document.addEventListener('au-stopped', stopped, true);
  hot.on('aurelia-aot:text', receive);
  hot.dispose(dispose);
  hot.prune(dispose);
}
`;
}
