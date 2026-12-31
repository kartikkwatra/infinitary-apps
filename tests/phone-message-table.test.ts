import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { wordsReach } from "../scripts/affected-phone";
import { compileCatalogs, PHONE_MESSAGES_PATH, readCatalogs } from "../scripts/generate-messages";
import { phoneFileOwners } from "../scripts/phone-part-owners";

// INF-6223's answer (the captain's "Run only the phone parts that read a changed word"), on the messages file as the
// compiler writes it: a chooser that cannot read a line of its table of fills sends every new message to every part.
it("sends a changed message to the owners of the Swift file that calls it, its line in the table of fills included", () => {
  // The sheet that names another computer's address gives its placeholder a blank, which changes the message's function
  // and its line in the table.
  const sheet = "ios/Infinitary/InfinitaryApp/PhoneReachAnother.swift";
  const catalog = readCatalogs().en!;
  const lines = (en: string) => compileCatalogs({ en }).phone[PHONE_MESSAGES_PATH]!.split("\n");
  const before = lines(catalog);
  const after = lines(
    JSON.stringify({ ...JSON.parse(catalog), phoneReachPlaceholder: "Address of {name}" }),
  );
  const changed = after.flatMap((line, at) => (line === before[at] ? [] : [at]));
  expect(changed).toHaveLength(2);
  const diff = [
    `--- a/${PHONE_MESSAGES_PATH}`,
    `+++ b/${PHONE_MESSAGES_PATH}`,
    ...changed.flatMap((at) => [`@@ -${at + 1} +${at + 1} @@`, `-${before[at]}`, `+${after[at]}`]),
  ].join("\n");
  const sources = new Map([[sheet, readFileSync(sheet, "utf8")]]);
  expect(wordsReach(diff, after.join("\n"), sources, PHONE_MESSAGES_PATH)).toEqual(
    phoneFileOwners(sheet),
  );
});
