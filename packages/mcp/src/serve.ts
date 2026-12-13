import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

export async function serve(server: McpServer, dispose: () => Promise<void>): Promise<void> {
  let shutdown: Promise<void> | null = null;
  let adapterDisposal: Promise<void> | null = null;

  server.server.onclose = () => {
    void disposeAdapter().catch(reportShutdownError);
  };
  process.once('SIGINT', requestShutdown);
  process.once('SIGTERM', requestShutdown);
  process.stdin.once('end', requestShutdown);

  await server.connect(new StdioServerTransport());

  function requestShutdown(): void {
    void shutdownServer().catch(reportShutdownError);
  }

  function shutdownServer(): Promise<void> {
    if (shutdown != null) {
      return shutdown;
    }
    shutdown = (async () => {
      try {
        await server.close();
      } finally {
        await disposeAdapter();
      }
    })();
    return shutdown;
  }

  function disposeAdapter(): Promise<void> {
    adapterDisposal ??= dispose();
    return adapterDisposal;
  }

  function reportShutdownError(error: unknown): void {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    process.stderr.write(`Aurelia MCP shutdown failed: ${message}\n`);
    process.exitCode = 1;
  }
}
