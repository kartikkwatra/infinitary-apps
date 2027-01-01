import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NOTICE_ACCEPTED } from "@shared/integrations";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OWN_CLIENT_ID,
  OWN_CLIENT_SECRET,
  SECOND_CLIENT_ID,
  SECOND_CLIENT_SECRET,
  STAND_IN_ACCOUNT,
  STAND_IN_CLIENT_ID,
  STAND_IN_CLIENT_SECRET,
} from "../../../../../tests/helpers/googleStandIn";
import { googleWorld } from "../../../../../tests/helpers/googleWorld";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { GOOGLE_SCOPES } from "../..";
import { readGoogleClientFile } from "./clientFile";
import { GoogleClientStore, GoogleSignInStore } from "./store";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

/** A released build's Google, which names no client: a new sign-in needs the person's own. */
const released = (older?: Parameters<typeof googleWorld>[3]) =>
  googleWorld(cleanup, undefined, false, older, undefined, false);

/** The same, with the person's browser left on Google's page until the test follows it with `finish`. */
const waitingAtGoogle = async () => {
  const pages: string[] = [];
  const world = await googleWorld(
    cleanup,
    async (url) => void pages.push(url),
    false,
    undefined,
    undefined,
    false,
  );
  const finish = async () => void (await fetch(pages.at(-1) ?? "").catch(() => undefined));
  const opened = (count: number) => vi.waitFor(() => expect(pages).toHaveLength(count));
  return { ...world, finish, opened };
};

/** A sign-in an earlier version made with no client recorded: with Infinitary's own, or a development run's. */
const signedInEarlier: Parameters<typeof googleWorld>[3] = async (dir, google, keys) => {
  const { refresh } = google.grantEarlier([...GOOGLE_SCOPES]);
  const key = await keys.keys.keepHidden({
    label: "Google sign-in",
    value: Buffer.from(refresh, "utf8"),
  });
  if (!key) throw new Error("Secrets keeps the sign-in");
  new GoogleSignInStore(dir).write({
    account: STAND_IN_ACCOUNT,
    scopes: [...GOOGLE_SCOPES],
    expiresAt: Date.UTC(2026, 9, 22, 15),
    health: "ok",
    signedInAt: Date.UTC(2026, 9, 1),
    key,
  });
};

/** The file Google Cloud gives for a Desktop app client, as it downloads it. */
const desktopFile = (id = OWN_CLIENT_ID, secret = OWN_CLIENT_SECRET) =>
  JSON.stringify({
    installed: {
      client_id: id,
      project_id: "ada-mail-assistant",
      auth_uri: "https://accounts.google.com/o/oauth2/auth",
      token_uri: "https://oauth2.googleapis.com/token",
      auth_provider_x509_cert_url: "https://www.googleapis.com/oauth2/v1/certs",
      client_secret: secret,
      redirect_uris: ["http://localhost"],
    },
  });

/**
 * INF-5549's plan, piece 3: the Google row's setup "asks Secrets to keep the
 * client file through a drop target; the owner reads Google's nested
 * `installed` fields, keeps the secret hidden, and writes the client record";
 * the row states, the 7-day check, and the switch-over: "new sign-ins use
 * only an own client".
 */
describe("setting up the person's own Google client", () => {
  it("reads a Desktop app client file, and refuses a Web one, a file not Google's and one missing its secret", () => {
    expect(readGoogleClientFile(desktopFile())).toEqual({
      id: OWN_CLIENT_ID,
      secret: OWN_CLIENT_SECRET,
    });
    expect(() =>
      readGoogleClientFile(
        JSON.stringify({
          web: { client_id: OWN_CLIENT_ID, client_secret: OWN_CLIENT_SECRET },
        }),
      ),
    ).toThrow(
      "That file is for a web application client. Make a Desktop app client on Google's page, then drop its file here.",
    );
    expect(() => readGoogleClientFile("client_id=1")).toThrow("That isn't a Google client file.");
    expect(() =>
      readGoogleClientFile(
        JSON.stringify({ installed: { client_id: "1234", client_secret: "x" } }),
      ),
    ).toThrow("That isn't a Google client file.");
    expect(() => readGoogleClientFile(desktopFile(OWN_CLIENT_ID, ""))).toThrow(
      "That client file has no client ID or secret.",
    );
  });

  it("keeps the client from its file with the secret only in Secrets, and signs in as it", async () => {
    const { dir, opened, google, integrations, keys } = await released();
    expect(integrations.view().addable.find((entry) => entry.kind === "google")?.client).toEqual({
      kept: false,
    });

    const view = await integrations.keepClient("google", desktopFile());
    expect(view.addable.find((entry) => entry.kind === "google")?.client).toEqual({ kept: true });
    expect(new GoogleClientStore(dir).read()?.id).toBe(OWN_CLIENT_ID);
    expect(readFileSync(join(dir, "google-client.json"), "utf8")).not.toContain(OWN_CLIENT_SECRET);
    expect(await keys.entries()).toEqual([
      expect.objectContaining({ label: "Google client", discoverable: false }),
    ]);

    await integrations.signIn("google", NOTICE_ACCEPTED);
    expect(new URL(opened[0] ?? "").searchParams.get("client_id")).toBe(OWN_CLIENT_ID);
    expect(google.tokens.at(-1)).toMatchObject({
      grant_type: "authorization_code",
      client_id: OWN_CLIENT_ID,
      client_secret: OWN_CLIENT_SECRET,
    });
    // The stand-in's lasting key lasts 604,799 seconds, as Google says for a client in Testing.
    const row = integrations.view().integrations[0];
    expect(row).toMatchObject({ kind: "google", account: STAND_IN_ACCOUNT, health: "ok" });
    expect(row?.client).toEqual({
      kept: true,
      endsAt: Date.UTC(2026, 9, 22, 16) + 604_799_000,
    });
  });

  it("keeps nothing from a file it refuses", async () => {
    const { dir, integrations, keys } = await released();
    await expect(
      integrations.keepClient(
        "google",
        JSON.stringify({ web: { client_id: OWN_CLIENT_ID, client_secret: OWN_CLIENT_SECRET } }),
      ),
    ).rejects.toThrow(
      "That file is for a web application client. Make a Desktop app client on Google's page, then drop its file here.",
    );
    await expect(integrations.keepClient("google", desktopFile(OWN_CLIENT_ID, ""))).rejects.toThrow(
      "That client file has no client ID or secret.",
    );
    expect(new GoogleClientStore(dir).read()).toBeUndefined();
    expect(await keys.entries()).toEqual([]);
  });

  it("refuses a new sign-in without an own client, opening nothing", async () => {
    const { opened, google, integrations } = await released();
    await expect(integrations.signIn("google", NOTICE_ACCEPTED)).rejects.toThrow(
      "Set up your own Google client first, in Settings → Integrations → Google.",
    );
    expect(opened).toEqual([]);
    expect(google.tokens).toEqual([]);
    expect(integrations.view().integrations).toEqual([]);
  });

  it("renews a sign-in made with a development run's own client, and moves it to the person's own client at the next sign-in", async () => {
    const { google, clock, integrations } = await googleWorld(
      cleanup,
      undefined,
      false,
      signedInEarlier,
    );
    allowIntegrationReads(integrations);
    expect(integrations.view().integrations[0]?.client).toEqual({ kept: false, runClient: true });

    clock.now += 60_000;
    const answer = await integrations
      .forTask("task-1")
      .call(
        "Google",
        "search_mail",
        { max: 1 },
        undefined,
        "To perform the task’s requested action.",
      );
    expect(answer.refused).toBeUndefined();
    expect(google.tokens.at(-1)).toMatchObject({
      grant_type: "refresh_token",
      client_id: STAND_IN_CLIENT_ID,
      client_secret: STAND_IN_CLIENT_SECRET,
    });

    // A kept own client takes the next sign-in, though the run names one of its own.
    await integrations.keepClient("google", desktopFile());
    expect(integrations.view().integrations[0]?.client).toEqual({ kept: true, runClient: true });
    await integrations.signIn("google", NOTICE_ACCEPTED);
    expect(google.tokens.at(-1)).toMatchObject({
      grant_type: "authorization_code",
      client_id: OWN_CLIENT_ID,
      client_secret: OWN_CLIENT_SECRET,
    });
    expect(integrations.view().integrations[0]?.client).toEqual({
      kept: true,
      endsAt: clock.now + 604_799_000,
      runClient: true,
    });
  });

  it("reads a sign-in made with Infinitary's retired client as needing a sign-in, and never sends it to Google", async () => {
    // INF-6344: Infinitary's own client is gone, so nothing can renew such a sign-in.
    const { google, clock, integrations } = await released(signedInEarlier);
    allowIntegrationReads(integrations);
    expect(integrations.view().integrations[0]?.health).toBe("needs_reauth");
    expect(integrations.view().integrations[0]?.client).toEqual({ kept: false });

    clock.now += 60_000;
    const answer = await integrations
      .forTask("task-1")
      .call(
        "Google",
        "search_mail",
        { max: 1 },
        undefined,
        "To perform the task’s requested action.",
      );
    expect(answer.refused).toBeDefined();
    expect(google.tokens).toEqual([]);
    await expect(integrations.signIn("google", NOTICE_ACCEPTED)).rejects.toThrow(
      "Set up your own Google client first",
    );
  });

  it("turns a sign-in to Sign in again when another client is kept in its place, and keeps it for a new secret", async () => {
    const { integrations } = await released();
    await integrations.keepClient("google", desktopFile());
    await integrations.signIn("google", NOTICE_ACCEPTED);

    // The same client with a new secret still renews the sign-in.
    await integrations.keepClient(
      "google",
      desktopFile(OWN_CLIENT_ID, "GOCSPX-rotated-secret-9Kx1"),
    );
    expect(integrations.view().integrations[0]?.health).toBe("ok");

    await integrations.keepClient(
      "google",
      desktopFile(
        "730158442917-another-desktop.apps.googleusercontent.com",
        "GOCSPX-another-secret",
      ),
    );
    expect(integrations.view().integrations[0]?.health).toBe("needs_reauth");
  });

  // Issue 2439: "A control to replace or remove the added file while the integration is not connected".
  it("forgets the client file and its secret before any sign-in", async () => {
    const { dir, integrations, keys } = await released();
    await integrations.keepClient("google", desktopFile());

    const view = await integrations.forgetClient("google");
    expect(view.addable.find((entry) => entry.kind === "google")?.client).toEqual({ kept: false });
    expect(new GoogleClientStore(dir).present()).toBe(false);
    expect(await keys.entries()).toEqual([]);
    await expect(integrations.signIn("google", NOTICE_ACCEPTED)).rejects.toThrow(
      "Set up your own Google client first",
    );
  });

  // Issue 2439 asks this only "while the integration is not connected".
  it("forgets only the file kept for the next account while one is connected", async () => {
    const { dir, google, clock, integrations, keys } = await released();
    await integrations.keepClient("google", desktopFile());
    await integrations.signIn("google", NOTICE_ACCEPTED);
    const connected = (await keys.entries()).map((entry) => entry.ref).sort();
    await integrations.keepClient("google", desktopFile(SECOND_CLIENT_ID, SECOND_CLIENT_SECRET), {
      add: true,
    });

    await integrations.forgetClient("google");
    expect(integrations.view().addable.find((entry) => entry.kind === "google")?.client).toEqual({
      kept: false,
    });
    expect((await keys.entries()).map((entry) => entry.ref).sort()).toEqual(connected);
    expect(new GoogleClientStore(dir).read()?.id).toBe(OWN_CLIENT_ID);

    clock.now += 3_600_000;
    await integrations.check("google");
    expect(google.tokens.at(-1)).toMatchObject({
      grant_type: "refresh_token",
      client_id: OWN_CLIENT_ID,
    });
    expect(integrations.view().integrations[0]?.health).toBe("ok");
  });

  // The maintainers' review of issue 2439's fix, point 3: "cancel that account's waiting sign-in
  // before you forget the client", while another window waits on Google.
  it("ends the sign-in waiting on the client file it removes", async () => {
    const { integrations, keys, finish, opened } = await waitingAtGoogle();
    await integrations.keepClient("google", desktopFile());
    const signIn = integrations.signIn("google", NOTICE_ACCEPTED);
    const ended = expect(signIn).rejects.toThrow("The sign-in was cancelled.");
    await opened(1);

    await integrations.forgetClient("google");
    await finish();
    await ended;
    expect(integrations.view().integrations).toEqual([]);
    expect(await keys.entries()).toEqual([]);
  });

  it("connects nothing when the client file is removed as Google answers", async () => {
    const { google, integrations, keys } = await released();
    await integrations.keepClient("google", desktopFile());
    let removed: Promise<unknown> | undefined;
    google.knobs.onExchange = () => {
      removed = integrations.forgetClient("google");
    };

    await expect(integrations.signIn("google", NOTICE_ACCEPTED)).rejects.toThrow(
      "The sign-in was cancelled.",
    );
    await removed;
    expect(integrations.view().integrations).toEqual([]);
    expect(await keys.entries()).toEqual([]);
  });

  it("leaves a connected account's own waiting sign-in alone", async () => {
    const { integrations, finish, opened } = await waitingAtGoogle();
    await integrations.keepClient("google", desktopFile());
    const first = integrations.signIn("google", NOTICE_ACCEPTED);
    await opened(1);
    await finish();
    await first;
    await integrations.keepClient("google", desktopFile(SECOND_CLIENT_ID, SECOND_CLIENT_SECRET), {
      add: true,
    });
    const again = integrations.signIn("google", NOTICE_ACCEPTED, { connection: "google" });
    await opened(2);

    await integrations.forgetClient("google");
    await finish();
    expect((await again).id).toBe("google");
    expect(integrations.view().integrations[0]?.health).toBe("ok");
  });

  // The same fault from the other button: the file a sign-in waits with is replaced.
  it("ends the sign-in waiting on the client file it replaces", async () => {
    const { integrations, finish, opened } = await waitingAtGoogle();
    await integrations.keepClient("google", desktopFile());
    const signIn = integrations.signIn("google", NOTICE_ACCEPTED);
    const ended = expect(signIn).rejects.toThrow("The sign-in was cancelled.");
    await opened(1);

    await integrations.keepClient("google", desktopFile(SECOND_CLIENT_ID, SECOND_CLIENT_SECRET));
    await finish();
    await ended;
    expect(integrations.view().integrations).toEqual([]);
  });

  // Issue 2439's Remove deletes the secret too, so a store locked as the app starts, as on Linux, refuses it.
  it("keeps the client file while Secrets is locked, and forgets both once it opens", async () => {
    let unlock = () => {};
    const { dir, integrations, keys } = await released(async (dir, _google, keys) => {
      const secret = await keys.keys.keepHidden({
        label: "Google client",
        value: Buffer.from(OWN_CLIENT_SECRET, "utf8"),
      });
      if (!secret) throw new Error("Secrets keeps the client's secret");
      new GoogleClientStore(dir).write({ id: OWN_CLIENT_ID, secret });
      keys.custody.state = "locked";
      keys.restart();
      unlock = () => {
        keys.custody.state = "open";
      };
    });

    await expect(integrations.forgetClient("google")).rejects.toThrow(
      "Google waits for Secrets, which is locked",
    );
    expect(new GoogleClientStore(dir).read()?.id).toBe(OWN_CLIENT_ID);

    unlock();
    expect(await keys.entries()).toHaveLength(1);
    await integrations.forgetClient("google");
    expect(new GoogleClientStore(dir).present()).toBe(false);
    expect(await keys.entries()).toEqual([]);
  });

  it("names the refused client on the row", async () => {
    const { google, clock, integrations } = await released();
    await integrations.keepClient("google", desktopFile());
    google.knobs.lasts = undefined;
    await integrations.signIn("google", NOTICE_ACCEPTED);
    expect(integrations.view().integrations[0]?.client).toEqual({ kept: true });

    google.knobs.deleted.add(OWN_CLIENT_ID);
    clock.now += 3_600_000;
    await integrations.check("google");
    expect(integrations.view().integrations[0]).toMatchObject({
      health: "needs_reauth",
      client: { kept: true, refused: "deleted_client" },
    });
  });
});
