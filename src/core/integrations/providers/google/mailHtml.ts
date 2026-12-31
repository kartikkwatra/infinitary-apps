/**
 * A mail's HTML part, read by the app's own process: a sender, or Google's
 * server, wrote it, so every reading here is one pass over the text that no
 * unclosed tag can slow.
 */

/** Elements whose content is not words a person reads. */
const UNREAD = new Set(["script", "style", "head"]);
const LINE_ENDS = new Set([
  "br",
  "/p",
  "/div",
  "/tr",
  "/li",
  "/h1",
  "/h2",
  "/h3",
  "/h4",
  "/h5",
  "/h6",
]);
const TAG_NAME = /\/?[a-z][a-z0-9]*/y;

/**
 * HTML's words with its tags dropped, in one pass over the text: a sender
 * writes the HTML, and the app's own process reads it, so no unclosed tag
 * may make the reading slower than the message is long. A `<` that never
 * closes is text; script, style and head go whole, and one that never
 * closes goes as a tag alone.
 */
export function htmlText(html: string): string {
  // Only A-Z lowered, so each index into it is the same place in the HTML.
  const lower = html.replace(/[A-Z]+/g, (letters) => letters.toLowerCase());
  const neverClosed = new Set<string>();
  let words = "";
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    const close = open === -1 ? -1 : html.indexOf(">", open);
    if (close === -1) return words + html.slice(at);
    words += html.slice(at, open);
    at = close + 1;
    TAG_NAME.lastIndex = open + 1;
    const name = TAG_NAME.exec(lower)?.[0] ?? "";
    if (LINE_ENDS.has(name)) words += "\n";
    if (!UNREAD.has(name) || neverClosed.has(name)) continue;
    const after = closingEnd(lower, name, at);
    if (after === -1) neverClosed.add(name);
    else at = after + 1;
  }
  return words;
}

/** Where the element's closing tag (`</head>`, never `</header>`) ends from `from` on; -1 when it never closes. */
function closingEnd(lower: string, name: string, from: number): number {
  const tag = `</${name}`;
  let end = lower.indexOf(tag, from);
  while (end !== -1 && /[a-z0-9]/.test(lower[end + tag.length] ?? ""))
    end = lower.indexOf(tag, end + 1);
  return end === -1 ? -1 : lower.indexOf(">", end);
}

const ENTITY = /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(nbsp|lt|gt|quot|apos|amp));/gi;
const NAMED: Record<string, string> = {
  nbsp: " ",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  amp: "&",
};

/** Text with its character references read, each once, so `&amp;lt;` stays the words `&lt;`. */
export function entitiesRead(text: string): string {
  return text.replace(ENTITY, (whole, decimal?: string, hex?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    const point = decimal ? Number(decimal) : Number.parseInt(hex ?? "", 16);
    return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });
}

/** Each tag of the HTML from `from` on, by where it starts and ends, its name lowered. */
function* tagsOf(html: string, from = 0): Generator<{ start: number; end: number; name: string }> {
  let start = html.indexOf("<", from);
  while (start !== -1) {
    const close = html.indexOf(">", start);
    const end = close === -1 ? html.length : close + 1;
    const name = /^<\/?[a-z][a-z0-9]*/i.exec(html.slice(start, start + 32))?.[0] ?? "";
    yield { start, end, name: name.slice(1).toLowerCase() };
    start = html.indexOf("<", end);
  }
}

/** One attribute and its value; a quote that never closes runs to the tag's end, so no value is missed. */
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^\s"'<>]+)))?/g;

function attributesOf(tag: string): [name: string, value: string][] {
  return [...tag.replace(/^<\/?[^\s/>]*/, "").matchAll(ATTRIBUTE)].map((found) => [
    (found[1] ?? "").toLowerCase(),
    entitiesRead(found[2] ?? found[3] ?? found[4] ?? "").trim(),
  ]);
}

/** Attributes that send a mail's reader, or their mail app, to the address they hold. */
const ADDRESSED = new Set([
  "href",
  "xlink:href",
  "src",
  "srcset",
  "background",
  "poster",
  "action",
  "formaction",
  "cite",
  "ping",
]);

/** An address a tag holds; `words` is what a reader clicks when the tag is a hyperlink. */
export type HtmlAddress = { address: string; words?: string };

/** Every address the HTML's tags hold, in order. */
export function htmlAddresses(html: string): HtmlAddress[] {
  const tags = [...tagsOf(html)];
  return tags.flatMap(({ start, end, name: tag }, index) => {
    const addresses = attributesOf(html.slice(start, end)).flatMap(([name, value]) => {
      if (name === "style")
        return [...value.matchAll(/url\(\s*["']?([^"')]*)/gi)].map((url) => url[1] ?? "");
      return value && ADDRESSED.has(name) ? [value] : [];
    });
    if (tag !== "a") return addresses.map((address) => ({ address }));
    // A second hyperlink ends an open one, as a browser reads them.
    let next = index + 1;
    while (next < tags.length && !["a", "/a"].includes(tags[next]?.name ?? "")) next += 1;
    const words = entitiesRead(htmlText(html.slice(end, tags[next]?.start)))
      .replace(/\s+/g, " ")
      .trim();
    return addresses.map((address) => ({ address, words }));
  });
}

/** The classes Gmail and its MCP server put on the quote of the mail a reply answers. */
const QUOTE_CLASSES = new Set(["gmail_extra", "gmail_quote", "gmail_quote_container"]);

/**
 * A reply's HTML without Gmail's quote of the mail it answers, and whether
 * it holds one: the first element Gmail marks as the quote, up to its own
 * closing tag. The app puts no class on a body it writes, so no such mark is
 * its own.
 */
export function withoutQuote(html: string): { own: string; quoted: boolean } {
  let open: { start: number; name: string; depth: number } | undefined;
  for (const { start, end, name } of tagsOf(html)) {
    if (!open) {
      const marked = attributesOf(html.slice(start, end)).some(
        ([attribute, value]) =>
          attribute === "class" && value.split(/\s+/).some((one) => QUOTE_CLASSES.has(one)),
      );
      if (marked && !name.startsWith("/")) open = { start, name, depth: 1 };
      continue;
    }
    if (name === open.name) open.depth += 1;
    else if (name === `/${open.name}`) open.depth -= 1;
    if (open.depth === 0) return { own: html.slice(0, open.start) + html.slice(end), quoted: true };
  }
  return open ? { own: html.slice(0, open.start), quoted: true } : { own: html, quoted: false };
}
