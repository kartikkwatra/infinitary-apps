import type { CoreInvokeChannel } from "@shared/ipc";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { CommandWaits, commandStore } from "../orchestrator/commandWaits";
import { COMMAND_WAIT_MS } from "../session/stillRunning";
import { InboxStore } from "../storage/inboxStore";
import { SettingsStore } from "../storage/settingsStore";
import { ChangeLines } from "./changeLines";

// Intent: outside issue #2549, whose reporter read that the model had run out of time while an
// unanswered computer held the line: the first mate says what its command waits for.

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

/** The first mate's app_change of an account on the computer named Studio, which never answers. */
function changesOnStudio() {
  const db = freshDatabase();
  const settings = new SettingsStore(db);
  const inbox = new InboxStore(db);
  const waits = new CommandWaits<null>({
    now: () => Date.now(),
    disposed: () => false,
    heldTurn: () => null,
    asksOf: () => [],
    store: () => commandStore(settings, inbox),
    drain: () => {},
  });
  const lines = new ChangeLines((id) => (id === "d-1" ? "Studio" : undefined));
  const tool = waits.bound({
    name: "app_change",
    run: (params: unknown, signal?: AbortSignal) =>
      lines.ask(
        "inf:accounts:rename",
        ["acct_1", (params as { value: { label: string } }).value.label, "d-1"],
        "account-rename",
        { kind: "firstmate", wake: "captain", signal },
        () => new Promise<never>(() => {}),
      ),
  } as unknown as Parameters<typeof waits.bound>[0]);
  return (label: string) => tool.run({ action: "account-rename", value: { label } });
}

it("names the computer a command waits for once it leaves its turn", async () => {
  const rename = changesOnStudio();
  const answer = rename("Work");
  await vi.advanceTimersByTimeAsync(COMMAND_WAIT_MS);
  expect((await answer).text).toContain("It waits for Studio to answer.");
});

it("names the earlier change a command waits behind", async () => {
  const rename = changesOnStudio();
  void rename("One");
  void rename("Two");
  const third = rename("Three");
  // The first let its line go at two minutes, when all three left their turns.
  await vi.advanceTimersByTimeAsync(COMMAND_WAIT_MS);
  await third;
  await vi.advanceTimersByTimeAsync(30_000);
  expect((await rename("Three")).text).toContain(
    "It has changed nothing yet: it waits its turn behind an earlier change, account-rename on Studio, which has had no answer for 30 seconds.",
  );
});

// The rule its fix must hold: a change that waits on another computer never holds this computer's own.
it.each<[CoreInvokeChannel, unknown[]]>([
  ["inf:devices:tailscale:set", [{ enabled: true, deviceId: "d-1" }]],
  ["inf:accounts:use-saved-reset", ["acct_1", { deviceId: "d-1" }]],
  ["inf:retention:delete-outside", []],
  ["inf:retention:kept-files:set", ["week"]],
])(
  "lets this computer's own change run while %s waits on another computer",
  async (channel, args) => {
    const lines = new ChangeLines(() => undefined);
    void lines.ask(channel, args, "direction", undefined, () => new Promise<never>(() => {}));
    let saved = false;
    void lines.ask("inf:knowledge:direction:set", [], "direction", undefined, async () => {
      saved = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(saved).toBe(true);
  },
);
