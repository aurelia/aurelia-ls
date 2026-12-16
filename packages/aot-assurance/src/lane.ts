import type { Browser, Page } from 'playwright';
import type { LaneTranscript } from './contract.js';
import { verifyPageDelivery, type WrittenBuild } from './delivery.js';

export type { WrittenBuild };

/** Attach evidence before the journey's first navigation; do not replay the
 * page in a second context to infer which code the user actually exercised. */
export async function browserLane(
  browser: Browser,
  url: string,
  written: WrittenBuild | undefined,
  visit: (page: Page, consoleMessages: string[], pageErrors: string[]) => Promise<LaneTranscript>,
): Promise<LaneTranscript> {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  try {
    const page = await context.newPage();
    const consoleMessages: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', message => consoleMessages.push(`${message.type()}:${message.text()}`));
    page.on('pageerror', error => pageErrors.push(error.message));
    const journey = () => visit(page, consoleMessages, pageErrors);
    if (!written) return await journey();
    const { result, delivery } = await verifyPageDelivery(page, url, written, journey);
    return { ...result, delivery };
  } finally {
    await context.close();
  }
}
