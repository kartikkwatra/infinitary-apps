import { open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CustodyWrite } from "./custody";
import { ProtectedSecrets } from "./protected";
import type { RecipientFacts } from "./recipient";
import type { ElsewhereUse, UseComputer } from "./requests";
import { SecretsSettings } from "./settings";

// Intent: INF-18860, from INF-18856's approved plan and the captain's answer
// "Never; it stays until I end it" (docs/secrets.md, "For this project"). The
// rule: after any order of allowing, ending, replacing the secret, moving a
// task, removing the project or bringing it back, the administrator's policy, a saved Never and
// restarting, a run needs no card exactly when its task is now in a project
// whose yes to this secret's current record stands and applies; and an older
// saved file put back, an end custody refused, or a stop halfway through
// saving an end, never brings an ended yes back.
//
// A bounded check on the real Secrets settings and protected owner over a
// disposable custody. Bound: one secret, two projects, three tasks, two
// computers that run work, and from one allowed project every order of 3 of
// the 14 events below (2,744), each read in the running process and again
// after a restart. A use's program is a stand-in that says it began.

type Project = "a" | "b";
const HERE: UseComputer = { id: "work-mac", label: "Build Mac", inPlace: true };
const ANOTHER: UseComputer = { id: "work-linux", label: "Linux box", inPlace: true };
const FACTS: RecipientFacts = {
  executable: { path: "/usr/bin/deploy", sha256: "a".repeat(64), copied: false },
  argv: ["deploy", "--beta"],
  inputs: [],
  cwd: "/work/site",
  env: { KEY: "deploy-key" },
  delivery: "environment",
};
const NEVER = "never-deploy";

const EVENTS = [
  "allow A",
  "allow B",
  "a use of A that never starts",
  "end access of A",
  "replace the secret",
  "move A's first task to B",
  "remove A",
  "bring A back",
  "turn the policy on",
  "turn the policy off",
  "save a Never",
  "restart",
  "put an older file back and restart",
  "stop halfway through ending A, put the older file back and restart",
] as const;
type Event = (typeof EVENTS)[number];

async function world() {
  const custody = disposableCustody();
  const dir = scratchDir("secrets-saved-project-uses-");
  const path = join(dir, "project-uses.json");
  const projectOf: Record<string, Project> = { "task-a1": "a", "task-a2": "a", "task-b": "b" };
  const removed = new Set<Project>();
  const files: string[] = [];
  let off = false;
  let requests = 0;
  let version = 0;
  let revision: string | null = null;
  const named = (project: string) =>
    removed.has(project as Project) ? undefined : `Project ${project}`;
  const make = () =>
    new SecretsSettings({
      open: (initialize) =>
        ProtectedSecrets.open({
          dir,
          custody,
          initialize,
          environment: () => ({}),
          standing: () => !off,
          projectOf: (task) => {
            const id = projectOf[task];
            const name = id && named(id);
            return id && name ? { id, name } : undefined;
          },
          authentication: { available: async () => true, confirm: async () => true },
        }),
      raise: () => {},
      withdraw: () => {},
      changed: () => {},
      projectName: named,
    });
  let settings = make();
  const owner = async () => {
    const opened = await settings.ready();
    if (opened?.protected.availability !== "available") throw new Error("Secrets did not open.");
    return opened.protected;
  };
  const restart = async () => {
    settings = make();
    await owner();
  };
  const replace = async () => {
    const view = await settings.put({
      ref: "deploy-key",
      label: "Deploy key",
      value: `invented-${version}`,
      expectedVersion: version,
      expectedRevision: revision,
      environment: "",
    });
    const entry = view.entries.find((one) => one.ref === "deploy-key");
    if (!entry) throw new Error("The secret was not saved.");
    version = entry.version;
    revision = entry.revision ?? null;
  };
  /** Presses For this project on this task's use, where its card offers it; true once the program began. */
  const press = async (task: string, begins: boolean): Promise<boolean> => {
    const secrets = await owner();
    requests += 1;
    const request = `request-${requests}`;
    const expires = Date.now() + 60_000;
    const use: ElsewhereUse = {
      id: request,
      reason: "Deploy the site",
      facts: FACTS,
      computer: HERE,
      hand: async (_request, _values, authorized, launched) => {
        if (!begins || !authorized()) return "undeliverable";
        launched?.();
        return { exitCode: 0 };
      },
    };
    const prepared = await secrets.prepareElsewhere(use, request, expires, { task });
    if (!prepared || "refused" in prepared) return false;
    if (prepared.rule !== "ask" || !secrets.offersProject(request)) {
      await prepared.dispose("cancelled");
      return false;
    }
    const proof = await secrets.confirmProjectUse(request, prepared.digest, expires, "Allow");
    expect(await secrets.authenticate(request, prepared.digest, expires, proof)).toBe(true);
    await prepared.execute();
    await prepared.dispose("completed");
    return begins;
  };
  const endAccess = async (project: Project) => {
    const kept = (await owner()).projectYeses().find((one) => one.project === project);
    await settings.action({ kind: "end-allowance", id: kept?.id ?? "none" });
  };
  const saved = () => readFile(path, "utf8").catch(() => undefined);
  /** What an event did that its name alone does not say. */
  type Did = { gave?: Project; parted?: boolean };
  const events: Record<Event, () => Promise<Did>> = {
    "allow A": async () => ((await press("task-a2", true)) ? { gave: "a" } : {}),
    "allow B": async () => ((await press("task-b", true)) ? { gave: "b" } : {}),
    "a use of A that never starts": async () => {
      await press("task-a2", false);
      return {};
    },
    "end access of A": () => endAccess("a").then(() => ({})),
    "replace the secret": () => replace().then(() => ({})),
    "move A's first task to B": async () => {
      projectOf["task-a1"] = "b";
      return {};
    },
    "remove A": async () => {
      removed.add("a");
      await settings.projectsChanged();
      return {};
    },
    "bring A back": async () => {
      removed.delete("a");
      await settings.projectsChanged();
      return {};
    },
    "turn the policy on": async () => {
      off = true;
      return {};
    },
    "turn the policy off": async () => {
      off = false;
      return {};
    },
    "save a Never": async () => {
      const secrets = await owner();
      const now = secrets.authority();
      const proposal = secrets.proposeAuthority({
        rules: [{ id: NEVER, effect: "never", secret: "deploy-key" }],
        devices: now?.devices ?? [],
      });
      if (!proposal) return {};
      const proof = await secrets.confirmAuthority(proposal.digest, Date.now() + 60_000, "Never");
      expect(await secrets.saveAuthority(proposal.authority, proof)).toBe("stored");
      return {};
    },
    restart: () => restart().then(() => ({})),
    "put an older file back and restart": async () => {
      const now = await saved();
      const older = files.findLast((file) => file !== now && file.includes("deploy-key"));
      if (older) await writeFile(path, older);
      await restart();
      return { parted: older !== undefined };
    },
    "stop halfway through ending A, put the older file back and restart": async () => {
      const held = (await owner()).projectYeses().some((one) => one.project === "a");
      const older = await saved();
      const write = custody.write;
      // The process stops after the first of its two writes, whichever that is.
      custody.write = async (slot, bytes): Promise<CustodyWrite> =>
        slot !== "project-uses-head" || (await saved()) === older
          ? write(slot, bytes)
          : "unavailable";
      await endAccess("a");
      custody.write = write;
      if (older !== undefined) await writeFile(path, older);
      await restart();
      return { parted: held };
    },
  };
  return {
    replace,
    restart,
    async happen(event: Event): Promise<Did> {
      const did = await events[event]();
      const file = await saved();
      if (file !== undefined && file !== files.at(-1)) files.push(file);
      return did;
    },
    async answer(task: string, computer: UseComputer): Promise<string> {
      const answer = await (await owner()).checkElsewhere(computer, FACTS, { task });
      if ("problem" in answer) throw new Error(`The check answered ${answer.problem}.`);
      return answer.decision;
    },
  };
}

type State = {
  yes: Set<Project>;
  first: Project;
  removed: boolean;
  off: boolean;
  never: boolean;
};

/** The rule, worked out from the events alone; `parted` says a start found file and digest apart, which drops every yes. */
function after(state: State, event: Event, parted: boolean): State {
  const next = { ...state, yes: new Set(state.yes) };
  const offered = !state.off && !state.never;
  if (event === "allow A" && offered && !state.removed) next.yes.add("a");
  else if (event === "allow B" && offered) next.yes.add("b");
  else if (event === "end access of A") next.yes.delete("a");
  else if (event === "replace the secret") next.yes.clear();
  else if (event === "move A's first task to B") next.first = "b";
  else if (event === "remove A") {
    next.removed = true;
    next.yes.delete("a");
  } else if (event === "bring A back") next.removed = false;
  else if (event === "turn the policy on") next.off = true;
  else if (event === "turn the policy off") next.off = false;
  else if (event === "save a Never") next.never = true;
  if (parted) next.yes.clear();
  return next;
}

// Flushing to the disk's platter shows only after a power cut, which no event
// is, and thousands of flushes wait on every other program writing to the disk.
beforeAll(async () => {
  const handle = await open(join(scratchDir("secrets-saved-project-uses-flush-"), "any"), "w");
  await handle.close();
  vi.spyOn(Object.getPrototypeOf(handle) as typeof handle, "sync").mockResolvedValue();
});
afterAll(() => {
  vi.restoreAllMocks();
});

it.each(EVENTS)(
  "a run needs no card exactly while its project's yes stands, over every order of 3 events starting with %s",
  async (one) => {
    const orders = EVENTS.flatMap((two) =>
      EVENTS.map((three): Event[] => ["allow A", one, two, three]),
    );
    let read = 0;
    const check = async (order: Event[]) => {
      const w = await world();
      await w.replace();
      let state: State = { yes: new Set(), first: "a", removed: false, off: false, never: false };
      for (const event of order) {
        const did = await w.happen(event);
        state = after(state, event, did.parted === true);
      }
      for (const when of ["running", "after a restart"]) {
        if (when !== "running") await w.restart();
        for (const [task, project] of [
          ["task-a1", state.first],
          ["task-a2", "a"],
          ["task-b", "b"],
        ] as const)
          for (const computer of [HERE, ANOTHER]) {
            read += 1;
            const stands =
              state.yes.has(project) && !state.off && !(project === "a" && state.removed);
            const expected = state.never ? "never" : stands ? "allow" : "ask";
            const decision = await w.answer(task, computer);
            if (decision !== expected)
              expect({ order, when, task, computer: computer.id, decision }).toEqual({
                decision: expected,
              });
          }
      }
    };
    const next = orders.values();
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (const order of next) await check(order);
      }),
    );
    expect(read).toBe(196 * 2 * 6);
  },
  90_000,
);
