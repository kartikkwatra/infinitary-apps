import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cardShareable } from "./cardLinks";
import { type Card, cardSchema } from "./cards";

/**
 * Which cards offer Share (INF-14427's plan, part 3): never a card the app raised, and never one whose button signs
 * in, pays, opens a secret or grants a consent.
 */

const DECISION = readFileSync(
  join(import.meta.dirname, "../../tests/share-page/cards/decision.html"),
  "utf8",
);

function card(overrides: Partial<Card> = {}): Card {
  return cardSchema.parse({
    id: "card-webkit-packets",
    status: "ready",
    author: "crewmate",
    priority: 10,
    title: "WebKit lets a shared card's script send packets out",
    meta: "crewmate",
    body: DECISION,
    actions: [
      { id: "warning", label: "Keep the warning page" },
      { id: "allow", label: "Allow scripts in Safari" },
    ],
    createdAt: Date.parse("2026-12-10T18:00:00Z"),
    taskId: "9e2a781e",
    ...overrides,
  });
}

describe("which cards offer Share", () => {
  it("offers it on a crewmate's decision whose buttons only answer", () => {
    expect(cardShareable(card(), false)).toBe(true);
  });

  it("never on a card the app raised", () => {
    expect(cardShareable(card({ author: "host" }), false)).toBe(false);
  });

  it("never on a card whose task keeps a consent on it outside its buttons", () => {
    expect(cardShareable(card(), true)).toBe(false);
  });

  it.each([
    ["signs in where projects live", { kind: "open", target: "projects", signIn: "github.com" }],
    ["signs in again on an account", { kind: "host", op: "restore-account", arg: "claude" }],
    ["pays past a cost limit", { kind: "host", op: "allow-cost", arg: "limit-1" }],
    ["lets a project's code leave", { kind: "host", op: "allow-cloud", arg: "{}" }],
    ["opens a secret", { kind: "host", op: "secrets-bring", arg: "{}" }],
    ["grants an integration's write", { kind: "request_write", ask: "ask-1" }],
    ["hands the task's browser over", { kind: "open", target: "browser" }],
  ])("never on a card whose button %s", (_what, effect) => {
    const shown = card({
      actions: [
        { id: "yes", label: "Allow", effect } as Card["actions"][number],
        { id: "no", label: "Not now" },
      ],
    });
    expect(cardShareable(shown, false)).toBe(false);
  });

  it("still offers it on a card whose button only opens Settings", () => {
    const shown = card({
      actions: [
        { id: "open", label: "Open Settings", effect: { kind: "open", target: "settings" } },
      ],
    });
    expect(cardShareable(shown, false)).toBe(true);
  });
});
