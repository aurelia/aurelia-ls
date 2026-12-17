import type { CancellationToken, Disposable, QuickPickItem } from "vscode";
import type { ClientContext } from "../../core/context.js";
import type { projectReviewSession } from "./project-review.js";

type Session = NonNullable<ReturnType<typeof projectReviewSession>>;
type Inputs = ReturnType<Session["watchProject"]>;

/**
 * Do not leave an actionable list of known-old observations on screen. A
 * watcher invalidates the snapshot, never starts a new analysis on its own.
 * Selection still requires an authoritative replay: e.g. a package manager
 * may have changed a file VS Code does not watch.
 */
export function frameworkPick<T extends QuickPickItem>(
  ctx: ClientContext, session: Session, inputs: Inputs, token: CancellationToken,
  title: string, placeholder: string, items: readonly T[], ready: () => boolean,
): Promise<T | "recheck" | undefined> {
  const { vscode } = ctx;
  const picker = vscode.window.createQuickPick<QuickPickItem>();
  picker.matchOnDetail = true;
  picker.matchOnDescription = true;
  picker.title = title;
  picker.placeholder = placeholder;
  picker.items = items;
  const recheck = { label: "Recheck", detail: "Read this app again using the current editor and package inputs." };
  return new Promise(resolve => {
    const subscriptions: Disposable[] = [];
    let closed = false;
    let withdrawn = false;
    const finish = (result?: T | "recheck") => {
      if (closed) return;
      closed = true;
      for (const sub of subscriptions) sub.dispose();
      picker.dispose();
      resolve(result);
    };
    const withdraw = () => {
      if (closed || withdrawn) return;
      withdrawn = true;
      picker.title = "Aurelia · Project inputs changed";
      picker.placeholder = "Previous results withdrawn";
      picker.value = "";
      picker.items = [recheck];
    };
    subscriptions.push(
      token.onCancellationRequested(() => finish()),
      vscode.window.onDidChangeActiveTextEditor(() => { if (!session.sameOrigin()) finish(); }),
      inputs.onDidChange(withdraw),
      picker.onDidHide(() => finish()),
      picker.onDidAccept(() => {
        const picked = picker.selectedItems[0];
        if (!picked || !session.sameOrigin()) return finish();
        if (withdrawn) {
          if (picked === recheck) finish("recheck");
          return;
        }
        if (!ready()) return withdraw();
        finish(items.find(item => item === picked));
      }),
    );
    if (!session.sameOrigin()) return finish();
    if (!ready()) withdraw();
    picker.show();
  });
}
