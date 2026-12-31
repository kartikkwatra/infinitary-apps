import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { win32 } from "node:path";
import { hostPlatform } from "./platform";

/**
 * Which files are programs that must run where they are installed, and the
 * digest such a file is checked by right before it starts. A native program
 * loads the libraries beside it, so a copy of it elsewhere may not start: a
 * secret's recipient (docs/secrets.md, "The recipient") and a person's hook
 * (docs/hooks.md, "Kept copies") both run it in place.
 */

/** The program extensions Windows starts directly, without a shell to read the file. */
export const WINDOWS_PROGRAMS = [".exe", ".com"];

/** Whether Windows starts this file as a program, rather than a script an interpreter reads. */
export function windowsProgram(path: string): boolean {
  return WINDOWS_PROGRAMS.includes(win32.extname(path).toLowerCase());
}

/** The first bytes of a native program: Mach-O (thin either way round, or universal) and ELF. */
const MACH_O = [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca];
const ELF = 0x7f454c46;

/**
 * Whether a file is a native program for this system, read from its first
 * bytes as a script's `#!` line is: a Mach-O on a Mac, an ELF on Linux. A
 * Windows program is told by its extension instead (`windowsProgram`).
 */
export async function nativeProgram(
  path: string,
  platform: NodeJS.Platform = hostPlatform(),
): Promise<boolean> {
  if (platform !== "darwin" && platform !== "linux") return false;
  const handle = await open(path, "r");
  try {
    const head = Buffer.alloc(4);
    const { bytesRead } = await handle.read(head, 0, 4, 0);
    return nativeHead(head.subarray(0, bytesRead), platform);
  } finally {
    await handle.close();
  }
}

/** The same, from a file's first bytes alone. */
export function nativeHead(head: Buffer, platform: "darwin" | "linux"): boolean {
  if (head.length < 4) return false;
  const magic = head.readUInt32BE(0);
  return platform === "darwin" ? MACH_O.includes(magic) : magic === ELF;
}

/** Whether a file is a program that needs the files beside it: a Windows program there, a native one elsewhere. */
export async function needsItsFolder(
  path: string,
  platform: NodeJS.Platform = hostPlatform(),
): Promise<boolean> {
  return platform === "win32" ? windowsProgram(path) : nativeProgram(path, platform);
}

/** The SHA-256 of a file's bytes, in hex, read in pieces so a large program is never held whole. */
export async function digestFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
