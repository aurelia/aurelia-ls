import assert from 'node:assert/strict';
import { routingApp } from './routing-app.mjs';

// The saved preferences and the current list of delivery areas came from
// different requests. The first objects have the same ID, not the same identity.
export function alertsFixture({
  control = 'checkbox', mode = 'bind', matcher = true, copy = false, ...rest
} = {}) {
  assert.ok(['checkbox', 'multiple'].includes(control));
  assert.ok(['bind', 'to-view', 'from-view'].includes(mode));
  assert.equal(typeof matcher, 'boolean');
  assert.equal(typeof copy, 'boolean');
  const { files, module, html, language, add, stage } = routingApp('delivery-alerts', 'Delivery alerts', { ...rest, router: false });
  const ts = text => language === 'ts' ? text : '';
  const script = module('app');
  const view = html('app');
  const converter = copy ? `
@valueConverter('copy')
export class Copy {
  toView(items${ts(': Area[]')}) { return items.slice(); }
  fromView(items${ts(': Area[]')}) { return items; }
}
` : '';
  files[script] = `import { customElement, valueConverter } from '@aurelia/runtime-html';
import template from './app.html';
${ts('\ninterface Area { id: number; name: string; }\n')}
@valueConverter('minutes')
export class Minutes {
  toView(value${ts(': number')}) { return String(value); }
  fromView(value${ts(': string')}) { return Number(value); }
}
${converter}
@customElement({ name: 'delivery-alerts', template, dependencies: [Minutes${copy ? ', Copy' : ''}] })
export class App {
  areas = [{ id: 1, name: 'North' }, { id: 2, name: 'South' }];
  _selected${ts(': Area[]')} = [{ id: 1, name: 'North' }];
  _enabled = false;
  managed = true;
  lead = 15;
  dirty = false;
  saved = '';

  sameArea(a${ts(': Area')}, b${ts(': Area')}) { return a.id === b.id; }

  get selected() { return this._selected; }
  set selected(value${ts(': Area[]')}) {
    this._selected = value;
    this.dirty = true;
  }

  get enabled() { return this._enabled; }
  set enabled(value${ts(': boolean')}) {
    this._enabled = value;
    this.dirty = true;
  }

  save() {
    this.saved = this.selected.map(area => area.name).join(', ');
    this.dirty = false;
  }
}
`;
  const match = matcher ? ' matcher.bind="sameArea"' : '';
  const binding = (control === 'checkbox' ? 'checked.' : 'value.') + mode + '="selected' + (copy ? ' | copy' : '') + '"';
  const choices = control === 'checkbox'
    ? `<label repeat.for="area of areas">
    <input type="checkbox" model.bind="area"${match} ${binding}> \${area.name}
  </label>`
    : `<select multiple${match} ${binding}>
    <option repeat.for="area of areas" model.bind="area">\${area.name}</option>
  </select>`;
  files[view] = `<h1>Delivery alerts</h1>
<fieldset id="areas">
  <legend>Delivery areas</legend>
  ${choices}
</fieldset>
<label><input id="enabled" type="checkbox" checked.bind="enabled"> Email alerts</label>
<label><input id="managed" type="checkbox" checked.to-view="managed"> Managed by dispatch</label>
<label>Lead time
  <select id="lead" value.bind="lead | minutes">
    <option value="15">15 minutes</option>
    <option value="30">30 minutes</option>
  </select>
</label>
<button id="save" click.trigger="save()">Save</button>
<output id="saved">\${saved}</output>
<p id="status">\${dirty ? 'Unsaved changes' : 'Up to date'}</p>
`;
  const input = control === 'checkbox' ? '#areas input' : '#areas select';
  add('membership', 'binding', view, binding, 'selected', input);
  add('model', 'binding', view, 'model.bind="area"', 'area', control === 'checkbox' ? input : '#areas option');
  if (matcher) add('matcher', 'binding', view, match, 'sameArea', input);
  add('scalar', 'binding', view, 'checked.bind="enabled"', 'enabled', '#enabled');
  add('direction', 'binding', view, 'checked.to-view="managed"', 'managed', '#managed');
  add('converted', 'binding', view, 'value.bind="lead | minutes"', 'lead', '#lead');
  add('converter', 'binding', view, 'value.bind="lead | minutes"', 'minutes', '#lead');
  add('selection-setter', 'member', script, 'set selected(', 'selected', input);
  add('enabled-setter', 'member', script, 'set enabled(', 'enabled', '#enabled');
  return stage();
}
