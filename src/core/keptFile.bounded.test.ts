import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, win32 } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { scratchDir } from "../../tests/helpers/scratchDirs";
import { initAttachmentsDir } from "./attachments";
import { findKeptFiles, keptCopy } from "./keptFile";
import { initOverflowDir, type MessageFile } from "./overflow";
import { LOCAL_MACHINE_ID } from "./session/session";

// Intent: issue #3663 and docs/task-capture.md, "Pictures stay with the task".
// Two rules, each checked over every case it names, on real files:
// 1. A record opens only this home's own copy of what its message held, or nothing.
// 2. Of several records of one text or file, one that can be read is used whenever there is one.

const HELD = "the text the message held";
const OTHER = "something the message never held";
const sha256 = createHash("sha256").update(HELD).digest("hex");

let home: { overflow: string; attachments: string; elsewhere: string };
beforeEach(() => {
  const root = scratchDir("kept-file-");
  home = {
    overflow: join(root, "overflow"),
    attachments: join(root, "attachments"),
    elsewhere: join(root, "elsewhere"),
  };
  for (const dir of Object.values(home)) mkdirSync(dir);
  initOverflowDir(home.overflow);
  initAttachmentsDir(home.attachments);
});

const NAMES = {
  text: ["pasted-text-1a2b3c4d.txt"],
  file: ["7c0e5a52-1111-4222-8333-944445555666", "file-1-1a2b3c4d.pdf"],
} as const;
type Kind = keyof typeof NAMES;
const KINDS: Kind[] = ["text", "file"];

const record = (kind: Kind, path: string): MessageFile => ({
  kind,
  name: "notes",
  path,
  bytes: HELD.length,
  sha256,
});
const own = (kind: Kind) =>
  join(kind === "text" ? home.overflow : home.attachments, ...NAMES[kind]);
function put(path: string, words: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, words);
}

/** How a record can name its copy: from this home, another Mac or Linux home, or a Windows one. */
const PATHS: Record<string, (kind: Kind) => string> = {
  "this home's": own,
  "another home's": (kind) => join(home.elsewhere, ...NAMES[kind]),
  "a Windows home's": (kind) => win32.join("C:\\Users\\sam\\AppData\\infinitary", ...NAMES[kind]),
  "one that climbs out": (kind) =>
    kind === "text" ? `${home.overflow}/..` : `${home.attachments}/../${NAMES.file[1]}`,
  "one with no name": () => "",
  "one that ends in a folder": (kind) => `${own(kind)}/`,
};

/** What stands where this home would keep the copy; only the first is the copy. */
const PLACES: Record<string, (kind: Kind) => void> = {
  "the copy": (kind) => put(own(kind), HELD),
  nothing: () => {},
  "other bytes": (kind) => put(own(kind), OTHER),
  "a folder": (kind) => mkdirSync(own(kind), { recursive: true }),
  "a link to the same bytes": (kind) => {
    put(join(home.elsewhere, "linked"), HELD);
    mkdirSync(dirname(own(kind)), { recursive: true });
    symlinkSync(join(home.elsewhere, "linked"), own(kind));
  },
  "a linked folder": (kind) => {
    put(join(home.elsewhere, "message", NAMES.file[1]), HELD);
    symlinkSync(join(home.elsewhere, "message"), dirname(own(kind)));
  },
};

/** Whether the path the record names holds the same bytes outside this home's folders. */
const OUTSIDE = [false, true];

for (const kind of KINDS)
  for (const [from, pathOf] of Object.entries(PATHS))
    for (const [place, stand] of Object.entries(PLACES))
      for (const outside of OUTSIDE) {
        // A text's copy lies in the overflow folder itself, so no message folder can be a link.
        if (kind === "text" && place === "a linked folder") continue;
        it(`opens only its own copy: a ${kind} named by ${from} path, ${place} here${outside ? ", the same bytes elsewhere" : ""}`, async () => {
          stand(kind);
          if (outside) put(join(home.elsewhere, ...NAMES[kind]), HELD);
          const named = ["this home's", "another home's", "a Windows home's"].includes(from);
          expect(await keptCopy(record(kind, pathOf(kind)))).toBe(
            named && place === "the copy" ? own(kind) : undefined,
          );
        });
      }

it("never opens a file that stays on its computer", async () => {
  const path = join(home.elsewhere, "video.mov");
  put(path, HELD);
  expect(
    await keptCopy({
      ...record("file", path),
      kind: "reference",
      computer: "home",
      computerId: LOCAL_MACHINE_ID,
    }),
  ).toBeUndefined();
});

// Every list of one to four records of one digest, each readable, gone, changed or a reference.
it("uses a record whose copy can be read whenever there is one, whatever the order", async () => {
  const STATES = ["readable", "gone", "changed", "reference"] as const;
  type State = (typeof STATES)[number];
  const lists = (length: number): State[][] =>
    length === 0
      ? [[]]
      : lists(length - 1).flatMap((list) => STATES.map((state) => [...list, state]));
  let cases = 0;
  for (const states of [1, 2, 3, 4].flatMap(lists)) {
    cases++;
    const at = states.join(", ");
    const folder = mkdtempSync(join(home.overflow, "case-"));
    initOverflowDir(folder);
    const records = states.map((state, index): MessageFile => {
      const path = join(folder, `pasted-text-${index}.txt`);
      if (state === "readable") put(path, HELD);
      if (state === "changed") put(path, OTHER);
      return state === "reference"
        ? { ...record("text", path), kind: "reference", computer: "home" }
        : record("text", path);
    });
    const [found, ...more] = await findKeptFiles(records);
    expect(more, at).toEqual([]);
    const stood = states[records.indexOf(found?.file as MessageFile)];
    if (states.includes("readable")) {
      expect(stood, at).toBe("readable");
      expect(found?.path, at).toBe(found?.file.path);
    } else {
      expect(found?.path, at).toBeUndefined();
      if (states.includes("reference")) expect(stood, at).toBe("reference");
    }
  }
  expect(cases).toBe(4 + 16 + 64 + 256);
});

it("keeps each different text once, in the order first met", async () => {
  const other = createHash("sha256").update(OTHER).digest("hex");
  const path = own("text");
  put(path, HELD);
  const [first, second] = [record("text", path), { ...record("text", path), sha256: other }];
  const found = await findKeptFiles([second, first, second]);
  expect(found.map(({ file }) => file.sha256)).toEqual([other, sha256]);
});
