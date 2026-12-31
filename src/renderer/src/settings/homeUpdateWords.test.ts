import type { HomeUpdate } from "@shared/homeUpdate";
import { describe, expect, it } from "vitest";
import {
  homeFollowerView,
  homeNoticeParts,
  homeUpdateAboutToRestart,
  homeUpdateConfirm,
  homeUpdateLine,
  homeUpdateOffersUpdate,
  homeUpdateUnderWay,
  homeUpdateView,
} from "./homeUpdateWords";

/**
 * INF-4012 direction 1, the captain's "1 and 2 together": on a Mac that
 * controls another, Settings → General says where the first mate's
 * computer's update stands and what Update would stop there, from the
 * home's own answer (docs/view.md, "Updating the first mate's computer").
 */

const OFFERED: HomeUpdate = {
  version: "0.7.2-alpha.585",
  channel: "alpha",
  offered: "0.7.2-alpha.590",
  step: "offered",
  waitingFor: [],
  stops: { tasks: ["Fix the footer", "Plan the release"], jobs: 1 },
  problem: null,
};

describe("the first mate's computer's update row", () => {
  it("offers Update only for a version the home installs from afar", () => {
    expect(homeUpdateLine(OFFERED, "Mac mini")).toBe("Version 0.7.2-alpha.590 is available.");
    expect(homeUpdateOffersUpdate(OFFERED)).toBe(true);
    const elsewhere: HomeUpdate = {
      ...OFFERED,
      offered: null,
      step: "elsewhere",
      problem: "This copy is updated at the computer itself, not from afar.",
    };
    expect(homeUpdateOffersUpdate(elsewhere)).toBe(false);
    expect(homeUpdateLine(elsewhere, "Mac mini")).toBe(elsewhere.problem);
    const failed: HomeUpdate = { ...OFFERED, step: "failed", problem: "The download stopped." };
    expect(homeUpdateOffersUpdate(failed)).toBe(true);
    expect(homeUpdateLine(failed, "Mac mini")).toBe(
      "The update on Mac mini did not finish. The download stopped.",
    );
  });

  // The captain's "this gigantic text blob is bad UX": the open lines carry counts, however
  // many tasks run, and the names wait in a list shown on demand.
  it("confirms with counts, keeps what can be lost in the open and the names in the list", () => {
    const many = Array.from({ length: 25 }, (_, index) => `Task number ${index + 1}`);
    const busy: HomeUpdate = {
      ...OFFERED,
      stops: { tasks: many, jobs: 7, jobsBy: [{ task: "Task number 3", jobs: 7 }] },
    };
    expect(homeUpdateConfirm(busy, "Mac mini")).toEqual({
      title: "Update Mac mini to 0.7.2-alpha.590?",
      lines: [
        "25 running tasks finish what they are running, for up to 2 minutes, then carry on after the restart.",
        "7 background jobs stop at the restart.",
        "If the new version does not start, someone needs to be at Mac mini. It cannot be undone from here.",
      ],
      list: { tasks: many, jobsBy: [{ task: "Task number 3", jobs: 7 }] },
    });
    const one = homeUpdateConfirm(
      { ...OFFERED, stops: { tasks: ["Fix the footer"], jobs: 1 } },
      "Mac mini",
    );
    expect(one.lines.slice(0, 2)).toEqual([
      "1 running task finishes what it is running, for up to 2 minutes, then carries on after the restart.",
      "1 background job stops at the restart.",
    ]);
    expect(one.list).toEqual({ tasks: ["Fix the footer"], jobsBy: [] });
    const idle = homeUpdateConfirm({ ...OFFERED, stops: { tasks: [], jobs: 0 } }, "Mac mini");
    expect(idle.lines).toEqual([
      "No crewmate is running work there now.",
      "If the new version does not start, someone needs to be at Mac mini. It cannot be undone from here.",
    ]);
    expect(idle.list).toBeNull();
  });

  // The plan's preview leaves a computer that needs a person out of what follows by itself.
  it("names only the computers that follow by themselves as following after", () => {
    const steps = ["same", "behind", "getting", "waiting", "restarting", "away"];
    const person = ["asks", "cannot", "failed", "newer"];
    const named = (step: string) => ({ id: step, name: `${step} computer`, step });
    const lines = homeUpdateConfirm(
      {
        ...OFFERED,
        followers: [
          ...[...steps, ...person].map(named),
          { id: "box", name: "Ubuntu box", step: "same", byHand: true },
        ],
      },
      "Mac mini",
    ).lines;
    expect(lines).toContain(
      "same computer, behind computer, getting computer, waiting computer, restarting computer and away computer follow by themselves after.",
    );
  });

  it("follows the update as it saves work and restarts, and shows the version for a step it does not know", () => {
    const saving: HomeUpdate = { ...OFFERED, step: "saving", waitingFor: ["Fix the footer"] };
    expect(homeUpdateLine(saving, "Mac mini")).toBe(
      "Saving work on Mac mini. Waiting for 1 running task to finish what it is running.",
    );
    expect([homeUpdateUnderWay(saving), homeUpdateAboutToRestart(saving)]).toEqual([true, true]);
    expect(homeUpdateOffersUpdate(saving)).toBe(false);
    const restarting = { ...OFFERED, step: "restarting" };
    expect(homeUpdateLine(restarting, "Mac mini")).toBe("Restarting Mac mini.");
    expect(homeUpdateAboutToRestart(restarting)).toBe(true);
    const later = { ...OFFERED, step: "verifying" };
    expect(homeUpdateLine(later, "Mac mini")).toBe("0.7.2-alpha.585");
    expect(homeUpdateLine({ ...OFFERED, offered: null, step: "current" }, "Mac mini")).toBe(
      "0.7.2-alpha.585, up to date.",
    );
    expect([homeUpdateUnderWay(later), homeUpdateOffersUpdate(later)]).toEqual([false, false]);
  });

  // Intent (#3530): someone elsewhere cannot send the words the update waits for, so the line says where they are.
  it("says the update waits for words written on that computer", () => {
    const waits: HomeUpdate = { ...OFFERED, step: "saving", waitingFor: [], words: true };
    expect(homeUpdateLine(waits, "Mac mini")).toBe(
      "The update on Mac mini waits until the message or reply being typed or dictated there is sent or cleared.",
    );
  });

  // INF-12196, the captain's pick: wait 2 minutes, then cut what still runs.
  // A home from before sends `letGo` with an offer; it reads as that offer.
  it("names when the save's limit stops what still runs, and reads an older home's let-go as its offer", () => {
    const until = new Date(2026, 11, 1, 15, 40).getTime();
    const saving: HomeUpdate = { ...OFFERED, step: "saving", waitingFor: [], until };
    expect(homeUpdateLine(saving, "Mac mini")).toBe(
      "Saving work on Mac mini. If work still runs at 3:40 PM, it is stopped then and carries on after the update.",
    );
    const letGo: HomeUpdate = { ...OFFERED, letGo: { tasks: ["Fix the footer"] } };
    expect(homeUpdateLine(letGo, "Mac mini")).toBe(homeUpdateLine(OFFERED, "Mac mini"));
    expect(homeUpdateConfirm(letGo, "Mac mini")).toEqual(homeUpdateConfirm(OFFERED, "Mac mini"));
  });
});

// INF-14651's plan, the captain's "we should make that the primary front and
// center ... doesn't even allow manual checking for update": the first mate's
// computer's row says where its update stands, with Check for updates beside
// a filled Update, and a row for every computer that follows it.
describe("the first mate's computer's row, leading the update area", () => {
  const NOW = new Date(2026, 11, 16, 10, 0).getTime();
  const FACTS = {
    name: "Mac mini",
    inReach: true,
    checks: true,
    checking: false,
    checkFailed: false,
    now: NOW,
  };
  const CHECKED: HomeUpdate = { ...OFFERED, checkedAt: NOW };

  it("offers Update beside Check for updates and says when it last checked", () => {
    expect(homeUpdateView(CHECKED, FACTS)).toEqual({
      line: "Version 0.7.2-alpha.590 is available. Checked just now. Update saves running work there first.",
      tone: "plain",
      check: { label: "Check for updates", disabled: false, beside: true },
      primary: { label: "Update Mac mini", action: "arm" },
    });
    expect(homeUpdateView(CHECKED, { ...FACTS, checking: true }).check).toEqual({
      label: "Checking…",
      disabled: true,
      beside: true,
    });
  });

  it("says up to date on its channel with Check alone, and a failed check without calling it up to date", () => {
    const current: HomeUpdate = { ...CHECKED, offered: null, step: "current" };
    expect(homeUpdateView(current, FACTS)).toEqual({
      line: "Up to date on Alpha. Checked just now.",
      tone: "plain",
      check: { label: "Check for updates", disabled: false, beside: false },
      primary: null,
    });
    expect(homeUpdateView(current, { ...FACTS, checkFailed: true }).line).toBe(
      "Updates could not be checked on Mac mini.",
    );
    expect(homeUpdateView(CHECKED, { ...FACTS, checkFailed: true }).line).toBe(
      "Updates could not be checked on Mac mini. Version 0.7.2-alpha.590 is still available. Update saves running work there first.",
    );
  });

  it("offers nothing out of reach, and keeps Update without Check on a first mate too old to check", () => {
    expect(homeUpdateView(CHECKED, { ...FACTS, inReach: false })).toEqual({
      line: "Mac mini is out of reach, so its update cannot be read.",
      tone: "muted",
      check: { label: "Check for updates", disabled: true, beside: false },
      primary: null,
    });
    expect(homeUpdateView(OFFERED, { ...FACTS, checks: false })).toEqual({
      line: "Version 0.7.2-alpha.590 is available, from Mac mini's own check every 4 hours. Checking from here works once Mac mini runs a newer Infinitary.",
      tone: "plain",
      check: null,
      primary: { label: "Update Mac mini", action: "arm" },
    });
  });

  it("shows the download's progress and Update later while work saves, with no Check under way", () => {
    const downloading = homeUpdateView({ ...CHECKED, step: "downloading", percent: 30 }, FACTS);
    expect([downloading.percent, downloading.check, downloading.primary]).toEqual([30, null, null]);
    expect(homeUpdateView({ ...CHECKED, step: "saving" }, FACTS).primary).toEqual({
      label: "Update later",
      action: "later",
    });
  });

  it("says how each following computer stands, with Restart here and Open Devices where a person is needed", () => {
    const view = (
      follower: Parameters<typeof homeFollowerView>[0],
      update = CHECKED,
      here?: boolean,
    ) =>
      homeFollowerView(follower, update, {
        name: "Mac mini",
        inReach: true,
        ...(here ? { here } : {}),
      });
    const air = { id: "air", name: "MacBook Air", version: "0.7.2-alpha.585" };
    expect(view({ ...air, step: "same" })).toEqual({
      line: "Follows by itself after Mac mini.",
      tone: "idle",
      button: null,
    });
    expect(
      view({ ...air, step: "same" }, { ...CHECKED, step: "current", offered: null }).line,
    ).toBe("Same version.");
    const byHand = { ...air, step: "same", byHand: true as const };
    expect(view(byHand)).toEqual({
      line: "Update it in Devices after Mac mini.",
      tone: "warn",
      button: { label: "Open Devices", action: "devices" },
    });
    expect(view(byHand, { ...CHECKED, step: "current", offered: null }).line).toBe("Same version.");
    expect(view({ ...air, step: "getting", percent: 42.6 })).toEqual({
      line: "Getting 0.7.2-alpha.585 to match Mac mini, 42%.",
      tone: "ok",
      percent: 42.6,
      button: null,
    });
    expect(view({ ...air, step: "waiting", asker: true }).button).toEqual({
      label: "Restart MacBook Air",
      action: "restart",
    });
    expect(view({ ...air, step: "waiting" }).button).toBeNull();
    expect(view({ ...air, step: "asks" }).button).toEqual({
      label: "Open Devices",
      action: "devices",
    });
    expect(view({ ...air, step: "failed", asker: true }).button).toEqual({
      label: "Try again",
      action: "retry",
    });
    expect(view({ ...air, step: "newer" }, CHECKED, true).line).toBe(
      "Runs a newer version than this computer. Update this computer to match.",
    );
    expect(
      homeFollowerView({ ...air, step: "getting" }, CHECKED, { name: "Mac mini", inReach: false })
        .line,
    ).toBe("Follows Mac mini once it is back in reach.");
  });

  it("shows the notice for that computer's update or this computer's own step, and nothing out of reach", () => {
    const air = { id: "air", name: "MacBook Air", asker: true as const };
    const current: HomeUpdate = { ...CHECKED, step: "current", offered: null };
    const waits = { ...current, followers: [{ ...air, step: "waiting" }] };
    expect(homeNoticeParts(waits, true)).toEqual({ home: false, here: waits.followers[0] });
    expect(homeNoticeParts({ ...CHECKED, step: "downloading" }, true).home).toBe(true);
    expect(homeNoticeParts(current, true)).toEqual({ home: false, here: null });
    expect(homeNoticeParts(CHECKED, false)).toEqual({ home: false, here: null });
  });
});
