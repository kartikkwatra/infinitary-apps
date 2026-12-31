import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { GOOGLE_DATA_KEPT } from "@shared/integrations";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "@shared/outsideData";
import { outsideDataDeletedNote } from "@shared/savedOutsideData";
import { X_CONTENT, X_DATA_FENCE, X_DATA_KEPT_DAYS } from "@shared/x";
import { beforeAll, describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { ANTIGRAVITY_TOKEN_FILE_NAME } from "../antigravity/antigravityFolder";
import { OutsideReads } from "../integrations";
import { startHomeSavedOutsideData } from "../integrations/homeSavedOutsideData";
import { appPathsFor } from "../paths";
import { openInMemoryDatabase } from "../storage/db";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { setAsideWordsOnWork } from "./outsideWordsSetAside";
import { removeLeftStores } from "./setAsideTasks";

const DAY = 24 * 60 * 60 * 1000;
const READ_AT = Date.UTC(2026, 8, 20, 16, 5);
const TASK = "t-lena";
const PLACES = ["crewmates", "made-since/crewmates", "handed-over/crewmates", "work/tasks"];
const GOOGLE = {
  label: GOOGLE_DATA_FENCE,
  ...GOOGLE_DATA_KEPT,
  words: "The invoice for the October shoot is attached.",
};
const X = {
  label: X_DATA_FENCE,
  what: X_CONTENT,
  days: X_DATA_KEPT_DAYS,
  words: "The studio has moved to a new address.",
};
const KINDS = [GOOGLE, X];
const REPLY = `${JSON.stringify({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "I answered Lena." }] } })}\n`;

function put(path: string, text: string): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function answer(kind: (typeof KINDS)[number]): string {
  const text = fencedAnswer(kind.words, {
    label: kind.label,
    value: "0123456789abcdef",
    at: READ_AT,
  });
  const message = { role: "toolResult", toolCallId: "call-1", content: [{ type: "text", text }] };
  return `${JSON.stringify({ type: "message", timestamp: new Date(READ_AT).toISOString(), message })}\n`;
}

function setAside(homeData: string, text: string): string[] {
  return PLACES.map((place) =>
    put(join(homeData, "moved-away", "joined-1", place, TASK, "sessions", "s1.jsonl"), text),
  );
}

let tasks: TaskService;
beforeAll(() => {
  tasks = new TaskService({ db: openInMemoryDatabase(), strict: true });
  seedTask(tasks, { id: TASK, title: "Answer Lena", status: "cancelled" });
});

function home() {
  const paths = appPathsFor(join(scratchDir("infinitary-set-aside-home-"), "userData"));
  const clock = { now: READ_AT + DAY };
  const outsideReads = new OutsideReads(paths.integrationsDir);
  const saved = startHomeSavedOutsideData({
    paths,
    outsideReads,
    tasks,
    integrations: { kept: () => KINDS, legacyCalls: () => [] },
    claudeLoginFolders: () => [],
    settings: {
      getFirstmateClaudeSession: () => null,
      getFirstmateSessionFile: () => null,
      getKeptFilesThere: () => ({}),
    },
    firstmate: {
      conversationBusy: () => false,
      releaseConversation: async () => true,
      conversationHeld: () => false,
    },
    supervisor: {
      sessions: {
        conversationBusy: () => false,
        releaseConversation: async () => true,
        conversationHeld: () => false,
      },
      cards: { scheduleBroadcast: () => {} },
    },
    placed: {
      deleteOutside: async () => "gone",
      deleteOutsideKept: async () => "gone",
      cleaningOutputs: () => [],
    },
    jobs: { runningOutputs: () => [] },
    scheduleStore: { rewriteRuns: () => 0 },
    inbox: { rewritePending: () => new Set() },
    panelOutside: { sweep: async () => {}, deleteAll: async () => {} },
    ticker: { now: () => clock.now, register: () => () => {} },
  });
  return { homeData: paths.userData, clock, outsideReads, saved };
}

/** INF-20701: a first mate cleans the live record, not the copies in any task location a move sets aside. */
it.each(KINDS.flatMap((kind) => ["expiry", "Delete"].map((when) => ({ kind, when }))))(
  "leaves every set-aside task copy alone on $when of $kind.label",
  async ({ kind, when }) => {
    const { homeData, clock, outsideReads, saved } = home();
    const text = answer(kind) + REPLY;
    const old = setAside(homeData, text);
    const live = put(join(homeData, "crewmates", TASK, "sessions", "s1.jsonl"), text);
    outsideReads.note(TASK, READ_AT, kind.label);
    if (when === "expiry") {
      clock.now = READ_AT + (kind.days + 1) * DAY;
      await saved.sweep();
    } else await saved.deleteNow(kind.label);
    expect(readFileSync(live, "utf8")).toContain(outsideDataDeletedNote(kind.what));
    expect(old.map((file) => readFileSync(file, "utf8"))).toEqual(PLACES.map(() => text));
  },
);

const NO_CLIENT = { terminalFolder: () => "/no-claude-client/.claude" };

it("still replaces the words when an older first mate sends the published order", async () => {
  const away = join(scratchDir("infinitary-set-aside-computer-"), "userData");
  const text = answer(GOOGLE) + REPLY;
  const old = setAside(away, text);
  const receive = setAsideWordsOnWork(join(away, "work"), () => {}, NO_CLIENT);
  expect(old.map((file) => readFileSync(file, "utf8"))).toEqual(PLACES.map(() => text));
  const note = outsideDataDeletedNote(GOOGLE.what);
  const result = await receive([
    { kinds: [{ label: GOOGLE.label, until: READ_AT + DAY, note }], legacy: [] },
  ]);
  expect(result).toEqual({ tasks: [TASK] });
  for (const file of old) {
    expect(readFileSync(file, "utf8")).toContain(note);
    expect(readFileSync(file, "utf8")).not.toContain(GOOGLE.words);
  }
});

describe("the Antigravity program's folder where nothing opens it", () => {
  function stores(homeData: string) {
    const programs = PLACES.map((place) =>
      join(homeData, "moved-away/joined-1", place, TASK, "sessions/antigravity/antigravity-cli"),
    );
    for (const program of programs) {
      put(join(program, ANTIGRAVITY_TOKEN_FILE_NAME), "made-up token");
      put(join(program, "conversations/c1.db"), "conversation");
      put(join(program, "../../session-1.jsonl"), REPLY);
    }
    return () => programs.map((program) => readdirSync(join(program, "../..")));
  }
  const RECORD_ONLY = PLACES.map(() => ["session-1.jsonl"]);

  /** The first mate's old folder where it stood, and where a move set one aside. */
  function firstmateStores(homeData: string) {
    const conversation = "firstmate/antigravity/antigravity-cli/conversations/c1.db";
    const files = [conversation, `moved-away/joined-1/${conversation}`].map((at) =>
      put(join(homeData, at), "conversation"),
    );
    const beside = put(join(homeData, "firstmate/claude/s1.jsonl"), REPLY);
    return () => ({ stores: files.map((file) => existsSync(file)), beside: existsSync(beside) });
  }

  it("goes as the first mate's app starts, and the app's own record stays", async () => {
    const at = home();
    const left = stores(at.homeData);
    await removeLeftStores(at.homeData, () => {});
    await expect.poll(left).toEqual(RECORD_ONLY);
  });

  it("goes from the first mate's old folder on both kinds of computer, and its other conversations stay", async () => {
    const at = home();
    const here = firstmateStores(at.homeData);
    await removeLeftStores(at.homeData, () => {});
    await expect.poll(here).toEqual({ stores: [false, false], beside: true });

    const away = join(scratchDir("infinitary-set-aside-computer-"), "userData");
    const there = firstmateStores(away);
    setAsideWordsOnWork(join(away, "work"), () => {}, NO_CLIENT);
    await expect.poll(there).toEqual({ stores: [false, false], beside: true });
  });

  it("goes as the work run starts on a computer the first mate left, unless a first mate lives there", async () => {
    const away = join(scratchDir("infinitary-set-aside-computer-"), "userData");
    const left = stores(away);
    const lived = join(scratchDir("infinitary-set-aside-computer-"), "userData");
    const stays = stores(lived);
    put(join(lived, "firstmate.db"), "");
    setAsideWordsOnWork(join(lived, "work"), () => {}, NO_CLIENT);
    setAsideWordsOnWork(join(away, "work"), () => {}, NO_CLIENT);
    await expect.poll(left).toEqual(RECORD_ONLY);
    expect(stays()).toEqual(PLACES.map(() => ["antigravity", "session-1.jsonl"]));
  });

  it("is never reached through a linked folder", async () => {
    const at = home();
    const account = scratchDir("infinitary-set-aside-account-");
    const token = put(
      join(account, "sessions/antigravity/antigravity-cli", ANTIGRAVITY_TOKEN_FILE_NAME),
      "made-up token",
    );
    const left = stores(at.homeData);
    symlinkSync(account, join(at.homeData, "moved-away/joined-1/crewmates/linked"), "dir");
    await removeLeftStores(at.homeData, () => {});
    await expect.poll(left).toEqual(RECORD_ONLY);
    expect(existsSync(token)).toBe(true);
  });
});
