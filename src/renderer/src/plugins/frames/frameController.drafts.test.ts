import type { FrameAnswers, HostMessage } from "@shared/plugins/bridge";
import { expect, it, vi } from "vitest";
import { ReadExecutor } from "../reads/executor";
import { FrameController } from "./frameController";

const LAYOUT = { name: "layout", values: ["list"], labels: ["List"], changed: true };
const READING: FrameAnswers = { answered: 1, of: 1, changed: 1, picked: 1, answers: [LAYOUT] };

/** One card body whose form the window watches, with what the window hears of it and what it posts. */
function formBody() {
  const posted: HostMessage[] = [];
  const onAnswers = vi.fn();
  const controller = new FrameController(
    {
      pluginId: "host",
      reads: [],
      actions: [],
      onAction: vi.fn(),
      form: { fill: () => [], onAnswers },
    },
    "dark",
    {
      executor: new ReadExecutor({
        read: async (name: string) => ({ name }),
        onEvent: () => () => {},
        onPush: () => () => {},
      }),
      fetch: vi.fn(),
    },
    { post: (message) => posted.push(message) },
  );
  return { controller, posted, onAnswers };
}

// INF-21585: "a page prepared off screen shows the newest draft once it
// comes forward", so the page is handed each change as it waits, and the
// window keeps the change itself until the page has read its form.
it("says another window's change was taken only once the document shown has read its form", () => {
  const { controller, posted } = formBody();
  const newer = [{ name: "layout", values: ["grid"], changed: true }];
  expect(controller.fill(newer)).toBe(false);
  for (const document of ["prepared", "revised"]) {
    controller.receive({ fm: 2, type: "ready", document });
    expect(controller.fill(newer)).toBe(false);
    expect(posted.at(-1)).toEqual({ fm: 2, type: "fill", answers: newer });
    controller.receive({ fm: 2, type: "answers", document, ...READING });
    expect(controller.fill(newer)).toBe(true);
  }
  controller.dispose();
});

it("hands on which preview settings the page set itself, which the window never sends (INF-21585)", () => {
  const { controller, onAnswers } = formBody();
  controller.receive({ fm: 2, type: "ready" });
  const opened = { ...READING, pageSet: ["layout"] };
  controller.receive({ fm: 2, type: "answers", ...opened });
  expect(onAnswers).toHaveBeenCalledExactlyOnceWith(opened);
  controller.dispose();
});
