import { resolve } from 'aurelia';
import { IRouter } from '@aurelia/router';

export class Desk {
  readonly router = resolve(IRouter);

  fleet() {
    return this.router.load('reports');
  }
}
