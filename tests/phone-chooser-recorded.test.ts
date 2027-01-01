import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  batchBase,
  before,
  diffHunks,
  GENERATED_CARD_WORDS,
  GENERATED_CONTRACT,
  generatedReach,
  packageTestInputs,
  packageTestJob,
  packageTestsAlone,
  partReach,
  phoneDecision,
  phoneRepeatPlan,
  readableBase,
  requestBase,
  requestedParts,
  swiftFunctions,
  UI_TESTS,
  wordsReach,
} from "../scripts/affected-phone";
import {
  PHONE_MESSAGES_PATH as GENERATED_WORDS,
  PHONE_WORDS_FIXTURE,
} from "../scripts/generate-messages";
import { hostCodeReach } from "../scripts/phone-card-modules";
import { phoneFileOwners } from "../scripts/phone-part-owners";
import { PHONE_PARTS } from "../scripts/phone-test-plan";

// INF-3379 (the captain's "File the checked cuts" and "start the checked ones now in a single change"): the reach
// reader places a header, import, new file or overloaded helper on its own parts, a request reads the change from
// its branch's merge point with main, and the generated contract and card words reach only the parts whose files
// read the changed entries. The requests are the two on the captain's Mac CI panel, read by git: INF-1109's phone
// requests at f42c082a6 with base 9629ca0d1, 51 main commits behind their merge point ddbb01430, and INF-3137's at
// 46696b19b. The generated changes are main's commits that changed a generated file and no other every-part file,
// with every Swift file outside the UI tests that names a type the generated files declare; parts are today's.
type Recorded = {
  base: string;
  head: string;
  paths: string[];
  testDiff?: string;
  testFiles?: Record<string, string>;
  generated?: Record<string, { diff: string; after: string }>;
  sources?: Record<string, string>;
};
function recorded(file: string, task = "inf-3379") {
  const { texts, cases } = JSON.parse(
    readFileSync(`tests/fixtures/phone-changes/${task}-${file}.json`, "utf8"),
  ) as { texts: Record<string, string>; cases: Record<string, Recorded> };
  const text = (files: Record<string, string> = {}) =>
    new Map(Object.entries(files).map(([path, id]) => [path, texts[id]!]));
  return { texts, cases, text };
}
function requested(name: string, task = "inf-3379") {
  const { cases, text } = recorded("requests", task);
  const each = cases[name]!;
  const files = text(each.testFiles);
  const reasons = phoneDecision(each.paths).reasons;
  const reach = partReach(
    reasons,
    each.testDiff,
    [...files.keys()].filter((path) => path.startsWith(UI_TESTS)),
    (path) => files.get(path),
  );
  const parts = requestedParts(reasons, reach);
  return {
    reach,
    parts,
    repeats: phoneRepeatPlan(
      parts.map(({ part }) => part),
      parts,
    ).repeatParts,
  };
}
const EVERY_PART = PHONE_PARTS.map(({ name }) => name);

describe("INF-3379's recorded phone requests", () => {
  it("places INF-1109's new part files, their imports and extension lines on their own parts", () => {
    const { reach, parts, repeats } = requested("inf-1109-requested-base");
    // Before, the import, `extension PhoneJourney {` and closing lines of the two new files charged every part.
    expect(reach.some(({ why }) => /outside any/.test(why))).toBe(false);
    expect(repeats).not.toEqual(EVERY_PART);
    const own = (part: string) => reach.find((each) => each.part === part)!;
    expect(own("cards-place")).toMatchObject({
      distance: 0,
      repeat: true,
      repeatTests: ["InfinitaryUITests/PhoneJourney/testThreadKeepsItsPlace"],
    });
    expect(own("keyboard-ways-out")).toMatchObject({
      distance: 0,
      repeat: true,
      repeatTests: ["InfinitaryUITests/PhoneJourney/testKeyboardWaysOut"],
    });
    // Only shared files reach these, outside the core set, so they wait for the full run.
    const kept = parts.map(({ part }) => part);
    expect(EVERY_PART.filter((part) => !kept.includes(part))).toEqual([
      "task-updates-bottom",
      "task-updates-middle",
      "task-updates-finish",
      "task-updates-start",
      "task-updates-finish-middle",
      "task-updates-open-done",
      "task-updates-short",
      "task-updates-finish-short",
      "project-filter",
      "project-filter-cards",
      "tasks-rest",
      "scene-drift",
      "body-field",
      "card-questions",
      "panels-files",
      "panels-folded",
      "weak-link",
      "sent-rows",
    ]);
  });

  it("reads INF-1109's request from its merge point with main, not its older base", () => {
    const { cases } = recorded("requests");
    const stale = cases["inf-1109-requested-base"]!;
    const point = cases["inf-1109-merge-point"]!.base;
    // git's own answers for these commits: the base is an ancestor of the merge point.
    const answers: Record<string, string> = {
      [`merge-base origin/main ${stale.head}`]: point,
      [`merge-base ${stale.base} ${stale.head}`]: stale.base,
      [`merge-base --is-ancestor ${stale.base} ${point}`]: "",
    };
    const git = (args: string[]) => {
      const answer = answers[args.join(" ")];
      if (answer === undefined) throw new Error(`git ${args.join(" ")} failed`);
      return `${answer}\n`;
    };
    expect(requestBase(stale.base, stale.head, git)).toEqual({ base: point, ignored: stale.base });
    // A base at the merge point stands, as does any base when git cannot read main.
    answers[`merge-base ${point} ${stale.head}`] = point;
    expect(requestBase(point, stale.head, git)).toEqual({ base: point });
    expect(
      requestBase("origin/main", stale.head, () => {
        throw new Error("no main");
      }),
    ).toEqual({ base: "origin/main" });
    // From the merge point, main's own phone files no longer count as the branch's edits.
    const fromPoint = requested("inf-1109-merge-point");
    expect(fromPoint.repeats).toEqual(["cards-media", "talk-compose", "rest"]);
    expect(requested("inf-1109-requested-base").repeats).toEqual(
      expect.arrayContaining(fromPoint.repeats),
    );
  });

  // INF-6223: a request that named its base main dealt 19 jobs, every part on every device, because the check's clone
  // holds main only as origin/main and the unreadable comparison counted every part.
  it("reads a base named main from the clone's origin/main and refuses a base it cannot read", () => {
    const { cases } = recorded("requests");
    const point = cases["inf-1109-merge-point"]!.base;
    // git's answers in the check's clone: branches exist only as their origin/ copies.
    const commits: Record<string, string> = {
      [`origin/main^{commit}`]: point,
      [`${point}^{commit}`]: point,
    };
    const git = (args: string[]) => {
      const commit = args[0] === "rev-parse" ? commits[args.at(-1)!] : undefined;
      if (commit === undefined) throw new Error(`git ${args.join(" ")} failed`);
      return `${commit}\n`;
    };
    expect(readableBase("main", git)).toEqual({ base: "origin/main" });
    expect(readableBase("refs/heads/main", git)).toEqual({ base: "origin/main" });
    expect(readableBase("origin/main", git)).toEqual({ base: "origin/main" });
    expect(readableBase(point, git)).toEqual({ base: point });
    const refused = readableBase("no-such-base", git);
    expect(refused).toEqual({ refused: expect.stringContaining("no-such-base") });
  });

  // The captain's fix 3 from a daily velocity review: "When a crewmate rebuilds a branch on top of an open batch, its
  // phone check compares with the batch's version, as its branch check already does." INF-7046's branch, rebuilt on
  // batch 5fe7754d, dealt 15 jobs compared with main and 2 compared with the batch.
  it("reads a branch rebuilt on an open batch from the batch's version, as its branch check does", () => {
    const head = "7f77c98f86deccd47eb51361412087b420175c3a";
    const point = "5f5055205db882984ef62cb064bf3847b63234f7";
    const batch = "e5d6f14f42e0c82031ce89e5c5f65a5aa1ead54b";
    const otherBatch = "f841fa832ff70df09f83060bf5daeb890fc3b86d";
    // git's own answers for these commits; an --is-ancestor git answered no with is absent, and fails.
    const answers: Record<string, string> = {
      "for-each-ref --format=%(objectname) refs/remotes/origin/infinitary-batch/": `${batch}\n${otherBatch}`,
      [`merge-base origin/main ${head}`]: point,
      [`merge-base --is-ancestor ${point} ${batch}`]: "",
      [`merge-base --is-ancestor ${batch} ${head}`]: "",
    };
    const git = (args: string[]) => {
      const answer = answers[args.join(" ")];
      if (answer === undefined) throw new Error(`git ${args.join(" ")} failed`);
      return `${answer}\n`;
    };
    expect(batchBase("origin/main", head, git)).toEqual({ base: batch, batch });
    // A branch no batch version is under keeps its base, as does one whose clone cannot list batch branches.
    answers["for-each-ref --format=%(objectname) refs/remotes/origin/infinitary-batch/"] =
      otherBatch;
    expect(batchBase("origin/main", head, git)).toEqual({ base: "origin/main" });
    expect(
      batchBase("origin/main", head, () => {
        throw new Error("no batch branches");
      }),
    ).toEqual({ base: "origin/main" });
  });

  it("places INF-3137's edit to the overloaded verifyPhoneReadingColumn on its callers", () => {
    const { texts, cases } = recorded("requests");
    const journey = `${UI_TESTS}PhoneComposerJourney.swift`;
    // The branch removed one of main's two overloads, so the file it started from declared the name twice.
    const each = cases["inf-3137"]!;
    const started = before(
      texts[each.testFiles![journey]!],
      diffHunks(each.testDiff!).get(journey)!,
    );
    const declared = swiftFunctions(started)!.filter(
      ({ name }) => name === "verifyPhoneReadingColumn",
    );
    expect(declared).toHaveLength(2);
    const { reach, repeats } = requested("inf-3137");
    expect(reach.some(({ why }) => /ambiguous/.test(why))).toBe(false);
    expect(
      reach.filter(({ why }) => why.includes("verifyPhoneReadingColumn")).map(({ part }) => part),
    ).toEqual(["talk-compose"]);
    expect(repeats).toEqual(["cards-merge", "cards-form", "keyboard-scrolling", "talk-compose"]);
  });
});

describe("INF-10719's recorded phone requests", () => {
  // INF-10719 fix 4: an edited name declared twice, or one only a common word on an edited line names, kept every
  // part's coverage and also repeated every part three times; only the parts whose tests hold the edit repeat now.
  it("repeats only the swipe part for two lines added inside its test since the last pass", () => {
    // Run 47865357782: the new file is one hunk, so all its lines count, and its nested struct's `let openIds:
    // [String]` names every declaration saying String, among them `field`, `control`, `home` and `body`, each
    // declared twice.
    const { reach, parts, repeats } = requested("inf-10719-since-pass", "inf-10719");
    expect(reach.some(({ why }) => /field: ambiguous name/.test(why))).toBe(true);
    expect(parts.map(({ part }) => part)).toEqual(EVERY_PART);
    expect(repeats).toEqual(["cards-swipe"]);
    expect(reach.find(({ part }) => part === "cards-swipe")).toMatchObject({
      repeat: true,
      repeatTests: ["InfinitaryUITests/PhoneJourney/testCardsSwipeToDecide"],
    });
  });

  it("repeats only the join and swipe parts for the whole change's test edits", () => {
    // Run 47779281713: the new swipe journey file, new lines in phoneFoldSplit, which only testJoinAndRead runs, and
    // comment lines in PhoneKeys.swift.
    const { parts, repeats } = requested("inf-10719-whole-change", "inf-10719");
    expect(parts.map(({ part }) => part)).toEqual(EVERY_PART);
    expect(repeats).toEqual(["join-read", "cards-swipe"]);
  });
});

describe("the generated contract and card words", () => {
  function generated(name: string) {
    const { cases, text, texts } = recorded("generated");
    const each = cases[name]!;
    const sources = text(each.sources);
    const reaches = new Map(
      Object.entries(each.generated!).map(([path, { diff, after }]) => [
        path,
        generatedReach(diff, texts[after], sources, path),
      ]),
    );
    const paths = [...reaches.keys()];
    const reach = partReach(paths, "", [], () => undefined, PHONE_PARTS, reaches);
    return { reaches, parts: requestedParts(paths, reach).map(({ part }) => part) };
  }

  it("reaches only the card parts for a new card words entry read by the card parts file", () => {
    // ee8f49c1d added PhoneCardWords.contributor, read only by PhoneCardParts.swift.
    const { reaches, parts } = generated("ee8f49c1d");
    expect(reaches.get(GENERATED_CARD_WORDS)).toEqual(
      phoneFileOwners(`ios/Infinitary/InfinitaryApp/PhoneCardParts.swift`),
    );
    expect(parts).toEqual(phoneFileOwners(`ios/Infinitary/InfinitaryApp/PhoneCardParts.swift`));
  });

  it("reaches the readers of a contract's new words and new type, and the package tests' part", () => {
    // e29423b30 added two PhoneTaskRowWords entries and the PhoneRowMoveWords type.
    const { reaches, parts } = generated("e29423b30");
    const readers = [
      "ios/Infinitary/InfinitaryApp/PhoneTasks.swift",
      "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneRowMoves.swift",
      "ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/PhoneTaskListTests.swift",
    ];
    const owners = [...new Set(readers.flatMap(phoneFileOwners))];
    expect([...reaches.get(GENERATED_CONTRACT)!].sort()).toEqual([...owners].sort());
    expect(parts).not.toEqual(EVERY_PART);
  });

  it("reaches nothing for a change only to the generated header comment", () => {
    const { reaches, parts } = generated("fbb541793");
    expect(reaches.get(GENERATED_CONTRACT)).toEqual([]);
    expect(parts).toEqual(["join-read"]);
  });

  it("keeps every part when the change cannot be read", () => {
    const { cases, texts } = recorded("generated");
    const each = cases.e29423b30!;
    const after = texts[each.generated![GENERATED_CONTRACT]!.after]!;
    expect(generatedReach(undefined, after, new Map(), GENERATED_CONTRACT)).toBeUndefined();
    const reaches = new Map([[GENERATED_CONTRACT, undefined]]);
    const reach = partReach([GENERATED_CONTRACT], "", [], () => undefined, PHONE_PARTS, reaches);
    expect(requestedParts([GENERATED_CONTRACT], reach).map(({ part }) => part)).toEqual(EVERY_PART);
  });
});

// INF-6223's answer (the captain's "Run only the phone parts that read a changed word"). Each case is a real change
// to main, its generated files kept only on the lines the reader looks at (blank runs squeezed, positions moved) and
// its sources the Swift files that call a changed message, beside two that call others.
describe("the phone's generated words", () => {
  function words(name: string) {
    const { cases, text, texts } = recorded("words", "inf-6223");
    const each = cases[name]!;
    const sources = text(each.sources);
    const reaches = new Map(
      Object.entries(each.generated!).map(([path, { diff, after }]) => [
        path,
        wordsReach(diff, texts[after], sources, path),
      ]),
    );
    return { each, reaches };
  }

  // INF-16773's fix 2 (the captain's "a change to the words fixture runs the Swift word test alone, with no app build or
  // simulator part"): the words fixture is the package word test's input, never a part's, and with words no part
  // calls, that test runs alone.
  it("runs only the Swift word test for desktop words the phone never calls", () => {
    // cadd726dc added the command panel's words, which the catalog, its string files, both hosts and the words
    // fixture carry.
    const { each, reaches } = words("cadd726dc");
    expect([...reaches.values()].every((reach) => reach?.length === 0)).toBe(true);
    const { partInputs, packageTests } = packageTestInputs(phoneDecision(each.paths).reasons);
    expect(partInputs.filter((path) => !reaches.has(path))).toEqual([]);
    expect(packageTests).toEqual(["InfinitaryKitTests/PhoneWordsTests"]);
    expect(packageTestsAlone(packageTests, partInputs, reaches)).toBe(true);
    expect(packageTestJob(packageTests)).toEqual({
      key: "job-1",
      label: "Swift package tests on the Mac",
      passes: [],
      packageTests: ["InfinitaryKitTests/PhoneWordsTests"],
    });
    expect(phoneFileOwners(PHONE_WORDS_FIXTURE)).toEqual([]);
  });

  it("keeps the parts a changed message reaches beside the words fixture, and no part for the fixture", () => {
    // 6719eaa70 also changed the words fixture and the test home (tests/helpers/phoneHome.ts), which every part runs.
    const { each, reaches } = words("6719eaa70");
    const { partInputs, packageTests } = packageTestInputs(phoneDecision(each.paths).reasons);
    expect(packageTests).toEqual(["InfinitaryKitTests/PhoneWordsTests"]);
    expect(packageTestsAlone(packageTests, partInputs, reaches)).toBe(false);
    const cards = phoneFileOwners("ios/Infinitary/InfinitaryApp/PhoneCards.swift");
    const reach = partReach(partInputs, "", [], () => undefined, PHONE_PARTS, reaches);
    expect(reach.filter((each) => each.why.includes(PHONE_WORDS_FIXTURE))).toEqual([]);
    expect(requestedParts(partInputs, reach).map(({ part }) => part)).toEqual(
      expect.arrayContaining(cards),
    );
  });

  it("keeps the smoke part when the words fixture comes with a change to the phone check's own scripts", () => {
    const paths = [PHONE_WORDS_FIXTURE, "scripts/test-phone.ts"];
    const { partInputs, packageTests } = packageTestInputs(phoneDecision(paths).reasons);
    expect(partInputs).toEqual(["scripts/test-phone.ts"]);
    expect(packageTestsAlone(packageTests, partInputs, new Map())).toBe(false);
    const reach = partReach(partInputs, "", [], () => undefined);
    expect(requestedParts(partInputs, reach).map(({ part }) => part)).toEqual(["join-read"]);
  });

  it("reaches the owners of the Swift file that calls a changed message", () => {
    // 6719eaa70 changed the secret ask card's words, which PhoneCards.swift calls through PhoneMessages; no Swift file
    // calls its new plural messages.
    const { reaches } = words("6719eaa70");
    const owners = phoneFileOwners("ios/Infinitary/InfinitaryApp/PhoneCards.swift");
    const strings =
      "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/Resources/en.lproj/Localizable.strings";
    expect(reaches.get(GENERATED_WORDS)).toEqual(owners);
    expect(reaches.get(strings)).toEqual(owners);
    expect(reaches.get(`${strings}dict`)).toEqual([]);
  });

  it("keeps every part for a host change outside the catalog's messages, or a change it cannot read", () => {
    // One hunk of 6b3f5ff11, which added the build identity's schema to the card host.
    const { each, reaches } = words("6b3f5ff11");
    const host = "ios/Infinitary/InfinitaryApp/CardAssets/CardHost.generated.js";
    expect(reaches.has(host) && reaches.get(host)).toBeUndefined();
    const { texts } = recorded("words", "inf-6223");
    expect(
      wordsReach(undefined, texts[each.generated![host]!.after], new Map(), host),
    ).toBeUndefined();
  });
});

// INF-16773's fix 1 (the captain's pick: "the card bundle reaches the card and panel parts only when card code
// changed"). Each case is a real change to main, its edited files read by git, beside the modules each host carried
// as scripts/generate-phone-cards.ts recorded them.
describe("a card or panel host's own code", () => {
  const { modules, cases } = JSON.parse(
    readFileSync("tests/fixtures/phone-changes/inf-16773-host-modules.json", "utf8"),
  ) as { modules: Record<string, string[]>; cases: Record<string, { paths: string[] }> };
  const card = "ios/Infinitary/InfinitaryApp/CardAssets/CardHost.generated.js";
  const panel = "ios/Infinitary/InfinitaryApp/CardAssets/PanelHost.generated.js";

  it("reaches no part when the change edits only carried modules that are not card code", () => {
    // 4fedcdf7cbd worded Activity's card lines in src/shared/timeline.ts, which both hosts carry through the shared
    // reads; the chooser used to send it to 25 card and panel parts.
    const { paths } = cases["4fedcdf7cbd"]!;
    expect(hostCodeReach(card, paths, modules)).toEqual([]);
    expect(hostCodeReach(panel, paths, modules)).toEqual([]);
  });

  it("keeps every owner when the change edits card code a host carries", () => {
    // fa1d20d79bc counted and held a long Something else answer: src/shared/cardAnswers.ts and the frame's form script.
    const { paths } = cases["fa1d20d79bc"]!;
    expect(hostCodeReach(card, paths, modules)).toBeUndefined();
    expect(hostCodeReach(panel, paths, modules)).toBeUndefined();
  });

  it("keeps every owner when the change edits no carried module, or the record names no host", () => {
    // a4392007bca changed both hosts only through the catalog's words.
    expect(hostCodeReach(card, cases["a4392007bca"]!.paths, modules)).toBeUndefined();
    expect(hostCodeReach(card, cases["4fedcdf7cbd"]!.paths, {})).toBeUndefined();
    expect(hostCodeReach(card, cases["4fedcdf7cbd"]!.paths, undefined)).toBeUndefined();
  });

  it("places a host's lines outside the catalog by what the change edited, and its words as before", () => {
    // One hunk of 6b3f5ff11, which added the build identity's schema (src/shared/buildIdentity.ts, devices.ts and
    // connection.ts, none of them card code) to the card host: the hunk names no message the host's own code calls.
    const { cases: words, texts, text } = recorded("words", "inf-6223");
    const each = words["6b3f5ff11"]!;
    const { diff, after } = each.generated![card]!;
    const codeReach = hostCodeReach(card, cases["6b3f5ff11"]!.paths, modules);
    expect(codeReach).toEqual([]);
    expect(wordsReach(diff, texts[after], text(each.sources), card, codeReach)).toEqual([]);
    expect(wordsReach(diff, texts[after], text(each.sources), card, phoneFileOwners(card))).toEqual(
      phoneFileOwners(card),
    );
  });
});
