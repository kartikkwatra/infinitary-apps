import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { linuxUpdateCommand } from "./linuxInstall";

// The captain's choice on issue #2296: the line that updates another Nix
// computer by hand picks the right tool there, since only that computer can
// read its profile.

const DOWNLOAD = {
  url: "https://downloads.getinfinitary.com/releases/v0.8.23-alpha.281/infinitary-alpha-0.8.23-alpha.281.nix",
  sha256: "5add5a6c4925e91a1afc3041801a1c77f726a7d990d4ec164ad4e1db93f57f82",
};
const BUILD = `(import <nixpkgs> {}).callPackage (builtins.fetchurl { url = "${DOWNLOAD.url}"; sha256 = "${DOWNLOAD.sha256}"; }) {}`;

/**
 * A computer whose profile lists `listed`, "installed" standing for the
 * package its `infinitary` starts. The line reads that package as a path's
 * first four parts, `/nix/store/<name>` on a real one.
 */
function computer(manifest: "manifest.json" | "manifest.nix", text: (installed: string) => string) {
  const root = realpathSync(scratchDir("inf-nix-there-"));
  const bin = join(root, "programs");
  const profile = join(root, "profiles/profile");
  const program = join(root, "package/bin/infinitary");
  for (const dir of [bin, join(profile, "bin"), join(root, "package/bin")])
    mkdirSync(dir, { recursive: true });
  writeFileSync(program, "");
  symlinkSync(program, join(profile, "bin/infinitary"));
  symlinkSync(profile, join(root, ".nix-profile"));
  const installed = program.split("/").slice(0, 4).join("/");
  writeFileSync(join(profile, manifest), text(installed));
  const asked = join(root, "asked");
  writeFileSync(asked, "");
  return {
    profile,
    program,
    installed,
    /** Runs the line, with `nix` failing at `fails`; answers each program's words, one call a line. */
    run(fails = "nothing") {
      for (const name of ["nix", "nix-env"])
        writeFileSync(
          join(bin, name),
          `#!/bin/sh\n(IFS='|'; echo "${name}|$*") >> '${asked}'\ncase " $* " in *" ${fails} "*) exit 1;; esac\n`,
          { mode: 0o755 },
        );
      const line = linuxUpdateCommand({ chip: "x64", package: "nix" }, DOWNLOAD) ?? "";
      const ran = spawnSync("/bin/sh", ["-c", line], {
        env: { HOME: root, PATH: `${bin}:${process.env.PATH}` },
        encoding: "utf8",
      });
      return {
        status: ran.status,
        said: ran.stderr,
        asked: readFileSync(asked, "utf8").split("\n").filter(Boolean),
      };
    },
  };
}

const element = (path: string, priority: number) =>
  `{"active":true,"priority":${priority},"storePaths":["${path}"]}`;
const NIX = "nix|--extra-experimental-features|nix-command flakes|profile";

describe("the line that updates another Nix computer by hand", () => {
  it("installs at a priority no package there holds, then removes the old, where nix profile manages it", () => {
    const there = computer(
      "manifest.json",
      (installed) =>
        `{"elements":{"infinitary":${element(installed, 5)},"infinitary-1":${element("/nix/store/other", 4)}},"version":3}`,
    );
    const { status, asked } = there.run();
    expect(status).toBe(0);
    expect(asked).toEqual([
      `${NIX}|install|--profile|${there.profile}|--priority|3|--impure|--expr|${BUILD}`,
      `${NIX}|remove|--profile|${there.profile}|${there.installed}`,
    ]);
  });

  it("removes nothing there when the new version does not install", () => {
    const there = computer(
      "manifest.json",
      (installed) => `{"elements":[${element(installed, 5)}],"version":2}`,
    );
    const { status, asked } = there.run("install");
    expect(status).toBe(1);
    expect(asked).toHaveLength(1);
  });

  it("uses nix-env where nix-env manages it", () => {
    const there = computer("manifest.nix", (installed) => `[ { outPath = "${installed}"; } ]`);
    const { status, asked } = there.run();
    expect(status).toBe(0);
    expect(asked).toEqual([`nix-env|-p|${there.profile}|-iE|_: ${BUILD}`]);
  });

  it("says so and runs neither where the profile's own packages do not list it, as with Home Manager", () => {
    for (const manifest of ["manifest.json", "manifest.nix"] as const) {
      const { status, said, asked } = computer(
        manifest,
        () => `{"elements":{"home-manager-path":${element("/nix/store/home-manager-path", 5)}}}`,
      ).run();
      expect(status).toBe(1);
      expect(said).toBe("No Nix profile of this account holds Infinitary, so nothing changed.\n");
      expect(asked).toEqual([]);
    }
  });

  it("leaves the only package of a profile without Infinitary, whose bin is that package's own", () => {
    for (const manifest of ["manifest.json", "manifest.nix"] as const) {
      const there = computer(manifest, (installed) => `{"elements":[${element(installed, 5)}]}`);
      const bin = join(there.profile, "bin");
      rmSync(bin, { recursive: true });
      rmSync(there.program);
      symlinkSync(dirname(there.program), bin);
      const { status, asked } = there.run();
      expect(status).toBe(1);
      expect(asked).toEqual([]);
    }
  });
});
