import { customElement, valueConverter } from '@aurelia/runtime-html';

@valueConverter('format')
class ShellFormat {
  toView(value: string): string { return 'shell:' + value; }
}

@customElement({
  name: 'input-shell',
  capture: true,
  bindables: ['caption'],
  dependencies: [ShellFormat],
  template: '<label><span>${caption}</span><input ...$attrs></label>',
})
export class InputShell {
  caption = '';
}
