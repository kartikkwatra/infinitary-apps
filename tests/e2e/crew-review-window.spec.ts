import { expect, test } from "@playwright/test";
import { reportSummary } from "@shared/feed";
import { type LaunchedApp, launchApp } from "./launch";
import { MOCK_USAGE, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { isTaskRequest, providerMessages, servedInstructions } from "./providerRequest";
import { reportLine } from "./rails";
import {
  crewReviewWindow,
  REVIEW_WINDOW_MARKER,
  REVIEW_WINDOW_READS,
  REVIEW_WINDOW_SUMMARY,
} from "./scenarios/crewReviewWindow";

/**
 * INF-16678's approved plan, part review-window-reads: a crewmate on commands reads a past
 * window's tasks with their token use and the captain's own conversation in it, from the
 * home's record, through `infinitary-task-axi tasks --since` and `conversation --since`, and
 * its served instructions name both reads. The app reads the shipped switch, which serves a
 * Pi crewmate commands, and the reads cross Pi's shell and the task command channel.
 */

const TITLE = `review the hatch log ${REVIEW_WINDOW_MARKER}`;

let launched: LaunchedApp | undefined;

test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
});

test("a crewmate reads the last day's tasks and the captain's conversation through its commands", async () => {
  launched = await launchApp({
    withMockProvider: true,
    env: { INFINITARY_APP_TOOL_COMMANDS: "" },
    scenarios: [crewReviewWindow],
  });
  const { page, mockProvider } = launched;
  const input = page.getByRole("textbox", { name: "Task prompt" });
  await expect(input).toBeEnabled({ timeout: 30_000 });
  await input.click();
  const typed = `${SPAWN_PROMPT_MARKER} ${TITLE}`;
  await input.fill(typed);
  await input.press("Enter");

  const key = () =>
    page.evaluate(
      async (wanted) =>
        (await window.infinitary.tasks.board()).tasks.find((task) => task.title.includes(wanted))
          ?.key ?? null,
      REVIEW_WINDOW_MARKER,
    );
  await expect.poll(key, { timeout: 30_000 }).not.toBeNull();
  const taskKey = (await key()) as string;
  await expect(
    reportLine(page, taskKey).filter({ hasText: reportSummary(REVIEW_WINDOW_SUMMARY) }),
  ).toBeVisible({ timeout: 60_000 });

  const bodies = mockProvider?.requestBodies() ?? [];
  const crewmate = bodies.filter((body) => isTaskRequest(body, TITLE));
  expect(crewmate.length).toBeGreaterThan(1);
  for (const body of crewmate) {
    expect(servedInstructions(body)).toContain(
      "infinitary-task-axi tasks reads the backlog, and with since and until a past window's tasks with their decisions and token use; infinitary-task-axi conversation reads the captain's own messages and card answers in such a window",
    );
  }
  // The reads' answer, as the crewmate's next request carries it back.
  const answer = crewmate
    .flatMap((body) => providerMessages(body))
    .filter((message) => message.role === "tool")
    .map((message) => message.text)
    .find((text) => text.includes("rounds"));
  expect(answer).toBeDefined();
  await test.info().attach("Review window answer", {
    body: `$ ${REVIEW_WINDOW_READS}\n${answer}\n`,
    contentType: "text/plain",
  });
  // The task window: this task, updated in the last day, with the window's token summary.
  expect(answer).toContain("matching:");
  expect(answer).toContain(taskKey);
  // The first mate's turn that filed this task is in the usage ledger, each request at the
  // stand-in provider's own count, which an empty or broken ledger read would not show.
  const firstMateInput = Number(/first_mate:\n\s+input: (\d+)/.exec(answer ?? "")?.[1] ?? 0);
  expect(firstMateInput).toBeGreaterThan(0);
  expect(firstMateInput % MOCK_USAGE.prompt_tokens).toBe(0);
  expect(answer).toContain("by_model");
  // The conversation window: the captain's own typed message, never the first mate's reply.
  // Its rounds print as a TOON table, one row of id, at, kind and words each.
  expect(answer).toMatch(/rounds\[\d+\]\{id,at,kind,words\}:/);
  expect(answer).toContain(`,message,"${typed}"`);
});
