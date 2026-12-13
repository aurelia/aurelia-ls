import type { SvgAnalyzerService } from '../configuration/svg-analyzer-service.js';
import {
  evaluateStaticCallableTruthiness,
  type StaticCallableExecutionBindings,
  type StaticCallableSlot,
  StaticCallableTruthinessKind,
} from '../evaluation/function-execution.js';
import {
  StaticInvocationKind,
  StaticInvocationNotApplicable,
  staticInvocationValue,
} from '../evaluation/invocation.js';
import { delegateStaticEvaluationRuntimeHost } from '../evaluation/runtime-host.js';
import {
  EvaluationBooleanValue,
  EvaluationBoundaryKind,
  EvaluationBoundaryObjectValue,
  EvaluationBoundaryValue,
  EvaluationObjectProperty,
  EvaluationObjectPropertyState,
  EvaluationStringValue,
  EvaluationValueKind,
} from '../evaluation/values.js';
import { isStandardSvgAttribute } from '../observation/svg-analyzer-data.generated.js';
import { camelCase } from '../strings.js';
import {
  hasHtmlAttribute,
  htmlAttributeValue,
  HtmlNamespaceKind,
  type HtmlAttributeOwnerLike,
  normalizeHtmlTagName,
} from './html-ir.js';
import {
  runtimeAttributeName,
  runtimeNodeName,
} from './runtime-dom-name.js';

/** Minimal element shape consumed by AttrMapper without depending on DOM nodes. */
export interface TemplateAttributeMapperNode extends HtmlAttributeOwnerLike {
  readonly tagName: string;
  readonly namespace?: HtmlNamespaceKind;
}

export class AttributeMapperMapping {
  constructor(
    /** Exact app-authored nodeName key consumed by AttrMapper.map. */
    readonly tagName: string | null,
    /** Exact app-authored attribute key consumed by AttrMapper.map. */
    readonly attributeName: string,
    /** Runtime property key selected for the attribute. */
    readonly propertyName: string,
  ) {}
}

export class AttributeMapperTwoWayRule {
  constructor(
    /** Stable slot for the app predicate retained by the current execution candidate. */
    readonly predicateSlot: StaticCallableSlot,
  ) {}

  matches(
    node: TemplateAttributeMapperNode,
    propertyName: string,
    callables: StaticCallableExecutionBindings,
  ): boolean | null {
    const predicate = callables.target(this.predicateSlot);
    if (predicate == null) {
      return null;
    }
    const predicateNode = predicate.value.declaration;
    const element = new EvaluationBoundaryObjectValue(
      EvaluationBoundaryKind.HostEnvironment,
      'aurelia.attr-mapper.element',
      new Map([
        ['tagName', new EvaluationObjectProperty(
          'tagName',
          new EvaluationStringValue(runtimeNodeName(node.tagName, node.namespace), predicateNode),
          predicateNode,
          EvaluationObjectPropertyState.Closed,
        )],
        ['nodeName', new EvaluationObjectProperty(
          'nodeName',
          new EvaluationStringValue(runtimeNodeName(node.tagName, node.namespace), predicateNode),
          predicateNode,
          EvaluationObjectPropertyState.Closed,
        )],
        ['hasAttribute', new EvaluationObjectProperty(
          'hasAttribute',
          new EvaluationBoundaryValue(
            EvaluationBoundaryKind.HostEnvironment,
            attrMapperHasAttributeBoundaryPath,
            predicateNode,
          ),
          predicateNode,
          EvaluationObjectPropertyState.Closed,
        )],
      ]),
      predicateNode,
    );
    const result = evaluateStaticCallableTruthiness(
      predicate,
      [
        element,
        new EvaluationStringValue(runtimeAttributeName(propertyName, node.namespace), predicateNode),
      ],
      (baseHost) => delegateStaticEvaluationRuntimeHost(baseHost, (frame) => {
        if (
          frame.kind !== StaticInvocationKind.Call
          || frame.callee.value.kind !== EvaluationValueKind.BoundaryValue
          || frame.callee.value.path !== attrMapperHasAttributeBoundaryPath
        ) {
          return StaticInvocationNotApplicable;
        }
        const arguments_ = frame.argumentList.exactEvidence();
        const name = arguments_?.[0]?.value;
        if (name?.kind !== EvaluationValueKind.String) {
          return StaticInvocationNotApplicable;
        }
        return staticInvocationValue(new EvaluationBooleanValue(
          hasHtmlAttribute(node, runtimeAttributeName(name.value, node.namespace)),
          frame.node,
        ));
      }),
    );
    switch (result.kind) {
      case StaticCallableTruthinessKind.True:
        return true;
      case StaticCallableTruthinessKind.False:
        return false;
      case StaticCallableTruthinessKind.Open:
        return null;
    }
  }
}

/**
 * Static service state produced by app-authored AttrMapper customizations.
 *
 * Aurelia keeps this state inside the mutable AttrMapper instance. Semantic-runtime keeps the same service shape while
 * making the statically recognized state explicit so compiler worlds and component worlds can inherit it.
 */
export class AttributeMapperConfiguration {
  static readonly empty = new AttributeMapperConfiguration([], []);

  private readonly mappingsByTag = new Map<string, Map<string, string>>();
  private readonly globalMappings = new Map<string, string>();

  constructor(
    readonly mappings: readonly AttributeMapperMapping[],
    readonly twoWayRules: readonly AttributeMapperTwoWayRule[],
    readonly svgAnalyzer: SvgAnalyzerService = 'noop',
  ) {
    for (const mapping of mappings) {
      if (mapping.tagName == null) {
        this.globalMappings.set(mapping.attributeName, mapping.propertyName);
        continue;
      }
      let tagMappings = this.mappingsByTag.get(mapping.tagName);
      if (tagMappings == null) {
        tagMappings = new Map();
        this.mappingsByTag.set(mapping.tagName, tagMappings);
      }
      tagMappings.set(mapping.attributeName, mapping.propertyName);
    }
  }

  get isEmpty(): boolean {
    return this.mappings.length === 0 && this.twoWayRules.length === 0 && this.svgAnalyzer === 'noop';
  }

  map(
    element: TemplateAttributeMapperNode,
    attr: string,
  ): string | null {
    const attributeName = runtimeAttributeName(attr, element.namespace);
    return this.mappingsByTag.get(runtimeNodeName(element.tagName, element.namespace))?.get(attributeName)
      ?? this.globalMappings.get(attributeName)
      ?? null;
  }

  isTwoWay(
    node: TemplateAttributeMapperNode,
    propertyName: string,
    callables: StaticCallableExecutionBindings,
  ): boolean | null {
    for (const rule of this.twoWayRules) {
      const matches = rule.matches(node, propertyName, callables);
      if (matches !== false) {
        return matches;
      }
    }
    return false;
  }
}

const attrMapperHasAttributeBoundaryPath = 'aurelia.attr-mapper.element.hasAttribute';

export function mapAttribute(
  element: TemplateAttributeMapperNode,
  attr: string,
  svgAnalyzer: SvgAnalyzerService = 'noop',
): string | null {
  const tagName = normalizeHtmlTagName(element.tagName);
  const lowerAttr = attr.toLowerCase();
  const tagMapping = tagName === 'LABEL' && lowerAttr === 'for'
    ? 'htmlFor'
    : tagName === 'IMG' && lowerAttr === 'usemap'
      ? 'useMap'
      : tagName === 'INPUT'
        ? inputAttributeMapping(lowerAttr)
        : (tagName === 'TEXTAREA' && lowerAttr === 'maxlength')
          ? 'maxLength'
          : (tagName === 'TD' || tagName === 'TH')
            ? tableCellAttributeMapping(lowerAttr)
            : null;
  return tagMapping
    ?? globalAttributeMapping(lowerAttr)
    ?? (isDataAttribute(element, attr, svgAnalyzer) ? runtimeAttributeName(attr, element.namespace) : null);
}

export { camelCase as camelCaseAttributeName };

/** TemplateCompiler._compileLet used kernel camelCase until #2446, including for literal attributes. */
export function normalizeLetBindingTarget(target: string, preserveUnderscores = true): string {
  return preserveUnderscores && target.includes('_')
    ? target.replace(/-+([A-Za-z0-9])/g, (_match, char: string) => char.toUpperCase())
    : camelCase(target);
}

export function shouldDefaultToTwoWay(
  owner: TemplateAttributeMapperNode,
  attr: string,
): boolean {
  const lowerAttr = attr.toLowerCase();
  switch (normalizeHtmlTagName(owner.tagName)) {
    case 'INPUT': {
      const type = attributeValue(owner, 'type')?.toLowerCase() ?? '';
      switch (type) {
        case 'checkbox':
        case 'radio':
          return lowerAttr === 'checked';
        default:
          return lowerAttr === 'value'
            || lowerAttr === 'files'
            || lowerAttr === 'value-as-number'
            || lowerAttr === 'value-as-date';
      }
    }
    case 'TEXTAREA':
    case 'SELECT':
      return lowerAttr === 'value';
    default:
      switch (lowerAttr) {
        case 'textcontent':
        case 'innerhtml':
          return hasHtmlAttribute(owner, 'contenteditable');
        case 'scrolltop':
        case 'scrollleft':
          return true;
        default:
          return false;
      }
  }
}

function inputAttributeMapping(attr: string): string | null {
  switch (attr) {
    case 'maxlength':
      return 'maxLength';
    case 'minlength':
      return 'minLength';
    case 'formaction':
      return 'formAction';
    case 'formenctype':
      return 'formEncType';
    case 'formmethod':
      return 'formMethod';
    case 'formnovalidate':
      return 'formNoValidate';
    case 'formtarget':
      return 'formTarget';
    case 'inputmode':
      return 'inputMode';
    default:
      return null;
  }
}

function tableCellAttributeMapping(attr: string): string | null {
  switch (attr) {
    case 'rowspan':
      return 'rowSpan';
    case 'colspan':
      return 'colSpan';
    default:
      return null;
  }
}

function globalAttributeMapping(attr: string): string | null {
  switch (attr) {
    case 'accesskey':
      return 'accessKey';
    case 'contenteditable':
      return 'contentEditable';
    case 'tabindex':
      return 'tabIndex';
    case 'textcontent':
      return 'textContent';
    case 'innerhtml':
      return 'innerHTML';
    case 'scrolltop':
      return 'scrollTop';
    case 'scrollleft':
      return 'scrollLeft';
    case 'readonly':
      return 'readOnly';
    default:
      return null;
  }
}

function isDataAttribute(
  element: TemplateAttributeMapperNode,
  attr: string,
  svgAnalyzer: SvgAnalyzerService,
): boolean {
  const lowerAttr = attr.toLowerCase();
  return lowerAttr.startsWith('data-')
    || lowerAttr.startsWith('aria-')
    || (
      svgAnalyzer === 'standard' && element.namespace === HtmlNamespaceKind.Svg
      && isStandardSvgAttribute(element.tagName, attr)
    );
}

function attributeValue(
  owner: TemplateAttributeMapperNode,
  name: string,
): string | null {
  return htmlAttributeValue(owner, name);
}
