import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { appendFile, open, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { GOOGLE_DATA_KEPT, NOTICE_ACCEPTED } from "@shared/integrations";
import { fencedAnswer, fencedSpans, GOOGLE_DATA_FENCE } from "@shared/outsideData";
import { outsideDataDeletedNote } from "@shared/savedOutsideData";
import { X_CONTENT, X_DATA_FENCE, X_DATA_KEPT_DAYS } from "@shared/x";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type GoogleStandIn,
  STAND_IN_CLIENT_ID,
  STAND_IN_CLIENT_SECRET,
  startGoogleStandIn,
} from "../../../tests/helpers/googleStandIn";
import { allowIntegrationReads } from "../../../tests/helpers/integrationApprovals";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { encodeClaudeProjectDir } from "../claude/claudeTranscript";
import { Scheduler } from "../orchestrator/scheduler";
import { renderWake } from "../orchestrator/wakes";
import { appPathsFor, crewmateSessionsDir, crewmateTempDir } from "../paths";
import { createScheduleTools } from "../pi/scheduleTools";
import { openInMemoryDatabase } from "../storage/db";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { SessionRecordStore } from "../storage/sessionRecordStore";
import { HANDOVER_IN_DIR_NAME, handoverFileName } from "../tasks/handoverFiles";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import {
  FIRSTMATE_READER,
  googleIntegration,
  googleSetup,
  IntegrationSettingsStore,
  IntegrationsService,
  OutsideReads,
  SavedOutsideData,
} from ".";
import { GMAIL_MESSAGE_EVENT } from "./providers/google/gmail";
import type { OutsideDue, PlacedOutsideVisit } from "./savedOutsideData";

// Every node:fs call still runs; a test reads which synchronous writes the app made.
vi.mock("node:fs", { spy: true });
// And which files it opened to read.
vi.mock("node:fs/promises", { spy: true });

/** An agent's reason, which every call to Google carries (docs/integrations.md, "The rules"). */
const CALL_REASON = "Find the invoice the captain asked about.";

/**
 * INF-952: "A person can delete the Gmail and Calendar content Infinitary
 * saved without purging every task ... and Google-derived content is not
 * kept indefinitely." The captain's answers: a due passage is replaced
 * with a note and the conversation stays ("Yes, replace the passage and
 * keep the conversation"), 30 days after it was read ("30 days, the same
 * as Claude's own sweep").
 *
 * Gmail is the stand-in (`tests/helpers/googleStandIn.ts`), answering in
 * the shapes Google documents, through the real integrations service and
 * INF-951's fence; each answer is saved where Pi, the Claude client and
 * the app's copy of it save one.
 */

const DAY = 24 * 60 * 60 * 1000;
const NOTE = outsideDataDeletedNote(GOOGLE_DATA_KEPT.what);
const LENA = {
  from: "Lena Ortiz <lena@ortiz-studio.com>",
  subject: "Invoice 2214 for the October shoot",
  text: "Hi Ada,\n\nThe invoice for the October shoot is attached. Payment is due by Nov 4.\n\nThanks,\nLena",
};
const SESSION = "b0cd136b-1ae0-4fc3-b4e1-3c8a17807411";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

async function world(options: { logins?: number } = {}) {
  const google: GoogleStandIn = await startGoogleStandIn();
  cleanup.push(() => google.close());
  const root = scratchDir("fm-outside-");
  const paths = appPathsFor(join(root, "userData"));
  const claudeConfigDir = join(root, "claude");
  // Each Claude account the app signed in keeps a login folder of its own (docs/claude-client.md).
  const claudeConfigDirs = [
    claudeConfigDir,
    ...Array.from({ length: (options.logins ?? 1) - 1 }, (_, n) =>
      join(root, `.claude-infinitary-${n + 1}`),
    ),
  ];
  const firstmateClaudeSessions: string[] = [];
  /** The Pi session file the first mate's seat resumes from, once a test names one. */
  const firstmate: { sessionFile?: string } = {};
  const logged: string[] = [];
  /** How many times a pass asked where the Claude client's files are, to list them. */
  const listings = { count: 0 };
  const db = openInMemoryDatabase();
  cleanup.push(() => {
    db.close();
  });
  const tasks = new TaskService({ db, strict: true });
  const piWork = join(root, "worktrees", "task-1");
  const claudeWork = join(root, "worktrees", "task-2");
  seedTask(tasks, { id: "task-1", title: "Answer Lena", status: "idle", worktreeDir: piWork });
  seedTask(tasks, {
    id: "task-2",
    title: "File the invoice",
    status: "idle",
    worktreeDir: claudeWork,
    sessionFile: SESSION,
  });
  const clock = { now: Date.UTC(2026, 8, 20, 16, 5) };
  // Google's clock is the app's, so mail arrives at the time the test moved to.
  google.knobs.now = () => clock.now;
  const reads = new OutsideReads(paths.integrationsDir);
  const setup = googleSetup({
    packaged: false,
    env: {
      INFINITARY_GOOGLE_CLIENT_ID: STAND_IN_CLIENT_ID,
      INFINITARY_GOOGLE_CLIENT_SECRET: STAND_IN_CLIENT_SECRET,
      INFINITARY_GOOGLE_URL: google.base,
    },
  });
  if (!setup) throw new Error("a run that names a client has a Google setup");
  const integrationSecrets = integrationKeys();
  let integrations: IntegrationsService | undefined;
  // The captain's delete a removed row starts, wired once it exists as the app wires it.
  let deleteNow: ((label: string) => Promise<unknown>) | undefined;
  let deleting: Promise<unknown> | undefined;
  integrations = new IntegrationsService({
    bindings: [
      googleIntegration({
        root: paths.integrationsDir,
        keys: integrationSecrets.keys,
        ...setup,
        open: async (url) => {
          await (await fetch(url)).text();
        },
        now: () => clock.now,
        changed: () => integrations?.changed(),
      }),
    ],
    store: new IntegrationSettingsStore(paths.integrationsDir),
    reads,
    // A saved attachment lands in the task's hand-over folder, where the crew delivers it on this Mac.
    files: {
      refusal: () => undefined,
      save: async (taskId, name, bytes) => {
        const file = handoverFileName(name, createHash("sha256").update(bytes).digest("hex"));
        const folder = join(crewmateTempDir(paths, taskId), HANDOVER_IN_DIR_NAME);
        mkdirSync(folder, { recursive: true, mode: 0o700 });
        writeFileSync(join(folder, file), bytes, { mode: 0o600 });
        return { file, path: join(folder, file) };
      },
    },
    deleteOutside: (label) => {
      deleting = deleteNow?.(label);
      return deleting ?? Promise.resolve();
    },
    now: () => clock.now,
  });
  const service = integrations;
  cleanup.push(() => service.dispose());
  await service.signIn("google", NOTICE_ACCEPTED);
  // Content retention starts after the captain has allowed these reads.
  allowIntegrationReads(service);

  const store = new ScheduleStore(db);
  const inbox = new InboxStore(db);
  const scheduler = new Scheduler({
    store,
    inbox,
    notify: (wake, origin) => inbox.enqueue(FIRSTMATE_RECIPIENT, wake, undefined, origin),
    broadcastEvent: () => {},
    now: () => clock.now,
    events: {
      find: (integration, event) => service.listenable(integration, event),
      look: (integration, event, cursor, filter) =>
        service.look(integration, event, cursor, filter),
    },
  });

  // A computer that runs work, as `PlacedSessions.deleteOutside` answers for it.
  const placed: {
    calls: { task: string; files: readonly string[] }[];
    answers: PlacedOutsideVisit[];
    visit: (task: string, due: OutsideDue, files: readonly string[]) => Promise<PlacedOutsideVisit>;
  } = {
    calls: [],
    answers: [],
    visit: async (task, _due, files) => {
      placed.calls.push({ task, files });
      return placed.answers.shift() ?? "gone";
    },
  };
  // The live conversations' owners, as the supervisor and the first mate answer.
  const busy = new Set<string>();
  /** Conversations a turn holds open now. */
  const holding = new Set<string>();
  const released: string[] = [];
  /** What a conversation writes as it lets go, such as its last turn's closing lines. */
  const lettingGo: (() => void | Promise<void>)[] = [];
  const saved = new SavedOutsideData({
    paths,
    reads,
    task: (id) => tasks.get(id),
    tasks: () => tasks.list(),
    // X's kind beside Google's, as the MCP binding declares it, so one kind's delete can be told from another's.
    kept: () => [
      ...service.kept(),
      { label: X_DATA_FENCE, days: X_DATA_KEPT_DAYS, what: X_CONTENT },
    ],
    legacy: () => service.legacyCalls(),
    claudeConfigDirs: () => {
      listings.count += 1;
      return claudeConfigDirs;
    },
    firstmateClaudeSessions: () => firstmateClaudeSessions,
    firstmateSessionFile: () => firstmate.sessionFile,
    conversations: {
      busy: (reader) => busy.has(reader),
      release: async (reader) => {
        if (busy.has(reader) || holding.has(reader)) return false;
        await lettingGo.shift()?.();
        released.push(reader);
        return true;
      },
      held: (reader) => holding.has(reader),
    },
    // No computer runs work for this Mac, unless a test names one.
    placed: (record, due, files) => placed.visit(record.id, due, files),
    runs: { rewrite: (scrub) => store.rewriteRuns(scrub) },
    inbox: { rewrite: (scrub) => inbox.rewritePending(scrub) },
    now: () => clock.now,
    log: (line) => logged.push(line),
  });
  deleteNow = (label) => saved.deleteNow(label);

  const crewSaves = async (taskId: string, bytes: Buffer) => {
    const id = google.deliver({
      ...LENA,
      attachment: { name: "invoice-2214.pdf", type: "application/pdf", size: bytes.length, bytes },
    });
    const answer = await service
      .forTask(taskId)
      .call("Google", "save_attachment", { id, part: "1" }, undefined, "Check the invoice.");
    const [span] = fencedSpans(answer.text);
    const path = span ? (JSON.parse(span.words) as { path?: string }).path : undefined;
    if (!path) throw new Error(`The attachment was not saved: ${answer.text}`);
    return path;
  };

  const crewReads = async (taskId: string) => {
    const id = google.deliver(LENA);
    return (
      await service.forTask(taskId).call("Google", "read_message", { id }, undefined, CALL_REASON)
    ).text;
  };

  /** A Pi session line pair: the shell call and its result. */
  const piTurn = (
    callId: string,
    result: string,
    command = "infinitary-integrations-axi call Google read_message",
  ) =>
    [
      JSON.stringify({
        type: "message",
        id: `${callId}-a`,
        parentId: "5c8c86e7",
        timestamp: new Date(clock.now).toISOString(),
        message: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: callId,
              name: "bash",
              arguments: { command },
            },
          ],
        },
      }),
      JSON.stringify({
        type: "message",
        id: `${callId}-r`,
        parentId: `${callId}-a`,
        timestamp: new Date(clock.now).toISOString(),
        message: {
          role: "toolResult",
          toolCallId: callId,
          toolName: "bash",
          content: [{ type: "text", text: `exit 0\n${result}` }],
          isError: false,
        },
      }),
    ].join("\n");

  const piFile = join(
    crewmateSessionsDir(paths, "task-1"),
    "2026-09-20T16-05-00-000Z_01a09ddd.jsonl",
  );
  tasks.turns.setSessionFile("task-1", piFile);
  // Appends, as Pi's session writer adds each line: writing the file again
  // whole empties it for a moment, which a pass's read in the thread pool
  // can see as a file with nothing due.
  const append = (file: string, text: string) => {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${text}\n`);
  };

  return {
    google,
    paths,
    claudeConfigDir,
    claudeConfigDirs,
    firstmateClaudeSessions,
    firstmate,
    logged,
    listings,
    root,
    claudeWork,
    tasks,
    clock,
    reads,
    service,
    scheduler,
    store,
    inbox,
    busy,
    holding,
    released,
    lettingGo,
    saved,
    /** The delete a removed row started, if one did. */
    deleting: () => deleting,
    placed,
    crewSaves,
    crewReads,
    piTurn,
    piFile,
    append,
  };
}

describe("words from outside in saved conversations", () => {
  it("replace a crewmate's Gmail answer 30 days after it was read, and keep one read since", async () => {
    const w = await world();
    const first = await w.crewReads("task-1");
    w.append(w.piFile, w.piTurn("call-1", first));
    w.clock.now += 20 * DAY;
    const second = await w.crewReads("task-1");
    w.append(w.piFile, w.piTurn("call-2", second));
    const unchanged = readFileSync(w.piFile, "utf8");

    // Day 29: nothing is due yet, and nothing is read or written.
    w.clock.now += 9 * DAY;
    await w.saved.sweep();
    expect(readFileSync(w.piFile, "utf8")).toBe(unchanged);
    expect(w.released).toEqual([]);

    // Past day 30 of the first read, its answer goes; the second stays.
    w.clock.now += 1 * DAY + 2 * 60 * 60 * 1000;
    await w.saved.sweep();
    const lines = readFileSync(w.piFile, "utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(unchanged.split("\n")[0]);
    expect(JSON.parse(lines[1] ?? "").message.content).toEqual([
      { type: "text", text: `exit 0\n${NOTE}` },
    ]);
    expect(lines.slice(2)).toEqual(unchanged.trimEnd().split("\n").slice(2));
    expect(lines[3]).toContain("Payment is due by Nov 4");
    expect(w.released).toEqual(["task-1"]);

    // The ledger names who read when, never what: the second read is still to come.
    const ledger = readFileSync(join(w.paths.integrationsDir, "outside-reads.json"), "utf8");
    expect(ledger).not.toContain("Lena");
    expect(w.reads.due(w.clock.now + 30 * DAY)).toEqual(["task-1"]);
  });

  // INF-2466, the captain's answer: a saved attachment stays "until day 30 or
  // the task closes, whichever is first; Delete Gmail and Calendar content
  // removes it at once".
  it("remove a saved attachment from the task's hand-over folder after 30 days, and the rest at once on the captain's delete", async () => {
    const w = await world();
    const first = await w.crewSaves("task-1", randomBytes(4_096));
    w.clock.now += 20 * DAY;
    const second = await w.crewSaves("task-1", randomBytes(2_048));
    expect(first).toContain(join(crewmateTempDir(w.paths, "task-1"), HANDOVER_IN_DIR_NAME));

    w.clock.now += 9 * DAY;
    await w.saved.sweep();
    expect([existsSync(first), existsSync(second)]).toEqual([true, true]);

    w.clock.now += 1 * DAY + 2 * 60 * 60 * 1000;
    await w.saved.sweep();
    expect([existsSync(first), existsSync(second)]).toEqual([false, true]);
    expect(w.reads.filesOf("task-1").map((entry) => entry.file)).toEqual([
      second.split("/").at(-1),
    ]);

    await w.saved.deleteNow();
    expect(existsSync(second)).toBe(false);
    expect(w.reads.filesOf("task-1")).toEqual([]);
  });

  // INF-17555: "When a saved attachment in a task's own hand-over folder cannot be removed, that
  // conversation's due Google words still go, the file is tried again later".
  // Stands in on every system for a file another program holds open: a folder with something in it is not removed.
  const holdOpen = (file: string) => {
    rmSync(file);
    mkdirSync(file);
    writeFileSync(join(file, "held"), "made-up bytes");
  };
  const letGoOf = (file: string) => {
    rmSync(file, { recursive: true });
    writeFileSync(file, "made-up bytes");
  };

  it("go while a saved attachment cannot be removed, which is tried again without reading the conversation again", async () => {
    const w = await world();
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    const attachment = await w.crewSaves("task-1", randomBytes(4_096));
    holdOpen(attachment);
    w.clock.now += 31 * DAY;
    await w.saved.sweep();
    expect(readFileSync(w.piFile, "utf8")).not.toContain("Payment is due by Nov 4");
    expect(w.reads.filesOf("task-1")).toHaveLength(1);

    const listed = w.listings.count;
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.listings.count).toBe(listed);
    expect(w.reads.filesOf("task-1")).toHaveLength(1);

    letGoOf(attachment);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(existsSync(attachment)).toBe(false);
    expect(w.reads.filesOf("task-1")).toEqual([]);
    expect(w.listings.count).toBe(listed);
  });

  it("go on Google's own delete while a saved attachment cannot be removed, which goes at the first sweep that can", async () => {
    const w = await world();
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    const attachment = await w.crewSaves("task-1", randomBytes(4_096));
    holdOpen(attachment);
    // Counted as one that follows, since its attachment is still there.
    expect(await w.saved.deleteNow(GOOGLE_DATA_FENCE)).toEqual({ conversations: 0, waiting: 1 });
    expect(readFileSync(w.piFile, "utf8")).not.toContain("Payment is due by Nov 4");

    letGoOf(attachment);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(existsSync(attachment)).toBe(false);
    expect(w.reads.filesOf("task-1")).toEqual([]);
  });

  // INF-17555: "a task whose computer is no longer listed is not read again every minute for a
  // saved file nobody can remove".
  it("go once from the copy of a computer no longer on the list, whose saved attachment brings no later sweep back", async () => {
    const w = await world();
    seedTask(w.tasks, {
      id: "task-3",
      title: "File the invoice there",
      status: "cancelled",
      deviceId: "875ece86-3e09-4c54-a108-15fafad9b31b",
    });
    const copy = join(crewmateSessionsDir(w.paths, "task-3"), "s1.jsonl");
    w.append(copy, w.piTurn("call-1", await w.crewReads("task-3")));
    await w.crewSaves("task-3", randomBytes(1_024));
    w.clock.now += 31 * DAY;
    await w.saved.sweep();
    expect(readFileSync(copy, "utf8")).not.toContain("Payment is due by Nov 4");

    const listed = w.listings.count;
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.listings.count).toBe(listed);
    expect(w.placed.calls).toHaveLength(1);
  });

  it("name a due attachment to the computer that runs its task, and keep it listed until that computer took the order", async () => {
    const w = await world();
    seedTask(w.tasks, {
      id: "task-3",
      title: "File the invoice there",
      status: "running",
      deviceId: "875ece86-3e09-4c54-a108-15fafad9b31b",
    });
    const there = (await w.crewSaves("task-3", randomBytes(1_024))).split("/").at(-1);
    w.clock.now += 31 * DAY;
    // Not updated yet: it follows on a later pass.
    w.placed.answers.push({ computer: "Kun's Mac mini", until: "update" }, "unchanged");
    await w.saved.sweep();
    expect(w.placed.calls).toEqual([{ task: "task-3", files: [there] }]);
    expect(w.reads.filesOf("task-3").map((entry) => entry.file)).toEqual([there]);

    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(w.placed.calls.at(-1)).toEqual({ task: "task-3", files: [there] });
    expect(w.reads.filesOf("task-3")).toEqual([]);
  });

  it("wait for a crewmate still working, and clean its conversation once it pauses", async () => {
    const w = await world();
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    w.clock.now += 31 * DAY;
    w.busy.add("task-1");
    await w.saved.sweep();
    expect(readFileSync(w.piFile, "utf8")).toContain("Payment is due by Nov 4");
    expect(w.released).toEqual([]);

    w.busy.delete("task-1");
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(readFileSync(w.piFile, "utf8")).not.toContain("Payment is due by Nov 4");
    expect(w.released).toEqual(["task-1"]);
  });

  // Windows holds a file with no permission bits to take away.
  it.skipIf(process.platform === "win32")(
    "wait in a file that could not be read while the conversation's others go, and go once it can be",
    async () => {
      const w = await world();
      const locked = join(dirname(w.piFile), "2026-09-20T15-00-00-000Z_00a09ddd.jsonl");
      w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
      w.append(locked, w.piTurn("call-2", await w.crewReads("task-1")));
      chmodSync(locked, 0o000);
      w.clock.now += 31 * DAY;
      expect(await w.saved.deleteNow()).toEqual({ conversations: 0, waiting: 1 });
      chmodSync(locked, 0o600);
      expect(readFileSync(w.piFile, "utf8")).not.toContain("Payment is due by Nov 4");
      expect(readFileSync(locked, "utf8")).toContain("Payment is due by Nov 4");

      w.clock.now += 60_000;
      await w.saved.sweep();
      expect(readFileSync(locked, "utf8")).not.toContain("Payment is due by Nov 4");
    },
  );

  it("go from a line cut short with more of the conversation written after it", async () => {
    const w = await world();
    const turn = w.piTurn("call-1", await w.crewReads("task-1"));
    // Pi ends a cut last line with a newline when it opens the conversation again, and writes on after it.
    w.append(w.piFile, turn.slice(0, turn.indexOf("by Nov 4")));
    w.append(w.piFile, w.piTurn("call-2", "nothing new", "git status"));
    const [call, cut, ...later] = readFileSync(w.piFile, "utf8").split("\n");
    expect(cut).toContain("Payment is due");

    w.clock.now += 31 * DAY;
    await w.saved.sweep();
    const [first, cleaned, ...rest] = readFileSync(w.piFile, "utf8").split("\n");
    expect(cleaned).not.toContain("Lena Ortiz");
    expect(cleaned).toContain(NOTE);
    expect([first, ...rest]).toEqual([call, ...later]);
  });

  it("go from a last line cut short in the copy of a computer no longer on the list, and stay in one still being written here", async () => {
    const w = await world();
    seedTask(w.tasks, {
      id: "task-3",
      title: "File the invoice there",
      status: "cancelled",
      deviceId: "875ece86-3e09-4c54-a108-15fafad9b31b",
    });
    const copy = join(crewmateSessionsDir(w.paths, "task-3"), "s1.jsonl");
    for (const [task, file] of [
      ["task-3", copy],
      ["task-1", w.piFile],
    ] as const) {
      const turn = w.piTurn("call-1", await w.crewReads(task));
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, turn.slice(0, turn.indexOf("by Nov 4")));
    }
    w.clock.now += 31 * DAY;
    await w.saved.sweep();
    expect(readFileSync(copy, "utf8")).not.toContain("Payment is due");
    expect(readFileSync(copy, "utf8")).toContain(NOTE);
    expect(readFileSync(w.piFile, "utf8")).toContain("Payment is due");
  });

  it("keep what a crewmate wrote after the pass read its conversation, and still replace what is due", async () => {
    const w = await world();
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    w.clock.now += 31 * DAY;
    const later = w.piTurn("call-2", "exit 0\nInvoice 2214 is filed under October.");
    w.lettingGo.push(() => w.append(w.piFile, later));
    await w.saved.sweep();
    const text = readFileSync(w.piFile, "utf8");
    expect(text).not.toContain("Payment is due by Nov 4");
    expect(text.trimEnd().endsWith(later)).toBe(true);
    expect(w.released).toEqual(["task-1"]);
  });

  it("go now on the captain's delete, from every conversation and rule run, Claude's own files and the app's copy alike", async () => {
    const w = await world();
    // A crewmate on Pi read Lena's message today, and one read before the fence existed.
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    const id = w.google.deliver(LENA);
    w.append(w.piFile, w.piTurn("call-0", JSON.stringify({ id, subject: LENA.subject })));

    // A crewmate on Claude read it; the client spilled the long output beside its transcript.
    const answer = await w.crewReads("task-2");
    const transcript = join(
      w.claudeConfigDir,
      "projects",
      encodeClaudeProjectDir(w.claudeWork),
      `${SESSION}.jsonl`,
    );
    const spilled = join(dirname(transcript), SESSION, "tool-results", "toolu_01.txt");
    w.append(spilled, answer);
    w.append(
      transcript,
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              tool_use_id: "toolu_01",
              type: "tool_result",
              content: `Output too large. Preview:\n${answer.slice(0, 600)}`,
              is_error: false,
            },
          ],
        },
        uuid: "20a0d61d-9631-49d0-aff2-69f6f2579bd7",
        timestamp: new Date(w.clock.now).toISOString(),
        sessionId: SESSION,
      }),
    );
    const copies = new SessionRecordStore(crewmateSessionsDir(w.paths, "task-2"));
    expect(await copies.mirror(SESSION, transcript)).toMatchObject({ kind: "copied" });

    const rule = createScheduleTools({
      create: (spec, prompt, extra) =>
        w.scheduler.create(spec, prompt, true, extra.name, undefined, { draft: extra.draft }),
      cancel: async () => true,
    }).find((tool) => tool.name === "schedule_prompt");
    await rule?.run({ on_event: "google/message_received", prompt: "Tell me: {{events}}" });
    // The scheduler ticks each minute and a rule looks once every `every` ticks.
    const tick = async () => {
      for (let minute = 0; minute < GMAIL_MESSAGE_EVENT.every; minute += 1) {
        w.clock.now += 60_000;
        w.scheduler.tick(w.clock.now);
        await w.scheduler.settled();
      }
    };
    await tick();
    const lena = w.google.deliver(LENA);
    // A look counts mail a minute old, which Gmail's search holds.
    await tick();
    await tick();
    const [saved] = w.store.list();
    if (!saved) throw new Error("No saved rule");
    const [run] = w.scheduler.history(saved.id);
    // The rule hears which conversation got mail, in words fenced as Google's.
    const told = `New mail in Gmail conversation ${w.google.mail.get(lena)?.threadId}`;
    expect(run?.events?.[0]?.summary).toContain(told);
    // A run the first mate handled keeps its closing words, which may quote the event.
    const [earlier] = w.store.waiting(saved.id);
    if (!earlier) throw new Error("No waiting run");
    w.store.settle(earlier.id, {
      delivery: "handled",
      at: w.clock.now,
      tasks: [],
      cards: [],
      found: `New mail: ${run?.events?.[0]?.summary}`,
    });
    const [delivered] = w.inbox.allFor(FIRSTMATE_RECIPIENT);
    expect(delivered && renderWake(delivered)).toContain(told);

    const seat = (
      await w.service.call({ kind: "firstmate" }, "Google", "read_message", { id }, CALL_REASON)
    ).text;
    const firstmateFile = join(w.paths.firstmateSessionsDir, "2026-09-20T16-09-00-000Z_9c1d.jsonl");
    w.append(firstmateFile, w.piTurn("call-7", seat));

    expect(await w.saved.deleteNow()).toEqual({ conversations: 3, waiting: 0 });

    for (const file of [w.piFile, transcript, spilled, firstmateFile]) {
      const text = readFileSync(file, "utf8");
      expect(text).toContain(NOTE);
      expect(text).not.toContain(LENA.subject);
    }
    // The app's copy was cleaned the same way, so it still extends the client's file.
    const copy = readFileSync(copies.transcriptPath(SESSION), "utf8");
    expect(copy).toBe(readFileSync(transcript, "utf8"));
    expect(await copies.mirror(SESSION, transcript)).toMatchObject({ kind: "copied" });
    const [after] = w.scheduler.history(saved.id);
    expect(after?.events?.[0]).toMatchObject({ id: run?.events?.[0]?.id });
    expect(after?.events?.[0]?.summary).toBe(NOTE);
    expect(after?.prompt).not.toContain(told);
    expect(after?.found).toBe(`New mail: ${NOTE}`);
    expect(w.store.carried(saved.id)).toEqual(new Set([run?.events?.[0]?.id]));
    // Its message, still waiting for the first mate's next turn, carries the note too.
    const [waiting] = w.inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!waiting) throw new Error("The rule's delivery is not waiting");
    expect(renderWake(waiting)).toContain(NOTE);
    expect(renderWake(waiting)).not.toContain(told);
    expect(w.reads.due(w.clock.now)).toEqual([]);
  });

  // INF-7012's approved plan, piece 1: "Removing the row deletes the kept
  // Google content (clause 2(d))".
  it("go when the captain removes Google, as the captain's delete does", async () => {
    const w = await world();
    const path = await w.crewSaves("task-1", randomBytes(1_024));
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    expect(w.deleting()).toBeUndefined();

    await w.service.remove("google");
    expect(await w.deleting()).toEqual({ conversations: 1, waiting: 0 });
    const text = readFileSync(w.piFile, "utf8");
    expect(text).toContain(NOTE);
    expect(text).not.toContain(LENA.subject);
    expect(existsSync(path)).toBe(false);
  });

  // The captain's answer on the X review (INF-14497): "Removing a service
  // deletes only that service's words".
  it("keep another service's words when the captain removes Google, and go once that service's own row is removed", async () => {
    const w = await world();
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    const post = "Shipping the invoice tool on Friday, thanks @lena_ortiz";
    w.append(
      w.piFile,
      w.piTurn(
        "call-2",
        fencedAnswer(post, { label: X_DATA_FENCE, value: "5be1f0a2c3d4e5f6", at: w.clock.now }),
        "infinitary-integrations-axi call X search_posts_all",
      ),
    );
    w.reads.note("task-1", w.clock.now);

    await w.service.remove("google");
    await w.deleting();
    const text = readFileSync(w.piFile, "utf8");
    expect(text).not.toContain(LENA.subject);
    expect(text).toContain(post);
    expect(text).not.toContain(outsideDataDeletedNote(X_CONTENT));

    // Removing an X row deletes X's kind alone, which a note then replaces.
    await w.saved.deleteNow(X_DATA_FENCE);
    const after = readFileSync(w.piFile, "utf8");
    expect(after).not.toContain(post);
    expect(after).toContain(outsideDataDeletedNote(X_CONTENT));
  });

  // The captain on the X change (INF-14497): "i thought we made a decision to
  // separate google and X there" - each kind's delete row deletes its own words.
  it("delete only X's words on X's own delete, leaving Google's, and only Google's on Google's", async () => {
    const w = await world();
    w.append(w.piFile, w.piTurn("call-1", await w.crewReads("task-1")));
    const post = "Shipping the invoice tool on Friday, thanks @lena_ortiz";
    w.append(
      w.piFile,
      w.piTurn(
        "call-2",
        fencedAnswer(post, { label: X_DATA_FENCE, value: "5be1f0a2c3d4e5f6", at: w.clock.now }),
        "infinitary-integrations-axi call X search_posts_all",
      ),
    );
    w.reads.note("task-1", w.clock.now);

    expect(await w.saved.deleteNow(X_DATA_FENCE)).toEqual({ conversations: 1, waiting: 0 });
    const afterX = readFileSync(w.piFile, "utf8");
    expect(afterX).not.toContain(post);
    expect(afterX).toContain(outsideDataDeletedNote(X_CONTENT));
    expect(afterX).toContain(LENA.subject);
    expect(afterX).not.toContain(NOTE);

    expect(await w.saved.deleteNow(GOOGLE_DATA_FENCE)).toEqual({ conversations: 1, waiting: 0 });
    const afterGoogle = readFileSync(w.piFile, "utf8");
    expect(afterGoogle).not.toContain(LENA.subject);
    expect(afterGoogle).toContain(NOTE);
  });

  it("follow a delete into a conversation that was working when the captain asked", async () => {
    const w = await world();
    const seat = await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      {
        id: w.google.deliver(LENA),
      },
      CALL_REASON,
    );
    const firstmateFile = join(w.paths.firstmateSessionsDir, "2026-09-20T16-09-00-000Z_9c1d.jsonl");
    w.append(firstmateFile, w.piTurn("call-7", seat.text));
    w.busy.add(FIRSTMATE_READER);
    w.clock.now += 60_000;

    expect(await w.saved.deleteNow()).toEqual({ conversations: 0, waiting: 1 });
    expect(readFileSync(firstmateFile, "utf8")).toContain(LENA.subject);

    // The turn ends; the next minute's sweep cleans it, though the words are a day old.
    w.busy.delete(FIRSTMATE_READER);
    w.clock.now += 60_000;
    await w.saved.sweep();
    expect(readFileSync(firstmateFile, "utf8")).not.toContain(LENA.subject);
    expect(readFileSync(firstmateFile, "utf8")).toContain(NOTE);
  });

  // INF-17642: "a retry for a busy conversation reads only what is due". A
  // first mate's record runs to gigabytes, and each minute's retry read all of it.
  it("read only what is due once the turn that held a conversation off the last sweep ended", async () => {
    const w = await world();
    const read = await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      { id: w.google.deliver(LENA) },
      CALL_REASON,
    );
    const due = join(w.paths.firstmateSessionsDir, "2026-09-20T16-09-00-000Z_9c1d.jsonl");
    const clear = join(w.paths.firstmateSessionsDir, "2026-09-21T10-30-00-000Z_4b7e.jsonl");
    w.append(due, w.piTurn("call-1", read.text));
    w.append(clear, w.piTurn("call-2", "Invoices/October/2214.pdf", "ls Invoices/October"));
    // Only words due in the live conversation's own file make a sweep wait for its turn.
    w.firstmate.sessionFile = due;
    /** Which of the two a sweep read. */
    const readBySweep = async () => {
      const calls = [open, readFile].map((call) => vi.mocked(call));
      for (const call of calls) call.mockClear();
      await w.saved.sweep();
      const paths = new Set(calls.flatMap((call) => call.mock.calls.map(([path]) => String(path))));
      return [due, clear].filter((file) => paths.has(file));
    };

    w.clock.now += 31 * DAY;
    w.holding.add(FIRSTMATE_READER);
    expect(await readBySweep()).toEqual([due, clear]);
    expect(readFileSync(due, "utf8")).toContain(LENA.subject);

    w.holding.delete(FIRSTMATE_READER);
    w.clock.now += 60_000;
    expect(await readBySweep()).toEqual([due]);
    expect(readFileSync(due, "utf8")).not.toContain(LENA.subject);
    expect(readFileSync(due, "utf8")).toContain(NOTE);
  });

  it("scrubs a first mate transcript in another login’s project folder", async () => {
    const w = await world({ logins: 2 });
    const read = await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      { id: w.google.deliver(LENA) },
      CALL_REASON,
    );
    const firstmateSession = "0000003c-1ae0-4fc3-b4e1-3c8a17807411";
    w.firstmateClaudeSessions.push(firstmateSession);
    const transcript = join(
      w.claudeConfigDirs[1] ?? "",
      "projects",
      encodeClaudeProjectDir(join(w.root, "worktrees", "000004d2")),
      `${firstmateSession}.jsonl`,
    );
    w.append(
      transcript,
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [
            { tool_use_id: "toolu_01", type: "tool_result", content: read.text, is_error: false },
          ],
        },
        uuid: "20a0d61d-9631-49d0-aff2-69f6f2579bd7",
        timestamp: new Date(w.clock.now).toISOString(),
        sessionId: firstmateSession,
      }),
    );

    w.clock.now += 31 * DAY;
    await w.saved.sweep();
    expect(readFileSync(transcript, "utf8")).not.toContain(LENA.subject);
    expect(readFileSync(transcript, "utf8")).toContain(NOTE);
  });

  // INF-16246: on alpha 0.8.20-alpha.235 the pass held the main thread 7
  // times, up to 835 ms, writing whole due files with synchronous calls in
  // the stretch that never yields. What such a write costs grows with the
  // file and the disk, so this counts the pass's synchronous writes instead
  // of timing them. The conversation's last lines are written as the pass
  // lets it go, so the pass reads it again after letting go.
  it("write a long first mate conversation again with no synchronous write of its words", async () => {
    const w = await world();
    const firstmateFile = join(w.paths.firstmateSessionsDir, "2026-09-20T16-09-00-000Z_9c1d.jsonl");
    const old = await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      { id: w.google.deliver(LENA) },
      CALL_REASON,
    );
    w.clock.now += 25 * DAY;
    const thread = `${LENA.text}\n\n${"> On Oct 2, Ada wrote: the shoot list and call sheet follow.\n".repeat(500)}`;
    const recent = await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      { id: w.google.deliver({ ...LENA, text: thread }) },
      CALL_REASON,
    );
    const lines = [w.piTurn("call-0", old.text)];
    const answers = 200;
    for (let call = 1; call <= answers; call += 1)
      lines.push(w.piTurn(`call-${call}`, recent.text));
    mkdirSync(dirname(firstmateFile), { recursive: true });
    writeFileSync(firstmateFile, `${lines.join("\n")}\n`);
    const closing = w.piTurn(
      "call-9999",
      "exit 0\nInvoices/October/2214.pdf",
      "ls Invoices/October",
    );
    w.lettingGo.push(() => appendFile(firstmateFile, `${closing}\n`));
    w.firstmate.sessionFile = firstmateFile;

    w.clock.now += 6 * DAY;
    const writes = [writeFileSync, appendFileSync, copyFileSync].map((call) => vi.mocked(call));
    for (const write of writes) write.mockClear();
    await w.saved.sweep();
    const written = writes.flatMap((write) =>
      write.mock.calls
        .map(([path]) => String(path))
        .filter((path) => path.startsWith(firstmateFile)),
    );

    const text = readFileSync(firstmateFile, "utf8");
    expect(text.split(NOTE)).toHaveLength(2);
    // Each recent answer keeps its own, as many times as Gmail's answer holds it.
    const perAnswer = recent.text.split("Payment is due by Nov 4").length - 1;
    expect(text.split("Payment is due by Nov 4")).toHaveLength(answers * perAnswer + 1);
    expect(text.trimEnd().endsWith(closing)).toBe(true);
    expect(written).toEqual([]);
  }, 60_000);

  // INF-16246: the pass writes each replacement beside its file, letting the
  // app's other work run, before the stretch that checks and renames. Its
  // rules, from that ask and docs/task-retention.md ("A conversation in a
  // turn is never rewritten under its writer"; "keeping every other line"):
  // 1. while a turn holds a conversation, the pass changes none of its files;
  // 2. a line written to a conversation's file at any moment of a pass is still there after it;
  // 3. words due when a pass starts are gone after it, or after the next sweep with nothing in the way.
  // A bounded check: a turn opening, a line written, or both, in either of
  // the conversation's two files, at each main-thread turn the pass takes.
  it("never write over a turn or a line that comes at any moment of the pass, and still replace what is due", async () => {
    const w = await world();
    const answer = await w.crewReads("task-1");
    const earlier = join(
      crewmateSessionsDir(w.paths, "task-1"),
      "2026-09-18T09-12-00-000Z_7d2e41aa.jsonl",
    );
    const files = [w.piFile, earlier];
    const comings = ["a turn opens", "a line is written", "a turn opens and writes a line"];
    let cases = 0;
    for (const coming of comings)
      for (const target of files)
        for (let at = 0; ; at += 1) {
          const name = `${coming} in ${target === earlier ? "the earlier record" : "the record"} at turn ${at}`;
          for (const [call, file] of files.entries()) {
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, `${w.piTurn(`call-${call}`, answer)}\n`);
          }
          w.clock.now += 60_000;
          const opens = coming !== "a line is written";
          const writes = coming !== "a turn opens";
          const line = w.piTurn(
            `call-${100 + at}`,
            "exit 0\nInvoices/October/2214.pdf",
            "ls Invoices/October",
          );
          const seen: { came: boolean; held?: string[] } = { came: false };
          let turn = 0;
          const tick = () => {
            if (turn < at) {
              turn += 1;
              next = setImmediate(tick);
              return;
            }
            seen.came = true;
            if (writes) w.append(target, line);
            if (opens) {
              w.holding.add("task-1");
              seen.held = files.map((file) => readFileSync(file, "utf8"));
            }
          };
          let next = setImmediate(tick);
          await w.saved.deleteNow();
          clearImmediate(next);
          const after = files.map((file) => readFileSync(file, "utf8"));
          if (seen.held) expect(after, `rule 1: ${name}`).toEqual(seen.held);
          w.holding.delete("task-1");
          await w.saved.sweep();
          for (const file of files) {
            const text = readFileSync(file, "utf8");
            const wrote = seen.came && writes && file === target;
            expect(text, `rule 3: ${name}`).not.toContain("Payment is due by Nov 4");
            expect(text, `rule 3: ${name}`).toContain(NOTE);
            // A turn is two lines, the call and its result.
            expect(text.trimEnd().split("\n"), `rule 2: ${name}`).toHaveLength(wrote ? 4 : 2);
            if (wrote) expect(text.trimEnd().endsWith(line), `rule 2: ${name}`).toBe(true);
          }
          cases += 1;
          if (!seen.came) break;
        }
    // The pass takes several turns, so each coming lands at several of its moments.
    expect(cases).toBeGreaterThan(comings.length * files.length * 4);
  }, 60_000);

  // INF-16813's approved plan, part 2: the sweep let go of the first mate's
  // conversation whenever any of its saved conversations held words past
  // their days, so each hour a month-old read came due its next turn opened
  // the conversation again and read the whole context again. "Release only
  // when the live conversation's own file needs the rewrite."
  it("rewrite an earlier first mate conversation without letting go of the live one", async () => {
    const w = await world();
    const old = await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      { id: w.google.deliver(LENA) },
      CALL_REASON,
    );
    const earlierFile = join(w.paths.firstmateSessionsDir, "2026-09-20T16-09-00-000Z_9c1d.jsonl");
    w.append(earlierFile, w.piTurn("call-1", old.text));
    w.clock.now += 20 * DAY;
    const recent = await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      { id: w.google.deliver(LENA) },
      CALL_REASON,
    );
    const liveFile = join(w.paths.firstmateSessionsDir, "2026-10-10T08-30-00-000Z_4e7a.jsonl");
    w.append(liveFile, w.piTurn("call-2", recent.text));
    w.firstmate.sessionFile = liveFile;
    // A live Claude session of the first mate's, whose own transcript holds nothing due.
    const liveSession = "7a1f03c2-1ae0-4fc3-b4e1-3c8a17807411";
    w.firstmateClaudeSessions.push(liveSession);
    const liveTranscript = join(
      w.claudeConfigDir,
      "projects",
      encodeClaudeProjectDir(join(w.root, "worktrees", "000004d2")),
      `${liveSession}.jsonl`,
    );
    w.append(liveTranscript, JSON.stringify({ type: "user", sessionId: liveSession }));
    const live = [liveFile, liveTranscript].map((file) => readFileSync(file, "utf8"));
    // The seat holds its session open between turns, as the live first mate does.
    w.holding.add(FIRSTMATE_READER);

    w.clock.now += 11 * DAY;
    await w.saved.sweep();

    expect(readFileSync(earlierFile, "utf8")).toContain(NOTE);
    expect(readFileSync(earlierFile, "utf8")).not.toContain(LENA.subject);
    expect([liveFile, liveTranscript].map((file) => readFileSync(file, "utf8"))).toEqual(live);
    expect(w.released).toEqual([]);
    expect(w.logged).toEqual([
      `[outside-data] ${FIRSTMATE_READER}: rewrote 1 earlier conversation files and kept its conversation open`,
    ]);
  });

  it("let go of the first mate's live conversation when its own transcript holds words past their days, and log it", async () => {
    const w = await world();
    const read = await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      { id: w.google.deliver(LENA) },
      CALL_REASON,
    );
    const liveSession = "7a1f03c2-1ae0-4fc3-b4e1-3c8a17807411";
    w.firstmateClaudeSessions.push(liveSession);
    const liveTranscript = join(
      w.claudeConfigDir,
      "projects",
      encodeClaudeProjectDir(join(w.root, "worktrees", "000004d2")),
      `${liveSession}.jsonl`,
    );
    w.append(
      liveTranscript,
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [
            { tool_use_id: "toolu_01", type: "tool_result", content: read.text, is_error: false },
          ],
        },
        uuid: "20a0d61d-9631-49d0-aff2-69f6f2579bd7",
        timestamp: new Date(w.clock.now).toISOString(),
        sessionId: liveSession,
      }),
    );

    w.clock.now += 31 * DAY;
    await w.saved.sweep();

    expect(readFileSync(liveTranscript, "utf8")).toContain(NOTE);
    expect(readFileSync(liveTranscript, "utf8")).not.toContain(LENA.subject);
    expect(w.released).toEqual([FIRSTMATE_READER]);
    expect(w.logged).toEqual([
      `[outside-data] ${FIRSTMATE_READER}: let go of its conversation to rewrite 1 of its files (1 due)`,
    ]);
  });

  it("leave every first mate file as it was when a turn opens the live conversation before the pass renames", async () => {
    const w = await world();
    const read = await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      { id: w.google.deliver(LENA) },
      CALL_REASON,
    );
    const earlierFile = join(w.paths.firstmateSessionsDir, "2026-09-20T16-09-00-000Z_9c1d.jsonl");
    const liveFile = join(w.paths.firstmateSessionsDir, "2026-09-20T16-30-00-000Z_4e7a.jsonl");
    w.append(earlierFile, w.piTurn("call-1", read.text));
    w.append(liveFile, w.piTurn("call-2", read.text));
    w.firstmate.sessionFile = liveFile;
    const before = [earlierFile, liveFile].map((file) => readFileSync(file, "utf8"));
    // A turn opens the conversation as the pass lets go of it, before any file is renamed.
    w.lettingGo.push(() => {
      w.holding.add(FIRSTMATE_READER);
    });

    w.clock.now += 31 * DAY;
    await w.saved.sweep();

    expect(w.released).toEqual([FIRSTMATE_READER]);
    expect([earlierFile, liveFile].map((file) => readFileSync(file, "utf8"))).toEqual(before);
    expect(w.reads.due(w.clock.now)).toContain(FIRSTMATE_READER);
  });

  // INF-14728: a busy first mate is visited again each minute, so the pass
  // asks whether its conversation is working before it lists anything.
  it("list no Claude login folder for a conversation still working", async () => {
    const w = await world();
    await w.service.call(
      { kind: "firstmate" },
      "Google",
      "read_message",
      { id: w.google.deliver(LENA) },
      CALL_REASON,
    );
    w.busy.add(FIRSTMATE_READER);
    w.clock.now += 31 * DAY;
    await w.saved.sweep();

    expect(w.listings.count).toBe(0);
    expect(w.reads.due(w.clock.now)).toContain(FIRSTMATE_READER);
  });
});
