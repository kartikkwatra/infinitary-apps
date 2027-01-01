import { computerSizeStandIn } from "@core/browser/browserLimit";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  LINUX_4GB_2,
  LINUX_8GB_2,
  LINUX_16GB_4,
  MAC_8GB,
  MAC_16GB,
  MAC_32GB_12,
  MAC_MINI_64GB_14,
  MAC_STUDIO_128GB_20,
} from "../../../tests/helpers/computerSizes";
import { panelMountLimit } from "./panelMountLimit";

/**
 * How many panel mounts a computer's window holds at once, from its own
 * memory: one mount per 256 MiB of installed memory rounded to the nearest
 * GB, from 32 up to 256, so both rails hold a full arrangement on every
 * computer and a Linux container's memory cap counts.
 */

const GIB = 1024 ** 3;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a computer's panel mount limit", () => {
  it.each([
    ["a 4 GB Linux server", LINUX_4GB_2, 32],
    ["an 8 GB Mac", MAC_8GB, 32],
    ["a two-processor 8 GB Linux runner reading 7.75 GiB", LINUX_8GB_2, 32],
    ["a 16 GB Mac", MAC_16GB, 64],
    ["a 16 GB Linux machine reading 15.6 GiB", LINUX_16GB_4, 64],
    ["a 32 GB Mac", MAC_32GB_12, 128],
    ["a 64 GB Mac mini", MAC_MINI_64GB_14, 256],
    ["a 128 GB Mac Studio", MAC_STUDIO_128GB_20, 256],
  ])("is worked out for %s", (_, size, limit) => {
    expect(panelMountLimit(size)).toBe(limit);
  });

  // The cap refuses a mount past it, so a limit past the ceiling would let
  // one computer hold every panel its renderer asks for.
  it("stays from 32 to 256, a whole number, on every computer up to 256 GB", () => {
    const bad: string[] = [];
    for (let eighths = 0; eighths <= 256 * 8; eighths += 1) {
      const base = (eighths * GIB) / 8;
      const readings = eighths % 8 === 0 ? [base - 1, base, base + 1] : [base];
      for (const memoryBytes of readings) {
        const limit = panelMountLimit({ memoryBytes, processors: 8 });
        if (!Number.isInteger(limit) || limit < 32 || limit > 256 || limit % 4 !== 0) {
          bad.push(`${memoryBytes} bytes: ${limit}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("never falls as a computer gains memory", () => {
    let last = 0;
    for (let gib = 0; gib <= 128; gib += 1) {
      const limit = panelMountLimit({ memoryBytes: gib * GIB, processors: 8 });
      expect(limit, `${gib} GB`).toBeGreaterThanOrEqual(last);
      last = limit;
    }
  });

  it("reads the stand-in size a development run gives it", () => {
    const env = { INFINITARY_COMPUTER_SIZE: "16gb/8" };
    expect(panelMountLimit(computerSizeStandIn(env, false) ?? LINUX_4GB_2)).toBe(64);
    expect(computerSizeStandIn(env, true)).toBeUndefined();
  });

  it("is 32 for a reading it cannot use", () => {
    for (const memoryBytes of [Number.NaN, -GIB, 0]) {
      expect(panelMountLimit({ memoryBytes, processors: 8 })).toBe(32);
    }
  });
});
