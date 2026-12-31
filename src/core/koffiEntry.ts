import { createRequire } from "node:module";
import { unpackedAsarPath } from "./plainFs";

/**
 * koffi's entry for a thread: a thread cannot load a native module from
 * inside app.asar, so it takes the unpacked copy. Undefined where the app
 * runs without its packages, which each caller goes on without.
 */
export function koffiEntry(): string | undefined {
  try {
    const resolved = createRequire(import.meta.url).resolve("koffi");
    return unpackedAsarPath(resolved) ?? resolved;
  } catch {
    return undefined;
  }
}
