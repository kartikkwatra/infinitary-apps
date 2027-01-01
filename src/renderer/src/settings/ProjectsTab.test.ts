import type { RepoPolicyPatch, RepoView } from "@shared/repos";
import { describe, expect, it } from "vitest";
import { type ListedProjects, PROJECT_DRAWS } from "./projectPresses";
import { SettingSave } from "./settingSave";

// Intent: a project's settings chosen just before Settings leaves the Projects tab are still
// saved, and one refused after that throws nothing. The tab's writer holds both: each choice is a
// press of its own (primitives/predicted-changes.md), and closing the tab only stops it asking.
const repo = (id: string): RepoView => ({
  id,
  name: id,
  path: `/work/${id}`,
  setupKind: "clone",
  kind: "project",
  origin: `https://github.com/example/${id}.git`,
  host: { kind: "github", name: "GitHub" },
  delivery: "queue-pr",
  autonomy: false,
  decisionCards: "ask",
  mergeNotes: true,
  rigor: null,
  runsOn: null,
});

function openTab(configure: (id: string, changes: RepoPolicyPatch) => Promise<unknown>) {
  const writer = new SettingSave<ListedProjects>(
    async () => ({ repos: [repo("r1"), repo("r2")], projects: [] }),
    () => {},
  );
  const close = writer.follow();
  const patch = (id: string, changes: RepoPolicyPatch) =>
    writer.send(() => configure(id, changes), PROJECT_DRAWS.patch(id, changes), id);
  return { writer, close, patch };
}

describe("project settings chosen as the tab closes", () => {
  it("are each sent, in the order chosen", async () => {
    const calls: [string, RepoPolicyPatch][] = [];
    const { writer, close, patch } = openTab(async (id, changes) => calls.push([id, changes]));
    await writer.refresh();
    const made = [patch("r1", { autonomy: true }), patch("r2", { delivery: "direct-pr" })];
    expect(writer.state.value?.repos.map((one) => [one.autonomy, one.delivery])).toEqual([
      [true, "queue-pr"],
      [false, "direct-pr"],
    ]);
    close();
    expect(await Promise.all(made)).toEqual([true, true]);
    expect(calls).toEqual([
      ["r1", { autonomy: true }],
      ["r2", { delivery: "direct-pr" }],
    ]);
  });

  it("throw nothing when one is refused", async () => {
    const { writer, close, patch } = openTab(async () => {
      throw new Error("could not change repository policy");
    });
    await writer.refresh();
    const made = patch("r1", { autonomy: true });
    close();
    await expect(made).resolves.toBe(false);
  });
});
