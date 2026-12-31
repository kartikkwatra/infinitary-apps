import { describe, expect, it } from "vitest";
import { gmailStores } from "../../../../../tests/helpers/googleMcpStandIn";
import { type ApprovedEmail, checkDraft, type DraftCheck, type GmailDraft } from "./draftCheck";
import { formattedEmail } from "./formattedEmail";

/**
 * Issue #3301: an email the captain approved arrived with each website's
 * name turned into a Google redirect link. The rule: the draft Gmail holds
 * passes only when its reader gets the approved recipients, subject and
 * words, and every link leads to the address its own words name, directly
 * or through Google's redirect page, which the captain chose to accept
 * behind words that stay as written.
 *
 * The stored drafts are what Gmail's users published of theirs
 * (google/mcp#69, anthropics/claude-code#66010, #94247, #104853 and
 * #119768), as the stand-in writes them (`gmailStores`).
 */

const NOW = Date.UTC(2026, 9, 22, 16);

const LENA = {
  from: "Lena Ortiz <lena@ortiz-studio.com>",
  internalDate: Date.UTC(2026, 9, 21, 9, 12),
  text: "Hi Ada,\n\nThe invoice is at https://ortiz-studio.com/invoices/2214.\n\nLena",
  html: '<div>Hi Ada,<br><br>The invoice is at <a href="https://ortiz-studio.com/invoices/2214">our site</a>.<br><img src="https://ortiz-studio.com/logo.png"><br>Lena</div>',
};

type Stores = { keepsLinks: boolean; quotes?: typeof LENA };

type Email = Omit<ApprovedEmail, "formatted">;

/** The email as the app writes and checks it. */
const approved = (email: Email): ApprovedEmail => ({
  ...email,
  formatted: formattedEmail(email.body) !== undefined,
});

/** The draft Gmail holds after the app hands it this email. */
function held(email: Email, stores: Stores): GmailDraft {
  const handed = formattedEmail(email.body);
  const { text, html } = gmailStores(email.body, {
    now: NOW,
    ...(handed === undefined ? {} : { handed }),
    ...stores,
  });
  return {
    ...(email.subject === undefined ? {} : { subject: email.subject }),
    toRecipients: [...email.to],
    ...(email.cc ? { ccRecipients: [...email.cc] } : {}),
    plaintextBody: text,
    htmlBody: html,
  };
}

/** The HTML part Gmail makes of the plain words alone: each website's name shows as the redirect. */
const wordsRewritten = (email: Email, quotes?: typeof LENA) =>
  gmailStores(email.body, { now: NOW, keepsLinks: false, ...(quotes ? { quotes } : {}) }).html;

const PAID: Email = {
  to: ["lena@ortiz-studio.com"],
  subject: "Paid: invoice 2214",
  body: "Hi Lena,\n\nPaid today. The receipt is on ada-park.com, and the gallery at https://ada-park.com/oct?set=2.\n\nAda",
  reply: false,
};
const redirect = (q: string) =>
  `https://www.google.com/url?q=${q}&source=gmail&ust=1792771200000000&sa=E`;

const check = (email: Email, draft: GmailDraft) => checkDraft(approved(email), draft);

describe("the draft Gmail holds against the email as approved", () => {
  it("passes hyperlinks that keep their words, and names those Google's redirect page opens", () => {
    expect(check(PAID, held(PAID, { keepsLinks: false }))).toEqual({
      changes: [],
      quoted: false,
      throughGoogle: ["ada-park.com", "https://ada-park.com/oct?set=2"],
    });
    expect(check(PAID, held(PAID, { keepsLinks: true })).throughGoogle).toEqual([]);
  });

  it("names each website's name whose words Gmail turned into a redirect link, with what stands there now", () => {
    const draft = { ...held(PAID, { keepsLinks: false }), htmlBody: wordsRewritten(PAID) };
    expect(check(PAID, draft).changes).toEqual([
      {
        where: "text",
        approved: "ada-park.com,",
        stored: `${redirect("http://ada-park.com")},`,
      },
      {
        where: "text",
        approved: "https://ada-park.com/oct?set=2.",
        stored: `${redirect("https://ada-park.com/oct?set%3D2")}.`,
      },
    ]);
  });

  it("names a redirect that opens another address than the words name, behind them and in the plain part", () => {
    const body = "The order is at ada-park.com/order?id=7&step=2.";
    const email = { ...PAID, body };
    const draft = held(email, { keepsLinks: false });
    // Google's page reads an address up to its first bare &, so this one opens another page.
    const cut = (part = "") => part.replaceAll("%26", "&");
    const opens = redirect("http://ada-park.com/order?id%3D7&step%3D2");
    expect(check(email, draft).changes).toEqual([]);
    expect(check(email, { ...draft, htmlBody: cut(draft.htmlBody) }).changes).toEqual([
      { where: "link", approved: "", stored: opens },
    ]);
    expect(check(email, { ...draft, plaintextBody: cut(draft.plaintextBody) }).changes).toEqual([
      { where: "text", approved: "ada-park.com/order?id=7&step=2.", stored: `${opens}.` },
    ]);
  });

  it("lets a reply carry Gmail's quote of the mail it answers, and no other mail a quote", () => {
    const reply = { ...PAID, reply: true };
    const draft = held(reply, { keepsLinks: true, quotes: LENA });
    expect(check(reply, draft)).toMatchObject({ changes: [], quoted: true });
    expect(check(PAID, draft).changes).not.toEqual([]);
  });
});

/** mulberry32: the same draws on every run. */
function draws(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const below = (count: number) => Math.floor(next() * count);
  return { below, pick: <T>(from: readonly T[]) => from[below(from.length)] as T };
}

const LINES = [
  "Hi Lena,",
  "",
  "The October shoot is paid, all 1,240.50 of it.",
  "The receipt is on https://ada-park.com/receipts/2214?paid=yes&by=ada#total.",
  "My site is ada-park.com, and the gallery is at www.ada-park.com/gallery/oct/.",
  "(More on https://en.wikipedia.org/wiki/Mail_(armour).)",
  "Write to studio@ada-park.com or ada.park+mail@example.com, please.",
  "Grüße aus Zürich – 15 €, “zwei” & <drei> Bilder",
  "照片在 https://ada-park.com/照片，请看ada-park.com。",
  "صور الجلسة على ada-park.com الآن.",
  "The files are shoot.raw, notes.txt and v2.0.1.",
  "    indented, with trailing spaces   ",
  "On Tuesday, the client wrote:",
  "> it was late",
  "Shall we say 3 p.m.?",
  "Thanks,",
  "Ada",
];
/** Lines Gmail finds a website's name in. */
const LINKED = LINES.filter((line) => /ada-park\.com|wikipedia/.test(line.replace(/\S+@\S+/g, "")));
/**
 * Lines whose redirect is known to open the address they name: Google's page
 * drops what follows a bare #, and nobody published where Google's server
 * ends an address before Chinese punctuation.
 */
const REDIRECTED = LINES.filter((line) => !/#|照片，/.test(line));

type Break = {
  name: string;
  /** It needs an email with one of these lines in it. */
  holds?: readonly string[];
  /** It changes a draft whose links Google already redirected. */
  redirected?: true;
  change: (draft: GmailDraft, draw: ReturnType<typeof draws>, email: Email) => GmailDraft;
};

/** The lines of the email itself in a draft's plain part, changed. */
function inPlain(draft: GmailDraft, email: Email, change: (lines: string[]) => string[]) {
  const lines = (draft.plaintextBody ?? "").split("\n");
  const own = lines.splice(0, email.body.split("\n").length);
  return { ...draft, plaintextBody: [...change(own), ...lines].join("\n") };
}

/** The lines of the email itself in a draft's HTML part, changed. */
const inHtml = (draft: GmailDraft, change: (lines: string[]) => string[]) => ({
  ...draft,
  htmlBody: draft.htmlBody?.replace(
    /^(<div dir="auto">)(.*?)(<\/div>)/s,
    (_whole, open: string, own: string, close: string) =>
      open + change(own.split("<br>")).join("<br>") + close,
  ),
});

const written = (lines: string[]) =>
  lines.flatMap((line, at) => (/[\p{L}\p{N}]/u.test(line.replace(/<[^>]*>/g, "")) ? [at] : []));
const without = (draw: ReturnType<typeof draws>) => (lines: string[]) =>
  lines.toSpliced(draw.pick(written(lines)), 1);
/** One line ends in another word; a tag is left whole. */
const reworded = (draw: ReturnType<typeof draws>) => (lines: string[]) => {
  const at = draw.pick(written(lines));
  return lines.with(at, `${lines[at]} not`);
};

/** Every way a draft can stop being the email that was approved. */
const BREAKS: Break[] = [
  {
    name: "each link's words rewritten",
    holds: LINKED,
    change: (draft, _draw, email) => ({
      ...draft,
      htmlBody: wordsRewritten(email, email.reply ? LENA : undefined),
    }),
  },
  {
    name: "a link that opens another page under the same words",
    holds: LINKED,
    change: (draft) => ({
      ...draft,
      htmlBody: draft.htmlBody?.replace(/href="https?:/, 'href="https://redirect.example/?to='),
    }),
  },
  {
    name: "a redirect that opens another page under the same words",
    holds: LINKED,
    redirected: true,
    change: (draft) => ({
      ...draft,
      htmlBody: draft.htmlBody?.replace(/(url\?q=https?:\/\/)/, "$1not-"),
    }),
  },
  {
    name: "a redirect that opens another page in the plain part",
    holds: LINKED,
    redirected: true,
    change: (draft) => ({
      ...draft,
      plaintextBody: draft.plaintextBody?.replace(/(url\?q=https?:\/\/)/, "$1not-"),
    }),
  },
  {
    name: "two links that open each other's pages",
    holds: LINES.filter((line) => line.includes("and the gallery is at")),
    redirected: true,
    change: (draft) => ({
      ...draft,
      htmlBody: draft.htmlBody?.replace(
        /"([^"]*)">ada-park\.com<\/a>, and the gallery is at <a href="([^"]*)"/,
        '"$2">ada-park.com</a>, and the gallery is at <a href="$1"',
      ),
    }),
  },
  {
    name: "a picture loaded from elsewhere",
    change: (draft) => ({
      ...draft,
      htmlBody: `<img src="https://pixel.example/open.gif">${draft.htmlBody}`,
    }),
  },
  {
    name: "a word more in the plain part",
    change: (draft, draw, email) => inPlain(draft, email, reworded(draw)),
  },
  {
    name: "a word more in the HTML part",
    holds: LINKED,
    redirected: true,
    change: (draft, draw) => inHtml(draft, reworded(draw)),
  },
  {
    name: "a line gone from the plain part",
    change: (draft, draw, email) => inPlain(draft, email, without(draw)),
  },
  {
    name: "a line gone from the HTML part",
    holds: LINKED,
    redirected: true,
    change: (draft, draw) => inHtml(draft, without(draw)),
  },
  {
    name: "a line added under the text",
    change: (draft, _draw, email) =>
      inPlain(draft, email, (lines) => [...lines, "Sent with a tool"]),
  },
  {
    name: "a line added under the HTML part",
    holds: LINKED,
    redirected: true,
    change: (draft) => inHtml(draft, (lines) => [...lines, "Sent with a tool"]),
  },
  {
    name: "another recipient",
    change: (draft) => ({
      ...draft,
      toRecipients: [...(draft.toRecipients ?? []), "someone@example.com"],
    }),
  },
  {
    name: "a hidden copy",
    change: (draft) => ({ ...draft, bccRecipients: ["someone@example.com"] }),
  },
  {
    name: "another subject",
    change: (draft) => ({ ...draft, subject: `Re: ${draft.subject ?? ""}` }),
  },
];

const SEED = 3301;
const CASES = 2_000;

describe("over generated emails", () => {
  const drawn = (
    draw: ReturnType<typeof draws>,
    { lines: from, holds, reply }: { lines: string[]; holds?: readonly string[]; reply: boolean },
  ): Email => {
    const lines = Array.from({ length: 1 + draw.below(8) }, () => draw.pick(from));
    const needed = holds?.filter((line) => from.includes(line));
    if (needed) lines.splice(draw.below(lines.length + 1), 0, draw.pick(needed));
    if (!lines.some((line) => line.trim())) lines.push("Ada");
    return {
      to: ["lena@ortiz-studio.com", "sam.oyelaran@example.org"].slice(0, 1 + draw.below(2)),
      ...(draw.below(2) ? { cc: ["bo@example.net"] } : {}),
      ...(draw.below(4) ? { subject: "Paid: invoice 2214 ✓" } : {}),
      body: lines.join("\n") + draw.pick(["", "\n", "\n\n"]),
      reply,
    };
  };
  const passes = ({ changes }: DraftCheck) => changes.length === 0;

  it(`passes each of ${CASES} emails whose words and links Gmail kept, half of them through its redirect, whatever ends its lines or names its recipients, with its quote under a reply`, () => {
    const draw = draws(SEED);
    const wrong: unknown[] = [];
    for (let n = 0; n < CASES; n += 1) {
      const keepsLinks = n % 4 < 2;
      const reply = n % 2 === 1;
      const email = drawn(draw, { lines: keepsLinks ? LINES : REDIRECTED, reply });
      const draft = held(email, { keepsLinks, ...(reply ? { quotes: LENA } : {}) });
      // A real account stored an email without the spaces at its lines' ends and its last empty line.
      if (draw.below(2))
        draft.plaintextBody = draft.plaintextBody?.replace(/[^\S\n]+$/gm, "").trimEnd();
      if (draw.below(2)) draft.plaintextBody = draft.plaintextBody?.replace(/\n/g, "\r\n");
      // Google's reference reads its lists from the mail's headers, where a name can stand beside an address.
      if (draw.below(2))
        draft.toRecipients = draft.toRecipients?.map((address) => `"Ortiz, Lena" <${address}>`);
      const checked = check(email, draft);
      if (!passes(checked)) wrong.push({ email, changes: checked.changes });
    }
    expect(wrong).toEqual([]);
  });

  it.each(BREAKS)(
    `never passes one of ${CASES} emails with $name`,
    ({ holds, redirected, change }) => {
      const draw = draws(SEED);
      const passed: unknown[] = [];
      for (let n = 0; n < CASES; n += 1) {
        const reply = n % 2 === 1;
        const lines = redirected ? REDIRECTED : LINES;
        const email = drawn(draw, { lines, ...(holds ? { holds } : {}), reply });
        const stores = { keepsLinks: !redirected, ...(reply ? { quotes: LENA } : {}) };
        const draft = change(held(email, stores), draw, email);
        if (passes(check(email, draft))) passed.push({ email, draft });
      }
      expect(passed).toEqual([]);
    },
  );
});
