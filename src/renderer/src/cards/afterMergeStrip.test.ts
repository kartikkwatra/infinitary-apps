import * as m from "@shared/i18n/messages.generated";
import { describe, expect, it } from "vitest";
import { afterMergeStrip, stepsWaitForMerge } from "./afterMergeStrip";

// INF-4574, the captain's yes: "A step stops asking again for what its merge card
// named." The merge card says what the captain's own merge click allows a step to use,
// so the click is a consent the captain could read before giving it.
describe("afterMergeStrip", () => {
  it("names what the captain's merge click allows a step, and nothing for a step that uses nothing", () => {
    const uses = "the phone check on the iPhone simulator, about 20 minutes of CI time";
    const html = afterMergeStrip(
      [],
      [
        { title: "Run the phone check on the merged version", uses },
        { title: "Remove the old batch branches" },
      ],
    );
    const lines = [...html.matchAll(/<p data-inf-after-merge-uses="">(.*?)<\/p>/g)].map(
      (line) => line[1],
    );
    expect(lines).toEqual([m.cardAfterMergeUses({ uses })]);
    expect(lines[0]).toContain(uses);
  });

  // The ask: a long wait names a few and a count, and opens to one per row (docs/named-lists.md).
  it("names three of a long wait and counts the rest, with a fold holding a row per key", () => {
    const title = "Turn on the new checkout";
    const strip = (waitsFor: string[]) => afterMergeStrip([], [{ title, waitsFor }]);
    const few = strip(["WEB-1", "WEB-2", "WEB-3"]);
    expect(few).toContain("WEB-1, WEB-2 and WEB-3");
    expect(few).not.toContain("<details");
    const keys = ["WEB-1", "WEB-2", "WEB-3", "WEB-4", "WEB-5"];
    const long = strip(keys);
    expect(long).toContain("WEB-1, WEB-2, WEB-3 and 2 more");
    const fold = long.match(/<details data-inf-after-merge-names="">.*<\/details>/)?.[0] ?? "";
    expect([...fold.matchAll(/<li>(.*?)<\/li>/g)].map((row) => row[1])).toEqual(keys);
  });

  // INF-7250 finding 3, which the captain chose to start: a plan card lists the steps
  // only the captain can do, which wait for the plan's approval, not a merge.
  it("leads a card that merges nothing with steps only the captain can do, never after merging", () => {
    const step = {
      id: "google-request",
      target: "Google Cloud",
      title: "Ask Google to verify the app's sign-in",
      consequence: "Until Google answers, the Gemini sign-in cannot start.",
      instructions: ["Submit the verification request."],
      criterion: "Google shows the request as submitted.",
      prerequisites: [],
      completion: { kind: "manual" as const, label: "I submitted it" },
    };
    const lead = (html: string) =>
      html.match(/<p data-inf-after-merge-lead="captain">(.*?)<\/p>/)?.[1];
    expect(lead(afterMergeStrip([step], [], false))).toBe("Steps only you can do");
    expect(lead(afterMergeStrip([step]))).toBe(m.cardRequiredActionsLead());
  });

  // INF-14081's plan, part step-moment: strips show the pick. A step that waits only for the
  // merge says nothing more than its lead; a tag or an outside event is named under the step.
  it("names a step's tag or outside event under it, and nothing more for the merge alone", () => {
    const step = {
      id: "tell-reporter",
      target: "the community chat",
      title: "Tell the reporter the fix shipped",
      consequence: "Until then the reporter does not know the fix shipped.",
      instructions: ["Reply in the reporter's thread with the release's name."],
      criterion: "The reporter has the release's name.",
      prerequisites: [],
      completion: { kind: "manual" as const, label: "I told them" },
    };
    const moments = (html: string) =>
      [...html.matchAll(/<p data-inf-step-moment="">(.*?)<\/p>/g)].map((line) => line[1]);
    expect(moments(afterMergeStrip([{ ...step, at_merge: true }]))).toEqual([]);
    expect(moments(afterMergeStrip([{ ...step, moment: "tag", moment_tag: "^v[0-9]+$" }]))).toEqual(
      ["Asks you after a tag matching ^v[0-9]+$ holds that work"],
    );
    const deploy = {
      integration: "github",
      event: "deployment_status",
      why: "the production deploy",
    };
    expect(moments(afterMergeStrip([{ ...step, waits_for: deploy }]))).toEqual([
      "Asks you after the production deploy arrives",
    ]);
  });

  // A merge card loses its buttons when the app merges it on its own, and a past card keeps
  // no button's effect, yet both still merge.
  // INF-7986's plan, the captain's pick "Move it down beside the list, after your questions":
  // the host draws a plan card's steps in its body beside when each part starts, so the strip
  // above the body leaves them out; a plan card shown before that, and a merge card, keep them.
  it("leaves out a plan's steps the host drew in its body, and keeps them for any other card", () => {
    const step = {
      id: "google-request",
      target: "Google Cloud",
      title: "Ask Google to verify the app's sign-in",
      consequence: "Until Google answers, the Gemini sign-in cannot start.",
      instructions: ["Submit the verification request."],
      criterion: "Google shows the request as submitted.",
      prerequisites: [],
      completion: { kind: "manual" as const, label: "I submitted it" },
    };
    const moved =
      '<p>Three parts.</p><section class="inf-plan-steps" data-inf-plan-steps><p>Steps only you can do</p></section><details><summary>Spec</summary></details>';
    const earlier =
      '<section class="inf-plan-parts" data-inf-plan-parts></section><p>Three parts.</p>';
    expect(afterMergeStrip([step], [], false, moved)).toBe("");
    expect(afterMergeStrip([step], [], true, moved)).toContain(step.consequence);
    expect(afterMergeStrip([step], [], false, earlier)).toContain(step.consequence);
  });

  it("reads a merge card as merging by its button, or by its risk once its buttons are gone", () => {
    const risk = {
      declared: Object.fromEntries(
        ["blast", "behavior", "undo", "evidence", "sensitivity", "novelty", "deps"].map((key) => [
          key,
          { level: "low" as const, why: "One card's words" },
        ]),
      ) as never,
    };
    const merge = {
      id: "merge",
      label: "Merge",
      effect: { kind: "merge" as const, after: "close" as const },
    };
    expect(stepsWaitForMerge({ actions: [merge] })).toBe(true);
    expect(stepsWaitForMerge({ actions: [], risk })).toBe(true);
    expect(stepsWaitForMerge({ actions: [{ id: "merge" }], risk })).toBe(true);
    expect(stepsWaitForMerge({ actions: [{ id: "build" }] })).toBe(false);
  });
});
