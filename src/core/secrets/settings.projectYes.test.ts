import { writeFile } from "node:fs/promises";
import { wordSaid } from "@shared/i18n/said";
import { SECRETS_WORDS } from "@shared/secrets";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { moveRepositories } from "../dispatcher/repositoryMove";
import { ProjectStore } from "../storage/projectStore";
import { TaskService } from "../tasks/taskService";
import { RepoRegistry } from "../workspace/repoRegistry";
import { seedProject } from "../workspace/seedProject";
import { openRecovery } from "./recoveryArchive";
import { SECRET_REQUEST_LIFETIME_MS } from "./requests";
import {
  ask,
  boxes,
  cardOfUse,
  enrolled,
  type Fixture,
  fixture,
  passOf,
  type ScriptFolder,
  scriptFolder,
  signRows,
} from "./settingsTestKit";

// Intent: INF-18860, from the captain's "i clicked "allow for this task" so
// many times for this one. why is it still asking me??" and the approved plan
// of INF-18856: For this project on one card lets every other task of that
// project use that secret with no card, until the captain ends it (their
// answer "Never; it stays until I end it"). Custody and confirmation are
// disposable stand-ins; every program is a real shell run.

const SIX = ["site-1", "site-2", "site-3", "site-4", "site-5", "site-6"];
const PROJECT = "Harbor site";

/** Tasks named `site-*` are in one project and `shop-*` in another, until a test moves or removes one. */
function projects() {
  const names: Record<string, string> = { site: PROJECT, shop: "Shop" };
  const moved: Record<string, string> = {};
  const of = (task: string) => moved[task] ?? task.split("-")[0] ?? "";
  let off = false;
  const f = fixture({
    standing: () => !off,
    projectOf: (task) => {
      const id = of(task);
      return names[id] ? { id, name: names[id] } : undefined;
    },
    joined: {
      projectName: (project) => names[project],
      alwaysOff: () => off,
    },
  });
  return {
    f,
    names,
    move: (task: string, project: string) => {
      moved[task] = project;
    },
    policy: (on: boolean) => {
      off = on;
    },
  };
}

const run = (f: Fixture, w: ScriptFolder, task: string, id: string, ref = "release-key") =>
  ask(f, w, task, id, ["/bin/sh", w.script, `--${id}`], ref);

const card = (f: Fixture) => f.up().find((one) => one.id === cardOfUse(f));
const labels = (f: Fixture) => card(f)?.actions.map(({ label }) => label) ?? [];
const why = (f: Fixture) => /<dt>Why it asks<\/dt><dd>([^<]*)<\/dd>/.exec(card(f)?.body ?? "")?.[1];

/** One task's use, allowed for its project, and ended. */
async function given(f: Fixture, w: ScriptFolder, ref = "release-key") {
  const first = await run(f, w, "site-1", `given-${ref}`, ref);
  await f.click(SECRETS_WORDS.project, card(f));
  await f.ended(first.request);
  return first;
}

async function saveRule(f: Fixture, effect: "ask" | "never") {
  const secrets = f.owner();
  const proposal = secrets.proposeAuthority({
    rules: [{ id: `${effect}-release`, effect, secret: "release-key" }],
    devices: secrets.authority()?.devices ?? [],
  });
  if (!proposal) throw new Error("No proposal.");
  const until = Date.now() + SECRET_REQUEST_LIFETIME_MS;
  const proof = await secrets.confirmAuthority(proposal.digest, until, `Save the ${effect} rule`);
  expect(await secrets.saveAuthority(proposal.authority, proof)).toBe("stored");
}

describe("For this project", () => {
  it("lets six tasks of one project use one secret after one press, and asks for a task of another", async () => {
    const { f } = projects();
    await f.put("release-key");
    const w = await scriptFolder();
    const [firstTask = "", ...others] = SIX;
    const first = await run(f, w, firstTask, "n1");
    expect(card(f)?.body).toContain(`Any task in ${PROJECT}, until you end it in Settings`);
    const confirms = f.confirms();
    await f.click(SECRETS_WORDS.project, card(f));
    await f.ended(first.request);
    expect(f.confirms()).toBe(confirms + 1);
    for (const [index, task] of others.entries()) {
      const later = await run(f, w, task, `n${index + 2}`);
      await f.ended(later.request);
    }
    expect(await w.ran()).toEqual(["--n1", "--n2", "--n3", "--n4", "--n5", "--n6"]);
    expect(f.confirms()).toBe(confirms + 1);
    expect(cardOfUse(f)).toBe("");
    const other = await run(f, w, "shop-1", "shop");
    expect(await f.state(other.request)).toBe("waiting");
    const view = await f.settings.view();
    expect(view.projectAllowances).toMatchObject([{ secret: "release-key", project: PROJECT }]);
    expect(view.allowances).toEqual([]);
    expect(view.history.filter((item) => item.forProject)).toHaveLength(5);
  });

  it("asks again once ended in Settings, and says the yes was ended", async () => {
    const { f } = projects();
    await f.put("release-key");
    const w = await scriptFolder();
    await given(f, w);
    const [yes] = (await f.settings.view()).projectAllowances ?? [];
    await f.settings.action({ kind: "end-allowance", id: yes?.id ?? "" });
    expect((await f.settings.view()).projectAllowances).toEqual([]);
    const after = await run(f, w, "site-2", "after");
    expect(await f.state(after.request)).toBe("waiting");
    expect(why(f)).toBe("You ended your yes to this project in Settings.");
  });

  it("holds through a restart, follows a moved task, and ends when its project is removed", async () => {
    const { f, move, names } = projects();
    await f.put("release-key");
    const w = await scriptFolder();
    await given(f, w);
    await f.restart();
    const kept = await run(f, w, "site-2", "kept");
    await f.ended(kept.request);
    expect(await f.state(kept.request)).toBe("completed");
    move("site-3", "shop");
    const left = await run(f, w, "site-3", "left");
    expect(await f.state(left.request)).toBe("waiting");
    move("shop-2", "site");
    const joined = await run(f, w, "shop-2", "joined");
    await f.ended(joined.request);
    expect(await f.state(joined.request)).toBe("completed");
    delete names.site;
    await f.settings.projectsChanged();
    expect(f.owner().projectYeses()).toEqual([]);
  });

  // The review of INF-18860: a project is also removed when its last repository
  // moves to another one, and moving it back brings the same project back.
  it("ends when a move empties its project, and stays ended when the repository moves back", async () => {
    const db = freshDatabase();
    const registry = new RepoRegistry(db, scratchDir("secrets-project-move-"));
    const store = new ProjectStore(db);
    const repo = (id: string, key: string) =>
      seedProject(db, { id, name: id, path: `/fleet/${id}`, key });
    repo("harbor-site", "HBR");
    repo("shop", "SHP");
    const home = store.forRepo("harbor-site")?.id ?? "";
    const named = (id: string) => {
      const project = store.get(id);
      return project && project.archivedAt === null ? project.name : undefined;
    };
    const f = fixture({
      projectOf: () => ({ id: home, name: named(home) ?? "" }),
      joined: { projectName: named },
    });
    registry.onNames(() => void f.settings.projectsChanged());
    const services = {
      repos: registry,
      tasks: new TaskService({ db, strict: true }),
      scheduler: { followRepository: () => {}, moveProject: () => {} },
    } as unknown as Parameters<typeof moveRepositories>[0];
    await f.put("release-key");
    const w = await scriptFolder();
    await given(f, w);
    expect(f.owner().projectYeses()).toMatchObject([{ project: home }]);

    moveRepositories(services, ["harbor-site"], "SHP");
    expect(named(home)).toBeUndefined();
    moveRepositories(services, ["harbor-site"], { own: true });
    expect(store.forRepo("harbor-site")?.id).toBe(home);
    expect(f.owner().projectYeses()).toEqual([]);
    const back = await run(f, w, "site-2", "back");
    expect(await f.state(back.request)).toBe("waiting");
  });

  // The review of INF-18860: a build that predates the mark refuses an archive holding it.
  it("leaves its mark on a covered run out of a recovery archive", async () => {
    const { f } = projects();
    await f.put("release-key");
    const w = await scriptFolder();
    await given(f, w);
    const covered = await run(f, w, "site-2", "covered");
    await f.ended(covered.request);
    const here = (await f.settings.view()).history.find((use) => use.request === covered.request);
    expect(here?.forProject).toBe(true);
    let archived: object | undefined;
    await f.owner().backupRecovery(async ({ archive, key }) => {
      archived = openRecovery(archive, key)?.history.find((use) => use.request === covered.request);
      return "saved";
    });
    expect(archived).toMatchObject({ request: covered.request, state: "completed" });
    expect(archived).not.toHaveProperty("forProject");
  });

  it("covers a run whose secrets rest on different yeses, and asks when one of them has none", async () => {
    const { f } = projects();
    for (const ref of ["release-key", "store-key", "mail-key"]) await f.put(ref);
    const w = await scriptFolder();
    await given(f, w);
    const task = await run(f, w, "site-2", "store", "store-key");
    await f.click(SECRETS_WORDS.task, card(f));
    await f.ended(task.request);
    const inject = (id: string, env: Record<string, string>) =>
      f.settings.commandFor({ task: "site-2" }).inject({
        id,
        reason: "Upload with two keys",
        cwd: w.cwd,
        argv: ["/bin/sh", w.script, `--${id}`],
        env,
      });
    const both = await inject("both", { KEY: "release-key", STORE: "store-key" });
    await f.ended(both.request);
    expect(await f.state(both.request)).toBe("completed");
    const short = await inject("short", { KEY: "release-key", MAIL: "mail-key" });
    expect(await f.state(short.request)).toBe("waiting");
  });

  it.each(["ask", "never"] as const)("a saved %s still applies first", async (effect) => {
    const { f } = projects();
    await f.put("release-key");
    const w = await scriptFolder();
    await given(f, w);
    const check = () =>
      f.settings.commandFor({ task: "site-2" }).check({
        cwd: w.cwd,
        argv: ["/bin/sh", w.script, "--after"],
        env: { KEY: "release-key" },
      });
    expect(await check()).toMatchObject({ decision: "allow", allowedBy: "project" });
    await saveRule(f, effect);
    const ruled = await check();
    expect(ruled).toMatchObject({ decision: effect });
    expect(ruled).not.toHaveProperty("allowedBy");
    const after = await run(f, w, "site-2", "after");
    expect(after.state).toBe(effect === "ask" ? "waiting" : "denied");
    if (effect === "ask") expect(labels(f)).not.toContain(SECRETS_WORDS.project);
  });

  it("saves nothing when the run never starts", async () => {
    const { f } = projects();
    await f.put("release-key");
    const w = await scriptFolder();
    const first = await run(f, w, "site-1", "first");
    await writeFile(w.script, "exit 0\n");
    await f.click(SECRETS_WORDS.project, card(f));
    expect(await f.state(first.request)).toBe("invalidated");
    expect(f.owner().projectYeses()).toEqual([]);
  });

  it("is hidden, and applies to nothing, while the administrator's policy turns it off", async () => {
    const { f, policy } = projects();
    await f.put("release-key");
    const w = await scriptFolder();
    await given(f, w);
    policy(true);
    const held = await run(f, w, "site-2", "held");
    expect(await f.state(held.request)).toBe("waiting");
    expect(labels(f)).not.toContain(SECRETS_WORDS.project);
    const dim = card(f)?.actions.flatMap(({ yes }) => yes?.without ?? []) ?? [];
    expect(dim.map(({ kind, why }) => [kind, wordSaid(why)])).toEqual([
      ["project", "Your administrator's policy turned this off"],
      ["always", "Your administrator's policy turned this off"],
    ]);
    expect(why(f)).toBe("Your administrator's policy turned off your yes to this project.");
    policy(false);
    const back = await run(f, w, "site-3", "back");
    await f.ended(back.request);
    expect(await f.state(back.request)).toBe("completed");
  });

  it("gives each ticked row's own project on a card listing several uses", async () => {
    const { f } = projects();
    await f.put("release-key");
    const w = await scriptFolder();
    const site = await run(f, w, "site-1", "site");
    const shop = await run(f, w, "shop-1", "shop");
    await f.click(
      SECRETS_WORDS.eachProject,
      card(f),
      boxes([site.request, shop.request], [shop.request]),
    );
    await f.ended(site.request);
    expect(
      f
        .owner()
        .projectYeses()
        .map(({ project }) => project),
    ).toEqual(["site"]);
  });
});

describe("a device's For this project", () => {
  const format = "infinitary-secrets-decision/2:allow-project";

  it("is refused from a phone, which is never told it can sign one", async () => {
    const { f } = projects();
    await f.put("release-key");
    const w = await scriptFolder();
    const phone = await enrolled(f);
    const first = await run(f, w, "site-1", "phone");
    const signed = await signRows(f, phone, [first.request], undefined, "project");
    expect(signed.approvals.formats).not.toContain(format);
    expect(passOf(f, cardOfUse(f), "allow-project")).not.toBe("");
    const answer = await f.settings.decideRemotely(signed.input(cardOfUse(f), []));
    expect(answer.state).toBe("waiting");
    expect(await f.state(first.request)).toBe("waiting");
    expect(f.owner().projectYeses()).toEqual([]);
  });
});
