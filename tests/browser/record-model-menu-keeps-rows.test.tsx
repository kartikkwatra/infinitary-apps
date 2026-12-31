import type { SwitchOptions } from "@shared/modelSwitch";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { RecordModelValue } from "../../src/renderer/src/cards/RecordModelMenu";
import { fakeBridge } from "./bridge";
import { drawnAgain, slowReads } from "./slowReads";

/**
 * The record's model menu (docs/task-record.md, "The model menu") loses its
 * rows at each opening no more than a card's button menus do
 * (./menu-keeps-rows.test.tsx, the captain's words there). Its check says
 * what the task runs on, so rows read before a switch never stand after it.
 * The journey `tests/e2e/model-menu.spec.ts` owns the menu in the real app.
 */

const OPUS = "anthropic/claude-opus-5-6";
const OPTIONS: SwitchOptions = {
  ok: true,
  running: OPUS,
  chosen: { level: "high" },
  levels: [
    {
      level: "high",
      auto: { key: OPUS, name: "Opus 5.6" },
      models: [{ key: OPUS, name: "Opus 5.6", provider: "Claude" }],
    },
  ],
};

const rows = () =>
  [...document.querySelectorAll("[data-menu-item]")].map((row) =>
    row.getAttribute("data-menu-item"),
  );
const trigger = () => document.querySelector("[data-record-model-menu]") as HTMLElement;

async function open() {
  await userEvent.click(trigger());
  await expect.poll(() => rows().length).toBeGreaterThan(0);
  return rows();
}

async function close() {
  await userEvent.keyboard("{Escape}");
  await expect.poll(rows).toEqual([]);
}

test("the record's model menu opens again with its rows until the task's model changes", async () => {
  const bridge = fakeBridge();
  Object.defineProperty(window, "infinitary", { value: bridge.api, configurable: true });
  const options = slowReads(bridge, "inf:task:switch-options");
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  const root = createRoot(host);
  const draw = (model: string) =>
    root.render(
      <RecordModelValue
        taskId="task-1"
        model={model}
        tier="high"
        modelSwitch={undefined}
        switchable
      />,
    );
  draw("Opus 5.6");
  await expect.poll(trigger).not.toBeNull();

  expect(await open()).toEqual(["reading"]);
  options.answer(OPTIONS);
  await expect.poll(rows).toEqual(["level:high"]);
  await close();

  expect(await open()).toEqual(["level:high"]);
  options.fail("The connection went.");
  await drawnAgain();
  expect(rows()).toEqual(["level:high"]);
  await close();

  draw("GPT-5.6");
  await expect.poll(() => trigger().textContent).toContain("GPT-5.6");
  expect(await open()).toEqual(["reading"]);
  root.unmount();
});
