import { expect, it, vi } from "vitest";
import { original, saved } from "../../../tests/helpers/savedStory";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The approved short text for builders leaves these rules to this answer, on every host.
it("tells the crewmate what a story leaves out on a host with no pull requests", async () => {
  const at = await saved();
  const destination = { kind: "branch" as const, origin: "https://git.example.test/x/y.git" };
  const repoId = at.tasks.get("ab12cd34")?.repoId;
  if (!repoId) throw new Error("The plain Git fixture needs a managed project.");
  at.repos.configure(repoId, { origin: destination.origin });
  seedDelivery(at.tasks, "ab12cd34", { presentation: undefined, prNumber: undefined });
  Object.assign(at.forge, {
    kind: "git",
    place: null,
    hasChecks: false,
    attachments: undefined,
    storyDestination: async () => destination,
    change: null,
  });
  at.readHead.mockResolvedValue(original);
  const answer = await at.service.publication.preparePresentation("ab12cd34", at.story);
  expect(answer).toContain("Everyone who can reach the branch");
  expect(answer).toContain("no address, clock time, time zone, other project or record of");
  expect(answer).toContain("Name a person who must act by their handle");
});
