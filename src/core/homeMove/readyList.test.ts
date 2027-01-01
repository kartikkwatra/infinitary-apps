import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_PROGRAMS_ORDER, HOME_REACH_ORDER } from "@shared/homeMove";
import { setCurrentLanguage } from "@shared/i18n/current";
import { loadLanguage } from "@shared/i18n/load";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { destination, move, oldHome, VERSION } from "../../../tests/helpers/homeMoveHarness";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { DeviceOutOfReachError } from "../connection/connection";
import { HOME_MOVE_WORDS } from "./words";

// The move's git runs at the test run's own priority (docs/test-cohorts.md, "Budgets").
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Real git in the old home's projects, which the Ready list reads, as homeMove.test.ts.
vi.setConfig({ testTimeout: 10_000 });

describe("moving the first mate to a computer that runs work", () => {
  it("warns, without blocking, that the first mate could not update itself on a destination that says so (#1605)", async () => {
    const old = oldHome();
    const to = destination();
    to.incoming = to.incomingAt(undefined, undefined, async () => false);
    const { outgoing } = move(old, to);
    const ready = await outgoing.ready("mini");
    expect(ready.gaps.find((gap) => gap.id === "self-update")).toEqual({
      id: "self-update",
      level: "notes",
      tone: "warn",
      text: HOME_MOVE_WORDS.noSelfUpdate("Mac mini"),
    });
    expect(ready.gaps.filter((gap) => gap.level === "blocks")).toEqual([]);
    const said = destination();
    said.incoming = said.incomingAt(undefined, undefined, async () => true);
    expect((await move(old, said).outgoing.ready("mini")).gaps.map((gap) => gap.id)).not.toContain(
      "self-update",
    );
  });

  it("words the list in the language the old home speaks", async () => {
    const old = oldHome();
    const { outgoing } = move(old, destination(), {
      appVersion: "0.8.0-alpha.599",
      providers: () => [
        { id: "claude", name: "Claude" },
        { id: "openai-codex", name: "Codex" },
      ],
      secretsKept: () => true,
      integrationsSignedIn: () => [{ name: "Slack" }, { name: "Notion" }],
      localTasks: async () => [
        {
          id: "task-1",
          handle: 'INF-1 "Fix the footer"',
          movable: false,
          refusal: 'INF-1 "Fix the footer" kann nicht umziehen: Ihre Prüfungen laufen.',
        },
        { id: "task-2", handle: 'INF-2 "Fix the header"', movable: true },
      ],
    });
    writeFileSync(join(old.project, "draft.md"), "not committed\n");
    await loadLanguage("de");
    setCurrentLanguage("de");
    onTestFinished(() => setCurrentLanguage("en"));
    const gaps = Object.fromEntries(
      (await outgoing.ready("mini")).gaps.map((gap) => [gap.id, gap.text]),
    );
    expect(gaps.version).toBe(
      `Auf Mac mini läuft Infinitary ${VERSION} und auf diesem Computer 0.8.0-alpha.599. Bring zuerst beide auf dieselbe Version.`,
    );
    expect(gaps["task-task-1"]).toBe(
      'INF-1 "Fix the footer" kann nicht umziehen: Ihre Prüfungen laufen. Lass sie fertig werden oder stoppe sie, bevor du deinen ersten Offizier umziehst.',
    );
    expect(gaps.tasks).toBe(
      "Eine gestartete Aufgabe zieht zuerst auf Mac mini um und behält ihren Schlüssel, ihren Branch, ihre Dateien und ihr Protokoll.",
    );
    expect(gaps["sign-ins"]).toBe(
      "Du meldest dich auf Mac mini erneut bei Claude und Codex an. Der Umzug kopiert keine Anmeldung, und dein erster Offizier fragt dich dort nach jeder einzelnen.",
    );
    expect(gaps.secrets).toBe(
      "Deine Geheimnisse bleiben auf diesem Computer, versiegelt mit seinem eigenen Schlüsselbund. Füge sie nach dem Umzug auf Mac mini erneut hinzu.",
    );
    expect(gaps.integrations).toBe(
      "Slack und Notion sind nur auf diesem Computer angemeldet. Verbinde sie nach dem Umzug auf Mac mini erneut.",
    );
    expect(gaps["uncommitted-r1"]).toBe(
      `${old.project} hat Änderungen, die nicht committet sind. Der Umzug nimmt jeden Commit und jeden Branch mit und lässt diese Änderungen im Ordner auf diesem Computer.`,
    );
  });

  it("names each gap on the destination before the click, and refuses to start while one blocks", async () => {
    const old = oldHome();
    const to = destination();
    const { outgoing, orders } = move(old, to, {
      appVersion: "0.8.0-alpha.599",
      providers: () => [
        { id: "claude", name: "Claude" },
        { id: "openai-codex", name: "Codex" },
      ],
      forges: () => [{ host: "github.com", name: "GitHub" }],
      sshComputers: () => [{ id: "studio", name: "Mac Studio" }],
      secretsKept: () => true,
      integrationsSignedIn: () => [{ name: "Slack" }],
      localTasks: async () => [
        {
          id: "task-1",
          handle: 'INF-1 "Fix the footer"',
          movable: false,
          refusal: "Fix the footer is waiting on its checks.",
        },
      ],
    });
    writeFileSync(join(old.project, "draft.md"), "not committed\n");
    const ready = await outgoing.ready("mini");
    expect(ready.gaps.map((gap) => [gap.id, gap.level])).toEqual([
      ["version", "blocks"],
      ["task-task-1", "blocks"],
      ["reached", "notes"],
      ["sign-ins", "notes"],
      ["ssh-studio", "notes"],
      ["secrets", "notes"],
      ["integrations", "notes"],
      ["uncommitted-r1", "notes"],
    ]);
    expect(ready.gaps.find((gap) => gap.id === "integrations")?.text).toBe(
      HOME_MOVE_WORDS.integrations("Mac mini", ["Slack"]),
    );
    expect(ready.gaps.find((gap) => gap.id === "uncommitted-r1")?.text).toBe(
      HOME_MOVE_WORDS.uncommitted(old.project),
    );
    // Dictation stays with the window after a move (docs/view.md).
    expect(ready.gaps.some((gap) => gap.id === "dictation")).toBe(false);
    expect(ready.gaps.find((gap) => gap.id === "sign-ins")?.text).toBe(
      HOME_MOVE_WORDS.signInAgain("Mac mini", ["Claude", "Codex", "GitHub"]),
    );
    expect(ready.gaps.find((gap) => gap.id === "ssh-studio")?.text).toBe(
      HOME_MOVE_WORDS.overSsh("Mac Studio", "Mac mini"),
    );
    expect(await outgoing.start("mini")).toEqual({
      ok: false,
      text: HOME_MOVE_WORDS.version("Mac mini", VERSION, "0.8.0-alpha.599"),
    });
    // It only read that computer: what it says of itself, and whether its addresses answer.
    expect(
      orders.filter((order) => order !== "inf:home:ready" && order !== HOME_REACH_ORDER),
    ).toEqual([]);
  });

  it("names a host's own sign-in once: GitHub's integration row is not signed in here only as well", async () => {
    const old = oldHome();
    const to = destination();
    // GitHub's integration row is the github.com sign-in, and the move's sign-ins note names it.
    const github = { name: "GitHub", forgeHost: "github.com" };
    const { outgoing } = move(old, to, {
      providers: () => [],
      forges: () => [{ host: "github.com", name: "GitHub" }],
      integrationsSignedIn: () => [github, { name: "Slack" }],
    });
    const ready = await outgoing.ready("mini");
    expect(ready.gaps.find((gap) => gap.id === "sign-ins")?.text).toBe(
      HOME_MOVE_WORDS.signInAgain("Mac mini", ["GitHub"]),
    );
    expect(ready.gaps.find((gap) => gap.id === "integrations")?.text).toBe(
      HOME_MOVE_WORDS.integrations("Mac mini", ["Slack"]),
    );
    expect(ready.gaps.filter((gap) => gap.text.includes("GitHub"))).toHaveLength(1);
    // With no other integration, the list has no line on integrations at all.
    const alone = move(old, to, {
      providers: () => [],
      forges: () => [{ host: "github.com", name: "GitHub" }],
      integrationsSignedIn: () => [github],
    });
    const gaps = (await alone.outgoing.ready("mini")).gaps;
    expect(gaps.map((gap) => gap.id)).not.toContain("integrations");
    expect(gaps.filter((gap) => gap.text.includes("GitHub"))).toHaveLength(1);
  });

  // INF-13042: the destination's work service hands its own sign-ins to the first mate arriving
  // there, so the Ready list names only the sign-ins the destination lacks.
  it("names only the sign-ins the destination does not hold itself", async () => {
    const old = oldHome();
    const to = destination();
    const signedIn = {
      providers: () => [
        { id: "claude", name: "Claude" },
        { id: "openai-codex", name: "Codex" },
      ],
      forges: () => [
        { host: "github.com", name: "GitHub" },
        { host: "gitlab.com", name: "GitLab" },
      ],
    };
    const some = move(old, to, {
      ...signedIn,
      signInsThere: async () => ({ providers: ["claude"], forges: ["github.com"] }),
    });
    expect(
      (await some.outgoing.ready("mini")).gaps.find((gap) => gap.id === "sign-ins")?.text,
    ).toBe(HOME_MOVE_WORDS.signInAgain("Mac mini", ["Codex", "GitLab"]));
    const all = move(old, to, {
      ...signedIn,
      signInsThere: async () => ({
        providers: ["claude", "openai-codex"],
        forges: ["github.com", "gitlab.com"],
      }),
    });
    expect((await all.outgoing.ready("mini")).gaps.map((gap) => gap.id)).not.toContain("sign-ins");
    // A destination that cannot say what it holds is asked for every sign-in, as before.
    const unknown = move(old, to, { ...signedIn, signInsThere: async () => null });
    expect(
      (await unknown.outgoing.ready("mini")).gaps.find((gap) => gap.id === "sign-ins")?.text,
    ).toBe(HOME_MOVE_WORDS.signInAgain("Mac mini", ["Claude", "Codex", "GitHub", "GitLab"]));
  });

  it("blocks the move to a computer that cannot take it now, and asks it nothing", async () => {
    const old = oldHome();
    const to = destination();
    // In reach on a version that does not speak the move, or out of reach altogether.
    const silent = move(old, to, { speaksMove: () => false });
    expect((await silent.outgoing.ready("mini")).gaps).toEqual([
      { id: "out-of-reach", level: "blocks", text: HOME_MOVE_WORDS.outOfReach("Mac mini") },
    ]);
    expect(await silent.outgoing.start("mini")).toEqual({
      ok: false,
      text: HOME_MOVE_WORDS.outOfReach("Mac mini"),
    });
    expect(silent.orders).toEqual([]);
    expect(silent.held).toEqual([]);
    // It went out of reach between the offer and the click: the Ready list's own ask fails.
    const gone = move(old, to, {
      ask: async () => {
        throw new DeviceOutOfReachError();
      },
    });
    expect(await gone.outgoing.start("mini")).toEqual({
      ok: false,
      text: HOME_MOVE_WORDS.outOfReach("Mac mini"),
    });
    expect(gone.held).toEqual([]);
    expect(to.started).toEqual([]);
  });

  // INF-7295's plan, the captain's "why do we have tasks that can't be read?":
  // a destination that stops answering while each task is read against it is
  // that computer's one line, never a reason a task cannot move.
  it("names a destination that stopped answering once, as its own line, and never a task", async () => {
    const old = oldHome();
    const refusal = (key: string) =>
      `${key} "Fix the footer" cannot move: Infinitary could not read what Mac mini runs.`;
    const { outgoing } = move(old, destination(), {
      localTasks: async () => [
        {
          id: "task-1",
          handle: 'INF-1 "Fix the footer"',
          movable: false,
          refusal: refusal("INF-1"),
          unanswered: true,
        },
        {
          id: "task-2",
          handle: 'INF-2 "Fix the footer"',
          movable: false,
          refusal: refusal("INF-2"),
          unanswered: true,
        },
      ],
    });
    const stopped = {
      id: "stopped-answering",
      level: "blocks",
      text: "Mac mini stopped answering while Infinitary checked it. Try again in a moment.",
    };
    const gaps = (await outgoing.ready("mini")).gaps;
    expect(gaps.filter((gap) => gap.level === "blocks")).toEqual([stopped]);
    expect(await outgoing.start("mini")).toEqual({ ok: false, text: stopped.text });
  });
});

// Intent: INF-13018 Fix 3. After a move, two local servers started a Node the new
// computer did not have, and the Ready list said nothing; it now asks that computer.

describe("the Ready list's local server programs", () => {
  /** A folder holding one program the destination has, as nvm keeps one Node. */
  function installed() {
    const bin = join(scratchDir("infinitary-move-programs-"), "v24.13.1", "bin");
    mkdirSync(bin, { recursive: true });
    const node = join(bin, "node");
    writeFileSync(node, "#!/bin/sh\n");
    chmodSync(node, 0o755);
    return { bin, node, absent: join(bin, "..", "..", "v24.14.1", "bin", "node") };
  }

  it("names each server whose program that computer does not have, by path or on the command's own search path", async () => {
    const { bin, node, absent } = installed();
    const servers = [
      { name: "Umami growth", program: absent },
      { name: "Cloudflare traffic", program: node },
      { name: "Notes", program: "node", path: bin },
      { name: "Linear tools", program: "linear-mcp", path: bin },
    ];
    const { outgoing, orders } = move(oldHome(), destination(), {
      providers: () => [],
      speaksPrograms: () => true,
      localServers: () => servers,
    });
    const gaps = (await outgoing.ready("mini")).gaps.filter((gap) => gap.id.startsWith("program-"));
    expect(gaps).toEqual([
      {
        id: "program-0",
        level: "notes",
        tone: "warn",
        text: HOME_MOVE_WORDS.programMissing("Umami growth", absent, "Mac mini"),
      },
      {
        id: "program-3",
        level: "notes",
        tone: "warn",
        text: HOME_MOVE_WORDS.programMissing("Linear tools", "linear-mcp", "Mac mini"),
      },
    ]);
    expect(orders).toContain(HOME_PROGRAMS_ORDER);
  });

  it("asks a computer without the change nothing, and blocks no move", async () => {
    const { absent } = installed();
    const older = move(oldHome(), destination(), {
      providers: () => [],
      speaksPrograms: () => false,
      localServers: () => [{ name: "Umami growth", program: absent }],
    });
    const ready = await older.outgoing.ready("mini");
    expect(older.orders).not.toContain(HOME_PROGRAMS_ORDER);
    expect(ready.gaps.map((gap) => gap.id)).not.toContain("program-0");
    expect(ready.gaps.filter((gap) => gap.level === "blocks")).toEqual([]);
  });
});
