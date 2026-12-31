import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  chooseRequest,
  type PartTable,
  partReach,
  phoneDecision,
  phoneRepeatPlan,
  requestedParts,
  requestPasses,
  swiftFunctions,
  UI_TESTS,
} from "../scripts/affected-phone";
import {
  PHONE_PARTS,
  PHONE_STORE_TEST,
  PHONE_TOOL_TESTS,
  type PhoneJob,
  readPhonePlan,
} from "../scripts/phone-test-plan";

type Edit = { path: string; old: string; next: string };
/** How far each part is from UI test files changed by `edits`, each replacing one exact passage of `source`, read as
 * the chooser reads a change: from its zero-context diff and the files it leaves. */
function editedReach(
  edits: Edit[],
  source: Record<string, string>,
  parts: PartTable = PHONE_PARTS,
  unreadable?: string,
) {
  const files = { ...source };
  let diff = "";
  for (const path of new Set(edits.map((edit) => edit.path))) {
    const original = files[path]!;
    let next = original;
    for (const edit of edits.filter((edit) => edit.path === path)) {
      expect(next.split(edit.old)).toHaveLength(2);
      next = next.replace(edit.old, () => edit.next);
    }
    files[path] = next;
    const oldLines = original.split("\n");
    const newLines = next.split("\n");
    diff += `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n`;
    // Independent, line-preserving replacements keep unrelated tests out of the diff.
    if (oldLines.length === newLines.length) {
      for (let at = 0; at < oldLines.length; at++)
        if (oldLines[at] !== newLines[at])
          diff += `@@ -${at + 1} +${at + 1} @@\n-${oldLines[at]}\n+${newLines[at]}\n`;
    } else {
      let start = 0;
      while (oldLines[start] === newLines[start]) start++;
      let oldEnd = oldLines.length;
      let newEnd = newLines.length;
      while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
        oldEnd--;
        newEnd--;
      }
      diff += `@@ -${start + 1},${oldEnd - start} +${newEnd === start ? start : start + 1},${newEnd - start} @@\n`;
      diff += oldLines
        .slice(start, oldEnd)
        .map((line) => `-${line}\n`)
        .join("");
      diff += newLines
        .slice(start, newEnd)
        .map((line) => `+${line}\n`)
        .join("");
    }
  }
  const paths = [...new Set(edits.map((edit) => edit.path))];
  const reach = partReach(
    paths,
    diff,
    Object.keys(files),
    (path) => (path === unreadable ? undefined : files[path]),
    parts,
  );
  return { paths, reach };
}

// INF-2257: approved “Narrower selection only; retain local repeats”. These mutations
// replay declarations and consumers captured from the real UI tests, not invented call graphs.
describe("declaration-aware phone selection", () => {
  const fixture = JSON.parse(
    readFileSync("tests/fixtures/phone-changes/declaration-consumers.json", "utf8"),
  ) as {
    paths: string[];
    testDiff: string;
    testFiles: Record<string, string>;
    parts: PartTable;
  };
  const waits = "ios/Infinitary/InfinitaryUITests/PhoneWaits.swift";
  const keys = "ios/Infinitary/InfinitaryUITests/PhoneKeys.swift";
  const all = fixture.parts.map((part) => part.name);
  const patternParts = fixture.parts
    .filter((part) => part.name === "cards" || part.name === "rest")
    .map((part) => part.name);
  function selection(
    edits: Edit[],
    unreadable?: string,
    source = fixture.testFiles,
    parts: PartTable = fixture.parts,
  ) {
    const { paths, reach } = editedReach(edits, source, parts, unreadable);
    return requestedParts(paths, reach).map((part) => part.part);
  }
  const pattern = fixture.testFiles[waits]!.split("\n").find((line) =>
    line.startsWith("let phoneAnsweredFormPattern"),
  )!;

  it("keeps INF-1973 broad because the real photo-readiness change also edits common waits", () => {
    const recorded = fixture;
    const reach = partReach(
      recorded.paths,
      recorded.testDiff,
      Object.keys(recorded.testFiles),
      (path) => recorded.testFiles[path],
      fixture.parts,
    );
    expect(requestedParts(recorded.paths, reach).map((part) => part.part)).toEqual(all);
    expect(reach.every((part) => part.distance === 0)).toBe(true);
  });

  it("follows a literal constant through the form helper to Cards and the unnamed tests in Rest", () => {
    expect(
      selection([
        { path: waits, old: pattern, next: pattern.replace("answered", "answered|complete") },
      ]),
    ).toEqual(patternParts);
  });

  it("keeps old consumers when the constant is deleted, and new consumers when it is added", () => {
    expect(selection([{ path: waits, old: `${pattern}\n`, next: "" }])).toEqual(patternParts);
    // Reverse the real source snapshot to model an added declaration with existing consumers.
    const removed = fixture.testFiles[waits]!.replace(`${pattern}\n`, "");
    const saved = fixture.testFiles[waits]!;
    fixture.testFiles[waits] = removed;
    try {
      const anchor = "@MainActor func waitForAnsweredPhoneForm";
      expect(selection([{ path: waits, old: anchor, next: `${pattern}\n${anchor}` }])).toEqual(
        patternParts,
      );
    } finally {
      fixture.testFiles[waits] = saved;
    }
  });

  it("unions old and new references when a declaration is renamed", () => {
    expect(
      selection([
        { path: waits, old: "let phoneAnsweredFormPattern", next: "let phoneCompletedFormPattern" },
        {
          path: waits,
          old: '"label MATCHES %@", phoneAnsweredFormPattern',
          next: '"label MATCHES %@", phoneCompletedFormPattern',
        },
      ]),
    ).toEqual(patternParts);
  });

  it("narrows real photo enum and struct declarations to their Talk and Rest consumers", () => {
    const path = "ios/Infinitary/InfinitaryUITests/PhoneComposerJourney.swift";
    const parts = fixture.parts
      .filter((part) => part.name === "talk" || part.name === "rest")
      .map((part) => part.name);
    expect(
      selection([
        {
          path,
          old: "enum PhonePhotoOutcome: String { case selected, preview, settled }",
          next: "enum PhonePhotoOutcome: String { case selected, preview, settled, cancelled }",
        },
      ]),
    ).toEqual(parts);
    expect(
      selection([
        {
          path,
          old: "    private var steady = PhoneSteadyReading<PhoneTargetReading>()",
          next: "    private var steady = PhoneSteadyReading<PhoneTargetReading>() ",
        },
      ]),
    ).toEqual(parts);
  });

  it("follows type references in signatures and generic uses to the shared target wait", () => {
    expect(
      selection([{ path: waits, old: "    let drawn: Data?", next: "    let drawn: Data? " }]),
    ).toEqual(all);
    expect(
      selection([
        {
          path: waits,
          old: "    private var last: Reading?",
          next: "    private var last: Reading? ",
        },
      ]),
    ).toEqual(all);
  });

  it("retains full coverage for executable global setup, unsupported declarations and duplicate names", () => {
    expect(
      selection([{ path: waits, old: pattern, next: pattern.replace(/= .*/, "= loadPattern()") }]),
    ).toEqual(all);
    expect(selection([{ path: waits, old: pattern, next: `${pattern}\n${pattern}` }])).toEqual(all);
    expect(
      selection([
        {
          path: waits,
          old: pattern,
          next: `${pattern}\nlet setupPattern = phoneAnsweredFormPattern`,
        },
      ]),
    ).toEqual(all);
    expect(
      selection([{ path: waits, old: pattern, next: `${pattern}\nextension String {}` }]),
    ).toEqual(all);
  });

  it("keeps conditional compilation and malformed source conservative", () => {
    expect(
      selection([{ path: waits, old: pattern, next: `#if DEBUG\n${pattern}\n#endif` }]),
    ).toEqual(all);
    expect(selection([{ path: waits, old: pattern, next: `/* ${pattern}` }])).toEqual(all);
    expect(
      selection([
        {
          path: waits,
          old: "struct PhoneSteadyReading<Reading: Equatable> {",
          next: "struct PhoneSteadyReading<Reading: Equatable> {{",
        },
      ]),
    ).toEqual(all);
  });

  it("treats XCTest observation callbacks as shared setup, not ordinary Rest-only tests", () => {
    expect(
      selection([
        {
          path: keys,
          old: "        guard issue.isFailure else { return }",
          next: "        guard issue.isFailure else { return } ",
        },
      ]),
    ).toEqual(all);
  });

  it("retains full coverage when an unchanged dependency is unreadable", () => {
    expect(selection([{ path: waits, old: pattern, next: `${pattern} ` }], keys)).toEqual(all);
  });

  it("uses the live short-part table for focused declarations and shared target types", () => {
    const files = Object.fromEntries(
      readdirSync(UI_TESTS)
        .filter((name) => name.endsWith(".swift"))
        .map((name) => [UI_TESTS + name, readFileSync(UI_TESTS + name, "utf8")]),
    );
    const live = (edits: Edit[]) => selection(edits, undefined, files, PHONE_PARTS);
    const named = (...tests: string[]) =>
      PHONE_PARTS.filter((part) => "test" in part && tests.includes(part.test)).map(
        (part) => part.name,
      );
    const pattern = files[waits]!.split("\n").find((line) =>
      line.startsWith("let phoneAnsweredFormPattern"),
    )!;
    expect(live([{ path: waits, old: pattern, next: `${pattern} ` }])).toEqual(
      named(
        "testCardForm",
        "testCardsSwipeToDecide",
        "testLayoutFollowsTheFold",
        "testCharacterAndPastChoices",
      ),
    );
    const path = UI_TESTS + "PhoneComposerJourney.swift";
    const outcome = files[path]!.split("\n").find((line) =>
      line.startsWith("enum PhonePhotoOutcome"),
    )!;
    expect(live([{ path, old: outcome, next: `${outcome} ` }])).toEqual(
      named(
        "testTasksAndSteer",
        "testCardChoiceCarries",
        "testComposeAndSend",
        "testCharacterAndPastChoices",
      ),
    );
    const picker = files[path]!.split("\n").find((line) =>
      line.includes("func pickPhoneJourneyPhoto("),
    )!;
    // Rest calls recoverPhonePhoto directly; only composing, a card's field (INF-5608) and the Crewmate tab's steer
    // box (the plan to hand a whole set of pictures to a running task, part 4) call the picker helper.
    expect(live([{ path, old: picker, next: `${picker} ` }])).toEqual(
      named("testTasksAndSteer", "testCardChoiceCarries", "testComposeAndSend"),
    );
    // A declaration every journey test reaches selects every part that runs UI test code; the weak-link part
    // runs only its app-hosted class (INF-2989).
    expect(
      live([{ path: waits, old: "    let drawn: Data?", next: "    let drawn: Data? " }]),
    ).toEqual(PHONE_PARTS.filter((part) => "test" in part).map((part) => part.name));
  });

  it("keeps edited tests unconditional even when their names have no named part", () => {
    const path = "ios/Infinitary/InfinitaryUITests/PhoneWaitsTests.swift";
    const test = fixture.testFiles[path]!.split("\n").find((line) => line.includes("func test"))!;
    expect(selection([{ path, old: test, next: `${test} ` }])).toEqual(["rest"]);
  });
});

// INF-2989 (the captain's "find what doubled the rest part and shorten it without weakening a test"): the weak
// link checks run as a part of their own, so a change to one app-hosted test class repeats only the part that
// runs it. Each path list is a real change merged to main, as git names its files; INF-4326 moved the weak link
// checks into a test target of the phone's package, run on the Mac, so a change to them names that file now.
describe("app-hosted test changes", () => {
  const distanceZero = (paths: string[]) =>
    partReach(phoneDecision(paths).reasons, "", [], () => undefined)
      .filter(({ distance }) => distance === 0)
      .map(({ part }) => part);

  it("repeats only the weak-link part for a change to the weak link checks", () => {
    // 535182aab: keep a slow device connected while a long catch-up arrives.
    const paths = [
      "docs/connection.md",
      "docs/ios.md",
      "ios/Infinitary/InfinitaryKit/Tests/PhoneWeakLinkTests/PhoneWeakLinkTests.swift",
      "release-notes/changes/phone-slow-catch-up.json",
      "src/core/connection/connection.test.ts",
      "src/core/connection/connection.ts",
      "src/core/connection/outbox.test.ts",
      "src/core/connection/outbox.ts",
      "tests/helpers/phoneHome.ts",
    ];
    expect(distanceZero(paths)).toEqual(["weak-link"]);
  });

  it("repeats only the rest part for a change to another app-hosted test class", () => {
    // 9687d5ac4: catch up in one step when the app reopens.
    const paths = [
      "docs/ios.md",
      "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneWork.swift",
      "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/ReadOnlySession.swift",
      "ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/PhoneBoardTests.swift",
      "ios/Infinitary/InfinitaryTests/PhoneCatchUpTests.swift",
      "release-notes/changes/phone-reopen-one-step-catch-up.json",
      "tests/helpers/phoneHome.ts",
    ];
    expect(distanceZero(paths)).toEqual(["rest"]);
  });

  // INF-4326: the weak link checks no longer build with the app-hosted tests, so a shared app-hosted helper reaches
  // only the rest part.
  it("repeats every part that runs app-hosted tests for a change to a shared app-hosted helper", () => {
    // 0fb8df67c: draw the crew scene on its own render thread, which edited the shared SceneCanvas.swift.
    const paths = [
      "docs/ios.md",
      "ios/Infinitary/InfinitaryApp/CharacterGarnish.swift",
      "ios/Infinitary/InfinitaryApp/CharacterSky.swift",
      "ios/Infinitary/InfinitaryApp/CharacterWarp.swift",
      "ios/Infinitary/InfinitaryApp/PhoneCharacter.swift",
      "ios/Infinitary/InfinitaryApp/PhoneCrewPainter.swift",
      "ios/Infinitary/InfinitaryApp/PhoneCrewScene.swift",
      "ios/Infinitary/InfinitaryApp/PhoneSceneRenderer.swift",
      "ios/Infinitary/InfinitaryApp/PhoneSceneRoster.swift",
      "ios/Infinitary/InfinitaryApp/PhoneSceneTouches.swift",
      "ios/Infinitary/InfinitaryApp/ScenePen.swift",
      "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/PhoneFrame.swift",
      "ios/Infinitary/InfinitaryKit/Sources/InfinitaryKit/ReadOnlySession.swift",
      "ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/PhoneFrameTests.swift",
      "ios/Infinitary/InfinitaryTests/PhoneOrbitSeatsTests.swift",
      "ios/Infinitary/InfinitaryTests/PhoneSceneRosterTests.swift",
      "ios/Infinitary/InfinitaryTests/SceneCanvas.swift",
      "release-notes/changes/phone-scene-own-thread.json",
    ];
    expect(distanceZero(paths).sort()).toEqual(["rest"]);
  });
});

// Approved cut 2 (tests/phone-chooser.test.ts, "the approved phone-check cuts") also covers suite-owning parts, which
// contain more than one XCTest method.
it("repeats only the edited app-hosted test within the weak-link suite", () => {
  const path = "ios/Infinitary/InfinitaryKit/Tests/PhoneWeakLinkTests/PhoneWeakLinkTests.swift";
  const text = readFileSync(path, "utf8");
  const own = swiftFunctions(text)!.find(({ name }) => name.startsWith("test"))!;
  const line = text.split("\n")[own.start - 1]!;
  const after = text
    .split("\n")
    .map((value, at) => (at === own.start - 1 ? `${value} ` : value))
    .join("\n");
  const diff = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -${own.start} +${own.start} @@\n-${line}\n+${line} \n`;
  const reach = partReach([path], diff, [], () => after);
  expect(phoneRepeatPlan(["weak-link"], reach).repeatParts).toEqual(["weak-link"]);
  expect(reach.find(({ part }) => part === "weak-link")!.repeatTests).toEqual([
    `PhoneWeakLinkTests/PhoneWeakLinkTests/${own.name}`,
  ]);
  const renamed = `${own.name}Renamed`;
  const renamedLine = line.replace(own.name, renamed);
  const renameDiff = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -${own.start} +${own.start} @@\n-${line}\n+${renamedLine}\n`;
  const renamedReach = partReach([path], renameDiff, [], () => text.replace(line, renamedLine));
  expect(renamedReach.find(({ part }) => part === "weak-link")!.repeatTests).toEqual([
    `PhoneWeakLinkTests/PhoneWeakLinkTests/${renamed}`,
  ]);
});

// The rest part skips the phone check's own tool tests, so an affected request runs one whose own code changed only by
// name: in every pass of the rest part, three rounds on the iPhone and one on the iPad, even when the change also edits a
// shared test helper. The change is a real one on main's files: the steady-target tool test, added to a file of two
// test classes, and the two lines of waitForTarget's rule it checks.
describe("an edited tool test of the phone check", () => {
  const files = Object.fromEntries(
    readdirSync(UI_TESTS)
      .filter((name) => name.endsWith(".swift"))
      .map((name) => [UI_TESTS + name, readFileSync(UI_TESTS + name, "utf8")]),
  );
  const tests = `${UI_TESTS}PhoneWaitsTests.swift`;
  const waits = `${UI_TESTS}PhoneWaits.swift`;
  const name = "testSteadyTargetHoldsStillOnOnePictureOrTheSameTwoInTurn";
  const tool = `InfinitaryUITests/PhoneWaitsTests/${name}`;
  const added = swiftFunctions(files[tests]!)!.find((fn) => fn.name === name)!;
  const lines = files[tests]!.split("\n");
  // The test file before the change: without the test and the blank line after it.
  const without = [...lines.slice(0, added.start - 1), ...lines.slice(added.end + 1)].join("\n");
  const addTest: Edit = { path: tests, old: without, next: files[tests]! };
  const rule: Edit[] = [
    {
      path: waits,
      old: "    var steady = PhoneSteadyReading<PhoneTargetReading>()",
      next: "    var steady = PhoneSteadyTarget()",
    },
    {
      path: waits,
      old: "        return steady.read(last) && last.map(settled) == true",
      next: "        return steady.read(last).map(settled) == true",
    },
  ];
  const undo = (edits: Edit[]) => {
    const base = { ...files };
    for (const edit of edits) {
      expect(base[edit.path]!.split(edit.next)).toHaveLength(2);
      base[edit.path] = base[edit.path]!.replace(edit.next, () => edit.old);
    }
    return base;
  };
  const request = (edits: Edit[], source: Record<string, string>) => {
    const { paths, reach } = editedReach(edits, source);
    const parts = requestedParts(paths, reach);
    const passes = requestPasses(
      chooseRequest(
        parts.map(({ part }) => part),
        parts,
      ),
    );
    return {
      rest: reach.find(({ part }) => part === "rest")!,
      passes: passes.filter(({ part }) => part === "rest"),
    };
  };
  const rounds = (passes: PhoneJob[]) =>
    passes
      .map(({ device, round, tools }) => ({ device, round, tools }))
      .sort((a, b) => a.device.localeCompare(b.device) || a.round - b.round);
  const everyRound = [
    { device: "ipad", round: 1, tools: [tool] },
    { device: "iphone", round: 1, tools: [tool] },
    { device: "iphone", round: 2, tools: [tool] },
    { device: "iphone", round: 3, tools: [tool] },
  ];

  it("runs an added tool test in every rest pass, named by the class around it in a file of two", () => {
    const { rest, passes } = request([addTest], undo([addTest]));
    expect(rest.toolTests).toEqual([tool]);
    expect(rest.repeatTests).toEqual([tool]);
    expect(rounds(passes)).toEqual(everyRound);
  });

  it("still runs it when the change also edits the shared waitForTarget it checks", () => {
    const { rest, passes } = request([addTest, ...rule], undo([addTest, ...rule]));
    expect(rest.toolTests).toEqual([tool]);
    expect(rounds(passes)).toEqual(everyRound);
  });

  it("still runs it when a shared helper repeats the whole rest part", () => {
    // An XCTest observation callback is shared setup, which repeats every part whole.
    const callback = "        guard issue.isFailure else { return }";
    const keys: Edit = { path: `${UI_TESTS}PhoneKeys.swift`, old: callback, next: `${callback} ` };
    const { rest, passes } = request([addTest, keys], undo([addTest]));
    expect(rest.repeatTests).toBeUndefined();
    expect(passes.every(({ tests }) => tests === undefined)).toBe(true);
    expect(rounds(passes)).toEqual(everyRound);
  });

  // The App Store pictures' store test runs in no part's pass, so an edit to it once dealt it to a rest pass by name,
  // which the dealt job's plan then refused before any test ran.
  it("deals no pass that names the App Store pictures' store test when the change edits it", () => {
    const store = `${UI_TESTS}PhoneJourney+StorePictures.swift`;
    const line = '        picture("store-close")';
    const edit: Edit = { path: store, old: line, next: `${line} ` };
    const { passes } = request([edit], files);
    expect(passes.length).toBeGreaterThan(0);
    expect(passes.flatMap(({ tests }) => tests ?? [])).not.toContain(PHONE_STORE_TEST);
    expect(() => readPhonePlan(JSON.stringify(passes))).not.toThrow();
  });

  it("runs an edited app-hosted tool test in every rest pass too", () => {
    const hosted = PHONE_TOOL_TESTS.find((test) => test.startsWith("InfinitaryTests/"))!;
    const path = `ios/Infinitary/InfinitaryTests/${hosted.split("/")[1]}.swift`;
    const text = readFileSync(path, "utf8");
    const own = swiftFunctions(text)!.find((fn) => fn.name === hosted.split("/")[2])!;
    const line = text.split("\n")[own.start - 1]!;
    const after = text.replace(line, () => `${line} `);
    const diff = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -${own.start} +${own.start} @@\n-${line}\n+${line} \n`;
    const reach = partReach([path], diff, [], () => after);
    expect(reach.find(({ part }) => part === "rest")!.toolTests).toEqual([hosted]);
    const parts = requestedParts([path], reach);
    const passes = requestPasses(
      chooseRequest(
        parts.map(({ part }) => part),
        parts,
      ),
    ).filter(({ part }) => part === "rest");
    expect(rounds(passes)).toEqual(everyRound.map((pass) => ({ ...pass, tools: [hosted] })));
  });
});
