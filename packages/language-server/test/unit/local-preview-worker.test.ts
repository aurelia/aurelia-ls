import { once } from "node:events";
import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { expect, test } from "vitest";
import type { PreviewInput, PreviewLine } from "../../src/local-preview-input.js";

async function preview(workerData: PreviewInput): Promise<PreviewLine | undefined> {
  const worker = new Worker(new URL("../../out/local-preview-worker.js", import.meta.url), { workerData });
  try {
    const [result] = await once(worker, "message");
    return result as PreviewLine | undefined;
  } finally { await worker.terminate(); }
}

test("preview a literal dependency through a sibling re-export; prefer the editor text and never run its code", async () => {
  const root = fs.mkdtempSync(path.join(tmpdir(), "declaration-"));
  const file = (name: string) => path.join(root, name);
  try {
    const text = "<order-total amount.bind=\"total\"></order-total>";
    const input = {
      root, template: { path: file("desk.html"), text }, offset: 2, scripts: [], allowConvention: false,
    };
    fs.writeFileSync(input.template.path, "Different on disk");
    fs.writeFileSync(file("desk.ts"), `
      import { customElement } from 'aurelia';
      import template from './desk.html';
      import { Total } from './choice';
      @customElement({ name: 'order-desk', dependencies: [Total], template })
      export class Desk { total = 10; }
      throw Error("not executable");
    `);
    for (const owner of ["List", "Offer"]) {
      fs.writeFileSync(file(owner + ".ts"), `
        import { customElement, bindable } from 'aurelia';
        @customElement('order-total') export class ${owner}Total { @bindable amount!: number; }
      `);
    }
    const choice = (owner: string) => ({
      path: file("choice.ts"), text: `export { ${owner}Total as Total } from './${owner}';`,
    });
    fs.writeFileSync(choice("List").path, choice("List").text);
    expect(await preview(input)).toMatchObject({
      start: 1, end: 12, summary: "Name match: ListTotal in List.ts", assumption: "Registration not checked.",
    });
    const switched = { ...input, scripts: [choice("Offer")] };
    expect(await preview(switched)).toMatchObject({ summary: "Name match: OfferTotal in Offer.ts" });
    expect(await preview({ ...switched, offset: text.indexOf("amount") })).toMatchObject({
      summary: "Possible: OfferTotal.amount · number",
    });
    expect(await preview({ ...input, root: file("outside") })).toBeUndefined();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
