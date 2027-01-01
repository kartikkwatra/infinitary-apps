import type { BringFacts, DraftListing } from "@shared/listingShare";
import type { ForgeWriteAsk, WriteAskOutcome } from "@shared/writeAsk";
import { describe, expect, it, vi } from "vitest";
import {
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  syncCardId,
  tick,
} from "../../../tests/helpers/crewHarness";
import { CardChoiceUnavailableError } from "./cardActions";
import { DELIVERY_WORDS } from "./deliveryWakes";
import type { WriteAskSent } from "./githubGateway";
import { writeAnsweredFacts, writeSentLine } from "./integrationAsks";

/**
 * The click on a share's card (the approved registry plan, part
 * share-from-app: "only the captain's click publishes", "the share card shows
 * the Contributor License Agreement with one tick").
 */
fakeCrewTimersEachTest();

const LISTING: DraftListing = {
  id: "tokyo-clock",
  kind: "panel",
  name: "Tokyo clock",
  description: "The time in Tokyo.",
  author: "octocat",
  repository: "https://github.com/octocat/tokyo-clock",
  repositoryId: 1001,
  license: "MIT",
  versions: [{ version: "1.0.0", commit: "a".repeat(40), listedOn: "2026-12-20" }],
  withdrawn: { reason: "author" },
};

const ASK: ForgeWriteAsk = {
  id: "ask-share",
  kind: "github",
  host: "github.com",
  place: "GitHub",
  via: "account",
  method: "POST",
  path: "/repos/infinitary-labs/infinitary-apps/pulls",
  share: {
    change: "withdraw",
    login: "octocat",
    dir: "/staged",
    registry: "infinitary-labs/infinitary-apps",
    listing: LISTING,
    before: "b".repeat(40),
    agreement: { version: 1, text: "Version 1\n" },
  },
  at: 1,
};

const SENT: WriteAskSent = {
  ok: true,
  ask: ASK,
  call: "take-back tokyo-clock 1.0.0",
  place: "GitHub",
  outcome: { kind: "answered", status: 201, requestId: null },
};

/** The window's own words on which draft of the card a press was made on. */
const pressOn = (offerId: string | undefined) => ({ id: "press-0001", offerId });
const TICKED = {
  answers: [{ name: "inf-share-agreement", values: ["accept"], changed: true }],
};

/** The task's kept asks on one card, each as a button, beside its own Not now. */
async function shown(asks: readonly ForgeWriteAsk[] = [ASK]) {
  const send = vi.fn(async () => SENT);
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, { sendWriteAsk: send });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Take Tokyo clock back",
    intent: intentOf("take the listing back"),
  });
  await tick();
  for (const ask of asks) h.tasks.delivery.keepWriteAsk(taskId, ask);
  const cardId = syncCardId(
    await h.specs[0]?.onCard?.({
      id: "share-review",
      title: "Take Tokyo clock back?",
      body: "<p>Nobody new can add it after this.</p>",
      actions: [
        ...asks.map((ask, at) => ({
          id: "",
          label: "",
          effect: { kind: "request_write" as const, ask: ask.id },
          default: at === 0,
        })),
        { id: "not-now", label: "Not now" },
      ],
    }),
  );
  h.specs[0]?.onReport?.("Intent: the card waits for the captain.");
  crewmate.finishPrompt();
  await tick();
  const card = h.supervisor.cards.get(cardId ?? "");
  if (!card) throw new Error("the card is not up");
  return { h, taskId, card, send, crewmate };
}

describe("the click on a share's card", () => {
  it("names the button itself and asks for the agreement with one required tick", async () => {
    const { card } = await shown();
    expect(card.actions.map((action) => action.label)).toEqual(["Not now", "Take it back"]);
    expect(card.body).toContain(
      'type="checkbox" name="inf-share-agreement" value="accept" required',
    );
  });

  it("sends nothing without the tick, keeps the card up, and sends once with it", async () => {
    const { h, taskId, card, send } = await shown();
    const button = card.actions.find((action) => action.effect)?.id ?? "";
    const press = pressOn(card.offerId);
    expect(() => h.supervisor.cardActions.act(card.id, button, "chrome", undefined, press)).toThrow(
      CardChoiceUnavailableError,
    );
    expect(send).not.toHaveBeenCalled();
    expect(h.supervisor.cards.get(card.id)).toBeDefined();
    h.supervisor.cardActions.act(card.id, button, "chrome", TICKED, press);
    await tick();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(taskId, ASK.id);
  });

  it("sends nothing for a press on an older draft than the card now shows", async () => {
    const { h, taskId, card, send } = await shown();
    const button = card.actions.find((action) => action.effect)?.id ?? "";
    const later = { ...ASK, id: "ask-share-later", at: 2 };
    h.tasks.delivery.keepWriteAsk(taskId, later);
    await h.specs[0]?.onCard?.({
      id: "share-review",
      title: "Take Tokyo clock back?",
      body: "<p>Reworded after your note.</p>",
      actions: [
        { id: "", label: "", effect: { kind: "request_write", ask: later.id }, default: true },
        { id: "not-now", label: "Not now" },
      ],
    });
    await tick();
    const now = h.supervisor.cards.get(card.id);
    expect(now?.actions.find((action) => action.effect)?.id).toBe(button);
    for (const press of [undefined, pressOn(undefined), pressOn(card.offerId)])
      expect(() => h.supervisor.cardActions.act(card.id, button, "chrome", TICKED, press)).toThrow(
        CardChoiceUnavailableError,
      );
    expect(send).not.toHaveBeenCalled();
    h.supervisor.cardActions.act(card.id, button, "chrome", TICKED, pressOn(now?.offerId));
    await tick();
    expect(send).toHaveBeenCalledWith(taskId, later.id);
  });

  it("lets Not now through without the tick", async () => {
    const { h, card, send } = await shown();
    h.supervisor.cardActions.act(card.id, "not-now");
    await tick();
    expect(send).not.toHaveBeenCalled();
  });
});

/** GitHub took a page out, which comes into the person's own copy. */
const BRING: BringFacts = {
  item: { kind: "panel", id: "tokyo-clock" },
  at: 1,
  dir: "/staged/bring",
  level: { own: "1".repeat(40), shared: "2".repeat(40) },
  from: { commit: "3".repeat(40), tree: "1".repeat(40), files: {} },
  to: { tree: "4".repeat(40), files: {} },
  saved: { tree: "4".repeat(40), files: {} },
  shared: { commit: "5".repeat(40), files: {} },
  files: [],
  removed: ["notes.md"],
  says: ["The page of notes is gone."],
  reach: "It reads and changes nothing more than before.",
  github: [],
};
const ONLY: ForgeWriteAsk = {
  ...ASK,
  id: "ask-bring",
  share: {
    change: "bring",
    login: "octocat",
    dir: BRING.dir,
    registry: "",
    listing: LISTING,
    before: null,
    bring: BRING,
  },
};
const VERSION: ForgeWriteAsk = {
  ...ASK,
  id: "ask-version",
  share: {
    ...(ASK.share as NonNullable<ForgeWriteAsk["share"]>),
    change: "list",
    files: [],
    bring: BRING,
  },
};

// The approved plan's card for bringing changes in: "bring it in and share it as a new version, or bring it in only".
describe("a card that brings changes in", () => {
  it("offers both choices, and draws once what comes in", async () => {
    const { card } = await shown([VERSION, ONLY]);
    expect(card.actions.map(({ label }) => label)).toEqual([
      "Bring it in only",
      "Not now",
      "Bring it in and share",
    ]);
    expect(card.actions.filter((action) => action.default).map(({ label }) => label)).toEqual([
      "Bring it in and share",
    ]);
    expect(card.body.split("The page of notes is gone.")).toHaveLength(2);
  });

  it("brings it in only without the agreement that sharing needs", async () => {
    const { h, taskId, card, send } = await shown([VERSION, ONLY]);
    const press = pressOn(card.offerId);
    const button = (label: string) => card.actions.find((one) => one.label === label)?.id ?? "";
    expect(() =>
      h.supervisor.cardActions.act(
        card.id,
        button("Bring it in and share"),
        "chrome",
        undefined,
        press,
      ),
    ).toThrow(CardChoiceUnavailableError);
    h.supervisor.cardActions.act(card.id, button("Bring it in only"), "chrome", undefined, press);
    await tick();
    expect(send.mock.calls).toEqual([[taskId, ONLY.id]]);
  });

  it("holds no two sends but those of one bringing", async () => {
    const other = { ...BRING, dir: "/staged/another" };
    const stale: ForgeWriteAsk = {
      ...VERSION,
      share: { ...(VERSION.share as NonNullable<ForgeWriteAsk["share"]>), bring: other },
    };
    for (const pair of [
      [stale, ONLY],
      [ASK, ONLY],
      [ONLY, { ...ONLY, id: "ask-bring-again" }],
    ])
      await expect(shown(pair)).rejects.toThrow("both come from the same bring-draft");
  });

  // Its review: nothing is sent, so neither the timeline nor its crewmate hears of a send.
  it.each([
    [
      { kind: "answered", status: 200, requestId: null },
      "Brought what changed on GitHub into the captain's own tokyo-clock",
      "went through, once. The captain's own copy holds GitHub's changes now. Nothing was published.",
    ],
    [
      { kind: "unknown", why: "the disk is full" },
      "Bringing GitHub's changes into the captain's own tokyo-clock stopped partway (the disk is full). Finishing it needs no new click.",
      "stopped partway: the disk is full. Run infinitary-share-axi finish: it goes on from where it stopped, brings nothing in twice and needs no new click.",
    ],
    [
      { kind: "refused", why: "the captain's own copy changed since the card was shown" },
      "Bringing GitHub's changes into the captain's own tokyo-clock did not go through: the captain's own copy changed since the card was shown",
      "did not bring GitHub's changes in: the captain's own copy changed since the card was shown. To ask again, run infinitary-share-axi bring and show its new card.",
    ],
  ] satisfies [WriteAskOutcome, string, string][])(
    "says what bringing it in only came to: %j",
    (outcome, line, heard) => {
      const sent = { ok: false, ask: ONLY, call: "bring-in tokyo-clock", place: "GitHub", outcome };
      expect(writeSentLine(sent)).toBe(line);
      expect(DELIVERY_WORDS["write-answered"](writeAnsweredFacts(ONLY.id, sent), {})).toBe(
        `[fm-op] the captain's click on ask ask-bring (bring-in tokyo-clock) ${heard}`,
      );
    },
  );
});

describe("a share the app quit in the middle of", () => {
  it("tells its crewmate once to finish it, under the click already made", async () => {
    const { h, taskId, crewmate } = await shown();
    h.tasks.delivery.takeWriteAsk(taskId, ASK.id);
    const { writeAsks } = h.supervisor.cardActions;
    writeAsks.tellCutShares(taskId);
    writeAsks.tellCutShares(taskId);
    await tick();
    const told = JSON.stringify([crewmate.promptCalls, crewmate.steer.mock.calls]);
    expect(told.split("Run infinitary-share-axi finish")).toHaveLength(2);
    expect(told).toContain("needs no new click");
  });
});
