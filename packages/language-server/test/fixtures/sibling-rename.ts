export const applications = ["north", "south"] as const;
export type AppName = typeof applications[number];
export type Sharing = "alias" | "barrel" | "view" | "model" | "copies";

export const source = (app: AppName, name: string) => `apps/${app}/src/${name}`;

/** The same binding can cross a package boundary or merely look identical on disk. */
export function siblingRenameFiles(owner: AppName, sharing: Sharing) {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "dispatch", private: true, workspaces: ["apps/*"] }),
  };
  for (const app of applications) {
    const peer = owner !== app;
    const shared = peer && (sharing === "alias" || sharing === "barrel");
    const barrel = peer && sharing === "barrel";
    const model = peer && sharing === "model" ? `../${owner}/src/*` : "./src/*";
    const view = peer && sharing === "view" ? `../../${owner}/src/queue.html` : "./queue.html";
    const put = (name: string, ...lines: string[]) => { files[source(app, name)] = lines.join("\r\n") + "\r\n"; };
    files[`apps/${app}/package.json`] = JSON.stringify({
      name: `@dispatch/${app}`, private: true, type: "module", dependencies: { aurelia: "2.0.0-rc.2" },
    });
    files[`apps/${app}/tsconfig.json`] = JSON.stringify({
      compilerOptions: {
        target: "ES2022", module: "ESNext", moduleResolution: "Bundler",
        strict: true, skipLibCheck: true, types: [], noEmit: true,
        paths: { "@ui/*": [shared ? `../${owner}/src/*` : "./src/*"], "@model/*": [model] },
      },
      include: ["src"],
    });
    put("main.ts", "import Aurelia from 'aurelia'; import { App } from './app'; Aurelia.app(App).start();");
    put("views.d.ts", "declare module '*.html' { const value: string; export default value; }");
    if (barrel) put("ui.ts", `export { ShippingQueue } from '../../${owner}/src/queue';`);
    put("app.ts",
      "import { customElement } from 'aurelia'; import template from './app.html';",
      `import { ShippingQueue } from '${barrel ? "./ui" : "@ui/queue"}';`,
      "import type { Shipment } from '@model/details';",
      "@customElement({ name: 'dispatch-app', dependencies: [ShippingQueue], template })",
      "export class App { caption = 'Board'; current: Shipment[] = []; debugCount = 0; }",
    );
    put("app.html", "<h1>🚚 ${caption}</h1>", '<shipping-queue shipments.bind="current"></shipping-queue>');
    if (!peer || sharing !== "model") put("details.ts", "export interface Shipment { bay?: string; }");
    if (shared) continue;
    put("queue.ts",
      "import { customElement, bindable } from 'aurelia';",
      `import template from '${view}';`,
      "import type { Shipment } from '@model/details';",
      "@customElement({ name: 'shipping-queue', template })",
      "export class ShippingQueue { @bindable shipments: readonly Shipment[] = []; }",
    );
    if (!peer || sharing !== "view") put("queue.html", '<li repeat.for="item of shipments">🧾 ${item.bay}</li>');
  }
  return files;
}
