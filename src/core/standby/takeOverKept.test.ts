import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HOME_MOVE_MANIFEST } from "@shared/homeMove";
import { englishOf } from "@shared/i18n/said";
import type { TaskStopsFile } from "@shared/leftoverPrograms";
import { describe, expect, it, onTestFinished } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { createKeyIdentity } from "../devices/identity";
import { readKeptJobs } from "../tasks/keptJobs";
import { readStopsLeftWith } from "../tasks/stopsLeftWith";
import { STANDBY_COPY, STANDBY_DIR } from "./keeper";
import { StandbyPeers } from "./peers";
import { readTakeOverAnswer, TakeOverHere, writeTakeOverAsk } from "./takeOver";
import { forgetKeptLeftOut, KEPT_LEFT_OUT, keptLeftOutToTell } from "./takeOverKept";

/**
 * A takeover from a kept copy keeps the old home's kept jobs and stops its
 * own, as a move's stop does (docs/leftover-programs.md, "A takeover"):
 * Kept running lists each job the old home ran itself under its way back,
 * and each task's stops and keeps registered there are set aside for it,
 * never run on the computer that took over.
 */

const WAY_BACK = "way-back-of-the-macbook";
const OWN = "mac-mini";
const THIRD = "mac-studio";

const job = (computer: string | null, label: string, folder: string) => ({
  computer,
  account: "captain",
  label,
  check: "true",
  remove: "true",
  folder,
  task: "t1",
  key: "INF-1",
  at: 1,
});

const stops: TaskStopsFile = {
  next: 4,
  stops: [{ id: "s1", label: "the dev server", command: "kill 4242", at: 2 }],
  keeps: [
    {
      id: "s2",
      label: "the nightly backup",
      check: "launchctl list nightly",
      remove: "launchctl remove nightly",
      folder: "/Users/captain/Library/Application Support/Infinitary/kept/t1-s2",
      account: "captain",
      cwd: "/Users/captain/code/app",
      at: 3,
    },
  ],
};

/** A computer that keeps a copy of a home with kept jobs on three computers and a task's stops. */
function keptCopy(wayBack: boolean) {
  const workDir = scratchDir("infinitary-take-over-kept-");
  const copy = join(workDir, STANDBY_DIR, STANDBY_COPY);
  const put = (path: string, text: string) => {
    const file = join(copy, ...path.split("/"));
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text);
  };
  put("firstmate.db", "");
  put(
    "kept/jobs.json",
    `${JSON.stringify({
      jobs: [
        job(null, "nightly database dump", "/old/kept/t1-s1"),
        job(OWN, "weekly report email", "/own/kept/t1-s1"),
        job(THIRD, "photo sync", "/third/kept/t1-s1"),
      ],
    })}\n`,
  );
  put("crewmates/t1/transcript.jsonl", '{"line":1}\n');
  put("crewmates/t1/stops.json", `${JSON.stringify(stops)}\n`);
  put("crewmates/t1/stops.json.next", "{}");
  if (wayBack)
    put("devices/returning.json", `${JSON.stringify({ version: 1, deviceId: WAY_BACK })}\n`);
  const stream = randomUUID();
  writeFileSync(
    join(workDir, STANDBY_DIR, "state.json"),
    `${JSON.stringify({ version: 1, stream, seq: 3, at: Date.now() })}\n`,
  );
  writeFileSync(
    join(workDir, STANDBY_DIR, "home.json"),
    `${JSON.stringify({
      name: "MacBook Pro",
      from: { userData: "/old/userData", homeDir: "/Users/captain" },
      projects: [],
      signIns: { providers: [], forges: [] },
      homeNumber: 1,
      stream,
      seq: 3,
      at: Date.now(),
      copies: [],
    })}\n`,
  );
  return { workDir, copy, stream };
}

/**
 * Another computer in reach whose copy is one change ahead and holds no
 * record of kept jobs, as a computer from before keeps it, or one updated
 * after the old home was lost, which lists the change but was never sent it.
 */
function newerCopyWithoutJobs(stream: string, wayBack: string) {
  const workDir = scratchDir("infinitary-take-over-kept-newer-");
  const copy = join(workDir, STANDBY_DIR, STANDBY_COPY);
  const put = (path: string, text: string) => {
    const file = join(copy, ...path.split("/"));
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, text);
  };
  put("firstmate.db", "");
  put("crewmates/t1/transcript.jsonl", '{"line":1}\n{"line":2}\n');
  put("devices/returning.json", `${JSON.stringify({ version: 1, deviceId: wayBack })}\n`);
  writeFileSync(
    join(workDir, STANDBY_DIR, "state.json"),
    `${JSON.stringify({ version: 1, stream, seq: 4, at: Date.now() })}\n`,
  );
  const identity = createKeyIdentity("Firstmate device");
  const peers = new StandbyPeers({
    workDir,
    own: { deviceId: THIRD, key: identity.key, cert: identity.cert },
    hosts: () => [],
    port: 0,
    homeNumber: () => 1,
    log: () => {},
  });
  onTestFinished(() => peers.stop());
  return {
    inReach: () => [{ deviceId: THIRD, name: "Mac Studio", gathers: true }],
    // As over the link: the order and its answer cross as JSON.
    ask: async (
      _deviceId: string,
      channel: Parameters<StandbyPeers["answerCopy"]>[0],
      args: unknown[],
    ) =>
      JSON.parse(JSON.stringify(await peers.answerCopy(channel, JSON.parse(JSON.stringify(args))))),
  };
}

async function takeOver(
  workDir: string,
  copies?: ConstructorParameters<typeof TakeOverHere>[0]["copies"],
): Promise<string> {
  const filesDir = scratchDir("infinitary-take-over-kept-files-");
  const here = new TakeOverHere({
    workDir,
    own: async () => ({ deviceId: OWN, name: "Mac mini" }),
    homeNumber: () => 1,
    inReach: () => false,
    firstMateHere: async () => false,
    filesOf: (move) => join(filesDir, move, "files"),
    arrive: async () => ({ addresses: ["192.168.1.20:7443"] }),
    started: () => {},
    copies,
    log: () => {},
    lookMs: 20,
  });
  onTestFinished(() => here.dispose());
  const id = randomUUID();
  writeTakeOverAsk(workDir, { version: 1, id, at: Date.now() });
  here.start();
  const deadline = Date.now() + 8_000;
  while (readTakeOverAnswer(workDir)?.state !== "started") {
    const answer = readTakeOverAnswer(workDir);
    if (answer?.state === "refused") throw new Error(answer.text);
    if (Date.now() > deadline) throw new Error("the takeover never started");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return join(filesDir, id, "files");
}

describe("a takeover from a kept copy", () => {
  it("lists the old home's jobs under its way back and sets each task's stops aside for it", async () => {
    const { workDir, copy } = keptCopy(true);
    const files = await takeOver(workDir);

    expect(
      readKeptJobs(join(files, "kept", "jobs.json")).map((each) => [each.label, each.computer]),
    ).toEqual([
      ["nightly database dump", WAY_BACK],
      // This computer's own, which the arrive's hand-over names as none (`handOverKeptJobs`).
      ["weekly report email", OWN],
      ["photo sync", THIRD],
    ]);
    expect(existsSync(join(files, ...KEPT_LEFT_OUT.split("/")))).toBe(false);

    const task = join(files, "crewmates", "t1");
    expect(existsSync(join(task, "stops.json"))).toBe(false);
    expect(existsSync(join(task, "stops.json.next"))).toBe(false);
    expect(await readStopsLeftWith(task)).toEqual([
      {
        computer: WAY_BACK,
        name: "MacBook Pro",
        stops: ["the dev server"],
        keeps: [
          {
            id: "s2",
            label: "the nightly backup",
            check: "launchctl list nightly",
            remove: "launchctl remove nightly",
            folder: "/Users/captain/Library/Application Support/Infinitary/kept/t1-s2",
            account: "captain",
          },
        ],
      },
    ]);
    const manifest = JSON.parse(readFileSync(join(files, HOME_MOVE_MANIFEST), "utf8")) as {
      files: { path: string }[];
    };
    const listed = manifest.files.map((each) => each.path);
    expect(listed).toContain("crewmates/t1/stops-left-with.json");
    expect(listed).toContain("kept/jobs.json");
    expect(listed).not.toContain("crewmates/t1/stops.json");
    expect(listed).not.toContain("crewmates/t1/stops.json.next");

    // The copy itself stays as it was.
    expect(existsSync(join(copy, "crewmates", "t1", "stops.json"))).toBe(true);
    expect(readKeptJobs(join(copy, "kept", "jobs.json"))[0]?.computer).toBeNull();
  });

  it("lists the old home's jobs from this copy when it brings in a newer copy that was never sent them", async () => {
    const { workDir, stream } = keptCopy(true);
    const files = await takeOver(workDir, newerCopyWithoutJobs(stream, WAY_BACK));

    expect(readFileSync(join(files, "crewmates", "t1", "transcript.jsonl"), "utf8")).toContain(
      '"line":2',
    );
    expect(
      readKeptJobs(join(files, "kept", "jobs.json")).map((each) => [each.label, each.computer]),
    ).toEqual([
      ["nightly database dump", WAY_BACK],
      ["weekly report email", OWN],
      ["photo sync", THIRD],
    ]);
    const manifest = JSON.parse(readFileSync(join(files, HOME_MOVE_MANIFEST), "utf8")) as {
      files: { path: string }[];
    };
    expect(manifest.files.map((each) => each.path)).toContain("kept/jobs.json");
  });

  it("lays no record of kept jobs from this copy into a newer copy of another old home", async () => {
    const { workDir, stream } = keptCopy(true);
    const files = await takeOver(workDir, newerCopyWithoutJobs(stream, "way-back-of-another-home"));

    expect(existsSync(join(files, "kept", "jobs.json"))).toBe(false);
  });

  it("leaves out the jobs of an old home that kept no way back, and Activity names them once", async () => {
    const { workDir } = keptCopy(false);
    const files = await takeOver(workDir);

    expect(readKeptJobs(join(files, "kept", "jobs.json")).map((each) => each.label)).toEqual([
      "weekly report email",
      "photo sync",
    ]);
    const said = await keptLeftOutToTell(files);
    expect(said && englishOf(said)).toBe(
      'Kept running no longer lists the jobs kept on MacBook Pro: it kept no way back, so your first mate cannot reach them there. They may still run on MacBook Pro: "nightly database dump"',
    );
    await forgetKeptLeftOut(files);
    expect(await keptLeftOutToTell(files)).toBeNull();
    // Its stops still run nowhere here.
    expect((await readStopsLeftWith(join(files, "crewmates", "t1")))[0]?.computer).toBeNull();
  });
});
