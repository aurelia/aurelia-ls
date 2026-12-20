# When do the editor and an agent agree?

Rename the assignment form's `title` field to `topic` in TypeScript. Fix
the binding in the open template, add a preview and leave the draft unsaved.
The editor sees a missing `previewMissing` value. The agent still sees a
missing `title` on disk. Counting errors would miss the distinction. Remove
the preview and save the repair: both should now see a clean form.

With repository dependencies and the framework checkout ready, run from
the repository root:

```sh
node node_modules/typescript/bin/tsc -b packages/language-server packages/mcp
node --test scripts/application-histories/editor-and-mcp.mjs
```

This opt-in check keeps both stdio servers on **one temporary copy** of
[Projects and Milestones](../../fixtures/projects-and-milestones) through
[nine checkpoints](assignments.mjs). It holds an MCP baseline and a rename
plan across the saves. The project-label method then changes in a closed
file; repairing the list alone must leave the broken detail in view. The
review form's own title must still point at its original declaration.

The script checks explicit LSP requests and MCP SDK calls, not VS Code
refresh timing or actual form submission. It verifies the proposed edits
without applying them; only the scripted saves change the fixture.

### What did the user save?

The [browser test](../../packages/aot-assurance/test/assignment-history.mjs)
uses the seven on-disk checkpoints. The two unsaved changes should never
reach a build. Run it from the repository root with the
[AOT assurance prerequisites](../../packages/aot-assurance/README.md):

```sh
node node_modules/typescript/bin/tsc -b packages/aot packages/aot-vite packages/aot-assurance
node --test packages/aot-assurance/test/assignment-history.mjs
```

Look past the submit message. With the class saved first, both builds
create a record with an empty title. Later, renaming a project-label
helper breaks two views without breaking the link. Fixing the list
leaves the detail page blank where the project name should be. The test
also rejects a malformed template and requires the same watcher to
recover without restarting.
