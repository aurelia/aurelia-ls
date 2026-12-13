export class MyApp {
  draft = 'first';
  count = 0;
  mounts = 0;
  unmounts = 0;

  increment(): void { this.count++; }
  attached(): void { this.mounts++; }
  detaching(): void { this.unmounts++; }
}
