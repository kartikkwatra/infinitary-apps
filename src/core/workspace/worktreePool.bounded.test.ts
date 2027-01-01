import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { repoKey, WorktreePool, type WorktreePoolOptions } from "./worktreePool";

/**
 * Intent: INF-21916, "no step in one project holds another project's starts
 * or closes", "a copy with unsaved work is never handed out, including one
 * that changes between the check and the line", and "one project's return
 * never deletes a copy another project's start is taking". Four rules:
 *
 * 1. A copy that holds anything but its project's own files and dependencies
 *    when it is looked at in the new task's folder is never given to it, and
 *    one that does when a start first looks never gets there, where a quit
 *    would leave it in that task's way.
 * 2. A copy a start is taking is never deleted and never given to a second
 *    start, and a start never gets a copy that is being deleted.
 * 3. Whatever step of one project stands still, another project's starts and
 *    closes still answer, and its returned copies are still reused; and no
 *    step that makes a returned copy ready holds its own project's either.
 * 4. Once everything has ended, no more idle copies are left than the limits
 *    allow, and none was deleted that fit in them.
 *
 * A bounded check on the real pool: rules 1, 2 and 4 in every order two or
 * three of its operations' steps can take, rule 3 with each step standing
 * still in turn. Git, the look for mounts, the link walk and the deletion are
 * stand-ins that do their work on small real folders, at once when the test
 * lets a step go; `worktreePool.test.ts` runs the pool on real git, and
 * `mountedFolders.integration.test.ts` returns a copy something is mounted in.
 */

const boundary = vi.hoisted(() => ({
  git: undefined as unknown as (dir: string, args: string[]) => Promise<string>,
  linkOutOf: undefined as unknown as (dir: string) => Promise<string | null>,
  refuseMounts: undefined as unknown as (dir: string) => Promise<void>,
}));
vi.mock("./git", () => ({ git: (dir: string, args: string[]) => boundary.git(dir, args) }));
vi.mock("./linkOut", () => ({ linkOutOf: (dir: string) => boundary.linkOutOf(dir) }));
vi.mock("../folderMounts", () => ({ refuseMounts: (dir: string) => boundary.refuseMounts(dir) }));
// Made at once, so that between two steps nothing waits on the disk and one
// turn of the event loop shows every step the pool has reached.
vi.mock("node:fs/promises", async (load) => ({
  ...(await load<typeof import("node:fs/promises")>()),
  mkdir: async (path: string, options: { recursive: boolean }) => mkdirSync(path, options),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

type Project = "cart" | "blog";
type Leftover = "a new file" | "an edit" | "a link out of the copy";
type Step = { says: string; project: Project; copy: string | undefined; go: () => void };
type Start = {
  says: string;
  project: Project;
  taking: Set<string>;
  idleBefore: string[];
  got?: string | null;
};

const TRACKED = "# project\n";
const scratch = scratchDir("infinitary-pool-orders-");
let worlds = 0;

class World {
  readonly root = join(realpathSync(scratch), `${worlds++}`);
  readonly pool: WorktreePool;
  /** Whether a step waits for the test, or is done as soon as it is reached. */
  holds: (step: Step) => boolean = () => true;
  readonly waiting: Step[] = [];
  readonly done: string[] = [];
  readonly deleted: string[] = [];
  readonly starts: Start[] = [];
  readonly unanswered = new Set<string>();
  broken: string | undefined;
  private clock = 1_800_000_000_000;
  private copies = 0;
  private readonly at = new Map<string, string>();
  /** What a start has looked at in a copy, and what was written after that look, by where it was. */
  private readonly seen = new Set<string>();
  private readonly lateWrites = new Set<string>();
  private readonly toDelete = new Set<string>();

  constructor(private readonly limits: WorktreePoolOptions = {}) {
    vi.spyOn(Date, "now").mockImplementation(() => this.clock++);
    for (const project of ["cart", "blog"])
      mkdirSync(join(this.root, project, ".git"), { recursive: true });
    for (const folder of ["tasks", "trash"]) mkdirSync(join(this.root, folder));
    boundary.git = (dir, args) => this.git(dir, args);
    boundary.linkOutOf = (dir) => this.linkOutOf(dir);
    boundary.refuseMounts = (dir) => this.step("look for mounts", dir);
    this.pool = new WorktreePool(join(this.root, "pool"), (dir) => this.discard(dir), limits);
  }

  // What stands in the project before the operations begin.

  idle(project: Project, ...leftovers: Leftover[]): string {
    const id = `0000000${this.copies}`;
    return this.copy(project, join(this.keyDir(project), `${this.clock++}-${id}`), leftovers);
  }

  returning(project: Project): string {
    return this.copy(project, join(this.keyDir(project), `returning-0000000${this.copies}`), [
      "a new file",
    ]);
  }

  /** A copy on its task's branch. */
  task(project: Project, ...leftovers: Leftover[]): string {
    const dir = join(this.root, "tasks", `closing-${this.copies}`);
    return this.copy(project, dir, leftovers, "inf/closing");
  }

  // The operations.

  start(project: Project): Promise<void> {
    const start: Start = {
      says: `start ${this.starts.length + 1}`,
      project,
      taking: new Set(),
      idleBefore: [],
    };
    this.starts.push(start);
    const target = join(this.root, "tasks", start.says);
    return this.begins(`${start.says} in ${project}`, project, async () => {
      start.idleBefore = this.idleOf(project);
      const got = await this.pool.acquire(join(this.root, project), target);
      this.checkAnswer(start, got, target);
    });
  }

  close(project: Project, copy: string): Promise<void> {
    return this.begins(`close of ${copy}`, project, async () => {
      const kept = await this.pool.park(this.where(copy), join(this.root, project));
      if (!kept) this.broken ??= `the close of ${copy} kept nothing`;
    });
  }

  launch(): Promise<void> {
    return this.begins("launch", "cart", () => this.pool.sweep());
  }

  /** A program the last task left running writes to its copy, wherever that is by now. */
  write(copy: string, leftover: Leftover): Promise<void> {
    return this.begins(`write to ${copy}`, "cart", async () => {
      if (this.deleted.includes(copy)) return;
      this.leave(this.where(copy), leftover);
      const what = leftover === "a link out of the copy" ? "links" : "files";
      for (const place of ["pool", "tasks"])
        if (this.seen.has(`${what} of ${copy} in ${place}`))
          this.lateWrites.add(`${copy} in ${place}`);
    });
  }

  idleOf(project: Project): string[] {
    const folder = this.keyDir(project);
    if (!existsSync(folder)) return [];
    return readdirSync(folder)
      .filter((name) => /^\d{13}-/.test(name))
      .map((name) => this.read(join(folder, name)).id);
  }

  // The stand-ins.

  private async git(dir: string, args: string[]): Promise<string> {
    const [command, sub] = args;
    if (command === "status") this.take(dir);
    const moves = command === "worktree" && sub === "move";
    await this.step(
      command === "worktree" ? `worktree ${sub}` : `${command}`,
      moves ? (args[2] as string) : dir,
    );
    if (command === "worktree" && !moves) return "";
    const { common, id, branch } = this.read(dir);
    if (command === "rev-parse")
      return args.includes("--show-toplevel") ? `${dir}\n${common}` : common;
    if (command === "status") {
      this.look(dir, "files");
      const found = readdirSync(dir).filter((name) => ![".git", "README.md"].includes(name));
      return [
        `# branch.head ${branch ?? "(detached)"}`,
        ...(readFileSync(join(dir, "README.md"), "utf8") === TRACKED ? [] : ["1 .M README.md"]),
        ...found.map((name) => (name === "node_modules" ? `! ${name}/` : `? ${name}`)),
      ].join("\n");
    }
    if (command === "reset") writeFileSync(join(dir, "README.md"), TRACKED);
    if (command === "clean") rmSync(join(dir, "stray.txt"), { force: true });
    if (command === "checkout") writeFileSync(join(dir, ".git"), JSON.stringify({ common, id }));
    if (moves) {
      const [, , from, to] = args as [string, string, string, string];
      if (existsSync(to)) throw new Error(`${to} is already there`);
      const moved = this.read(from).id;
      const handed = to.startsWith(join(this.root, "tasks"));
      if (handed && !this.clean(from) && !this.lateWrites.has(`${moved} in pool`))
        this.broken ??= `${moved} reached a task's folder with something left in it`;
      renameSync(from, to);
      this.at.set(moved, to);
    }
    return "";
  }

  private async linkOutOf(dir: string): Promise<string | null> {
    await this.step("link walk", dir);
    this.look(dir, "links");
    return readdirSync(join(dir, "node_modules")).find((name) => name === "out") ?? null;
  }

  private async discard(dir: string): Promise<void> {
    const { id } = this.read(dir);
    const taking = (copy: string) => this.starts.find((start) => start.taking.has(copy));
    if (this.clean(dir)) {
      if (taking(id)) this.broken ??= `${id} was deleted while ${taking(id)?.says} was taking it`;
      const { idlePerRepo = Infinity, idleTotal = Infinity } = this.limits;
      const [cart, blog] = (["cart", "blog"] as const).map((project) =>
        this.idleOf(project).filter((copy) => !taking(copy) && !this.toDelete.has(copy)),
      ) as [string[], string[]];
      const own = id.startsWith("cart") ? cart : blog;
      if (own.length <= idlePerRepo && cart.length + blog.length <= idleTotal)
        this.broken ??= `${id} was deleted while it fit in the limits`;
    }
    this.toDelete.add(id);
    await this.step("delete", dir);
    this.deleted.push(id);
    renameSync(dir, join(this.root, "trash", `${this.deleted.length}`));
  }

  /** A start has a copy from its first look on; nothing else looks at one that is not `returning-`. */
  private take(dir: string): void {
    const { id } = this.read(dir);
    const asking = this.starts.find(
      (start) => start.got === undefined && id.startsWith(start.project),
    );
    if (this.placeOf(dir) === "pool") asking?.taking.add(id);
  }

  private look(dir: string, what: "files" | "links"): void {
    const place = this.placeOf(dir);
    if (place) this.seen.add(`${what} of ${this.read(dir).id} in ${place}`);
  }

  private placeOf(dir: string): "pool" | "tasks" | undefined {
    if (basename(dir).startsWith("returning-")) return undefined;
    return dir.startsWith(join(this.root, "tasks")) ? "tasks" : "pool";
  }

  private checkAnswer(start: Start, got: boolean, target: string): void {
    start.taking.clear();
    start.got = got && existsSync(target) ? this.read(target).id : null;
    if (got !== (start.got !== null))
      this.broken ??= `${start.says} answered ${got} with ${got ? "no" : "a"} copy in its folder`;
    else if (got && !this.clean(target) && !this.lateWrites.has(`${start.got} in tasks`))
      this.broken ??= `${start.says} was given ${start.got} with something left in it`;
  }

  // What the stand-ins and the checks share.

  private begins(says: string, project: Project, run: () => Promise<void>): Promise<void> {
    this.unanswered.add(says);
    return this.wait({ says, project, copy: undefined })
      .then(run)
      .finally(() => this.unanswered.delete(says));
  }

  private step(says: string, dir: string): Promise<void> {
    const { common, id } = this.read(dir);
    return this.wait({ says, project: basename(join(common, "..")) as Project, copy: id });
  }

  private wait(step: Omit<Step, "go">): Promise<void> {
    return new Promise((go) => {
      const waiting: Step = { ...step, go: () => this.release(waiting, go) };
      this.waiting.push(waiting);
      if (!this.holds(waiting)) waiting.go();
    });
  }

  private release(step: Step, go: () => void): void {
    this.waiting.splice(this.waiting.indexOf(step), 1);
    this.done.push(step.copy ? `${step.says} (${step.copy})` : step.says);
    go();
  }

  private copy(project: Project, dir: string, leftovers: Leftover[], branch?: string): string {
    const id = `${project} ${this.copies++}`;
    mkdirSync(join(dir, "node_modules"), { recursive: true });
    writeFileSync(join(dir, "README.md"), TRACKED);
    const common = join(this.root, project, ".git");
    writeFileSync(join(dir, ".git"), JSON.stringify({ common, id, branch }));
    for (const leftover of leftovers) this.leave(dir, leftover);
    this.at.set(id, dir);
    return id;
  }

  private leave(dir: string, leftover: Leftover): void {
    if (leftover === "a new file") writeFileSync(join(dir, "stray.txt"), "unsaved\n");
    if (leftover === "an edit") writeFileSync(join(dir, "README.md"), "# edited\n");
    if (leftover === "a link out of the copy")
      symlinkSync(this.root, join(dir, "node_modules/out"));
  }

  private clean(dir: string): boolean {
    return (
      readFileSync(join(dir, "README.md"), "utf8") === TRACKED &&
      !existsSync(join(dir, "stray.txt")) &&
      readdirSync(join(dir, "node_modules")).length === 0
    );
  }

  /** A project's own folder, or a copy, whose `.git` file says whose it is. */
  private read(dir: string): { common: string; id: string; branch?: string } {
    const own = join(this.root, basename(dir), ".git");
    if (own === join(dir, ".git")) return { common: own, id: "" };
    return JSON.parse(readFileSync(join(dir, ".git"), "utf8"));
  }

  private where(copy: string): string {
    return this.at.get(copy) as string;
  }

  private keyDir(project: Project): string {
    return join(this.root, "pool", repoKey(join(this.root, project, ".git")));
  }
}

/** One turn of the event loop: every step the pool can reach by now is reached. */
const reached = () => new Promise((next) => setImmediate(next));

/** The steps whose order against another operation's can matter; the rest are done as they come. */
const ORDERED = ["status", "link walk", "worktree move", "delete", "worktree prune"];

/**
 * Plays `scene` in every order its steps can take, and answers the first
 * fault one of them ends with, or undefined when none does.
 */
async function faultInAnyOrder(
  scene: () => World,
  wrong: (world: World) => string | undefined = () => undefined,
): Promise<string | undefined> {
  let picks: number[] = [];
  for (;;) {
    const world = scene();
    const widths: number[] = [];
    for (;;) {
      await reached();
      const { length } = world.waiting;
      if (length === 0 || world.broken) break;
      picks[widths.length] ??= 0;
      world.waiting[picks[widths.length] as number]?.go();
      widths.push(length);
    }
    const [stuck] = world.unanswered;
    const fault = world.broken ?? (stuck ? `${stuck} never ended` : wrong(world));
    if (fault) return `${fault}, after: ${world.done.join(", ")}`;
    rmSync(world.root, { recursive: true });
    let last = widths.length - 1;
    while (last >= 0 && (picks[last] as number) + 1 >= (widths[last] as number)) last--;
    if (last < 0) return undefined;
    picks = [...picks.slice(0, last), (picks[last] as number) + 1];
  }
}

function ordered(options: WorktreePoolOptions, but: string[] = []): World {
  const world = new World(options);
  world.holds = ({ says, copy }) =>
    copy === undefined || (ORDERED.includes(says) && !but.includes(says));
  return world;
}

/** Rule 2's other half: a start that leaves empty-handed left no copy it could have had. */
function leftBehind(world: World): string | undefined {
  const idle = [...world.idleOf("cart"), ...world.idleOf("blog")];
  for (const { says, got, idleBefore } of world.starts) {
    const missed = got === null && idleBefore.find((copy) => idle.includes(copy));
    if (missed) return `${says} got nothing while ${missed} stayed idle`;
    if (got && world.deleted.includes(got)) return `${says}'s ${got} was deleted`;
  }
  const given = world.starts.map(({ got }) => got).filter(Boolean);
  if (new Set(given).size < given.length) return "two starts were given one copy";
  return undefined;
}

/** Rule 4, for a scene of `copies` clean copies in all, of which `limit` may stay idle. */
const limited = (limit: number, copies: number) => (world: World) => {
  const idle = world.idleOf("cart").length + world.idleOf("blog").length;
  const given = world.starts.filter(({ got }) => got).length;
  if (idle > limit) return `${idle} copies stayed idle, past the limit of ${limit}`;
  if (idle + given < Math.min(limit, copies)) return `only ${idle} copies stayed idle`;
  return leftBehind(world);
};

it.each<Leftover>(["a new file", "an edit", "a link out of the copy"])(
  "gives no start a copy with %s in it, whenever that was written",
  async (leftover) => {
    const otherLook = leftover === "a link out of the copy" ? "status" : "link walk";
    const fault = await faultInAnyOrder(() => {
      const world = ordered({}, [otherLook, "worktree prune"]);
      const copy = world.task("cart");
      void world.close("cart", copy);
      void world.start("cart");
      void world.write(copy, leftover);
      return world;
    });
    expect(fault).toBeUndefined();
  },
);

/** Each makes the cart project's one idle copy one too many while a start may be taking it. */
const ONE_TOO_MANY: Record<string, { limits: WorktreePoolOptions; go: (world: World) => void }> = {
  "another project's return": {
    limits: { idleTotal: 1 },
    go: (world) => void world.close("blog", world.task("blog")),
  },
  "its own project's return": {
    limits: { idlePerRepo: 1 },
    go: (world) => void world.close("cart", world.task("cart")),
  },
  "a return a launch ends": {
    limits: { idleTotal: 1 },
    go: (world) => {
      world.returning("blog");
      void world.launch();
    },
  },
};

it("counts no copy a start is taking against the limits", async () => {
  const fault = await faultInAnyOrder(
    () => {
      const world = ordered({ idleTotal: 2 }, ["link walk", "worktree prune"]);
      world.idle("cart");
      world.idle("cart");
      void world.start("cart");
      void world.close("blog", world.task("blog"));
      return world;
    },
    limited(2, 3),
  );
  expect(fault).toBeUndefined();
});

it.each(Object.keys(ONE_TOO_MANY))(
  "never deletes a copy a start is taking, nor gives one being deleted: %s",
  async (which) => {
    const { limits, go } = ONE_TOO_MANY[which] as (typeof ONE_TOO_MANY)[string];
    const fault = await faultInAnyOrder(
      () => {
        const world = ordered(limits, ["link walk"]);
        world.idle("cart");
        void world.start("cart");
        go(world);
        return world;
      },
      limited(1, 2),
    );
    expect(fault).toBeUndefined();
  },
);

it.each([1, 2])("gives two starts at once a copy each while %i idle", async (copies) => {
  const fault = await faultInAnyOrder(
    () => {
      const world = ordered({}, ["link walk"]);
      for (let made = 0; made < copies; made++) world.idle("cart");
      void world.start("cart");
      void world.start("cart");
      return world;
    },
    (world) => {
      const given = world.starts.filter(({ got }) => got).length;
      return given === copies ? leftBehind(world) : `${given} of ${copies} copies were given`;
    },
  );
  expect(fault).toBeUndefined();
});

it("keeps no more idle copies than the limits allow when two projects return one at once", async () => {
  const fault = await faultInAnyOrder(
    () => {
      const world = ordered({ idleTotal: 1 }, ["link walk"]);
      void world.close("cart", world.task("cart"));
      void world.close("blog", world.task("blog"));
      return world;
    },
    limited(1, 2),
  );
  expect(fault).toBeUndefined();
});

/** What goes on in the cart project, one step of which stands still. */
const BUSY: Record<string, (world: World) => void> = {
  "a start that takes a copy": (world) => void world.start("cart"),
  "a start that refuses a copy": (world) => {
    world.idle("cart", "a new file");
    void world.start("cart");
  },
  "a close": (world) => void world.close("cart", world.task("cart", "an edit")),
  "a close whose copy is deleted": (world) =>
    void world.close("cart", world.task("cart", "a link out of the copy")),
  "a launch that ends a return": (world) => {
    world.returning("cart");
    void world.launch();
  },
  "only a copy the other project's return deletes": () => {},
};

it.each(Object.keys(BUSY))(
  "answers one project's starts and closes while the other's step stands still: %s",
  async (busy) => {
    for (let still = 1, reachedIt = true; reachedIt; still++) {
      const world = new World({ idleTotal: 1 });
      let steps = 0;
      const stood: string[] = [];
      world.holds = ({ project, copy, says }) => {
        if (project !== "cart" || copy === undefined || ++steps < still) return false;
        stood.push(says);
        return true;
      };
      world.idle("cart");
      world.idle("blog");
      BUSY[busy]?.(world);
      await reached();

      // Gone when the cart's own return, done before the step that stands
      // still, made it one too many.
      const [first = null] = world.idleOf("blog");
      void world.start("blog");
      const closing = world.task("blog", "an edit");
      void world.close("blog", closing);
      await reached();
      void world.start("blog");
      await reached();
      const given = world.starts.slice(-2).map(({ got }) => got);
      expect(given, `while the cart's ${stood[0]} stands still`).toEqual([first, closing]);
      expect([...world.unanswered].filter((says) => says.includes("blog"))).toEqual([]);
      reachedIt = stood.length > 0;
    }
  },
);

it("answers a project's own starts and closes while a returned copy is made ready", async () => {
  const stood = new Set<string>();
  for (let still = 1, reachedIt = true; reachedIt; still++) {
    const world = new World();
    const copy = world.task("cart", "an edit");
    let steps = 0;
    world.holds = (step) => {
      // From its move into the pool to the one that makes it idle, both git's
      // own commands on the project's copies; from then on a start may have it.
      const moves = world.done.filter((says) => says === `worktree move (${copy})`).length;
      if (step.copy !== copy || step.says === "worktree move" || moves !== 1) return false;
      if (++steps !== still) return false;
      stood.add(step.says);
      return true;
    };
    world.idle("cart");
    await world.close("cart", copy);
    await reached();
    void world.start("cart");
    void world.close("cart", world.task("cart"));
    await reached();
    expect(world.starts[0]?.got).toEqual(expect.any(String));
    expect([...world.unanswered]).toEqual([]);
    reachedIt = steps >= still;
  }
  expect([...stood]).toEqual([
    "look for mounts",
    "rev-parse",
    "reset",
    "clean",
    "reflog",
    "status",
    "link walk",
  ]);
});
