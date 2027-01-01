import { trimTrailingUrlPunctuation, URL_CJK_MARKS } from "@shared/linkify";

/**
 * The web addresses in an email's plain words, and the redirect link
 * Google's Gmail server stores in place of one (google/mcp#69). What the app
 * links (`formattedEmail.ts`) and what it takes as the approved address
 * (`draftCheck.ts`) both read them here.
 */

// Each pattern starts only where a run of its characters does, or reads a bounded
// scheme, so a long text with no address in it is still read in one pass.
/** An address with its scheme, up to a space, a quote, a backtick or an angle bracket. */
const SCHEMED = /(?<![\p{L}\p{N}])[a-z][a-z0-9+.-]{0,30}:\/\/[^\s<>"`]+/giu;
/** A website's name with no scheme, as a mail program makes a link of it: example.com/page. */
const NAMED_SITE =
  /(?<![\p{L}\p{N}@/._-])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?![\p{L}\p{N}@-])(?::\d+)?(?:[/?#][^\s<>"`]*)?/gu;
const MAILBOX = /(?<![\w.!#$%&'*+=?^{|}~-])[\w.!#$%&'*+=?^{|}~-]+@[\p{L}\p{N}.-]+/gu;

/** The web addresses a text holds, each without the punctuation that ends its sentence. */
export function webAddresses(text: string): string[] {
  return [...text.matchAll(SCHEMED), ...text.matchAll(NAMED_SITE)].map(
    ([address]) => endings(address).at(-1) ?? address,
  );
}

/** The marks any language ends a sentence or a quote with, by Unicode's classes, which leave out the last two. */
const SENTENCE_MARKS = String.raw`\p{Terminal_Punctuation}\p{Quotation_Mark}*…`;
const ENDS_A_SENTENCE = new RegExp(String.raw`[${SENTENCE_MARKS}\p{Close_Punctuation}>]$`, "u");
/** Words written without spaces can follow an address at once: 见example.com吧. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;

/** No sentence closes an address with more marks than this; a longer run is not read further. */
const MOST_ENDINGS = 16;

/**
 * Where an address found in running text may end, longest first: a mail
 * program leaves out the punctuation after it, and programs differ on how
 * much, so each shorter reading is the same address.
 */
function endings(found: string): string[] {
  const all = [found];
  const unspaced = found.search(UNSPACED);
  let text = unspaced > 0 ? found.slice(0, unspaced) : found;
  if (text !== found) all.push(text);
  while (ENDS_A_SENTENCE.test(text) && all.length < MOST_ENDINGS) {
    text = text.slice(0, -1);
    all.push(text);
  }
  return all;
}

/** An address in one spelling: its host lowered, its odd characters escaped. */
function canonical(address: string): string {
  try {
    return new URL(address).href;
  } catch {
    return address;
  }
}

const schemed = (words: string) => (/^https?:\/\//i.test(words) ? words : `http://${words}`);

/** Every address a text holds, as a mail program's link to it may spell or cut it. */
export function addressesHeld(text: string): Set<string> {
  const held = new Set<string>();
  for (const [found] of text.matchAll(SCHEMED))
    for (const address of endings(found)) held.add(canonical(address));
  // A name with no scheme is linked with either.
  for (const [found] of text.matchAll(NAMED_SITE))
    for (const address of endings(found))
      for (const scheme of ["http", "https"]) held.add(canonical(`${scheme}://${address}`));
  for (const [found] of text.matchAll(MAILBOX))
    for (const address of endings(found.replace(/^\W+/, "")))
      held.add(canonical(`mailto:${address.toLowerCase()}`));
  return held;
}

/** As `addressesHeld`, but each website the app links itself (`sitesIn`) counts only whole. */
export function addressesNamed(text: string): Set<string> {
  const named: string[] = [];
  let rest = "";
  let at = 0;
  for (const { index, words, address } of sitesIn(text)) {
    named.push(canonical(address));
    if (address !== words) named.push(canonical(`https://${words}`));
    rest += `${text.slice(at, index)} `;
    at = index + words.length;
  }
  return new Set([...named, ...addressesHeld(rest + text.slice(at))]);
}

export function isHeld(address: string, held: ReadonlySet<string>): boolean {
  if (/^mailto:/i.test(address)) return held.has(canonical(address.toLowerCase()));
  return held.has(canonical(/^[a-z][a-z0-9+.-]*:/i.test(address) ? address : `http://${address}`));
}

/** Whether the words are the whole name of the address, so a reader sees where a link on them leads. */
export function namesAddress(words: string, address: string): boolean {
  const opens = canonical(/^mailto:/i.test(address) ? address.toLowerCase() : address);
  return [words, `http://${words}`, `https://${words}`, `mailto:${words.toLowerCase()}`].some(
    (named) => canonical(named) === opens,
  );
}

/**
 * Whether the email may go out with a link, the app's own (`sitesIn`) or one
 * Google's server makes of a name the app leaves as words. Its HTML and the
 * approval card's line both ask this, so the card says it of every such email.
 */
export function namesASite(text: string): boolean {
  return /https?:\/\//i.test(text) || text.search(NAMED_SITE) !== -1 || sitesIn(text).length > 0;
}

/** A website's name or address as the words hold it, and what it opens. */
export type Site = { index: number; words: string; address: string };

const CJK = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]`;
const HOST_LETTER = String.raw`(?:(?!${CJK})[\p{L}\p{N}-])`;
/**
 * What follows a host, ending where the app's own links do (`URL_IN_TEXT`)
 * except at an apostrophe, which a page's name can hold: /wiki/Rubik's_Cube.
 */
const PAGE = `(?::\\d+)?(?:[/?#][^\\s<>"\`${URL_CJK_MARKS}]*)?`;
/** Neither reading stops inside a name, nor at the account before a host: http://ada:key@example.com. */
const SITE = new RegExp(
  [
    String.raw`(?<!${HOST_LETTER})https?:\/\/(?:${HOST_LETTER}+\.)*${HOST_LETTER}+${PAGE}(?!${HOST_LETTER}|[@_%]|:\S{0,64}@)`,
    String.raw`(?<![@/._]|${HOST_LETTER})(?:${HOST_LETTER}+\.)+(?<ending>${HOST_LETTER}{2,})(?!${HOST_LETTER}|[@_]|\.${HOST_LETTER})${PAGE}`,
  ].join("|"),
  "giu",
);

/** The endings most names with no country's code have; Google's server links any other itself. */
// i18n-exempt: endings of websites' names, not words
const COMMON_ENDINGS = new Set(
  "com org net edu gov mil int info biz app dev blog shop store online site website tech cloud studio design agency art news page xyz club email live world".split(
    " ",
  ),
);
/** Country codes that end a file's name far more often than a website's: README.md. */
// i18n-exempt: country codes, not words
const FILE_ENDINGS = new Set("cc cs md mk ml pl pm ps py rs sh so tf".split(" "));
const COUNTRIES = new Intl.DisplayNames(["en"], { type: "region", fallback: "none" });

function endsASite(ending: string): boolean {
  if (COMMON_ENDINGS.has(ending.toLowerCase())) return true;
  // A capital after a full stop is more often the next sentence: "It is done.It took a day".
  return (
    /^[a-z]{2}$/.test(ending) &&
    !FILE_ENDINGS.has(ending) &&
    COUNTRIES.of(ending.toUpperCase()) !== undefined
  );
}

/**
 * An address without the marks of the sentence around it: those every link
 * of the app leaves out, those of any language, and an underscore where one
 * also opens it (`emphasized`), since an address of its own can end in one.
 */
function withoutSentenceEnd(found: string, emphasized: boolean): string {
  const closing = new RegExp(`[${SENTENCE_MARKS}${emphasized ? "_" : ""}]+$`, "u");
  for (let words = found; ; ) {
    const shorter = trimTrailingUrlPunctuation(words).url.replace(closing, "");
    if (shorter === words) return words;
    words = shorter;
  }
}

/** The websites a text surely names, in order, each up to the end of its address. */
export function sitesIn(text: string): Site[] {
  return [...text.matchAll(SITE)].flatMap(({ 0: found, index, groups }) => {
    const words = withoutSentenceEnd(found, text[index - 1] === "_");
    const ending = groups?.["ending"];
    if (ending !== undefined && !/^www\./i.test(words) && !endsASite(ending)) return [];
    return [{ index, words, address: schemed(words) }];
  });
}

/** Google's redirect link as its Gmail server writes one; the mark `usg` of its other redirects is never there. */
const REDIRECT = /https:\/\/www\.google\.com\/url\?(q=[^&#\s<>"]+)&source=gmail&ust=\d+&sa=E/g;

/**
 * The address a click on Google's redirect link leads to; undefined for any
 * other address. Google's page reads `q` as a query's value, which this
 * decodes the same way: a bare `&` or `#` ends it and `+` is a space, so an
 * address Google did not escape is not the one its link opens.
 */
export function redirectTarget(address: string): string | undefined {
  const [found] = address.matchAll(REDIRECT);
  if (!found || found[0] !== address) return undefined;
  return new URLSearchParams(found[1]).get("q") ?? undefined;
}

/**
 * The stored text with each word of Google's redirect links read as the
 * approved word in the same place, where every link in it opens the very
 * address the approved word names; any other word stays as stored.
 */
export function redirectsRead(approved: string, stored: string): string {
  const wrote = approved.split(/\s+/).filter(Boolean);
  let at = 0;
  return stored.replace(/\S+/g, (word) => {
    const own = wrote[at++];
    return own !== undefined && isRedirected(own, word) ? own : word;
  });
}

function isRedirected(approved: string, stored: string): boolean {
  const links = [...stored.matchAll(REDIRECT)];
  const first = links[0];
  if (!first || !approved.startsWith(stored.slice(0, first.index))) return false;
  const sites = sitesIn(approved);
  let at = first.index;
  for (const [place, link] of links.entries()) {
    const after = stored.slice(link.index + link[0].length, links[place + 1]?.index);
    const ends = nameEnds(approved, sites, at, after, place === links.length - 1);
    const opens = canonical(redirectTarget(link[0]) ?? "");
    const end = ends.find((each) => canonical(schemed(approved.slice(at, each))) === opens);
    if (end === undefined || !approved.startsWith(after, end)) return false;
    at = end + after.length;
  }
  return at === approved.length;
}

/** No name Google rewrites is read past this many places where the words after it could start. */
const MOST_ENDS = 16;

/**
 * Where the website's name that starts at `at` may end, with `after` behind
 * it: where the app's own reading ends it, or, for a name only Google takes
 * for a website's, wherever those words follow.
 */
function nameEnds(
  approved: string,
  sites: readonly Site[],
  at: number,
  after: string,
  last: boolean,
): number[] {
  const own = sites.find(({ index, words }) => index <= at && at < index + words.length);
  if (own) return own.index === at ? [at + own.words.length] : [];
  if (last) return [approved.length - after.length];
  const ends: number[] = [];
  let end = approved.indexOf(after, at + 1);
  while (end !== -1 && ends.length < MOST_ENDS) {
    ends.push(end);
    end = approved.indexOf(after, end + 1);
  }
  return ends;
}
