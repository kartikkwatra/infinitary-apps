import { expect, type Page } from "@playwright/test";

/** Playwright's words for a read whose page was replaced before it answered. */
const PAGE_REPLACED = /Execution context was destroyed/;

/** Whether a read failed only because its page was replaced before it answered. */
export function pageReplaced(error: unknown): boolean {
  return error instanceof Error && PAGE_REPLACED.test(error.message);
}

/**
 * A read of a page the app may replace meanwhile, for `expect.poll`, which
 * stops at a read that throws: it answers `replaced` when the page went before
 * it answered, so the poll reads the next page, and throws any other failure.
 */
export async function unlessReplaced<T, R>(read: Promise<T>, replaced: R): Promise<T | R> {
  try {
    return await read;
  } catch (error) {
    if (pageReplaced(error)) return replaced;
    throw error;
  }
}

/**
 * Returns once a window beside a command is welcomed by it. The command takes
 * seconds on a busy runner; past ten the window draws under a notice and
 * starts over at the welcome (`LocalWindow.ready`, `BesideWindow`), which
 * replaces the page under the read waiting for that welcome.
 */
export async function untilWelcomed(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        unlessReplaced(
          page.evaluate(() =>
            window.infinitary.devices.list().then(
              () => true,
              () => false,
            ),
          ),
          false,
        ),
      { timeout: 60_000 },
    )
    .toBe(true);
}
