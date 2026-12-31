import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import type { HeldIdentifier } from "../../src/core/feedback/guard";
import type { Forge } from "../../src/core/forge";
import type { PanelPreviewShot } from "../../src/core/listings/panelPreview";
import { type ShareHost, type TaskShare, taskShare } from "../../src/core/listings/shareCommand";
import { SharedCopies } from "../../src/core/listings/sharedCopies";
import { SharedCopyStore } from "../../src/core/listings/sharedCopyStore";
import { ShareGitHub } from "../../src/core/listings/shareGitHub";
import { GithubGatewayService } from "../../src/core/orchestrator/githubGateway";
import { keepPictureFile } from "../../src/core/pi/cardImages";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { APP_GIT_IDENTITY } from "../../src/core/workspace/git";
import { RepoRegistry } from "../../src/core/workspace/repoRegistry";
import type { Listing } from "../../src/shared/listings";
import { freshDatabase } from "./database";
import { scratchDir } from "./scratchDirs";
import { AUTHOR, REGISTRY, ShareGitHubStandIn } from "./shareGitHub";

/**
 * One share task over the real gateway, real git, a person's workspace on disk
 * and a stand-in GitHub, which git reaches by its own `insteadOf`.
 */

export const TASK = "11111111-2222-4333-8444-555555555555";
/** A task's key the app knows, for a note that must not name one. */
export const KNOWN_KEY = "CLK-7";

const HELD: HeldIdentifier[] = [
  { kind: "account name", value: "monalisa" },
  { kind: "sign-in", value: AUTHOR.login },
];

export type ShareWorld = {
  root: string;
  db: ReturnType<typeof freshDatabase>;
  hub: ShareGitHubStandIn;
  tasks: TaskService;
  gateway: GithubGatewayService;
  host: ShareHost;
  share: TaskShare;
  copies: SharedCopies;
  /** The person's own panels and runbooks, each in a folder named by its id. */
  workspace: string;
  /** What the window that draws a panel's pictures answers, for one theme. */
  draws: (theme: string) => PanelPreviewShot;
  signedIn: boolean;
  /** The public list as the app last read it. */
  listed: Listing[];
};

/** A new world, or `before` as the app finds it once started again: its record, files and GitHub, and nothing in memory. */
export function shareWorld(before?: ShareWorld): ShareWorld {
  const root = before?.root ?? scratchDir("infinitary-share-task-");
  const hub = before?.hub ?? new ShareGitHubStandIn(join(root, "github"));
  vi.stubEnv("GIT_CONFIG_GLOBAL", hub.gitConfig());
  const db = before?.db ?? freshDatabase();
  const tasks = new TaskService({ db });
  if (!before) seedTask(tasks, { id: TASK, title: "Share Tokyo clock", status: "running" });
  const forge = {
    kind: "github",
    host: "github.com",
    api: { place: "GitHub", call: hub.call },
  } as unknown as Forge;
  const gateway = new GithubGatewayService({
    tasks,
    repos: new RepoRegistry(db, join(root, "fleet")),
    forgeFor: () => forge,
    accountForge: () => forge,
    accountOfSignIn: () => String(AUTHOR.id),
    readChecks: async () => "",
    now: Date.now,
    sleep: async () => {},
  });
  const workspace = join(root, "workspace");
  if (!before) {
    mkdirSync(workspace);
    execFileSync("git", ["init", "--quiet", "--initial-branch=main"], { cwd: workspace });
    execFileSync(
      "git",
      [...APP_GIT_IDENTITY, "commit", "--quiet", "--allow-empty", "-m", "Set up the workspace"],
      { cwd: workspace },
    );
  }
  const items = async () =>
    readdirSync(workspace)
      .filter((id) => id !== ".git")
      .map((id) => {
        const folder = join(workspace, id);
        const kind = existsSync(join(folder, "runbook.json")) ? "runbook" : "panel";
        return { kind, id, name: id, folder } as const;
      });
  const copies = new SharedCopies({
    store: new SharedCopyStore(db),
    workspaceDir: workspace,
    scratchDir: join(root, "scratch"),
    items,
    login: () => AUTHOR.login,
    github: () => new ShareGitHub(hub),
    held: async () => world.listed,
    facts: async () => ({ adds: null, of: () => ({}) }),
    tasks,
    changeOwn: async (_item, write) => {
      await write();
      return null;
    },
    now: Date.now,
  });
  gateway.shareSent = (facts, at) => copies.sent(facts, at);
  gateway.bringIn = (bring, published) => copies.bringIn(bring, published);
  const host: ShareHost = {
    copies,
    listed: async () => world.listed,
    registry: REGISTRY,
    builtinRunbooksDir: join(process.cwd(), "resources/runbooks"),
    held: async () => HELD,
    isTaskKey: (words) => words === KNOWN_KEY,
    now: Date.now,
    github: () => (world.signedIn ? new ShareGitHub(hub) : undefined),
    login: () => AUTHOR.login,
    items,
    root: () => join(root, "share"),
    keepPicture: (taskId, file) => keepPictureFile(file, { dir: join(root, "cards"), taskId })?.src,
    keep: (taskId, facts) => gateway.keepShare(taskId, facts),
    shareOf: (taskId) => gateway.shareOf(taskId),
    bringOf: (taskId) => gateway.bringOf(taskId),
    finish: (taskId) => gateway.finishShare(taskId),
    drawPreview: async ({ job }) => world.draws(job.theme),
  };
  const world: ShareWorld = {
    root,
    db,
    hub,
    tasks,
    gateway,
    host,
    share: taskShare(host, TASK),
    copies,
    workspace,
    draws: () => ({ stopped: "this test draws nothing" }),
    signedIn: true,
    listed: before?.listed ?? [],
  };
  return world;
}
