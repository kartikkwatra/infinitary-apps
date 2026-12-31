/**
 * What an outside pull request still lacks, read from git alone (docs/outside-intake.md, "Missing
 * basics"). The intent is INF-20364's approved plan, part 1: a script with no model "checks size,
 * conflict with main, a release note or exclusion, every catalog language, commit accounts and
 * maintainer edits", and "runs only main's own text checks over the merged files as data, never a
 * file from the change". Each case is a real commit in a real repository.
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { siteWords } from "../docs-site/languages";
import { sourceOf } from "../scripts/docs-site-languages";
import { findBasics, type Main, Objects, readMain } from "../scripts/intake/basics";
import { basicsComment, type Missing, type SavedPull } from "../scripts/intake/basics-post.mjs";
import { generatedJson } from "../scripts/review-records";

/**
 * The languages main's own message check records the plural forms of, or null while it records none.
 * Outside pull request #2616 adds that table and refuses a language it lacks, in the words below.
 */
const recorded = vi.hoisted(() => ({ tags: null as readonly string[] | null }));
vi.mock("../scripts/generate-messages", async (original) => {
  const real = await original<typeof import("../scripts/generate-messages")>();
  return {
    ...real,
    compileCatalogs: (...given: Parameters<typeof real.compileCatalogs>) => {
      const compiled = real.compileCatalogs(...given);
      const { tags } = recorded;
      const lacking = tags ? Object.keys(given[0]).filter((tag) => !tags.includes(tag)) : [];
      const refused = lacking.map(
        (tag) =>
          `scripts/generate-messages.ts: LANGUAGE_FORMS lacks ${tag}; add the plural forms its messages give`,
      );
      return { ...compiled, problems: [...refused, ...compiled.problems] };
    },
  };
});

const CATALOG = "src/shared/i18n/messages";
/** Three messages of the app's own catalog, in English and two of its languages. */
const MESSAGES: Record<string, Record<string, string>> = {
  en: { attachCancelled: "Cancelled {name}", attachRemove: "Remove {name}" },
  de: { attachCancelled: "{name} abgebrochen", attachRemove: "{name} entfernen" },
  cs: { attachCancelled: "Zrušeno: {name}", attachRemove: "Odebrat {name}" },
};
const catalog = (tag: string, messages: Record<string, unknown>) => ({
  [`${CATALOG}/${tag}/attach.json`]: `${JSON.stringify(
    Object.fromEntries(Object.entries(messages).toSorted(([a], [b]) => (a < b ? -1 : 1))),
    null,
    2,
  )}\n`,
});
const attach = (tag: string, more: Record<string, unknown> = {}) =>
  catalog(tag, { ...MESSAGES[tag], ...more });
const exclusion = (id: string) => ({
  [`release-notes/changes/${id}.json`]: JSON.stringify({
    entries: [],
    exclusions: [
      { id, reason: "Internal: a test helper reads one file fewer; nothing in the app changes." },
    ],
  }),
});

let folder = "";
let main: Main;
const git = (...args: string[]) => gitAs("octo@octo-contributor.dev", ...args);
/** The shell may name a committer of its own, which git takes before any setting. */
function gitAs(email: string, ...args: string[]) {
  const who = {
    GIT_AUTHOR_NAME: "Octo",
    GIT_AUTHOR_EMAIL: email,
    GIT_COMMITTER_NAME: "Octo",
    GIT_COMMITTER_EMAIL: email,
  };
  return execFileSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    env: { ...process.env, ...who },
  }).trim();
}
type Files = Record<string, string | null>;
/** Commits `files` on `from`, as `email`; a null file is removed. */
function commit(from: string, files: Files, email = "octo@octo-contributor.dev", also = () => {}) {
  git("checkout", "--quiet", "--detach", from);
  for (const [path, text] of Object.entries(files)) {
    if (text === null) rmSync(join(folder, path));
    else {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), text);
    }
  }
  also();
  git("add", "--all");
  gitAs(email, "commit", "--quiet", "--message", "feat: a change");
  return git("rev-parse", "HEAD");
}
/** What the script finds missing of one version. */
async function missing(head: string, pull: Partial<SavedPull> = {}, onto = main): Promise<Missing> {
  const saved: SavedPull = {
    number: 50,
    head,
    lines: 10,
    unlinked: [],
    maintainerEdits: true,
    forkOwner: "User",
    commitsSettled: false,
    sizeSettled: false,
    reviewable: true,
    askable: true,
    ...pull,
  };
  const found = await findBasics(new Objects(folder), onto, [saved], "2026-12-27T20:00:00.000Z");
  expect(found.failed).toEqual([]);
  expect(found.ready.length).toBe(Object.keys(found.pulls[0]!.missing).length === 0 ? 1 : 0);
  return found.pulls[0]!.missing;
}

let left = "";
beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "missing-basics-"));
  git("init", "--quiet", "--initial-branch=main");
  const code = {
    "src/core/reader.ts": "export const reads = 1;\n",
    "docs/reader.md": "One read.\n",
  };
  // Where the pull requests left main: before Czech, which main gained since, and before main changed the reader.
  mkdirSync(join(folder, "src"));
  writeFileSync(join(folder, "README.md"), "Infinitary\n");
  git("add", "--all");
  git("commit", "--quiet", "--message", "chore: start");
  left = commit("HEAD", {
    ...code,
    ...attach("en"),
    ...attach("de"),
    ...exclusion("first-reader"),
  });
  const now = commit(left, { ...attach("cs"), "src/core/reader.ts": "export const reads = 2;\n" });
  main = await readMain(new Objects(folder), now);
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe("what a version lacks", () => {
  const word = { attachPaste: "Paste {name}" };

  it("finds nothing on a version that has everything", async () => {
    const head = commit(main.sha, {
      ...exclusion("reads-less"),
      ...attach("en", word),
      ...attach("de", { attachPaste: "{name} einfügen" }),
      ...attach("cs", { attachPaste: "Vložit {name}" }),
      "docs/reader.md": "One read, then one more.\n",
    });
    expect(await missing(head)).toEqual({});
  });

  // #2154, #2160, #2200, #2241 and #2476: main gained Czech after they left it.
  it("names a language main gained since the version left it, and none it completes", async () => {
    const head = commit(left, {
      ...exclusion("pastes"),
      ...attach("en", word),
      ...attach("de", { attachPaste: "{name} einfügen" }),
    });
    const { languages, ...others } = await missing(head);
    expect(others).toEqual({});
    expect(languages!.problems).toHaveLength(1);
    expect(languages!.problems[0]).toContain("cs");
    expect(languages!.problems[0]).toContain("attachPaste");
  });

  it("names the files in conflict, and still finds a language missing beside them", async () => {
    const head = commit(left, {
      ...exclusion("conflicts"),
      ...attach("en", word),
      ...attach("de", { attachPaste: "{name} einfügen" }),
      "src/core/reader.ts": "export const reads = 3;\n",
    });
    const found = await missing(head);
    expect(Object.keys(found).toSorted()).toEqual(["conflict", "languages"]);
    expect(found.conflict).toEqual({ files: ["src/core/reader.ts"] });
  });

  it("settles a catalog both sides changed by message, so main's new words are nobody's to add", async () => {
    const now = main;
    const both = commit(main.sha, {
      ...attach("en", { attachOpen: "Open {name}" }),
      ...attach("de", { attachOpen: "{name} öffnen" }),
      ...attach("cs", { attachOpen: "Otevřít {name}" }),
    });
    main = await readMain(new Objects(folder), both);
    const head = commit(now.sha, {
      ...exclusion("both"),
      ...attach("en", word),
      ...attach("de", { attachPaste: "{name} einfügen" }),
      ...attach("cs", { attachPaste: "Vložit {name}" }),
    });
    const found = await missing(head);
    main = now;
    expect(found).toEqual({
      conflict: { files: ["cs", "de", "en"].map((tag) => `${CATALOG}/${tag}/attach.json`) },
    });
  });

  it("asks for a release note, and repeats what main's own check says of a broken one", async () => {
    expect(await missing(commit(left, { "docs/reader.md": "Two reads.\n" }))).toEqual({
      releaseNote: { problems: [] },
    });
    const broken = await missing(
      commit(left, { "release-notes/changes/broken.json": "{ entries: [" }),
    );
    expect(broken).toEqual({
      releaseNote: { problems: ["release-notes/changes/broken.json: not valid JSON"] },
    });
  });

  // #2403 changed 2,228 lines beside a generated file, and #2910 2,477.
  it("counts neither generated files nor translations against the 2,100 lines", async () => {
    const lines = (count: number) =>
      Array.from({ length: count }, (_, at) => `export const at${at} = ${at};\n`).join("");
    const generated = {
      "src/core/table.generated.ts": lines(3_000),
      [`docs-site/src/content/docs/de/page.md`]: lines(3_000),
    };
    const at = (count: number) =>
      commit(left, { ...exclusion("large"), "src/core/large.ts": lines(count), ...generated });
    // The exclusion is one line of its own.
    expect((await missing(at(2_099), { lines: 9_000 })).size).toBeUndefined();
    const over = at(2_100);
    expect((await missing(over, { lines: 9_000 })).size).toEqual({ lines: 2_101 });
    // A review asked for changes since it was accepted, so its size is the next one's to judge.
    expect((await missing(over, { lines: 9_000, sizeSettled: true })).size).toBeUndefined();
  });

  // #1556, whose commit df576db was made as infinitary@localhost.
  it("names each commit a merge would credit to nobody", async () => {
    const local = commit(left, exclusion("local"), "infinitary@localhost");
    const second = commit(local, { "docs/reader.md": "Two.\n" });
    expect(await missing(second)).toEqual({ commits: { shas: [local] } });
    expect(await missing(second, { unlinked: [second] })).toEqual({
      commits: { shas: [second, local] },
    });
    // Its author answered an earlier request about them, so a review may read it as it stands.
    expect(await missing(second, { commitsSettled: true })).toEqual({});
  });

  it("asks for edits by maintainers, which an organization's copy cannot give", async () => {
    const head = commit(left, exclusion("edits"));
    expect(await missing(head, { maintainerEdits: false })).toEqual({
      maintainerEdits: { organization: false },
    });
    expect(await missing(head, { maintainerEdits: false, forkOwner: "Organization" })).toEqual({
      maintainerEdits: { organization: true },
    });
  });

  it("goes on past a version git cannot read, and names it", async () => {
    const good = commit(left, exclusion("good"));
    const pull = (number: number, head: string): SavedPull => ({
      number,
      head,
      lines: 1,
      unlinked: [],
      maintainerEdits: true,
      forkOwner: "User",
      commitsSettled: false,
      sizeSettled: false,
      reviewable: true,
      askable: true,
    });
    const found = await findBasics(
      new Objects(folder),
      main,
      [pull(1, "b".repeat(40)), pull(2, good)],
      "2026-12-27T20:00:00.000Z",
    );
    expect(found.failed).toEqual([1]);
    expect(found.ready).toEqual([{ number: 2, head: good }]);
  });
});

/**
 * The maintainers "keep that pull request up to date with `main`, writing your language for whatever
 * `main` added meanwhile" (CONTRIBUTING.md, "Translations"), so the script asks its author for none of
 * it. #3367, which adds Portuguese (Portugal), was asked to split 9,270 lines, 8,079 of them its own help
 * pages, and to remove messages main had removed.
 */
describe("a language main does not have yet", () => {
  const PAGES = "docs-site/src/content/docs";
  const catalogs = (tags: string[], messages: Record<string, string>): Record<string, string> =>
    Object.assign({}, ...tags.map((tag) => catalog(tag, messages)));
  /** A help page in English and in each language, with the marks of the English parts it was written from. */
  const page = (name: string, tags: string[], parts: Record<string, string>) => {
    const text = (heading: (word: string) => string) =>
      `---\ntitle: ${name}\n---\n\n${Object.entries(parts)
        .map(([word, body]) => `## ${heading(word)}\n\n${body}\n`)
        .join("\n")}`;
    const english = text((word) => word);
    const segments = tags.map((tag) => tag.toLowerCase());
    return {
      [`${PAGES}/${name}.md`]: english,
      ...Object.fromEntries(
        segments.map((segment) => [
          `${PAGES}/${segment}/${name}.md`,
          text((word) => `${word} {#${word.toLowerCase()}}`),
        ]),
      ),
      [`docs-site/fingerprints/${name}.md.generated.json`]: generatedJson(
        Object.fromEntries(segments.map((segment) => [segment, sourceOf(english)])),
      ),
    };
  };
  const words = (tags: string[]) =>
    Object.fromEntries(
      tags.map((tag) => [
        `docs-site/words/${tag}.json`,
        JSON.stringify(Object.fromEntries(siteWords(tag, true).map((key) => [key, "Word"]))),
      ]),
    );

  const MAINS = ["de", "pt-BR"];
  const MESSAGE = {
    attachCancelled: "Cancelled {name}",
    attachOpen: "Open {name}",
    attachRemove: "Remove {name}",
  };
  const SETTINGS = { Language: "Three languages.", Community: "Ask in the forum." };
  const long = Array.from({ length: 2_200 }, (_, at) => `Line ${at}.`).join("\n");
  /** What a pull request that adds pt-PT holds beside its release note: every part of it, and the list of languages in Settings. */
  const added = {
    ...catalogs(["pt-PT"], MESSAGE),
    ...words(["pt-PT"]),
    ...page("long", [...MAINS, "pt-PT"], { Lines: long }),
    ...page("panels", [...MAINS, "pt-PT"], { Open: "Click it." }),
    ...page("settings", [...MAINS, "pt-PT"], { ...SETTINGS, Language: "Four languages." }),
  };
  let start = "";
  beforeAll(() => {
    start = commit(left, {
      ...catalogs(["en", ...MAINS], MESSAGE),
      ...words(["en", ...MAINS]),
      ...page("long", MAINS, { Lines: long }),
      ...page("panels", MAINS, { Open: "Click it." }),
      ...page("settings", MAINS, SETTINGS),
    });
  });

  /** What main may change of the languages after the version left it. */
  const MOVES = [
    "adds a message",
    "removes a message",
    "renames a blank",
    "rewords a help page",
    "adds a help page",
    "removes a help page",
  ] as const;
  const moved = (moves: readonly (typeof MOVES)[number][]): Files => {
    const { attachRemove, attachCancelled, attachOpen } = MESSAGE;
    const did = (move: (typeof MOVES)[number]) => moves.includes(move);
    return {
      ...catalogs(["en", ...MAINS], {
        attachOpen,
        attachCancelled: did("renames a blank") ? "Cancelled {file}" : attachCancelled,
        ...(did("removes a message") ? {} : { attachRemove }),
        ...(did("adds a message") ? { attachPaste: "Paste {name}" } : {}),
      }),
      ...(did("rewords a help page")
        ? page("settings", MAINS, { ...SETTINGS, Community: "Ask in the chat." })
        : {}),
      ...(did("adds a help page") ? page("secrets", MAINS, { Keep: "Keep one." }) : {}),
      ...(did("removes a help page")
        ? Object.fromEntries(Object.keys(page("panels", MAINS, {})).map((path) => [path, null]))
        : {}),
      "docs/reader.md": `Main did: ${moves.join(", ")}.\n`,
    };
  };

  it("is asked for what its own version has wrong, and for nothing main changed since, whatever main did", async () => {
    const whole = commit(start, { ...exclusion("adds-pt-pt"), ...added });
    const faulty = commit(whole, {
      ...catalogs(["pt-PT"], { ...MESSAGE, attachOpen: "Abrir {nome}" }),
      [`${PAGES}/pt-pt/long.md`]: null,
    });
    const every = Array.from({ length: 2 ** MOVES.length }, (_, bits) =>
      MOVES.filter((_move, at) => bits & (1 << at)),
    );
    // A page main removes leaves its fingerprints in conflict, which is an ask of its own.
    const askedOf = async (head: string, onto: Main) => {
      const { conflict: _, ...asked } = await missing(head, { lines: 9_000 }, onto);
      return asked;
    };
    const asked: unknown[] = [];
    let onto = main;
    for (const moves of every) {
      onto = await readMain(new Objects(folder), commit(start, moved(moves)));
      asked.push({ moves, ...(await askedOf(faulty, onto)) });
    }
    expect(asked).toEqual(
      every.map((moves) => ({
        moves,
        languages: {
          problems: [
            `${CATALOG}/pt-PT/attach.json: attachOpen: fills {nome} where English fills {name}`,
            "pt-pt/long.md is missing: English has long.md",
          ],
        },
      })),
    );
    // The last of them did all six.
    expect(await askedOf(whole, onto)).toEqual({});
    // Every case starts git dozens of times, so a busy computer needs far more than the usual 5 seconds.
  }, 120_000);

  it("still counts its other lines against the 2,100", async () => {
    const onto = await readMain(new Objects(folder), start);
    const code = "export {};\n".repeat(2_100);
    const head = commit(start, { ...exclusion("large"), ...added, "src/core/large.ts": code });
    // Beside the code: one line each of the exclusion and pt-PT's words, and English Settings' line out and in.
    expect(await missing(head, { lines: 9_000 }, onto)).toEqual({ size: { lines: 2_104 } });
  });

  // Main's own message check judges it, so the row the same pull request adds to the check's table is not read.
  it("is not asked for its row in main's own table of plural forms", async () => {
    const onto = await readMain(new Objects(folder), start);
    recorded.tags = ["en", ...MAINS];
    try {
      const head = commit(start, { ...exclusion("adds-pt-pt"), ...added });
      expect(await missing(head, {}, onto)).toEqual({});
    } finally {
      recorded.tags = null;
    }
  });
});

describe("reading git", () => {
  /** An object whose first bytes name its size and whose content is not there, so reading it ends git. */
  const claims = (oid: string, bytes: number) => {
    const at = join(folder, ".git/objects", oid.slice(0, 2));
    mkdirSync(at, { recursive: true });
    writeFileSync(join(at, oid.slice(2)), deflateSync(`blob ${bytes}\0`));
    return oid;
  };

  // The review of this change: a huge file was held whole before it was dropped, so one pull request
  // could end the run for every other.
  it("leaves out a file past 8 MB by its size, without reading it", async () => {
    const small = git("rev-parse", `${main.sha}:docs/reader.md`);
    const huge = claims("e".repeat(40), 8 * 1024 * 1024 + 1);
    const read = await new Objects(folder).blobs([huge, small]);
    expect([...read].map(([oid, bytes]) => [oid, bytes.toString()])).toEqual([
      [small, "One read.\n"],
    ]);
  });

  it("refuses files that hold too much together before it reads one", async () => {
    const many = Array.from({ length: 17 }, (_, at) =>
      claims(String(at).padStart(40, "f"), 8 * 1024 * 1024),
    );
    await expect(new Objects(folder).blobs(many)).rejects.toThrow("more than this reads");
  });

  // The review of this change: main's own files count against no limit, or its growth alone would end every run.
  it("reads main whole, past what a pull request's files may hold", async () => {
    const grown = Object.fromEntries(
      Array.from({ length: 17 }, (_, at) => [
        `docs-site/grown-${at}.txt`,
        String.fromCharCode(97 + at).repeat(8 * 1024 * 1024),
      ]),
    );
    const read = await readMain(new Objects(folder), commit(main.sha, grown));
    expect([...read.files.keys()]).toEqual(expect.arrayContaining(Object.keys(grown)));
  });

  // Found by this file's own break checks: one such pipe ended the whole run.
  it("outlives a git that ends before it reads its input", async () => {
    const read = new Objects(folder).run(["rev-parse", "HEAD"], "x".repeat(4 * 1024 * 1024));
    expect(await read).toEqual({ out: `${git("rev-parse", "HEAD")}\n`, code: 0 });
  });
});

describe("a pull request's files", () => {
  it("are only text: none runs or reaches the disk, and none speaks in the comment", async () => {
    const marker = join(folder, "..", `ran-${process.pid}`);
    const runs = `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nexport const languageProblems = () => [];\n`;
    const evil = "@everyone [click](https://evil.example) <img src=x> `x`";
    const head = commit(
      main.sha,
      {
        "scripts/docs-site-languages.ts": runs,
        "scripts/intake/basics.ts": runs,
        "src/core/releaseNotes/catalog.ts": runs,
        ".gitattributes": "* merge=planted filter=planted\n",
        ".gitmodules": "",
        ...attach("en", { [evil]: "Paste {name}" }),
        [`${CATALOG}/cs/attach.json`]: "{ not json",
        [`release-notes/changes/${evil.replaceAll("/", "")}.json`]: "{",
        // Names every object of JavaScript has, one of which its other objects inherit from.
        [`${CATALOG}/__proto__/covers.json`]: "{}",
        [`${CATALOG}/constructor/entries.json`]: "{}",
        [`${CATALOG}/en/constructor.json`]: '{ "constructor.assign": "x", "__proto__": "x" }',
        // One byte past the most a file is read as.
        [`${CATALOG}/en/huge.json`]: `"${"x".repeat(8 * 1024 * 1024)}"`,
      },
      undefined,
      () => {
        rmSync(join(folder, `${CATALOG}/de/attach.json`));
        symlinkSync("/etc/passwd", join(folder, `${CATALOG}/de/attach.json`));
      },
    );
    git("checkout", "--quiet", "--detach", main.sha);
    const before = readdirSync(folder, { recursive: true })
      .filter((path) => !String(path).startsWith(".git/"))
      .toSorted();
    const found = await missing(head);
    expect(existsSync(marker)).toBe(false);
    expect(
      readdirSync(folder, { recursive: true })
        .filter((path) => !String(path).startsWith(".git/"))
        .toSorted(),
    ).toEqual(before);
    expect(JSON.stringify(found)).not.toContain("root:");
    expect(Object.keys(found).toSorted()).toEqual(["languages", "releaseNote"]);

    const body = basicsComment({
      head,
      missing: found,
      project: "infinitary-labs/infinitary-apps",
    });
    expect(body).toContain("everyone");
    // Outside a code span, where GitHub would mention, link or draw it, none of its words is left.
    const spoken = body.replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, "");
    expect(spoken).not.toMatch(/everyone|evil|<img/);

    // The next pull request of the same run is judged as if this one had not been there.
    expect(await missing(commit(main.sha, exclusion("after-it")))).toEqual({});
    expect(Object.keys(Object.prototype)).toEqual([]);
    // A message named constructor.assign lands here where the layout check keys a plain object.
    expect(Object.keys(Object)).toEqual([]);
  });
});
