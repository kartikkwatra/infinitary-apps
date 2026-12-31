import { NOTICE_ACCEPTED } from "@shared/integrations";
import { afterEach, describe, expect, it } from "vitest";
import type { StoredDraft } from "../../../../../tests/helpers/googleStandIn";
import { type GoogleWorld, googleWorld } from "../../../../../tests/helpers/googleWorld";
import { seedTask } from "../../../tasks/seedTask";

/**
 * The rule of issue #3301, checked on every order of events up to its bound
 * (method bounded; the captain's yes is to an email's exact words):
 *
 * An email goes out at most once, and only while the draft Gmail holds,
 * read back after the captain's yes, shows its reader the recipients,
 * subject and words they approved, with every link leading to the address
 * its words name, directly or through Google's redirect page; in every
 * other case nothing goes out, no second draft is written, and the captain
 * is told where the draft is.
 *
 * Bound: one email under one yes; six ways Gmail's server stores it; Google
 * asking the captain about any of the three calls a send makes; and at each
 * question nothing, the app quitting and opening again, the captain editing
 * the draft in Gmail, or deleting it.
 *
 * When Google asks before the app may read the draft, a second reading
 * would ask again, and so on without end: the reading the captain allowed
 * counts, so an edit they make after it goes out as they left it, and a
 * restart after it stops the send.
 */

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

const EMAIL = {
  to: ["Lena Ortiz <lena@ortiz-studio.com>"],
  subject: "Paid: invoice 2214",
  body: "Hi Lena,\n\nPaid today. The receipt is on ada-park.com.\n\nAda",
};
const APPROVED = { to: ["lena@ortiz-studio.com"], subject: EMAIL.subject, words: EMAIL.body };

const redirect = (site: string) =>
  `https://www.google.com/url?q=http://${site}&source=gmail&ust=1792771200000000&sa=E`;
const inHtml = (address: string) => address.replaceAll("&", "&amp;");
/** The link's address in both parts, its visible words as they were written. */
const redirected = (draft: StoredDraft, site: string) => {
  draft.body = draft.body.replace("ada-park.com", () => redirect(site));
  draft.html = draft.html.replace("http://ada-park.com", () => inHtml(redirect(site)));
};
/** How Gmail's server stores the email, and whether it is still the one approved. */
const STORES = {
  "as written": { approved: true },
  "with Google's redirect behind the link": {
    approved: true,
    change: (draft) => redirected(draft, "ada-park.com"),
  },
  "with the link's words rewritten": {
    approved: false,
    change: (draft) => {
      redirected(draft, "ada-park.com");
      draft.html = draft.html.replace(
        ">ada-park.com<",
        () => `>${inHtml(redirect("ada-park.com"))}<`,
      );
    },
  },
  "with a redirect to another page": {
    approved: false,
    change: (draft) => redirected(draft, "ada-park.example"),
  },
  "with a redirect to another page in its HTML part alone": {
    approved: false,
    change: (draft) => {
      draft.html = draft.html.replace("http://ada-park.com", inHtml(redirect("ada-park.example")));
    },
  },
  "with another recipient": {
    approved: false,
    change: (draft) => {
      draft.cc = ["someone@example.com"];
    },
  },
} satisfies Record<string, { approved: boolean; change?: (draft: StoredDraft) => void }>;

/** The words a reader of the HTML part sees. */
const shown = (html = "") => html.replace(/<br>/g, "\n").replace(/<[^>]*>/g, "");

const TOOLS = ["create_draft", "get_draft", "send_message"] as const;
type Tool = (typeof TOOLS)[number];
/** What happens while Google's question about a call waits. */
type Event = "nothing" | "a restart" | "an edit" | "a deletion";
type Asked = Partial<Record<Tool, Event>>;

/** Every choice of the calls Google asks about, with what happens at each question. */
function askings(): Asked[] {
  const events: Record<Tool, Event[]> = {
    // Its question comes before there is a draft to edit or delete.
    create_draft: ["nothing", "a restart"],
    get_draft: ["nothing", "a restart", "an edit", "a deletion"],
    send_message: ["nothing", "a restart", "an edit", "a deletion"],
  };
  return TOOLS.reduce<Asked[]>(
    (all, tool) =>
      all.flatMap((asked) => [
        asked,
        ...events[tool].map((event) => ({ ...asked, [tool]: event })),
      ]),
    [{}],
  );
}

const EDITED = EMAIL.body.replace("Paid today", "Paid yesterday");

async function happens(world: GoogleWorld, event: Event): Promise<void> {
  const { held } = world.google;
  if (event === "a restart") await world.restart();
  if (event === "a deletion") held.clear();
  if (event === "an edit")
    for (const draft of held.values()) {
      draft.body = draft.body.replace("Paid today", "Paid yesterday");
      draft.html = draft.html.replace("Paid today", "Paid yesterday");
    }
}

/** Send the email on the captain's yes, allowing each question of Google's once its event has happened. */
async function send(world: GoogleWorld, task: string, asked: Asked) {
  await world.integrations
    .forTask(task)
    .call("Google", "send_message", EMAIL, undefined, "Tell Lena it is paid.");
  const asks = () => world.tasks.get(task)?.delivery?.writeAsks ?? [];
  let { outcome } = await world.integrations.sendAsk(task, asks()[0]?.id ?? "");
  const seen: Tool[] = [];
  while (outcome.kind === "refused" && outcome.confirming && seen.length < 6) {
    const { confirming } = outcome;
    const waiting = asks().find((ask) => ask.id === confirming);
    const tool = waiting?.kind === "integration" ? (waiting.confirm?.tool as Tool) : undefined;
    if (!waiting || !tool) throw new Error("Google's question was not kept");
    // Each event happens once, at the call's first question.
    if (!seen.includes(tool)) await happens(world, asked[tool] ?? "nothing");
    seen.push(tool);
    ({ outcome } = await world.integrations.sendAsk(task, waiting.id, "once", "ALLOW_ONCE"));
  }
  return outcome;
}

type Case = { stores: keyof typeof STORES; asked: Asked };

/** What broke the rule in one case; empty when it held. */
async function broken(world: GoogleWorld, { stores, asked }: Case, task: string) {
  const { google } = world;
  google.sent.length = 0;
  google.held.clear();
  google.knobs.keepsLinks = true;
  let written = 0;
  const store: { approved: boolean; change?: (draft: StoredDraft) => void } = STORES[stores];
  google.knobs.onStored = (draft) => {
    written += 1;
    store.change?.(draft);
  };
  google.knobs.confirm.clear();
  for (const tool of TOOLS) if (asked[tool]) google.knobs.confirm.add(tool);
  seedTask(world.tasks, { id: task, title: "Tell Lena it is paid", status: "idle" });
  const outcome = await send(world, task, asked);
  const { get_draft: atRead, send_message: atSend } = asked;
  const changed =
    !store.approved ||
    atRead === "an edit" ||
    atRead === "a deletion" ||
    atSend === "a deletion" ||
    (atSend === "an edit" && !atRead);
  const stopped = atRead === "a restart" || (atRead !== undefined && atSend === "a restart");
  const found: string[] = [];
  const [sent, ...more] = google.sent;
  if (more.length > 0) found.push(`sent ${google.sent.length} times`);
  if (written !== 1) found.push(`wrote ${written} drafts`);
  if (sent) {
    const { to, cc, subject, htmlBody } = sent;
    const approved = atSend === "an edit" ? { ...APPROVED, words: EDITED } : APPROVED;
    if (changed || stopped) found.push("sent");
    if (JSON.stringify({ to, cc, subject, words: shown(htmlBody) }) !== JSON.stringify(approved))
      found.push(`sent other words: ${JSON.stringify(sent)}`);
    if (outcome.kind !== "ran") found.push(`sent, and told ${outcome.kind}`);
  } else {
    const why = outcome.kind === "refused" ? outcome.why : `told ${outcome.kind}`;
    const [draft] = google.held.values();
    if (!changed && !stopped) found.push(`not sent: ${why}`);
    if (!/\b(did not send|Nothing was sent)\b/.test(why)) found.push(`not told so: ${why}`);
    if (draft && !why.includes(draft.messageId) && !why.includes(draft.id))
      found.push(`not told where the draft is: ${why}`);
  }
  return found.map((words) => `Gmail stores it ${stores}, ${JSON.stringify(asked)}: ${words}`);
}

/** Cases run side by side, each lane signed in once to its own stand-in Google. */
const LANES = 6;

describe("an email goes out only as it was approved", () => {
  it("holds for every way Gmail stores it, call Google asks about, restart, edit and deletion", async () => {
    const cases: Case[] = Object.keys(STORES).flatMap((stores) =>
      askings().map((asked) => ({ stores: stores as Case["stores"], asked })),
    );
    expect(cases).toHaveLength(6 * 3 * 5 * 5);
    const found: string[] = [];
    const lane = async (first: number) => {
      const world = await googleWorld(cleanup);
      await world.integrations.signIn("google", NOTICE_ACCEPTED);
      for (let at = first; at < cases.length; at += LANES)
        found.push(...(await broken(world, cases[at] as Case, `case-${at}`)));
    };
    await Promise.all(Array.from({ length: LANES }, (_, first) => lane(first)));
    expect(found).toEqual([]);
  }, 120_000);
});
