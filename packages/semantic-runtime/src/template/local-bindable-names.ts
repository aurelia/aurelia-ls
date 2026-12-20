import { frameworkRuleEnabled, type SemanticFrameworkRule } from '../framework/versions.js';
import { bindableAttributeNameForProperty } from '../resources/bindable-attribute.js';

export const localBindableRule = 'local-bindable-attributes';

export function checkEffectiveLocalAttributes(rules: readonly SemanticFrameworkRule[] | undefined): boolean {
  return frameworkRuleEnabled(rules, localBindableRule, false);
}

/** Before #2621 the compiler checked all properties, but only explicit
 * attributes. An empty attribute is explicit; imageURL defaults to image-u-r-l. */
export class LocalBindableNames<T> {
  private readonly properties = new Map<string, T>();
  private readonly attributes = new Map<string, T>();

  constructor(private readonly effective: boolean) {}

  static forRules<T>(rules: readonly SemanticFrameworkRule[] | undefined): LocalBindableNames<T> {
    return new LocalBindableNames(checkEffectiveLocalAttributes(rules));
  }

  add(property: string, alias: string | null, nameSite: T, aliasSite: T | null) {
    const attribute = alias ?? (this.effective ? bindableAttributeNameForProperty(property) : null);
    const previous = attribute == null ? undefined : this.attributes.get(attribute);
    const duplicate = previous ?? this.properties.get(property);
    if (duplicate !== undefined) {
      const description = this.effective
        ? 'Bindable property and attribute names must be unique'
        : 'Bindable property and attribute needs to be unique';
      return {
        first: this.effective ? duplicate : null,
        second: previous !== undefined && aliasSite != null ? aliasSite : nameSite,
        message: `${description}; found property: ${property}, attribute: ${attribute ?? '(none)'}.`,
      };
    }
    this.properties.set(property, nameSite);
    if (attribute != null) this.attributes.set(attribute, aliasSite ?? nameSite);
    return null;
  }
}
