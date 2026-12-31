import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import { SECRETS_WORDS } from "@shared/secrets";
import { describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ProtectedSecrets } from "./protected";
import { SECRET_REQUEST_LIFETIME_MS } from "./requests";
import { SecretsSettings } from "./settings";

/**
 * Intent: the approved plan behind INF-18859 ("Why it asks: the real reason,
 * from the check that decided to ask"), for the captain's "why is it still
 * asking me??". Each case reads the sentence on the card a real ask raised,
 * after real earlier yeses. Custody and confirmation are disposable stand-ins;
 * the program is a real shell script. What a run on another computer says is
 * `taskUsesElsewhere.test.ts`'s.
 */

type Raised = Omit<Card, "author" | "priority" | "status" | "createdAt">;

const TASK = "release-task";
const OTHER = "nightly-task";
const KEY = "release-key";
const SECOND = "store-key";
const UNUSED = "mail-key";

async function fixture() {
  const custody = disposableCustody();
  const dir = scratchDir("secrets-why-asks-");
  const cwd = scratchDir("secrets-why-asks-work-");
  await writeFile(join(cwd, "upload.sh"), 'test -n "$KEY"\n');
  const cards: Raised[] = [];
  const now = Date.UTC(2026, 11, 27, 20);
  let asks = 0;
  const make = () => {
    const settings = new SecretsSettings({
      open: (initialize) =>
        ProtectedSecrets.open({
          dir,
          custody,
          initialize,
          environment: () => ({}),
          now: () => now,
          authentication: { available: async () => true, confirm: async () => true },
          sameProject: () => true,
        }),
      raise: (card) => {
        cards.push(card);
      },
      withdraw: () => {},
      changed: () => {},
      now: () => now,
    });
    return settings;
  };
  let settings = make();
  const entry = async (ref: string) =>
    (await settings.view()).entries.find((one) => one.ref === ref);
  const save = async (ref: string) => {
    const kept = await entry(ref);
    await settings.put({
      ref,
      label: ref,
      value: `invented-${ref}-${kept?.version ?? 0}`,
      expectedVersion: kept?.version ?? 0,
      expectedRevision: kept?.revision ?? null,
      environment: "",
    });
  };
  await save(KEY);
  await save(SECOND);

  /** The sentence beside Why it asks on the card this ask raised. */
  const why = (raised: number) => {
    expect(cards.length).toBeGreaterThan(raised);
    return /<dt>Why it asks<\/dt><dd>([^<]*)<\/dd>/.exec(cards.at(-1)?.body ?? "")?.[1];
  };
  const program = async (refs: readonly string[] = [KEY], task = TASK) => {
    const raised = cards.length;
    const [first, second] = refs;
    const receipt = await settings.commandFor({ task }).inject({
      id: `upload-${++asks}`,
      reason: "Upload the signed build",
      cwd,
      argv: ["/bin/sh", join(cwd, "upload.sh")],
      env: { KEY: first ?? "", ...(second ? { SECOND: second } : {}) },
    });
    expect(receipt.state).toBe("waiting");
    return why(raised);
  };
  /** Presses one of the newest card's allows and lets its use end. */
  const press = async (label: string) => {
    const effect = cards.at(-1)?.actions.find((action) => action.label === label)?.effect;
    if (effect?.kind !== "host" || effect.op !== "secrets-decision" || !effect.arg)
      throw new Error(`The card offers no ${label}.`);
    await settings.decide(effect.arg);
    await vi.waitFor(async () => {
      const states = (await settings.view()).uses.map((use) => use.state);
      expect(states).not.toContain("waiting");
      expect(states).not.toContain("executing");
    });
  };
  return {
    program,
    press,
    save,
    remove: async (ref: string) => {
      const kept = await entry(ref);
      const owner = await settings.ready();
      expect(await owner?.protected.forgetSecret(ref, kept?.version, kept?.revision)).toBe(true);
    },
    alwaysOff: async () => {
      const { question } = await settings.action({ kind: "always-off", ref: KEY });
      const off = await settings.action({ kind: "answer", pass: question?.confirm.pass ?? "" });
      expect(off.alwaysAllowed ?? []).toEqual([]);
    },
    endInSettings: async () => {
      const [kept] = (await settings.view()).allowances ?? [];
      await settings.action({ kind: "end-allowance", id: kept?.id ?? "" });
    },
    askEachTime: async (ref = KEY) => {
      const owner = (await settings.ready())?.protected;
      const proposal = owner?.proposeAuthority({
        rules: [{ id: "ask-release", effect: "ask", secret: ref }],
        devices: [],
      });
      if (!owner || !proposal) throw new Error("No proposal.");
      const proof = await owner.confirmAuthority(
        proposal.digest,
        now + SECRET_REQUEST_LIFETIME_MS,
        "Save the Ask rule",
      );
      expect(await owner.saveAuthority(proposal.authority, proof)).toBe("stored");
    },
    restart: () => {
      settings = make();
    },
  };
}

const { once, task: forTask, always } = SECRETS_WORDS;

const FIRST = "This task has not asked for this before.";
const ONCE = "Your last yes to this task was Only this time.";
const ENDED = "Your earlier yes to this task has ended.";
const REPLACED = "This secret was replaced after your yes to this task.";
const OTHER_SECRET = "Your yes to this task covered another secret.";

describe("Why a Secrets card says it asks", () => {
  it("counts the project's other tasks allowed the secret today on a task's first ask", async () => {
    const f = await fixture();
    expect(await f.program([KEY], OTHER)).toBe(FIRST);
    await f.press(once);
    expect(await f.program()).toBe(
      "This task has not asked for this before. Your yes to 1 other task today covered only that task.",
    );
  });

  it("names Only this time after a program's use", async () => {
    const f = await fixture();
    await f.program();
    await f.press(once);
    expect(await f.program()).toBe(ONCE);
  });

  it("says a task's yes covered another secret", async () => {
    const f = await fixture();
    await f.program();
    await f.press(forTask);
    expect(await f.program([SECOND])).toBe(OTHER_SECRET);
  });

  it("says a secret was replaced, whatever else the task's yes held or followed", async () => {
    const alone = await fixture();
    await alone.program();
    await alone.press(once);
    await alone.program();
    await alone.press(forTask);
    await alone.save(KEY);
    expect(await alone.program()).toBe(REPLACED);

    const beside = await fixture();
    await beside.program([KEY, SECOND]);
    await beside.press(forTask);
    await beside.save(KEY);
    // A rule saved for a secret this task never used changes nothing about its yes.
    await beside.save(UNUSED);
    await beside.askEachTime(UNUSED);
    expect(await beside.program([KEY, SECOND])).toBe(REPLACED);
    // A newer Only this time ends that reason, and the card speaks of the yes the task still holds.
    await beside.press(once);
    expect(await beside.program([KEY, SECOND])).toBe(OTHER_SECRET);

    const removed = await fixture();
    await removed.program();
    await removed.press(forTask);
    await removed.remove(KEY);
    await removed.save(KEY);
    expect(await removed.program()).toBe(REPLACED);
  });

  it("says the person ended the task's yes in Settings, though Only this time came before it", async () => {
    const f = await fixture();
    await f.program();
    await f.press(once);
    await f.program();
    await f.press(forTask);
    await f.endInSettings();
    expect(await f.program()).toBe("You ended your yes to this task in Settings.");
  });

  it("names the setting for a secret set to ask each time", async () => {
    const f = await fixture();
    await f.askEachTime();
    expect(await f.program()).toBe("You set this secret to ask each time in Settings.");
  });

  it("says only what is saved after Always is switched off, and after a restart", async () => {
    const switched = await fixture();
    await switched.program();
    await switched.press(once);
    await switched.program();
    await switched.press(always);
    await switched.alwaysOff();
    expect(await switched.program()).toBe(ENDED);

    const restarted = await fixture();
    await restarted.program();
    await restarted.press(once);
    restarted.restart();
    expect(await restarted.program()).toBe(ENDED);

    const replaced = await fixture();
    await replaced.program([KEY, SECOND]);
    await replaced.press(forTask);
    await replaced.save(KEY);
    replaced.restart();
    expect(await replaced.program([KEY, SECOND])).toBe(OTHER_SECRET);
  });
});
