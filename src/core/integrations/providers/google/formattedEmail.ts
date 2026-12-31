import { namesASite, sitesIn } from "./webAddresses";

/**
 * An email that names a website, as the HTML the app hands Gmail's server
 * beside its plain words. In plain text the server puts Google's redirect
 * link where the reader sees the name (google/mcp#69); of a hyperlink it
 * keeps the words and changes only the address behind them. An email that
 * names none stays plain, so Google's server writes it as it always has:
 * then this answers undefined.
 */
export function formattedEmail(body: string): string | undefined {
  if (!namesASite(body)) return undefined;
  let html = "";
  let at = 0;
  for (const { index, words, address } of sitesIn(body)) {
    // i18n-exempt: the person's own words, with markup around them
    html += `${marked(body.slice(at, index))}<a href="${marked(address)}">${marked(words)}</a>`;
    at = index + words.length;
  }
  html += marked(body.slice(at));
  // HTML draws a run of spaces as one, and none at a line's start.
  const spaced = html.replace(/ (?= )/g, "&nbsp;").replace(/(^|<br>) /g, "$1&nbsp;");
  return `<div dir="auto">${spaced}</div>`;
}

function marked(words: string): string {
  return words
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/\t/g, "    ")
    .replace(/\r\n?|\n/g, "<br>");
}
