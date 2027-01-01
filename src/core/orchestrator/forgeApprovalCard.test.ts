import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runbookManifestSchema } from "@shared/runbooks";
import {
  type BuildRowAsk,
  buildRowAlwaysOf,
  buildRowChoiceOf,
  type ForgeWriteAsk,
} from "@shared/writeAsk";
import { ElementType, parseDocument } from "htmlparser2";
import { describe, expect, it } from "vitest";
import { offerRow, readReaderOffers } from "../runbooks/readerOffers";
import { readerApprovalCard } from "./forgeApprovalCard";

// Intent: INF-6426's approved plan, piece A. A Build row on the reader's
// approval card shows its title, the issue as a link, Reproduce first or Plan
// first, and its goal and why whole, with one choice the click reads. INF-7350,
// the captain: "our intake round card should default all new tasks to 'start
// now' not 'file it for later'", so the choice comes picked on Start now, and a
// row the click carries no reading of answers Start now too.
// INF-8889's approved plan, part 2 (runbook-offers): the row's label, choices,
// their help and From now on are the Outside work items runbook's words.

/** The built-in Outside work items runbook's declared offers, as the app reads them. */
const RUNBOOK = join(__dirname, "../../../resources/runbooks/outside-work-items");
const OFFERS = readReaderOffers(
  RUNBOOK,
  runbookManifestSchema.parse(JSON.parse(readFileSync(join(RUNBOOK, "runbook.json"), "utf8"))),
);
function offerOf(id: string, row: { goal: string; why: string }) {
  const definition = OFFERS.find((offer) => offer.declaration.id === id);
  if (!definition) throw new Error(`The runbook declares no offer ${id}.`);
  return offerRow(definition, row);
}

const BUILD: BuildRowAsk = {
  id: "wa0123456789ab",
  kind: "build",
  place: "GitHub",
  issue: 7,
  issueUrl: "https://github.com/octo/meter/issues/7",
  title: "Meter shows a negative reading after midnight",
  goal: "The meter's daily reading never goes below zero when the day rolls over.",
  why: "The reporter sees -3 kWh on the first reading after midnight & the graph dips.",
  at: 1000,
};
BUILD.offer = offerOf("reproduce", BUILD);
const IDEA: BuildRowAsk = {
  ...BUILD,
  id: "wa0123456789cd",
  title: "Show the reading in watts",
  offer: offerOf("plan", BUILD),
};
const WRITE: ForgeWriteAsk = {
  id: "wa9999999999ab",
  kind: "github",
  host: "github.com",
  via: "project",
  place: "GitHub",
  method: "POST",
  path: "/repos/octo/meter/issues/7/comments",
  body: '{"body":"Thanks, we can reproduce this."}',
  at: 900,
};

type Node = {
  type: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: Node[];
};

function all(root: Node | undefined, test: (node: Node) => boolean): Node[] {
  const found: Node[] = [];
  const walk = (node: Node) => {
    if (node.type === ElementType.Tag && test(node)) found.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  if (root) walk(root);
  return found;
}
const parse = (html: string) => parseDocument(html) as unknown as Node;
const hasClass = (name: string) => (node: Node) =>
  (node.attribs?.class ?? "").split(" ").includes(name);
function textOf(node: Node | undefined): string {
  if (!node) return "";
  if (node.type === ElementType.Text) return node.data ?? "";
  return (node.children ?? []).map(textOf).join("");
}

describe("the reader's approval card with an offer row", () => {
  it("draws the row whole with its choice set to Start now, outside the ticked writes", () => {
    const card = readerApprovalCard([WRITE, BUILD], { id: "reader", title: "Triage the issues" });
    const doc = parse(card.body ?? "");
    const [row] = all(doc, (node) => node.attribs?.["data-inf-build-row"] === BUILD.id);
    expect(textOf(all(row, hasClass("inf-ask-name"))[0])).toBe(BUILD.title);
    const [link] = all(row, (node) => node.name === "a");
    expect(link?.attribs?.href).toBe(BUILD.issueUrl);
    expect(textOf(link)).toBe("Issue #7");
    expect(textOf(all(row, hasClass("inf-build-facts"))[0])).toBe("Issue #7\u2003Reproduce first");
    expect(all(row, (node) => node.name === "dd").map(textOf)).toEqual([BUILD.goal, BUILD.why]);
    const radios = all(row, (node) => node.attribs?.type === "radio");
    expect(
      radios.map((radio) => [
        radio.attribs?.name,
        radio.attribs?.value,
        "checked" in (radio.attribs ?? {}),
      ]),
    ).toEqual([
      [`inf-build-${BUILD.id}`, "start", true],
      [`inf-build-${BUILD.id}`, "later", false],
      [`inf-build-${BUILD.id}`, "skip", false],
    ]);
    expect(all(row, (node) => node.name === "label").map((label) => textOf(label).trim())).toEqual([
      "Start now",
      "Keep for later",
      "Don't file",
    ]);
    // The write keeps its tick and the tally counts it alone.
    expect(all(doc, hasClass("inf-ask"))).toHaveLength(1);
    expect(card.title).toBe("Allow writes on GitHub?");
    const buttons = all(doc, hasClass("inf-asks-buttons")).at(-1);
    expect((buttons?.children ?? []).filter((node) => node.name === "dt").map(textOf)).toEqual([
      "Only this time",
      "Not now",
    ]);
  });

  it("says once under the rows what each choice does, in the runbook's words", () => {
    const card = readerApprovalCard([BUILD, IDEA], { id: "reader", title: "Triage the issues" });
    const doc = parse(card.body ?? "");
    const [help] = all(doc, (node) => node.attribs?.["data-inf-offer-help"] !== undefined);
    expect(all(help, (node) => node.name === "dt").map(textOf)).toEqual([
      "Start now",
      "Keep for later",
      "Don't file",
      "Welcome a pull request",
    ]);
    expect(all(help, (node) => node.name === "dd").map(textOf)).toContain("Files nothing.");
    const [idea] = all(doc, (node) => node.attribs?.["data-inf-build-row"] === IDEA.id);
    expect(textOf(all(idea, hasClass("inf-build-facts"))[0])).toBe("Issue #7\u2003Plan first");
    expect(
      all(idea, (node) => node.attribs?.type === "radio").map((radio) => radio.attribs?.value),
    ).toEqual(["start", "later", "welcome", "skip"]);
  });

  it("draws a row whose offer the app cannot read with no choice", () => {
    const { offer: _offer, ...unread } = BUILD;
    const card = readerApprovalCard([unread], { id: "reader", title: "Triage the issues" });
    const doc = parse(card.body ?? "");
    expect(all(doc, (node) => node.attribs?.type === "radio")).toEqual([]);
    expect(all(doc, (node) => node.attribs?.["data-inf-offer-help"] !== undefined)).toEqual([]);
  });

  it("names the card for offer rows when it holds no write", () => {
    const card = readerApprovalCard([BUILD], { id: "reader", title: "Triage the issues" });
    expect(card.title).toBe("File tasks from GitHub issues?");
    const doc = parse(card.body ?? "");
    expect(all(doc, hasClass("inf-asks-tally"))).toEqual([]);
    // No row has a tick, so the legend keeps only Not now's line.
    const buttons = all(doc, hasClass("inf-asks-buttons")).at(-1);
    expect((buttons?.children ?? []).filter((node) => node.name === "dt").map(textOf)).toEqual([
      "Not now",
    ]);
  });

  it("reads each row's pick from the click, and Start now where it carries none", () => {
    const field = `inf-build-${BUILD.id}`;
    const offer = BUILD.offer ?? offerOf("reproduce", BUILD);
    const pick = (answers: Parameters<typeof buildRowChoiceOf>[0]) =>
      buildRowChoiceOf(answers, BUILD.id, offer)?.id;
    expect(pick([{ name: field, values: ["later"] }])).toBe("later");
    expect(pick([{ name: field, values: ["skip"] }])).toBe("skip");
    expect(pick([{ name: field, values: ["merge"] }])).toBe("start");
    expect(pick(undefined)).toBe("start");
  });
});

// Intent: INF-7712's approved plan, part 3, as the captain reworked it on the
// merge card: "yes i want to reduce the rigidness here". A Build row on a
// reader an automation's run started offers to keep its pick as the rule's
// answer for its kind, unticked, where the offer is, in place of fixed fields
// in Settings; any other reader's row offers nothing.
describe("an offer row's From now on", () => {
  it("is drawn unticked on a reader a rule's run started, naming the rule and the row's offer", () => {
    const card = readerApprovalCard(
      [BUILD, IDEA],
      { id: "reader", title: "Triage the issues" },
      { rule: "Outside intake" },
    );
    const boxes = all(parse(card.body ?? ""), hasClass("inf-build-always"));
    expect(boxes.map((label) => textOf(label).trim())).toEqual([
      "From now on, file every bug “Outside intake” asks to reproduce this way, with no card",
      "From now on, file every idea “Outside intake” asks to plan this way, with no card",
    ]);
    const [input] = all(boxes[0], (node) => node.name === "input");
    expect(input?.attribs).toMatchObject({
      type: "checkbox",
      name: `inf-build-always-${BUILD.id}`,
      value: "always",
    });
    expect("checked" in (input?.attribs ?? {})).toBe(false);
  });

  it("is not drawn on a reader no turned-on rule started", () => {
    const card = readerApprovalCard([BUILD], { id: "reader", title: "Triage the issues" });
    expect(all(parse(card.body ?? ""), hasClass("inf-build-always"))).toEqual([]);
  });

  it("reads ticked only when the click carries it", () => {
    const field = `inf-build-always-${BUILD.id}`;
    expect(buildRowAlwaysOf([{ name: field, values: ["always"] }], BUILD.id)).toBe(true);
    expect(buildRowAlwaysOf([{ name: `inf-build-${BUILD.id}`, values: ["later"] }], BUILD.id)).toBe(
      false,
    );
    expect(buildRowAlwaysOf(undefined, BUILD.id)).toBe(false);
  });
});

// Intent: the captain's pick on the review of INF-7733: "On cards that only
// propose steps, the button says File as picked". A card holding a write keeps
// Only this time, since that click still sends its ticked writes once.
describe("the reader's approval card's yes", () => {
  const labels = (card: ReturnType<typeof readerApprovalCard>) =>
    card.actions?.map((action) => [action.id, action.label]);

  it("says File as picked on a card of offer rows alone", () => {
    const card = readerApprovalCard(
      [BUILD],
      { id: "reader", title: "Triage the issues" },
      { rule: "Outside intake" },
    );
    expect(labels(card)).toEqual([
      ["deny", "Not now"],
      ["once", "File as picked"],
    ]);
  });

  it("keeps Only this time on a card that also holds a write", () => {
    const card = readerApprovalCard([WRITE, BUILD], { id: "reader", title: "Triage the issues" });
    expect(labels(card)).toEqual([
      ["deny", "Not now"],
      ["once", "Only this time"],
    ]);
  });
});

// Intent: INF-6994's approved plan, piece 1: the reader's approval card takes a
// reply that the reader that asked answers, as every asker answers its own
// card ("Allow writes on GitHub?" drew no reply field).
describe("the reader's approval card's answerer", () => {
  it("names the reader that asked as the one who answers a reply", () => {
    const card = readerApprovalCard([WRITE], { id: "reader", title: "Outside intake" });
    expect(card).toMatchObject({ taskId: "reader", answeredBy: "crewmate" });
  });
});
