import { FRAME_BRIDGE_VERSION, FRAME_DEMO_SOURCE } from "@shared/plugins/bridge";
import { frameCsp } from "@shared/plugins/containment";
import { guardFrameScripts } from "@shared/plugins/frameBodyGuard";
import { buildFrameDocument } from "@shared/plugins/frameDocument";
import { FRAME_VOTE_AUTHOR_SCRIPT } from "@shared/plugins/frameVoteScript";
import { expect, test } from "vitest";
import { commands } from "vitest/browser";
import { sha256Pin } from "../../ios/Infinitary/CardRuntime/sha256";
import { cardBodyMarkup, cardStylesheet } from "../../src/renderer/src/cards/prototypeSrcdoc";
import { authorVoteState } from "../../src/renderer/src/cards/share/authorVotes";
import { type CardNote, type NoteDrawn, pointedAtLines } from "../../src/shared/cardNotes";
import { withNoteWhere } from "../../src/shared/cardNoteWhere";
import { cardNoteParts } from "../../src/shared/cardParts";
import {
  LAYOUTS_BODY,
  LAYOUTS_NAME,
  LONG_PREVIEW_BODY,
  PREVIEW_HEADING,
  PREVIEW_NAME,
} from "../fixtures/previewCard";

/**
 * Intent: the captain, on a note whose words a card's script had drawn: "it's not clear what my words were
 * annotating... it should be made clear so this is a bug" (INF-23304), and its review (INF-23431): a place told
 * wrong is worse than none, since nobody asks. Each case draws a card in a sandboxed frame with the real bridge,
 * picks there as a pointer does, and reads the author's line. The test plays the host as `card-diagram-open.test.ts`
 * does.
 */

const FRAME = "preview-layouts";

type Target = Pick<CardNote, "start" | "kind" | "excerpt" | "span" | "drawn">;
type Heard = {
  type: string;
  document?: string;
  target?: Target;
  box?: { top: number };
  selected?: string;
  index?: number;
  pictures?: { alt: string; part?: number; of?: number; drawn?: NoteDrawn }[];
};

function inFrame<T, A>(read: (argument: A) => T, argument: A): Promise<Awaited<T>> {
  return commands.evaluateInFrame(FRAME, read.toString(), argument) as Promise<Awaited<T>>;
}

/** Draws `body`, with Point at on when `pointing` and the counts of a shared card's `votes`, and answers what its frame posts. */
async function mounted(
  body: string,
  pointing = false,
  votes?: ReturnType<typeof authorVoteState>,
): Promise<Heard[]> {
  const heard: Heard[] = [];
  const frame = document.createElement("iframe");
  frame.name = FRAME;
  frame.title = FRAME;
  frame.setAttribute("sandbox", "allow-scripts");
  frame.style.cssText = "width:800px;height:900px;border:0";
  const { html, scripts } = guardFrameScripts(cardBodyMarkup(body).html);
  frame.srcdoc = buildFrameDocument({
    csp: frameCsp([...scripts, FRAME_VOTE_AUTHOR_SCRIPT].map(sha256Pin)),
    ...(votes ? { script: FRAME_VOTE_AUTHOR_SCRIPT } : {}),
    theme: "dark",
    style: cardStylesheet(),
    html,
  });
  const ready = new Promise<void>((done) => {
    addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow) return;
      const data = event.data as Heard;
      heard.push(data);
      if (data.type !== "ready") return;
      const post = (message: object) =>
        frame.contentWindow?.postMessage({ fm: FRAME_BRIDGE_VERSION, ...message }, "*");
      post({ type: "keys", pictures: true, escape: false });
      post({ type: "initialize", document: data.document });
      post({ type: "form", fill: [], readOnly: false });
      post({ type: "annotation", document: data.document, mode: pointing, queued: [] });
      if (votes) frame.contentWindow?.postMessage(votes, "*");
      done();
    });
  });
  document.body.replaceChildren(frame);
  await ready;
  // The messages above are handled in the order they were posted, before this one's answer.
  await inFrame(() => new Promise((done) => setTimeout(done, 0)), null);
  return heard;
}

/** The note a pick on `body` makes once the window puts words to it, as its author reads it. */
function lineOf(body: string, target: Target): string {
  const part = cardNoteParts(body).find((each) => each.start === target.start);
  if (!part) throw new Error(`no part starts at ${target.start}`);
  const { start, kind, excerpt, span, drawn } = target;
  const note = { start, kind, excerpt, span, drawn, key: part.key, line: 1, comment: "keep this" };
  return (pointedAtLines(withNoteWhere({ body }, [note]))[1] ?? "").replace(
    / \(characters \d+–\d+\), body line 1/,
    "",
  );
}

/** Selects all of `selector`'s words, or only the bare ones it ends in, as a drag over them does, and answers the author's line. */
async function selected(
  body: string,
  heard: Heard[],
  selector: string,
  bare = false,
): Promise<string> {
  heard.length = 0;
  await inFrame(
    ([target, last]) => {
      const element = document.querySelector(target);
      if (!element) throw new Error(`nothing is drawn at ${target}`);
      const words = last ? element.lastChild : element;
      getSelection()?.setBaseAndExtent(
        words as Node,
        0,
        words as Node,
        last ? (words?.textContent?.length ?? 0) : element.childNodes.length,
      );
      element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    },
    [selector, bare] as const,
  );
  return picked(body, heard);
}

/** Presses `selector` with Point at on, which picks the whole part around it. */
async function pointed(body: string, heard: Heard[], selector: string): Promise<string> {
  heard.length = 0;
  await inFrame((target: string) => {
    document.querySelector<HTMLElement>(target)?.click();
  }, selector);
  return picked(body, heard);
}

async function picked(body: string, heard: Heard[]): Promise<string> {
  await expect.poll(() => heard.filter(({ type }) => type === "annotate").length).toBe(1);
  return lineOf(body, heard.find(({ type }) => type === "annotate")?.target as Target);
}

const WITHIN = `in the part "${LAYOUTS_NAME}", with "Which banner leads?: Dawn" chosen, the captain wrote: "keep this"`;

test("words a preview drew are placed by what is truly theirs, and by nothing when that says nothing", async () => {
  const heard = await mounted(LAYOUTS_BODY);
  const line = (selector: string) => selected(LAYOUTS_BODY, heard, selector);
  // Its own banner has no name, and the next one, nearer to it, does.
  expect(await line("[data-at=unnamed]")).toBe(
    `- text "Live today", as the card's own script drew it, under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  // Its own banner has the caption's own words for a name and sits further off than a caption does.
  expect(await line("[data-at=repeated]")).toBe(
    `- text "Proposed", as the card's own script drew it, under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  expect(await line("[data-at=winter]")).toBe(
    `- text "Winter", as the card's own script drew it, beside the picture "The harbour in snow", under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  // Two banners are as near as each other.
  expect(await line("[data-at=shared]")).toBe(
    `- text "Two old banners, shown before the harbour was painted again", as the card's own script drew it, under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  // The banner between it and the words before it is another caption's; its own follows it, nearer.
  expect(await line("[data-at=over]")).toBe(
    `- text "Evening", as the card's own script drew it, in "Morning Evening", beside the picture "The harbour at supper", under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  // The figure around both banners has no caption of its own, and the first caption in it is the other banner's.
  expect(await line("[data-at=paired]")).toBe(
    `- text "At nine", as the card's own script drew it, beside the picture "The harbour at nine", under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  // The drawing has no title of its own; the one in it is a bar's.
  expect(await line("[data-at=charted]")).toBe(
    `- text "Visits by day", as the card's own script drew it, under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  // The heading sits beside the words themselves, in no box of their own.
  expect(await selected(LAYOUTS_BODY, heard, "[data-at=bare]", true)).toBe(
    `- text "Seven till late", as the card's own script drew it, in "Evenings Seven till late", under heading "Evenings", ${WITHIN}`,
  );
  // Its heading shares a box with the size, and the heading before that one is over the icons.
  expect(await line("[data-at=sized]")).toBe(
    `- text "every phone", as the card's own script drew it, in "Shown on every phone", under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  expect(await line("[data-at=icons]")).toBe(
    `- text "one per theme", as the card's own script drew it, in "Two sizes, one per theme", under heading "Icons", ${WITHIN}`,
  );
});

test("words on a control, beside one and in a question a preview drew say so", async () => {
  const heard = await mounted(LAYOUTS_BODY);
  const line = (selector: string) => selected(LAYOUTS_BODY, heard, selector);
  expect(await line("[data-at=shuffle]")).toBe(
    `- text "Shuffle", as the card's own script drew it, in "Shuffle Tries another order", on the control "Shuffle the banners", under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  expect(await line("[data-at=beside]")).toBe(
    `- text "Tries another order", as the card's own script drew it, in "Shuffle Tries another order", beside the control "Shuffle the banners", under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  expect(await line("[data-at=asked]")).toBe(
    `- text "in winter", as the card's own script drew it, in "Dawn sells more in winter", under question "Which banner leads?", under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
  // A group with no name of its own is asked by the words before it, never by its first words or a group's in it.
  expect(await line("[data-at=grouped]")).toBe(
    `- text "in every city", as the card's own script drew it, in "After dark in every city", under question "When does it show?", under heading "${PREVIEW_HEADING}", ${WITHIN}`,
  );
});

test("a caption in rows is told beside its own picture from its last one, never beside the next picture", async () => {
  // Each last row is over 24 pixels from its own picture. The first caption is a block of its own; the other two are
  // bare words between pictures, and the last has a block right under it, on the next picture.
  const picture = (time: string, apart: number) =>
    `<img alt="The harbour at ${time}" width="140" height="60" src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=" style="display:inline;margin-top:${apart}px">`;
  const words = (time: string) =>
    `The harbour as the ferry shows it to everyone who comes in <b data-at="${time}">at ${time}</b>`;
  const body = `<h3>${PREVIEW_HEADING}</h3><figure aria-label="${LAYOUTS_NAME}"><div id="out"></div></figure><script>
document.getElementById("out").innerHTML = '<div style="width:140px">${picture("dawn", 0)}<p style="margin:0">${words("dawn")}</p>${picture("noon", 16)}<br>${words("noon")}<br>${picture("night", 16)}<br>${words("night")}<div>Painted in May</div>${picture("sea", 0)}</div>';
</script>`;
  const heard = await mounted(body);
  for (const time of ["dawn", "noon", "night"])
    expect(await selected(body, heard, `[data-at=${time}]`)).toContain(
      `beside the picture "The harbour at ${time}", under heading`,
    );
});

test("a control is named by the bare words before it, never by a mark between two or an earlier line", async () => {
  const body = `<h3>${PREVIEW_HEADING}</h3><figure aria-label="${LAYOUTS_NAME}"><div id="out"></div></figure><script>
document.getElementById("out").innerHTML = '<p>In the store now.</p><div>Device <button type="button">Tablet</button> | <button type="button" aria-pressed="true">Phone</button></div><p style="margin-top:40px">Fits <b id="fits">every width</b></p>';
</script>`;
  const heard = await mounted(body);
  expect(await selected(body, heard, "#fits")).toBe(
    `- text "every width", as the card's own script drew it, in "Fits every width", under heading "${PREVIEW_HEADING}", in the part "${LAYOUTS_NAME}", with "Device: Phone" chosen, the captain wrote: "keep this"`,
  );
});

test("a marked picture is not told as beside the words of a picture with no name next to it", async () => {
  const heard = await mounted(LAYOUTS_BODY);
  await inFrame(() => document.querySelector<HTMLElement>("[data-at=first]")?.click(), null);
  await expect.poll(() => heard.filter(({ type }) => type === "image").length).toBe(1);
  const { index = -1, pictures = [] } = heard.find(({ type }) => type === "image") ?? {};
  expect(pictures[index]?.alt).toBe("The harbour in fog");
  expect(pictures[index]?.drawn).toEqual({
    heading: PREVIEW_HEADING,
    part: LAYOUTS_NAME,
    settings: ["Which banner leads?: Dawn"],
  });
});

test("a whole preview whose fixed words fill the quote is still named, with its settings", async () => {
  const heard = await mounted(LONG_PREVIEW_BODY, true);
  const line = await pointed(LONG_PREVIEW_BODY, heard, "[data-out] p");
  expect(line.replace(/^- figure "(?:\\.|[^"\\])*", body line 1/, "- figure")).toBe(
    `- figure, under heading "${PREVIEW_HEADING}", in the part "${PREVIEW_NAME}", with "SHOW: The banner on a tablet held sideways" chosen, the captain wrote: "keep this"`,
  );
});

test("a demo's caption and the whole demo are found, the app's own Play button left out", async () => {
  const caption = "Move the harbour marker.";
  const body = `<h3>The moving marker</h3><figure data-inf-demo="${FRAME_DEMO_SOURCE}marker.mp4" data-inf-demo-duration="5000"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACwAAAAAAQABAAA=" alt="The harbour marker"><figcaption>${caption}</figcaption></figure>`;
  const heard = await mounted(body);
  expect(await inFrame(() => document.querySelector("figure button")?.textContent, null)).toBe(
    "Play\u20035 s",
  );
  expect(await selected(body, heard, "figcaption")).toBe(
    `- text "${caption}", under heading "The moving marker", the captain wrote: "keep this"`,
  );
  const whole = await mounted(body, true);
  expect(await pointed(body, whole, "figcaption")).toBe(
    `- figure "${caption}", body line 1, under heading "The moving marker", the captain wrote: "keep this"`,
  );
});

test("words after a select are found, the app's own lines under it left out", async () => {
  const body = `<h3>Before the release</h3><section aria-label="Rollout"><p>Pick who gets it.</p><select name="who"><option value="all" data-inf-current>Everyone</option><option value="few" data-inf-recommended>One in ten</option></select><p id="after">It can be widened later.</p></section>`;
  const heard = await mounted(body);
  await expect
    .poll(() =>
      inFrame(() => document.querySelector("select")?.nextElementSibling?.textContent, null),
    )
    .toBe("As built: Everyone");
  await inFrame(() => {
    const target = document.querySelector("section") as Element;
    getSelection()?.selectAllChildren(target);
    target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  }, null);
  const line = await picked(body, heard);
  expect(line).not.toContain("place not found");
  expect(line).not.toContain("As built");
});

test("only the app's own line under a select, selected, takes the note on the question it is under", async () => {
  const asked = (named: string) =>
    `<h3>Before the release</h3><fieldset${named}<select name="day"><option value="thu">Thursday</option><option value="fri" data-inf-recommended>Friday</option></select></fieldset><p>It can wait.</p>`;
  const named = asked("><legend>Which day?</legend>");
  let heard = await mounted(named);
  expect(await selected(named, heard, "[data-inf-recommendation]")).toBe(
    `- text "Which day?", under question "Which day?", the captain wrote: "keep this"`,
  );
  // Copy and Annotate are offered at the line selected, not at the question's words, and Copy takes the line.
  const offered = heard.find(({ type }) => type === "annotate");
  expect(offered?.box?.top).toBe(
    await inFrame(() => getSelection()?.getRangeAt(0).getBoundingClientRect().top, null),
  );
  expect(offered?.selected).toBe("Default: Friday");
  // The card's own words are quoted as they are, so nothing more is sent for them; with the line, both are.
  await selected(named, heard, "legend");
  expect(heard.find(({ type }) => type === "annotate")).not.toHaveProperty("selected");
  await selected(named, heard, "fieldset");
  expect(heard.find(({ type }) => type === "annotate")?.selected).toMatch(
    /^Which day\?\s[\s\S]*Default: Friday$/,
  );
  // A question with no words of its own to select is noted whole.
  const wordless = asked(' aria-label="Which day?">');
  heard = await mounted(wordless);
  expect(await selected(wordless, heard, "[data-inf-recommendation]")).toBe(
    `- question "ThursdayFriday", body line 1, under question "Which day?", the captain wrote: "keep this"`,
  );
});

test("the line counting a question's votes, selected, takes the note on that question, never on the whole card", async () => {
  const body = `<p>Thursday is quiet in the shop.</p><fieldset><legend>Which day?</legend><label><input type="radio" name="day" value="thu"> Thursday</label></fieldset><p>It can wait.</p>`;
  const heard = await mounted(
    body,
    false,
    authorVoteState({
      questions: [
        {
          name: "day",
          many: false,
          options: [{ value: "thu", label: "Thursday", count: 2, voters: [] }],
        },
      ],
    }),
  );
  await expect
    .poll(() => inFrame(() => document.querySelector("[data-inf-vote-under]")?.textContent, null))
    .toBe("2 votes from the link");
  expect(await selected(body, heard, "[data-inf-vote-under]")).toBe(
    `- text "Which day? Thursday", in "Which day?", under question "Which day?", the captain wrote: "keep this"`,
  );
});

test("a whole part is quoted by the words it shows, never its own style's code", async () => {
  const body = `<h3>Today</h3><figure aria-label="Load"><style>.bar { fill: teal }</style><p class="bar">Half full</p></figure>`;
  const heard = await mounted(body, true);
  expect(await pointed(body, heard, "figure")).toContain(`"Half full", body line 1, under heading`);
});
