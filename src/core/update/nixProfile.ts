import { readFile, readlink } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { z } from "zod";
import { shellWord } from "../devices/shellWord";
import type { BuildDownload } from "./releaseBuilds";

/**
 * What holds the running copy: the person's Nix profile, or a Nix
 * configuration, the system's or Home Manager's, which only an edit and a
 * rebuild change. A profile is managed by `nix-env` or by `nix profile`, never
 * both: `nix-env` refuses one that `nix profile` wrote, and `nix profile`
 * converts one that `nix-env` wrote.
 */
export type NixProfile =
  | { tool: "configuration" }
  | { tool: "nix-env"; path: string }
  | { tool: "nix-profile"; path: string; storePath: string; freePriority: number };

/** What `nix profile` gives an element unless told otherwise. */
const DEFAULT_PRIORITY = 5;

const manifestSchema = z.object({
  // A list up to manifest version 2, and keyed by name from version 3.
  elements: z.preprocess(
    (elements) => (elements && typeof elements === "object" ? Object.values(elements) : elements),
    z.array(
      z.object({
        active: z.boolean().default(true),
        priority: z.number().default(DEFAULT_PRIORITY),
        storePaths: z.array(z.string()),
      }),
    ),
  ),
});

function elementsOf(manifest: string) {
  try {
    return manifestSchema.parse(JSON.parse(manifest)).elements;
  } catch {
    return [];
  }
}

const textAt = (path: string): Promise<string | null> => readFile(path, "utf8").catch(() => null);

/**
 * The first priority from 4, one ahead of Nix's own, that no package in the
 * profile holds. The running copy's alone is not enough: another copy left in
 * the profile would conflict with the new one at the priority it holds.
 */
function freePriorityIn(elements: readonly { priority: number }[]): number {
  const held = new Set(elements.map(({ priority }) => priority));
  let free = DEFAULT_PRIORITY - 1;
  while (held.has(free)) free -= 1;
  return free;
}

/** Where NixOS links what its configuration installs: for everyone, and for each account. */
const NIXOS_PROFILES = ["/run/current-system/sw", "/etc/profiles/per-user"] as const;

/**
 * Whether a profile's own `infinitary` leads to this store path. It follows
 * one link at a time and stops at the store path, since the package's own
 * `bin` may lead on out of it. Links that lead back to themselves end it too.
 */
async function startsFrom(profile: string, storePath: string): Promise<boolean> {
  const seen = new Set<string>();
  let at = join(profile, "bin/infinitary");
  while (!seen.has(at)) {
    if (at.startsWith(`${storePath}/`)) return true;
    seen.add(at);
    const target = await readlink(at).catch(() => null);
    if (target === null) return false;
    at = resolve(dirname(at), target);
  }
  return false;
}

/**
 * What installed the store path this copy runs from: the person's profile
 * whose own manifest lists it, else a configuration whose profile starts it.
 * Home Manager's packages reach the person's profile inside one package of its
 * own, so no manifest lists them. Null when neither does, as for a copy an
 * update has already replaced.
 */
export async function readNixProfile(
  resourcesDir: string,
  env: NodeJS.ProcessEnv,
  [system, perUser]: readonly [string, string] = NIXOS_PROFILES,
): Promise<NixProfile | null> {
  const storePath = /^\/nix\/store\/[^/]+/.exec(resourcesDir)?.[0];
  if (!storePath) return null;
  const home = env.HOME || homedir();
  const links = [
    join(home, ".nix-profile"),
    // Where Nix keeps it with `use-xdg-base-directories`.
    join(env.XDG_STATE_HOME || join(home, ".local/state"), "nix/profile"),
  ];
  for (const link of links) {
    // One link only, as Nix reads it: the profile it names is itself a link
    // to a generation, which an update replaces.
    const target = await readlink(link).catch(() => null);
    if (target === null) continue;
    const path = resolve(dirname(link), target);
    const manifest = await textAt(join(path, "manifest.json"));
    if (manifest !== null) {
      const elements = elementsOf(manifest);
      if (elements.some(({ active, storePaths }) => active && storePaths.includes(storePath))) {
        return { path, tool: "nix-profile", storePath, freePriority: freePriorityIn(elements) };
      }
    } else if ((await textAt(join(path, "manifest.nix")))?.includes(`"${storePath}"`)) {
      return { path, tool: "nix-env" };
    }
  }
  const configured = [system, ...(env.USER ? [join(perUser, env.USER)] : []), ...links];
  for (const profile of configured) {
    if (await startsFrom(profile, storePath)) return { tool: "configuration" };
  }
  return null;
}

/**
 * What another computer's line runs there, since this one cannot read its
 * profile: `readNixProfile`'s look and `nixUpdateCommand`'s choice in plain
 * sh, on the copy the profile's own `infinitary` starts. `$1` is the build and
 * `$2` what it says where no profile holds a copy. It holds no single quote,
 * so it sits in a pair of them and any login shell takes the line.
 */
// i18n-exempt: a shell command a person runs, the same in every language
const UPDATE_THERE = [
  'np() { nix --extra-experimental-features "nix-command flakes" profile "$@"; }',
  'for l in "$HOME/.nix-profile" "${XDG_STATE_HOME:-$HOME/.local/state}/nix/profile"',
  'do p=$(readlink "$l") || continue',
  "case $p in /*) ;; *) p=${l%/*}/$p;; esac",
  "j=$p/manifest.json",
  // `readlink -f` answers a missing file's path too, inside a lone package's
  // own bin, and the line would then replace that package.
  '[ -e "$p/bin/infinitary" ] || continue',
  'old=$(readlink -f "$p/bin/infinitary" | cut -d/ -f1-4)',
  'if grep -qs "\\"$old\\"" "$j"',
  "then n=4",
  'while grep -q "\\"priority\\":$n[,}]" "$j"; do n=$((n - 1)); done',
  'np install --profile "$p" --priority "$n" --impure --expr "$1" && np remove --profile "$p" "$old"',
  "exit",
  'elif [ ! -e "$j" ] && grep -qs "\\"$old\\"" "$p/manifest.nix"',
  'then nix-env -p "$p" -iE "_: $1"',
  "exit",
  "fi",
  "done",
  'echo "$2" >&2',
  "exit 1",
].join("; ");

/**
 * The command that puts an offered Nix build in place of the installed one,
 * in the profile that holds it; none for a copy a configuration installs or no
 * profile of the person's holds, where any would install a second copy. An
 * absent profile is another computer's, whose line looks for itself
 * (`UPDATE_THERE`).
 *
 * `nix profile` never replaces a package: two that share a file conflict
 * unless their priorities differ. So the new one goes in beside the old at
 * a priority none holds and the old one leaves only once that worked, which keeps
 * a copy installed when the build fails. `install` is the spelling every Nix
 * knows; `add` came with 2.30.
 */
export function nixUpdateCommand(
  profile: NixProfile | null | undefined,
  download: BuildDownload,
): string | null {
  if (profile === null || profile?.tool === "configuration") return null;
  // i18n-exempt: a shell command a person runs, the same in every language
  const build = `(import <nixpkgs> {}).callPackage (builtins.fetchurl { url = "${download.url}"; sha256 = "${download.sha256}"; }) {}`;
  if (!profile) {
    // i18n-exempt: a shell command a person runs; its one sentence is from the catalog
    return `sh -c '${UPDATE_THERE}' sh '${build}' ${shellWord(m.updateNixNotInProfile())}`;
  }
  const at = shellWord(profile.path);
  // i18n-exempt: a shell command a person runs, the same in every language
  if (profile.tool === "nix-env") return `nix-env -p ${at} -iE '_: ${build}'`;
  // i18n-exempt: a shell command a person runs, the same in every language
  const nix = "nix --extra-experimental-features 'nix-command flakes' profile";
  // i18n-exempt: a shell command a person runs, the same in every language
  return `${nix} install --profile ${at} --priority ${profile.freePriority} --impure --expr '${build}' && ${nix} remove --profile ${at} ${shellWord(profile.storePath)}`;
}
