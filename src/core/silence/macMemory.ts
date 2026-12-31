import { statfs } from "node:fs/promises";
import koffi from "koffi";
import type { Program, ProgramKey } from "./memoryRule";

/**
 * A Mac's memory, disk and programs as the hard memory limit reads them
 * (docs/run.md, "The hard memory limit"), straight from the kernel: it starts
 * no program, so it works when the computer has room for none.
 */
export type MacMemory = {
  reading: () => {
    critical: boolean;
    normal: boolean;
    freeDiskBytes: number | null;
    swapUsedBytes: number | null;
  };
  installedBytes: () => number;
  /** Every program on the computer, or null where the kernel would not list them. */
  programs: () => Program[] | null;
  /** The program under `pid` now, ended or not, or null. */
  program: (pid: number) => (ProgramKey & { group: number; ended: boolean }) | null;
};

/** `kern.memorystatus_vm_pressure_level`: 1 normal, 2 warning, 4 critical (sys/event.h). */
const PRESSURE_NORMAL = 1;
const PRESSURE_CRITICAL = 4;
/** `struct xsw_usage`'s size and the offset of its `xsu_used` (sys/sysctl.h). */
const SWAP_BYTES = 32;
const SWAP_USED = 16;
/** The volume swap files are written to; it shares its free space with the disk it is on. */
const SWAP_VOLUME = "/System/Volumes/VM";

/** `PROC_PIDTBSDINFO` and `struct proc_bsdinfo`'s size and offsets (sys/proc_info.h). */
const PIDTBSDINFO = 3;
const BSDINFO_BYTES = 136;
const BSDINFO = {
  status: 4,
  parent: 16,
  command: 48,
  commandBytes: 16,
  name: 64,
  nameBytes: 32,
  group: 100,
  startSeconds: 120,
  startMicroseconds: 128,
} as const;
/** `PROC_PIDT_SHORTBSDINFO`, which the kernel answers for another account's program too, without its start. */
const PIDTSHORTBSDINFO = 13;
const SHORTBSDINFO_BYTES = 64;
const SHORTBSDINFO = { parent: 4, group: 8, status: 12, command: 16 } as const;
/** `proc_pidinfo`'s argument that also finds a program its parent has not collected. */
const FIND_ENDED = 1;
/** `SZOMB` (sys/proc.h). */
const STATUS_ENDED = 5;
/** `RUSAGE_INFO_V2` and the offset of its `ri_phys_footprint`, Activity Monitor's Memory figure (sys/resource.h). */
const RUSAGE_INFO_V2 = 2;
const PHYS_FOOTPRINT = 72;
/** Longer than any `rusage_info` a later kernel writes for this flavor. */
const RUSAGE_BYTES = 512;
/** Programs that may start between the count and the listing. */
const LISTING_SPARE = 256;

export function macMemory(): MacMemory {
  const lib = koffi.load("/usr/lib/libSystem.B.dylib");
  // i18n-exempt: a native function signature, never shown to a person.
  const pidInfo = lib.func(
    "int proc_pidinfo(int pid, int flavor, uint64_t arg, _Out_ void *buffer, int size)",
  ) as (pid: number, flavor: number, arg: number, buffer: Buffer, size: number) => number;
  // i18n-exempt: a native function signature, never shown to a person.
  const usage = lib.func("int proc_pid_rusage(int pid, int flavor, _Out_ void *buffer)") as (
    pid: number,
    flavor: number,
    buffer: Buffer,
  ) => number;
  // i18n-exempt: a native function signature, never shown to a person.
  const listAll = lib.func("int proc_listallpids(_Out_ void *buffer, int size)") as (
    buffer: Buffer | null,
    size: number,
  ) => number;
  // i18n-exempt: a native function signature, never shown to a person.
  const sysctl = lib.func(
    "int sysctlbyname(const char *name, _Out_ void *old, _Inout_ size_t *length, void *value, size_t size)",
  ) as (name: string, old: Buffer, length: [number], value: null, size: number) => number;

  const asked = (name: string, bytes: number): Buffer | null => {
    const value = Buffer.alloc(bytes);
    return sysctl(name, value, [bytes], null, 0) === 0 ? value : null;
  };
  const freeDisk = freeDiskAsked();
  const info = Buffer.alloc(BSDINFO_BYTES);
  const used = Buffer.alloc(RUSAGE_BYTES);

  const full = (pid: number): Omit<Program, "bytes"> | null => {
    if (pidInfo(pid, PIDTBSDINFO, FIND_ENDED, info, BSDINFO_BYTES) !== BSDINFO_BYTES) return null;
    return {
      pid,
      parent: info.readUInt32LE(BSDINFO.parent),
      group: info.readUInt32LE(BSDINFO.group),
      birth: `${info.readBigUInt64LE(BSDINFO.startSeconds)}.${info.readBigUInt64LE(BSDINFO.startMicroseconds)}`,
      ended: info.readUInt32LE(BSDINFO.status) === STATUS_ENDED,
      name:
        textAt(info, BSDINFO.name, BSDINFO.nameBytes) ||
        textAt(info, BSDINFO.command, BSDINFO.commandBytes),
    };
  };
  /** Another account's program: known by its place alone, so it is never signalled. */
  const short = (pid: number): Omit<Program, "bytes"> | null => {
    if (pidInfo(pid, PIDTSHORTBSDINFO, FIND_ENDED, info, SHORTBSDINFO_BYTES) !== SHORTBSDINFO_BYTES)
      return null;
    return {
      pid,
      parent: info.readUInt32LE(SHORTBSDINFO.parent),
      group: info.readUInt32LE(SHORTBSDINFO.group),
      birth: "",
      ended: info.readUInt32LE(SHORTBSDINFO.status) === STATUS_ENDED,
      name: textAt(info, SHORTBSDINFO.command, BSDINFO.commandBytes),
    };
  };
  return {
    reading: () => {
      const level = asked("kern.memorystatus_vm_pressure_level", 4)?.readInt32LE(0);
      const swap = asked("vm.swapusage", SWAP_BYTES);
      return {
        critical: level === PRESSURE_CRITICAL,
        normal: level === undefined || level === PRESSURE_NORMAL,
        freeDiskBytes: freeDisk(),
        swapUsedBytes: swap ? Number(swap.readBigUInt64LE(SWAP_USED)) : null,
      };
    },
    installedBytes: () => Number(asked("hw.memsize", 8)?.readBigUInt64LE(0) ?? Number.NaN),
    programs: () => {
      const expected = listAll(null, 0);
      if (expected <= 0) return null;
      const buffer = Buffer.alloc((expected + LISTING_SPARE) * 4);
      const count = listAll(buffer, buffer.length);
      if (count <= 0) return null;
      const found: Program[] = [];
      for (let index = 0; index < count; index += 1) {
        const pid = buffer.readInt32LE(index * 4);
        if (pid <= 0) continue;
        const program = full(pid) ?? short(pid);
        if (!program) continue;
        const read = !program.ended && usage(pid, RUSAGE_INFO_V2, used) === 0;
        found.push({ ...program, bytes: read ? Number(used.readBigUInt64LE(PHYS_FOOTPRINT)) : 0 });
      }
      return found;
    },
    program: full,
  };
}

/**
 * The free space as asked for at the reading before, a second ago in the guard, so no reading waits
 * for a disk. Each answer is used once: a disk that stops answering reads as unknown, not as it was.
 */
function freeDiskAsked(): () => number | null {
  let answer: number | null = null;
  let asking = false;
  return () => {
    const free = answer;
    answer = null;
    if (!asking) {
      asking = true;
      void freeOn(SWAP_VOLUME)
        .catch(() => freeOn("/"))
        .catch(() => null)
        .then((bytes) => {
          answer = bytes;
          asking = false;
        });
    }
    return free;
  };
}

async function freeOn(path: string): Promise<number> {
  const { bavail, bsize } = await statfs(path);
  return bavail * bsize;
}

function textAt(buffer: Buffer, at: number, bytes: number): string {
  const text = buffer.subarray(at, at + bytes);
  const end = text.indexOf(0);
  return text.subarray(0, end < 0 ? bytes : end).toString("utf8");
}
