import { expect, it } from "vitest";
import { isNewer } from "./versionNotes";

/** A new version's number comes after the listed one (docs/listing-share.md, "A new version"). */
it.each([
  ["1.1.0-beta.10", "1.1.0-beta.9", true],
  ["1.1.0-beta.9", "1.1.0-beta.10", false],
  ["1.1.0", "1.1.0-beta.10", true],
  ["1.1.0-beta.1", "1.1.0", false],
  // A listing's number may be short or lead with a zero, as a strict one may not.
  ["1.2", "1.1.9", true],
  ["1.2.0", "1.2", false],
  ["1.02.1", "1.2.0", true],
  // Preview words no rule orders leave the numbers alone to say.
  ["1.0.1", "1.0.0-beta.01", true],
  ["1.0.0", "1.0.0-beta.01", false],
])("says whether %s comes after %s: %s", (version, was, newer) => {
  expect(isNewer(version, was)).toBe(newer);
});
