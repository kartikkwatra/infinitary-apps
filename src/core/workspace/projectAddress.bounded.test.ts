import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Card } from "@shared/cards";
import type { RepoPolicyPatch, RepoSetupSpec } from "@shared/repos";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostedRepository } from "../../../tests/e2e/forgeStandIns";
import { type GitHttpHost, startGitHttpHost } from "../../../tests/helpers/gitHttpHost";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { CoreDispatch } from "../dispatcher";
import { createForgeResolver } from "../forge";
import { ChangeContext } from "../orchestrator/changeContext";
import { renderFolderRepairBrief } from "../orchestrator/inPlaceBriefs";
import { trustedPlaces } from "../policy/trustedPlaces";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { git } from "./git";
import { ProjectSetups } from "./projectSetups";
import { RepoRegistry } from "./repoRegistry";
import { WorkspaceService } from "./workspaceService";

// This file chains real git and is not about the utility-QoS clamp, so what
// the product spawns runs at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// Integration budget (docs/test-cohorts.md): each case clones, fetches and pushes over HTTP.
vi.setConfig({ testTimeout: 30_000 });

/**
 * Where a project lives (docs/saved-data/project-addresses.md):
 *   Whatever way a project is added or its address changed, the record, the
 *   answers, the card and the briefs name its address without the sign-in
 *   written in it, and git in its folder goes on using that sign-in.
 * Source: INF-23793's ask. Bounded: every form of sign-in below by every way
 * a project's address arrives here. Real git over HTTP, at a host that lets
 * only the made-up key in. A folder on another computer has its own check
 * (`src/core/files/folderBundle.test.ts`).
 */

const KEY = "made-up-key";

/**
 * What stands before the host's name, one of each kind git can sign in with;
 * `forge.address.bounded.test.ts` has every shape of each.
 */
const FORMS = {
  "a user name and a key": `sam:${KEY}%40home%2F1@`,
  "a key alone as the user name": `${KEY}@`,
  "a key as the user name beside a fixed password": `${KEY}:x-oauth-basic@`,
};

let host: GitHttpHost;
let gitConfig: string;
const PLACE = "/bakery/site.git";
const plain = () => `${host.origin}${PLACE}`;
const signedIn = (before: string) => plain().replace("://", `://${before}`);

const credentials = (authorization: string | undefined) =>
  Buffer.from(authorization?.replace(/^Basic /, "") ?? "", "base64").toString("utf8");

beforeEach(async () => {
  const root = scratchDir("infinitary-project-address-host-");
  hostedRepository(root, "bakery/site");
  host = await startGitHttpHost((authorization) => credentials(authorization).includes(KEY));
  host.setRoot(root);
  // The person's own git settings, so no sign-in program of this computer's is asked or told anything.
  gitConfig = join(scratchDir("infinitary-project-address-home-"), "gitconfig");
  writeFileSync(gitConfig, "[user]\n\tname = Sam Rivera\n\temail = sam@example.com\n");
  vi.stubEnv("GIT_CONFIG_GLOBAL", gitConfig);
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await host.close();
});

function world() {
  const db = openInMemoryDatabase();
  const fleetRoot = scratchDir("infinitary-project-address-fleet-");
  const registry = new RepoRegistry(db, fleetRoot, {
    appDataDir: scratchDir("infinitary-project-address-data-"),
  });
  const said: unknown[] = [];
  const setups = new ProjectSetups({
    repos: registry,
    devices: () => [],
    raiseCard: (card) => said.push(card),
    tell: (facts) => said.push(facts),
    broadcast: (event) => said.push(event),
    home: scratchDir("infinitary-project-address-person-"),
  });
  setups.bindDispatch((async (channel: string, [first, second]: unknown[]) => {
    if (channel === "inf:repos:setup") return registry.setup(first as RepoSetupSpec);
    if (channel === "inf:repos:configure")
      return registry.configure(first as string, second as RepoPolicyPatch);
    throw new Error(`unexpected ${channel}`);
  }) as CoreDispatch);
  /** Every row of every table the record holds, as text. */
  const record = () =>
    JSON.stringify(
      (
        db
          .prepare(
            "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'",
          )
          .pluck()
          .all() as string[]
      ).map((table) => db.prepare(`SELECT * FROM "${table}"`).all()),
    );
  return { db, registry, setups, said, record };
}

type World = ReturnType<typeof world>;

/** A folder the person already had, cloned with `address`, so its git signs in by it. */
async function folderAt(address: string): Promise<string> {
  const code = scratchDir("infinitary-project-address-code-");
  await git(code, ["clone", "-q", address, "site"]);
  return join(code, "site");
}

/** Presses the setup card's first button, as the person does. */
async function pressAdd({ setups, said }: World): Promise<void> {
  const card = said[0] as Card;
  const effect = card.actions[0]?.effect;
  if (effect?.kind !== "host") throw new Error("the setup card has no host button");
  await setups.add(effect.arg);
}

/** Every way a project's address arrives on this computer, each answering all it answered. */
const WAYS: Record<string, (world: World, address: string) => Promise<unknown>> = {
  "adding a folder": async ({ registry }, address) => {
    const spec = { kind: "adopt" as const, path: await folderAt(address) };
    return [await registry.check(spec), await registry.setup(spec)];
  },
  "adding an address": async ({ registry }, address) => {
    const spec = { kind: "clone" as const, origin: address };
    const added = [await registry.check(spec), await registry.setup(spec)];
    // Asked for again, it is the same project and no second copy.
    expect(await registry.setup(spec)).toMatchObject({ created: false });
    return added;
  },
  "a proposed folder's card": async (world, address) => {
    const answer = await world.setups.propose({ kind: "adopt", path: await folderAt(address) });
    await pressAdd(world);
    return answer;
  },
  "a new address for a project": async ({ registry }, address) => {
    const folder = await folderAt(address);
    await git(folder, ["remote", "remove", "origin"]);
    const { repo } = await registry.setup({ kind: "adopt", path: folder });
    expect(repo.origin).toBeNull();
    await git(folder, ["remote", "add", "origin", address]);
    return registry.configure(repo.id, { origin: address });
  },
};

describe.each(Object.entries(FORMS))("an address with %s", (_form, before) => {
  it.each(Object.entries(WAYS))("is kept without it after %s", async (_way, add) => {
    const at = world();
    const address = signedIn(before);

    const answered = await add(at, address);

    const [repo, ...others] = at.registry.list();
    if (!repo) throw new Error("no project was added");
    expect(others).toEqual([]);
    expect(repo.origin).toBe(plain());
    const briefs = (["missing", "dirty", "diverged"] as const).map((cause) =>
      renderFolderRepairBrief({
        cause,
        branch: "main",
        project: repo.name,
        folder: repo.path,
        origin: repo.origin,
      }),
    );
    expect(briefs[0]).toContain(plain());

    // Settings reads where the folder points, and takes that address for the project's own.
    expect(await at.registry.detectedOrigin(repo.id)).toBe(plain());
    await at.registry.checkDetails(repo.id, { origin: plain() });
    await expect(at.registry.checkDetails(repo.id, { origin: address })).rejects.toThrow(
      "Use a project address without sign-in material.",
    );
    // Proposed again by either address, it is the project already there.
    for (const origin of [address, plain()])
      expect(await at.registry.check({ kind: "clone", origin })).toMatchObject({
        existing: { id: repo.id },
      });

    const forge = createForgeResolver({ github: () => expect.fail("not a GitHub project") })(repo);
    expect(await forge.storyDestination?.()).toEqual({ kind: "branch", origin: plain() });
    // The reviewer of an action is told the folder's remotes.
    const places = await trustedPlaces(repo.path);
    expect(places).toContain(plain());
    for (const each of [answered, at.said, at.registry.list(), briefs, at.record(), places])
      expect(JSON.stringify(each)).not.toContain(KEY);

    // The folder's own git still signs in with its key: the app fetches, sends work up and puts it in.
    expect(await git(repo.path, ["config", "--get", "remote.origin.url"])).toBe(address);
    host.seen.length = 0;
    const started = await new WorkspaceService({} as never, { pool: false }).dispatchBase(
      repo.path,
    );
    expect(started).toMatchObject({ fetch: "fetched" });
    await git(repo.path, ["switch", "-q", "-c", "hours"]);
    await git(repo.path, ["commit", "-q", "--allow-empty", "-m", "feat: opening hours"]);
    const head = await git(repo.path, ["rev-parse", "HEAD"]);
    // A change's story is read from where the project's branch is at its own address.
    const tasks = new TaskService({ db: at.db });
    const task = seedTask(tasks, {
      id: "hours",
      title: "Opening hours",
      repoId: repo.id,
      repoDir: repo.path,
      branch: "hours",
      status: "idle",
    });
    const context = new ChangeContext({ tasks, repos: at.registry, forgeFor: () => forge });
    expect(await context.checkRange(task, "hours", forge)).toEqual({
      dir: repo.path,
      rangeBase: await git(repo.path, ["rev-parse", "main"]),
    });
    const sent = await forge.openChange({ branch: "hours", title: "Hours", body: "" });
    await forge.putIn(sent, head, undefined);
    expect(await git(repo.path, ["ls-remote", "origin", "refs/heads/main"])).toContain(head);
    const signIns = host.seen
      .filter(({ status }) => status !== 401)
      .map(({ headers }) => credentials(headers.authorization));
    expect(signIns.length).toBeGreaterThan(0);
    expect(signIns.every((who) => who.includes(KEY))).toBe(true);
    expect(at.record()).not.toContain(KEY);
  });

  it("stands on an address's setup card without it, and is cloned with the person's own sign-in", async () => {
    const at = world();
    const address = signedIn(before);
    const own = `${KEY}-of-their-own`;
    writeFileSync(
      gitConfig,
      `[credential]\n\thelper = "!f() { echo username=sam; echo password=${own}; }; f"\n`,
      { flag: "a" },
    );

    const answer = await at.setups.propose({ kind: "clone", origin: address });
    expect(JSON.stringify([answer, at.said])).not.toContain(KEY);
    expect((at.said[0] as Card).body).toContain(plain());
    await pressAdd(at);

    const [repo] = at.registry.list();
    expect(repo?.origin).toBe(plain());
    expect(await git(repo?.path ?? "", ["config", "--get", "remote.origin.url"])).toBe(plain());
    for (const each of [at.said, at.record()]) expect(JSON.stringify(each)).not.toContain(KEY);
  });
});

// INF-23793's second form: a key written alone as the user name, for which git asks a password.
it("leaves a key written as the user name out of what a failed git says", async () => {
  const { registry } = world();
  const refusedKey = "replaced-key";
  const folder = await folderAt(signedIn(FORMS["a user name and a key"]));
  await git(folder, ["remote", "set-url", "origin", signedIn(`${refusedKey}@`)]);
  const { repo } = await registry.setup({ kind: "adopt", path: folder });
  expect(repo.origin).toBe(plain());

  const started = await new WorkspaceService({} as never, { pool: false }).dispatchBase(folder);
  expect(started).toMatchObject({
    fetch: "failed",
    fetchError: `fatal: could not read Password for '${host.origin}': terminal prompts disabled`,
  });
  const refused = await git(folder, ["push", signedIn(`${refusedKey}@`), "main"]).then(
    () => undefined,
    (error: Error & { cmd?: string; stderr?: string }) => error,
  );
  expect(refused?.message).toContain("could not read Password");
  expect(refused?.cmd).toContain(`push ${plain()} main`);
  for (const words of [refused?.message, refused?.stderr, refused?.cmd])
    expect(words).not.toContain(refusedKey);
});

// No URL reader takes such an address, and git cannot use it, so only what is said about it is checked.
it("leaves out a key whose own marks end the address early", async () => {
  const { registry, record } = world();
  const folder = await folderAt(signedIn(FORMS["a user name and a key"]));
  await git(folder, ["remote", "set-url", "origin", signedIn(`sam:${KEY}/${KEY}@`)]);
  const spec = { kind: "adopt" as const, path: folder };

  const answered = [await registry.check(spec), await registry.setup(spec)];
  const started = await new WorkspaceService({} as never, { pool: false }).dispatchBase(folder);

  expect(registry.list().map(({ origin }) => origin)).toEqual([plain()]);
  expect(started).toMatchObject({ fetch: "failed" });
  for (const each of [answered, started, record(), await trustedPlaces(folder)])
    expect(JSON.stringify(each)).not.toContain(KEY);
});
