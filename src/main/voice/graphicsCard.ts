import { readdirSync, readlinkSync } from "node:fs";
import { basename, join } from "node:path";
import { settingFrom } from "@shared/envSettings";
import { app } from "electron";
import { hostPlatform } from "../../core/platform";

/**
 * The kernel drivers of the graphics cards the speech library's Linux build
 * runs Whisper on, through Vulkan: Intel's, AMD's and NVIDIA's on an x64
 * desktop (docs/architecture.md section 8, "Where speech runs"). A virtual
 * or display-only device is none of them, and neither is a processor
 * standing in for a card, which would take minutes over a sentence.
 */
const LINUX_GRAPHICS_DRIVERS = new Set(["i915", "xe", "amdgpu", "nvidia", "nouveau"]);

/** The kernel drivers of this Linux computer's render nodes (`/sys/class/drm/renderD*`, whose device names its driver). */
function linuxRenderDrivers(sysfs: string): Set<string> {
  const drm = join(sysfs, "class", "drm");
  let nodes: string[];
  try {
    nodes = readdirSync(drm).filter((entry) => entry.startsWith("renderD"));
  } catch {
    return new Set();
  }
  const drivers = new Set<string>();
  for (const node of nodes) {
    try {
      drivers.add(basename(readlinkSync(join(drm, node, "device", "driver"))));
    } catch {}
  }
  return drivers;
}

/**
 * Whether a Linux computer has a graphics card for speech: a render node the
 * kernel made for one of those cards.
 */
export function linuxGraphicsCard(sysfs = "/sys"): boolean {
  return [...linuxRenderDrivers(sysfs)].some((driver) => LINUX_GRAPHICS_DRIVERS.has(driver));
}

/**
 * The Vulkan driver manifests to hide so the speech library opens another
 * card than the discrete one it prefers (docs/architecture.md section 8, "A
 * graphics card too small for the model"), as `VK_LOADER_DRIVERS_DISABLE`
 * patterns; null where no other card would remain. The library asks Dawn
 * for a high-performance adapter, which takes a discrete card before an
 * integrated one whatever either's memory, and its Node binding takes no
 * adapter choice, so hiding the discrete card's driver from the Vulkan
 * loader is the one way to reach the other (#1503's reproduction). An
 * NVIDIA card, on NVIDIA's driver (`nvidia_icd.json`) or Mesa's
 * (`nouveau_icd.*.json`), gives way to an Intel or AMD one beside it, and
 * an AMD card (Mesa's `radeon_icd.*.json`, AMD's `amd_icd64.json`) to an
 * Intel one. A loader older than 1.3.234 ignores the variable, and the
 * helper then fails on the same card again.
 */
export function linuxOtherCardHiding(sysfs = "/sys"): string | null {
  const drivers = linuxRenderDrivers(sysfs);
  const intel = drivers.has("i915") || drivers.has("xe");
  const amd = drivers.has("amdgpu");
  const nvidia = drivers.has("nvidia") || drivers.has("nouveau");
  if (nvidia && (intel || amd)) return "*nvidia*,*nouveau*";
  if (amd && intel) return "*radeon*,*amd*";
  return null;
}

/**
 * Whether this computer has a graphics card its speech library can run on.
 * Every Mac has one (Metal), and Linux reads the kernel's render nodes; a
 * system with no check of its own yet, such as Windows, leaves it to what its
 * library lists. A development or end-to-end run stands in the answer with
 * INFINITARY_GRAPHICS_CARD (`present` or `absent`), as it does the microphone's.
 */
export function hasGraphicsCard(platform: string = hostPlatform()): boolean {
  if (!app.isPackaged) {
    const standIn = settingFrom(process.env, "GRAPHICS_CARD")?.trim();
    if (standIn === "present" || standIn === "absent") return standIn === "present";
  }
  return platform === "linux" ? linuxGraphicsCard() : true;
}

/**
 * The environment the voice helper starts with to run on another card than
 * the one its speech library chose, or null where this computer has none to
 * move to: Linux alone, whose Vulkan loader can hide a driver. A Mac has one
 * graphics device, and Windows' Dawn runs on Direct3D, which no variable
 * steers.
 */
export function otherCardEnv(
  platform: string = hostPlatform(),
  sysfs = "/sys",
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv | null {
  if (platform !== "linux") return null;
  const hiding = linuxOtherCardHiding(sysfs);
  if (!hiding) return null;
  // Keep what the person already hides from the loader.
  const already = env.VK_LOADER_DRIVERS_DISABLE?.trim();
  return { VK_LOADER_DRIVERS_DISABLE: already ? `${already},${hiding}` : hiding };
}
