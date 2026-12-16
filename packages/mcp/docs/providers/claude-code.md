# Claude Code MCP setup

[Install the server](../../README.md#install-the-published-release) and
use the path to `au-mcp.js` from that installation. For a TypeScript 7
app, use the [separate tools directory](../../README.md#if-the-app-uses-typescript-7).
If you [built from source](../../README.md#develop-from-source), use the
absolute path to `packages/mcp/out/server.js` instead.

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

Reconnect and inspect `/mcp`. [Check which project the server sees](README.md#verify-the-checker).

[Changing an existing connection?](README.md#upgrade-an-existing-connection)

[Claude Code stdio and project configuration](https://code.claude.com/docs/en/mcp).
