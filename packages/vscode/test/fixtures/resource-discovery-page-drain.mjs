// Only the app source is shared. Each harness stages it under its own project
// topology and independently checks the facts visible at its boundary.
export function pageDrainMainSource() {
  const resources = Array.from({ length: 501 }, (_, index) => {
    const suffix = index.toString().padStart(3, "0");
    return {
      className: `PageDrainResource${suffix}`,
      resourceName: `page-drain-${suffix}`,
    };
  });
  return [
    "import Aurelia, { customElement } from 'aurelia';",
    "",
    ...resources.flatMap(({ className, resourceName }) => [
      `@customElement({ name: '${resourceName}', template: '<template>${resourceName}</template>' })`,
      `export class ${className} {}`,
      "",
    ]),
    "@customElement({ name: 'page-drain-app', template: '<template>page drain</template>' })",
    "export class PageDrainApp {}",
    "",
    "Aurelia",
    "  .register(",
    ...resources.map(({ className }) => `    ${className},`),
    "  )",
    "  .app(PageDrainApp)",
    "  .start();",
    "",
  ].join("\n");
}
