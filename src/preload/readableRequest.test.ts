import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createApi } from "./api";
import { readableRequest } from "./readableRequest";

// A card's Save shows its refusal in the file's row, as act and reply show theirs (INF-3757).
const channels = ["inf:cards:act", "inf:cards:reply", "inf:cards:save-file"] as const;
const FALLBACKS = {
  "inf:cards:act": /^Could not use this choice\. Please try again\.$/,
  "inf:cards:reply": /^Could not send this reply\. Please try again\.$/,
  "inf:cards:save-file": /^Could not save this file\. Please try again\.$/,
} as const;

for (const channel of channels) {
  describe(channel, () => {
    it("passes the acceptance receipt through unchanged", async () => {
      const receipt = { effect: { kind: "open", target: "settings" } };
      expect(await readableRequest(channel, async () => receipt)).toBe(receipt);
    });

    it.each(["Error", "TypeError"])(
      "keeps the refusal reason without Electron or %s syntax",
      async (name) => {
        await expect(
          readableRequest(channel, async () => {
            throw new Error(
              `Error invoking remote method '${channel}': ${name}: This card is closed.`,
            );
          }),
        ).rejects.toThrow(/^This card is closed\.$/);
      },
    );

    it("preserves an undecorated reason, including its line breaks and quoted words", async () => {
      const reason = 'Choose "Keep" instead.\nYour work has not been merged.';
      await expect(
        readableRequest(channel, async () => {
          throw new Error(reason);
        }),
      ).rejects.toThrow(reason);
    });

    it.each([
      null,
      {},
      new Error(""),
      new Error(`Error invoking remote method '${channel}': Error: `),
      new Error(`Error invoking remote method '${channel}': Error`),
      new Error(`Error invoking remote method '${channel}': TypeError`),
      new Error(`Error invoking remote method '${channel}': [object Object]`),
      new Error(`Error invoking remote method '${channel}': null`),
      new Error(`Error invoking remote method '${channel}': undefined`),
      new Error(
        `Error invoking remote method '${channel}': ZodError: [{ "message": "invalid input" }]`,
      ),
      z.string().safeParse(1).error,
      new Error("Error invoking remote method 'another-method': Error: failed"),
      new Error(
        `Error invoking remote method '${channel}': Error: No handler registered for '${channel}'`,
      ),
    ])("uses readable fallback for a failure with no usable reason (%s)", async (failure) => {
      await expect(
        readableRequest(channel, async () => {
          throw failure;
        }),
      ).rejects.toThrow(FALLBACKS[channel]);
    });
  });
}

const settingsCases = [
  ["inf:accounts:custom:review", "Could not review this server address"],
  ["inf:quota:refresh", "Could not refresh your plan's allowance"],
  ["inf:models:slots", "Could not load models"],
  ["inf:accounts:add", "Could not add this account"],
  ["inf:accounts:sign-in", "Could not sign in to this account"],
  ["inf:settings:routing:set", "Could not save routing"],
  ["inf:settings:firstmate-account:set", "Could not change Firstmate's account"],
  ["inf:settings:dictation:set", "Could not save dictation"],
  ["inf:settings:notifications:set", "Could not save notifications"],
  ["inf:presence:set", "Could not save start-at-login and dock settings"],
  ["inf:models:slots:set", "Could not save model slots"],
  ["inf:models:slots:reset", "Could not reset model slots"],
  ["inf:settings:decisions:set", "Could not save the decision model"],
  ["inf:decisions:key:set", "Could not save the decision model key"],
  ["inf:decisions:key:remove", "Could not remove the decision model key"],
  ["inf:retention:purge", "Purge did not complete"],
  ["inf:settings:firstmate-model:set", "Could not change Firstmate's model"],
  ["inf:settings:appearance:set", "Could not save this setting"],
  ["inf:settings:panels:set", "Could not change your panels"],
  ["inf:settings:sharing:set", "Could not change sharing"],
  ["inf:settings:sharing:ask", "Could not save your answer"],
  ["inf:settings:sharing:viewed", "Could not save your answer"],
  ["inf:accounts:list", "Could not read your accounts"],
  ["inf:accounts:rename", "Could not rename this account"],
  ["inf:accounts:pin", "Could not change which account crew work prefers"],
  ["inf:accounts:set-enabled", "Could not pause or resume this account"],
  ["inf:accounts:keep-going", "Could not change whether this account keeps going on credits"],
  ["inf:accounts:remove", "Could not disconnect this account"],
] as const;

for (const [channel, operation] of settingsCases) {
  describe(channel, () => {
    it("passes a successful response through unchanged", async () => {
      const result = { id: "acct_new", purgedTasks: 2 };
      expect(await readableRequest(channel, async () => result)).toBe(result);
    });

    it.each([
      "",
      `Error invoking remote method '${channel}': Error: `,
      `Error invoking remote method '${channel}': TypeError: `,
    ])("names the failed operation and preserves the useful reason (%s)", async (decoration) => {
      const reason = 'Try "Work" instead.\nThe service is unavailable.';
      await expect(
        readableRequest(channel, async () => {
          throw new Error(decoration + reason);
        }),
      ).rejects.toMatchObject({ message: `${operation}: ${reason}` });
    });

    it.each([
      undefined,
      "failed",
      {},
      new Error(""),
      new Error(`Error invoking remote method '${channel}': TypeError: `),
      new Error(`Error invoking remote method '${channel}': Error`),
      new Error(`Error invoking remote method '${channel}': TypeError`),
      new Error(`Error invoking remote method '${channel}': [object Object]`),
      new Error(`Error invoking remote method '${channel}': null`),
      new Error(`Error invoking remote method '${channel}': undefined`),
      new Error(`Error invoking remote method '${channel}': ZodError: invalid response`),
      z.string().safeParse(1).error,
      new Error("Error invoking remote method 'another-method': Error: failed"),
      new Error(`No handler registered for '${channel}'`),
    ])("falls back to the failed operation, not diagnostics (%s)", async (failure) => {
      await expect(
        readableRequest(channel, async () => {
          throw failure;
        }),
      ).rejects.toMatchObject({ message: `${operation}. Please try again.` });
    });
  });
}

// Outside report #508: Fetch from server showed Electron's wrapper around the address read's refusal.
describe("inf:accounts:custom:address", () => {
  const channel = "inf:accounts:custom:address";

  it("shows the refusal sentence alone, without Electron's wrapper", async () => {
    await expect(
      readableRequest(channel, async () => {
        throw new Error(
          `Error invoking remote method '${channel}': Error: devbox is out of reach, so nothing was sent.`,
        );
      }),
    ).rejects.toMatchObject({ message: "devbox is out of reach, so nothing was sent." });
  });

  it("falls back to Fetch's own failure words when no reason crossed", async () => {
    await expect(
      readableRequest(channel, async () => {
        throw new Error(`Error invoking remote method '${channel}': Error: `);
      }),
    ).rejects.toMatchObject({ message: "Could not reach this server." });
  });
});

// The approved plan for instant presses in Settings: a refusal puts the control back with the home's
// words beside it. Each of these is a press whose refusal Settings shows as it came.
describe("a refused Settings press says the home's own words", () => {
  const REFUSAL = "Studio is out of reach, so nothing was sent.";
  const api = createApi(
    {
      invoke: async (channel) => {
        throw new Error(`Error invoking remote method '${channel}': Error: ${REFUSAL}`);
      },
      on: () => {},
      off: () => {},
    },
    { pathForFile: () => "", pressForSound: () => {} },
  );
  const {
    app,
    automation,
    browser,
    devices,
    forges,
    integrations,
    models,
    projects,
    settings,
    update,
  } = api;
  it.each<[string, () => Promise<unknown>]>([
    ["a sign-in on another computer", () => forges.signIn("github.com", "studio")],
    ["a sign-in here", () => forges.signIn("github.com")],
    ["a website's rule", () => browser.allowAutomaticSignIn("example.com", "id", true)],
    ["a website's removal", () => browser.removeSignIn("example.com", "studio")],
    ["every website's removal", () => browser.removeAllSignIns()],
    [
      "the local model",
      () => settings.setLocalOrchestrator({ enabled: true, baseUrl: "", model: "" }),
    ],
    ["the usage connection", () => settings.removeUsageConnection()],
    ["live voice off", () => models.setLiveVoice({ pick: null })],
    ["live voice's style", () => models.setLiveVoiceStyle({ pace: "slower" })],
    ["live voice's key", () => models.removeLiveVoiceKey()],
    ["a computer's ability", () => devices.setAbility("studio", "work", true)],
    ["a computer's scheduler", () => devices.setScheduler("studio", true)],
    ["keeping a computer", () => devices.keep("studio")],
    ["a computer's work carried on", () => devices.carryOn("studio", "mini")],
    ["a computer's work fixed", () => devices.fixWork("studio")],
    ["a computer's app update", () => devices.updateApp("studio")],
    ["a computer's update later", () => devices.updateLater("studio")],
    ["a computer's restart", () => devices.restart("studio")],
    ["a computer's Tailscale", () => devices.setTailscale(true, "studio")],
    ["a computer's Tailscale sign-out", () => devices.logoutTailscale("studio")],
    ["the first mate's computer's update", () => update.home.install()],
    ["the first mate's computer's update later", () => update.home.later()],
    ["the project tag check", () => projects.tagCheck({ op: "stop", projectId: "project" })],
    ["the app's reset", () => app.reset()],
    ["a standby copy", () => devices.standby.name("studio", true)],
    ["hooks", () => settings.changeHooks({ kind: "enabled", enabled: true })],
    ["crew actions", () => settings.setCrewActions("ask")],
    ["a kept program's check", () => automation.checkKept("job")],
    ["a kept program's removal", () => automation.removeKept("job")],
    ["a kept program forgotten", () => automation.forgetKept("job")],
    ["an action's rule", () => integrations.rule("id", "action", true)],
    ["a group's rule", () => integrations.groupRule("id", "reads", true)],
    ["an allowed place", () => integrations.forgetPlace("id", "action", "scope")],
    ["an integration's removal", () => integrations.remove("id")],
    ["an integration's check", () => integrations.check("id")],
    ["an integration's key", () => integrations.secret("id", "slot", "value")],
    ["a pasted return address", () => integrations.signInReturn("id", "http://localhost/")],
    ["the inbox's link", () => integrations.linkInbox()],
    ["the sign-in page", () => integrations.openSignInPage()],
    ["a sign-in's cancel", () => integrations.cancelSignIn()],
  ])("%s", async (_press, ask) => {
    await expect(ask()).rejects.toMatchObject({ message: REFUSAL });
  });
});
