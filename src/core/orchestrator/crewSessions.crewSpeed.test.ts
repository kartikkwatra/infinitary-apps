import { expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
} from "../../../tests/helpers/crewHarness";

/**
 * The speed a crewmate's session opens with (docs/model-lists.md, "Crew
 * speed"). Intent: a user's report that Grok set to Fast ran every crewmate
 * at Standard, its Activity naming Codex. What a session then sends xAI is
 * `src/core/pi/crewSpeed.test.ts`'s; what an older computer is told is
 * `src/core/placed/placedOpens.test.ts`'s.
 */

fakeCrewTimersEachTest();

const GROK = { provider: "xai", id: "grok-4.7" };
const KIMI = { provider: "kimi-coding", id: "k3" };

function speedLines(tasks: ReturnType<typeof setup>["tasks"], taskId: string): string[] {
  return tasks
    .timeline(taskId)
    .filter((entry) => entry.data && "speed" in entry.data)
    .map((entry) => entry.text);
}

async function startedOn(model: { provider: string; id: string }) {
  const crewmate = fakeCrewmate({ model });
  const h = setup(crewmate, { routedModel: model });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Read the project",
    intent: intentOf("read the project and report"),
    shape: { override_speed: "fast" },
  });
  await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(1));
  return { h, taskId };
}

it("opens a Grok crewmate with the Fast its task asked for", async () => {
  const { h, taskId } = await startedOn(GROK);
  expect(h.sessionSpecs[0]?.model).toEqual(GROK);
  expect(await h.sessionSpecs[0]?.speed?.requested(GROK)).toBe("fast");
  expect(speedLines(h.tasks, taskId)).toEqual([]);
});

it("opens a crewmate at Standard where its provider sells no faster speed, and says so", async () => {
  const { h, taskId } = await startedOn(KIMI);
  expect(h.sessionSpecs[0]?.model).toEqual(KIMI);
  expect(h.sessionSpecs[0]?.speed).toBeUndefined();
  expect(speedLines(h.tasks, taskId)).toEqual([
    "Crew speed: Fast requested. Using Standard on the same model and account because this model's provider does not offer that speed.",
  ]);
});
