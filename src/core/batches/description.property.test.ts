import { describe, expect, it } from "vitest";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import { freeSpentMemory } from "../../../tests/helpers/spentMemory";
import { presentationBodyLimit, presentationCommentLimit } from "../forge";
import { type BatchLimits, batchDescription, batchOfOneDescription } from "./description";

// Intent: a bug being fixed, in the words of its task: "A change whose story alone passes the
// host's description limit can never leave its batch stuck: its batch of one opens, and in a
// batch of several Activity says plainly why the story cannot be carried." GitHub refuses a
// description or a comment past its limit on every pass, so these rules hold for every batch:
// 1. Whatever its changes' stories, a batch never sends a description or a comment longer than
//    its host keeps.
// 2. Each change's story is carried whole exactly once, in the description or the app's
//    comments, or its change is named as not carried; no story is ever cut.
// 3. A story is named too long only when it alone could not be carried: one longer than the
//    host keeps in a description always is, and one that fits in the host's smaller limit with
//    room for the batch's own words never is.
// Each case is a seeded batch of generated stories, given to the real description functions.

const SEED = 0x4775;
const CASES = 400;

/** What each host keeps (`presentationBodyLimit`, `presentationCommentLimit`); comment 0 is a host the app writes no comments on. */
const HOSTS: { name: string; limits: BatchLimits }[] = [
  ...["github.com", "gitlab.com", "bitbucket.org"].map((host) => ({
    name: host,
    limits: {
      description: presentationBodyLimit(host),
      comment: presentationCommentLimit(host),
    },
  })),
  {
    name: "bitbucket.org without comments",
    limits: { description: presentationBodyLimit("bitbucket.org"), comment: 0 },
  },
];

/** The lengths, in characters, of the stories in this project's own recent batch pull requests. */
const STORY_LENGTHS = [
  2121, 2685, 2705, 2764, 3015, 3184, 3325, 3623, 3824, 3838, 4412, 4736, 5109,
];

const TITLES = [
  "fix(parser): read dates with a time zone",
  "feat(export): add a CSV export",
  "fix(chart): keep the legend inside the chart",
  "perf(cache): keep the last report in memory",
  "docs(forge): say what a batch's description holds",
  "fix(meter): read *dial_2* as it <shows>",
];

/** A line of a story's checks, with a character outside the basic plane, which hosts count once. */
const CHECK_LINE = "- The meter's dial reads 12.5 V as it shows 🔋, and its test passed.\n";

const length = (text: string) => Array.from(text).length;

/** A story's text of exactly `size` characters, opened and closed by marks no other story carries. */
function storyText(index: number, size: number): string {
  const open = `<!-- story ${index} -->\n## Why\n`;
  const close = `\n<!-- end ${index} -->`;
  const room = Math.max(0, size - length(open) - length(close));
  const body = Array.from(CHECK_LINE.repeat(Math.ceil(room / length(CHECK_LINE)) + 1))
    .slice(0, room)
    .join("");
  return `${open}${body}${close}`;
}

/** A story's length, from the shapes real stories take out to past every host's limit. */
function storyLength(next: () => number, limits: BatchLimits): number {
  const roll = next();
  const smaller = limits.comment
    ? Math.min(limits.description, limits.comment)
    : limits.description;
  if (roll < 0.5) return pickFrom(next, STORY_LENGTHS);
  if (roll < 0.65) return 5_000 + Math.floor(next() * 25_000);
  if (roll < 0.85) return smaller - 400 + Math.floor(next() * 800);
  return limits.description + 1 + Math.floor(next() * limits.description * 0.3);
}

function occurrences(text: string, part: string): number {
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length))
    count += 1;
  return count;
}

type Case = {
  host: (typeof HOSTS)[number];
  titles: string[];
  stories: (string | undefined)[];
  projectText: string;
  notes: string[];
  fix: string | undefined;
};

function generate(next: () => number): Case {
  const host = pickFrom(next, HOSTS);
  const count = 1 + Math.floor(next() * 7);
  const titles = Array.from({ length: count }, () => pickFrom(next, TITLES));
  const stories = titles.map((_title, index) =>
    next() < 0.1 ? undefined : storyText(index, storyLength(next, host.limits)),
  );
  // A story keeps at most 12,000 characters of words around it (`changePresentationDraftSchema`).
  const projectText = next() < 0.5 ? "" : "Closes #412. ".repeat(Math.floor(next() * 923));
  const notes =
    next() < 0.3
      ? [
          '"fix(chart): keep the legend inside the chart" (`ui/CardHost.generated.js`) clashed with the batch only in files this project marks generated.',
        ]
      : [];
  const fix = count > 1 && next() < 0.2 ? titles.at(-1) : undefined;
  return { host, titles, stories, projectText, notes, fix };
}

/** The words a batch writes besides its stories, at most: its list, notes, sentences and headings. */
const batchWords = (at: Case) =>
  2_000 + at.titles.reduce((sum, title) => sum + 2 * length(title), 0) + length(at.projectText);

type Shaped = { sent: string[]; reading: string; tooLong: number[]; unplaced: number[] };

function shape(at: Case): Shaped {
  if (at.stories.length === 1) {
    const story = at.stories[0];
    const { body, tooLong } = batchOfOneDescription(
      story === undefined ? undefined : { region: story, projectText: at.projectText },
      at.notes,
      at.host.limits.description,
    );
    return { sent: [body], reading: body, tooLong: tooLong ? [0] : [], unplaced: [] };
  }
  const { body, comments, unplaced, tooLong } = batchDescription(
    at.titles.map((title, index) => ({ title, region: at.stories[index] })),
    at.host.limits,
    at.fix,
    at.notes,
  );
  return {
    sent: [body, ...comments],
    reading: [body, ...comments].join("\n\u0000\n"),
    tooLong,
    unplaced,
  };
}

function check(at: Case): void {
  const { limits } = at.host;
  const shaped = shape(at);
  const [description, ...comments] = shaped.sent;
  // Rule 1.
  expect(length(description as string)).toBeLessThanOrEqual(limits.description);
  for (const comment of comments) expect(length(comment)).toBeLessThanOrEqual(limits.comment);
  for (const [index, story] of at.stories.entries()) {
    if (story === undefined) continue;
    const named = shaped.tooLong.includes(index) || shaped.unplaced.includes(index);
    // Rule 2.
    expect(occurrences(shaped.reading, story)).toBe(named ? 0 : 1);
    if (!named) expect(shaped.reading).toContain(`<!-- end ${index} -->`);
    // Rule 3.
    const smaller = limits.comment
      ? Math.min(limits.description, limits.comment)
      : limits.description;
    if (length(story) > limits.description) expect(shaped.tooLong).toContain(index);
    if (length(story) + batchWords(at) <= smaller) expect(shaped.tooLong).not.toContain(index);
  }
}

describe("formal verification: a batch's stories within its host's limits", () => {
  it(`holds the three rules for ${CASES} seeded batches`, async () => {
    const next = seededRandom(SEED);
    for (let tried = 0; tried < CASES; tried += 1) {
      const at = generate(next);
      try {
        check(at);
      } catch (caught) {
        const lengths = at.stories.map((story) => (story === undefined ? null : length(story)));
        throw new Error(
          `Case ${tried} (seed ${SEED}) on ${at.host.name}: stories ${JSON.stringify(lengths)}, words around ${length(at.projectText)}: ${caught instanceof Error ? caught.message : caught}`,
        );
      }
      await freeSpentMemory();
    }
  }, 50_000);
});
