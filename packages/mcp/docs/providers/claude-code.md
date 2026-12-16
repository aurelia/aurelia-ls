# Claude Code MCP setup

Already using `au-mcp`? [Check permissions and scope before upgrading](README.md#upgrade-an-existing-connection).

These arguments start the [published 0.3.4 server](https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz)
after installation. For the new task tools, use the absolute path to the
[built server](../../README.md#develop-from-source) instead, or install a
task build locally. For TypeScript 7, point at the
[separate tools install](../../README.md#if-the-app-uses-typescript-7).

For a private local entry, run this from the app root with the actual
absolute path. Keep a path containing spaces in one argument.

```sh
claude mcp add --transport stdio au-mcp -- node --max-old-space-size=8192 "/absolute/path/to/your/aurelia-app/node_modules/@aurelia-ls/mcp/au-mcp.js"
```

Alternatively, for a shared app-local install, merge the following into
`.mcp.json`. Review the command before approving a project server.

```json
{
  "mcpServers": {
    "au-mcp": {
      "command": "node",
      "args": [
        "--max-old-space-size=8192",
        "${CLAUDE_PROJECT_DIR:-.}/node_modules/@aurelia-ls/mcp/au-mcp.js"
      ],
      "type": "stdio"
    }
  }
}
```

The variable passed **to** the server need not be available when Claude
Code expands its arguments. The fallback `.` only works if launch starts
in the app directory. For a different working directory or a hoisted
install, prefer the private absolute path above.

Reconnect and inspect `/mcp`. [Verify the checker](README.md#verify-the-checker) with `aurelia_map` then
`aurelia_check` on a task build, or `aurelia_app_query` on 0.3.4 or in
explicit expert mode.

[Claude Code stdio and project configuration](https://code.claude.com/docs/en/mcp).
