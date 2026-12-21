import path from 'node:path';
import type { AureliaAppWorldProjectEmission as App } from '../configuration/app-world-project-pass.js';
import type { KernelStore } from '../kernel/store.js';
import { readContext } from '../router/navigation-context.js';
import { templateParameterTargetAt } from '../router/template-parameter-target.js';
import type { SemanticRuntimeSourceCursorInput } from './contracts.js';
import type { SemanticNavigationContext } from './navigation-context.js';
import type { TemplateResourceCursorSelection as Selection } from './template-completion.js';
import { uncertainBindingAtCursor } from './template-binding-uncertainty.js';

/** A template field is another entrance to its getRouteParameters call.
 * The selected HTML range stays the origin. Examples belong to the call,
 * not necessarily to a value retained by this component. */
export function templateParameterRead(
  store: KernelStore, app: App, selections: readonly Selection[],
  cursor: SemanticRuntimeSourceCursorInput, incoming: boolean,
): SemanticNavigationContext | null {
  if (selections.length !== 1 || cursor.offset == null) return null;
  const selected = selections[0]!;
  const target = templateParameterTargetAt(store, app, selected.resource, path.resolve(app.project.workspaceRootDir, cursor.filePath), cursor.offset);
  if (!target || uncertainBindingAtCursor(store, [selected.resource], cursor)) return null;
  return readContext(store, app, target, incoming);
}
