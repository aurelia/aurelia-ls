import type { CancellationToken } from "vscode";
import type { VscodeApi } from "../../vscode-api.js";
import { ROUTER_GUIDE_URI, type createRouterGuide, type RouterGuideTopic } from "./router-guide.js";

/** Only resume after a foreground close returns to the initiating editor. Never
 * force focus back from a source the author chose while reading the guide. */
export async function showGuideAndReturn(
  vscode: VscodeApi, show: ReturnType<typeof createRouterGuide>, topic: RouterGuideTopic,
  current: () => boolean, token: CancellationToken,
): Promise<boolean> {
  const origin = vscode.window.activeTextEditor;
  const guide = vscode.Uri.parse(ROUTER_GUIDE_URI, true).toString();
  const here = () => vscode.window.activeTextEditor?.document.uri.toString() === guide;
  if (!origin || !await show(topic, current) || !here() || token.isCancellationRequested) return false;
  const tabs = vscode.window.tabGroups;
  const subscriptions: { dispose(): void }[] = [];
  try {
    return await new Promise<boolean>(resolve => {
      let closed = false;
      const check = () => {
        const editor = vscode.window.activeTextEditor;
        if (token.isCancellationRequested || origin.document.isClosed) return resolve(false);
        if (!here() && editor) resolve(closed && editor.document === origin.document && current());
        else if (closed && !tabs.activeTabGroup.activeTab) resolve(false);
      };
      subscriptions.push(
        token.onCancellationRequested(() => resolve(false)),
        vscode.window.onDidChangeActiveTextEditor(check),
        tabs.onDidChangeTabs(event => {
          if (event.closed.some(tab => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === guide)) {
            closed = true;
            check();
          }
        }),
      );
    });
  } finally {
    for (const subscription of subscriptions) subscription.dispose();
  }
}
