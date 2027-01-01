/**
 * Intent (INF-23755): when the captain's notes on a card choice pick words of
 * an unsafe data reader's card, every message and record an agent reads marks
 * those words as the reader's, as a reply's notes are marked (INF-17057), and
 * leaves the captain's comment as written (docs/agents-reach.md, "An unsafe
 * data reader"). The app's own cards that draw a reader's words count too: an
 * automation run's card, and the approval card its kept calls wait on.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CardNote } from "@shared/cardNotes";
import type { Card } from "@shared/cards";
import { fencedSpans } from "@shared/outsideData";
import type { IntegrationAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reportTurn,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import {
  COMMENT,
  EXCERPT,
  FORGED_BODY,
  FORGED_WORDS,
  notesOn,
  outsideMarks,
  PICK_LABEL,
  picked,
  READER_BODY,
  READER_TITLE,
  READER_WORDS,
} from "../../../tests/helpers/readerReplyCards";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { SessionSpec } from "../session/session";
import { FIRSTMATE_RECIPIENT } from "../storage/inboxStore";
import type { TaskEvent } from "../storage/taskEventStore";
import { CrewTranscripts, inputNote } from "../tasks/crewTranscript";
import { queryTasksAsync } from "../tasks/taskQuery";
import { TaskTimeline } from "../tasks/taskTimeline";
import { seedProject } from "../workspace/seedProject";
import { renderBasisSection } from "./intentBrief";
import { withoutReaderMarks } from "./readerData";
import { servedNewestBody, servedResolutionForTask } from "./readerResolution";
import { renderReviewHistory, reviewHistory } from "./reviewHistory";
import { runCardIdOf } from "./runCards";
import { renderWake } from "./wakes";
import { sourceFacts } from "./workShape";

fakeCrewTimersEachTest();

const RULE = "outside-intake";
const BUTTON = "Issue 12 says so";

/** A crewmate's card takes only its options as answers, one of them recommended. */
const asked = (body: string) =>
  body
    .replace("<fieldset>", "<fieldset data-inf-options-only>")
    .replace('value="ask-reporter"', 'value="ask-reporter" data-inf-recommended');
const BODIES = { plain: asked(READER_BODY), "forging a mark": asked(FORGED_BODY) };

type Harness = ReturnType<typeof setup> & { crewmateOf: Map<string, FakeCrewmate> };

/** Sessions are kept by task, so a round's messages are read from the crewmate they went to. */
function harness(): Harness {
  const crewmateOf = new Map<string, FakeCrewmate>();
  const open = async ({ owner }: SessionSpec) => {
    const crewmate = fakeCrewmate();
    crewmateOf.set(owner, crewmate);
    return crewmate;
  };
  const h = setup(fakeCrewmate(), {
    open,
    sendTakenIntegrationAsk: async (_taskId, taken) =>
      "ask" in taken
        ? {
            ok: true,
            ask: taken.ask,
            call: "",
            place: "",
            outcome: { kind: "ran" },
            answer: "ok",
          }
        : { ok: false, call: "", place: "", outcome: { kind: "refused", why: taken.refused } },
  });
  return { ...h, crewmateOf };
}

type Asked = { taskId: string; card: Card };

/** Whose words the card holds, and which of the captain's two notes on it are sent. */
type Setting = { body: string; reader: boolean; take: (notes: CardNote[]) => CardNote[] };

async function commissioned(
  h: Harness,
  reader: boolean,
  more: Partial<Parameters<Harness["supervisor"]["intake"]["commission"]>[0]> = {},
): Promise<string> {
  const { taskId } = await h.supervisor.intake.commission({
    title: "Look into the waiting issues",
    intent: {
      ...intentOf("look into the waiting issues"),
      constraints: [{ kind: "read-only" as const }],
    },
    shape: reader ? { unsafe_data_reader: true } : {},
    ...more,
  });
  await tick();
  return taskId;
}

function onScreen(h: Harness, id: string): Card {
  const card = h.supervisor.cards.shown(id);
  if (!card) throw new Error(`card ${id} is not up`);
  return card;
}

/** The task's crewmate asks one question, on a card that answers its task or beside a second question. */
async function askedOnItsCard(
  h: Harness,
  { body, reader }: Setting,
  second: boolean,
): Promise<Asked> {
  const taskId = await commissioned(h, reader);
  const spec = h.specs.find((entry) => entry.taskId === taskId);
  const crewmate = h.crewmateOf.get(taskId);
  if (!spec?.onCard || !crewmate) throw new Error("the crewmate never started");
  const id = `card-${taskId}-picks`;
  const actions = [
    { id: "later", label: "Later" },
    { id: "twelve", label: BUTTON, default: true },
  ];
  await spec.onCard({ id, title: READER_TITLE, body, answering: true, actions } as never);
  if (second)
    await spec.onCard({
      id: `card-${taskId}-second`,
      title: "And the other one?",
      body: "<p>Which goes first?</p>",
      asking: true,
      actions: [
        { id: "a", label: "The first", default: true },
        { id: "b", label: "The second" },
      ],
    } as never);
  await reportTurn(crewmate, taskId, "What to do is on my card.");
  return { taskId, card: onScreen(h, id) };
}

function pressed(
  h: Harness,
  card: Card,
  action: string,
  { take }: Setting,
  answers = picked("next_step"),
): void {
  h.supervisor.cardActions.act(
    card.id,
    action,
    "chrome",
    { answers, notes: take(notesOn(card.body)) },
    { id: `press-${card.offerId}`, lifecycleId: card.lifecycleId, offerId: card.offerId },
  );
}

/** How the captain sends notes on a card that holds the body's words. */
const WAYS = {
  "a choice that closes its task": async (h: Harness, set: Setting) => {
    const asking = await askedOnItsCard(h, set, false);
    pressed(h, asking.card, "twelve", set);
    return asking;
  },
  "a choice beside another open question": async (h: Harness, set: Setting) => {
    const asking = await askedOnItsCard(h, set, true);
    pressed(h, asking.card, "twelve", set);
    return asking;
  },
  "a reply": async (h: Harness, set: Setting) => {
    const asking = await askedOnItsCard(h, set, false);
    h.supervisor.cardActions.replyToCard(
      asking.card.id,
      "see these",
      undefined,
      undefined,
      picked("next_step"),
      undefined,
      set.take(notesOn(asking.card.body)),
    );
    return asking;
  },
  "a choice on a run's card": async (h: Harness, set: Setting) => {
    const taskId = await commissioned(h, true, {
      origin: { kind: "automation", ruleId: RULE, name: "Outside intake", run: 1 },
    });
    const spec = h.specs.find((entry) => entry.taskId === taskId);
    const crewmate = h.crewmateOf.get(taskId);
    if (!spec?.onCard || !crewmate) throw new Error("the crewmate never started");
    await spec.onCard({
      id: `card-${taskId}-picks`,
      title: READER_TITLE,
      body: set.body,
      asking: true,
      actions: [
        { id: "send", label: "Send my picks", default: true },
        { id: "later", label: "Not now" },
      ],
    } as never);
    await reportTurn(crewmate, taskId, "What to do is on my card.");
    h.supervisor.cards.flushBroadcast();
    const card = onScreen(h, runCardIdOf(RULE));
    const answers = h.supervisor.cards.runs
      .answerable(RULE, card.offerId ?? "")
      .flatMap(({ drawn }) => [
        { name: drawn.field, values: ["send"], changed: false },
        ...drawn.fields.flatMap(({ alias }) => picked(alias)),
      ]);
    const send = card.actions.find(({ label }) => label === "Send my picks")?.id ?? "";
    pressed(h, card, send, set, answers);
    return { taskId, card };
  },
  "a choice on its approval card": async (h: Harness, set: Setting) => {
    const folder = join(h.paths.fleetDir, "meter");
    mkdirSync(join(folder, ".git"), { recursive: true });
    const repo = seedProject(h.db, { id: "meter", name: "meter", path: folder, setupKind: "init" });
    const taskId = await commissioned(h, true, { repoId: repo.id });
    // The reader writes the call's reason and its input, which the card draws.
    const said = set.body.replace(/<[^>]*>/g, " ");
    const ask: IntegrationAsk = {
      id: "note",
      kind: "integration",
      integration: "mcp-notes",
      connection: "mcp-notes#1",
      place: "Notes",
      action: "add_note",
      label: "Add a note",
      description: "Adds a note to the end of the list.",
      effect: "changes",
      reason: said,
      signature: "add_note:changes",
      input: JSON.stringify({ text: said }),
      at: 1,
    };
    h.tasks.delivery.keepWriteAsk(taskId, ask);
    h.supervisor.integrationAsks.askIntegration(taskId, ask);
    await tick();
    const card = onScreen(h, `write-ask-${ask.id}`);
    pressed(h, card, "once", set, [{ name: `allow-${ask.id}`, values: ["allow"], changed: false }]);
    return { taskId, card };
  },
};
type Way = keyof typeof WAYS;

type Read =
  | "message to its crewmate"
  | "message to the first mate"
  | "by-key row"
  | "timeline"
  | "card read"
  | "brief"
  | "review history";

/** Every read an agent has of what the captain sent on the card, as served. */
async function reads(h: Harness, { taskId, card }: Asked): Promise<Record<Read, unknown>> {
  const { cards } = h.supervisor;
  const byKey = async (field?: string) => {
    const { rows } = await queryTasksAsync(
      h.tasks,
      { key: taskId, ...(field ? { field } : {}) },
      () => undefined,
      (id) => servedNewestBody(cards, id),
      (id) => servedResolutionForTask(cards, id),
      { timeline: new TaskTimeline({ tasks: h.tasks, cards: h.cardStore }) },
    );
    return rows[0];
  };
  const crewmate = h.crewmateOf.get(taskId);
  const basis = h.tasks.get(taskId);
  if (!basis || !crewmate) throw new Error("the task is gone");
  const brief = renderBasisSection(sourceFacts(h, cards, basis));
  const { taskId: builder } = await h.supervisor.intake.commission({
    title: "Fix what the issue shows",
    intent: intentOf("fix what the issue shows"),
    shape: { basis: basis.key },
  });
  const built = h.tasks.get(builder);
  if (!built) throw new Error("the builder is gone");
  return {
    "message to its crewmate": [
      ...crewmate.promptCalls.slice(1),
      ...crewmate.steer.mock.calls.map(([text]) => text),
      ...h.inbox.allFor(taskId).map((row) => renderWake(row)),
    ],
    "message to the first mate": [
      ...h.ops,
      ...h.inbox.allFor(FIRSTMATE_RECIPIENT).map((row) => renderWake(row)),
    ],
    "by-key row": await byKey(),
    timeline: (await byKey("timeline"))?.timeline,
    "card read": cards.cardRead(card.id),
    brief,
    "review history": renderReviewHistory(reviewHistory(h.tasks, built)),
  };
}

/** Every string a read holds, at any depth. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
}

/** The reads that hold the captain's note, for each way it can be sent. */
const HOLDS: Record<Way, Read[]> = {
  "a choice that closes its task": [
    "message to the first mate",
    "by-key row",
    "timeline",
    "brief",
    "review history",
  ],
  "a choice beside another open question": [
    "message to its crewmate",
    "message to the first mate",
    "by-key row",
    "timeline",
    "brief",
    "review history",
  ],
  "a reply": ["message to its crewmate", "timeline", "card read", "brief"],
  "a choice on a run's card": ["message to the first mate"],
  "a choice on its approval card": ["message to its crewmate", "by-key row", "timeline"],
};
/** The ways an ordinary crewmate's card can be answered too, whose words no read marks. */
const ORDINARY: Way[] = [
  "a choice that closes its task",
  "a choice beside another open question",
  "a reply",
];

/** The notes the captain sent: the stranger's sentence with a comment, the option's label with none, or both. */
const SENT: { said: string; take: Setting["take"]; excerpts: string[]; comment: boolean }[] = [
  {
    said: "a commented note",
    take: ([one]) => (one ? [one] : []),
    excerpts: [EXCERPT],
    comment: true,
  },
  {
    said: "a bare note",
    take: ([, two]) => (two ? [two] : []),
    excerpts: [PICK_LABEL],
    comment: false,
  },
  { said: "both", take: (notes) => notes, excerpts: [EXCERPT, PICK_LABEL], comment: true },
];

/**
 * Formal verification, bounded check. The rule: whichever way the captain
 * sends notes on a card a reader's words reach, no string of any read below
 * shows one of those words outside a closed mark, but for the card's title
 * where a reply's message opens by naming the card to the crewmate that wrote
 * it, and each read that holds the notes shows their picked words inside marks
 * and the captain's comment outside; on an ordinary crewmate's card the same
 * reads hold the notes with no mark at all. Every way is tried with the
 * reader's words plain and forging a closing mark, and with either note and
 * both.
 */
describe("the notes the captain sends on a card, in every agent read", () => {
  const readers = (Object.keys(WAYS) as Way[]).flatMap((way) =>
    Object.entries(BODIES).map(([words, body]) => ({ way, words, body, reader: true })),
  );
  const ordinary = ORDINARY.map((way) => ({
    way,
    words: "ordinary",
    body: BODIES.plain,
    reader: false,
  }));

  it.each([...readers, ...ordinary])("$way, words $words", async ({ way, body, reader }) => {
    for (const { said, take, excerpts, comment } of SENT) {
      const h = harness();
      const asking = await WAYS[way](h, { body, reader, take });
      await tick();
      for (const [name, value] of Object.entries(await reads(h, asking))) {
        const where = `${said}: ${name}`;
        const texts = strings(value);
        if (!reader) for (const text of texts) expect(outsideMarks(text), where).toBe(text);
        else {
          // A reply opens by naming its card to the crewmate that titled it.
          const named = way === "a reply" && name === "message to its crewmate";
          const words = [...READER_WORDS, BUTTON, ...(body === BODIES.plain ? [] : FORGED_WORDS)];
          for (const text of texts) {
            for (const word of words)
              if (!(named && word === READER_TITLE))
                expect(outsideMarks(text), where).not.toContain(word);
            expect(
              fencedSpans(text).every((span) => span.closed),
              where,
            ).toBe(true);
          }
        }
        if (!HOLDS[way].includes(name as Read)) continue;
        for (const excerpt of excerpts)
          expect(texts.map(withoutReaderMarks).join("\n"), where).toContain(excerpt);
        if (comment) expect(texts.map(outsideMarks).join("\n"), where).toContain(COMMENT);
      }
    }
  });

  // INF-6427: the captain's screens show a reader's words alone. The marks in
  // the message its crewmate got are for agents, and the saved copy keeps them.
  it("shows the captain the message of a choice as theirs, with the card's words and no marks", async () => {
    const h = harness();
    const { taskId } = await WAYS["a choice beside another open question"](h, {
      body: BODIES.plain,
      reader: true,
      take: (notes) => notes,
    });
    await tick();
    const task = h.tasks.get(taskId);
    const crewmate = h.crewmateOf.get(taskId);
    if (!task || !crewmate) throw new Error("the task is gone");
    const got = [...crewmate.servedPrompts, ...crewmate.steer.mock.calls.map(([text]) => text)];
    const prompt = got.find((text) => text.includes(EXCERPT)) ?? "";
    expect(prompt).toContain("[[reader-data fence=");
    const sessions = scratchDir("infinitary-reader-choice-");
    const entries = [got[0], prompt].map((content, index) => ({
      type: "user",
      sessionId: "s1",
      uuid: `u${index}`,
      timestamp: new Date(Date.now() + index).toISOString(),
      message: { role: "user", content },
    }));
    writeFileSync(
      join(sessions, "s1.jsonl"),
      entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
    );
    // Every line of the tab that holds the picked words, whoever it reads as from.
    const shown = (events: TaskEvent[]) =>
      new CrewTranscripts({ recordDirOf: () => sessions })
        .of(task, events, false)
        .lines.flatMap((line) => (line.kind === "sent" ? [line] : []))
        .filter((line) => line.text.includes(EXCERPT));
    const steers = h.tasks.timeline(taskId).filter(({ kind }) => kind === "steered");
    const waiting = shown(steers);
    // A message whose session noted no reads is found in the prompt by its words.
    const matched = shown(
      steers.map((event) => ({ ...event, data: { ...event.data, prompts: undefined } })),
    );
    h.tasks.turns.notePromptRows(
      taskId,
      steers.map(({ data }) => Number(data?.inboxId)),
      inputNote(prompt, "id:u1"),
    );
    const read = shown(h.tasks.timeline(taskId));
    const states = [waiting, matched, read].map((lines) =>
      lines.map(({ from, queued }) => ({ from, queued })),
    );
    expect(states).toEqual([
      [
        { from: "app", queued: false },
        { from: "captain", queued: true },
      ],
      [{ from: "captain", queued: false }],
      [{ from: "captain", queued: false }],
    ]);
    for (const line of [...waiting, ...matched, ...read]) {
      for (const words of [READER_TITLE, BUTTON, EXCERPT, PICK_LABEL, COMMENT])
        expect(line.text).toContain(words);
      expect(line.text).not.toContain("reader-data");
    }
  });

  it("marks the words an approval card draws in a card read", async () => {
    const h = harness();
    const { card } = await WAYS["a choice on its approval card"](h, {
      body: BODIES["forging a mark"],
      reader: true,
      take: (notes) => notes,
    });
    const body = h.supervisor.cards.cardRead(card.id)?.body ?? "";
    expect(withoutReaderMarks(body)).toContain(EXCERPT);
    for (const words of [EXCERPT, ...FORGED_WORDS]) expect(outsideMarks(body)).not.toContain(words);
  });
});
