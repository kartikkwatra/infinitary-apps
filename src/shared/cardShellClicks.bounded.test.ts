import { expect, it } from "vitest";
import { needsOwnSettings } from "./cardShellClicks";

// Controlling-window handovers: neither Devices nor Secrets may consume an older peer's unsupported offer.
it("treats Devices and Secrets support independently on every pairing", () => {
  for (const move of [false, true]) {
    for (const secrets of [false, true]) {
      const support = { move, secrets };
      expect(needsOwnSettings({ kind: "open", target: "devices", fromHome: true }, support)).toBe(
        !move,
      );
      expect(
        needsOwnSettings(
          { kind: "open", target: "settings", section: "secrets", fromHome: true },
          support,
        ),
      ).toBe(!secrets);
      expect(needsOwnSettings({ kind: "open", target: "devices" }, support)).toBe(false);
    }
  }
});
