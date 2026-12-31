import { RESOURCE_READ_TIMEOUT_MS } from "@shared/resourceReadTimeout";
import { hostPlatform } from "../platform";
import { procOpenFiles, readLsof } from "./openFiles";

/**
 * The programs that run a guest system, by their program name as the system
 * lists it, and the files each holds open (docs/helper.md, "A task's
 * machines"). A Mac lists a name cut at 31 characters, and Linux at 15, so
 * each is matched from its start. Apple's container tool runs each container
 * as one Virtualization machine beside one runtime program; tart, Lima and UTM
 * run theirs through the same Virtualization service or through QEMU, as the
 * Android emulator does; each booted iOS or iPadOS simulator runs under its own
 * `launchd_sim`.
 */
export const MACHINE_PROGRAMS: readonly string[] = [
  "com.apple.Virtualization.VirtualMachine",
  "container-runtime-linux",
  "qemu-system-",
  "vfkit",
  "krunkit",
  "firecracker",
  "cloud-hypervisor",
  "launchd_sim",
];

/**
 * The programs that start a guest system on a Mac and stay above it, by their
 * whole names: ending one can end its machine.
 */
export const MACHINE_HOSTS: readonly string[] = [
  "tart",
  "limactl",
  "colima",
  "UTM",
  "VBoxHeadless",
  "vmware-vmx",
  "prl_vm_app",
];

/** A Mac lists a program's name cut at 31 characters. */
export const MAC_NAME_LENGTH = 31;

/** Linux lists a program's name cut at 15 characters. */
const LINUX_NAME_LENGTH = 15;

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Whether a program name as the system lists it, cut short or not, is one of `programs`. */
export function isMachineProgram(
  name: string,
  programs: readonly string[] = MACHINE_PROGRAMS,
): boolean {
  return programs.some(
    (program) =>
      name.startsWith(program) || (name.length >= LINUX_NAME_LENGTH && program.startsWith(name)),
  );
}

/** Each listed program's files from lsof's `-F pn` listing; only paths are kept. */
export function machineFilesFromLsof(text: string): Map<number, string[]> {
  const files = new Map<number, string[]>();
  let pid = 0;
  for (const line of text.split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") {
      pid = Number(value);
      if (Number.isSafeInteger(pid) && pid > 0) files.set(pid, []);
    } else if (line[0] === "n" && value.startsWith("/") && pid > 0) files.get(pid)?.push(value);
  }
  return files;
}

/**
 * This user's machine programs and their open files, or null when they could
 * not be read. On Linux the program names come from the process table's own
 * pass (`names`), and only those programs' open files are read.
 */
export async function readMachinePrograms(
  names?: ReadonlyMap<number, string>,
  programs: readonly string[] = MACHINE_PROGRAMS,
): Promise<Map<number, string[]> | null> {
  const platform = hostPlatform();
  if (platform === "darwin") {
    const uid = process.getuid?.();
    const pattern = `/^(${programs.map((program) => escapeRegex(program.slice(0, MAC_NAME_LENGTH))).join("|")})/`;
    const listed = await readLsof(
      ["-a", ...(uid === undefined ? [] : ["-u", String(uid)]), "-c", pattern, "-F", "pn"],
      { timeoutMs: RESOURCE_READ_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 },
    );
    // lsof exits 1 with nothing listed when no program matched.
    return listed === null ? new Map() : machineFilesFromLsof(listed);
  }
  if (platform === "linux") {
    if (!names) return null;
    const machines = [...names].filter(([, name]) => isMachineProgram(name, programs));
    return new Map(
      await Promise.all(
        machines.map(async ([pid]) => [pid, await procOpenFiles(pid)] as [number, string[]]),
      ),
    );
  }
  // Windows runs WSL 2's distributions in one machine they all share, and
  // Hyper-V's machines in worker programs of the system account, whose files
  // this user cannot list.
  return null;
}
