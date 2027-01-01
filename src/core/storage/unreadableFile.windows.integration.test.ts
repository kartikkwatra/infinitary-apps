import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { assertSavedDataCompatible, openDatabase } from "./db";
import { SavedDataCopyError } from "./temporaryFolder";

// INF-19546 point 3, for outside issue #2897: the message names the real cause. Only Windows
// answers a question about access without reading the file's access list.
describe.runIf(process.platform === "win32")("a saved file a Windows account cannot read", () => {
  it("is named itself, and not the temporary folder", () => {
    const dir = scratchDir("fm-unread-");
    openDatabase(dir).close();
    const path = join(dir, "firstmate.db");
    const temp = join(scratchDir("fm-unread-temp-"), "temp");
    mkdirSync(temp);
    vi.stubEnv("TEMP", temp);
    vi.stubEnv("TMP", temp);
    const icacls = (...args: string[]) => execFileSync("icacls", [path, ...args]);
    icacls("/deny", "*S-1-1-0:(RD)");
    let thrown: unknown = null;
    try {
      assertSavedDataCompatible(dir);
    } catch (error) {
      thrown = error;
    } finally {
      icacls("/remove:d", "*S-1-1-0");
      vi.unstubAllEnvs();
    }
    expect(thrown).toBeInstanceOf(SavedDataCopyError);
    // Whole, so a failure shows the system's own code.
    expect((thrown as SavedDataCopyError).fault).toEqual({
      kind: "file",
      path,
      code: expect.stringMatching(/^(EACCES|EPERM)$/),
      detail: expect.any(String),
    });
  });
});
