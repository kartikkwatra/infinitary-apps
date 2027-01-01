import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchDir } from "./scratchDirs";

/**
 * A search path whose Podman is installed and never answers, as when its
 * machine is off. A project's page asks the Podman it finds, and a real one's
 * first answer in a fresh home makes its store there, which can go on after
 * the app has quit and its home is being removed.
 */
export function pathWithStoppedPodman(): string {
  const bin = join(scratchDir("podman-stand-in-"), "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "podman"), "#!/bin/sh\necho 'Cannot connect to Podman' >&2\nexit 125\n", {
    mode: 0o755,
  });
  return `${bin}:${process.env.PATH ?? ""}`;
}
