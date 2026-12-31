import { execFileSync } from "node:child_process";
import { copyFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { scratchDir } from "./scratchDirs";

/** What the driver holds at one reading (tests/helpers/graphicsDriver.c). */
export type DriverReading = {
  chip?: Record<string, unknown>;
  connections?: Record<string, unknown>[];
  changes?: number;
  fault?: "ends" | "hangs";
};

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

/** Written here since plutil's JSON has no raw data and no dates, which the driver could hand over. */
function plist(value: unknown): string {
  if (typeof value === "string") return `<string>${escaped(value)}</string>`;
  if (typeof value === "boolean") return `<${value}/>`;
  if (typeof value === "number")
    return Number.isInteger(value) ? `<integer>${value}</integer>` : `<real>${value}</real>`;
  if (value instanceof Uint8Array) return `<data>${Buffer.from(value).toString("base64")}</data>`;
  if (value instanceof Date) return `<date>${value.toISOString().slice(0, 19)}Z</date>`;
  if (Array.isArray(value)) return `<array>${value.map(plist).join("")}</array>`;
  if (typeof value !== "object" || value === null)
    throw new TypeError(`a property list cannot hold ${String(value)}`);
  const entries = Object.entries(value).filter(([, held]) => held !== undefined);
  return `<dict>${entries.map(([key, held]) => `<key>${escaped(key)}</key>${plist(held)}`).join("")}</dict>`;
}

let built: string | undefined;

/** The app's own graphics program over these entries, in the order it reads them; its path. */
export function graphicsProgramOver(readings: readonly DriverReading[]): string {
  const root = resolve(import.meta.dirname, "../..");
  if (!built) {
    const program = join(scratchDir("infinitary-graphics-driver-"), "built");
    execFileSync("/usr/bin/xcrun", [
      ...["clang", "-O2", "-framework", "CoreFoundation", "-o", program],
      join(root, "scripts/graphics-use.c"),
      join(root, "tests/helpers/graphicsDriver.c"),
    ]);
    built = program;
  }
  const own = join(scratchDir("infinitary-graphics-driver-"), "program");
  copyFileSync(built, own);
  const entries = readings.map((reading) => ({ connections: [], ...reading }));
  writeFileSync(`${own}.plist`, `<plist version="1.0">${plist(entries)}</plist>`);
  return own;
}
