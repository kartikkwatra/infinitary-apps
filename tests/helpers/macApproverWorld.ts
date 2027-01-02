import { chmodSync, existsSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hostEnv } from "@core/hostEnv";
import { SecretBrings } from "@core/secrets/bring";
import { SIGNED_SECRET_REMOVALS, SIGNED_SECRET_SETTINGS } from "@core/secrets/fromAWindow";
import { httpSecretBroker } from "@core/secrets/httpBroker";
import { ProtectedSecrets } from "@core/secrets/protected";
import { SecretsSettings } from "@core/secrets/settings";
import type { Card } from "@shared/cards";
import {
  type SecretBringAnswer,
  type SecretBringInput,
  secretBringRows,
} from "@shared/secretBring";
import { SECRET_DEVICE_WORDS, type SecretEntryInput } from "@shared/secrets";
import { expect } from "vitest";
import { asAView } from "../../src/core/askedFromAView";
import { MacApprover } from "../../src/main/view/macApprover";
import { disposableCustody } from "./disposableCustody";
import { scratchDir } from "./scratchDirs";

export const TOKEN = "ya29.invented-mac-approver-token";
export const INPUT = {
  ref: "calendar",
  label: "Planning calendar",
  value: TOKEN,
  expectedVersion: 0,
  expectedRevision: null,
  environment: "Personal",
} satisfies SecretEntryInput;
export type Raised = Omit<Card, "author" | "priority" | "status" | "createdAt">;
/** The paired Mac's id on the home: what the connection names for its requests. */
export const PAIRED = "studio-mac";

/** The home's real Secrets, asked as a paired computer's window asks them. */
export function world(signedSettings = false) {
  let enabled = true;
  const reasons: string[] = [];
  const feed: unknown[] = [];
  const cards: Raised[] = [];
  const sent: string[] = [];
  /** Each variable a give reached, and whether Secrets kept its copy. */
  const given: string[] = [];
  let homeConfirms = 0;
  let homeCanConfirm = true;
  const settings = new SecretsSettings({
    open: (initialize) =>
      ProtectedSecrets.open({
        dir: scratchDir("mac-approver-home-"),
        custody: disposableCustody(),
        initialize,
        environment: () => ({}),
        projectOf: (task) => (task.startsWith("site-") ? { id: "site", name: "Site" } : undefined),
        authentication: {
          available: async () => homeCanConfirm,
          confirm: async () => {
            homeConfirms += 1;
            return homeCanConfirm;
          },
        },
      }),
    raise: (card) => {
      cards.push(card);
    },
    withdraw: () => {},
    changed: () => {},
    keyBrings: (nonce) => brings.keyBrings(nonce),
    // The paired Mac's window controls the home; the phone does not.
    controller: (device) => device === PAIRED,
    approvingComputer: (device) => signedSettings && device === PAIRED,
    approvingMac: (device) =>
      signedSettings && enabled && (device === PAIRED || device === "office-pc"),
    changedElsewhere: (change) => feed.push(change),
    connections: () => ({
      target: () => ({
        name: "Notes",
        program: "npx notes-server",
        at: { id: "mcp-notes", ref: "c-notes", revision: "1" },
        keeps: { actions: [], groups: [] },
        keyed: [],
      }),
      stands: () => true,
      give: async (_target, key) => {
        given.push(`${key.variable} ${(await key.keep("Notes")) !== undefined}`);
      },
      holding: () => [],
      restart: async () => {},
    }),
    homeName: () => "MacBook Pro",
    projectName: (project) => (project === "site" ? "Site" : undefined),
  });
  const brings: SecretBrings = new SecretBrings({
    owner: async (initialize) => (await settings.ready(initialize))?.protected,
    offered: true,
    environment: () => hostEnv(),
    raise: (card) => {
      cards.push(card);
    },
    withdraw: () => {},
    changed: () => {},
    brought: () => {},
  });
  settings.registerBroker(
    httpSecretBroker({
      id: "calendar",
      label: "Google Calendar",
      resolve: () => ({
        url: "https://www.googleapis.com/calendar/v3/calendars/primary/events",
        method: "GET",
        credentials: {
          token: {
            ref: "calendar",
            delivery: { kind: "header", name: "authorization", prefix: "Bearer " },
          },
        },
        operation: "Read planning calendar",
        read: true,
        result: "Calendar events to the integration owner",
      }),
      send: async (_url, init) => {
        sent.push(new Headers(init.headers).get("authorization") ?? "");
        return new Response("{}", { headers: { "content-type": "application/json" } });
      },
    }),
  );
  /** What the view's link does: each request reaches the home as this paired Mac's. */
  let unreachable = false;
  const invoke = async (channel: string, args: unknown[], paired = PAIRED): Promise<unknown> =>
    asAView(
      () => {
        if (unreachable) throw new Error("The home is out of reach.");
        const [input] = args as [never];
        if (channel === "inf:secrets:approvals")
          return settings.approvals((input as { device: string }).device);
        if (channel === "inf:secrets:view") return settings.view();
        if (channel === "inf:secrets:action") return settings.action(input);
        if (channel === "inf:secrets:enroll") return settings.enroll(input);
        if (channel === "inf:secrets:decide") return settings.decideRemotely(input);
        if (channel === "inf:secrets:bring") return brings.bringInto(input);
        throw new Error(`Not a Secrets request: ${channel}`);
      },
      {
        view: paired,
        changes: signedSettings ? [SIGNED_SECRET_REMOVALS, SIGNED_SECRET_SETTINGS] : [],
      },
    );
  const macCustody = disposableCustody();
  let touchId = true;
  let macConfirms = 0;
  const approver = (able = true, custody = macCustody, reach = invoke) =>
    new MacApprover({
      host: () =>
        able
          ? {
              custody,
              authentication: {
                available: async () => true,
                confirm: async (reason) => {
                  reasons.push(reason);
                  macConfirms += 1;
                  return touchId;
                },
              },
            }
          : undefined,
      label: () => "Studio Mac",
      home: () => "MacBook Pro",
      invoke: (channel, args) => reach(channel, args),
    });
  const pass = (label: string, card = cards.at(-1)) => {
    const action = card?.actions.find((one) => one.label === label);
    if (!action) throw new Error("No action with that label.");
    return { card: card?.id ?? "", action: action.id };
  };
  const ask = async () => {
    const receipt = await settings.broker({
      id: `read-${cards.length}`,
      reason: "Read my next planning meeting",
      broker: "calendar",
      input: { calendar: "primary" },
    });
    expect(receipt.state).toBe("waiting");
    return receipt;
  };
  const state = async (request: string) =>
    (await settings.view()).uses.find((one) => one.request === request)?.state;
  /** A bring whose program needs the kept calendar token as its unlock key; it notes when it ran. */
  const keyBring = async () => {
    const folder = realpathSync(scratchDir("mac-approver-bring-"));
    const program = join(folder, "export-json");
    writeFileSync(
      program,
      `#!/bin/sh\ntouch ran\n[ "$VAULT_SESSION" = '${TOKEN}' ] || exit 4\nprintf '{"login":"vault-invented-login"}'\n`,
    );
    chmodSync(program, 0o755);
    const started = await brings.commandFor("task-a").bring({
      id: `key-bring-${cards.length}`,
      reason: "Move the staging login out of the vault",
      from: {
        tool: "Test vault",
        source: { run: [program], folder },
        reads: "json",
        secrets: [{ name: "login" }],
        uses: { VAULT_SESSION: "calendar" },
      },
    });
    expect(started.state).toBe("waiting");
    const card = cards.at(-1);
    const offer = card && secretBringRows({ ...card, author: "host" });
    if (!offer) throw new Error("The card offers no rows.");
    return { card, pass: offer.pass, ran: () => existsSync(join(folder, "ran")) };
  };
  /** Bring into Secrets in that Mac's window, as its view backend sends it. */
  const pressBring = async (
    mac: MacApprover,
    input: SecretBringInput,
  ): Promise<SecretBringAnswer> => {
    const signed = await mac.bring(input);
    if ("answer" in signed) return signed.answer;
    return (await invoke("inf:secrets:bring", [signed.input])) as SecretBringAnswer;
  };
  return {
    settings,
    feed,
    reasons,
    stopApproving: () => {
      enabled = false;
    },
    cards,
    sent,
    given,
    invoke,
    approver,
    pass,
    ask,
    state,
    keyBring,
    pressBring,
    macCustody,
    homeConfirms: () => homeConfirms,
    macConfirms: () => macConfirms,
    touchId: (value: boolean) => {
      touchId = value;
    },
    invokeFails: (value: boolean) => {
      unreachable = value;
    },
    homeCanConfirm: (value: boolean) => {
      homeCanConfirm = value;
    },
  };
}

/** The captain turns on the Mac's switch on the home, the Mac offers its key, and the captain confirms there. */
export async function setUp(
  w: ReturnType<typeof world>,
  mac: MacApprover,
  label = "Studio Mac",
  paired = PAIRED,
) {
  await w.settings.action({ kind: "ask-phone", paired });
  await mac.refresh();
  const card = w.cards.at(-1);
  expect(card?.title).toBe(SECRET_DEVICE_WORDS.enrollTitle(label));
  const effect = card?.actions.find((one) => one.label === SECRET_DEVICE_WORDS.confirm)?.effect;
  if (effect?.kind !== "host" || !effect.arg) throw new Error("No confirm action.");
  return { card, confirm: () => w.settings.decide(effect.arg as string) };
}
