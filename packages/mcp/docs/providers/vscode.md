# VS Code MCP Setup

For TypeScript 7, use the [separate tools setup](../../README.md#if-the-app-uses-typescript-7)
and substitute its absolute server path below. The checker will be TypeScript 6.
For TypeScript `>=5.9 <7`, install the release tarball inside the app:

```bash
npm i -D https://github.com/aurelia/aurelia-ls/releases/download/mcp-v0.3.4/aurelia-ls-mcp-0.3.4.tgz
```

Create `.vscode/mcp.json` in the Aurelia app:

```json
{
  "servers": {
    "au-mcp": {
      "type": "stdio",
      "command": "node",
      "args": [
        "--max-old-space-size=8192",
        "./node_modules/@aurelia-ls/mcp/au-mcp.js"
      ],
      "cwd": "${workspaceFolder}"
    }
  }
}
```

VS Code also supports user-profile MCP configuration, but workspace config keeps
the server tied to the app-local install. Confirm the trust prompt when VS Code
starts the server.

Use the command palette entries `MCP: List Servers` and `MCP: Show Output` to
check the server state and logs. Then verify with `aurelia_app_overview` or
`typescript-diagnostic-summary` and [check the reported versions](README.md#verify-the-checker).

References:

- [Add and manage MCP servers in VS Code](https://code.visualstudio.com/docs/agent-customization/mcp-servers)
- [VS Code MCP configuration reference](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)
