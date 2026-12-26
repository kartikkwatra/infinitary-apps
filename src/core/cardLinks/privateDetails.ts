import { createHash } from "node:crypto";
import type { PrivateDetail, PrivateDetailKind } from "@shared/cardLinks";
import type { PrivateDetailFinder } from "@shared/privateDetails";

/**
 * The private details the Share panel finds in a card's words (docs/card-links.md, "The Share panel"), every kind
 * the one list holds (`@shared/privateDetails`). Each is hidden in the copy until the author shows it; a key is never
 * shown.
 */

/** What a hidden detail or word reads as in the copy. */
export const HIDDEN_MARK = "•••••";

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A detail's id: its kind and a digest of its words, the same in every preview of them. */
export function detailId(kind: PrivateDetailKind, text: string): string {
  return `${kind}-${createHash("sha256").update(text).digest("hex").slice(0, 16)}`;
}

/** The details found across texts, one entry per kind and words, with how often each appears. */
export function detailsIn(
  finder: PrivateDetailFinder,
  texts: Iterable<string>,
  shown: ReadonlySet<string>,
): PrivateDetail[] {
  const byId = new Map<string, PrivateDetail>();
  for (const text of texts)
    for (const found of finder.find(text)) {
      const id = detailId(found.kind, found.text);
      const known = byId.get(id);
      if (known) known.count += 1;
      else
        byId.set(id, {
          id,
          kind: found.kind,
          ...(found.kind === "key" ? {} : { text: found.text.slice(0, 400) }),
          count: 1,
          shown: found.kind !== "key" && shown.has(id),
        });
    }
  return [...byId.values()];
}

/**
 * `text` with every detail found hidden unless the author showed it - a key always - and every word the author chose
 * to hide hidden wherever it appears, in any case.
 */
export function hideIn(
  finder: PrivateDetailFinder,
  text: string,
  shown: ReadonlySet<string>,
  words: readonly string[],
): string {
  let out = "";
  let at = 0;
  for (const found of finder.find(text)) {
    if (found.kind !== "key" && shown.has(detailId(found.kind, found.text))) continue;
    out += text.slice(at, found.start) + HIDDEN_MARK;
    at = found.end;
  }
  out += text.slice(at);
  const hidden = words.map((word) => word.trim()).filter(Boolean);
  if (hidden.length === 0) return out;
  const pattern = new RegExp(
    [...hidden]
      .sort((a, b) => b.length - a.length)
      .map(escaped)
      .join("|"),
    "giu",
  );
  return out.replace(pattern, HIDDEN_MARK);
}
