import { customElement, valueConverter } from '@aurelia/runtime-html';
import { InputShell } from './input-shell.js';
import template from './name-editor.html';

@valueConverter('format')
class CallerFormat {
  toView(value: string): string { return 'caller:' + value; }
}

@customElement({ name: 'name-editor', template, dependencies: [InputShell, CallerFormat] })
export class NameEditor {
  message = 'alpha';
  visible = true;
  edits: string[] = [];

  record(value: string): void { this.edits.push(value); }
}
