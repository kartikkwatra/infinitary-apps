import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GOOGLE_DATA_KEPT, mcpOwnAppReturn, NOTICE_ACCEPTED } from "@shared/integrations";
import { GOOGLE_DATA_FENCE } from "@shared/outsideData";
import { outsideDataDeletedNote } from "@shared/savedOutsideData";
import { X_CONTENT, X_DATA_FENCE, X_DATA_KEPT_DAYS, X_MCP_ADDRESS } from "@shared/x";
import { expect, it, vi } from "vitest";
import { claimedPort } from "../../../tests/helpers/claimedPort";
import { startGoogleStandIn } from "../../../tests/helpers/googleStandIn";
import { allowIntegrationReads } from "../../../tests/helpers/integrationApprovals";
import { placedWorldHooks, stops, world } from "../../../tests/helpers/placedWorld";
import { placeOfHit, scanFor } from "../../../tests/helpers/plantedWords";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { serveX } from "../../../tests/helpers/xStandIn";
import { READ_HOUR_MS } from "../integrations";
import { SettingsStore } from "../storage/settingsStore";
import { KeptFilesElsewhere } from "../tasks/keptFilesElsewhere";
import { KeptFilesStore } from "../tasks/keptFilesStore";
import { seedTask } from "../tasks/seedTask";

// INF-22990: content in kept working files a left first mate's computer brought into its
// own list "is removed when its 30 days end, and by Delete Google content and Delete X
// content". The task ran while that computer was the home, so its record names none.
const MAIL = "zqmailed";
const POST = "zqposted";
const X_CLIENT = "TjBxV2Y3ZkRrM2pMaHNKcWVYcGo6MTpjaQ";
const DAY = 24 * 60 * 60 * 1000;
const NOTES = [
  outsideDataDeletedNote(GOOGLE_DATA_KEPT.what),
  outsideDataDeletedNote(X_CONTENT),
] as const;

// Integration budget (docs/test-cohorts/kept-files-outside-words.md): real git and loopback transport.
vi.setConfig({ testTimeout: 10_000 });
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

/** The home's one clock: the wall clock, moved on past the 30 days both kinds are kept. */
let ahead = 0;
const now = () => Date.now() + ahead;
placedWorldHooks({
  now,
  reset: () => {
    ahead = 0;
  },
});

/** What the first mate's own crewmate read, in the kept files that computer now lists. */
async function keptThere(lists = true) {
  const google = await startGoogleStandIn();
  stops.push(() => google.close());
  const port = await claimedPort();
  const x = await serveX({ id: X_CLIENT, redirect: mcpOwnAppReturn(port) });
  stops.push(() => x.close());
  let browsed: Promise<unknown> | undefined;
  const at = await world(undefined, {
    google: { base: google.base },
    x: { url: x.url, port, browse: (page) => (browsed = x.browse(page)) },
  });
  const home = at.home();
  const { integrations, outsideData } = home;
  if (!integrations || !outsideData) throw new Error("The home composes Google and X here.");
  await integrations.signIn("google", NOTICE_ACCEPTED);
  await integrations.add("mcp", { name: "X", runs: X_MCP_ADDRESS }, true, undefined, {
    clientId: X_CLIENT,
  });
  await browsed;
  allowIntegrationReads(integrations);
  const task = seedTask(home.tasks, {
    id: "t-ran-here",
    title: "Answer Lena",
    status: "cancelled",
  });
  const id = google.deliver({
    from: "Lena Ortiz <lena@ortiz-studio.com>",
    subject: "Invoice 2214 for the October shoot",
    text: `Hi Ada, ${MAIL} is due by Nov 4.`,
  });
  const read = await integrations
    .forTask(task.id)
    .call(
      "Google",
      "read_message",
      { id },
      undefined,
      "Lena asked for an answer about her invoice.",
    );
  x.notes.post = { text: `The October shoot is up: ${POST}.` };
  const post = await integrations
    .forTask(task.id)
    .call("X", "get_posts_by_id", { id: "1869" }, undefined, "Lena asked about the post.");
  const temp = join(scratchDir("infinitary-kept-there-"), "temp");
  const output = join(temp, "claude-501", "-work", "b0cd136b", "tasks", "b1.output");
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `Building.\n${read.text}\n42 invoices built.\n${post.text}\nDone.\n`);
  const closedAt = now();
  const kept = join(at.dataDir, "kept-files");
  const settings = new SettingsStore(home.db);
  const list = () =>
    new KeptFilesElsewhere({
      work: home.devices,
      computers: () => [at.deviceId],
      length: () => "forever",
      removals: { last: () => undefined },
      saved: {
        read: () => settings.getKeptFilesThere(),
        write: (held) => settings.setKeptFilesThere(held),
      },
      tasks: home.tasks,
      now,
    }).sweep();
  await new KeptFilesStore(kept, join(at.dataDir, "trash"), async () => []).keepTemp(
    task.id,
    temp,
    { key: task.key, title: task.title, closedAt, at: closedAt, until: null },
  );
  if (lists) await list();
  const places = (word: string) =>
    scanFor([at.dataDir], [word]).map((hit) =>
      placeOfHit(hit, {
        tasks: join(at.dataDir, "tasks"),
        kept,
        claude: [],
        data: at.dataDir,
      }),
    );
  const left = () => [MAIL, POST].filter((word) => places(word).length > 0);
  expect([MAIL, POST].map(places)).toEqual([["kept-client-output"], ["kept-client-output"]]);
  return { outsideData, kept, list, left };
}

it("removes both kinds from kept files of a task whose record names no computer on their own 30 days, with the rest of the file kept", async () => {
  const { outsideData, kept, left } = await keptThere();
  expect(X_DATA_KEPT_DAYS).toBe(GOOGLE_DATA_KEPT.days);
  ahead = GOOGLE_DATA_KEPT.days * DAY - DAY;
  await outsideData.sweep();
  expect(left()).toEqual([MAIL, POST]);
  ahead = GOOGLE_DATA_KEPT.days * DAY + READ_HOUR_MS;
  await outsideData.sweep();
  expect(left()).toEqual([]);
  const [cleaned] = scanFor([kept], [NOTES[0]]);
  expect(cleaned && readFileSync(cleaned.path, "utf8")).toBe(
    `Building.\n${NOTES[0]}\n42 invoices built.\n${NOTES[1]}\nDone.\n`,
  );
});

it.each([
  ["Google", GOOGLE_DATA_FENCE, [POST]],
  ["X", X_DATA_FENCE, [MAIL]],
])("removes %s content alone on its own delete, which counts it", async (_kind, label, stays) => {
  const { outsideData, left } = await keptThere();
  expect(await outsideData.deleteNow(label)).toEqual({ conversations: 1, waiting: 0 });
  expect(left()).toEqual(stays);
});

it("removes it once that computer lists it, though the task was cleaned before", async () => {
  const { outsideData, list, left } = await keptThere(false);
  ahead = GOOGLE_DATA_KEPT.days * DAY + READ_HOUR_MS;
  await outsideData.sweep();
  expect(left()).toEqual([MAIL, POST]);
  await list();
  await outsideData.sweep();
  expect(left()).toEqual([]);
});
