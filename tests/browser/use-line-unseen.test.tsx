import type { ComputerResourcesView } from "@shared/resources";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { followPresence } from "../../src/renderer/src/ambient/presence";
import { TaskResourceUse } from "../../src/renderer/src/design/core/TaskResourceUse";
import { fakeBridge } from "./bridge";

/**
 * A task record's Use line asks for readings only while its window can be
 * seen (docs/helper/readings-rest-unseen.md). INF-21859's approved plan,
 * part use-covered: "Stop renewing while document.hidden is true and ask at
 * once when the page is visible again", with a locked screen among its checks.
 */

const RENEW_MS = 5_000;

/** Chromium's report of a window nobody can see, as a minimized or covered window's page reads it. */
function pageHidden(hidden: boolean): void {
  if (hidden) Object.defineProperty(document, "hidden", { value: true, configurable: true });
  else Reflect.deleteProperty(document, "hidden");
  document.dispatchEvent(new Event("visibilitychange"));
}

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, "hidden");
});

test("the Use line asks for nothing while the page is hidden or nobody is present, and at once when seen again", async () => {
  vi.useFakeTimers();
  const none: ComputerResourcesView = { computers: [] };
  const bridge = fakeBridge({
    "inf:computers:resources": none,
    "inf:window:presence": { away: false, watched: true },
  });
  window.infinitary = bridge.api;
  followPresence();
  const host = document.body.appendChild(document.createElement("dl"));
  const root = createRoot(host);
  const asks = () => bridge.requests("inf:computers:resources").length;
  try {
    pageHidden(true);
    // Drawn at once: React's own scheduler waits on a timer this test holds.
    flushSync(() => root.render(createElement(TaskResourceUse, { taskId: "harbour-meter" })));
    expect(host.querySelector("[data-task-resource-use]"), "the line is drawn").not.toBeNull();
    await vi.advanceTimersByTimeAsync(RENEW_MS * 3);
    expect(asks(), "a record opened in a hidden window").toBe(0);

    pageHidden(false);
    expect(asks(), "the moment it is first seen").toBe(1);
    await vi.advanceTimersByTimeAsync(RENEW_MS * 2);
    expect(asks(), "two renewals while seen").toBe(3);

    pageHidden(true);
    await vi.advanceTimersByTimeAsync(RENEW_MS * 12);
    expect(asks(), "a hidden minute").toBe(3);
    pageHidden(false);
    expect(asks(), "the moment it shows again").toBe(4);

    bridge.push("inf:window:presence", { away: true, watched: true });
    await vi.advanceTimersByTimeAsync(RENEW_MS * 12);
    expect(asks(), "a minute on a locked screen").toBe(4);
    bridge.push("inf:window:presence", { away: false, watched: true });
    expect(asks(), "the moment it is unlocked").toBe(5);
  } finally {
    root.unmount();
    host.remove();
  }
  await vi.advanceTimersByTimeAsync(RENEW_MS * 2);
  expect(asks(), "after the record closes").toBe(5);
});
