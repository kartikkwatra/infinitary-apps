import { readFileSync } from "node:fs";
import { join } from "node:path";

const REPO = join(__dirname, "../..");

/** An import of `phoneFile`, by which a run knows that its test files read the phone's generated files. */
const READS_PHONE_FILES =
  /^import\s*\{[^}]*\bphoneFile\b[^}]*\}\s*from\s*"[^"]*\/phoneFiles(?:\.ts)?"/m;

/**
 * Whether any of the test files reads a phone file through `phoneFile`. Vitest's
 * global setup writes the files for such a run (tests/helpers/vitestGlobalSetup.ts),
 * since an install writes none.
 */
export function readPhoneFiles(testFiles: Iterable<string>): boolean {
  for (const file of testFiles) if (READS_PHONE_FILES.test(readFileSync(file, "utf8"))) return true;
  return false;
}

/** The text of one of the phone's generated files, by its path in the repository. */
export function phoneFile(path: string): string {
  try {
    return readFileSync(join(REPO, path), "utf8");
  } catch (error) {
    // A set written before a newer version named this file is whole, and lacks it.
    throw new Error(
      `${path} is not written here. Run node scripts/phone-files.ts, then this test again.`,
      { cause: error },
    );
  }
}
