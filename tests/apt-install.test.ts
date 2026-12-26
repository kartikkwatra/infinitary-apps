import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { scratchDir } from "./helpers/scratchDirs";

// Journeys run 44472083618's part 5 on the PC's job image, whose packages
// already held every one of the Linux desktop's: the step still refreshed the
// package lists (12.4 MB at 33 kB/s) and upgraded libgbm1, pulling 28.5 MB of
// Mesa's graphics libraries, and the step's ten minutes ran out before any
// test ran (docs/testing.md, "The runner's automatic updates").
const DESKTOP = ["xvfb", "xdotool", "libgtk-3-0", "libnss3", "libasound2t64", "libgbm1"];

// apt-get's simulated install of those packages with --no-upgrade on that
// image, in the C locale: every package is there, so its plan has no step.
const ALL_THERE = [
  "NOTE: This is only a simulation!",
  "Reading package lists...",
  "Building dependency tree...",
  "Reading state information...",
  "Note, selecting 'libgtk-3-0t64' instead of 'libgtk-3-0'",
  "Skipping xvfb, it is already installed and upgrade is not set.",
  "Skipping libgbm1, it is already installed and upgrade is not set.",
  "0 upgraded, 0 newly installed, 0 to remove and 7 not upgraded.",
].join("\n");

// The same plan on an image without xdotool: it unpacks two packages.
const XDOTOOL_MISSING = [
  "NOTE: This is only a simulation!",
  "The following NEW packages will be installed:",
  "  libxdo3 xdotool",
  "0 upgraded, 2 newly installed, 0 to remove and 7 not upgraded.",
  "Inst libxdo3 (1:3.20160805.1-5build1 Ubuntu:24.04/noble [amd64])",
  "Inst xdotool (1:3.20160805.1-5build1 Ubuntu:24.04/noble [amd64])",
  "Conf libxdo3 (1:3.20160805.1-5build1 Ubuntu:24.04/noble [amd64])",
  "Conf xdotool (1:3.20160805.1-5build1 Ubuntu:24.04/noble [amd64])",
].join("\n");

// Alpha run 238's Ubuntu 26.04 host job: the image's Microsoft source refused
// every refresh with 403 for minutes, and apt-get update failed with status
// 100 each time, though installing the alpha's .deb reads only Ubuntu's own
// archive (docs/testing.md, "The runner's automatic updates").
const MICROSOFT_REFUSES = [
  "Get:1 file:/etc/apt/apt-mirrors.txt Mirrorlist [152 B]",
  "Hit:2 http://us-west-2.ec2.archive.ubuntu.com/ubuntu resolute InRelease",
  "Hit:3 http://us-west-2.ec2.archive.ubuntu.com/ubuntu resolute-updates InRelease",
  "Hit:4 http://us-west-2.ec2.archive.ubuntu.com/ubuntu resolute-backports InRelease",
  "Hit:5 http://us-west-2.ec2.archive.ubuntu.com/ubuntu resolute-security InRelease",
  "Err:6 https://packages.microsoft.com/ubuntu/26.04/prod resolute InRelease",
  "  403  Forbidden [IP: 13.107.246.70 443]",
  "Reading package lists...",
  "E: Failed to fetch https://packages.microsoft.com/ubuntu/26.04/prod/dists/resolute/InRelease  403  Forbidden [IP: 13.107.246.70 443]",
  "E: The repository 'https://packages.microsoft.com/ubuntu/26.04/prod resolute InRelease' is no longer signed.",
].join("\n");

// GitHub's hosted Ubuntu 26.04 image's own sources, which Ubuntu keeps apart
// from the sources the image's maker adds in the same folder.
const UBUNTU_SOURCES = [
  "Types: deb",
  "URIs: mirror+file:/etc/apt/apt-mirrors.txt",
  "Suites: resolute resolute-updates resolute-backports",
  "Components: main universe restricted multiverse",
  "Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg",
  "",
  "Types: deb",
  "URIs: mirror+file:/etc/apt/apt-mirrors.txt",
  "Suites: resolute-security",
  "Components: main universe restricted multiverse",
  "Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg",
].join("\n");

function install(
  args: string[],
  plan: { output: string; status: number },
  machine: { microsoftRefuses?: boolean } = {},
) {
  const root = scratchDir("inf-apt-install-");
  const bin = join(root, "bin");
  const calls = join(root, "calls");
  const sources = join(root, "ubuntu.sources");
  mkdirSync(bin);
  writeFileSync(calls, "");
  writeFileSync(sources, UBUNTU_SOURCES);
  // Stand-ins record each command. sudo writes no system file and takes the
  // daily lock at once; apt-get replays the simulated plan, refreshes the
  // lists with one line and installs nothing. On a machine whose Microsoft
  // source refuses, a refresh that reads more than Ubuntu's own sources
  // replays run 238's failure.
  writeFileSync(
    join(bin, "sudo"),
    [
      "#!/bin/bash",
      'case "$1" in',
      '  tee) echo "sudo $*" >> "$CALLS"; cat > /dev/null ;;',
      '  flock) echo "sudo $*" >> "$CALLS" ;;',
      '  *) echo "sudo $1" >> "$CALLS"; exec "$@" ;;',
      "esac",
    ].join("\n"),
    { mode: 0o755 },
  );
  writeFileSync(
    join(bin, "apt-get"),
    [
      "#!/bin/bash",
      'echo "apt-get $*" >> "$CALLS"',
      'case " $* " in',
      '  *" --simulate "*) printf "%s\\n" "$PLAN"; exit "$PLAN_STATUS" ;;',
      '  *" update "*)',
      '    case "$MICROSOFT_REFUSES $* " in',
      '      "1 "*" Dir::Etc::SourceParts=- "* | "0 "*) echo "Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease" ;;',
      '      *) printf "%s\\n" "$REFUSED"; exit 100 ;;',
      "    esac ;;",
      "esac",
    ].join("\n"),
    { mode: 0o755 },
  );
  const result = spawnSync("bash", ["scripts/apt-install.sh", ...args], {
    encoding: "utf8",
    env: {
      ...hostEnv(),
      PATH: `${bin}:${hostEnv().PATH}`,
      CALLS: calls,
      PLAN: plan.output,
      PLAN_STATUS: String(plan.status),
      UBUNTU_SOURCES: sources,
      MICROSOFT_REFUSES: machine.microsoftRefuses ? "1" : "0",
      REFUSED: MICROSOFT_REFUSES,
    },
  });
  return {
    ...result,
    calls: readFileSync(calls, "utf8").trim().split("\n"),
    refresh: `apt-get -o DPkg::Lock::Timeout=-1 -o Dir::Etc::SourceList=${sources} -o Dir::Etc::SourceParts=- -o APT::Get::List-Cleanup=0 update`,
  };
}

const TURN_OFF = "sudo tee /etc/apt/apt.conf.d/99-runner-no-automatic-updates";

it("downloads and installs nothing when the machine already has every package named", () => {
  const result = install(DESKTOP, { output: ALL_THERE, status: 0 });
  expect(result.status).toBe(0);
  // The plan is apt's own, read before the network and without root, and the
  // helper neither waits for the daily lock nor refreshes or installs.
  expect(result.calls).toEqual([
    TURN_OFF,
    `apt-get --simulate --no-upgrade install ${DESKTOP.join(" ")}`,
  ]);
  expect(result.stdout).toContain("already has every package named");
});

it("refreshes the lists and installs only what is missing, upgrading nothing already there", () => {
  const result = install(DESKTOP, { output: XDOTOOL_MISSING, status: 0 });
  expect(result.status).toBe(0);
  expect(result.calls).toEqual([
    TURN_OFF,
    `apt-get --simulate --no-upgrade install ${DESKTOP.join(" ")}`,
    "sudo flock --nonblock /var/lib/apt/daily_lock true",
    "sudo apt-get",
    result.refresh,
    "sudo apt-get",
    `apt-get -o DPkg::Lock::Timeout=-1 install -y --no-upgrade ${DESKTOP.join(" ")}`,
  ]);
});

it("refreshes the lists when the machine's own lists cannot plan the install", () => {
  const result = install(["--no-install-recommends", "file"], {
    output: "E: Unable to locate package file",
    status: 100,
  });
  expect(result.status).toBe(0);
  expect(result.calls.slice(-3)).toEqual([
    result.refresh,
    "sudo apt-get",
    "apt-get -o DPkg::Lock::Timeout=-1 install -y --no-upgrade --no-install-recommends file",
  ]);
});

it("always installs a .deb file, over an older copy too", () => {
  const deb = "dist/infinitary_1.0.0_amd64.deb";
  const result = install([deb], { output: ALL_THERE, status: 0 });
  expect(result.status).toBe(0);
  // The file names the build to install, so no plan can skip it.
  expect(result.calls).not.toContain(`apt-get --simulate --no-upgrade install ${deb}`);
  expect(result.calls.slice(-3)).toEqual([
    result.refresh,
    "sudo apt-get",
    `apt-get -o DPkg::Lock::Timeout=-1 install -y ${deb}`,
  ]);
});

it("refreshes only Ubuntu's own sources, so a source the image's maker added cannot fail the install", () => {
  const deb = "/home/runner/work/_temp/linux-packages/infinitary-0.8.20-alpha.241-linux-amd64.deb";
  const result = install([deb], { output: ALL_THERE, status: 0 }, { microsoftRefuses: true });
  expect(result.status).toBe(0);
  expect(result.calls.slice(-3)).toEqual([
    result.refresh,
    "sudo apt-get",
    `apt-get -o DPkg::Lock::Timeout=-1 install -y ${deb}`,
  ]);
  expect(result.stdout).not.toContain("starting it again");
});
