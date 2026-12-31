import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { placeLocalityChallenge } from "../devices/locality";
import { windowsPowerShell, windowsPowerShellEnv } from "../storage/ownerOnly";
import { FileReach, protectedPlaces } from "./fileReach";
import { readsThisDisk } from "./sameDisk";

/**
 * The folder a home on Windows leaves for every account of the PC to read
 * (docs/files/another-user.md, "How the home knows"). Only a real Windows
 * gives that folder its rights.
 */

/** Windows' own number for its Users group, which every account of the PC is in. */
const USERS = "S-1-5-32-545";
/** `FileSystemRights.Read`. */
const READ = 0x20089;

/** What each of `folder`'s allowing entries gives the Users group, as Windows counts rights. */
function rightsOfUsers(folder: string): number[] {
  const script = `(Get-Acl -LiteralPath $env:LEFT_FOLDER).GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) |
    Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -eq '${USERS}' } |
    ForEach-Object { [int]$_.FileSystemRights }`;
  const said = execFileSync(
    windowsPowerShell(),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { env: { ...windowsPowerShellEnv(process.env), LEFT_FOLDER: folder }, encoding: "utf8" },
  );
  return said.split(/\s+/).filter(Boolean).map(Number);
}

describe.runIf(process.platform === "win32")("the folder a Windows home leaves", () => {
  it("is one every account of the PC may read, that a computer on the PC lists, and does not stay", async () => {
    const home = scratchDir("infinitary-same-disk-windows-");
    const reach = new FileReach({
      home,
      protectedPlaces: protectedPlaces({ userData: join(home, "infinitary"), home }),
      stagingDir: join(home, "set-aside"),
    });
    const left: string[] = [];
    const list = (folder: string) => {
      left.push(folder);
      expect(rightsOfUsers(folder).some((rights) => (rights & READ) === READ)).toBe(true);
      expect(rightsOfUsers(join(folder, "here")).some((rights) => (rights & READ) === READ)).toBe(
        true,
      );
      return reach.answer("inf:files:list", [{ path: folder }]);
    };
    expect(await readsThisDisk(list)).toBe(true);
    expect(left).toHaveLength(1);
    expect(existsSync(left[0] ?? "")).toBe(false);
    expect(existsSync(dirname(left[0] ?? ""))).toBe(true);
    const gone = () => {
      const challenge = placeLocalityChallenge();
      challenge.dispose();
      return challenge;
    };
    expect(
      await readsThisDisk((folder) => reach.answer("inf:files:list", [{ path: folder }]), gone),
    ).toBe(false);
  }, 60_000);
});
