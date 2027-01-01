// docs/our-copy.md, "Installing the Mac app": a download is installed only when it matches its
// checksum, into /Applications where the account can write there and ~/Applications where not,
// and every copy the Mac starts is replaced.
import { describe, expect, it } from "vitest";
import { checksumFor, targetsOn } from "../own-main-build/install-mac.mjs";

const installed = "/Applications/Infinitary.app";
const own = "/Users/someone/Applications/Infinitary.app";
const kept = "/Users/someone/Library/Application Support/Infinitary/app/0.8.25/Infinitary.app";

const on = (has: string[], writable: boolean, agentProgram: string | null = null) =>
  targetsOn({
    applications: "/Applications",
    home: "/Users/someone",
    exists: (path: string) => has.includes(path),
    writable: () => writable,
    agentProgram,
  });

describe("installing our Mac build", () => {
  it("takes the installed copy's place, then the Applications folder the account can write", () => {
    expect(on([installed, own], true)).toEqual({ primary: installed, fallback: own, also: [] });
    expect(on([own], true)).toEqual({ primary: own, fallback: null, also: [] });
    expect(on([], true)).toEqual({ primary: installed, fallback: own, also: [] });
    expect(on([], false)).toEqual({ primary: own, fallback: null, also: [] });
  });

  it("replaces a kept copy the work's agent starts as well", () => {
    expect(on([installed], true, `${kept}/Contents/MacOS/Infinitary`).also).toEqual([kept]);
    expect(on([installed], true, `${installed}/Contents/MacOS/Infinitary`).also).toEqual([]);
  });

  it("reads the checksum of the downloaded file alone", () => {
    const sum = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
    const file = `${sum}  Infinitary-0.8.25.1-mac.zip\n`;
    expect(checksumFor(file, "Infinitary-0.8.25.1-mac.zip")).toBe(sum);
    expect(checksumFor(file, "Infinitary-0.8.25.2-mac.zip")).toBeNull();
  });
});
