import type { PanelBatchRepo, PanelProps } from "@infinitary/contracts";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import BatchesDetails from "../../resources/runbooks/batches/panel/cards/details";
import panelCss from "../../resources/runbooks/batches/panel/panel.css?raw";
import { CARD_DRAG_MIN, CARD_SIZES } from "../../src/renderer/src/cards/cardGeometry";
import { panelStylesheet } from "../../src/renderer/src/plugins/frames/frameStylesheet";

// The panel's build reads its stylesheet as text (src/panels/stylesheet.d.ts);
// this page lays it out from the same file, read as text below.
vi.mock("../../resources/runbooks/batches/panel/panel.css", () => ({ default: "" }));

/**
 * The captain's ask "this list in the batches panel is super hard to read. can we properly design
 * this view?" (INF-16061), about the details card's changes waiting: each row said its state and
 * when it joins in one long sentence, repeated down the list. Each change's state, with its dot,
 * and when it joins a batch now stand in their own columns, under their headings, and a long title
 * wraps inside the card instead of pushing those columns out of it, down to the narrowest a card
 * is dragged, since a card's frame never scrolls sideways.
 *
 * Layer: the card component in a page with the panel's stylesheet, at the wide card's width and
 * the narrowest drag, with `batches.list` as a stand-in; the journey `tests/e2e/batch-panel-controls.spec.ts` reads the rows through
 * the real app.
 */

const at = new Date();
at.setHours(1, 3, 0, 0);

type Line = PanelBatchRepo["line"][number];
const change = (n: number, key: string, title: string, more: Partial<Line>): Line => ({
  taskId: `t-${n}`,
  key,
  title,
  at: n,
  afterKey: null,
  fix: false,
  ...more,
});

const repo: PanelBatchRepo = {
  repoId: "repo-1",
  name: "infinitary",
  projectId: null,
  place: "GitHub",
  gap: 180,
  nextBatchAt: at.getTime(),
  paused: null,
  line: [
    change(1, "INF-15566", "feat(cards): put aside and bring forward from every surface", {
      practice: "fits",
      afterKey: "INF-15565",
    }),
    change(
      2,
      "INF-15971",
      "Files command refuses the sign-ins and keys in a kept copy of the record",
      {
        practice: "waiting-repair",
        practiceAheadKey: "INF-15896",
      },
    ),
    change(3, "INF-15896", "fix(files): refuse the kept browser profiles in the app data folder", {
      practice: "rebuilding",
    }),
    change(
      4,
      "INF-16005",
      "fix(settings): keep the live voice check line after Settings opens again",
      {},
    ),
    change(5, "INF-15548", "test(call): score spoken card asks in the call replay", {
      practiceWaitsKey: "INF-15546",
      afterKey: "INF-15546",
    }),
    change(
      6,
      "INF-15617",
      "feat(forge): seal code-host sign-ins for the computer a first mate moves away from",
      {
        practice: "fits",
      },
    ),
  ],
  open: null,
  leftOut: [
    {
      taskId: "t-left",
      key: "INF-15902",
      title: "fix(voice): keep the call's words when the microphone changes",
      reason: "its checks failed in batch #1795",
      aheadKey: null,
      review: null,
      rejoins: false,
      alone: false,
    },
  ],
  finished: [],
};

let mounted: { host: HTMLElement; root: Root; style: HTMLStyleElement } | null = null;

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted?.style.remove();
  mounted = null;
});

function draw(width: number): HTMLElement {
  const style = document.createElement("style");
  style.textContent = `${panelStylesheet(true)}\n${panelCss}`;
  document.head.append(style);
  const host = document.createElement("div");
  host.style.inlineSize = `${width}px`;
  document.body.append(host);
  const root = createRoot(host);
  mounted = { host, root, style };
  let send: ((value: { repos: PanelBatchRepo[] }) => void) | null = null;
  const props = {
    id: "batches",
    reads: {
      subscribe: (name: string, ...rest: unknown[]) => {
        const listener = rest.find((each) => typeof each === "function");
        if (name === "batches.list") send = listener as typeof send;
        return () => {};
      },
    },
    point: {
      openTask: async () => true,
      showCard: async () => true,
      openSettings: async () => true,
    },
    view: { focusedProjectId: null, openTaskIds: [], shownTaskId: null },
  } as unknown as PanelProps;
  flushSync(() => root.render(<BatchesDetails {...props} />));
  flushSync(() => send?.({ repos: [repo] }));
  return host;
}

const left = (element: Element | null | undefined) => element?.getBoundingClientRect().left;
/** A cell's words with every space as one: a time's space before AM is narrow in newer ICU builds. */
const words = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/gu, " ");

test("each waiting change's state and when it joins stand under their own headings, inside the card", () => {
  const host = draw(CARD_SIZES.wide);
  const table = host.querySelector<HTMLTableElement>("[data-batches-details-line] table");
  const heads = [...(table?.tHead?.rows[0]?.cells ?? [])];
  expect(heads.map((head) => head.textContent)).toEqual(["Change", "State", "Joins"]);
  const rows = [...(table?.tBodies[0]?.rows ?? [])];
  expect(
    rows.map((row) => [
      row.cells[0]?.textContent,
      row.cells[2]?.querySelector<HTMLElement>("[data-tone]")?.dataset.tone,
      row.cells[2]?.textContent,
      words(row.cells[3]),
    ]),
  ).toEqual([
    ["INF-15566", "ok", "Fits", "Right behind INF-15565"],
    ["INF-15971", "idle", "Waits for INF-15896’s repair", "1:03 AM"],
    ["INF-15896", "busy", "Rebuilding", "1:03 AM"],
    ["INF-16005", "ring", "Not checked yet", "1:03 AM"],
    ["INF-15548", "idle", "Waits for INF-15546", "Once checked"],
    ["INF-15617", "ok", "Fits", "1:03 AM"],
  ]);
  const [, state, joins] = heads;
  for (const row of rows) {
    expect(left(row.cells[2]?.firstElementChild)).toBe(left(state));
    expect(left(row.cells[3])).toBe(left(joins));
  }
  expect(table?.getBoundingClientRect().right).toBeLessThanOrEqual(
    host.getBoundingClientRect().right,
  );
});

test("at the narrowest a card is dragged, no column of the changes waiting or left out leaves the card", () => {
  const host = draw(CARD_DRAG_MIN);
  const tables = [...host.querySelectorAll("table")];
  expect(tables).toHaveLength(2);
  for (const table of tables)
    expect(table.getBoundingClientRect().right).toBeLessThanOrEqual(
      host.getBoundingClientRect().right,
    );
});
