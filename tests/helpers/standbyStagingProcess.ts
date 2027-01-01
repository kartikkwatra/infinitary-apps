import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { OutgoingRecord } from "@core/homeMove/outgoingRecord";
import type { Running } from "@core/homeMove/outgoingRun";
import { MoveList } from "@core/homeMove/packs";
import { MoveSteps } from "@core/homeMove/steps";
import { STANDBY_COPY, STANDBY_DIR, StandbyKeeper } from "@core/standby/keeper";
import { STANDBYS_FILE } from "@core/standby/named";
import { StandbyStream } from "@core/standby/stream";
import { KEEP_BOTH } from "@shared/firstMateRoles";
import type { StandbyOrderChannel, StandbyView } from "@shared/standby";

/**
 * The home's staged copies of read-only files, run inside the app's Electron
 * by `src/core/standby/stagedReadOnly.windows.integration.test.ts`, which
 * holds what each must answer: `<what> <empty folder>`, the answer as JSON on
 * standard output.
 */

const [what = "", root = ""] = process.argv.slice(2);
const userData = join(root, "home");
const staging = join(userData, "standby-stream");
const EVIDENCE = ["crewmates", "t1", "evidence"];
const MB = 1024 * 1024;

/** A file as Git leaves a pack: read-only, its bytes its own. */
function pack(path: string, size: number): Buffer {
  mkdirSync(dirname(path), { recursive: true });
  const bytes = Buffer.alloc(size, path);
  writeFileSync(path, bytes);
  chmodSync(path, 0o444);
  return bytes;
}

function filesIn(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);
}

function home(named: boolean): void {
  mkdirSync(join(userData, "devices"), { recursive: true });
  writeFileSync(
    join(userData, STANDBYS_FILE),
    JSON.stringify({
      version: 1,
      standbys: named ? [{ deviceId: "mac", copyAt: null }] : [],
      dropping: [],
    }),
  );
}

/** What a run of the released app left staged, one copy more at each retry. */
function leftBehind(): void {
  for (const name of ["one", "two", "three"]) pack(join(staging, "now", name), 2 * MB + 1);
}

function stream() {
  const keeper = new StandbyKeeper({ workDir: join(root, "copy"), log: () => {} });
  let views: StandbyView[] = [];
  const said: string[] = [];
  const s = new StandbyStream({
    userData,
    claudeDir: null,
    stagingDir: staging,
    pagesDatabases: () => [],
    ask: async (_deviceId, channel, args) =>
      JSON.parse(
        JSON.stringify(
          await keeper.answer(channel as StandbyOrderChannel, JSON.parse(JSON.stringify(args))),
        ),
      ),
    inReach: () => true,
    speaksCopy: () => true,
    speaksPacks: () => true,
    onReach: () => () => {},
    emit: (next) => {
      views = next;
    },
    log: (line) => said.push(line),
  });
  const inSync = async (holds: () => boolean) => {
    const until = Date.now() + 30_000;
    while (views[0]?.state !== "in-sync" || !holds()) {
      if (Date.now() > until) throw new Error(`never in sync: ${JSON.stringify({ views, said })}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const held = (name: string, bytes: Buffer) => () => {
    const copy = join(root, "copy", STANDBY_DIR, STANDBY_COPY, ...EVIDENCE, name);
    return existsSync(copy) && readFileSync(copy).equals(bytes);
  };
  return { s, said, inSync, held };
}

/** A start past what an earlier run left, a full copy, a pack written since, Stop keeping a copy and the quit. */
async function keeping() {
  home(true);
  leftBehind();
  const first = pack(join(userData, ...EVIDENCE, "first.pack"), 5 * MB);
  const { s, said, inSync, held } = stream();
  s.start();
  const afterStart = filesIn(staging);
  await inSync(held("first.pack", first));
  const afterFullCopy = filesIn(staging);
  const second = pack(join(userData, ...EVIDENCE, "second.pack"), 2 * MB + 1);
  await s.rescan();
  await inSync(held("second.pack", second));
  const afterChange = filesIn(staging);
  leftBehind();
  s.name("mac", false);
  const afterStop = existsSync(staging);
  s.dispose();
  return { afterStart, afterFullCopy, afterChange, afterStop, said };
}

/** A start with no computer named to keep a copy, after Stop keeping a copy left files behind. */
function noneNamed() {
  home(false);
  leftBehind();
  const mine = join(userData, ...EVIDENCE, "mine.pack");
  pack(mine, 10);
  const { s, said } = stream();
  s.start();
  const left = existsSync(staging);
  s.dispose();
  return { left, mine: readFileSync(mine).length, readOnly: !(statSync(mine).mode & 0o200), said };
}

/** Windows removes no folder a program works in: this one works in the staging folder. */
async function refused() {
  home(true);
  const first = pack(join(userData, ...EVIDENCE, "first.pack"), 10);
  const stuck = join(staging, "stuck");
  mkdirSync(stuck, { recursive: true });
  const before = process.cwd();
  process.chdir(stuck);
  const { s, said, inSync, held } = stream();
  s.start();
  const atStart = said.length;
  await inSync(held("first.pack", first));
  s.name("mac", false);
  const atStop = said.length;
  s.name("mac", true);
  const again = said.length;
  s.dispose();
  const atQuit = said.length;
  const stayed = existsSync(stuck);
  process.chdir(before);
  return { refusals: [atStart, atStop - atStart, again - atStop, atQuit - again], stayed };
}

/** The last pass of a move off this computer, past a copy an earlier pass left. */
async function moving() {
  home(false);
  const path = [...EVIDENCE, "first.pack"].join("/");
  pack(join(userData, path), 5 * MB);
  const copies = join(staging, "a-move", "copies");
  pack(join(copies, path), 5 * MB);
  const list = new MoveList(join(root, "list.sqlite"));
  const running: Running = {
    move: "a-move",
    to: "mac",
    leave: KEEP_BOTH,
    name: "Mac",
    cancelled: false,
    frozen: true,
    steps: new MoveSteps(Date.now, { projects: 0 }),
  };
  const record = new OutgoingRecord(
    { userData, claudeDir: null, stagingDir: staging },
    { clock: Date.now, say: () => {}, ask: async () => ({}) },
  );
  await record.sendRecord(running, list, true);
  const crossed = [...list.files()].find((file) => file.path === path)?.crossed?.size;
  list.close();
  return { crossed, staged: filesIn(copies) };
}

const answers: Record<string, () => unknown> = {
  keeping,
  "none-named": noneNamed,
  refused,
  moving,
};
process.stdout.write(
  JSON.stringify({ electron: process.versions.electron, answer: await answers[what]?.() }),
);
