import { basename } from "node:path";
import { AUTOMATIC_COMPUTER } from "@shared/placement";
import { RUNS_ON_THIS_MAC } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import { describe, expect, it, vi } from "vitest";
import { BOAT, cloudCrew } from "../../../tests/helpers/cloudCrew";
import { fakeCrewTimersEachTest, tick, workComputer } from "../../../tests/helpers/crewHarness";

/**
 * A task whose Runs on names a cloud sandbox, from the approved plan that made
 * it one more place there: "Before a project's code first goes to a provider
 * account, a card with a host-held Allow asks, saying that it covers the
 * project's later tasks, the monthly limit and about how many tasks that is;
 * its other choice runs the task on a computer. A named sandbox that cannot
 * take the task waits and says why, never run elsewhere."
 */

fakeCrewTimersEachTest();

type Crew = ReturnType<typeof cloudCrew>;
const start = async (h: Crew, ...ids: string[]) => {
  for (const id of ids) await h.supervisor.starts.dispatchQueuedTask(id);
  await tick();
};

/** Each task whose session opened on the first mate's computer, outside any sandbox. */
const startedHere = (h: Crew) =>
  h.sessionSpecs
    .filter(({ machine, runsIn }) => machine === "local" && runsIn !== CLOUD)
    .map(({ cwd }) => basename(cwd));

const withMini = () =>
  cloudCrew({
    machines: workComputer("mini", "Mac mini"),
    automatic: { choose: async () => undefined },
  });
const withBuilderInCloud = async () => {
  const h = withMini();
  h.accounts().allow([BOAT.id], ["tides"]);
  h.queue("links", "Repair links in the docs", CLOUD);
  await start(h, "links");
  await vi.waitFor(() => expect(h.opened).toEqual(["links"]));
  return h;
};

describe("a project's first task named for a cloud sandbox", () => {
  it("waits while one card asks, and Allow starts it there and every later one with no card", async () => {
    const h = cloudCrew();
    h.queue("links", "Repair links in the docs", CLOUD);
    await start(h, "links");
    expect(h.sessionSpecs).toEqual([]);
    expect(h.ask()).toMatchObject({
      title: "May Tides’s code go to boat.dev?",
      body:
        "<p>“Repair links in the docs” would run there.</p>" +
        "<p>A yes also covers this project’s later tasks.</p>" +
        "<p>All projects together stop at $10 a month there, which is about 200 tasks.</p>",
      actions: [{ label: "Allow" }, { label: "Run on a computer" }],
    });
    h.supervisor.cardActions.act(h.ask()?.id ?? "", "allow");
    await vi.waitFor(() => expect(h.opened).toEqual(["links"]));
    expect(h.ask()).toBeUndefined();
    expect(h.waits("links")).toBeUndefined();

    h.queue("typos", "Fix typos", CLOUD);
    await start(h, "typos");
    await vi.waitFor(() => expect(h.opened).toEqual(["links", "typos"]));
    expect(h.ask()).toBeUndefined();
  });

  it("starts on a computer by the card's other choice, and the project's next one asks again", async () => {
    const h = cloudCrew();
    h.repos.setRunsOn("tides", CLOUD);
    h.queue("links", "Repair links in the docs");
    h.queue("typos", "Fix typos", CLOUD);
    await start(h, "links", "typos");
    expect(h.ask()?.body).toContain("Repair links in the docs");
    expect(h.ask()?.body).toContain("Fix typos");
    h.supervisor.cardActions.act(h.ask()?.id ?? "", "computer");
    await vi.waitFor(() => expect(h.sessionSpecs).toHaveLength(2));
    expect(h.opened).toEqual([]);
    expect(h.accounts().view("boat")?.allowed).toEqual([]);

    h.queue("title", "Shorten the title");
    await start(h, "title");
    expect(h.sessionSpecs).toHaveLength(2);
    expect(h.ask()?.body).toContain("Shorten the title");
  });

  // The plan: "That task starts as if the cloud were not on the list."
  it("goes to Automatic by that choice where another computer runs work", async () => {
    const h = cloudCrew({
      machines: workComputer("mini", "Mac mini"),
      automatic: { choose: async () => undefined },
    });
    h.repos.setRunsOn("tides", CLOUD);
    h.queue("links", "Repair links in the docs");
    await start(h, "links");
    h.supervisor.cardActions.act(h.ask()?.id ?? "", "computer");
    await tick();
    expect(h.tasks.get("links")?.shape?.runs_on_ask).toBe(AUTOMATIC_COMPUTER);
    expect(h.opened).toEqual([]);
  });

  // The plan: "Runs on's own order holds: the task's, its parent's, the project's; a review follows its builder."
  it("covers a part of a task in the cloud and a review of one, which both start there", async () => {
    const h = await withBuilderInCloud();
    h.queue("typos", "Fix typos", undefined, { parentId: "links" });
    h.queue("review", "Review the links", undefined, { parentId: "links", kind: "review" });
    await start(h, "typos", "review");
    await vi.waitFor(() => expect(h.opened).toEqual(["links", "typos", "review"]));
  });

  // The same words: only its parent put this part in the cloud, so without it its project decides.
  it.each([
    ["mini", "mini"],
    [null, RUNS_ON_THIS_MAC],
    [AUTOMATIC_COMPUTER, AUTOMATIC_COMPUTER],
  ])("sends a part of a cloud parent where its project says, %s", async (project, place) => {
    const h = withMini();
    h.repos.setRunsOn("tides", project);
    h.queue("plan", "Refresh the docs", CLOUD);
    h.queue("links", "Repair links in the docs", undefined, { parentId: "plan" });
    await start(h, "links");
    h.supervisor.cardActions.act(h.ask()?.id ?? "", "computer");
    expect(h.tasks.get("links")?.shape?.runs_on_ask).toBe(place);
    if (place !== RUNS_ON_THIS_MAC) return;
    await vi.waitFor(() => expect(startedHere(h)).toEqual(["links"]));
    expect(h.opened).toEqual([]);
  });

  // The plan: "its other choice runs the task on a computer", and a review can run only where its
  // builder's work is, which comes home to the first mate's computer.
  it("sends a review of work in the cloud to the first mate's computer, though another runs work", async () => {
    const h = await withBuilderInCloud();
    h.store.remove(BOAT.id);
    h.store.add(BOAT);
    h.queue("review", "Review the links", undefined, { parentId: "links", kind: "review" });
    await start(h, "review");
    expect(h.ask()?.body).toContain("Review the links");
    h.supervisor.cardActions.act(h.ask()?.id ?? "", "computer");
    expect(h.tasks.get("review")?.shape?.runs_on_ask).toBe(RUNS_ON_THIS_MAC);
    await vi.waitFor(() => expect(startedHere(h)).toEqual(["review"]));
    expect(h.opened).toEqual(["links"]);
  });

  // The plan has one card ask for a project; it stays as it is while anything waits on its answer.
  it("keeps its card while a task it lists is tried again and another sweep draws the cards", async () => {
    const h = cloudCrew();
    h.queue("links", "Repair links in the docs", CLOUD);
    h.queue("typos", "Fix typos", CLOUD);
    await start(h, "links", "typos");
    const asked = h.ask();
    const raised = vi.spyOn(h.supervisor.cards.hostCards, "raiseHostCard");
    let answer = () => {};
    h.slow.answer = new Promise((resolve) => {
      answer = resolve;
    });
    const again = h.supervisor.starts.dispatchQueuedTask("links");
    await tick();
    h.supervisor.starts.cloud.refresh();
    expect(h.ask()).toEqual(asked);
    expect(h.waits("links")).toContain("Waiting for your yes");
    answer();
    await again;
    h.supervisor.starts.cloud.refresh();
    expect(h.ask()).toEqual(asked);
    expect(raised).not.toHaveBeenCalled();
  });
});

describe("a task named for a cloud sandbox that cannot take it", () => {
  it.each<[string, (h: Crew) => void, (h: Crew) => void, string]>([
    [
      "the provider is paused",
      (h) => {
        h.account.paused = true;
      },
      (h) => {
        h.account.paused = false;
      },
      "Waiting for boat.dev, which is paused.",
    ],
    [
      "its monthly limit has no room",
      (h) => h.store.setLimits(BOAT.id, { limitUsd: 0.001 }),
      (h) => h.store.setLimits(BOAT.id, { limitUsd: 10 }),
      "Waiting for room under boat.dev’s monthly limit",
    ],
    [
      "the provider refused its key",
      (h) => h.store.mark(BOAT.ref, true),
      (h) => h.store.setKey(BOAT.id, BOAT.ref),
      "Waiting for boat.dev, which refused its API key.",
    ],
    [
      "its Use on leaves the project out",
      (h) => {
        h.account.served = false;
      },
      (h) => {
        h.account.served = true;
      },
      "Waiting for a cloud sandbox. boat.dev does not serve this project.",
    ],
    [
      "no provider is connected",
      (h) => h.store.remove(BOAT.id),
      (h) => {
        h.store.add(BOAT);
        h.store.allow([BOAT.id], ["tides"]);
      },
      "Waiting for a cloud sandbox provider.",
    ],
  ])(
    "waits and says why while %s, asks nothing, and starts there once that ends",
    async (_, stop, end, words) => {
      const h = cloudCrew();
      h.store.allow([BOAT.id], ["tides"]);
      stop(h);
      h.queue("links", "Repair links in the docs", CLOUD);
      await start(h, "links");
      expect(h.waits("links")).toContain(words);
      expect(h.sessionSpecs).toEqual([]);
      expect(h.ask()).toBeUndefined();
      end(h);
      h.supervisor.starts.cloud.recheck();
      await vi.waitFor(() => expect(h.opened).toEqual(["links"]));
    },
  );

  // The plan: "which models may enter" a cloud sandbox stays as it is.
  it("waits for a model that works there, and never runs the named one on a computer", async () => {
    const antigravity = { provider: "google-antigravity", id: "gemini-3.1-pro" };
    const h = cloudCrew({ routedModel: antigravity });
    h.accounts().allow(["boat"], ["tides"]);
    h.queue("links", "Repair links in the docs", CLOUD);
    h.tasks.updateFields(
      "links",
      { model: `${antigravity.provider}/${antigravity.id}` },
      "captain",
    );
    await start(h, "links");
    expect(h.waits("links")).toContain("cloud sandbox");
    expect(h.sessionSpecs).toEqual([]);
    expect(h.opWakes.map(({ wake }) => wake.facts)).toContainEqual(
      expect.objectContaining({
        kind: "named-model-wait",
        model: `${antigravity.provider}/${antigravity.id}`,
        cloud: true,
      }),
    );
  });

  // The wait's own words: "Choose another model for it, or run it on a computer."
  it("lets a review leave the cloud for the first mate's computer alone, and only while its builder is there", async () => {
    const h = await withBuilderInCloud();
    h.queue("typos", "Fix typos");
    for (const parentId of ["links", "typos"])
      h.queue(`review-${parentId}`, "Review it", undefined, { parentId, kind: "review" });
    expect(h.name("review-links", "mini")).toBe(false);
    expect(h.name("review-links", AUTOMATIC_COMPUTER)).toBe(false);
    expect(h.name("review-links", RUNS_ON_THIS_MAC)).toBe(true);
    expect(h.name("review-typos", RUNS_ON_THIS_MAC)).toBe(false);
    const review = h.tasks.get("review-links");
    expect(review && h.supervisor.placement.startPlace(review)).toBeNull();
  });
});

describe("Details' Runs on row", () => {
  it("names the cloud sandbox with one computer on the list, and what it waits for", async () => {
    const h = cloudCrew();
    const row = (id: string) => {
      const task = h.tasks.get(id);
      return task && h.supervisor.placement.runsOnFact(task);
    };
    const links = h.queue("links", "Repair links in the docs", CLOUD);
    const plain = h.queue("typos", "Fix typos");
    expect(row(links.id)).toMatchObject({ label: "Cloud sandbox", source: "task" });
    expect(row(plain.id)).toBeUndefined();
    await start(h, "links");
    expect(row(links.id)?.reason).toBe(h.waits("links"));
    h.repos.setRunsOn("tides", CLOUD);
    expect(row(plain.id)).toMatchObject({ label: "Cloud sandbox", source: "project" });
  });
});
