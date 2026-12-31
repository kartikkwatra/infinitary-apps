import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync } from "node:fs";
import type { TurnFile } from "@shared/pictureSets";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  type FakeCrewmate,
  fakeCrewmate,
  intentOf,
  reboot,
  setup,
} from "../../../tests/helpers/crewHarness";
import { destination, finished, move, oldHome } from "../../../tests/helpers/homeMoveHarness";
import { initAttachmentsDir, keepFiles } from "../attachments";
import type { CrewSupervisor } from "../orchestrator/crewSupervisor";
import { initOverflowDir, type MessageFile, withPastedFiles } from "../overflow";
import { appPathsFor } from "../paths";
import { type AppDatabase, openDatabase } from "../storage/db";
import { TaskService } from "../tasks/taskService";

// A move runs real git at this run's own priority (tests/helpers/unclampedQos.ts).
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

vi.setConfig({ testTimeout: 30_000 });

/** One first mate's launch over a data folder, wired as `createServices` wires its folders. */
function launch(userData: string) {
  const paths = appPathsFor(userData);
  initOverflowDir(paths.overflowDir);
  initAttachmentsDir(paths.attachmentsDir);
  const db: AppDatabase = openDatabase(userData);
  const tasks = new TaskService({ db, strict: true });
  const { workspace } = setup(fakeCrewmate());
  vi.mocked(workspace.branchHead).mockResolvedValue("a".repeat(40));
  const crewmates = new Map<string, FakeCrewmate>();
  const supervisor: CrewSupervisor = reboot({ paths, db, workspace, tasks }, async (spec) => {
    const crewmate = fakeCrewmate();
    crewmates.set(spec.owner, crewmate);
    return crewmate;
  });
  onTestFinished(() => {
    if (db.open) db.close();
  });
  /** The crewmate of `taskId`, once it has been handed its brief. */
  const briefed = (taskId: string) =>
    vi.waitFor(() => {
      const crewmate = crewmates.get(taskId);
      expect(crewmate?.promptCalls).toHaveLength(1);
      return crewmate as FakeCrewmate;
    });
  return { db, tasks, supervisor, briefed };
}

type Home = ReturnType<typeof launch>;

/** A message as the composer sends it, on the task it is about. */
function send(home: Home, taskId: string, texts: { name?: string; text: string }[]): MessageFile[] {
  const messageFiles: MessageFile[] = [];
  const text = withPastedFiles("Use what I attached", texts, messageFiles);
  const id = randomUUID();
  home.tasks.capture.openAsk({ id, text, messageFiles });
  home.tasks.capture.attachAsk(id, taskId, "tool:create_task");
  return messageFiles;
}

const NOTES = "Date,Observation\r\n2026-10-25,Dialog cannot open\r\n".repeat(3);
const LOG = "10:02 the totals page froze\n".repeat(3);
const STATEMENT = Buffer.from("%PDF-1.7\n made-up statement\n");
const INVOICE = Buffer.from("%PDF-1.7\n made-up invoice\n");

const pdf = (name: string, bytes: Buffer): TurnFile => ({
  name,
  data: bytes.toString("base64"),
});

/** The brief's hand-over copies, by the name each is given. */
function handed(brief: string): Record<string, string> {
  return Object.fromEntries(
    [...brief.matchAll(/Attached file (.+?)(?: \(\d[^)]*\))?: (\/.+?) \((?:the full )?copy/g)].map(
      ([, name, path]) => [name as string, readFileSync(path as string, "utf8")],
    ),
  );
}

// Intent: issue #3663. A first mate moves to another computer with the app's
// own move, the old folder is not there, and work whose messages or card
// choices kept a text or a file starts on what they kept: a task that waited,
// a follow-up and a review. A text that is truly gone still refuses the start,
// in words that name it and ask for it again.
it("starts moved work with its pasted text, dropped file and card-choice file, and names a text that is gone", async () => {
  const old = oldHome();
  const before = launch(old.userData);
  const plan = (home: Home, title: string) =>
    home.supervisor.intake.plan({ title, intent: intentOf(title) });

  const built = plan(before, "Fix the dialog");
  send(before, built.id, [{ text: NOTES }]);
  await before.supervisor.starts.startQueuedNow(built.key);
  const builder = await before.briefed(built.id);
  expect(Object.values(handed(builder.promptCalls[0] ?? ""))).toEqual([NOTES]);
  builder.emit({ type: "turn_end", taskId: built.id });
  builder.finishPrompt();

  const waiting = plan(before, "Read the log");
  send(before, waiting.id, [{ name: "totals.log", text: LOG }]);
  const statement = keepFiles(randomUUID(), [pdf("statement.pdf", STATEMENT)]);
  const message = randomUUID();
  before.tasks.capture.openAsk({ id: message, text: "And this", messageFiles: statement });
  before.tasks.capture.attachAsk(message, waiting.id, "tool:create_task");
  before.tasks.capture.saveOrigin(waiting.id, {
    kind: "chose",
    cardId: "which-invoice",
    card: "Which invoice?",
    choice: "This one",
    keptFiles: keepFiles(randomUUID(), [pdf("invoice.pdf", INVOICE)]) as Extract<
      MessageFile,
      { kind: "file" }
    >[],
  });

  const followup = before.tasks.fileFollowup({
    id: randomUUID().slice(0, 8),
    originId: built.id,
    title: "Fix the dialog's second button",
    goal: "The second button opens too",
    why: "The notes name it",
    prompt: "Fix the second button",
  }).record;

  const lost = plan(before, "Read two texts");
  const gone = send(before, lost.id, [
    { name: "minutes.txt", text: "Minutes" },
    { text: "Agenda" },
  ]);
  for (const file of gone) rmSync(file.path);

  await before.supervisor.disposeAll();
  before.db.close();
  const to = destination();
  const { outgoing, progress } = move(old, to);
  await outgoing.start("mini");
  expect(await finished(progress)).toMatchObject({ stage: "moved" });
  to.firstMate.stop();
  // The computer it moved to never had the old one's folder.
  renameSync(old.userData, `${old.userData}-on-the-old-computer`);

  const after = launch(to.homeData);

  await after.supervisor.starts.startQueuedNow(waiting.key);
  const starter = await after.briefed(waiting.id);
  expect(handed(starter.promptCalls[0] ?? "")).toEqual({
    "totals.log": LOG,
    "statement.pdf": STATEMENT.toString(),
    "invoice.pdf": INVOICE.toString(),
  });

  await after.supervisor.starts.startQueuedNow(followup.key);
  const second = await after.briefed(followup.id);
  expect(Object.values(handed(second.promptCalls[0] ?? ""))).toEqual([NOTES]);

  const review = await after.supervisor.intake.commissionReview(
    { title: "Review: Fix the dialog", intent: intentOf("review it") },
    built.id,
  );
  const reviewer = await after.briefed(review.taskId);
  expect(Object.values(handed(reviewer.promptCalls[0] ?? ""))).toEqual([NOTES]);

  await after.supervisor.starts.startQueuedNow(lost.key);
  await vi.waitFor(() =>
    expect(after.tasks.timeline(lost.id).map((event) => event.text)).toContain(
      "could not start - The saved copy of an attached text is gone or changed: minutes.txt and Pasted text. Send the text again so a crewmate can read it.",
    ),
  );
  expect(after.tasks.get(lost.id)?.status).not.toBe("active");
});
