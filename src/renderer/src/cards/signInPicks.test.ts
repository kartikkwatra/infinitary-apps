import { describe, expect, it } from "vitest";
import { pickedRule, withPick } from "./signInPicks";

/**
 * The review's finding on the captain's ask: a choice made on the Return
 * control question stays when the site's name widens during the hold
 * (docs/task-browser.md, "Signed-in sites").
 */
const HOLD = "session:1";

describe("a rule picked on the Return control question", () => {
  const picks = withPick([], "login.example.com", {
    hold: HOLD,
    site: "login.example.com",
    automatic: false,
  });

  it("stays when the site's name widens", () => {
    expect(pickedRule(picks, HOLD, "example.com")).toBe(false);
  });

  it("can be changed under the wider name", () => {
    const changed = withPick(picks, "example.com", {
      hold: HOLD,
      site: "login.example.com",
      automatic: true,
    });
    expect(pickedRule(changed, HOLD, "example.com")).toBe(true);
  });

  it("does not carry to another site or a later hold", () => {
    expect(pickedRule(picks, HOLD, "example.org")).toBeUndefined();
    expect(pickedRule(picks, "session:2", "example.com")).toBeUndefined();
  });
});
