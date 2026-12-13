import { bindable } from '@aurelia/runtime-html';

export class RuntimePanel {
  @bindable({ set: (value: unknown) => String(value).trim() }) value = '';
  @bindable onPick!: (choice: string) => void;
  express = false;

  get markup(): string {
    return this.express
      ? '<button id="rate" click.trigger="onPick(\'express:\' + value)">Express to ${value}</button>'
      : '<button id="rate" click.trigger="onPick(\'standard:\' + value)">Standard to ${value}</button>';
  }
}
