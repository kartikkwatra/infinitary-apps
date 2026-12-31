import { join } from "node:path";
import { expect, type Locator, test } from "@playwright/test";
import { VoiceStandIn } from "../../src/core/call/voiceStandIn";
import * as m from "../../src/shared/i18n/messages.generated";
import { OPENAI_CONNECTION_KEY, seedOpenAiConnection } from "../helpers/openAiConnection";
import { scratchDir } from "../helpers/scratchDirs";
import { seedAccountRegistry } from "./accountFixtures";
import { customApiForm } from "./customApi";
import type { LaunchedApp } from "./launch";
import { resizeWindow } from "./layout";
import { heroShot, regionShot, themed } from "./pictures";
import { launchSecrets } from "./secretsHarness";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

/**
 * From the ask to "start the key-only setup": a person could not set up
 * GPT-Live, whose step opened a form asking for a chat model. In Settings, by
 * keyboard alone, Add an OpenAI key asks for the key and nothing else, says
 * so when OpenAI refuses it, and with a good one lists both of OpenAI's
 * voices, whose pick passes its approval and test call on that key.
 *
 * OpenAI is a stand-in at a local address that takes one made-up key
 * (docs/live-voice.md, "Stand-ins"), so this never shows what a real voice
 * says; Secrets keeps the key under disposable custody.
 */

const KEY = "sk-made-up-voice-key";

let launched: LaunchedApp | undefined;
let openAi: VoiceStandIn | undefined;
test.afterEach(async () => {
  await launched?.close();
  launched = undefined;
  await openAi?.stop();
  openAi = undefined;
});

async function press(control: Locator): Promise<void> {
  await focusOn(control);
  await pressKey(control, "Enter");
}

/** Pictures for the change's review, both themes, which CI keeps with the run. */
async function shots({ app, page }: LaunchedApp, name: string, region: Locator): Promise<void> {
  for (const theme of ["light", "dark"] as const) {
    await themed(app, page, theme);
    await regionShot(region, test.info().outputPath(`evidence/${name}-${theme}.png`));
  }
  await themed(app, page);
}

/** Settings at Intelligence, with Live voice's list and OpenAI's row in it. */
async function openLiveVoice({ app, page }: LaunchedApp) {
  await pressWindowKey(app, ",", ["meta"]);
  await press(page.locator('[role="tab"][id$="-tab-subscriptions"]'));
  const group = page.locator('[data-slot-group="live-voice"]');
  return { group, row: group.locator('[data-live-voice-source="openai"]') };
}

/** Picks one of OpenAI's ready voices through its approval screen and test call. */
async function pick({ page }: LaunchedApp, row: Locator, model: string): Promise<void> {
  const choice = choiceOf(row, model);
  await press(choice);
  const approval = page.getByRole("dialog", { name: m.settingsLiveVoiceTurnOnTitle({ model }) });
  await press(approval.getByRole("button", { name: m.settingsLiveVoiceTurnOn(), exact: true }));
  await expect(choice).toHaveAttribute("aria-checked", "true");
}

const choiceOf = (row: Locator, model: string) =>
  row.getByRole("radio", {
    name: m.settingsLiveVoiceLine({ model, provider: "OpenAI" }),
    exact: true,
  });

test("an OpenAI key alone sets up GPT-Live, picked through its approval and test call", async () => {
  test.setTimeout(180_000);
  openAi = new VoiceStandIn();
  openAi.takesKey = KEY;
  await openAi.start();
  launched = await launchSecrets({ env: { INFINITARY_LIVE_VOICE_OPENAI_URL: openAi.openAi } });
  const home = launched;
  const { app, page } = home;
  await resizeWindow(app, page, { width: 1280, height: 1000 });

  const { group, row } = await openLiveVoice(home);
  const step = row.locator('[data-live-voice-unlock="openai"]');
  const dialog = page.getByRole("dialog", {
    name: m.settingsLiveVoiceOpenaiKeyTitle(),
    exact: true,
  });
  const keep = async (key: string) => {
    await press(step);
    const field = dialog.getByLabel(m.settingsLiveVoiceOpenaiKeyLabel(), { exact: true });
    await expect(field).toBeFocused();
    await field.fill(key);
    await press(dialog.getByRole("button", { name: m.settingsLiveVoiceKeySave(), exact: true }));
    await expect(dialog).toBeHidden();
  };

  await test.step("the step asks for the key alone", async () => {
    await expect(step).toHaveText(m.settingsLiveVoiceUnlockOpenai());
    await shots(home, "group-locked-after", group);
    await shots(home, "row-after", row);
    await press(step);
    await expect(dialog.locator("input, select, textarea")).toHaveCount(1);
    await shots(home, "dialog-after", dialog);
    await pressKey(dialog.locator("input"), "Escape");
    await expect(dialog).toBeHidden();
  });

  await test.step("a key OpenAI refuses says so and can be replaced", async () => {
    await keep("sk-made-up-wrong-key");
    await expect(row).toContainText(m.settingsLiveVoiceOpenaiKeyRejected());
    await expect(step).toHaveText(m.settingsLiveVoiceReplaceOpenaiKey());
    await expect(row.getByRole("radio")).toHaveCount(0);
    await shots(home, "row-refused-after", row);
  });

  await test.step("a good key offers both voices with no chat model added", async () => {
    await keep(KEY);
    await expect(choiceOf(row, "GPT-Live 1.2")).toBeVisible();
    await expect(choiceOf(row, "GPT-Realtime-2.1")).toBeVisible();
    await shots(home, "group-after", group);
  });

  await test.step("a pick goes through its approval and one test call on that key", async () => {
    await pick(home, row, "GPT-Live 1.2");
    expect(openAi?.urls).toEqual(["/v1/live/sessions"]);
    expect(openAi?.headers.map((headers) => headers.authorization)).toEqual([`Bearer ${KEY}`]);
    await shots(home, "row-picked-after", row);
    await heroShot(app, page, {
      region: group,
      name: "openai-key-for-live-voice",
      dir: test.info().outputPath("evidence"),
      ready: () => group.scrollIntoViewIfNeeded(),
    });
  });

  await test.step("the custom API form says where a live voice typed as a model belongs", async () => {
    await press(page.locator('[data-connect-chips="foot"] [data-connect-custom-api]'));
    const { form, row: modelRow } = customApiForm(page);
    await press(form.getByRole("button", { name: m.accountsCustomApiAddByHand(), exact: true }));
    await form.getByLabel(m.accountsCustomApiModelId(), { exact: true }).fill("gpt-live-1.2");
    await expect(modelRow("gpt-live-1.2")).toContainText(
      m.accountsCustomApiLiveVoice({ model: "gpt-live-1.2" }),
    );
    await shots(home, "form-model-after", modelRow("gpt-live-1.2"));
  });
});

// "OpenAI connections already saved keep unlocking the voices", and the review of this change: a call on a kept key
// OpenAI stopped taking failed each time beside a working connection, and nothing on the ready row said why.
test("a call moves to the saved connection when OpenAI stops taking the key, and the row says so", async () => {
  test.setTimeout(180_000);
  openAi = new VoiceStandIn();
  openAi.takesKey = KEY;
  await openAi.start();
  const userDataDir = scratchDir("infinitary-live-voice-openai-key-");
  const { providerId } = seedOpenAiConnection(join(userDataDir, "accounts"), "acct-openai");
  seedAccountRegistry(userDataDir, [
    {
      id: "acct-openai",
      providerId,
      kind: "api_key",
      label: "OpenAI",
      enabled: true,
      createdAt: Date.parse("2026-08-01T00:00:00Z"),
    },
  ]);
  launched = await launchSecrets({
    userDataDir,
    env: { INFINITARY_LIVE_VOICE_OPENAI_URL: openAi.openAi },
  });
  const home = launched;
  const { app, page } = home;
  await resizeWindow(app, page, { width: 1280, height: 1000 });
  // The connection already unlocks the row, whose dialog is then not offered, so the key is kept by the dialog's own call.
  await page.evaluate((key) => window.infinitary.models.setLiveVoiceOpenAiKey(key), KEY);
  const signIns = () => openAi?.headers.map((headers) => headers.authorization);

  const { row } = await openLiveVoice(home);
  await pick(home, row, "GPT-Live 1.2");
  expect(signIns()).toEqual([`Bearer ${KEY}`]);
  await expect(row).not.toContainText(m.settingsLiveVoiceOpenaiKeyStoodIn());

  openAi.takesKey = OPENAI_CONNECTION_KEY;
  await pressKey(page.locator("body"), "Escape");
  await pressWindowKey(app, "C", ["meta", "alt"]);
  await expect.poll(signIns).toEqual([`Bearer ${KEY}`, `Bearer ${OPENAI_CONNECTION_KEY}`]);
  await pressWindowKey(app, "C", ["meta", "alt"]);
  await expect.poll(() => openAi?.closes).toBe(2);

  await openLiveVoice(home);
  await expect(row).toContainText(m.settingsLiveVoiceOpenaiKeyStoodIn());
  await expect(choiceOf(row, "GPT-Live 1.2")).toHaveAttribute("aria-checked", "true");
  await shots(home, "row-stood-in-after", row);
});
