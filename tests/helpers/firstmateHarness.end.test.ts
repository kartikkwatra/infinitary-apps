/**
 * INF-16814: a case over the first mate harness ends with its first mate shut
 * down. A wake opens the first mate's conversation in the background, and the
 * opening makes folders under the case's app folder: one that outlives the
 * case makes that folder again after the file's cleanup removed it, and the
 * run's temp check fails with every test passing.
 */
import { expect, it, onTestFinished, vi } from "vitest";
import { notifyProse, setup } from "./firstmateHarness";

it.each([
  { made: "the case's only first mate", earlier: 0 },
  { made: "a first mate made after another", earlier: 1 },
])("waits at the end of a case for a conversation $made is still opening", async ({ earlier }) => {
  // Vitest runs these last in, first out: this one, registered before the harness's, runs after it.
  onTestFinished(() => expect(h.agent.conversationBusy()).toBe(false));
  for (let n = 0; n < earlier; n += 1) setup({ silent: true });
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const h: ReturnType<typeof setup> = setup({
    silent: true,
    piSeat: async () => {
      await opened;
      return h.session;
    },
  });
  // Registered after the harness's, so the conversation opens only once the case is ending.
  onTestFinished(() => void setTimeout(open, 20));

  notifyProse(h.db, h.agent, "[fm-op] crewmate 1 reported: the docs are drafted.", "agent");

  await vi.waitFor(() => expect(h.agent.conversationBusy()).toBe(true));
});
