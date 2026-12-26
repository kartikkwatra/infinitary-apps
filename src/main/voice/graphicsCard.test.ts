import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: true } }));

import { linuxGraphicsCard, otherCardEnv } from "./graphicsCard";

const made: string[] = [];

/**
 * A `/sys` whose render nodes belong to `drivers`, laid out as the kernel
 * does: `class/drm/renderD128/device/driver` links to the driver's folder
 * under `bus/pci/drivers`.
 */
function sysfsWith(...drivers: string[]): string {
  const sysfs = mkdtempSync(join(tmpdir(), "graphics-card-"));
  made.push(sysfs);
  drivers.forEach((driver, index) => {
    const device = join(sysfs, "class", "drm", `renderD${128 + index}`, "device");
    mkdirSync(device, { recursive: true });
    const folder = join(sysfs, "bus", "pci", "drivers", driver);
    mkdirSync(folder, { recursive: true });
    symlinkSync(folder, join(device, "driver"));
  });
  return sysfs;
}

afterEach(() => {
  for (const sysfs of made.splice(0)) rmSync(sysfs, { recursive: true, force: true });
});

// #1503: a 2 GB NVIDIA card beside Intel graphics could not hold the speech
// model, and the speech library never tried the Intel graphics, which could.
describe("the other card the voice helper can move to", () => {
  it("hides NVIDIA's Vulkan drivers when an Intel or AMD card is beside it", () => {
    const hidden = { VK_LOADER_DRIVERS_DISABLE: "*nvidia*,*nouveau*" };
    expect(otherCardEnv("linux", sysfsWith("i915", "nvidia"), {})).toEqual(hidden);
    expect(otherCardEnv("linux", sysfsWith("xe", "nouveau"), {})).toEqual(hidden);
    expect(otherCardEnv("linux", sysfsWith("amdgpu", "nvidia"), {})).toEqual(hidden);
  });

  it("hides AMD's Vulkan drivers when Intel graphics are beside an AMD card", () => {
    expect(otherCardEnv("linux", sysfsWith("i915", "amdgpu"), {})).toEqual({
      VK_LOADER_DRIVERS_DISABLE: "*radeon*,*amd*",
    });
  });

  it("keeps what the person already hides from the Vulkan loader", () => {
    expect(
      otherCardEnv("linux", sysfsWith("i915", "nvidia"), {
        VK_LOADER_DRIVERS_DISABLE: "*lvp*",
      }),
    ).toEqual({ VK_LOADER_DRIVERS_DISABLE: "*lvp*,*nvidia*,*nouveau*" });
  });

  it("finds none with one card, and none off Linux", () => {
    for (const only of ["nvidia", "i915", "amdgpu"]) {
      expect(otherCardEnv("linux", sysfsWith(only), {})).toBeNull();
    }
    expect(otherCardEnv("linux", sysfsWith(), {})).toBeNull();
    expect(otherCardEnv("win32", sysfsWith("i915", "nvidia"), {})).toBeNull();
    expect(otherCardEnv("darwin", sysfsWith("i915", "nvidia"), {})).toBeNull();
  });

  it("still counts a card for speech by its driver", () => {
    expect(linuxGraphicsCard(sysfsWith("virtio_gpu", "nvidia"))).toBe(true);
    expect(linuxGraphicsCard(sysfsWith("virtio_gpu"))).toBe(false);
  });
});
