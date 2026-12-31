import type { Card } from "@shared/cards";
import { inLanguage } from "@shared/i18n/current";
import { loadLanguage } from "@shared/i18n/load";
import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import { HEAD, PR, settleWorld, TASK } from "../../../tests/helpers/settleHarness";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { approvableOffer } from "./mergeAuthorization";
import { settleCardFacts } from "./settleCardFacts";
import { renderWake } from "./wakes";

// A send-only offer is never approval. Only the captain's later merge click may approve this version.
function handoff(
  { draft = false, send = false, fresh = true, pushed = false } = {},
  options: Parameters<typeof settleWorld>[0] = {},
) {
  const w = settleWorld(options);
  w.live.autonomy = true;
  const record = w.tasks.get(TASK)!;
  const repo = w.repos.get(record.repoId!)!;
  const destination = { repoId: repo.id, origin: repo.origin!, branch: record.branch };
  const url = `https://github.com/o/meter/pull/${PR}`;
  const round = "draft-1";
  const click = { cardId: "draft-card", offerId: "current", actionId: "merge" };
  seedDelivery(w.tasks, TASK, {
    prUrl: url,
    headSha: pushed ? "b".repeat(40) : HEAD,
    draftHandoff: {
      ...destination,
      number: PR,
      head: HEAD,
      draft,
      url,
      round,
      ...(!draft && !send ? { attempt: { offer: "review-only", confirmed: true } } : {}),
    },
    completionOffers: [
      {
        ...click,
        destination,
        headSha: pushed ? "b".repeat(40) : HEAD,
        prNumber: PR,
        at: 100,
        ...(send ? { sendRound: round } : fresh ? { afterDraft: round } : {}),
      },
    ],
  });
  return { w, repo, click, record: w.tasks.get(TASK)! };
}

describe("separate merge consent after a review-only handoff", () => {
  it("explains an expired send offer without restoring a merge control", () => {
    const card: Card = {
      id: "review",
      taskId: TASK,
      title: "Meter change",
      body: "<p>Meter change</p>",
      meta: "",
      author: "crewmate",
      status: "ready",
      priority: 30,
      createdAt: 100,
      actions: [{ id: "send", label: "Send for review only", sendDraft: "offered" }],
    };
    const expired = settleCardFacts(card, {
      facts: () => undefined,
      othersOpen: () => false,
      sendOnlyRound: () => null,
    });
    expect(expired.actions).toEqual([]);
    expect(expired.body).toContain(m.draftOnlyOfferEnded());
  });
  // INF-21966's approved plan, part filed-list: the card lists what its change left open,
  // whichever way the captain may send the change on.
  it("lists the tasks filed for what the change left open", () => {
    const row =
      '<div class="inf-followups" data-followups><div data-followup="backlog"><span>SCR-2</span><span>Free the needle</span></div></div>';
    const card: Card = {
      id: "review",
      taskId: TASK,
      title: "Meter change",
      body: "<p>Meter change</p>",
      meta: "",
      author: "crewmate",
      status: "ready",
      priority: 30,
      createdAt: 100,
      actions: [{ id: "send", label: "Send for review only", sendDraft: "offered" }],
    };
    const read = (rows: string | undefined) => ({
      facts: () => undefined,
      othersOpen: () => false,
      sendOnlyRound: () => "offered",
      followups: () => rows,
    });
    const listed = settleCardFacts(card, read(row));
    expect(listed.body).toBe(`<p>Meter change</p>${row}`);
    expect(listed.actions).toEqual(card.actions);
    expect(settleCardFacts(listed, read(undefined)).body).toBe("<p>Meter change</p>");
  });
  it("tells the author that a review-only press did not approve merging", () => {
    const words = renderWake({
      facts: {
        kind: "card-choice",
        to: "crewmate",
        source: "chrome",
        card: { title: "Meter change" },
        choice: { id: "send", label: "Send for review only", draftOnly: true },
      },
    });
    expect(words).toContain("The captain requested review only, not a merge.");
    expect(words).toContain("Merging needs a separate decision.");
  });
  it.each([
    ["firstmate", true],
    ["firstmate", false],
    ["app", true],
    ["app", false],
  ] as const)(
    "explains the separate clicks in English for %s (still a draft: %s)",
    async (actor, draft) => {
      const { w, record } = handoff({ draft });
      await loadLanguage("fr");
      const refusal = inLanguage("fr", () => w.settle.mergeRefusal(record, "merge-pr", actor));
      expect(refusal?.text).toBe(
        "Sending a draft for review grants no merge approval. Its merge needs a separate decision. " +
          "Soft hold draft-review-only: it passes when the captain chooses Send for review only if this pull request is still a draft, then clicks Merge on its current merge card; neither words nor an override pass it.",
      );
    },
  );
  it("points the first mate to the current merge click, not the earlier offer after a push", () => {
    const { w, record, click } = handoff();
    w.cards.put({
      id: click.cardId,
      taskId: TASK,
      author: "crewmate",
      title: "Merge the meter fix",
      body: "<p>The meter reads on time.</p>",
      meta: "",
      status: "ready",
      priority: 30,
      createdAt: 100,
      actions: [
        {
          id: click.actionId,
          label: "Merge the pull request",
          effect: { kind: "merge", after: "close" },
        },
      ],
    });
    const current = w.cards.get(click.cardId)!;
    const [offered] = record.delivery!.completionOffers!;
    seedDelivery(w.tasks, TASK, { completionOffers: [{ ...offered!, offerId: current.offerId! }] });
    const ways = () => w.settle.mergeRefusal(w.tasks.get(TASK)!, "merge-pr", "firstmate")?.ways;
    expect(ways()).toEqual([
      { label: "Merge the pull request", card: { id: current.id, action: click.actionId } },
    ]);
    w.tasks.delivery.recordChangeEvidence(TASK, { headSha: "b".repeat(40) });
    expect(ways()).toEqual([]);
  });
  // A push after a review-only send leaves this request waiting for a separate merge click.
  it.each(["firstmate", "app"] as const)("still refuses %s after a push", (actor) => {
    const { w, record } = handoff({ pushed: true });
    expect(w.settle.mergeRefusal(record, "merge-pr", actor)?.refused).toBe("autonomy-off");
  });
  it.each(["autonomy", "words", "earlier offer", "earlier head", "fresh click"])(
    "after a push, mints an approval only for the new merge click: %s",
    (source) => {
      const { w, click } = handoff({ pushed: true, fresh: source !== "earlier offer" });
      if (source === "earlier head") {
        const offers = w.tasks.get(TASK)!.delivery!.completionOffers!;
        seedDelivery(w.tasks, TASK, {
          completionOffers: offers.map((o) => ({ ...o, headSha: HEAD })),
        });
      }
      w.approvals.authorizeMerge(
        TASK,
        click,
        false,
        undefined,
        source === "autonomy"
          ? { issuer: "autonomy" }
          : source === "words"
            ? { fromWords: true }
            : {},
      );
      const approval = w.tasks.get(TASK)?.delivery?.mergeAuthorization;
      if (source === "fresh click")
        expect(approval).toMatchObject({
          approvedHead: "b".repeat(40),
          issuer: "captain",
          afterDraft: "draft-1",
        });
      else expect(approval).toBeUndefined();
    },
  );
  it("does not mint a merge approval under a current direction for a sent and pushed request", () => {
    const direction = {
      id: "d-meter-tests",
      revision: 5,
      words:
        "In meter, a pull request that changes only tests merges on its own once all checks pass.",
    };
    const head = "b".repeat(40);
    const receipt = {
      head,
      row: 1,
      version: "merge1",
      stateSha: head,
      contextSha: head,
      choice: `merge:d:${direction.id}`,
      direction,
    };
    const { w, click } = handoff({ pushed: true }, { mergeDecision: () => receipt });
    const grant = {
      issuer: "direction" as const,
      direction: { ...direction, head, row: receipt.row, cardId: click.cardId },
    };
    w.approvals.authorizeMerge(TASK, click, false, undefined, grant);
    expect(w.tasks.get(TASK)?.delivery?.mergeAuthorization).toBeUndefined();
  });
  it("excludes the send-only offer from approvable heads", () => {
    const { repo, click, record } = handoff({ send: true });
    expect(approvableOffer(record, repo, "direct-pr", click)).toBeUndefined();
  });
  it.each(["send-only", "still draft", "autonomy", "words", "before draft", "fresh click"])(
    "mints no approval except the separate click: %s",
    (source) => {
      const { w, click } = handoff({
        draft: source === "still draft",
        send: source === "send-only",
        fresh: source !== "before draft",
      });
      w.approvals.authorizeMerge(
        TASK,
        click,
        false,
        undefined,
        source === "autonomy"
          ? { issuer: "autonomy" }
          : source === "words"
            ? { fromWords: true }
            : {},
      );
      const approval = w.tasks.get(TASK)?.delivery?.mergeAuthorization;
      if (source === "fresh click")
        expect(approval).toMatchObject({
          status: "standing",
          issuer: "captain",
          afterDraft: "draft-1",
        });
      else expect(approval).toBeUndefined();
    },
  );
});
