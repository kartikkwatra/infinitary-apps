import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HeldIdentifier } from "../feedback/guard";
import { type PanelPreviewer, savePanelPreviews } from "./panelPreview";

vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

// The approved plan for a picture of every shared panel: the share task "writes sample answers for the
// reads the panel declares, the panel draws only those, and the app saves preview-dark.png and
// preview-light.png", and "no real data may reach that drawing". The real window is
// tests/e2e/share-from-app.spec.ts's; what these hold is all that window is ever handed.

const MADE_UP = { reads: [{ read: "tasks.board", answer: { note: "Water the plants" } }] };
// Held names that are also words of the samples file's format or the manifest's, which nobody can reword.
const HELD: HeldIdentifier[] = [
  { kind: "project", value: "Bluebird ledger" },
  { kind: "project", value: "store" },
  { kind: "repository", value: "tasks.board" },
  { kind: "secret name", value: "list_issues" },
  { kind: "connection name", value: "Linear" },
];
const NAMES = ["preview-dark.png", "preview-light.png"];

let root: string;
let copy: string;
beforeEach(() => {
  root = scratchDir("infinitary-panel-preview-");
  copy = panelIn(join(root, "copy", "tokyo-clock"));
});

function panelIn(folder: string, change: object = {}): string {
  mkdirSync(dirname(folder), { recursive: true });
  cpSync("tests/fixtures/personal-skills/tokyo-clock", folder, { recursive: true });
  const file = join(folder, "manifest.json");
  writeFileSync(
    file,
    JSON.stringify({
      ...JSON.parse(readFileSync(file, "utf8")),
      name: "ana-r",
      version: "1.0.0",
      reads: ["tasks.board"],
      integrations: [
        { integration: "Linear", actions: ["list_issues"], why: "Shows the issues due this week." },
      ],
      ...change,
    }),
  );
  return folder;
}

const blank: PanelPreviewer = async () => ({
  pixels: { width: 640, height: 120, rgba: new Uint8Array(640 * 120 * 4).fill(255) },
  cut: false,
  unanswered: [],
});

async function preview(samples: unknown, draw: PanelPreviewer = blank, folder = copy) {
  const file = join(root, "samples.json");
  writeFileSync(file, JSON.stringify(samples));
  const drawn: Parameters<PanelPreviewer>[0][] = [];
  const scratch = join(root, "scratch");
  const result = await savePanelPreviews(
    { folder, samples: file },
    {
      draw: (ask, signal) => {
        drawn.push(ask);
        return draw(ask, signal);
      },
      held: async () => HELD,
      login: () => "ana-r",
      live: async () => [join(root, "live", "tokyo-clock")],
      scratch,
    },
  );
  expect(existsSync(scratch)).toBe(false);
  return { result, drawn };
}
const pictures = (folder = copy) =>
  readdirSync(folder)
    .filter((name) => name.endsWith(".png"))
    .sort();

describe("a panel's pictures from made-up answers", () => {
  it("draws the copied panel in each theme from the samples and saves both beside its files", async () => {
    const { result, drawn } = await preview(MADE_UP);
    expect(result.ok && result.images.map(({ path, width }) => [basename(path), width])).toEqual([
      ["preview-dark.png", 640],
      ["preview-light.png", 640],
    ]);
    expect(pictures()).toEqual(NAMES);
    expect(drawn.map(({ job }) => [job.id, job.theme, job.samples.reads])).toEqual([
      ["tokyo-clock", "dark", MADE_UP.reads],
      ["tokyo-clock", "light", MADE_UP.reads],
    ]);
  });

  it("draws nothing from the panel the person uses", async () => {
    const live = panelIn(join(root, "live", "tokyo-clock"));
    const { result, drawn } = await preview(MADE_UP, blank, live);
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("copy its folder") });
    expect(drawn).toEqual([]);
    expect(pictures(live)).toEqual([]);
  });

  it.each([
    [
      "a project of the person's",
      { store: { note: "Bluebird ledger is late" } },
      "Bluebird ledger",
    ],
    [
      "a project's name on a line of its own",
      { store: { note: "Late:\nBluebird ledger" } },
      "Bluebird ledger",
    ],
    [
      "a project's name as a key",
      { store: { counts: { "Bluebird ledger": 2 } } },
      "Bluebird ledger",
    ],
    [
      "a Windows home folder",
      { store: { from: "C:\\Users\\mira\\notes.txt" } },
      "home-folder path",
    ],
    [
      "a project's name in a read's arguments",
      { reads: [{ read: "tasks.board", args: { project: "Bluebird ledger" }, answer: 1 }] },
      "Bluebird ledger",
    ],
    [
      "a project's name in a call's input",
      {
        integrations: [
          { name: "Linear", action: "list_issues", input: { team: "Bluebird ledger" }, answer: 1 },
        ],
      },
      "Bluebird ledger",
    ],
    [
      "a connection's name in an answer",
      {
        integrations: [{ name: "Linear", action: "list_issues", answer: { text: "From Linear" } }],
      },
      "Linear",
    ],
    ["a real email address", { store: { from: "mira@northwind.io" } }, "mira@northwind.io"],
    ["a key", { store: { token: `ghp_${"a1B2c3D4e5F6".repeat(3)}` } }, "a key"],
    [
      "a read the panel does not declare",
      { reads: [{ read: "usage.today", answer: 1 }] },
      "usage.today",
    ],
    [
      "an integration it does not use",
      { integrations: [{ name: "Slack", action: "search", answer: {} }] },
      "search of Slack",
    ],
    ["a read with no answer", { reads: [{ read: "tasks.board" }] }, "reads[0].answer is required"],
  ])("refuses samples holding %s, and draws nothing", async (_what, samples, named) => {
    const { result, drawn } = await preview(samples);
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining(named) });
    expect(drawn).toEqual([]);
    expect(pictures()).toEqual([]);
  });

  it("takes held names that are the format's own words or the manifest's", async () => {
    const { result } = await preview({
      ...MADE_UP,
      store: { note: "Water the plants" },
      integrations: [{ name: "Linear", action: "list_issues", answer: { text: "[]" } }],
    });
    expect(result.ok).toBe(true);
  });

  it("takes made-up people at example.com and the login the share goes under", async () => {
    const { result } = await preview({
      store: { from: "mira@example.com", by: "ana-r" },
      integrations: [{ name: "linear", action: "list_issues", answer: { text: "[]" } }],
    });
    expect(result.ok).toBe(true);
  });

  it("saves neither when one theme stops, and names what the samples left out", async () => {
    const { result } = await preview(MADE_UP, async (ask) =>
      ask.job.theme === "dark"
        ? blank(ask)
        : { stopped: "the panel stopped: no rows", unanswered: ["read tasks.board {}"] },
    );
    expect(result).toEqual({
      ok: false,
      reason: "in the light theme, the panel stopped: no rows",
      unanswered: ["read tasks.board {}"],
    });
    expect(pictures()).toEqual([]);
  });
});
