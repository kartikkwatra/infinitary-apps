import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import {
  WAITING_PICTURES_CARD as CARD_ID,
  WAITING_PICTURES_CARD_TITLE as CARD_TITLE,
  WAITING_PICTURES_TASK as TASK_ID,
} from "../fixtures/waitingPictures";
import { pasteText } from "./prompt";
import { inShown, stageAtRest } from "./stack";
import { LOG, openers, openHome, reader, readText, removeInReader } from "./waitingPastes";

/**
 * INF-14048 (waiting-pastes.test.tsx has the main message box): a card's reply and the Crewmate
 * tab's box open a long paste the same way; while the reply leaves, Remove from message is off.
 */

test("a 40-line log's chip opens its whole text in a card's reply and the Crewmate tab, and Remove from message waits while the reply leaves", async () => {
  const bridge = await openHome();
  const { useShellStore } = await import("../../src/renderer/src/app/store");
  await expect.element(page.getByRole("region", { name: CARD_TITLE, exact: true })).toBeVisible();
  const opensAndReturns = async (scope: string, field: HTMLElement) => {
    pasteText(field, LOG);
    await expect.poll(() => openers(scope).length).toBe(1);
    const opener = openers(scope)[0] as HTMLButtonElement;
    await userEvent.click(opener);
    await expect.poll(readText).toBe(LOG);
    await userEvent.keyboard("{Escape}");
    await expect.poll(reader).toBeNull();
    expect(document.activeElement).toBe(opener);
    return opener;
  };

  const inReply = `[data-card-reply="${CARD_ID}"]`;
  const replyField = inShown(inReply).querySelector("textarea") as HTMLTextAreaElement;
  const replyChip = await opensAndReturns(inReply, replyField);
  useShellStore.setState((s) => ({ sendingReplies: { ...s.sendingReplies, [CARD_ID]: true } }));
  await userEvent.click(replyChip);
  await expect.element(removeInReader()).toBeDisabled();
  await userEvent.keyboard("{Escape}");
  await expect.poll(reader).toBeNull();
  useShellStore.setState((s) => {
    const { [CARD_ID]: _sent, ...rest } = s.sendingReplies;
    return { sendingReplies: rest };
  });
  await userEvent.click(replyChip);
  await userEvent.click(removeInReader());
  await expect.poll(reader).toBeNull();
  expect(openers(inReply)).toHaveLength(0);
  expect(document.activeElement).toBe(replyField);
  expect(bridge.requests("inf:cards:reply")).toEqual([]);

  const inCrew = "[data-task-crewmate]";
  useShellStore.getState().openCrewmateView(TASK_ID);
  await expect.poll(() => document.querySelector(`${inCrew} textarea`)).not.toBeNull();
  await stageAtRest();
  await opensAndReturns(inCrew, document.querySelector(`${inCrew} textarea`) as HTMLElement);
  expect(bridge.requests("inf:task:steer")).toEqual([]);
  expect([...new Set(bridge.unanswered)]).toEqual([]);
});
