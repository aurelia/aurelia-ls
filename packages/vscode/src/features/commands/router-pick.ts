import type { CancellationToken, QuickInputButton } from "vscode";
import type { VscodeApi } from "../../vscode-api.js";
import type { MigrationItem } from "./router-migration-items.js";
import { tools } from "./router-site-items.js";

/** Keep the resting view readable. Expose bounded, otherwise hidden evidence
 * to native fuzzy search only while filtering; never replace the site's identity. */
export function searchItems(items: readonly MigrationItem[], text: string): readonly MigrationItem[] {
  const query = text.trim().toLowerCase();
  if (!query) return items;
  return items.map(item => {
    const site = item.site;
    if (!site) return item;
    if ([item.label, item.description, item.detail].some(value => value?.toLowerCase().includes(query))) return item;
    const terms = [...site.owners, ...site.placements, ...site.searchTerms];
    const match = terms.find(term => term.toLowerCase().includes(query));
    return match ? { ...item, detail: `${match} · ${item.detail ?? ""}` } : item;
  });
}

/** One native surface for the whole searchable list, with an explicit keyboard
 * equivalent for every title button. Selection never comes from command arguments. */
export async function routerPick(
  vscode: VscodeApi, token: CancellationToken,
  { title, items, placeholder, back, focus, search }: {
    readonly title: string; readonly items: readonly MigrationItem[]; readonly placeholder: string;
    readonly back?: boolean; readonly focus?: MigrationItem; readonly search?: string;
  },
) {
  if (token.isCancellationRequested) return undefined;
  const picker = vscode.window.createQuickPick<MigrationItem>();
  const actions = new Map<QuickInputButton, MigrationItem>();
  if (back) actions.set(vscode.QuickInputButtons.Back, { label: "Back to Project", action: "back" });
  for (const tool of tools) {
    const item = items.find(row => row.action === tool.action && row.label === tool.label);
    if (item) actions.set({ iconPath: new vscode.ThemeIcon(tool.icon), tooltip: tool.label }, item);
  }
  picker.title = title;
  picker.placeholder = placeholder;
  picker.matchOnDescription = true;
  picker.matchOnDetail = true;
  picker.buttons = [...actions.keys()];
  picker.items = searchItems(items, search ?? "");
  if (search) picker.value = search;
  else if (focus) picker.activeItems = [focus];
  const subscriptions: { dispose(): void }[] = [];
  try {
    return await new Promise<{ item: MigrationItem; search: string } | undefined>(resolve => {
      let done = false;
      const finish = (item?: MigrationItem, hidden = false) => {
        if (done) return;
        done = true;
        const result = item && !token.isCancellationRequested ? { item, search: picker.value } : undefined;
        // Dismiss on this picker's own event. A later finally can run after a
        // superseding review has already acquired the window's quick input.
        if (!hidden) picker.hide();
        resolve(result);
      };
      subscriptions.push(
        picker.onDidChangeValue(value => { picker.items = searchItems(items, value); }),
        picker.onDidAccept(() => finish(picker.selectedItems[0])),
        picker.onDidHide(() => finish(undefined, true)),
        picker.onDidTriggerButton(button => finish(actions.get(button))),
        token.onCancellationRequested(() => finish()),
      );
      picker.show();
    });
  } finally {
    for (const subscription of subscriptions) subscription.dispose();
    picker.dispose();
  }
}
