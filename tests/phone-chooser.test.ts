import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  appScreenEdits,
  chooseRequest,
  diffHunks,
  ipadParts,
  iphoneOnlyParts,
  type PartTable,
  PHONE_BUDGET_MS,
  partReach,
  partTimes,
  phoneDecision,
  phoneRepeatPlan,
  placeParts,
  requestDevicePlan,
  requestedParts,
} from "../scripts/affected-phone";
import { phoneFileOwners, unownedPhoneFiles } from "../scripts/phone-part-owners";
import { devicePartNames, PHONE_PARTS, partDevices, phonePasses } from "../scripts/phone-test-plan";

// INF-827 (the captain's approved INF-828 plan: "Run only the parts a change reaches; skip
// changes to unused setup" and "A journeys-style budget, with the rest checked later on main",
// read the change, 6 minutes, edited parts always even past the budget, setup runs rest).
// The changes are real ones merged to main, read by git; the times are each part's per-device
// minutes in phone run 39698258628 on the Mac mini, Oct 21.
const TIMES = JSON.stringify({
  join: { ipad: 7.7 * 60_000, iphone: 7.6 * 60_000 },
  talk: { ipad: 8.1 * 60_000, iphone: 8.0 * 60_000 },
  cards: { ipad: 6.6 * 60_000, iphone: 6.5 * 60_000 },
  rest: { ipad: 3.1 * 60_000, iphone: 3.1 * 60_000 },
});
// The part table these changes were chosen with: scripts/phone-test-plan.ts's PHONE_PARTS before
// INF-2125 split join, talk, relaunch and cards into short parts. Each change replays against it.
const BEFORE_SPLIT = [
  { name: "join", test: "testJoinAndRecover" },
  { name: "talk", test: "testTalkAndTasks" },
  { name: "relaunch", test: "testRelaunchThenTasks" },
  { name: "cards", test: "testCards" },
  { name: "address", test: "testJoinByAddress" },
  { name: "rest", test: "testCharacterAndPastChoices" },
] as const;
type Change = { paths: string[]; testDiff: string; testFiles: Record<string, string> };
const change = (commit: string): Change =>
  JSON.parse(readFileSync(`tests/fixtures/phone-changes/${commit}.json`, "utf8"));
// `null` reads no part times file at all.
function choose(commit: string, times: string | null = TIMES, virtualMac = false) {
  const { paths, testDiff, testFiles } = change(commit);
  const decision = phoneDecision(paths, undefined, { virtualMac });
  if (!decision.run) return undefined;
  const reach = partReach(
    decision.reasons,
    testDiff,
    Object.keys(testFiles),
    (path) => testFiles[path],
    BEFORE_SPLIT,
  );
  return placeParts(reach, partTimes(times ?? undefined, BEFORE_SPLIT), { virtualMac });
}
const kept = (commit: string, times: string | null = TIMES) =>
  choose(commit, times)
    ?.filter((part) => part.kept)
    .map((part) => part.part)
    .sort();

describe("the phone check's parts on a pull request", () => {
  it("skips a change only to setup the device gates never run", () => {
    // da171d24e changed only virtual Mac scripts while the switch was off.
    expect(choose("da171d24e")).toBeUndefined();
  });

  it("runs the closest part alone when it is past the budget by itself", () => {
    // e3be41f53 rebuilt the card script, a file the cards part owns.
    const placed = choose("e3be41f53")!;
    expect(placed.map(({ part, distance, kept }) => [part, distance, kept])).toEqual([
      ["cards", 1, true],
      ["rest", 2, false],
      ["join", 2, false],
      ["talk", 2, false],
      // A part main has no time for yet costs the slowest measured one.
      ["relaunch", 2, false],
      ["address", 2, false],
    ]);
    expect(placed.find((part) => !part.kept)?.reason).toMatch(/nightly check of main/);
  });

  it("runs every part whose test code changed, even past the budget", () => {
    // 2dbbedc52 edited helpers the join and talk tests call, and removed one they called.
    const placed = choose("2dbbedc52")!;
    expect(kept("2dbbedc52")).toEqual(["join", "talk"]);
    const minutes = placed
      .filter((part) => part.kept)
      .reduce((sum, part) => sum + part.minutes!, 0);
    expect(minutes * 60_000).toBeGreaterThan(PHONE_BUDGET_MS);
    expect(placed.find((part) => part.part === "join")?.why).toMatch(/phoneActivityDisclosure/);
    expect(placed.find((part) => part.part === "cards")?.distance).toBe(1);
  });

  it("runs the shortest part, rest, for a change to setup the gates use", () => {
    // a7aa5e974 changed only phone.yml.
    expect(kept("a7aa5e974")).toEqual(["rest"]);
  });

  it("runs every part the change reaches when no part times can be read", () => {
    for (const times of [null, "", "{}", "not json"]) {
      expect(kept("e3be41f53", times)).toEqual(BEFORE_SPLIT.map((part) => part.name).sort());
      expect(choose("e3be41f53", times)![0]!.reason).toMatch(/no part times/);
    }
  });

  it("counts every part edited when it cannot read the test change", () => {
    const { paths, testFiles } = change("2dbbedc52");
    const reasons = phoneDecision(paths).reasons;
    const read = (path: string) => testFiles[path];
    for (const reach of [
      partReach(reasons, undefined, Object.keys(testFiles), read, BEFORE_SPLIT),
      partReach(
        reasons,
        change("2dbbedc52").testDiff,
        Object.keys(testFiles),
        () => undefined,
        BEFORE_SPLIT,
      ),
    ])
      expect(reach.map((part) => part.distance)).toEqual(BEFORE_SPLIT.map(() => 0));
  });

  it("runs the virtual Mac scripts' change, with every part, while the switch is on", () => {
    expect(choose("da171d24e", TIMES, true)?.every((part) => part.kept)).toBe(true);
  });
});

// Captain's INF-1258 selection: requested phone checks run touched parts, uncertainty runs all.
describe("affected phone requests", () => {
  function request(commit: string, unreadable = false, uiOnly = false) {
    const { paths, testDiff, testFiles } = change(commit);
    const reasons = phoneDecision(
      uiOnly ? paths.filter((path) => path.includes("InfinitaryUITests/")) : paths,
    ).reasons;
    return requestedParts(
      reasons,
      partReach(
        reasons,
        unreadable ? undefined : testDiff,
        Object.keys(testFiles),
        (path) => testFiles[path],
        BEFORE_SPLIT,
      ),
    ).map((each) => each.part);
  }
  it("runs only cards for the real generated card-runtime change, without timing data", () => {
    expect(request("e3be41f53")).toEqual(["cards"]);
  });
  it("runs every reached part, not just the closest or one fitting a time budget", () => {
    // Replay only the real UI-test hunks: its other product edits include shared style.
    expect(request("2dbbedc52", false, true)).toEqual(["join", "talk"]);
    // INF-4241 removed the relaunch parts, so the table's relaunch part owns no file today and nothing reaches it.
    // The fixture names the computer sheet by its name today, PhoneComputerPage.swift: under its old name no part
    // owns it, and an unowned file reaches every part, relaunch included.
    expect(request("2dbbedc52")).toEqual(
      BEFORE_SPLIT.map((part) => part.name).filter((part) => part !== "relaunch"),
    );
  });
  it("runs a smoke part for gate setup and all parts for an unreadable test diff", () => {
    const all = BEFORE_SPLIT.map((part) => part.name);
    expect(request("a7aa5e974")).toEqual(["join"]);
    expect(request("2dbbedc52", true)).toEqual(all);
  });
});

// INF-2259's accepted route: ordinary proof plus two edited-test passes on the iPhone (INF-2732),
// using the existing real change fixtures and the live table. INF-2811: a proper subset takes them
// in the same request too, since a computer in CI mode cannot run a local phone check.
describe("phone selection repeat accounting", () => {
  const all = PHONE_PARTS.map(({ name }) => name);
  const reached = (commit: string, unreadable = false) => {
    const { paths, testDiff, testFiles } = change(commit);
    return partReach(
      phoneDecision(paths).reasons,
      unreadable ? undefined : testDiff,
      Object.keys(testFiles),
      (path) => testFiles[path],
    );
  };

  it("counts ordinary coverage once and repeats only distance-zero parts", () => {
    const reach = reached("2dbbedc52");
    const plan = phoneRepeatPlan([...all].reverse(), reach);
    expect(plan.full).toBe(true);
    expect(plan.repeatParts).toEqual(
      reach.filter(({ distance }) => distance === 0).map(({ part }) => part),
    );
    expect(plan.repeatParts.length).toBeGreaterThan(0);
    expect(plan.repeatParts.length).toBeLessThan(all.length);
    for (const part of all) {
      expect(
        [all, plan.repeatParts, plan.repeatParts].filter((round) => round.includes(part)),
      ).toHaveLength(reach.find((each) => each.part === part)!.distance === 0 ? 3 : 1);
    }
  });

  it("repeats a proper subset's edited parts, and only them, in the same request", () => {
    const reach = reached("2dbbedc52");
    const edited = reach.filter(({ distance }) => distance === 0).map(({ part }) => part);
    const reachedOnly = reach.find(({ distance }) => distance === 1)!.part;
    expect(edited.length).toBeGreaterThan(0);
    expect(phoneRepeatPlan([reachedOnly, ...edited], reach)).toEqual({
      full: false,
      repeatParts: edited,
    });
    expect(phoneRepeatPlan([reachedOnly], reach)).toEqual({ full: false, repeatParts: [] });
  });

  it("retains every-part repetition for unreadable UI changes", () => {
    expect(phoneRepeatPlan(all, reached("2dbbedc52", true))).toEqual({
      full: true,
      repeatParts: all,
    });
  });

  it("does not repeat test parts for a shared product input alone", () => {
    expect(phoneRepeatPlan(all, reached("e3be41f53"))).toEqual({ full: true, repeatParts: [] });
  });

  // INF-2582 (the captain's "iPhone only; iPad waits for the release check"): the gate the chooser's
  // outputs start, on the same real changes. An edited part runs three times on the iPhone and once on the iPad (INF-2732); a part
  // the change only reaches runs once, on the iPhone. INF-4241 piece 6: the iPad runs only the parts whose row names it.
  const onIpad = (part: string) => partDevices(part).includes("ipad");
  const runs = (reach: ReturnType<typeof reached>) => {
    const iphoneOnly = iphoneOnlyParts(all, reach);
    const jobs = phonePasses(["iphone", "ipad"], {
      parts: all.filter((part) => !iphoneOnly.includes(part)),
      iphoneOnly,
      repeats: phoneRepeatPlan(all, reach).repeatParts,
    });
    return (part: string, device: string) =>
      jobs.filter((job) => job.part === part && job.device === device).length;
  };
  it("runs reached parts on the iPhone alone and edited parts three times on the iPhone and once on the iPad", () => {
    const reach = reached("2dbbedc52");
    const count = runs(reach);
    for (const { part, distance } of reach) {
      expect(count(part, "iphone")).toBe(distance === 0 ? 3 : 1);
      expect(count(part, "ipad")).toBe(distance === 0 && onIpad(part) ? 1 : 0);
    }
    expect(reach.some(({ distance }) => distance > 0)).toBe(true);
  });
  it("leaves the iPad nothing for a shared product input, and everything for an unreadable change", () => {
    const shared = runs(reached("e3be41f53"));
    const unreadable = runs(reached("2dbbedc52", true));
    for (const part of all) {
      expect([shared(part, "iphone"), shared(part, "ipad")]).toEqual([1, 0]);
      expect([unreadable(part, "iphone"), unreadable(part, "ipad")]).toEqual([
        3,
        onIpad(part) ? 1 : 0,
      ]);
    }
    // INF-2970's fix 1: phone.yml's iPad job reads these parts and ends before its gate with none.
    expect(ipadParts(all, iphoneOnlyParts(all, reached("e3be41f53")))).toEqual([]);
    expect(ipadParts(all, iphoneOnlyParts(all, reached("2dbbedc52", true)))).toEqual(
      devicePartNames("ipad"),
    );
  });
});

// DOP-535 (the captain's "Nearby parts, plus every part once a day on main"): a change to a hand-written Swift file in the
// phone app's folder runs the parts near it on the iPad and the Duo too, each on the devices its row names, in place of
// INF-4241's every part those devices' rows name. The changes are real ones merged to main: the four in
// app-screens.json by their paths, read by git, and the recorded fixtures above with their test edits.
describe("the Duo and iPad passes of a branch request", () => {
  const recorded = (
    JSON.parse(readFileSync("tests/fixtures/phone-changes/app-screens.json", "utf8")) as {
      changes: { commit: string; subject: string; paths: string[] }[];
    }
  ).changes;
  const pathsOf = (commit: string) =>
    recorded.find((each) => each.commit.startsWith(commit))?.paths ?? change(commit).paths;
  // The chooser's affected request for a change, as its main hands it to phone.yml: the iPhone's parts, the
  // device jobs, and the parts each other device's job runs.
  function request(commit: string) {
    const recordedChange = recorded.find((each) => each.commit.startsWith(commit));
    const { paths, testDiff, testFiles } = recordedChange
      ? { paths: recordedChange.paths, testDiff: "", testFiles: {} as Record<string, string> }
      : change(commit);
    const reasons = phoneDecision(paths).reasons;
    const reach = partReach(reasons, testDiff, Object.keys(testFiles), (path) => testFiles[path]);
    const parts = requestedParts(reasons, reach).map(({ part }) => part);
    const screens = appScreenEdits(paths).length > 0;
    const { ipadParts: ipad, duoParts: duo, ...plan } = chooseRequest(parts, reach, { screens });
    return { parts, ...plan, ipad, duo, reach };
  }
  it("counts a hand-written Swift file in the app's folder, never a regenerated file or translated words", () => {
    // A card's web view beside the regenerated card words and card host.
    expect(appScreenEdits(pathsOf("a6c8f4334a"))).toEqual([
      "ios/Infinitary/InfinitaryApp/CardWebView.swift",
    ]);
    // The scene's stars, beside their regenerated scene data and an app-hosted test.
    expect(appScreenEdits(pathsOf("4d8b7b20e6"))).toEqual([
      "ios/Infinitary/InfinitaryApp/CharacterCatalog.swift",
      "ios/Infinitary/InfinitaryApp/PhoneFixedStars.swift",
    ]);
    // Translated words and the package's regenerated messages; regenerated hosts and Settings words alone.
    expect(appScreenEdits(pathsOf("c6212e4851"))).toEqual([]);
    expect(appScreenEdits(pathsOf("7ca44510bb"))).toEqual([]);
    expect(appScreenEdits(pathsOf("e3be41f53"))).toEqual([]);
    // A UI test edit is the parts' own test code, not the app's screens.
    expect(appScreenEdits(pathsOf("cd98a3e86"))).toEqual([]);
  });
  it("runs a screen change's nearby parts on the devices their rows name, and no other part there", () => {
    // The stars change reaches only the rest part, whose row names the iPad and not the Duo.
    const stars = request("4d8b7b20e6");
    expect(stars.parts).toEqual(["rest"]);
    expect(stars.devices).toEqual(["ipad", "iphone"]);
    expect([stars.ipad, stars.duo]).toEqual([["rest"], []]);
    // Settings' sheet, which 21 parts open, the fold part among them.
    const sheet = "ios/Infinitary/InfinitaryApp/PhoneSettingsSheet.swift";
    const reach = partReach([sheet], "", [], () => undefined);
    const parts = requestedParts([sheet], reach).map(({ part }) => part);
    const plan = chooseRequest(parts, reach, { screens: true });
    expect([...plan.ipadParts].sort()).toEqual([
      "big-home",
      "call",
      "cards-swipe",
      "join-read",
      "move-reach",
      "panels",
      "rest",
      "sample",
      "settings-community",
      "settings-items",
      "settings-pages",
      "talk-compose",
    ]);
    expect(plan.duoParts).toEqual(["fold"]);
  });
  it("keeps today's rule for a change that edits no screen", () => {
    for (const commit of ["c6212e4851", "7ca44510bb", "e3be41f53", "cd98a3e86"]) {
      const plain = request(commit);
      expect(plain.parts.length).toBeGreaterThan(0);
      expect([plain.devices, plain.ipad, plain.duo]).toEqual([["iphone"], [], []]);
    }
  });
  it("never adds the short passes to a request that names its parts", () => {
    expect(requestDevicePlan(["weak-link"], [], { explicit: true, screens: true })).toEqual({
      iphoneOnly: [],
      devices: ["iphone"],
    });
  });
});

// INF-2125's direction C (the captain chose "Shared fixes, then short parts", within 10 minutes):
// an edit to one short test runs that test alone. The change is cd98a3e86, a real edit to the
// talk-drafts test; the times are the passing parts' per-device milliseconds in this branch's
// phone run 41271123700 on the Mac mini, Nov 1, before the parking cancelled its last parts.
const SHORT_TIMES = JSON.stringify({
  "join-read": { ipad: 386831, iphone: 463806 },
  "join-activity": { ipad: 132690, iphone: 126059 },
  "join-away": { ipad: 287296, iphone: 233462 },
  "talk-compose": { iphone: 337927, ipad: 419948 },
  "talk-tasks": { iphone: 202058, ipad: 221608 },
  "talk-drafts": { iphone: 315501, ipad: 318604 },
  "relaunch-first": { iphone: 346233, ipad: 322559 },
  "relaunch-second": { iphone: 327092, ipad: 354210 },
  "cards-merge": { iphone: 173914, ipad: 180185 },
});
describe("the short phone parts", () => {
  const { paths, testDiff, testFiles } = change("cd98a3e86");
  const reasons = phoneDecision(paths).reasons;
  const reach = partReach(reasons, testDiff, Object.keys(testFiles), (path) => testFiles[path]);
  it("runs only the short part whose test changed", () => {
    const placed = placeParts(reach, partTimes(SHORT_TIMES));
    expect(placed.filter((part) => part.kept).map((part) => part.part)).toEqual(["talk-drafts"]);
    expect((placed.find((part) => part.kept)?.minutes ?? Infinity) * 60_000).toBeLessThan(
      PHONE_BUDGET_MS,
    );
    expect(requestedParts(reasons, reach).map((part) => part.part)).toEqual(["talk-drafts"]);
  });
  // INF-2811: the affected request for that edit runs the part three times on the iPhone in its one gate, so no
  // local phone check or second request is needed. INF-4241 piece 6: talk-drafts shows the iPad nothing of its own,
  // so its row names no iPad and the iPad runs none of it.
  it("runs the edited short part three times on the iPhone, and not on the iPad its row leaves out", () => {
    const parts = requestedParts(reasons, reach).map(({ part }) => part);
    const plan = phoneRepeatPlan(parts, reach);
    expect(plan).toEqual({ full: false, repeatParts: ["talk-drafts"] });
    const iphoneOnly = iphoneOnlyParts(parts, reach);
    expect(iphoneOnly).toEqual([]);
    const jobs = phonePasses(["iphone", "ipad"], {
      parts: parts.filter((part) => !iphoneOnly.includes(part)),
      iphoneOnly,
      repeats: plan.repeatParts,
    });
    expect(partDevices("talk-drafts")).toEqual(["iphone"]);
    expect(jobs.map(({ device, part, round }) => `${device} ${part} ${round}`)).toEqual([
      "iphone talk-drafts 1",
      "iphone talk-drafts 2",
      "iphone talk-drafts 3",
    ]);
  });
});

// Approved cuts 1–4: real source files and recorded changes drive selection, not invented call graphs.
describe("the approved phone-check cuts", () => {
  // Secrets staging: its native approval and key-recovery checks belong to rest.
  // Regression: the new owner registry treated these real production files as unknown.
  it.for([
    "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/ApprovalKey.swift",
    "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneSecrets.swift",
  ])("selects the existing Secrets checks without inventing edited tests for %s", (path) => {
    const reach = partReach([path], "", [], () => undefined);
    const parts = requestedParts([path], reach).map(({ part }) => part);
    expect(unownedPhoneFiles([path])).toEqual([]);
    expect(parts).toEqual(["rest"]);
    expect(phoneRepeatPlan(parts, reach).repeatParts).toEqual([]);
  });

  it("selects only task-update parts when their standalone fixture changes", () => {
    const path = "tests/helpers/phoneTaskFixtures.ts";
    const expected = PHONE_PARTS.filter(
      (part) => "test" in part && part.test.startsWith("testTaskList"),
    ).map(({ name }) => name);
    expect(expected.length).toBeGreaterThan(0);
    expect(phoneFileOwners(path)).toEqual(expected);
    const reach = partReach([path], "", [], () => undefined);
    expect(requestedParts([path], reach).map(({ part }) => part)).toEqual(expected);
  });

  it("runs the core set for a shared production file and refuses missing ownership", () => {
    const shared = "ios/Infinitary/InfinitaryApp/PhoneStyle.swift";
    const file = readFileSync(shared, "utf8");
    expect(file.length).toBeGreaterThan(0);
    const reach = partReach([shared], "", [], () => undefined);
    expect(phoneFileOwners(shared)).toEqual(PHONE_PARTS.map(({ name }) => name));
    // The captain's approved set on DOP-535.
    expect(
      requestedParts([shared], reach)
        .map(({ part }) => part)
        .sort(),
    ).toEqual([
      "cards-form",
      "cards-merge",
      "cards-stack",
      "cards-swipe",
      "join-read",
      "panels",
      "settings-pages",
      "talk-compose",
      "task-files",
    ]);
    // Removing an actual file's owner is precisely the missing-owner failure.
    const moved = shared.replace("PhoneStyle", "PhoneStyleMoved");
    expect(unownedPhoneFiles([shared, moved])).toEqual([moved]);
    expect(
      requestedParts(
        [moved],
        partReach([moved], "", [], () => undefined),
      ),
    ).toHaveLength(PHONE_PARTS.length);
  });
  it("runs only a short smoke part for the real workflow-only change", () => {
    const recorded = change("a7aa5e974");
    const reach = partReach(recorded.paths, "", [], () => undefined);
    const parts = requestedParts(recorded.paths, reach).map(({ part }) => part);
    expect(parts).toEqual(["join-read"]);
    const packageTest = "ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/TrustTests.swift";
    const packageReach = partReach([packageTest], "", [], () => undefined);
    expect(requestedParts([packageTest], packageReach).map(({ part }) => part)).toEqual([
      "join-read",
    ]);
    expect(requestDevicePlan(parts, reach)).toEqual({ iphoneOnly: parts, devices: ["iphone"] });
  });
  it("covers shared test helpers once but repeats an edit inside a test itself", () => {
    const recorded = JSON.parse(
      readFileSync("tests/fixtures/phone-changes/declaration-consumers.json", "utf8"),
    ) as Change & { parts: PartTable };
    const shared = "ios/Infinitary/InfinitaryUITests/PhoneWaits.swift";
    const source = recorded.testFiles[shared]!;
    const line =
      source.split("\n").findIndex((line) => line.startsWith("let phoneAnsweredFormPattern")) + 1;
    const diff = `diff --git a/${shared} b/${shared}\n--- a/${shared}\n+++ b/${shared}\n@@ -${line} +${line} @@\n-${source.split("\n")[line - 1]}\n+${source.split("\n")[line - 1]} \n`;
    expect(diffHunks(diff).get(shared)).toHaveLength(1);
    const reach = partReach(
      [shared],
      diff,
      Object.keys(recorded.testFiles),
      (path) => recorded.testFiles[path],
      recorded.parts,
    );
    const parts = requestedParts([shared], reach).map(({ part }) => part);
    expect(parts.length).toBeGreaterThan(1);
    expect(
      reach.filter(({ distance }) => distance === 0).every(({ repeat }) => repeat === false),
    ).toBe(true);
    expect(phoneRepeatPlan(parts, reach).repeatParts).toEqual([]);
    const short = change("cd98a3e86");
    const own = partReach(
      short.paths,
      short.testDiff,
      Object.keys(short.testFiles),
      (path) => short.testFiles[path],
    );
    expect(phoneRepeatPlan(["talk-drafts"], own).repeatParts).toEqual(["talk-drafts"]);
  });
  it("reproduces one named part on one device without adding repeat rounds", () => {
    const part = devicePartNames("ipad")[0]!;
    for (const device of ["iphone", "ipad"] as const) {
      const plan = requestDevicePlan([part], [], { explicit: true, device });
      expect(plan.devices).toEqual([device]);
      expect(phonePasses([device], { parts: [part] })).toEqual([{ part, device, round: 1 }]);
    }
  });
  // INF-4241 piece 6: a part whose row names no iPad, such as the screenless weak-link suite, runs on the iPhone
  // alone, for a request and the release alike, and a request for it on the iPad starts no job.
  it("runs a part the iPad's list leaves out on the iPhone alone, for requests and the release", () => {
    for (const part of ["weak-link", "cards-form"]) {
      expect(partDevices(part)).toEqual(["iphone"]);
      expect(requestDevicePlan([part], [], { explicit: true })).toEqual({
        iphoneOnly: [],
        devices: ["iphone"],
      });
      expect(requestDevicePlan([part], [], { explicit: true, device: "ipad" })).toEqual({
        iphoneOnly: [],
        devices: [],
      });
      expect(
        phonePasses(["iphone", "ipad"], { parts: [part] }).map(({ device }) => device),
      ).toEqual(["iphone"]);
    }
    expect(requestDevicePlan([], [])).toEqual({ iphoneOnly: [], devices: [] });
  });
  // INF-4241 piece 8 (the brief's "an every-part request passes on three devices", and the plan's full check of every
  // device as lanes from one build): a request of every part names one job of every device; a narrower one, or one
  // that names a device, keeps a job a device, the Duo's among them when a Duo part is kept.
  it("runs a request of every part as one job of every device, and a narrower one a job a device", () => {
    const every = PHONE_PARTS.map(({ name }) => name);
    expect(requestDevicePlan(every, [], { explicit: true }).devices).toEqual(["every"]);
    expect(requestDevicePlan(every, [], { explicit: true, device: "duo" }).devices).toEqual([
      "duo",
    ]);
    const fold = PHONE_PARTS.find((part) => partDevices(part.name).includes("duo"))!.name;
    expect(requestDevicePlan([fold], [], { explicit: true }).devices).toEqual(
      ["duo", "iphone", ...(partDevices(fold).includes("ipad") ? ["ipad"] : [])].sort(),
    );
  });
});
