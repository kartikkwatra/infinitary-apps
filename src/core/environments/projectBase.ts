import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { CLOUD, type EnvironmentKind } from "@shared/runsIn";
import type { Size } from "../../../worker-environments/drivers/container/runtimes.ts";
import { PROGRAMS } from "./containerDriver";
import type { HostSpec } from "./driverHost";

/** Debian with git, a compiler, Python and Node, for each processor these runtimes have. */
export const DEFAULT_IMAGE = "docker.io/library/node:24-bookworm";

/** The systems a guest starts from, each with git and perl. macOS's has Xcode too. */
const GUEST_IMAGES = {
  linux: "ghcr.io/cirruslabs/ubuntu:24.04",
  macos: "ghcr.io/cirruslabs/macos-tahoe-xcode:latest",
} as const;

/**
 * An image a registry serves, by Tart's own grammar for one (its Reference.g4)
 * or stricter. Tart opens any other name as a machine in the person's own
 * folder, and follows a `..` in it.
 */
const PART = "[a-z0-9]+(?:[._-][a-z0-9]+)*";
const HOST = "[a-z0-9]+(?:-[a-z0-9]+)*";
const SERVED = new RegExp(
  `^${HOST}(?:\\.${HOST})+(?::\\d+)?(?:/${PART})+(?::${PART}|@sha256:[a-f0-9]{64})?$`,
  "i",
);

const FILES = [".devcontainer/devcontainer.json", ".devcontainer.json"];

/**
 * What a project's own `devcontainer.json` says its container starts from: its
 * `image` and `hostRequirements`, and nothing else of it. For a virtual
 * machine the image is the one for its system under
 * `customizations.infinitary.tart`. A file in the repository describes the
 * environment. It never chooses to have one, opens a port, mounts a folder,
 * names a secret or a machine of the computer's, so a pull request cannot.
 */
export async function projectBase(cwd: string, runtime: EnvironmentKind): Promise<ProjectBase> {
  const { os, size } = runtime === CLOUD ? PROGRAMS.docker : PROGRAMS[runtime];
  const { image, guests, resources } = await described(cwd);
  if (os !== "linux" && os !== "macos")
    return { base: { image: image ?? DEFAULT_IMAGE }, ...resources };
  const own = guests?.[os];
  if (own !== undefined && !(typeof own === "string" && SERVED.test(own)))
    // i18n-exempt: said to the first mate and an agent
    throw new Error(
      `customizations.infinitary.tart.${os} in the project's devcontainer.json is not an image a registry serves, such as ${GUEST_IMAGES[os]}`,
    );
  return {
    base: { vmImage: own ?? GUEST_IMAGES[os] },
    ...(resources.resources && { resources: atLeast(size.least, resources.resources) }),
    platform: { os },
  };
}

/** The file asks for what the project needs, and a guest needs its own least besides. */
function atLeast(least: Size | undefined, asked: Partial<Size>): Partial<Size> {
  return {
    ...(asked.cpus && { cpus: Math.max(asked.cpus, least?.cpus ?? 0) }),
    ...(asked.memoryMiB && { memoryMiB: Math.max(asked.memoryMiB, least?.memoryMiB ?? 0) }),
  };
}

type ProjectBase = Pick<HostSpec, "base" | "resources" | "platform">;
type Described = {
  image?: string;
  guests?: Record<string, unknown>;
  resources: { resources?: Partial<Size> };
};

async function described(cwd: string): Promise<Described> {
  for (const name of FILES) {
    const text = await readFile(join(cwd, name), "utf8").catch(() => undefined);
    if (text === undefined) continue;
    let file: unknown;
    try {
      file = JSON.parse(withoutComments(text));
    } catch (error) {
      // i18n-exempt: a file's own syntax error, said to the first mate and an agent
      throw new Error(`${name} cannot be read: ${(error as Error).message}`);
    }
    const { image, hostRequirements, customizations } = (file ?? {}) as {
      image?: unknown;
      customizations?: { infinitary?: { tart?: Record<string, unknown> } };
      hostRequirements?: { cpus?: unknown; memory?: unknown };
    };
    const cpus = Number(hostRequirements?.cpus);
    const memoryMiB = mebibytes(hostRequirements?.memory);
    const resources = {
      ...(cpus > 0 && { cpus }),
      ...(memoryMiB && { memoryMiB }),
    };
    const guests = customizations?.infinitary?.tart;
    return {
      ...(typeof image === "string" && { image }),
      ...(guests && { guests }),
      resources: Object.keys(resources).length > 0 ? { resources } : {},
    };
  }
  return { resources: {} };
}

/** The file format's sizes: a number of bytes, or one with tb, gb, mb or kb. */
function mebibytes(size: unknown): number | undefined {
  const match = /^(\d+)(tb|gb|mb|kb)?$/i.exec(String(size ?? "").trim());
  if (!match) return undefined;
  const power = { tb: 4, gb: 3, mb: 2, kb: 1 }[(match[2] ?? "").toLowerCase()] ?? 0;
  return Math.ceil((Number(match[1]) * 1024 ** power) / 2 ** 20) || undefined;
}

/** The format is JSON with comments and trailing commas; text inside strings is left alone. */
function withoutComments(text: string): string {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (match) =>
      match[0] === '"' ? match : "",
    )
    .replace(
      /"(?:\\.|[^"\\])*"|,(\s*[}\]])/g,
      (match, tail?: string) => tail ?? (match[0] === '"' ? match : ""),
    );
}
