import type { PanelProps } from "@infinitary/contracts";
import type { TaskBoard, TaskDetail } from "@shared/tasks";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import boardCss from "../../src/panels/now/board.css?raw";
import TaskBoardCard from "../../src/panels/now/cards/board";
import { panelStylesheet } from "../../src/renderer/src/plugins/frames/frameStylesheet";

let mounted: { host: HTMLElement; style: HTMLStyleElement; root: Root } | null = null;

export function unmountBoard(): void {
  mounted?.root.unmount();
  mounted?.host.remove();
  mounted?.style.remove();
  mounted = null;
}

/**
 * The Tasks panel's board card in one page with its own stylesheet, drawing a
 * board, and a task's detail, that a real core read from a seeded home. The
 * test file mocks board.css away, since only it can.
 */
export function mountBoard(
  board: TaskBoard,
  options: { height?: number; detailOf?: (id: string) => TaskDetail } = {},
): HTMLElement {
  const style = document.createElement("style");
  style.textContent = `${panelStylesheet()}\n${boardCss}`;
  document.head.append(style);
  const host = document.createElement("div");
  host.style.width = "760px";
  if (options.height) host.style.height = `${options.height}px`;
  document.body.append(host);
  const root = createRoot(host);
  mounted = { host, style, root };
  const props = {
    reads: {
      // `subscribe(name, listener)` or `subscribe(name, args, listener)`.
      subscribe: (name: string, ...rest: unknown[]) => {
        const listener = rest.find((each) => typeof each === "function") as (v: unknown) => void;
        // The app answers a subscription on its own turn, after the view mounts.
        if (name === "tasks.board") queueMicrotask(() => listener(board));
        const { detailOf } = options;
        if (name === "tasks.detail" && detailOf)
          queueMicrotask(() => listener(detailOf((rest[0] as { id: string }).id)));
        return () => {};
      },
    },
    point: {
      aim: async () => {},
      peekTask: () => {},
      openTask: async () => true,
      showCard: async () => true,
      focusProject: async () => true,
    },
    tasks: { run: async () => ({ ok: true }) },
    view: { focusedProjectId: null, openTaskIds: [], shownTaskId: null },
    keys: {},
  } as unknown as PanelProps;
  flushSync(() => root.render(<TaskBoardCard {...props} />));
  return host;
}
