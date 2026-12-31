import { join } from "node:path";
import type { Said } from "@shared/i18n/said";
import { SECRETS_WORDS } from "@shared/secrets";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type DisposableCustody,
  disposableCustody,
} from "../../../tests/helpers/disposableCustody";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { secretsSignInValues } from "../forge/signInValues";
import { ask, boxes, fixture, scriptFolder } from "./settingsTestKit";
import { startSecrets } from "./wiring";

// Intent: issue #3433: a kept secret's use whose keyring stalls waits, asks again and goes on by itself; the time it spends waiting
// on the keyring is not the use's own five minutes; and the person is told
// that the keyring is not answering. The controller, protected owner and
// journal are the real ones; the store is a stand-in that reports silence as
// the Linux adapter does.
const MINUTE = 60_000;

/** Makes the store silent, or lets it answer again. */
function silence(custody: DisposableCustody, silent: boolean): void {
  custody.state = silent ? "unavailable" : "open";
  custody.silent = () => silent;
}

/** Passes `ms` of the fake clock a second at a time, with real turns between for the files a use writes. */
async function pass(ms: number): Promise<void> {
  for (let passed = 0; passed < ms; passed += 1_000) {
    await vi.advanceTimersByTimeAsync(1_000);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("a use whose store stops answering", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function begun() {
    let start = () => {};
    const starting = new Promise<void>((resolve) => {
      start = resolve;
    });
    let reached = () => {};
    const checked = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const secrets = integrationKeys({
      beforeUse: async () => {
        reached();
        await starting;
      },
    });
    const values = secretsSignInValues(secrets.keys);
    const kept = await values.keep("invented-refresh-token", "GitHub sign-in: octo");
    if (!kept) throw new Error("The sign-in was not kept.");
    const spent: string[] = [];
    const used = values.use({
      host: "github.com",
      name: "GitHub",
      kept,
      use: "renew",
      work: async (value) => {
        spent.push(value);
        return "renewed";
      },
    });
    await checked;
    return { custody: secrets.custody, start, spent, used };
  }

  it("goes on once it answers, though the wait outlasted the use's own time", async () => {
    const f = await begun();
    await pass(2 * MINUTE);
    silence(f.custody, true);
    f.start();
    await pass(4 * MINUTE);
    expect(f.spent).toEqual([]);
    silence(f.custody, false);
    await pass(2_000);
    expect(await f.used).toEqual({ value: "renewed" });
    expect(f.spent).toEqual(["invented-refresh-token"]);
  });

  it("goes on once it answers, when it was asked during the stall", async () => {
    const secrets = integrationKeys();
    const values = secretsSignInValues(secrets.keys);
    const kept = await values.keep("invented-refresh-token", "GitHub sign-in: octo");
    if (!kept) throw new Error("The sign-in was not kept.");
    silence(secrets.custody, true);
    const work = vi.fn(async (value: string) => value);
    const used = values.use({ host: "github.com", name: "GitHub", kept, use: "read", work });
    await pass(4 * MINUTE);
    expect(work).not.toHaveBeenCalled();
    silence(secrets.custody, false);
    await pass(2_000);
    expect(await used).toEqual({ value: "invented-refresh-token" });
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("gives the use up unspent, naming the silence, when no answer comes", async () => {
    const f = await begun();
    silence(f.custody, true);
    f.start();
    await pass(5 * MINUTE + 2_000);
    expect(await f.used).toEqual({ problem: "silent" });
    expect(f.spent).toEqual([]);
  });
});

describe("telling the person that the keyring is not answering", () => {
  function home() {
    const custody = disposableCustody();
    const setup = vi.spyOn(custody as Required<DisposableCustody>, "setup");
    let hear: (silent: boolean) => void = () => {};
    custody.onSilent = (heard) => {
      hear = heard;
    };
    const userData = scratchDir("secrets-silent-");
    const lines: Said[] = [];
    const pushed: string[] = [];
    const { secrets } = startSecrets({
      host: { custody },
      userData,
      worktreesDir: join(userData, "worktrees"),
      beforeUse: async () => {},
      supervisor: {
        cards: {
          get: () => undefined,
          values: () => [].values(),
          hostCards: { raiseHostCard: () => {}, withdrawHostCard: () => {} },
        },
        steer: {
          secretsUseStarted: () => {},
          secretsUseEnded: () => {},
          secretsAnswered: () => {},
        },
        hostOps: { setSecretsDecision: () => {} },
      },
      tasks: {
        get: () => undefined,
        onChange: () => () => {},
        closedSince: () => false,
        listedTasks: { setReader: () => {} } as never,
        projects: { get: () => undefined },
      },
      emit: (channel) => pushed.push(channel),
      homeName: () => "Lab server",
      note: (line) => lines.push(line),
    });
    return { custody, secrets, setup, lines, pushed, hear: (silent: boolean) => hear(silent) };
  }

  it("adds one feed line for a keyring that comes and goes, and has Settings read again each time", () => {
    const h = home();
    h.hear(true);
    h.hear(false);
    h.hear(true);
    expect(h.lines).toEqual([{ m: "secretsKeyringUnanswered", a: { computer: "Lab server" } }]);
    expect(h.pushed.filter((channel) => channel === "inf:secrets:changed")).toHaveLength(3);
  });

  it.each([1, 2])(
    "says on a card of %i waiting uses why Allow did nothing, and allows once it answers",
    async (uses) => {
      const f = fixture({ joined: { homeName: () => "Lab server" } });
      await f.put("release-key");
      const w = await scriptFolder();
      const asked: string[] = [];
      for (let n = 1; n <= uses; n += 1)
        asked.push(
          (await ask(f, w, `task-${n}`, `u${n}`, ["/bin/sh", w.script, `--n${n}`])).request,
        );
      const allow = () =>
        f.click(SECRETS_WORDS.once, f.up()[0], uses > 1 ? boxes(asked) : undefined);
      silence(f.custody, true);
      await allow();
      expect(f.up()[0]?.body).toContain(
        "This use is still waiting. The keyring on Lab server is not answering. Once it answers, review this use again.",
      );
      expect(f.up()[0]?.body).not.toContain("Unlock the system");
      expect(f.confirms()).toBe(0);
      silence(f.custody, false);
      await allow();
      for (const request of asked) await f.ended(request);
      expect(await w.ran()).toEqual(asked.map((_request, index) => `--n${index + 1}`));
    },
  );

  it("shows Settings the silence without asking the store what else it lacks", async () => {
    const h = home();
    await h.secrets.view();
    h.setup.mockClear();
    silence(h.custody, true);
    expect(await h.secrets.view()).toMatchObject({ availability: "unavailable", unanswered: true });
    expect(h.setup).not.toHaveBeenCalled();
    silence(h.custody, false);
    expect(await h.secrets.view()).not.toHaveProperty("unanswered");
  });

  // Intent: the live proof of issue #3433, where Settings went on saying that
  // the keyring is not answering, after an Allow it could not serve, once it answered.
  it.each([
    { back: "open", availability: "available" },
    { back: "locked", availability: "locked" },
  ] as const)(
    "drops the line an Allow left in Settings once the keyring answers $back",
    async (answer) => {
      const f = fixture({ joined: { homeName: () => "Lab server" } });
      await f.put("release-key");
      const w = await scriptFolder();
      await ask(f, w, "task-1", "u1", ["/bin/sh", w.script]);
      silence(f.custody, true);
      await f.click(SECRETS_WORDS.once, f.up()[0]);
      const line =
        "This use is still waiting. The keyring on Lab server is not answering. Once it answers, review this use again.";
      expect((await f.settings.view()).message).toBe(line);
      silence(f.custody, false);
      f.custody.state = answer.back;
      expect(await f.settings.view()).toMatchObject({
        availability: answer.availability,
        message: null,
      });
    },
  );

  // Intent: the live proof of issue #3433, where uses that ended while Settings
  // waited each sent it back for another whole wait, until the keyring answered.
  it("shows Settings the silence after one wait, though a use ends meanwhile", async () => {
    const f = fixture();
    await f.put("release-key");
    const w = await scriptFolder();
    const use = await ask(f, w, "task-1", "u1", ["/bin/sh", w.script]);
    silence(f.custody, true);
    let reads = 0;
    let giveUp = () => {};
    let askAgain = (_said: string) => {};
    const askedAgain = new Promise<string>((resolve) => {
      askAgain = resolve;
    });
    f.custody.read = () => {
      reads += 1;
      if (reads > 1) askAgain("asked the store again");
      return new Promise((resolve) => {
        giveUp = () => resolve({ kind: "unavailable" });
      });
    };
    const drawn = f.settings.view();
    await vi.waitFor(() => expect(reads).toBe(1));
    await f.click(SECRETS_WORDS.deny, f.up()[0]);
    giveUp();
    // A `vi.waitFor` left polling here would move the fake clock of the next file this worker runs.
    const shown = await Promise.race([drawn, askedAgain]);
    expect(shown).toMatchObject({
      unanswered: true,
      uses: [{ request: use.request, state: "denied" }],
    });
  });
});
