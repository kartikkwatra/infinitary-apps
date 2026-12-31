import { expect, test } from "vitest";
import { commands } from "vitest/browser";

/**
 * The journeys' click on a task's page (`clickOnPage`,
 * tests/e2e/taskBrowser.ts) lands on the element it names though the view's
 * picture changes shape as the page opens. A journey on Google Chrome lost
 * its click on a link this way (INF-21959): the first picture of a page just
 * opened can be 1158 pixels wide and labelled 1280, and the press fell 61
 * page pixels right of the link once the full picture took its place.
 */
test("a click on a page that has just opened waits for its picture at the page's size", async () => {
  expect(await commands.pressOnNewPicture()).toBe("shop");
});
