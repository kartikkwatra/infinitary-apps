import type { CustomApiView } from "@shared/customApi";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { CustomApiForm } from "../../src/renderer/src/accounts/CustomApiForm";
import { useShellStore } from "../../src/renderer/src/app/store";
import { fakeBridge } from "./bridge";
import { shown } from "./devicesTab";

/**
 * A person trying to set up GPT-Live typed gpt-live-1.2 as a model of a custom
 * API connection, which asked for its sizes and never saved, and nothing said
 * where a live voice belongs (docs/live-voice/openai-key.md).
 */

const OPENAI: CustomApiView = {
  accountId: "openai",
  label: "OpenAI",
  baseUrl: "https://api.openai.com/v1",
  mode: "public",
  protocol: "openai-responses",
  keyPresent: true,
  noKey: false,
  headers: [],
  enabled: true,
  allowStorageDefault: false,
  certificates: [],
  models: [
    {
      id: "gpt-6-luna",
      context: 200_000,
      output: 32_000,
      checked: true,
      reasonsOnItsOwn: false,
      state: "checked",
    },
  ],
};

let mount: HTMLDivElement;
let root: Root;

beforeEach(() => {
  const bridge = fakeBridge({ "inf:accounts:custom:profiles": [] });
  Object.defineProperty(window, "infinitary", { configurable: true, value: bridge.api });
  mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
});
afterEach(() => {
  root.unmount();
  mount.remove();
});

const note = () => mount.querySelector("[data-custom-live-voice]")?.textContent;
async function typedAsModel(...ids: string[]): Promise<(string | undefined)[]> {
  root.render(<CustomApiForm original={OPENAI} onClose={() => {}} />);
  await shown(".fm-custom-body");
  const said: (string | undefined)[] = [];
  let shownId = "gpt-6-luna";
  for (const id of ids) {
    const field = [...mount.querySelectorAll("input")].find((input) => input.value === shownId);
    await userEvent.fill(field as HTMLInputElement, id);
    await shown(`[data-custom-model-row="${id}"]`);
    said.push(note());
    shownId = id;
  }
  return said;
}

test("a live voice typed as a model says it belongs in Live voice, and a chat model does not", async () => {
  useShellStore.setState({ callsShown: true });
  expect(
    await typedAsModel("gpt-live-1.2", "gpt-6-luna-mini", "openai/gpt-realtime-2.1", "gpt-livery"),
  ).toEqual([
    "gpt-live-1.2 is a live voice for calls, not a chat model. Set it up in Settings → Intelligence → Models → Live voice.",
    undefined,
    "openai/gpt-realtime-2.1 is a live voice for calls, not a chat model. Set it up in Settings → Intelligence → Models → Live voice.",
    undefined,
  ]);
});

// The review of this change: the hint drew under every other field of the row, "far from the ID it is about".
test("the hint draws right under the model's ID, before the row's other fields", async () => {
  useShellStore.setState({ callsShown: true });
  await typedAsModel("gpt-live-1.2");
  const row = await shown('[data-custom-model-row="gpt-live-1.2"]');
  const box = (selector: string) => row.querySelector(selector)?.getBoundingClientRect();
  const hint = box("[data-custom-live-voice]");
  expect(hint?.top).toBeGreaterThanOrEqual(box("input")?.bottom ?? Number.POSITIVE_INFINITY);
  expect(hint?.bottom).toBeLessThanOrEqual(box("select")?.top ?? 0);
});

test("a build without calls, which has no Live voice, sends nobody there", async () => {
  useShellStore.setState({ callsShown: false });
  expect(await typedAsModel("gpt-live-1.2")).toEqual([undefined]);
});
