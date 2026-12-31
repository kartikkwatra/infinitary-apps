import type { PanelProject, PanelProps, PanelTaskBoard } from "@infinitary/contracts";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import TasksPanel from "../../src/panels/now/panel";
import panelCss from "../../src/panels/now/panel.css?raw";
import { GROUP_ASK } from "../../src/panels/now/words";
import { panelStylesheet } from "../../src/renderer/src/plugins/frames/frameStylesheet";

// The panel's build reads its stylesheet as text (src/panels/stylesheet.d.ts);
// this page lays it out from the same file, read as text below.
vi.mock("../../src/panels/now/panel.css", () => ({ default: "" }));

/**
 * INF-24080: the Tasks panel makes room for its open Group tasks menu, so a
 * short list never cuts it, keeps that room as the menu grows a line, and
 * gives it back once the menu is gone. The panel's page is as tall as its
 * list, so whatever stands past the list's end is cut off.
 */

const project = (id: string, key: string, tags: PanelProject["tags"]): PanelProject =>
  ({
    id,
    key,
    name: key.toLowerCase(),
    repo: { name: key.toLowerCase() },
    archived: false,
    tags,
    counts: { needsYou: 0, waitingOnYou: 0, open: 0, active: 0, doneRecent: 0 },
  }) as unknown as PanelProject;

const CLEANUP = {
  id: "tag-1",
  name: "cleanup",
  description: "Work that tidies the code",
  revision: 1,
  tasks: 1,
};

const BOARD: PanelTaskBoard = {
  seq: 1,
  at: 1,
  projects: [project("p1", "INF", [CLEANUP]), project("p2", "WEB", [])],
  tasks: [],
};

let mounted: { host: HTMLElement; root: Root; style: HTMLElement } | null = null;

afterEach(() => {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted?.style.remove();
  mounted = null;
});

function mount() {
  const style = document.createElement("style");
  style.textContent = `${panelStylesheet()}\n${panelCss}`;
  document.head.append(style);
  const host = document.createElement("div");
  host.style.width = "300px";
  document.body.append(host);
  const root = createRoot(host);
  mounted = { host, root, style };
  const asked = new Set<(button: string, via: "click" | "command") => void>();
  const fixed = {
    reads: {
      subscribe: (name: string, _input: unknown, hear: (value: unknown) => void) => {
        if (name === "tasks.board") hear(BOARD);
        return () => {};
      },
    },
    store: { get: async () => undefined, set: async () => {}, subscribe: () => () => {} },
    point: { peekTask: async () => {}, openTask: async () => {}, focusProject: async () => {} },
    asks: {
      onFocus: () => () => {},
      subscribe: (hear: (button: string, via: "click" | "command") => void) => {
        asked.add(hear);
        return () => asked.delete(hear);
      },
    },
  };
  return {
    focusOn: (focusedProjectId: string) =>
      flushSync(() =>
        root.render(
          <TasksPanel
            {...(fixed as unknown as PanelProps)}
            view={{ openTaskIds: [], shownTaskId: null, litTaskId: null, focusedProjectId }}
          />,
        ),
      ),
    openMenu: () =>
      flushSync(() => {
        for (const hear of asked) hear(GROUP_ASK, "command");
      }),
  };
}

const list = () => document.querySelector<HTMLElement>("[data-now]") as HTMLElement;
const menu = () => document.querySelector<HTMLElement>('[role="menu"]');
const bottom = (element: HTMLElement | null) => element?.getBoundingClientRect().bottom ?? 0;

test("a short Tasks list makes room for its open menu, and for a line the menu gains", async () => {
  const panel = mount();
  panel.focusOn("p1");
  const short = bottom(list());

  panel.openMenu();
  // The menu grows from its corner as it opens; its room is read against its full size.
  for (const growth of menu()?.getAnimations() ?? []) growth.finish();
  const opened = bottom(menu());
  expect(opened).toBeGreaterThan(short);
  expect(bottom(list())).toBeGreaterThanOrEqual(opened);

  // The project now focused has no tags, so By tag says why it cannot be picked.
  panel.focusOn("p2");
  expect(bottom(menu())).toBeGreaterThan(opened);
  await expect.poll(() => bottom(list()) - bottom(menu())).toBeGreaterThanOrEqual(0);

  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await expect.poll(menu).toBeNull();
  expect(bottom(list())).toBe(short);
});
