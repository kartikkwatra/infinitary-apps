import * as m from "@shared/i18n/messages.generated";
import type { LiveVoiceView } from "@shared/liveVoice";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { useShellStore } from "../../src/renderer/src/app/store";
import { LiveVoiceGroup } from "../../src/renderer/src/settings/LiveVoiceGroup";
import { fakeBridge } from "./bridge";
import { shown } from "./devicesTab";
import { freshHome } from "./freshHome";

/**
 * The captain, on the desktop call: "let's gate this to alpha builds for
 * now". A stable build shows no Live voice group; with a Gemini key kept on
 * an alpha it shows one that can only remove the key, since Secrets names
 * this row as the place to do it (docs/live-voice.md, "Where calls are
 * offered").
 */

const REMOVED: LiveVoiceView = {
  pick: null,
  state: "none",
  models: [],
  geminiKey: "none",
  approvals: { gemini: 1 },
  approvalVersion: 1,
};
const KEPT: LiveVoiceView = {
  ...REMOVED,
  pick: { source: "gemini", model: "gemini-3.8-live" },
  state: "ready",
  models: [{ source: "gemini", model: "gemini-3.8-live", name: "Gemini 3.8 Live" }],
  geminiKey: "kept",
};

test("a build without calls offers only Remove for a Gemini key kept on an alpha, then no group", async () => {
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:settings:live-voice", KEPT);
  bridge.answer("inf:live-voice:key:remove", REMOVED);
  Object.defineProperty(window, "infinitary", { value: bridge.api, configurable: true });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  const items = () =>
    [...document.querySelectorAll<HTMLElement>("[data-menu-item]")].map((item) => item.textContent);
  try {
    useShellStore.setState({ callsShown: true });
    flushSync(() => root.render(<LiveVoiceGroup />));
    const keyMenu = '[data-live-voice-source="gemini"] [aria-haspopup="menu"]';
    (await shown(keyMenu)).click();
    await expect
      .poll(items)
      .toEqual([m.settingsLiveVoiceReplaceKey(), m.settingsLiveVoiceRemoveKey()]);

    useShellStore.setState({ callsShown: false });
    await expect.poll(() => document.querySelector("[data-live-voice-list]")).toBeNull();
    (await shown(keyMenu)).click();
    await expect.poll(items).toEqual([m.settingsLiveVoiceRemoveKey()]);
    (await shown('[data-menu-item="remove-key"]')).click();
    await expect.poll(() => document.querySelector('[data-slot-group="live-voice"]')).toBeNull();
  } finally {
    root.unmount();
    mount.remove();
  }
});

// The same way out for the OpenAI key Live voice now keeps "as Google's Gemini key dialog does".
test("a build without calls offers Remove for a kept OpenAI key too", async () => {
  const bridge = fakeBridge(freshHome());
  bridge.answer("inf:settings:live-voice", { ...REMOVED, openAiKey: "kept" });
  bridge.answer("inf:live-voice:openai-key:remove", { ...REMOVED, openAiKey: "none" });
  Object.defineProperty(window, "infinitary", { value: bridge.api, configurable: true });
  const mount = document.createElement("div");
  document.body.append(mount);
  const root = createRoot(mount);
  try {
    useShellStore.setState({ callsShown: false });
    flushSync(() => root.render(<LiveVoiceGroup />));
    (await shown('[data-live-voice-source="openai"] [aria-haspopup="menu"]')).click();
    const remove = await shown("[data-menu-item]");
    expect(remove.textContent).toBe(m.settingsLiveVoiceRemoveOpenaiKey());
    expect(document.querySelectorAll("[data-menu-item], [data-live-voice-source]")).toHaveLength(2);
    remove.click();
    await expect.poll(() => document.querySelector('[data-slot-group="live-voice"]')).toBeNull();
  } finally {
    root.unmount();
    mount.remove();
  }
});
