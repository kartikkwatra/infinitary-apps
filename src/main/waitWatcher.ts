/**
 * The thread that keeps a window's record of its slow waits
 * (docs/freeze-recorder.md, "A window's own waits"), run from source so no
 * build step stands between the app and it. It alone reads and writes the
 * file, and it notes a held main process while it is held, so a window
 * someone forces to quit still leaves its line. Its file work is
 * asynchronous, since a slow disk that held this thread would read as the
 * whole process pausing.
 */
// i18n-exempt: code the watcher's thread runs
export const WAIT_WATCHER_SOURCE = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs/promises");
const { path, version, beatAt, beatMs, slowMs, againMs, maxLines } = workerData;

const TRIES = 5;
const TRY_AGAIN_MS = 1000;
// How far past its due time this thread runs before the whole process or
// computer is taken to have paused, such as for sleep.
const PAUSED_MS = 1000;

const now = () => Number(process.hrtime.bigint()) / 1e6;

// Each line by its wait, oldest first. A line an earlier run left is keyed by
// itself; one with no "ended" there means the app ended first.
let lines = null;
const early = [];
let saving = false;
let unsaved = false;

async function save() {
  unsaved = true;
  if (saving) return;
  saving = true;
  for (let tries = 0; unsaved && tries < TRIES; ) {
    unsaved = false;
    try {
      await fs.writeFile(path + ".next", [...lines.values()].join("\n") + "\n", { mode: 0o600 });
      await fs.rename(path + ".next", path);
      tries = 0;
    } catch {
      // Windows refuses to replace a file another program has open.
      unsaved = true;
      tries += 1;
      await new Promise((resolve) => setTimeout(resolve, TRY_AGAIN_MS));
    }
  }
  saving = false;
}

function put(id, line) {
  if (lines === null) {
    early.push([id, line]);
    return;
  }
  lines.set(id, JSON.stringify({ ...line, version }));
  for (const oldest of lines.keys()) {
    if (lines.size <= maxLines) break;
    lines.delete(oldest);
  }
  void save();
}

fs.readFile(path, "utf8")
  .catch(() => "")
  .then((text) => {
    const kept = text.split("\n").filter(Boolean).slice(-maxLines);
    lines = new Map(kept.map((line, n) => ["kept-" + n, line]));
    for (const [id, line] of early.splice(0)) put(id, line);
  });

let timer;
let dueAt = 0;
// The main process's silence before this is not its own: this thread did not run either.
let base = 0;
let hold = null;
let holds = 0;

function look() {
  const at = now();
  if (at - dueAt > PAUSED_MS && hold === null) base = at;
  dueAt = at + beatMs;
  return at;
}

function noteHold(at, ended) {
  hold.writtenAt = at;
  const ms = Math.round(at - hold.since);
  put(hold.id, {
    wait: "main",
    at: new Date(Date.now() - (now() - hold.since)).toISOString(),
    ms,
    ...(ended ? { ended } : {}),
  });
}

function begin(since) {
  holds += 1;
  hold = { id: "main-" + holds, since, writtenAt: 0 };
}

function watch() {
  const at = look();
  const beat = Number(Atomics.load(beatAt, 0)) / 1e6;
  if (hold === null) {
    const since = Math.max(beat, base);
    if (at - since <= slowMs) return;
    begin(since);
    noteHold(at);
  } else if (beat <= hold.since && at - hold.writtenAt >= againMs) noteHold(at);
}

parentPort.on("message", (message) => {
  if (message.line) put(message.id, message.line);
  else if (message.held) {
    look();
    const { from, to } = message.held;
    if (hold === null && to - Math.max(from, base) > slowMs) begin(Math.max(from, base));
    if (hold !== null) noteHold(to, "answered");
    hold = null;
  } else {
    clearInterval(timer);
    hold = null;
    base = now();
    dueAt = base + beatMs;
    if (message.watch) timer = setInterval(watch, beatMs);
  }
});
`;
