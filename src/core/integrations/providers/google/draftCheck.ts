import { entitiesRead, htmlAddresses, htmlText, withoutQuote } from "./mailHtml";
import {
  addressesHeld,
  addressesNamed,
  isHeld,
  namesAddress,
  redirectsRead,
  redirectTarget,
  webAddresses,
} from "./webAddresses";

/**
 * Whether the draft Gmail holds is the email the person approved
 * (docs/integrations.md, "Google"). Gmail's MCP server writes the message
 * itself from what it is handed: it can put its own redirect link in place
 * of a website's name or behind a hyperlink (google/mcp#69), and it adds an
 * HTML part, the one most readers see. So the app reads the draft back and
 * compares its recipients, subject and words with the approved ones, and
 * every address in its HTML part with those the approved text holds.
 *
 * An email the app wrote as HTML too (`formattedEmail.ts`) may go through
 * Google's redirect: behind words that stay as approved, or in place of
 * them in the plain part a few mail apps show, and only where the redirect
 * opens the very address those words name.
 */

/** The email as it was approved. */
export type ApprovedEmail = {
  to: readonly string[];
  cc?: readonly string[];
  subject?: string;
  body: string;
  /** The app wrote it as HTML too, its websites as hyperlinks (`formattedEmail`). */
  formatted: boolean;
  /** It answers a mail, whose quote Gmail may add under the text. */
  reply: boolean;
};

/** A draft as Gmail's get_draft answers it whole (`FULL_CONTENT`). */
export type GmailDraft = {
  subject?: string;
  toRecipients?: string[];
  ccRecipients?: string[];
  bccRecipients?: string[];
  plaintextBody?: string;
  htmlBody?: string;
};

/**
 * One difference: `approved` is the person's words, empty when Gmail only
 * added some, and `stored` is what the draft holds there, empty when they
 * are gone.
 */
export type DraftChange = {
  where: "to" | "cc" | "bcc" | "subject" | "text" | "spacing" | "link";
  approved: string;
  stored: string;
};

export type DraftCheck = {
  changes: DraftChange[];
  /** Gmail quoted the mail this one answers under the approved text. */
  quoted: boolean;
  /** The words of each link that opens its address through Google's redirect page. */
  throughGoogle: string[];
};

export function checkDraft(approved: ApprovedEmail, draft: GmailDraft): DraftCheck {
  const { own, quoted } = approved.reply
    ? withoutQuote(draft.htmlBody ?? "")
    : { own: draft.htmlBody ?? "", quoted: false };
  const plain = draft.plaintextBody ?? "";
  const changes: DraftChange[] = [
    ...listChange("to", approved.to, draft.toRecipients),
    ...listChange("cc", approved.cc, draft.ccRecipients),
    ...listChange("bcc", undefined, draft.bccRecipients),
    ...subjectChange(approved.subject, draft.subject),
    ...textChanges(
      approved.body,
      approved.formatted ? redirectsRead(approved.body, plain) : plain,
      quoted,
    ),
  ];
  const { shown, strange, throughGoogle } = approved.formatted
    ? hyperlinks(approved.body, own)
    : { shown: [], strange: strangeAddresses(approved.body, own), throughGoogle: [] };
  for (const change of shown)
    if (!changes.some((told) => told.stored === change.stored && told.approved === change.approved))
      changes.push(change);
  const told = changes.map((change) => change.stored).join("\n");
  for (const address of new Set(strange))
    if (!told.includes(address)) changes.push({ where: "link", approved: "", stored: address });
  return { changes, quoted, throughGoogle };
}

/** The addresses the HTML Gmail made of a plain email links or shows, and the approved text does not hold. */
function strangeAddresses(approved: string, html: string): string[] {
  const held = addressesHeld(approved);
  return [
    ...htmlAddresses(html).map(({ address }) => address),
    ...webAddresses(entitiesRead(htmlText(html))),
  ].filter((address) => !isHeld(address, held));
}

/**
 * What a reader of the HTML part gets of an email the app wrote as HTML: the
 * words it shows where they differ (`shown`), each address that is not the
 * one its link's own words name in the approved text (`strange`), and the
 * links whose address opens through Google's redirect page.
 */
function hyperlinks(
  approved: string,
  html: string,
): { shown: DraftChange[]; strange: string[]; throughGoogle: string[] } {
  // In HTML a line ends at a tag; its source's own line ends are spaces.
  const words = entitiesRead(htmlText(html.replace(/\s+/g, " ")));
  const held = addressesNamed(approved);
  const strange: string[] = [];
  const throughGoogle = new Set<string>();
  for (const { address, words: link } of htmlAddresses(html)) {
    const named = (opens: string) =>
      isHeld(opens, held) && (link === undefined || namesAddress(link, opens));
    if (named(address)) continue;
    const target = redirectTarget(address);
    if (link !== undefined && target !== undefined && named(target)) throughGoogle.add(link);
    else strange.push(address);
  }
  return {
    shown: wordChanges(linesShown(approved), linesShown(words)),
    strange,
    throughGoogle: [...throughGoogle],
  };
}

/** A text's lines as HTML draws them: a run of spaces as one, and no empty lines, which the plain text keeps. */
function linesShown(text: string): string {
  return text
    .split(/\r\n?|\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

/** An address without the name beside it: Ada Park <ada@example.com> is ada@example.com. */
export function plainAddress(address: string): string {
  return (/<([^<>]*)>\s*$/.exec(address)?.[1] ?? address).trim();
}

function listChange(
  where: "to" | "cc" | "bcc",
  approved: readonly string[] = [],
  stored: readonly string[] = [],
): DraftChange[] {
  const same = (list: readonly string[]) =>
    [...new Set(list.map((address) => plainAddress(address).toLowerCase()))].sort().join(", ");
  return same(approved) === same(stored)
    ? []
    : [{ where, approved: approved.join(", "), stored: stored.join(", ") }];
}

function subjectChange(approved = "", stored = ""): DraftChange[] {
  const spaced = (line: string) => line.replace(/\s+/g, " ").trim();
  return spaced(approved) === spaced(stored) ? [] : [{ where: "subject", approved, stored }];
}

/** A text's lines, however a mail ends them, with no spaces after a line and no empty lines at the end. */
function linesOf(text: string): string[] {
  const lines = text.split(/\r\n?|\n/).map((line) => line.trimEnd());
  while (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * What the draft's plain text changed. A rewritten word keeps its line, so
 * the draft's first lines, as many as were approved, are the approved text;
 * lines after them are Gmail's quote of the answered mail when its HTML part
 * marks one (`quoted`) and a line that introduces it leads them.
 */
function textChanges(approved: string, stored: string, quoted: boolean): DraftChange[] {
  const wrote = linesOf(approved);
  const holds = linesOf(stored);
  const own = holds.slice(0, wrote.length);
  const after = holds.slice(wrote.length).join("\n").trim();
  if (after && !(quoted && /^[^\n]+(?:\n[^\n]+){0,2}[:：](?:\n|$)/.test(after)))
    return wordChanges(wrote.join("\n"), holds.join("\n"));
  return wordChanges(wrote.join("\n"), own.join("\n"));
}

/**
 * The words that differ, between the first and the last that do: word for
 * word when as many went in as came out, as when a link takes a name's
 * place, and as one passage otherwise.
 */
function wordChanges(approved: string, stored: string): DraftChange[] {
  if (approved === stored) return [];
  const wrote = approved.split(/\s+/).filter(Boolean);
  const holds = stored.split(/\s+/).filter(Boolean);
  let start = 0;
  while (start < wrote.length && start < holds.length && wrote[start] === holds[start]) start += 1;
  let end = 0;
  while (
    end < Math.min(wrote.length, holds.length) - start &&
    wrote[wrote.length - 1 - end] === holds[holds.length - 1 - end]
  )
    end += 1;
  const before = wrote.slice(start, wrote.length - end);
  const after = holds.slice(start, holds.length - end);
  // The same words on other lines, or spaced otherwise.
  if (before.length === 0 && after.length === 0)
    return [{ where: "spacing", approved: "", stored: "" }];
  if (before.length !== after.length)
    return [{ where: "text", approved: before.join(" "), stored: after.join(" ") }];
  return before.flatMap((word, index) =>
    word === after[index] ? [] : [{ where: "text", approved: word, stored: after[index] ?? "" }],
  );
}

/** How many changes or links a refusal or an answer names, and how much of each. */
const MOST_NAMED = 5;
const LONGEST_NAMED = 200;

const cut = (text: string) =>
  text.length > LONGEST_NAMED ? `${text.slice(0, LONGEST_NAMED)}…` : text;

/** One change in words the app may say as its own: they quote only what was approved. */
function approvedWords(change: DraftChange): string {
  // i18n-exempt: words served to the crew, which stay English
  switch (change.where) {
    case "to":
    case "cc":
    case "bcc":
      return "its recipients";
    case "subject":
      return "its subject";
    case "spacing":
      return "its line breaks";
    case "link":
      return "a link in its formatted text";
    default:
      return change.approved ? `"${cut(change.approved)}"` : "its text";
  }
}

/**
 * What changed, in two parts: `own` names the approved words, or the part of
 * the email, that Gmail changed, and `stored` quotes what the draft holds in
 * their place, which are Google's words.
 */
export function changeWords(changes: readonly DraftChange[]): { own: string; stored: string } {
  const list = (named: readonly string[]) => {
    const each = [...new Set(named.filter(Boolean))];
    const more = each.length - MOST_NAMED;
    // i18n-exempt: words served to the crew, which stay English
    return [...each.slice(0, MOST_NAMED), ...(more > 0 ? [`${more} more`] : [])];
  };
  const all = list(changes.map(approvedWords));
  // i18n-exempt: words served to the crew, which stay English
  const own = all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : (all[0] ?? "");
  return {
    own,
    stored: list(changes.map((change) => cut(change.stored))).join(", "),
  };
}

/** The changes as an answer lists them, the longest passages cut. */
export function namedChanges(changes: readonly DraftChange[]) {
  return changes.slice(0, MOST_NAMED).map((change) => ({
    where: change.where,
    approved: cut(change.approved),
    gmail_holds: cut(change.stored),
  }));
}

/** The links that go through Google's redirect page, as an answer lists them. */
export function namedLinks(links: readonly string[]): string[] {
  const more = links.length - MOST_NAMED;
  // i18n-exempt: words served to the crew, which stay English
  return [...links.slice(0, MOST_NAMED).map(cut), ...(more > 0 ? [`${more} more`] : [])];
}
