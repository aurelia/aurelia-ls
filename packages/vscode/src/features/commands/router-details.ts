import type { VscodeApi } from "../../vscode-api.js";

type Choice = { title: string };

/** Older workbench dialogs don't scroll: a long explanation can hide every button.
 * Keep the original text accessible, and don't show another page of stale evidence. */
export function detailPages(text: string): string[] {
  const pages: string[] = [];
  let page = "";
  let lines = 0;
  const flush = () => {
    if (page.trim()) pages.push(page.trim());
    page = "";
    lines = 0;
  };
  for (const paragraph of text.split(/\r\n?|\n/u)) {
    const chars = Array.from(paragraph);
    for (let offset = 0; offset < Math.max(1, chars.length); offset += 480) {
      const part = chars.slice(offset, offset + 480);
      const cost = Math.max(1, Math.ceil(part.length / 60));
      if (lines + cost > 10) flush();
      page += (page ? "\n" : "") + part.join("");
      lines += cost;
    }
  }
  flush();
  return pages.length ? pages : [""];
}

export async function showRouterDetails(
  vscode: VscodeApi, title: string, text: string, actions: Choice[],
  revalidate: () => Promise<boolean | "recheck" | void>,
) {
  const pages = detailPages(text);
  const label = title.length > 100 ? Array.from(title).slice(0, 98).join("") + "…" : title;
  for (let page = 0; ; page = (page + 1) % pages.length) {
    const more = { title: page === pages.length - 1 ? "First Page" : "More" };
    const choice = await vscode.window.showInformationMessage(
      pages.length === 1 ? label : `${label} · ${page + 1}/${pages.length}`,
      { modal: true, detail: pages[page]! },
      ...actions, ...(pages.length > 1 ? [more] : []),
    );
    if (choice?.title !== more.title) return choice;
    const valid = await revalidate();
    if (valid === "recheck") return valid;
    if (valid === false) return undefined;
  }
}
