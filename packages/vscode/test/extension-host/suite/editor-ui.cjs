const assert = require("node:assert/strict");
const { chromium } = require("playwright");

async function connectEditorUi() {
  const port = Number(process.env.AURELIA_LS_EDITOR_UI_CDP_PORT);
  assert(Number.isSafeInteger(port) && port > 0 && port <= 65_535,
    `AURELIA_LS_EDITOR_UI_CDP_PORT must be a TCP port, received ${process.env.AURELIA_LS_EDITOR_UI_CDP_PORT}`);
  let browser;
  await waitFor(async () => {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      return true;
    } catch {
      return false;
    }
  }, `editor UI driver should connect to VS Code CDP port ${port}`, 30_000);
  const pages = browser.contexts().flatMap((context) => context.pages());
  for (const page of pages) {
    if (await page.locator(".monaco-workbench").count() > 0) {
      return page;
    }
  }
  throw new Error(`editor UI driver found no VS Code workbench page on CDP port ${port}`);
}

async function waitFor(predicate, message, timeoutMs = 20000) {
  const start = Date.now();
  let lastError;
  while (Date.now() - start < timeoutMs) {
    try {
      if (await predicate()) {
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (lastError) {
    throw lastError;
  }
  throw new Error(message);
}

module.exports = { connectEditorUi, waitFor };
