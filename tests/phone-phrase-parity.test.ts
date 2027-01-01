import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  PHONE_APP_INTENT_MESSAGES,
  PHONE_INFO_PLIST,
  PHONE_INFO_PLIST_MESSAGES,
  PHONE_MESSAGES_PATH,
  PHONE_SHORTCUT_PHRASES,
  PHONE_SHORTCUTS_SWIFT,
} from "../scripts/generate-messages.ts";
import exceptions from "./fixtures/phone-phrase-exceptions.json" with { type: "json" };
import { phoneFile } from "./helpers/phoneFiles";

const ios = "ios/Infinitary";
const android = ["android/app/src/main", "android/kit/src/main"];
const kotlinMessages = `${android[1]}/kotlin/com/getinfinitary/kit/PhoneMessages.generated.kt`;

function* sourceFiles(root: string): Generator<string> {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(path);
    else if (entry.isFile() && !entry.name.includes(".generated.")) yield path;
  }
}

function nativeUsage(
  generated: string,
  paths: Iterable<string>,
  language: "swift" | "kt",
): Set<string> {
  // Both generators ship the whole catalog. Match calls to their original catalog IDs, not to each other’s symbols.
  const ids = new Map<string, string>();
  for (const [, name, id] of generated.matchAll(
    /^\s*(?:public static )?(?:func|fun) `?(\w+)`?\([^\n]*?PhoneWords\.format\("(\w+)"/gm,
  )) {
    if (name && id) ids.set(name, id);
  }
  const catalog = new Set(ids.values());
  const used = new Set<string>();
  for (const path of paths) {
    if (path.endsWith(`.${language}`)) {
      const code = source(path);
      for (const [, name] of code.matchAll(/\bPhoneMessages\s*(?:\.|::)\s*`?(\w+)/g)) {
        const id = name && ids.get(name);
        if (id) used.add(id);
      }
      if (language === "kt")
        for (const [, id] of code.matchAll(/(?<!android\.)\bR\.(?:string|plurals)\.(\w+)/g))
          if (id && catalog.has(id)) used.add(id);
    } else if (
      language === "kt" &&
      path.endsWith(".xml") &&
      !/\/res\/(?:values[^/]*\/strings\.xml|raw\/keep\.xml)$/.test(path)
    ) {
      for (const [, id] of source(path).matchAll(/@(?:string|plurals)\/(\w+)/g))
        if (id && catalog.has(id)) used.add(id);
    }
  }
  return used;
}

function source(path: string): string {
  return readFileSync(path, "utf8").replace(
    /\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|^\s*\/\/[^\n]*/gm,
    "",
  );
}

// INF-10381 part 12: each one-sided native phrase must have a current, named reason in either direction.
it("accounts for every generated phrase used on just one phone", () => {
  const iphone = nativeUsage(
    phoneFile(PHONE_MESSAGES_PATH),
    [
      "InfinitaryApp",
      "InfinitaryKit/Sources",
      "InfinitaryNotifications",
      "InfinitaryWidget",
    ].flatMap((root) => [...sourceFiles(`${ios}/${root}`)]),
    "swift",
  );
  const google = nativeUsage(
    phoneFile(kotlinMessages),
    android.flatMap((root) => [...sourceFiles(root)]),
    "kt",
  );
  const infoPlist = source(PHONE_INFO_PLIST);
  for (const [key, id] of Object.entries(PHONE_INFO_PLIST_MESSAGES))
    if (infoPlist.includes(`<key>${key}</key>`)) iphone.add(id);
  const shortcuts = source(PHONE_SHORTCUTS_SWIFT);
  for (const id of PHONE_APP_INTENT_MESSAGES) if (shortcuts.includes(`"${id}"`)) iphone.add(id);
  // The generator checks these spoken phrases against the Shortcuts source before it writes their tables.
  for (const id of PHONE_SHORTCUT_PHRASES) iphone.add(id);

  const gaps: string[] = [];
  for (const [side, own, other] of [
    ["ios", iphone, google],
    ["android", google, iphone],
  ] as const) {
    const reasons = new Map<string, string>();
    for (const { reason, phrases } of exceptions[side]) {
      for (const id of phrases) {
        if (reasons.has(id)) gaps.push(`${side}: ${id} has more than one exception`);
        if (!own.has(id) || other.has(id)) gaps.push(`${side}: ${id} no longer needs an exception`);
        reasons.set(id, reason);
      }
    }
    for (const id of [...own].sort()) {
      if (!other.has(id) && !reasons.get(id)?.trim())
        gaps.push(`${side}: ${id} has no counterpart or reason`);
    }
  }
  expect(iphone.size, "iOS generated phrase references must be readable").toBeGreaterThan(0);
  expect(google.size, "Android generated phrase references must be readable").toBeGreaterThan(0);
  expect(gaps).toEqual([]);
});
