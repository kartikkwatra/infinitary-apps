import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { thisDeviceSystem } from "../platform";
import { readNixProfile } from "./nixProfile";
import { createInstalledUpdateChecker } from "./updateChecker";

// Issue #2296: every Nix copy was shown `nix-env -iE`, which Nix refuses on a
// profile that `nix profile` manages, and which installs a second copy where
// the system's configuration installed the first. Issue #2494: such a copy was
// named a version with no word on how to get it.

const STORE_PATH = "/nix/store/w2bi7mfadz05hpcb8kcrbiiwm9yh3a7q-infinitary-alpha-0.8.23-alpha.275";
const OFFERED = "0.8.23-alpha.281";
const ASSET = `infinitary-alpha-${OFFERED}.nix`;
const SHA256 = "5add5a6c4925e91a1afc3041801a1c77f726a7d990d4ec164ad4e1db93f57f82";
const URL_OFFERED = `https://downloads.getinfinitary.com/releases/v${OFFERED}/${ASSET}`;
const BUILD = `(import <nixpkgs> {}).callPackage (builtins.fetchurl { url = "${URL_OFFERED}"; sha256 = "${SHA256}"; }) {}`;
const NIX = "nix --extra-experimental-features 'nix-command flakes' profile";

// What Nix 2.35 and nix-env wrote for that version, the second without its `meta`.
const newStyle = (priority: number, storePath = STORE_PATH) =>
  `{"elements":{"infinitary-alpha":{"active":true,"priority":${priority},"storePaths":["${storePath}"]}},"version":3}`;
const OLD_STYLE = `[ { name = "infinitary-alpha-0.8.23-alpha.275"; out = { outPath = "${STORE_PATH}"; }; outPath = "${STORE_PATH}"; outputs = [ "out" ]; system = "x86_64-linux"; type = "derivation"; } ]`;

/** The published builds file's entry for that version, under this computer's chip. */
const BUILDS = {
  schemaVersion: 1,
  channels: {
    alpha: {
      version: OFFERED,
      releaseUrl: "https://getinfinitary.com/alpha-downloads/",
      sourceCommit: "a3225fb635c9351e8d0c2e3aaf35fcf3fb78cc6e",
      systems: {
        linux: {
          [thisDeviceSystem("linux").chip ?? process.arch]: {
            nix: { url: URL_OFFERED, sha256: SHA256 },
          },
        },
      },
    },
  },
};

/** A home whose profile link names a profile, itself a link to a generation, as Nix lays it out. */
function home(
  manifest?: { name: "manifest.json" | "manifest.nix"; text: string },
  link = ".nix-profile",
) {
  const root = scratchDir("inf-nix-home-");
  const profiles = join(root, ".local/state/nix/profiles");
  const generation = join(root, "generation");
  mkdirSync(profiles, { recursive: true });
  mkdirSync(generation);
  symlinkSync(generation, join(profiles, "profile-1-link"));
  symlinkSync("profile-1-link", join(profiles, "profile"));
  symlinkSync(join(profiles, "profile"), join(root, link));
  if (manifest) writeFileSync(join(generation, manifest.name), manifest.text);
  return { HOME: root, profile: join(profiles, "profile"), generation };
}

/** The update reader of a Nix copy running from the store, offered the next version. */
function reader(HOME: string) {
  return createInstalledUpdateChecker({
    app: {
      version: "0.8.23-alpha.275",
      packaged: false,
      userDataDir: scratchDir("inf-nix-data-"),
      platform: "linux",
      resourcesDir: `${STORE_PATH}/lib/infinitary/resources`,
    },
    openExternal: () => {},
    env: { HOME, INFINITARY_SIMULATE_UPDATE: "0", INFINITARY_UPDATE_LINUX_PACKAGE: "nix" },
    fetchImpl: (async () => Response.json(BUILDS)) as unknown as typeof fetch,
  });
}
const shown = async (HOME: string) => {
  const status = await reader(HOME).checkNow();
  expect(status).toMatchObject({ latestVersion: OFFERED, updateAvailable: true });
  return status.upgradeCommand;
};

describe("the command that updates a Nix copy", () => {
  it("installs the new version at a priority no package holds, then removes the old, in a profile nix profile manages", async () => {
    const { HOME, profile } = home({ name: "manifest.json", text: newStyle(5) });
    expect(await shown(HOME)).toBe(
      `${NIX} install --profile '${profile}' --priority 4 --impure --expr '${BUILD}' && ${NIX} remove --profile '${profile}' '${STORE_PATH}'`,
    );
  });

  it("takes the next free priority on the update after that", async () => {
    const { HOME } = home({ name: "manifest.json", text: newStyle(4) });
    expect(await shown(HOME)).toContain(" --priority 3 ");
  });

  it("takes a priority neither copy holds where the profile holds two", async () => {
    // Nix's own conflict message suggests `--priority 4`, which puts the newer
    // copy there while the one still running stays at 5.
    const newer = STORE_PATH.replace("alpha.275", "alpha.280");
    const text = `{"elements":{"infinitary-alpha":{"active":true,"priority":5,"storePaths":["${STORE_PATH}"]},"infinitary-alpha-1":{"active":true,"priority":4,"storePaths":["${newer}"]}},"version":3}`;
    const { HOME } = home({ name: "manifest.json", text });
    expect(await shown(HOME)).toContain(" --priority 3 ");
  });

  it("reads the manifest an older Nix wrote, and a profile kept in the state folder", async () => {
    // What Nix 2.18 wrote: a list, with no names.
    const text = `{"elements":[{"active":true,"priority":4,"storePaths":["${STORE_PATH}"]}],"version":2}`;
    const { HOME, profile } = home({ name: "manifest.json", text }, ".local/state/nix/profile");
    expect(await shown(HOME)).toContain(` install --profile '${profile}' --priority 3 `);
  });

  it("replaces the version through nix-env in a profile nix-env manages", async () => {
    const { HOME, profile } = home({ name: "manifest.nix", text: OLD_STYLE });
    expect(await shown(HOME)).toBe(`nix-env -p '${profile}' -iE '_: ${BUILD}'`);
  });

  it("names no command for a copy the person's profile does not hold", async () => {
    const other = STORE_PATH.replace("alpha.275", "alpha.244");
    for (const HOME of [
      scratchDir("inf-nix-none-"),
      home().HOME,
      home({ name: "manifest.json", text: newStyle(5, other) }).HOME,
      home({ name: "manifest.nix", text: OLD_STYLE.replaceAll(STORE_PATH, other) }).HOME,
    ]) {
      expect(await shown(HOME)).toBe("");
    }
  });

  it("names none once an update at a terminal took this copy out of the profile", async () => {
    const { HOME, generation } = home({ name: "manifest.json", text: newStyle(5) });
    const updates = reader(HOME);
    expect((await updates.checkNow()).upgradeCommand).not.toBe("");
    writeFileSync(
      join(generation, "manifest.json"),
      newStyle(4, STORE_PATH.replace("alpha.275", OFFERED)),
    );
    expect((await updates.checkNow()).upgradeCommand).toBe("");
  });
});

/** A folder that links `infinitary` to a package, as a built Nix environment does. */
function environment(storePath = STORE_PATH) {
  const root = scratchDir("inf-nix-environment-");
  mkdirSync(join(root, "bin"));
  symlinkSync(`${storePath}/bin/infinitary`, join(root, "bin/infinitary"));
  return root;
}

/** The manifest Home Manager leaves in the person's profile: its own package, never the ones in it. */
const HOME_MANAGER =
  '{"elements":{"home-manager-path":{"active":true,"priority":5,"storePaths":["/nix/store/6m7y1rkzqvh2ssx5zmbr0b0vpwqzq9jn-home-manager-path"]}},"version":3}';

function homeManager(storePath = STORE_PATH) {
  const made = home({ name: "manifest.json", text: HOME_MANAGER });
  symlinkSync(join(environment(storePath), "bin"), join(made.generation, "bin"));
  return made.HOME;
}

describe("a copy a Nix configuration installs", () => {
  const resources = `${STORE_PATH}/lib/infinitary/resources`;
  const older = STORE_PATH.replace("alpha.275", "alpha.244");

  it("says so with the offer where Home Manager installed it, and names no command", async () => {
    expect(await reader(homeManager()).checkNow()).toMatchObject({
      latestVersion: OFFERED,
      updateAvailable: true,
      upgradeCommand: "",
      nixConfiguration: true,
    });
  });

  it("is known by the system's own profile, and by the account's", async () => {
    const HOME = scratchDir("inf-nix-none-");
    const none = join(HOME, "none");
    const accounts = scratchDir("inf-nix-accounts-");
    symlinkSync(environment(), join(accounts, "sam"));
    const found = { tool: "configuration" };
    expect(await readNixProfile(resources, { HOME }, [environment(), none])).toEqual(found);
    expect(await readNixProfile(resources, { HOME, USER: "sam" }, [none, accounts])).toEqual(found);
    expect(await readNixProfile(resources, { HOME, USER: "alex" }, [none, accounts])).toBeNull();
  });

  it("is no longer one once a rebuild put another version there while it runs", async () => {
    expect(await reader(homeManager(older)).checkNow()).not.toHaveProperty("nixConfiguration");
    const HOME = scratchDir("inf-nix-none-");
    expect(await readNixProfile(resources, { HOME }, [environment(older), HOME])).toBeNull();
  });

  it("keeps the command where the person's own profile holds the running copy too", async () => {
    const { HOME, profile } = home({ name: "manifest.json", text: newStyle(5) });
    expect(await readNixProfile(resources, { HOME }, [environment(), HOME])).toMatchObject({
      tool: "nix-profile",
      path: profile,
    });
  });
});
