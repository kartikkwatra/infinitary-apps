import { generateKeyPairSync, verify } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, matchesGlob } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { standInPlay } from "../scripts/android-play-handover.ts";
import {
  bundleFindings,
  commitEdit,
  confirmInternal,
  findListing,
  LISTING_LANGUAGES,
  LISTING_LOCALES,
  listingFindings,
  moveBuild,
  openEdit,
  type PlayCall,
  playCaller,
  playToken,
  resolveRequest,
} from "../scripts/android-release.ts";
import { isPseudoLanguage } from "../src/shared/i18n/languages";
import { CATALOG_LANGUAGES } from "../src/shared/i18n/messages.generated";
import { runJobNames } from "./helpers/ciJobNames";
import { launchMap } from "./helpers/launchMap";
import { LAUNCH_WORDS } from "./helpers/launchWords";
import { jobStarts, loadYamlFile, workflowString } from "./helpers/releaseWorkflows";

// Part android-release of the approved Android plan (docs/android.md, "Releases on Google Play"): only a dispatch on
// main uploads, a rerun never uploads the same version code again, a move needs the build it moves, the bundle Play
// gets is signed and carries its R8 mapping and Baseline Profile, and giving a build to everyone or sending the listing
// needs the captain's yes.
const dispatch = {
  GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: "45334c2816cc738a8a7f21f3d2c9d85ddeae04af",
  GITHUB_RUN_NUMBER: "7",
  GITHUB_RUN_ATTEMPT: "1",
  ANDROID_VERSION: "0.1.0",
};

describe("an Android release request", () => {
  it("uploads from main with the run number as the version code", () => {
    expect(resolveRequest(dispatch)).toEqual({
      version: "0.1.0",
      version_code: "7",
      source_commit: dispatch.GITHUB_SHA,
      mode: "upload",
    });
    expect(resolveRequest({ ...dispatch, HAND_UPLOAD: "true" }).mode).toBe("hand");
  });

  it("refuses a branch, a rerun, a version with a prefix and a build number on an upload", () => {
    expect(() => resolveRequest({ ...dispatch, GITHUB_REF: "refs/heads/inf/some-branch" })).toThrow(
      "from main",
    );
    expect(() => resolveRequest({ ...dispatch, GITHUB_EVENT_NAME: "push" })).toThrow("from main");
    expect(() => resolveRequest({ ...dispatch, GITHUB_RUN_ATTEMPT: "2" })).toThrow(
      "cannot be rerun",
    );
    expect(() => resolveRequest({ ...dispatch, ANDROID_VERSION: "v0.1.0" })).toThrow();
    expect(() => resolveRequest({ ...dispatch, BUILD: "5" })).toThrow("leave it empty");
  });

  // The approved plan for how an Android build reaches everyone: a crashed build's replacement is built on its own
  // source, and its version code still rises.
  it("builds a fix's own source under the run's number, and only as an upload", () => {
    const SOURCE = "337aa8c4197769eafec54dc2a119a949bd1fb5bc";
    expect(resolveRequest({ ...dispatch, SOURCE })).toEqual({
      version: "0.1.0",
      version_code: "7",
      source_commit: SOURCE,
      mode: "upload",
    });
    for (const wrong of ["android-v0.3.0", SOURCE.slice(0, 12), "main"])
      expect(() => resolveRequest({ ...dispatch, SOURCE: wrong })).toThrow("full commit id");
    for (const other of [{ HAND_UPLOAD: "true" }, { MOVE: "closed", BUILD: "5" }])
      expect(() => resolveRequest({ ...dispatch, SOURCE, ...other })).toThrow("Only an upload");
  });

  it("moves a named build to the closed test or production, and only a named one", () => {
    expect(
      resolveRequest({ ...dispatch, MOVE: "closed", BUILD: "5", GITHUB_RUN_ATTEMPT: "2" }),
    ).toEqual({
      version: "0.1.0",
      version_code: "5",
      source_commit: dispatch.GITHUB_SHA,
      mode: "closed",
    });
    expect(resolveRequest({ ...dispatch, MOVE: "production", BUILD: "5" }).mode).toBe("production");
    expect(() => resolveRequest({ ...dispatch, MOVE: "closed" })).toThrow("Name the version code");
    expect(() => resolveRequest({ ...dispatch, MOVE: "beta", BUILD: "5" })).toThrow(
      "closed or production",
    );
    expect(() =>
      resolveRequest({ ...dispatch, MOVE: "closed", BUILD: "5", HAND_UPLOAD: "true" }),
    ).toThrow();
  });
});

// INF-23271's approved plan: the store listing goes on a request of its own that names its capture run.
describe("a request for the store listing", () => {
  const listing = { ...dispatch, ANDROID_VERSION: "", LISTING_RUN: "51195514596" };

  it("names a capture run and nothing about a build", () => {
    expect(resolveRequest({ ...listing, GITHUB_RUN_ATTEMPT: "2" })).toEqual({
      version: "",
      version_code: "",
      source_commit: dispatch.GITHUB_SHA,
      mode: "listing",
    });
    expect(() => resolveRequest({ ...listing, MOVE: "production", BUILD: "5" })).toThrow(
      "sends the store listing alone",
    );
    const about = [
      { ANDROID_VERSION: "0.1.0" },
      { SOURCE: "337aa8c4197769eafec54dc2a119a949bd1fb5bc" },
      { THINGS_TO_TRY: "Join a computer|Read one long card to its end|Swipe through Home" },
      { REPLACES: "5" },
      { CAPTAIN_CHOICE: "publish" },
    ];
    for (const build of about)
      expect(() => resolveRequest({ ...listing, ...build }), JSON.stringify(build)).toThrow(
        "sends the store listing alone",
      );
    for (const LISTING_RUN of [
      "0",
      "51195514596 ",
      "https://github.com/a/b/actions/runs/51195514596",
    ])
      expect(() => resolveRequest({ ...listing, LISTING_RUN }), LISTING_RUN).toThrow("by its id");
  });
});

// Formal verification, a bounded check: every request below, run on resolveRequest itself. The rule, from the plan
// and docs/android.md: a request resolves only when it is a dispatch on main, and then an upload only on its first
// attempt and without a build number, a move only as one of the six steps (closed, soaking, production, publishable,
// halted, resumed), naming a valid build, with no hand upload, and the store listing only by a capture run's id with
// nothing about a build beside it (INF-23271's plan: the listing goes on a request of its own).
describe("which Android release requests resolve", () => {
  const events = ["workflow_dispatch", "push", "pull_request", "workflow_run"];
  const refs = [
    "refs/heads/main",
    "refs/heads/inf/a-branch",
    "refs/heads/main-copy",
    "refs/tags/v1.0.0",
    "refs/pull/1/merge",
  ];
  const attempts = ["1", "2", "3"];
  const steps = ["closed", "soaking", "production", "publishable", "halted", "resumed"];
  const moves = ["none", ...steps, "beta", ""];
  const builds = ["", "5", "0", "05", "abc", "2100000001"];
  const hands = ["false", "true"];
  const versions = ["0.1.0", ""];
  const listingRuns = ["", "51195514596", "latest"];

  it("resolves exactly the requests the rule allows, across every combination of these inputs", () => {
    let cases = 0;
    for (const event of events)
      for (const ref of refs)
        for (const attempt of attempts)
          for (const move of moves)
            for (const build of builds)
              for (const hand of hands)
                for (const version of versions)
                  for (const listingRun of listingRuns) {
                    cases++;
                    const fromMain = event === "workflow_dispatch" && ref === "refs/heads/main";
                    const validBuild = /^[1-9]\d*$/.test(build) && Number(build) <= 2_100_000_000;
                    const sendsListing = listingRun !== "";
                    const allowed =
                      fromMain &&
                      (sendsListing
                        ? listingRun === "51195514596" &&
                          version === "" &&
                          move === "none" &&
                          build === "" &&
                          hand === "false"
                        : version !== "" &&
                          (move === "none"
                            ? attempt === "1" && build === ""
                            : steps.includes(move) && validBuild && hand === "false"));
                    const env = {
                      ...dispatch,
                      GITHUB_EVENT_NAME: event,
                      GITHUB_REF: ref,
                      GITHUB_RUN_ATTEMPT: attempt,
                      MOVE: move,
                      BUILD: build,
                      HAND_UPLOAD: hand,
                      ANDROID_VERSION: version,
                      LISTING_RUN: listingRun,
                    };
                    const label = JSON.stringify({
                      event,
                      ref,
                      attempt,
                      move,
                      build,
                      hand,
                      version,
                      listingRun,
                    });
                    if (!allowed) {
                      expect(() => resolveRequest(env), label).toThrow();
                      continue;
                    }
                    if (sendsListing) {
                      expect(resolveRequest(env), label).toEqual({
                        version: "",
                        version_code: "",
                        source_commit: dispatch.GITHUB_SHA,
                        mode: "listing",
                      });
                      continue;
                    }
                    const mode = move === "none" ? (hand === "true" ? "hand" : "upload") : move;
                    expect(resolveRequest(env), label).toEqual({
                      version: "0.1.0",
                      version_code: move === "none" ? dispatch.GITHUB_RUN_NUMBER : build,
                      source_commit: dispatch.GITHUB_SHA,
                      mode,
                    });
                  }
    expect(cases).toBe(
      events.length *
        refs.length *
        attempts.length *
        moves.length *
        builds.length *
        hands.length *
        versions.length *
        listingRuns.length,
    );
  });
});

describe("the bundle Play gets", () => {
  // The entries AGP writes into a release bundle, as `unzip -Z1` lists them for this app's bundleRelease.
  const entries = [
    "BUNDLE-METADATA/com.android.tools.build.profiles/baseline.prof",
    "BUNDLE-METADATA/com.android.tools.build.profiles/baseline.profm",
    "BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map",
    "BUNDLE-METADATA/com.android.tools/r8.json",
    "base/manifest/AndroidManifest.xml",
    "base/dex/classes.dex",
    "META-INF/UPLOAD.SF",
    "META-INF/UPLOAD.RSA",
    "META-INF/MANIFEST.MF",
  ];
  const signed = "jar verified.\n";
  const unsigned = "jar is unsigned.\n";

  it("passes a signed bundle with its R8 mapping and Baseline Profile", () => {
    expect(bundleFindings(entries, signed)).toEqual([]);
  });

  it("refuses an unsigned bundle, one without the R8 mapping and one without a Baseline Profile", () => {
    expect(bundleFindings(entries, unsigned)).toEqual([
      "The bundle is not signed with an upload key that jarsigner verifies.",
    ]);
    expect(
      bundleFindings(
        entries.filter((entry) => !entry.endsWith("proguard.map")),
        signed,
      ),
    ).toEqual(["The bundle carries no R8 mapping, which Play needs to read its crash reports."]);
    expect(
      bundleFindings(
        entries.filter((entry) => !entry.endsWith("baseline.prof")),
        signed,
      ),
    ).toEqual(["The bundle carries no Baseline Profile."]);
  });
});

describe("the Play listing under packaging/play-store", () => {
  it("has every catalog language within Play's limits and its pictures at Play's sizes", () => {
    expect(listingFindings("packaging/play-store", { forMove: false })).toEqual([]);
    // Play's locale codes (support.google.com/googleplay/android-developer/answer/9844778): a catalog
    // language missing here fails until the listing gains its folder.
    const playCode: Record<string, string> = {
      en: "en-US",
      ar: "ar",
      cs: "cs-CZ",
      de: "de-DE",
      es: "es-ES",
      fr: "fr-FR",
      ja: "ja-JP",
      ko: "ko-KR",
      pl: "pl-PL",
      "pt-BR": "pt-BR",
      ru: "ru-RU",
      vi: "vi",
      "zh-Hans": "zh-CN",
      "zh-Hant": "zh-TW",
    };
    expect([...LISTING_LOCALES].sort()).toEqual(
      CATALOG_LANGUAGES.filter((tag) => !isPseudoLanguage(tag))
        .map((tag) => playCode[tag] ?? `no Play code for ${tag}`)
        .sort(),
    );
  });

  it("refuses a listing to send when the built-in sample pictures have not been captured", () => {
    const findings = listingFindings("packaging/play-store", { forMove: true });
    expect(findings.filter((line) => line.includes("phone-screenshots"))).toEqual(
      LISTING_LOCALES.map((locale) => `${locale} has 0 phone-screenshots; the listing needs 8.`),
    );
    expect(findings.filter((line) => line.includes("foldable-screenshots"))).toEqual(
      LISTING_LOCALES.map((locale) => `${locale} has 0 foldable-screenshots; the listing needs 3.`),
    );
    expect(findings.filter((line) => line.includes("ten-inch-screenshots"))).toEqual(
      LISTING_LOCALES.map((locale) => `${locale} has 0 ten-inch-screenshots; the listing needs 4.`),
    );
  });

  it("counts characters as people see them and refuses words past Play's limit", () => {
    const root = mkdtempSync(join(tmpdir(), "play-listing-"));
    try {
      cpSync("packaging/play-store", root, { recursive: true });
      // The Play limit is in characters, not bytes. Check each field in each locale at and just over its limit.
      for (const locale of LISTING_LOCALES) {
        for (const [file, limit] of [
          ["title.txt", 30],
          ["short-description.txt", 80],
          ["full-description.txt", 4000],
        ] as const) {
          const path = join(root, "listings", locale, file);
          const original = readFileSync(path);
          const letter = locale === "ja-JP" ? "あ" : "a";
          writeFileSync(path, letter.repeat(limit));
          expect(listingFindings(root, { forMove: false })).toEqual([]);
          writeFileSync(path, letter.repeat(limit + 1));
          expect(listingFindings(root, { forMove: false })).toEqual([
            `${locale}'s ${file} has ${limit + 1} characters; Play takes 1 to ${limit}.`,
          ]);
          writeFileSync(path, original);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

// The approved plan of the new listing: Google features listings whose phone pictures are 9:16 and whose tablet
// pictures are 16:9, its words above them name no price, and each language shows the app working in that language.
describe("the Play listing's pictures", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const copy = () => {
    const root = mkdtempSync(join(tmpdir(), "play-pictures-"));
    roots.push(root);
    cpSync("packaging/play-store", root, { recursive: true });
    return root;
  };
  /** The feature graphic, a real opaque PNG, saying another size in its header. */
  const sized = (root: string, folder: string, width: number, height: number) => {
    const graphics = join(root, "listings", "en-US", "graphics");
    const [feature] = readdirSync(join(graphics, "feature-graphic"));
    const png = readFileSync(join(graphics, "feature-graphic", feature ?? ""));
    png.writeUInt32BE(width, 16);
    png.writeUInt32BE(height, 20);
    mkdirSync(join(graphics, folder), { recursive: true });
    const path = join(graphics, folder, "01-hero.png");
    writeFileSync(path, png);
    return path;
  };

  it("take only the shapes Google features on a phone and on a tablet", () => {
    const root = copy();
    sized(root, "phone-screenshots", 1080, 1920);
    sized(root, "ten-inch-screenshots", 2560, 1440);
    expect(listingFindings(root, { forMove: false })).toEqual([]);
    // The sizes the first listing's pictures had.
    const phone = sized(root, "phone-screenshots", 1080, 2400);
    const tablet = sized(root, "ten-inch-screenshots", 2560, 1600);
    expect(listingFindings(root, { forMove: false })).toEqual([
      `${phone}: 1080 by 2400; use 1080 by 1920 without alpha.`,
      `${tablet}: 2560 by 1600; use 2560 by 1440 without alpha.`,
    ]);
  });

  it("name no price above a screen, and have every line in every language", () => {
    const root = copy();
    const path = join(root, "headlines.json");
    const words = JSON.parse(readFileSync(path, "utf8"));
    words["en-US"].close.headline = "Free and open source.";
    words["ja-JP"].deck.no = "";
    writeFileSync(path, JSON.stringify(words));
    expect(listingFindings(root, { forMove: false })).toEqual([
      "ja-JP's deck picture is missing its No line.",
      'The close picture says "Free"; Play takes no price or promotion in a picture.',
    ]);
  });

  it("show the made-up work and its map in every language of the listing", () => {
    const map = readFileSync("tests/fixtures/app-store/launch/map-data.json", "utf8");
    const states = LISTING_LANGUAGES.map(([, , language]) => {
      const words = LAUNCH_WORDS[language];
      if (!words) return `${language} has no words`;
      return JSON.parse(launchMap(map, words.map)).maps[""].machines[0].states[4];
    });
    // The map's fifth state, one word a language, so a language left in English or missing shows as itself.
    expect(states).toEqual([
      "return asked",
      "طُلب الإرجاع",
      "žádost o vrácení",
      "Rückgabe angefragt",
      "devolución pedida",
      "retour demandé",
      "返品希望",
      "반품 요청됨",
      "prośba o zwrot",
      "devolução pedida",
      "запрошен возврат",
      "yêu cầu trả",
      "已申请退货",
      "已申請退貨",
    ]);
  });
});

describe("the Play pictures the listing check reads", () => {
  type Step = { if?: string; uses?: string; with?: Record<string, string> };
  const { jobs } = loadYamlFile(".github/workflows/android-play-pictures.yml") as {
    jobs: Record<
      string,
      { strategy?: { matrix?: { profile?: string[]; share?: number[] } }; steps?: Step[] }
    >;
  };

  // Run 51188043611: medium_tablet's first capture failed and its rerun passed, and the listing check read the failed
  // attempt's 72 pictures instead of the rerun's 104. download-artifact keeps one archive of each name, the highest
  // id, and GitHub's ids do not follow upload order, so only a capture that passed may keep a name the listing reads.
  it("reads each profile's capture that passed, never a failed attempt's partial pictures", () => {
    const uploads = (jobs.capture?.steps ?? []).filter((step) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    );
    type Leg = { profile: string; share: number };
    const kept = (matrix: Leg, attempt: number, failed: boolean) => {
      const contexts = { matrix, github: { run_attempt: String(attempt) } };
      const status = { success: !failed, failure: failed, always: true, cancelled: false };
      return uploads
        .filter((step) => jobStarts(step.if ?? "true", contexts, status))
        .map((step) => workflowString(step.with?.name ?? "", contexts));
    };
    const pattern =
      jobs.listing?.steps?.find((step) => step.uses?.startsWith("actions/download-artifact@"))?.with
        ?.pattern ?? "";
    const { profile: profiles = [], share: shares = [] } = jobs.capture?.strategy?.matrix ?? {};
    const legs = profiles.flatMap((profile) => shares.map((share) => ({ profile, share })));
    const rerun = legs.find((leg) => leg.profile === "medium_tablet");
    if (!rerun) throw new Error("No job captures the tablet");

    const passed = legs.map((leg) => kept(leg, leg === rerun ? 2 : 1, false));
    expect(passed).toEqual(legs.map(({ profile }) => [expect.stringContaining(profile)]));
    // Two jobs that kept one name would leave the listing with one job's languages alone.
    expect(new Set(passed.flat()).size).toBe(legs.length);
    const run = [...kept(rerun, 1, true), ...passed.flat()];
    expect(run.filter((name) => matchesGlob(name, pattern))).toEqual(passed.flat());
  });
});

// INF-23271's approved plan, the listing request: it sends exactly the reviewed files of the capture run it names, and
// refuses an expired one in plain words.
describe("the capture run a listing request names", () => {
  // GitHub's answers about run 51195514596, a passing capture, and the listing it kept, cut to the fields a caller could
  // judge it by. That run was requested on a task's branch; main here stands for the same run requested on main.
  const run = {
    id: 51195514596,
    path: ".github/workflows/android.yml",
    event: "workflow_dispatch",
    head_branch: "main",
    status: "completed",
    conclusion: "success",
    run_attempt: 1,
    repository: { id: 1464393445 },
    head_repository: { id: 1464393445 },
  };
  const artifact = {
    id: 17606743490,
    name: "play-store-listing",
    expired: false,
    created_at: "2026-12-22T23:36:21Z",
    expires_at: "2027-01-05T23:36:18Z",
  };
  const find = (changes: { run?: object | null; artifacts?: object[] }) => {
    const reads: string[] = [];
    const request = (async (url: string) => {
      reads.push(url.replace("https://api.github.com/repos/infinitary-labs/infinitary-apps", ""));
      if (changes.run === null) return new Response("{}", { status: 404 });
      const body = url.includes("/artifacts?")
        ? { artifacts: changes.artifacts ?? [artifact] }
        : { ...run, ...changes.run };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const env = {
      LISTING_RUN: "51195514596",
      GITHUB_REPOSITORY: "infinitary-labs/infinitary-apps",
      GITHUB_TOKEN: "token",
    };
    return { found: findListing(env, request), reads };
  };

  it("hands on the one listing that run kept", async () => {
    const { found, reads } = find({});
    await expect(found).resolves.toMatchObject({ artifact: "17606743490" });
    expect(reads).toEqual([
      "/actions/runs/51195514596",
      "/actions/runs/51195514596/artifacts?name=play-store-listing&per_page=100",
    ]);
  });

  it("refuses an expired capture and says how to make a new one", async () => {
    await expect(find({ artifacts: [{ ...artifact, expired: true }] }).found).rejects.toThrow(
      "The listing captured in run 51195514596 expired on 2027-01-05; GitHub keeps one for 14 days. Capture the listing again (android.yml from main with parts play-listing), review its pictures, and name that run.",
    );
  });

  it.each([
    [
      "a branch's capture",
      { run: { head_branch: "tmp/check-phone-draw-d608" } },
      "not a listing capture requested from main",
    ],
    [
      "a fork's run from its own main",
      { run: { event: "pull_request", head_repository: { id: 7 } } },
      "not a listing capture requested from main",
    ],
    [
      "another workflow's run",
      { run: { path: ".github/workflows/ci.yml" } },
      "not a listing capture requested from main",
    ],
    ["a failed capture", { run: { conclusion: "failure" } }, "has not passed"],
    [
      "a capture still running",
      { run: { status: "in_progress", conclusion: null } },
      "has not passed",
    ],
    ["a run with no listing", { artifacts: [] }, "keeps no store listing"],
    [
      "a capture that keeps two listings",
      { artifacts: [{ ...artifact, id: 17606743999 }, artifact] },
      "which one was reviewed is unclear",
    ],
    ["a run GitHub lacks", { run: null }, "GitHub has no run 51195514596"],
  ])("refuses %s", async (_what, changes, reason) => {
    const { found } = find(changes);
    await expect(found).rejects.toThrow(reason);
    await expect(found).rejects.toThrow("Capture the listing again");
  });
});

describe("Play's tracks", () => {
  const API = "/androidpublisher/v3/applications/com.getinfinitary.app";
  type Play = ReturnType<typeof standInPlay>;

  // The release script's own caller on the Play handover check's stand-in, recording each request it makes.
  function play(
    internal: object[] = [{ name: "0.1.0", versionCodes: ["7"], status: "completed" }],
  ) {
    const standIn = standInPlay({ internal });
    const requests: string[] = [];
    const call: PlayCall = playCaller("token", (async (url: string, init?: RequestInit) => {
      const { pathname: path, search, searchParams: query } = new URL(url);
      const method = init?.method ?? "GET";
      requests.push(`${method} ${path.replace(API, "")}${search}`);
      const reply = standIn.answer({ method, path, query }, String(init?.body ?? ""));
      const { status, json } = reply ?? { status: 404, json: {} };
      return new Response(status === 204 ? null : JSON.stringify(json), { status });
    }) as typeof fetch);
    return { standIn, call, requests };
  }
  /** An open edit holding one change, as Gradle Play Publisher leaves it for the script; its own calls go unrecorded. */
  function publisherEdit(standIn: Play, path: string, change: object): string {
    const query = new URLSearchParams();
    standIn.answer({ method: "POST", path: `${API}/edits`, query }, "{}");
    const id = standIn.openEdit();
    if (!id) throw new Error("The stand-in Play opened no edit.");
    standIn.answer(
      { method: "PUT", path: `${API}/edits/${id}${path}`, query },
      JSON.stringify(change),
    );
    return id;
  }

  /** A move in an edit of its own, which the step that sends it opens (runStep, scripts/android-release-steps.ts). */
  async function move(
    call: PlayCall,
    mode: "closed" | "production",
    build: string,
    version: string,
  ) {
    const { id } = (await call("POST", "/edits", {})) as { id: string };
    return moveBuild(call, id, mode, build, version);
  }

  it("confirms a build on the internal track and never commits the read's edit", async () => {
    const { call, requests } = play();
    await expect(confirmInternal(call, "7")).resolves.toBe(
      "Play's internal track holds version code 7 (0.1.0), completed.",
    );
    expect(requests).toEqual([
      "POST /edits",
      "GET /edits/handover-1/tracks/internal",
      "DELETE /edits/handover-1",
    ]);
    await expect(confirmInternal(play([]).call, "7")).rejects.toThrow(
      "holds no release with version code 7",
    );
    const draft = play([{ versionCodes: ["7"], status: "draft" }]);
    await expect(confirmInternal(draft.call, "7")).rejects.toThrow("is draft, not completed");
  });

  it("moves an internal build to Play's closed track in one committed edit, and leaves the listing as it is", async () => {
    const { standIn, call, requests } = play();
    await expect(move(call, "closed", "7", "0.1.0")).resolves.toContain(
      "Play committed version code 7 (0.1.0) on its alpha track",
    );
    expect(requests).toEqual([
      "POST /edits",
      "GET /edits/handover-1/tracks/internal",
      "PUT /edits/handover-1/tracks/alpha",
      "POST /edits/handover-1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW",
    ]);
    const release = { name: "0.1.0", versionCodes: ["7"], status: "completed" };
    expect(standIn.committed()).toEqual({
      listings: {},
      tracks: { internal: [release], alpha: [release] },
    });
  });

  it("moves no build the internal track lacks, and deletes the edit it opened", async () => {
    const { standIn, call, requests } = play();
    await expect(move(call, "production", "8", "0.1.0")).rejects.toThrow(
      "only a build testers already had moves",
    );
    expect(requests).toEqual([
      "POST /edits",
      "GET /edits/handover-1/tracks/internal",
      "DELETE /edits/handover-1",
    ]);
    expect(standIn.openEdit()).toBeUndefined();
  });

  // Every Play commit, the upload's, the listing's and a move's, asks Play to refuse while Google reviews earlier
  // changes, instead of Play's default of canceling that review (the Android release's Play commits rule, after the
  // first public release's review was at risk from an internal upload). The one exception, a stopped build's
  // replacement, cancels that review on purpose; tests/android-release-steps.test.ts checks it.
  describe("a commit while Google reviews", () => {
    // Play's HTTP answers through playCaller, each answer in turn, recording each request.
    function playAnswering(...answers: { status: number; body?: unknown }[]) {
      const requests: string[] = [];
      const request = (async (url: string | URL | Request, init?: RequestInit) => {
        requests.push(
          `${init?.method} ${String(url).replace(/^.*\/applications\/com\.getinfinitary\.app/, "")}`,
        );
        const { status, body } = answers.shift() ?? { status: 200 };
        return new Response(status === 204 ? null : JSON.stringify(body ?? {}), { status });
      }) as typeof fetch;
      return { call: playCaller("token", request), requests };
    }
    const inReview =
      "You already have changes in review. Cancel this review or wait for it to complete before you try again.";

    it("stops with the reason and deletes the edit when Google is reviewing, without canceling the review", async () => {
      const { standIn, call, requests } = play();
      standIn.startReview("a production release");
      const edit = publisherEdit(standIn, "/tracks/internal", { releases: [] });
      const refusal = commitEdit(call, edit, "the upload");
      await expect(refusal).rejects.toThrow(
        `Play did not commit the upload, and kept nothing of it. Play answered HTTP 400 to POST /edits/handover-1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW: ${inReview}`,
      );
      await expect(refusal).rejects.toThrow("start a new request once it decides");
      expect(requests).toEqual([
        "POST /edits/handover-1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW",
        "DELETE /edits/handover-1",
      ]);
      expect(standIn.inReview()).toBe("a production release");
    });

    it("keeps the review rule when Play asks for the changes to wait for Send for review", async () => {
      // The refusal Gradle Play Publisher retried on (its CommitResponse.failedToSendForReview).
      const { call, requests } = playAnswering({
        status: 400,
        body: {
          error: {
            code: 400,
            message:
              "Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true.",
          },
        },
      });
      await expect(commitEdit(call, "edit-9", "the listing")).resolves.toBeUndefined();
      expect(requests).toEqual([
        "POST /edits/edit-9:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW",
        "POST /edits/edit-9:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW&changesNotSentForReview=true",
      ]);
    });

    it("stops a move while Google reviews, and keeps nothing of it", async () => {
      const { standIn, call, requests } = play();
      standIn.startReview("a production release");
      const before = structuredClone(standIn.committed());
      await expect(move(call, "production", "7", "0.1.0")).rejects.toThrow(
        "Play did not commit the move of version code 7 to the production track",
      );
      expect(requests.slice(-2)).toEqual([
        "POST /edits/handover-1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW",
        "DELETE /edits/handover-1",
      ]);
      expect(standIn.committed()).toEqual(before);
    });

    // Formal verification, a bounded check: every order of four events, run on the script's own move and commit. The
    // rule, from INF-23271's plan and the ask that a move is never refused because of a listing its own run sent: a
    // request made while Google reviews nothing is committed whole and changes only what it names, the listing or one
    // track; one made during a review is refused, keeps nothing and leaves that review running. A stopped
    // build's replacement is outside this rule: it cancels the review, which tests/android-release-steps.test.ts checks.
    it("commits a request whole or leaves Google's review alone, in every order of uploads, listings, moves and reviews", async () => {
      const events = ["upload", "listing", "closed", "production", "decide", "console"] as const;
      let orders: (typeof events)[number][][] = [[]];
      for (let step = 0; step < 4; step++) {
        orders = orders.flatMap((order) => events.map((event) => [...order, event]));
      }
      const release = (code: number) => [
        { name: "0.1.0", versionCodes: [String(code)], status: "completed" },
      ];
      for (const order of orders) {
        const { standIn, call } = play(release(7));
        // What Play should hold: each accepted request's change and no other's.
        const held = { listings: {} as object, tracks: { internal: release(7) } };
        let build = 7;
        let reviewing: string | undefined;
        for (const [step, event] of order.entries()) {
          const label = `${order.join(", ")}: step ${step + 1}`;
          if (event === "decide") {
            standIn.decide();
            reviewing = undefined;
            continue;
          }
          if (event === "console") {
            reviewing = `a change in Play Console at step ${step + 1}`;
            standIn.startReview(reviewing);
            continue;
          }
          const listing = { title: `Listing ${step + 1}` };
          const uploaded = 8 + step;
          let sent: Promise<unknown>;
          if (event === "upload") {
            const change = { releases: release(uploaded) };
            sent = commitEdit(
              call,
              publisherEdit(standIn, "/tracks/internal", change),
              "the upload",
            );
          } else if (event === "listing") {
            sent = commitEdit(
              call,
              publisherEdit(standIn, "/listings/en-US", listing),
              "the listing",
            );
          } else sent = move(call, event, String(build), "0.1.0");
          if (reviewing) {
            await expect(sent, label).rejects.toThrow("start a new request once it decides");
          } else {
            await sent;
            reviewing = standIn.edits.at(-1);
            if (event === "upload") {
              build = uploaded;
              held.tracks.internal = release(build);
            } else if (event === "listing") held.listings = { "en-US": listing };
            else {
              const track = event === "closed" ? "alpha" : "production";
              held.tracks = { ...held.tracks, [track]: release(build) };
            }
          }
          expect(standIn.committed(), label).toEqual(held);
          expect([standIn.inReview(), standIn.canceled, standIn.openEdit()], label).toEqual([
            reviewing,
            [],
            undefined,
          ]);
        }
      }
    });

    it("reads the edit Gradle Play Publisher left open, and refuses when it left none", () => {
      const folder = mkdtempSync(join(tmpdir(), "play-edit-"));
      try {
        const file = join(folder, "com.getinfinitary.app.txt");
        expect(() => openEdit(file)).toThrow(
          `Gradle Play Publisher left no open edit in ${file}, so nothing was committed`,
        );
        writeFileSync(file, "06461375385463316512\n");
        expect(openEdit(file)).toBe("06461375385463316512");
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    });
  });

  it("asks Google for a token with a signed assertion for the Android Publisher scope", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const credentials = JSON.stringify({
      type: "service_account",
      client_email: "play-release@infinitary.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
      token_uri: "https://oauth2.googleapis.com/token",
    });
    let assertion = "";
    const request = (async (_url: string, init: RequestInit) => {
      assertion = new URLSearchParams(String(init.body)).get("assertion") ?? "";
      return new Response(JSON.stringify({ access_token: "ya29.token", expires_in: 3599 }), {
        status: 200,
      });
    }) as typeof fetch;
    await expect(playToken(credentials, request, () => 1_796_700_000_000)).resolves.toBe(
      "ya29.token",
    );
    const [header = "", claims = "", signature = ""] = assertion.split(".");
    expect(
      verify(
        "RSA-SHA256",
        Buffer.from(`${header}.${claims}`),
        publicKey,
        Buffer.from(signature, "base64url"),
      ),
    ).toBe(true);
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toEqual({
      iss: "play-release@infinitary.iam.gserviceaccount.com",
      scope: "https://www.googleapis.com/auth/androidpublisher",
      aud: "https://oauth2.googleapis.com/token",
      iat: 1_796_700_000,
      exp: 1_796_700_600,
    });
    await expect(playToken("not json", request)).rejects.toThrow(
      "not a service account's JSON key",
    );
  });
});

describe("android-release.yml", () => {
  type Job = {
    environment?: string;
    permissions?: Record<string, string>;
    steps?: { name?: string; run?: string }[];
  };
  const { jobs, "run-name": runName } = loadYamlFile(".github/workflows/android-release.yml") as {
    jobs: Record<string, Job>;
    "run-name": string;
  };

  it("keeps Play's credentials and the upload key in jobs of the main-only android-release environment", () => {
    const holding = Object.entries(jobs)
      .filter(([, job]) => /secrets\./.test(JSON.stringify(job)))
      .map(([id, job]) => [id, job.environment]);
    expect(holding).toEqual([
      ["bundle", "android-release"],
      ["upload", "android-release"],
      ["internal", "android-release"],
      ["move", "android-release"],
      ["step", "android-release"],
      ["listing", "android-release"],
    ]);
  });

  // Re-run failed jobs keeps the resolve job's outputs and never runs it again, so the bundle job must refuse
  // a rerun itself before the upload key exists, and the upload job, which a rerun of a failed launch reruns, before
  // it reads Play's credentials.
  it.each([
    ["bundle", "ANDROID_UPLOAD_KEYSTORE"],
    ["upload", "PLAY_SERVICE_ACCOUNT_JSON"],
  ])("refuses an upload rerun inside the %s job before it reads %s", (id, secret) => {
    const steps = jobs[id]?.steps ?? [];
    const refusal = steps.findIndex((step) => /android-release\.ts resolve\b/.test(step.run ?? ""));
    const reads = steps.findIndex((step) =>
      new RegExp(`secrets\\.${secret}\\b`).test(JSON.stringify(step)),
    );
    expect(refusal).toBeGreaterThanOrEqual(0);
    expect(reads).toBeGreaterThan(refusal);
  });

  // The release launch check runs on the bundle Play gets, and the upload waits for it (docs/android.md, "Releases on
  // Google Play"; the release review of build 15, which died at its start on every phone).
  it("uploads only after the launch check passed on the same kept bundle, in a launch job that holds no secret", () => {
    const shown = (launch: string) =>
      runJobNames("android-release.yml", {
        github: { event_name: "workflow_dispatch", ref: "refs/heads/main" },
        inputs: { version: "0.2.2", move: "none", hand_upload: false },
        needs: {
          resolve: {
            result: "success",
            outputs: {
              mode: "upload",
              version: "0.2.2",
              version_code: "16",
              source_commit: dispatch.GITHUB_SHA,
            },
          },
          lane: { result: "success" },
          bundle: { result: "success" },
          launch: { result: launch },
        },
      });
    const upload = "Requested Play upload · Upload the bundle to Play's internal track";
    expect(shown("success")).toContain(
      "Requested Play upload · Release bundle launch / Requested Play upload · Launch the release bundle (emulator)",
    );
    expect(shown("success")).not.toContain(
      "Requested Play upload · Release bundle launch / Requested Play upload · Build the release bundle (Linux)",
    );
    expect(shown("success")).toContain(upload);
    expect(shown("failure")).not.toContain(upload);

    type Step = { uses?: string; with?: Record<string, string>; run?: string };
    const all = jobs as Record<string, { with?: Record<string, string>; steps?: Step[] }>;
    const kept = all.bundle?.steps?.find((step) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    )?.with?.name;
    const fetched = all.upload?.steps?.find((step) =>
      step.uses?.startsWith("actions/download-artifact@"),
    )?.with;
    expect(kept).toMatch(/^android-bundle-/);
    expect(all.launch?.with?.bundle).toBe(kept);
    expect(fetched?.name).toBe(kept);
    expect(
      all.upload?.steps?.find((step) => /publishReleaseBundle/.test(step.run ?? ""))?.run,
    ).toContain(`--artifact-dir ${fetched?.path?.replace(/^android\//, "")}`);
    expect(JSON.stringify(all.launch)).not.toMatch(/secrets\./);
  });

  // Gradle Play Publisher leaves its edit open, so each job that publishes through it commits right after, once: Play
  // would refuse a second commit while it reviews the first.
  it.each([
    ["upload", "publishReleaseBundle", "commit upload"],
    ["listing", "publishListing", "commit listing"],
  ])(
    "commits the %s job's %s edit in the next step, with Play's credentials",
    (id, task, command) => {
      const steps = (jobs[id]?.steps ?? []) as { run?: string; env?: Record<string, string> }[];
      const publish = steps.findIndex((step) => step.run?.includes(`:app:${task}`));
      const next = steps[publish + 1];
      expect(publish).toBeGreaterThanOrEqual(0);
      expect(next?.run).toBe(`node scripts/android-release.ts ${command}`);
      // A step reads its job's env beneath its own.
      const env = { ...(jobs[id] as { env?: Record<string, string> }).env, ...next?.env };
      expect(env.ANDROID_PUBLISHER_CREDENTIALS).toContain("secrets.PLAY_SERVICE_ACCOUNT_JSON");
      expect(
        steps.filter((step) => /android-release\.ts (commit|move)\b/.test(step.run ?? "")),
      ).toEqual([next]);
    },
  );

  // INF-23271's approved plan: a failed picture capture can no longer stop an app update, and a listing request
  // touches no track.
  it("moves a build without the capture or the listing, and sends the listing with neither", () => {
    const shown = (mode: string, inputs: Record<string, unknown>) =>
      runJobNames("android-release.yml", {
        github: { event_name: "workflow_dispatch", ref: "refs/heads/main" },
        inputs: {
          version: "",
          move: "none",
          build: "",
          hand_upload: false,
          listing_run: "",
          ...inputs,
        },
        needs: {
          resolve: { result: "success", outputs: { mode } },
          lane: { result: "skipped" },
          bundle: { result: "skipped" },
          launch: { result: "skipped" },
          upload: { result: "skipped" },
          internal: { result: "skipped" },
        },
      });
    for (const mode of ["closed", "production"])
      expect(shown(mode, { version: "0.3.0", move: mode, build: "20" })).toEqual([
        "Requested Play move · Check source and request",
        "Requested Play move · Move the build",
      ]);
    expect(shown("listing", { listing_run: "51195514596" })).toEqual([
      "Requested Play listing · Check source and request",
      "Requested Play listing · Publish the store listing",
    ]);
  });

  // GitHub starts nothing from a file whose run name does not parse, so a slip there stops uploads and moves too.
  it.each([
    [{ version: "0.3.0" }, "Infinitary for Android 0.3.0 — internal track"],
    [
      { version: "0.3.0", hand_upload: true },
      "Infinitary for Android 0.3.0 — build for a hand upload",
    ],
    [
      { version: "0.3.0", move: "closed", build: "20" },
      "Infinitary for Android 0.3.0 — move build 20 to closed",
    ],
    [
      { listing_run: "51195514596" },
      "Infinitary for Android — store listing from capture run 51195514596",
    ],
  ])("names the run of %j by what it sends", (inputs, name) => {
    expect(
      workflowString(runName, {
        inputs: {
          version: "",
          move: "none",
          build: "",
          hand_upload: false,
          listing_run: "",
          ...inputs,
        },
      }),
    ).toBe(name);
  });

  it("lets only the tag job's token write", () => {
    const writing = Object.entries(jobs)
      .filter(([, job]) => job.permissions?.contents === "write")
      .map(([id]) => id);
    expect(writing).toEqual(["tag"]);
  });
});
