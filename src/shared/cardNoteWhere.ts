import { ElementType, parseDocument } from "htmlparser2";
import { cardBodyHtml, cardBodyMarkup } from "./cardBodyMarkup";
import { ELEMENT_TYPES, HEADING_TAGS, NON_COPY } from "./cardHeadings";
import {
  BODY_PART_START,
  type CardNote,
  NOTE_SETTINGS_MAX,
  NOTE_WHERE_PHRASE_MAX,
  type NoteDrawn,
  type NoteWhere,
} from "./cardNotes";
import { notePartIn, withoutQuestionWords } from "./cardNoteTargets";
import { cardNoteParts } from "./cardParts";
import { wordSaidBody } from "./i18n/said";
import { scriptKind } from "./plugins/frameBodyGuard";

/** The excerpt the frame keeps of a pick (`frameAnnotationScript.ts`, `excerpt: text.slice(0,240)`). */
const EXCERPT_MAX = 240;

/** The elements a person reads as one line or label around picked words. */
const LINE_TAGS = new Set([
  "label",
  "legend",
  "summary",
  "li",
  "dt",
  "dd",
  "td",
  "th",
  "p",
  "caption",
  "figcaption",
  "button",
  "option",
  "pre",
  "blockquote",
  ...HEADING_TAGS,
]);

const QUESTION_ROLES = new Set(["group", "radiogroup"]);

const PICTURE_TAGS = new Set(["img", "svg"]);

type Node = {
  type: string;
  data?: string;
  name?: string;
  attribs?: Record<string, string>;
  children?: Node[];
  parent?: Node | null;
};

/** One drawing of the card, read for a note: its part there, and whether a script of the card's own runs in it. */
type Reading = { body: string; start: number; part: Node; texts: Node[]; scripted: boolean };

/** The card a note was made on: its saved body, and who wrote it (only the host draws run rows). */
export type NoteWhereBody = { body: string; author?: string };

/**
 * Where a card note sits, in words, read from the body the captain answered as the card's frame
 * draws it: `cardBodyMarkup` over `cardBodyHtml`, its app runs worded in English or in the app's
 * language, whose part text the frame counts a note's characters in, text node by text node in
 * document order. A pick the body does not hold, on a card whose own script draws, was drawn by
 * that script, so its place is what the frame showed around it. Undefined for a page note, which
 * names its own place, and for a note whose part names nothing beyond its own words.
 */
export function noteWhere(card: NoteWhereBody, note: CardNote): NoteWhere | undefined {
  if (note.page) return undefined;
  // The window draws a plain-text body as paragraphs and words the app's own runs in its language;
  // a view that words nothing draws them in English, so either reading may hold the excerpt.
  const shown = cardBodyHtml(card.body);
  const worded = wordSaidBody(shown);
  const readings = [{ body: shown, at: (offset: number) => offset }];
  if (worded.body !== shown) readings.push(worded);
  let reading: Reading | undefined;
  let missed: Reading | undefined;
  for (const { body, at } of readings) {
    const start = notePartIn(cardNoteParts(body), note, at);
    if (start === undefined) continue;
    const document = parseDocument(cardBodyMarkup(body).html, { decodeEntities: true });
    const part =
      start === BODY_PART_START
        ? { type: ElementType.Tag, name: "body", children: document.children as Node[] }
        : findTarget(document.children as Node[], String(start));
    if (!part) continue;
    const read = {
      body,
      start,
      part,
      texts: partTexts(part),
      scripted: runsScript(document.children as Node[]),
    };
    missed ??= read;
    if (!landsOnExcerpt(read, note)) continue;
    reading = read;
    break;
  }
  if (!reading)
    return missed?.scripted
      ? drawnWhere(missed, note)
      : { found: false, why: missed ? "moved" : "gone" };
  const { body, start, part, texts, scripted } = reading;
  // The text node the picked words start in. A start at a node's very end opens the next node's
  // words, so the place is read there, though the frame's own boundary rule paints from the end.
  let at: { node: Node; offset: number } | undefined;
  if (note.span) {
    let remaining = note.span.start;
    for (const node of texts) {
      const length = (node.data ?? "").length;
      if (remaining < length || (remaining === length && node === texts.at(-1))) {
        at = { node, offset: remaining };
        break;
      }
      remaining -= length;
    }
    if (!at) return { found: false, why: "moved" };
  }
  const holder = at ? nearestLine(at.node, part) : undefined;
  const line = holder ? lineWords(holder, at as { node: Node; offset: number }) : undefined;
  const from = at?.node ?? (note.place && pictureIn(part, note.place.picture)) ?? part;
  const question = questionAbove(from, part);
  const heading = question ? undefined : headingAbove(from, part, body, start);
  const row = card.author === "host" ? runRow(from) : undefined;
  // A whole preview is found by its first words, however much its script drew after them, so what it is and is set
  // to are named beside its saved place.
  const preview = scripted && !question && !note.span && note.drawn ? partName(part) : undefined;
  const words = {
    ...(line && line !== collapse(note.excerpt) ? { line } : {}),
    ...(question ? { question } : {}),
    ...(heading ? { heading } : {}),
    ...(preview && preview !== collapse(note.excerpt) ? { part: preview } : {}),
    ...(preview ? settingsTold(note.drawn) : {}),
    ...(row ? { row } : {}),
  };
  // A place with nothing to name beyond the part's own words adds nothing to the line.
  return Object.keys(words).length ? { found: true, ...words } : undefined;
}

/**
 * Where a pick the card's own script drew sits: what the frame showed around it, each phrase bounded
 * again since a view sent it, else the part of the saved body it sits in. Nothing here ever fills
 * `row`, which names the app's own run card.
 */
function drawnWhere({ body, start, part }: Reading, note: CardNote): NoteWhere {
  const told = note.drawn;
  const phrase = (words: string | undefined) => (words ? bounded(words) : undefined);
  const name = phrase(told?.part) ?? partName(part);
  const heading = phrase(told?.heading) ?? headingAbove(part, part, body, start);
  const line = phrase(told?.line);
  const around = {
    ...(line && line !== collapse(note.excerpt) ? { line } : {}),
    ...present({
      on: phrase(told?.on),
      picture: phrase(told?.picture),
      control: phrase(told?.control),
      question: phrase(told?.question),
    }),
    ...settingsTold(told),
  };
  const within = present({ heading, part: name });
  return told && Object.keys({ ...around, ...within }).length
    ? { found: true, drawn: true, ...around, ...within }
    : { found: false, why: "moved", drawn: true, ...within };
}

/** What the frame said its controls were set to, each bounded again since a view sent it. */
function settingsTold(told: NoteDrawn | undefined): { settings?: string[] } {
  const settings = (told?.settings ?? [])
    .slice(0, NOTE_SETTINGS_MAX)
    .flatMap((each) => bounded(each) ?? []);
  return settings.length ? { settings } : {};
}

/** Only the phrases that say something. */
function present<K extends string>(phrases: Record<K, string | undefined>): { [P in K]?: string } {
  return Object.fromEntries(Object.entries(phrases).filter(([, words]) => words)) as {
    [P in K]?: string;
  };
}

/** The name a part of the saved body carries: its own label, else its own caption, never one of a figure inside it. */
function partName(part: Node): string | undefined {
  const label = bounded(part.attribs?.["aria-label"] ?? "");
  if (label) return label;
  const caption = (part.children ?? []).find((child) => tag(child) === "figcaption");
  return caption ? bounded(textOf(caption)) : undefined;
}

function runsScript(nodes: readonly Node[]): boolean {
  return nodes.some(
    (node) =>
      (tag(node) === "script" && scriptKind(node.attribs ?? {}) !== null) ||
      runsScript(node.children ?? []),
  );
}

/**
 * Each note as it is kept and sent: with none of a place's own words, and its place stamped from
 * the body shown and what the frame showed around a script-drawn pick, a stamp it arrived with
 * replaced.
 */
export function withNoteWhere(card: NoteWhereBody, notes: readonly CardNote[]): CardNote[] {
  return notes.map((sent) => {
    const { where: _sent, ...note } = withoutQuestionWords(card.body, sent);
    const where = noteWhere(card, note);
    const { drawn: _drawn, ...kept } = note;
    return where ? { ...kept, where } : kept;
  });
}

function findTarget(nodes: readonly Node[], start: string): Node | undefined {
  for (const node of nodes) {
    if (!ELEMENT_TYPES.has(node.type)) continue;
    if (node.attribs?.["data-inf-target"] === start || node.attribs?.["data-inf-words"] === start)
      return node;
    const found = findTarget(node.children ?? [], start);
    if (found) return found;
  }
  return undefined;
}

/** A part's text nodes as the frame counts them (`annotationTexts`): the whole body's start at its first words. */
function partTexts(part: Node): Node[] {
  const texts = textNodes(part);
  if (tag(part) !== "body") return texts;
  const first = texts.findIndex((node) => node.data?.trim());
  return first < 0 ? [] : texts.slice(first);
}

/** The text nodes a person can read, in document order: never a script's, a style's or a template's. */
function textNodes(node: Node): Node[] {
  if (node.type === ElementType.Text) return [node];
  if (!ELEMENT_TYPES.has(node.type) || NON_COPY.has(node.name?.toLowerCase() ?? "")) return [];
  return (node.children ?? []).flatMap(textNodes);
}

function textOf(node: Node): string {
  return textNodes(node)
    .map((text) => text.data ?? "")
    .join("");
}

/** Every element in a node, itself first, in document order, never inside a template. */
function elements(node: Node): Node[] {
  if (!ELEMENT_TYPES.has(node.type) || tag(node) === "template") return [];
  return [node, ...(node.children ?? []).flatMap(elements)];
}

/**
 * The picture a place marks (`withPart`, `framePictureScript.ts`): the part itself, or which of its
 * pictures and drawings, counted from 1, never a drawing inside another.
 */
function pictureIn(part: Node, of: number | undefined): Node | undefined {
  if (of === undefined) return PICTURE_TAGS.has(tag(part)) ? part : undefined;
  const drawings = new Set<Node>();
  return elements(part).filter((el) => {
    if (el.parent && drawings.has(el.parent)) {
      drawings.add(el);
      return false;
    }
    if (tag(el) === "svg") drawings.add(el);
    return el !== part && PICTURE_TAGS.has(tag(el));
  })[of - 1];
}

/** Whether the saved body's own picture is the one marked, by the words the viewer quotes for it. */
function landsOnPicture(part: Node, note: CardNote): boolean {
  const picture = note.place && pictureIn(part, note.place.picture);
  if (!picture) return false;
  let figure: Node | null | undefined = picture;
  while (figure && tag(figure) !== "figure") figure = figure.parent;
  const caption = figure && elements(figure).find((el) => tag(el) === "figcaption");
  const said =
    tag(picture) === "img"
      ? (picture.attribs?.alt ?? "")
      : collapse(
          caption
            ? textOf(caption)
            : figure?.attribs?.["aria-label"] || (picture.attribs?.["aria-label"] ?? ""),
        );
  return (said || note.kind).slice(0, EXCERPT_MAX) === note.excerpt;
}

/**
 * A whole table row's words as the frame reads them (`annotationWords`, `frameAnnotationScript.ts`):
 * each cell's words apart, its spaces collapsed, joined by a middle dot.
 */
function rowWords(row: Node): string {
  return (row.children ?? [])
    .filter((cell) => tag(cell) === "td" || tag(cell) === "th")
    .map((cell) =>
      collapse(
        textNodes(cell)
          .map((node) => node.data ?? "")
          .join(""),
      ),
    )
    .filter(Boolean)
    .join(" · ");
}

/** What the frame quotes for a part with no words (`pickAnnotation`, `frameAnnotationScript.ts`). */
function emptyPartWords(part: Node): string[] {
  const { alt, "aria-label": label } = part.attribs ?? {};
  // i18n-exempt: the word the frame itself sends, compared and never shown
  return [alt, label, "Picture"].flatMap((words) => (words ? [words.slice(0, EXCERPT_MAX)] : []));
}

function landsOnExcerpt({ texts, part, scripted }: Reading, note: CardNote): boolean {
  const drawn = texts.map((node) => node.data ?? "").join("");
  if (landsOnPicture(part, note)) return true;
  // A view a version behind sends a whole row's words run together, so either reading names the row.
  if (!note.span)
    return (
      // A part with no words of its own is quoted by its name, unless the card's script filled it.
      (!drawn && (!scripted || emptyPartWords(part).includes(note.excerpt))) ||
      drawn.slice(0, EXCERPT_MAX) === note.excerpt ||
      (tag(part) === "tr" && rowWords(part).slice(0, EXCERPT_MAX) === note.excerpt)
    );
  const { start, end, endPart } = note.span;
  if (start > drawn.length) return false;
  // A range ending in a later part reads on past this one, so this part's tail opens the excerpt. A pick starts on
  // a word, so a tail with none is a part the card's script filled.
  if (endPart !== undefined) {
    const tail = drawn.slice(start);
    return tail.trim() !== "" && note.excerpt.startsWith(tail.slice(0, EXCERPT_MAX));
  }
  return end <= drawn.length && drawn.slice(start, end).slice(0, EXCERPT_MAX) === note.excerpt;
}

function tag(node: Node | null | undefined): string {
  return node && ELEMENT_TYPES.has(node.type) ? (node.name?.toLowerCase() ?? "") : "";
}

function nearestLine(node: Node, part: Node): Node | undefined {
  for (let el = node.parent; el; el = el.parent) {
    if (LINE_TAGS.has(tag(el))) return el;
    if (el === part) return undefined;
  }
  return undefined;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function bounded(text: string): string | undefined {
  const words = collapse(text);
  if (!words) return undefined;
  return words.length <= NOTE_WHERE_PHRASE_MAX
    ? words
    : `${words.slice(0, NOTE_WHERE_PHRASE_MAX - 1).trimEnd()}…`;
}

/** The line's words, cut around the picked words when the line is longer than a phrase. */
function lineWords(line: Node, at: { node: Node; offset: number }): string | undefined {
  let before = "";
  let after = "";
  let past = false;
  for (const node of textNodes(line)) {
    const text = node.data ?? "";
    if (node === at.node) {
      before += text.slice(0, at.offset);
      after += text.slice(at.offset);
      past = true;
    } else if (past) after += text;
    else before += text;
  }
  const head = before.replace(/\s+/g, " ").trimStart();
  const words = `${head}${after.replace(/\s+/g, " ")}`.trimEnd();
  if (!words) return undefined;
  const max = NOTE_WHERE_PHRASE_MAX;
  if (words.length <= max) return words;
  // Some words before the pick, so the reader sees what leads into it; the rest after.
  const from = Math.max(0, Math.min(head.length - 40, words.length - (max - 2)));
  const cut = words.slice(from, from + max - 2).trim();
  return `${from > 0 ? "…" : ""}${cut}${from + max - 2 < words.length ? "…" : ""}`;
}

function isQuestion(el: Node): boolean {
  const name = tag(el);
  if (name === "fieldset") return true;
  const role = el.attribs?.role?.trim().toLowerCase();
  return role !== undefined && QUESTION_ROLES.has(role);
}

/** The question the words sit in: its legend, or the name its group carries. */
function questionAbove(node: Node, part: Node): string | undefined {
  for (let el: Node | null | undefined = node === part ? part : node.parent; el; el = el.parent) {
    if (ELEMENT_TYPES.has(el.type) && isQuestion(el)) {
      const legend = (el.children ?? []).find((child) => tag(child) === "legend");
      const named = legend
        ? textNodes(legend)
            .map((text) => text.data ?? "")
            .join("")
        : (el.attribs?.["aria-label"] ?? "");
      const words = bounded(named);
      if (words) return words;
    }
    if (el === part) break;
  }
  return undefined;
}

/**
 * The heading over the words: the last one before them inside their part, else the heading the
 * part sits under in the body (`NavigationPart.area`).
 */
function headingAbove(node: Node, part: Node, body: string, start: number): string | undefined {
  let last: Node | undefined;
  const walk = (el: Node): boolean => {
    if (el === node) return true;
    if (HEADING_TAGS.has(tag(el))) last = el;
    if (!ELEMENT_TYPES.has(el.type) || tag(el) === "template") return false;
    return (el.children ?? []).some(walk);
  };
  if (node !== part) walk(part);
  if (last)
    return bounded(
      textNodes(last)
        .map((text) => text.data ?? "")
        .join(""),
    );
  const area = cardNoteParts(body).find((candidate) => candidate.start === start)?.area;
  return area && area.start !== start ? bounded(area.label) : undefined;
}

/** On the app's run card, the row the words sit in: the task and card its head names. */
function runRow(node: Node): NonNullable<Extract<NoteWhere, { found: true }>["row"]> | undefined {
  for (let el: Node | null | undefined = node; el; el = el.parent) {
    const card = el.attribs?.["data-inf-run-row"];
    if (card === undefined) continue;
    const head = (el.children ?? []).find((child) => classes(child).has("inf-ask-head"));
    const text = (name: string) => {
      const span = (head?.children ?? []).find((child) => classes(child).has(name));
      return span
        ? bounded(
            textNodes(span)
              .map((t) => t.data ?? "")
              .join(""),
          )
        : undefined;
    };
    const title = text("inf-ask-name");
    const task = text("inf-mono");
    if (!card || !title || !task) return undefined;
    return { card: card.slice(0, NOTE_WHERE_PHRASE_MAX), task, title };
  }
  return undefined;
}

function classes(node: Node): Set<string> {
  return new Set((node.attribs?.class ?? "").split(/\s+/).filter(Boolean));
}
