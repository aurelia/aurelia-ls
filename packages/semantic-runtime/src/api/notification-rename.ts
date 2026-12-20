import ts from 'typescript';
import { semanticSourceReferenceHostPath } from '../boot/source-ownership.js';
import type { AureliaAppWorldProjectEmission } from '../configuration/app-world-project-pass.js';
import { hasStaticModifier, readPropertyName, unwrapExpression } from '../evaluation/ts-syntax.js';
import { ExpressionParser } from '../expression/expression-parser.js';
import { ExpressionParseResultKind } from '../expression/parse-result-algebra.js';
import { visitExpressionAstNodes } from '../expression/parse-result-inspection.js';
import type { KernelStore } from '../kernel/store.js';
import { notificationDecorator } from '../observation/notification-decorator.js';
import type { TemplateCompilableResourceDefinition } from '../resources/resource-definition.js';
import { ResourceRegistryDependencyKind } from '../resources/resource-reference.js';
import { hasOpenWatchMetadata, isWatchOnlyDefinitionSeam, type WatchDefinition } from '../resources/watch-definition.js';
import { checkerPropertySymbol } from '../type-system/checker-node-helpers.js';
import type { TypeSystemRelatedMemberFamily } from '../type-system/related-member-symbols.js';
import { describeAddress, semanticExactSourceReference, sourceReferenceForProjectTsNode, type SemanticSourceReference } from './source-reference.js';
import { watcherRenameEvidence } from './watcher-rename.js';

export interface NotificationRename {
  readonly callbacks: SemanticSourceReference[];
  readonly keys: SemanticSourceReference[];
  participates: boolean;
  conflict?: string;
  uncertain?: string;
}

/**
 * The checker knows about program references, not a string interpreted by a
 * controller or the descriptor's derived callback. Join on the declaration
 * family, never the spelling alone. The result is not yet edit authority.
 */
export function notificationRename(
  store: KernelStore, emission: AureliaAppWorldProjectEmission, target: SemanticSourceReference,
  family: TypeSystemRelatedMemberFamily | null | undefined, oldName: string, newName: string | null,
): NotificationRename {
  const result: NotificationRename = { callbacks: [], keys: [], participates: false };
  const types = emission.typeSystem;
  const declarations = new Set<ts.ClassLikeDeclarationBase>();
  const memberClass = (file: string, start: number, end: number) => {
    const source = types.readProgramSourceFileByHostPath(file);
    if (!source) return;
    const owner = enclosingClass(source, start, end);
    const matches = (node: ts.Node) => node.getStart() === start && node.end === end;
    if (owner?.members.some(member => ts.isConstructorDeclaration(member)
      ? member.parameters.some(p => ts.isParameterPropertyDeclaration(p, member) && matches(p.name))
      : member.name && matches(member.name) && !hasStaticModifier(member))) declarations.add(owner);
  };
  const file = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, target);
  if (file && target.start != null && target.end != null) memberClass(file, target.start, target.end);
  for (const ref of family?.references ?? []) {
    if (ref.isDeclaration && ref.text === oldName) memberClass(ref.fileName, ref.start, ref.end);
  }
  if (!declarations.size) return result;

  const projected = watcherRenameEvidence(store, emission, family, target, oldName, newName);
  const owners = new Set(declarations);
  const resources = new Map<ts.ClassLikeDeclarationBase, TemplateCompilableResourceDefinition[]>();
  const related = (owner: ts.ClassLikeDeclarationBase) =>
    declarations.has(owner) || types.readClassPrototypeChain(owner).some(base => declarations.has(base));
  // An inherited descriptor looks up its callback on the concrete instance,
  // even when a subclass has no template or resource definition of its own.
  if ([...declarations].some(owner => owner.members.some(member => ts.isPropertyDeclaration(member)
    && readPropertyName(member.name) === oldName && ts.getDecorators(member)?.length))) {
    const visit = (node: ts.Node) => {
      if (ts.isClassLike(node) && node.heritageClauses?.length && related(node)) owners.add(node);
      ts.forEachChild(node, visit);
    };
    for (const source of types.readProjectEditableProgramSourceFiles()) ts.forEachChild(source, visit);
  }
  for (const resource of emission.resources.readDefinitions()) {
    if (!('watches' in resource)) continue;
    const site = semanticExactSourceReference(describeAddress(store,
      resource.target.declarationSourceAddressHandle ?? resource.target.addressHandle));
    const file = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, site);
    if (file == null || site?.start == null || site.end == null) continue;
    const source = types.readProgramSourceFileByHostPath(file);
    const owner = source && enclosingClass(source, site.start, site.end);
    if (!owner || !related(owner)) continue;
    owners.add(owner);
    const rows = resources.get(owner) ?? [];
    rows.push(resource);
    resources.set(owner, rows);
  }

  const handlers = new Set<ts.MethodDeclaration>();
  const pinned = new Set<string>();
  for (const owner of owners) {
    const checker = types.checker;
    const type = types.readRuntimeTargetType(owner);
    const lookup = (name: string) => type && checkerPropertySymbol(checker, type, name);
    const definitions = resources.get(owner) ?? [];
    const metadata = definitions.flatMap(resource => resource.watches);
    const forwarded: ts.Decorator[] = [];
    const inspected = new Set<WatchDefinition>();
    const message = (what: string) => `Cannot prove how ${what} would observe '${oldName}' after the rename.`;

    // The dependency list already selected the effective hooks (including
    // inheritance and replacement). Look up handlers on the *receiver*;
    // a handler need not be declared alongside the observed field.
    for (const resource of definitions) for (const hook of resource.dependencies) {
      const kind = hook.registryKind === ResourceRegistryDependencyKind.ChildrenLifecycleHooks ? '@children'
        : hook.registryKind === ResourceRegistryDependencyKind.SlottedLifecycleHooks ? '@slotted' : null;
      const field = hook.localName;
      if (!kind || !field) continue;
      const callback = hook.contentCallback ?? `${field}Changed`;
      if (hook.contentCallback === null) {
        if (oldName === field || oldName === callback || newName === callback) result.uncertain = message(`${kind} callback options`);
        continue;
      }
      if (oldName === callback || newName === callback) {
        result.conflict = `Renaming '${oldName}' would disconnect or capture the ${kind} callback '${callback}' on '${resource.name}'.`;
      }
      if (oldName !== field) continue;
      result.participates = true;
      if (hook.contentCallback !== undefined) continue;
      if (lookup(callback)) {
        result.conflict = `Renaming '${field}' alone could disconnect the ${kind} callback '${callback}' on '${resource.name}'.`;
      } else if (newName != null && lookup(`${newName}Changed`)) {
        result.conflict = `Renaming '${field}' would attach the ${kind} callback '${newName}Changed' on '${resource.name}'.`;
      }
    }

    // A watch key is an Aurelia expression, not a TypeScript string reference.
    // Edit only a direct, unescaped single-name argument. A constant, shared
    // metadata value or nested expression can serve more than one receiver.
    function expression(text: string, literal?: ts.StringLiteralLike, inherited = false) {
      const match = watchAccess(text, oldName, newName);
      if (match === 'none') return;
      if (match === 'capture' && newName != null) {
        result.conflict = `Renaming '${oldName}' to '${newName}' could retarget an existing @watch expression.`;
        return;
      }
      const watch = literal && metadata.find(item => {
        const key = item.expression.propertyKey;
        const source = semanticExactSourceReference(describeAddress(store, key?.target?.addressHandle ?? null));
        if (key?.text !== text || source?.start !== literal.getStart() + 1 || source.end !== literal.end - 1) return false;
        const path = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, source);
        return path != null && types.readProgramSourceFileByHostPath(path) === literal.getSourceFile();
      });
      if (watch) inspected.add(watch);
      const source = watch && semanticExactSourceReference(describeAddress(store, watch.expression.propertyKey?.target?.addressHandle ?? null));
      if (match === 'open' && source && projected.unrelated(source)) return;
      // The exact same decorator literal can feed a sibling with an
      // independent declaration. A projected read on this receiver does
      // not authorize rewriting that shared key for every receiver.
      if (inherited && match === 'direct') {
        result.uncertain = message('this inherited @watch key');
      } else if (match !== 'direct' || !source || !literal || literal.getText().slice(1, -1) !== oldName
        || !lookup(oldName) || (newName != null && watchAccess(newName, newName, null) !== 'direct')) {
        result.uncertain = message('this @watch expression');
      } else {
        result.participates = true;
        result.keys.push(source);
      }
    }

    for (const receiver of types.readClassPrototypeChain(owner)) {
      for (const node of [receiver, ...receiver.members]) {
        if (!ts.canHaveDecorators(node)) continue;
        for (const decorator of ts.getDecorators(node) ?? []) {
          const syntax = unwrapExpression(decorator.expression);
          const call = ts.isCallExpression(syntax) ? syntax : null;
          const kind = notificationDecorator(types, call?.expression ?? syntax);
          const arg = call?.arguments[0] && unwrapExpression(call.arguments[0]);
          if (kind === 'open') result.uncertain = message('an indirect or mutable notification decorator');
          if (kind === 'watch' || kind === 'wrapped-watch') {
            if (arg && ts.isStringLiteralLike(arg)) {
              // A forwarding function can veto an affected rename, but its
              // argument isn't a proved, editable Aurelia key.
              expression(arg.text, kind === 'watch' ? arg : undefined, receiver !== owner);
              if (kind === 'wrapped-watch') forwarded.push(decorator);
            } else if (arg && (ts.isArrowFunction(arg) || ts.isFunctionExpression(arg))) {
              if (hasUnprovedWatchAccess(arg, family, oldName)
                && !projected.unrelated(sourceReferenceForProjectTsNode(emission.project, arg))) {
                result.uncertain = message('a computed @watch dependency');
              }
            } else {
              result.uncertain = message('a computed @watch key');
            }
            if (node === receiver && call?.arguments[1]) {
              const callback = unwrapExpression(call.arguments[1]);
              if (ts.isStringLiteralLike(callback)) pinned.add(callback.text);
              else if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback)) {
                result.uncertain = message('a computed @watch callback');
              }
            }
          }
          if (kind !== 'observable' && kind !== 'wrapped-observable') continue;
          const field = ts.isPropertyDeclaration(node);
          if (field && hasStaticModifier(node)) continue;
          const property = field ? readPropertyName(node.name) : observableProperty(arg);
          const handler = observableCallback(arg, field);
          if (property == null || handler === undefined) {
            result.uncertain = message('dynamic @observable metadata');
            continue;
          }
          const callback = handler ?? `${property}Changed`;
          if (kind === 'wrapped-observable') {
            if (oldName === property || newName === property || oldName === callback || newName === callback) {
              result.uncertain = message('a wrapper around @observable');
            }
            pinned.add(callback);
            continue;
          }
          if (handler != null) pinned.add(callback);
          if (oldName === callback) {
            result.conflict = `'${oldName}' is the @observable callback for '${property}'. Renaming it alone could disconnect notifications.`;
          }
          if (newName === callback && newName !== oldName) {
            result.conflict = `Renaming '${oldName}' would attach the @observable callback '${callback}'.`;
          }
          if (!field && (oldName === property || newName === property)) {
            result.uncertain = message('a class-level @observable key');
          }
          if (property !== oldName || !field) continue;
          result.participates = true;
          if (handler != null) continue;
          if (newName != null && newName !== oldName && lookup(`${newName}Changed`)) {
            result.conflict = `Renaming '${oldName}' would attach the existing '${newName}Changed' callback.`;
          }
          const method = lookup(callback);
          if (!method) continue;
          const declaration = method.valueDeclaration;
          if (!declaration || !ts.isMethodDeclaration(declaration) || declaration.parent !== receiver
            || !ts.isIdentifier(declaration.name) || declaration.name.text !== callback) {
            result.uncertain = message(`the inherited or indirect '${callback}' callback`);
            continue;
          }
          handlers.add(declaration);
        }
      }
    }
    // Replacement of the parser needs a closed set of *all* watches. Rename
    // can instead account for a literal key forwarded unchanged: expression()
    // checked both spellings above, without authorizing an edit to that key.
    // Never discharge another unknown (including one on the same class).
    for (const resource of definitions) {
      if (hasOpenWatchMetadata(store, resource, seam => {
        if (!forwarded.length || !isWatchOnlyDefinitionSeam(seam)) return true;
        const site = semanticExactSourceReference(describeAddress(store, seam.addressHandle));
        const file = semanticSourceReferenceHostPath(emission.project.workspaceRootDir, site);
        const source = file && types.readProgramSourceFileByHostPath(file);
        return !forwarded.some(d => d.getSourceFile() === source && d.getStart() === site?.start && d.end === site.end);
      })) result.uncertain ??= message(`open watch metadata on '${resource.name}'`);
    }
    for (const watch of metadata) {
      if (!inspected.has(watch) && watch.expression.propertyKey?.text != null) expression(watch.expression.propertyKey.text);
      const method = watch.callback.methodName;
      if (method?.text) {
        const origin = semanticExactSourceReference(describeAddress(store, method.target?.addressHandle ?? null));
        // A method decorator follows the method itself, not a string lookup.
        const handler = lookup(method.text)?.valueDeclaration;
        const token = handler && ts.isMethodDeclaration(handler) ? handler.name : null;
        if (!token || !origin || origin.start !== token.getStart() || origin.end !== token.end) pinned.add(method.text);
      }
    }
  }
  if (!projected.complete(result.keys)) {
    result.uncertain ??= `A watcher may be affected outside the verified references to '${oldName}'. Review its dependency before renaming.`;
  }
  if (pinned.has(oldName) || (newName != null && pinned.has(newName))) {
    result.conflict = `Renaming '${oldName}' would disconnect or capture a named notification callback.`;
  }
  if (handlers.size && (pinned.has(`${oldName}Changed`) || (newName && pinned.has(`${newName}Changed`)))) {
    result.conflict = `The derived '${oldName}Changed' handler also participates in a named callback.`;
  }
  for (const method of handlers) result.callbacks.push(sourceReferenceForProjectTsNode(emission.project, method.name));
  return result;
}

function enclosingClass(source: ts.SourceFile, start: number, end: number): ts.ClassLikeDeclaration | undefined {
  function find(node: ts.Node): ts.ClassLikeDeclaration | undefined {
    if (node.pos > start || node.end < end) return;
    return ts.forEachChild(node, find) ?? (ts.isClassLike(node) ? node : undefined);
  }
  return find(source);
}

function observableProperty(arg: ts.Expression | null | undefined): string | null {
  if (arg && ts.isStringLiteralLike(arg)) return arg.text;
  const name = arg && ts.isObjectLiteralExpression(arg) && arg.properties.find(prop => prop.name && readPropertyName(prop.name) === 'name');
  return name && ts.isPropertyAssignment(name) && ts.isStringLiteralLike(name.initializer) ? name.initializer.text : null;
}

/** null: derived; undefined: open. The decorator uses callback || name + 'Changed'. */
function observableCallback(arg: ts.Expression | null | undefined, field: boolean): string | null | undefined {
  if (!arg || !field && ts.isStringLiteralLike(arg)) return null;
  if (!ts.isObjectLiteralExpression(arg)) return undefined;
  let callback: string | null | undefined = null;
  for (const prop of arg.properties) {
    if (!prop.name || ts.isComputedPropertyName(prop.name)) return undefined;
    if (readPropertyName(prop.name) !== 'callback') continue;
    if (!ts.isPropertyAssignment(prop)) return undefined;
    const value = unwrapExpression(prop.initializer);
    callback = ts.isStringLiteralLike(value) ? value.text || null : undefined;
  }
  return callback;
}

/** A typed dependency function can already participate in the checker family.
 * A weakly typed read of the same key is not proof of an unrelated property. */
function hasUnprovedWatchAccess(
  fn: ts.FunctionExpression | ts.ArrowFunction, family: TypeSystemRelatedMemberFamily | null | undefined, property: string,
): boolean {
  function visit(node: ts.Node): boolean {
    const key = ts.isPropertyAccessExpression(node) ? node.name
      : ts.isElementAccessExpression(node) ? node.argumentExpression
      : ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) ? node.propertyName ?? node.name
      : null;
    if (key) {
      const literal = ts.isStringLiteralLike(key);
      if (ts.isElementAccessExpression(node) && !literal && !ts.isNumericLiteral(key)) return true;
      if ((literal || ts.isIdentifier(key)) && key.text === property) {
        const start = key.getStart() + (literal ? 1 : 0);
        const file = key.getSourceFile().fileName;
        if (!family?.references.some(site => site.fileName === file && site.start === start && site.text === property)) return true;
      }
    }
    return ts.forEachChild(node, visit) ?? false;
  }
  return visit(fn);
}

function watchAccess(text: string, oldName: string, newName: string | null): 'direct' | 'open' | 'capture' | 'none' {
  const parsed = new ExpressionParser().parse(text, 'IsProperty');
  if (parsed.kind !== ExpressionParseResultKind.ExpressionSuccess) return 'open';
  const root = parsed.ast;
  if (root.$kind === 'AccessScope' && text === oldName && root.name.name === oldName) return 'direct';
  let match = false;
  let capture = false;
  visitExpressionAstNodes(root, node => {
    if (node.$kind === 'AccessScope' || node.$kind === 'CallScope' || node.$kind === 'AccessMember' || node.$kind === 'CallMember') {
      match ||= node.name.name === oldName;
      capture ||= node.name.name === newName;
    }
    if (node.$kind === 'AccessKeyed') match = true;
  });
  return match ? 'open' : capture ? 'capture' : 'none';
}
