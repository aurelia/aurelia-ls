import type { ClientContext } from "../../core/context.js";
import type { OwnContribution } from "../../core/feature.js";

export const ROUTER_GUIDE_URI = "aurelia-router-guide:/Router%20Migration.md";

// Keep this quick guide in the extension bundle. Neither workspace data nor
// command arguments supply Markdown, a destination URI or a section offset.
const sections = [
  {
    topic: "start",
    heading: "# Review a router migration",
    body: `Use **Choose App or Target…** to check the app and comparison.
The active interpretation normally follows the installed packages.
An explicit development profile can override it. Choosing a comparison
does not switch the active router or install anything.

**Aurelia: Review Router Migration to 2.0** checks the unreleased
2.0 candidate at \`5e3888dfe6\`. For the earlier 2.0 preview at
\`5ca34bb1f0\`, use **Choose App or Target…**. Both builds still advertise
RC.2. A matching manifest is not proof of the build your app uses.
No package is downloaded.
**Review Framework Rules** includes changes outside the router.

**Aurelia: Review Router Migration to #2595** starts with the historical
proposal at \`a46dfd2565\`. The earlier \`1f1641b78b\` is for comparison only.
Neither is the 2.0 candidate. Check the target in the title before editing.

Each site is one authored operation. Identical links on different lines
are separate sites. One site can have several placements. If it changes
in one placement but not another, it can count in both groups.

Use **Filter Results…** to narrow the list. The heading compares matches
with the whole project. Open a shared site to see its other placements.
**Show Whole Project** clears the filters. Close this tab when done.
To return, run the command for your intended target from a file in the app.
The framework comparison hands off to a read-only review.`,
  },
  {
    topic: "destinations",
    heading: "## Check the destination in each placement",
    body: `Suppose one route has ID \`reports\` and path \`archive\`. Another has
path \`reports\`. At the root, \`load="reports"\` can open Archive by ID
on RC.2 but Report by path on the 2.0 candidate (\`5e3888dfe6\`, default URL
syntax). Both can render the same link.

Inspect the starting context, component, parameters and viewport.
An edit that works under one parent can redirect another parent to
the wrong page. Filters do not limit the placements an edit affects.
Generating a path or testing an active route is not a navigation.`,
  },
  {
    topic: "addresses",
    heading: "## Test the old link and the old address separately",
    body: `In the example above, a user could copy the rendered link \`/reports\`
or click it and bookmark the written address \`/archive\`. On the 2.0 candidate
with default URL syntax, the old link opens Report and the old address opens Archive.
Editing today's link cannot rewrite either saved URL. Record both before
applying a change: the new source may no longer contain the old link.

Use **Manual Checks** with the actual base URL and server configuration:

1. Click from each parent. Check the destination and address bar.
   A cancelled navigation may never write the attempted address.
2. Open the newly rendered link in another tab. Reload it.
3. Open an old copied link and an old written address in fresh tabs.
4. Try Back and Forward. If considering \`LegacyUrlSyntax\`, test it
   separately: URL entry and an in-app instruction are different.

The review cannot enumerate real bookmarks or prove server redirects.`,
  },
  {
    topic: "uncertainty",
    heading: "## When the review cannot decide",
    body: `For an unresolved site, trace the receiver, registration, runtime value
and starting context. For a coverage gap, inspect the surrounding code
and templates. Test wrappers, lazy routes and guards in the running app.
A similarly named operation that isn't router-owned needs no router edit.

If the editor cannot see a dirty file, restore its usual language mode,
save it or discard the changes. Check the selected app's configuration
and installed packages, then use **Recheck Project**. An unchanged site
is a control for the assessed behavior, not a guarantee about the app.`,
  },
  {
    topic: "changes",
    heading: "## Changed can remain after an edit",
    body: `In the Archive example, \`load="route: reports"\` can preserve the click.
The rendered link is still \`/reports\` on RC.2 and \`/archive\` on the 2.0
candidate with default URL syntax. Review the remaining difference instead of editing again just
to reach zero.

For installed and active RC.2, **Review Change** can check one candidate
against the selected target. A suggested alternative is not an approved
edit. If a change is refused, inspect the reason and other placements.

Choose **Preview Change**, inspect the diff and close it. Only choose
**Apply Change** if you want this replacement in your current app.
Use **Open Changed Site** to inspect the result. If it is still the last
edit in that file, Undo once there to reverse it. Recheck after edits,
dependency changes or Undo.`,
  },
] as const;

export type RouterGuideTopic = typeof sections[number]["topic"];

const guide = sections.map(section => section.heading + "\n\n" + section.body).join("\n\n") + "\n";

export function createRouterGuide(ctx: ClientContext, own: OwnContribution) {
  const { vscode } = ctx;
  const uri = vscode.Uri.parse(ROUTER_GUIDE_URI, true);
  let disposed = false;
  const registration = vscode.workspace.registerTextDocumentContentProvider(uri.scheme, {
    provideTextDocumentContent: (resource, token) =>
      !disposed && !token.isCancellationRequested && resource.toString() === uri.toString() ? guide : undefined,
  });
  own({ dispose() { disposed = true; registration.dispose(); } });

  return async (topic: RouterGuideTopic, current: () => boolean): Promise<boolean> => {
    const section = sections.find(item => item.topic === topic);
    if (!section || disposed || !current()) return false;
    const document = await vscode.workspace.openTextDocument(uri);
    if (disposed || document.isClosed || document.isDirty || document.uri.toString() !== uri.toString()
      || document.getText().replace(/\r\n/gu, "\n") !== guide || !current()) return false;
    const line = guide.split("\n").indexOf(section.heading);
    const position = new vscode.Position(line, 0);
    await vscode.window.showTextDocument(document, {
      preview: false,
      selection: new vscode.Range(position, position),
    });
    return true;
  };
}
