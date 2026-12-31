import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { integrationKeys } from "../../../tests/helpers/integrationKeys";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import {
  type ForgeRenewal,
  type ForgeServer,
  type ForgeSignInProvider,
  type ForgeSignInRecord,
  ForgeSignInStore,
  ForgeSignIns,
} from "./signIns";
import {
  type ForgeSignInValues,
  SIGN_IN_SEAL_SLOT,
  sealedSignInValues,
  secretsSignInValues,
  startHomeSignIns,
} from "./signInValues";

/**
 * Intent: a sign-in where projects live keeps its lasting value out of its
 * plain file (docs/forge.md, "Where a sign-in is kept"): at the home it is
 * one hidden Secrets entry per sign-in, replaced in place by each renewal
 * and forgotten at sign-out; on a computer that runs work it is sealed under
 * a key its own native custody keeps; a file an earlier version wrote moves
 * once and renews once, so the values that sat in it stop working. Secrets
 * is the real controller over disposable custody, the store the real
 * folder, and the host a scripted GitHub that retires a refresh token and
 * the access token it issued with it on each renewal, as GitHub does.
 */

const HOST = "github.com";
const EIGHT_HOURS_S = 8 * 3600;
const START = Date.parse("2026-12-01T09:00:00.000Z");

/** An earlier version's file, as it wrote one: the token and refresh token in plain text. */
function earlierFile(root: string, record: Record<string, unknown>): string {
  const dir = join(root, HOST);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, "sign-in.json");
  writeFileSync(file, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  return file;
}

/** A GitHub that renews: each renewal retires the refresh token it was sent and every access token before. */
function renewingGitHub(first: { token: string; refresh: string }) {
  const live = new Set([first.token]);
  let liveRefresh = first.refresh;
  let renewals = 0;
  const refreshes: string[] = [];
  const provider: ForgeSignInProvider = {
    host: HOST,
    name: "GitHub",
    start: async () => {
      throw new Error("no device flow in these tests");
    },
    wait: async () => ({ outcome: "denied" }),
    whoAmI: async (token) =>
      live.has(token)
        ? { state: "ok", login: "octo", status: 200, user: "583231" }
        : { state: "rejected", status: 401 },
    renew: async (refreshToken): Promise<ForgeRenewal> => {
      refreshes.push(refreshToken);
      if (refreshToken !== liveRefresh) return { outcome: "refused", reason: "bad_refresh_token" };
      renewals += 1;
      live.clear();
      const token = `gho_renewed_${renewals}`;
      live.add(token);
      liveRefresh = `ghr_${renewals + 1}`;
      return {
        outcome: "renewed",
        token,
        scopes: ["repo"],
        refreshToken: liveRefresh,
        expiresInS: EIGHT_HOURS_S,
        refreshExpiresInS: 15_897_600,
      };
    },
  };
  return { provider, refreshes, live: (token: string) => live.has(token) };
}

/** A GitHub Enterprise key: nothing renews it, and it stays the same token. */
function keyHost(token: string): ForgeSignInProvider {
  return {
    host: HOST,
    name: "GitHub",
    start: async () => {
      throw new Error("no device flow in these tests");
    },
    wait: async () => ({ outcome: "denied" }),
    whoAmI: async (sent) =>
      sent === token
        ? { state: "ok", login: "octo", status: 200, user: "583231" }
        : { state: "rejected", status: 401 },
  };
}

function setup(provider: ForgeSignInProvider, servers: ForgeServer[] = []) {
  const root = join(scratchDir("infinitary-forges-secrets-"), "forges");
  const store = new WatchedStore(root);
  const secrets = integrationKeys();
  let clock = START;
  const service = (values?: ForgeSignInValues) => {
    const signIns = new ForgeSignIns({
      store,
      providers: [provider],
      servers,
      projectsOn: () => 1,
      push: () => {},
      now: () => clock,
    });
    if (values) signIns.keepValuesIn(values);
    return signIns;
  };
  return {
    root,
    store,
    secrets,
    service,
    atHome: () => secretsSignInValues(secrets.keys),
    file: (host = HOST) => JSON.parse(readFileSync(join(root, host, "sign-in.json"), "utf8")),
    /** Every byte under the sign-ins' folder, to look for a value in. */
    onDisk: () =>
      everyFile(root)
        .map((path) => readFileSync(path, "utf8"))
        .join("\n"),
    hidden: async () => (await secrets.entries()).filter((entry) => !entry.discoverable),
    later: (ms: number) => {
      clock += ms;
    },
  };
}

/** The store, telling a test each sign-in it writes. */
class WatchedStore extends ForgeSignInStore {
  onWrite: (record: ForgeSignInRecord) => void = () => {};
  override write(host: string, record: ForgeSignInRecord): void {
    super.write(host, record);
    this.onWrite(record);
  }
}

/** A host's answer the test lets through when it chooses. */
function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, opened };
}

function everyFile(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? everyFile(path) : [path];
  });
}

describe("a sign-in's lasting value at the home is a hidden Secrets entry", () => {
  it("moves an earlier version's renewing file once, then renews so the file's values stop working", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const h = setup(github.provider);
    earlierFile(h.root, {
      token: "gho_from_file",
      refreshToken: "ghr_1",
      scopes: ["repo"],
      login: "octo",
      createdAt: START - 1000,
      expiresAt: START + EIGHT_HOURS_S * 1000,
      refreshExpiresAt: START + 15_897_600_000,
    });
    const signIns = h.service(h.atHome());

    await signIns.move();

    const file = h.file();
    expect(file).not.toHaveProperty("token");
    expect(file).not.toHaveProperty("refreshToken");
    expect(file).toMatchObject({ login: "octo", scopes: ["repo"], renews: true });
    expect(typeof file.id).toBe("string");
    expect(typeof file.secret).toBe("string");
    const entries = await h.hidden();
    expect(entries.map((entry) => [entry.ref, entry.label])).toEqual([
      [file.secret, "GitHub sign-in: octo"],
    ]);
    // The renewal right after the move spent the file's refresh token.
    expect(github.refreshes).toEqual(["ghr_1"]);
    expect(github.live("gho_from_file")).toBe(false);
    expect(await signIns.token(HOST)).toBe("gho_renewed_1");
    expect(h.onDisk()).not.toMatch(/gho_|ghr_/);
  });

  it("renews in place: the same entry holds the new refresh token, and the access token stays in memory", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const h = setup(github.provider);
    earlierFile(h.root, {
      token: "gho_from_file",
      refreshToken: "ghr_1",
      scopes: ["repo"],
      login: "octo",
      createdAt: START - 1000,
      expiresAt: START + EIGHT_HOURS_S * 1000,
    });
    const signIns = h.service(h.atHome());
    await signIns.move();
    const ref = h.file().secret;

    h.later(EIGHT_HOURS_S * 1000);
    expect(await signIns.token(HOST)).toBe("gho_renewed_2");

    // The second renewal sent the refresh token the first one kept in the entry.
    expect(github.refreshes).toEqual(["ghr_1", "ghr_2"]);
    expect(h.file().secret).toBe(ref);
    expect((await h.hidden()).map((entry) => entry.ref)).toEqual([ref]);
    expect(h.onDisk()).not.toMatch(/gho_|ghr_/);
  });

  it("starts again after a restart: the first token of a run comes from a renewal of the kept value", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const h = setup(github.provider);
    earlierFile(h.root, {
      token: "gho_from_file",
      refreshToken: "ghr_1",
      scopes: ["repo"],
      login: "octo",
      createdAt: START - 1000,
      expiresAt: START + EIGHT_HOURS_S * 1000,
    });
    await h.service(h.atHome()).move();

    const restarted = h.secrets.restart();
    const next = h.service(secretsSignInValues(restarted));
    expect(await next.token(HOST)).toBe("gho_renewed_2");
    expect(github.refreshes).toEqual(["ghr_1", "ghr_2"]);
  });

  it("keeps a key nothing renews in its entry, and reads it once into memory", async () => {
    const h = setup(keyHost("ghp_enterprise_key"));
    earlierFile(h.root, {
      token: "ghp_enterprise_key",
      scopes: ["repo"],
      login: "octo",
      createdAt: START - 1000,
      kind: "github",
      gitUser: "x-access-token",
    });
    await h.service(h.atHome()).move();
    expect(h.file()).not.toHaveProperty("token");
    expect(h.file()).not.toHaveProperty("renews");
    expect(h.onDisk()).not.toContain("ghp_enterprise_key");

    const next = h.service(secretsSignInValues(h.secrets.restart()));
    expect(await next.token(HOST)).toBe("ghp_enterprise_key");
    expect(await next.gitSignIn(HOST)).toEqual({
      user: "x-access-token",
      token: "ghp_enterprise_key",
    });
  });

  it("forgets the entry at sign-out", async () => {
    const h = setup(keyHost("ghp_enterprise_key"));
    earlierFile(h.root, { token: "ghp_enterprise_key", scopes: [], login: "octo", createdAt: 1 });
    const signIns = h.service(h.atHome());
    await signIns.move();
    expect(await h.hidden()).toHaveLength(1);

    signIns.signOut(HOST);

    await vi.waitFor(async () => expect(await h.hidden()).toEqual([]));
    expect(signIns.isSignedIn(HOST)).toBe(false);
  });

  it("keeps the file whole while Secrets cannot keep a value, and moves it once Secrets can", async () => {
    const h = setup(keyHost("ghp_enterprise_key"));
    earlierFile(h.root, { token: "ghp_enterprise_key", scopes: [], login: "octo", createdAt: 1 });
    const refusing: ForgeSignInValues = {
      ...h.atHome(),
      keep: async () => undefined,
    };
    const signIns = h.service(refusing);
    await signIns.move();
    expect(h.file().token).toBe("ghp_enterprise_key");
    expect(await signIns.token(HOST)).toBe("ghp_enterprise_key");

    signIns.keepValuesIn(h.atHome());
    await signIns.move();
    expect(h.file()).not.toHaveProperty("token");
    // The reference the refused try wrote is the one the value went under: one entry.
    expect((await h.hidden()).map((entry) => entry.ref)).toEqual([h.file().secret]);
  });
});

describe("a computer that runs work seals its sign-ins under its own native custody", () => {
  it("seals the lasting value in the file, under a key the custody keeps", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const h = setup(github.provider);
    earlierFile(h.root, {
      token: "gho_from_file",
      refreshToken: "ghr_1",
      scopes: ["repo"],
      login: "octo",
      createdAt: START - 1000,
      expiresAt: START + EIGHT_HOURS_S * 1000,
    });
    const custody = disposableCustody();
    const signIns = h.service(sealedSignInValues(custody));
    await signIns.move();

    const file = h.file();
    expect(file).not.toHaveProperty("token");
    expect(file.sealed).toMatch(/^s1\./);
    expect(custody.slots.get(SIGN_IN_SEAL_SLOT)?.length).toBe(32);
    expect(h.onDisk()).not.toMatch(/gho_|ghr_/);
    expect(await signIns.token(HOST)).toBe("gho_renewed_1");

    // A later run on this computer opens it with the same custody.
    const next = h.service(sealedSignInValues(custody));
    expect(await next.token(HOST)).toBe("gho_renewed_2");
    expect(github.refreshes).toEqual(["ghr_1", "ghr_2"]);
  });

  it("reads a seal whose key is not here as a sign-in to make again", async () => {
    const h = setup(keyHost("ghp_enterprise_key"));
    earlierFile(h.root, { token: "ghp_enterprise_key", scopes: [], login: "octo", createdAt: 1 });
    await h.service(sealedSignInValues(disposableCustody())).move();

    const elsewhere = h.service(sealedSignInValues(disposableCustody()));
    await elsewhere.checkHealth();
    expect(await elsewhere.token(HOST)).toBeUndefined();
    expect(elsewhere.stateOf(HOST)).toBe("needs_reauth");
  });

  it("moves into the home's Secrets once a first mate starts on the same computer", async () => {
    const h = setup(keyHost("ghp_enterprise_key"));
    earlierFile(h.root, { token: "ghp_enterprise_key", scopes: [], login: "octo", createdAt: 1 });
    const lock = disposableCustody();
    await h.service(sealedSignInValues(lock)).move();
    expect(h.file().sealed).toBeDefined();

    const home = h.service(secretsSignInValues(h.secrets.keys, sealedSignInValues(lock)));
    await home.move();

    expect(h.file()).not.toHaveProperty("sealed");
    expect((await h.hidden()).map((entry) => entry.ref)).toEqual([h.file().secret]);
    const next = h.service(secretsSignInValues(h.secrets.restart()));
    expect(await next.token(HOST)).toBe("ghp_enterprise_key");
  });
});

describe("a sign-in made in this version", () => {
  it("keeps a device sign-in's refresh token only in its hidden entry and its token only in memory", async () => {
    const github = renewingGitHub({ token: "gho_renewed_0", refresh: "ghr_1" });
    const h = setup({
      ...github.provider,
      start: async () => ({
        deviceCode: "device",
        userCode: "WDJB-MJHT",
        verificationUri: "https://github.com/login/device",
        expiresInS: 900,
        intervalS: 5,
      }),
      wait: async () => ({
        outcome: "signed-in",
        token: "gho_renewed_0",
        scopes: ["repo"],
        refreshToken: "ghr_1",
        expiresInS: EIGHT_HOURS_S,
        refreshExpiresInS: 15_897_600,
      }),
    });
    const signIns = h.service(h.atHome());

    await signIns.signIn(HOST);
    await vi.waitFor(() => expect(signIns.isSignedIn(HOST)).toBe(true));

    const file = h.file();
    expect(file).not.toHaveProperty("token");
    expect(file).not.toHaveProperty("refreshToken");
    expect(file).toMatchObject({ login: "octo", renews: true });
    expect((await h.hidden()).map((entry) => [entry.ref, entry.label])).toEqual([
      [file.secret, "GitHub sign-in: octo"],
    ]);
    expect(h.onDisk()).not.toMatch(/gho_|ghr_/);
    expect(await signIns.token(HOST)).toBe("gho_renewed_0");
    expect(github.refreshes).toEqual([]);
  });

  it("keeps a key sign-in to a person's own server only in its hidden entry", async () => {
    const KEY = "ghp_enterprise_key_0123456789";
    const server: ForgeServer = {
      kind: "github",
      name: "GitHub Enterprise",
      gitUser: "x-access-token",
      signIn: (host) => ({
        host,
        name: "GitHub Enterprise",
        server: { kind: "github", name: "GitHub Enterprise" },
        whoAmI: async (token) =>
          token === KEY
            ? { state: "ok", login: "mona", status: 200, scopes: ["repo"], user: "17" }
            : { state: "rejected", status: 401 },
      }),
    };
    const h = setup(keyHost("unused"), [server]);
    const signIns = h.service(h.atHome());

    expect(
      await signIns.signInWithKey({ kind: "github", address: "github.corp.example", key: KEY }),
    ).toEqual({ ok: true, host: "github.corp.example" });

    const file = h.file("github.corp.example");
    expect(file).toMatchObject({ login: "mona", user: "17", kind: "github" });
    expect(file).not.toHaveProperty("token");
    expect(file).not.toHaveProperty("renews");
    expect((await h.hidden()).map((entry) => entry.ref)).toEqual([file.secret]);
    expect(h.onDisk()).not.toContain(KEY);
    expect(await signIns.token("github.corp.example")).toBe(KEY);
  });
});

describe("what a sign-out could not forget", () => {
  it("is forgotten on a later move, once, and leaves nothing to forget", async () => {
    const h = setup(keyHost("ghp_enterprise_key"));
    earlierFile(h.root, { token: "ghp_enterprise_key", scopes: [], login: "octo", createdAt: 1 });
    let refusing = true;
    const home = h.atHome();
    const values: ForgeSignInValues = {
      ...home,
      forget: async (kept) => (refusing ? false : home.forget(kept)),
    };
    const signIns = h.service(values);
    await signIns.move();
    const ref = h.file().secret;

    signIns.signOut(HOST);
    await vi.waitFor(() => expect(h.store.forgetting()).toEqual([{ secret: ref }]));
    // A tick while Secrets still cannot forget keeps the one entry to forget.
    await signIns.move();
    expect(h.store.forgetting()).toEqual([{ secret: ref }]);

    refusing = false;
    await signIns.move();
    expect(h.store.forgetting()).toEqual([]);
    expect(await h.hidden()).toEqual([]);
  });
});

describe("a renewal the host answers while the sign-in moves", () => {
  it("keeps the host's new refresh token, so the sign-in still renews", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const held = gate();
    const h = setup({
      ...github.provider,
      renew: async (refresh) => {
        await held.opened;
        return (github.provider.renew as (refresh: string) => Promise<ForgeRenewal>)(refresh);
      },
    });
    // Its token ran out while the app was closed, so the first request renews it.
    earlierFile(h.root, {
      token: "gho_from_file",
      refreshToken: "ghr_1",
      scopes: ["repo"],
      login: "octo",
      createdAt: START - 1000,
      expiresAt: START - 1000,
    });
    const signIns = h.service(h.atHome());
    const stripped = new Promise<void>((resolve) => {
      h.store.onWrite = (record) => {
        if (record.token === "") resolve();
      };
    });

    const asked = signIns.token(HOST);
    const moved = signIns.move();
    // The host answers once the move has rewritten the file, or once the
    // move has had every chance to and is waiting for the renewal.
    await Promise.race([stripped, turns(200)]);
    held.open();
    await Promise.all([asked, moved]);

    expect(h.file()).not.toHaveProperty("token");
    expect((await h.hidden()).map((entry) => entry.ref)).toEqual([h.file().secret]);
    const token = await signIns.token(HOST);
    expect(token && github.live(token)).toBe(true);
    h.later(EIGHT_HOURS_S * 1000);
    const later = await signIns.token(HOST);
    expect(later && github.live(later)).toBe(true);
    expect(new Set(github.refreshes).size).toBe(github.refreshes.length);
  });
});

describe("a renewal asked while a move cannot finish", () => {
  it("still renews the sign-in its file holds once the move gives up", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const h = setup(github.provider);
    // Its token ran out while the app was closed, so the first request renews it.
    earlierFile(h.root, {
      token: "gho_from_file",
      refreshToken: "ghr_1",
      scopes: ["repo"],
      login: "octo",
      createdAt: START - 1000,
      expiresAt: START - 1000,
    });
    const held = gate();
    const home = h.atHome();
    // Secrets refuses the value, after the request has asked for its renewal.
    const refusing: ForgeSignInValues = {
      ...home,
      keep: async () => {
        await held.opened;
        return undefined;
      },
    };
    const signIns = h.service(refusing);

    const moved = signIns.move();
    await vi.waitFor(() => expect(typeof h.file().secret).toBe("string"));
    const asked = signIns.token(HOST);
    held.open();
    await moved;

    expect(await asked).toBe("gho_renewed_1");
    expect(github.refreshes).toEqual(["ghr_1"]);
    expect(h.file()).toMatchObject({ token: "gho_renewed_1", refreshToken: "ghr_2" });
  });
});

describe("a kept sign-in's renewal the host or Secrets cannot answer", () => {
  it("is tried again at the next tick, not on every request", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    let down = false;
    let unanswered = 0;
    const h = setup({
      ...github.provider,
      renew: async (refresh) => {
        if (!down)
          return (github.provider.renew as (refresh: string) => Promise<ForgeRenewal>)(refresh);
        unanswered += 1;
        return { outcome: "unavailable", reason: "connect ECONNREFUSED" };
      },
    });
    earlierFile(h.root, {
      token: "gho_from_file",
      refreshToken: "ghr_1",
      scopes: ["repo"],
      login: "octo",
      createdAt: START - 1000,
      expiresAt: START + EIGHT_HOURS_S * 1000,
    });
    await h.service(h.atHome()).move();
    // After a restart nothing is held, so a request renews.
    const signIns = h.service(secretsSignInValues(h.secrets.restart()));
    down = true;

    expect(await signIns.token(HOST)).toBeUndefined();
    expect(await signIns.token(HOST)).toBeUndefined();
    expect(await signIns.token(HOST)).toBeUndefined();
    expect(unanswered).toBe(1);

    down = false;
    await signIns.checkHealth();
    expect(github.refreshes).toEqual(["ghr_1", "ghr_2"]);
    expect(signIns.stateOf(HOST)).toBe("ok");
    expect(await signIns.token(HOST)).toBe("gho_renewed_2");
  });
});

/** Secrets whose store stalls: `use` or `keep` waits at the gate, as one waiting on a keyring does. */
function stallingValues(values: ForgeSignInValues) {
  let stalled: { on: "use" | "keep"; gate: ReturnType<typeof gate> } | undefined;
  const pass = async (on: "use" | "keep") => {
    if (stalled?.on === on) await stalled.gate.opened;
  };
  return {
    values: {
      ...values,
      keep: async (...given) => {
        await pass("keep");
        return values.keep(...given);
      },
      use: async (given) => {
        await pass("use");
        return values.use(given);
      },
    } satisfies ForgeSignInValues,
    stall: (on: "use" | "keep") => {
      stalled = { on, gate: gate() };
    },
    wake: () => {
      stalled?.gate.open();
      stalled = undefined;
    },
  };
}

// Intent: issue #3433: while the Linux keyring stalls, GitHub work goes on
// with the sign-in in hand for as long as that has time, and the renewal
// finishes by itself once the keyring answers.
describe("a renewal while the keyring stalls", () => {
  async function stalling(sealed?: ForgeSignInValues) {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const h = setup(github.provider);
    earlierFile(h.root, {
      token: "gho_from_file",
      refreshToken: "ghr_1",
      scopes: ["repo"],
      login: "octo",
      createdAt: START - 1000,
      expiresAt: START + EIGHT_HOURS_S * 1000,
    });
    const keyring = stallingValues(sealed ?? h.atHome());
    const signIns = h.service(keyring.values);
    await signIns.move();
    expect(await signIns.token(HOST)).toBe("gho_renewed_1");
    return { github, h, keyring, signIns };
  }

  it("answers every request with the token in hand, and renews once it wakes", async () => {
    const { github, h, keyring, signIns } = await stalling();
    // Five minutes left: due for renewal, and good for the requests until then.
    h.later((EIGHT_HOURS_S - 5 * 60) * 1000);
    keyring.stall("use");

    const answers = await Promise.all(Array.from({ length: 20 }, () => signIns.token(HOST)));

    expect(new Set(answers)).toEqual(new Set(["gho_renewed_1"]));
    expect(github.refreshes).toEqual(["ghr_1"]);
    keyring.wake();
    await vi.waitFor(async () => expect(await signIns.token(HOST)).toBe("gho_renewed_2"));
    // Twenty requests asked for one renewal, and its refresh token was sent once.
    expect(github.refreshes).toEqual(["ghr_1", "ghr_2"]);
  });

  it("answers with GitHub's new token before the keyring has taken it", async () => {
    const { github, h, keyring, signIns } = await stalling();
    h.later(EIGHT_HOURS_S * 1000);
    keyring.stall("keep");

    const token = await signIns.token(HOST);

    expect(token).toBe("gho_renewed_2");
    expect(github.live("gho_renewed_2")).toBe(true);
    keyring.wake();
    // The next renewal sends what the keyring took once it woke.
    await vi.waitFor(() => expect(h.file().expiresAt).toBe(START + 2 * EIGHT_HOURS_S * 1000));
    h.later(EIGHT_HOURS_S * 1000);
    expect(await signIns.token(HOST)).toBe("gho_renewed_3");
    expect(github.refreshes).toEqual(["ghr_1", "ghr_2", "ghr_3"]);
    expect(h.onDisk()).not.toMatch(/gho_|ghr_/);
  });

  const UNSERVED =
    "github.com sign-in renewal unavailable (its kept sign-in could not be read: this computer's keyring is not answering)";

  it("says in the health log that the renewal was not served because the keyring gave no answer", async () => {
    const { h, keyring } = await stalling();
    const silent: ForgeSignInValues = {
      ...keyring.values,
      use: async () => ({ problem: "silent" }),
    };
    // A restart holds no token, so its first request asks the keyring.
    expect(await h.service(silent).token(HOST)).toBeUndefined();
    expect(readFileSync(join(h.root, "health.log"), "utf8")).toContain(UNSERVED);
  });

  it("says the same of a sign-in sealed on a computer that runs work", async () => {
    const custody = disposableCustody();
    const { h } = await stalling(sealedSignInValues(custody));
    custody.state = "unavailable";
    custody.silent = () => true;
    expect(await h.service(sealedSignInValues(custody)).token(HOST)).toBeUndefined();
    expect(readFileSync(join(h.root, "health.log"), "utf8")).toContain(UNSERVED);
  });
});

/** A renewing GitHub sign-in moved into the home's Secrets, as the home keeps one before its first mate leaves. */
async function keptAtHome(provider: ForgeSignInProvider) {
  const h = setup(provider);
  earlierFile(h.root, {
    token: "gho_from_file",
    refreshToken: "ghr_1",
    scopes: ["repo"],
    login: "octo",
    createdAt: START - 1000,
    expiresAt: START + EIGHT_HOURS_S * 1000,
  });
  const lock = disposableCustody();
  const home = h.service(secretsSignInValues(h.secrets.keys, sealedSignInValues(lock)));
  await home.move();
  expect(h.file().secret).toEqual(expect.any(String));
  return { h, lock, home };
}

describe("before a first mate moves away, the home seals its Secrets-kept sign-ins for the computer's work", () => {
  // INF-15617, from the captain's "start the sealing now": the computer a
  // first mate leaves keeps working sign-ins, and the new home's Secrets
  // keeps no entry for them (docs/forge.md, "Where a sign-in is kept").
  it("leaves a seal the work half opens with the same lock, and no Secrets entry", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const { h, lock, home } = await keptAtHome(github.provider);

    await home.sealForLeaving(sealedSignInValues(lock));

    const file = h.file();
    expect(file).not.toHaveProperty("secret");
    expect(file.sealed).toMatch(/^s1\./);
    expect(file).toMatchObject({ login: "octo", renews: true });
    expect(await h.hidden()).toEqual([]);
    expect(h.onDisk()).not.toMatch(/gho_|ghr_/);

    const work = h.service(sealedSignInValues(lock));
    await work.checkHealth();
    expect(work.stateOf(HOST)).toBe("ok");
    // The work half's first token renews with the refresh token the seal holds.
    expect(github.refreshes).toEqual(["ghr_1", "ghr_2"]);
    const token = await work.token(HOST);
    expect(token && github.live(token)).toBe(true);
  });

  it("is taken back into one Secrets entry when the move fails and the first mate starts here again", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const { h, lock, home } = await keptAtHome(github.provider);
    await home.sealForLeaving(sealedSignInValues(lock));

    const again = h.service(secretsSignInValues(h.secrets.restart(), sealedSignInValues(lock)));
    await again.move();

    expect(h.file()).not.toHaveProperty("sealed");
    expect((await h.hidden()).map((entry) => entry.ref)).toEqual([h.file().secret]);
    const token = await again.token(HOST);
    expect(token && github.live(token)).toBe(true);
  });

  it("seals the refresh token a renewal running at the stop keeps", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const held = gate();
    let holding = false;
    let asking = false;
    const { h, lock, home } = await keptAtHome({
      ...github.provider,
      renew: async (refresh) => {
        if (holding) {
          asking = true;
          await held.opened;
        }
        return (github.provider.renew as (refresh: string) => Promise<ForgeRenewal>)(refresh);
      },
    });
    holding = true;
    h.later(EIGHT_HOURS_S * 1000);
    const asked = home.token(HOST);
    await vi.waitFor(() => expect(asking).toBe(true));
    const sealing = home.sealForLeaving(sealedSignInValues(lock));
    await turns(50);
    held.open();
    await Promise.all([asked, sealing]);
    holding = false;

    expect(github.refreshes).toEqual(["ghr_1", "ghr_2"]);
    expect(h.file().sealed).toBeDefined();
    expect(await h.hidden()).toEqual([]);
    const work = h.service(sealedSignInValues(lock));
    const token = await work.token(HOST);
    // The work half renewed with ghr_3, the value the held renewal kept.
    expect(github.refreshes).toEqual(["ghr_1", "ghr_2", "ghr_3"]);
    expect(token && github.live(token)).toBe(true);
  });

  it("leaves the sign-in in Secrets, forgetting nothing, where this computer cannot keep a sealing key", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const { h, home } = await keptAtHome(github.provider);
    const ref = h.file().secret;
    const storeless = disposableCustody();
    storeless.lacks = "no-store";

    await home.sealForLeaving(sealedSignInValues(storeless));

    expect(h.file()).toMatchObject({ secret: ref });
    expect(h.file()).not.toHaveProperty("sealed");
    expect((await h.hidden()).map((entry) => entry.ref)).toEqual([ref]);
    expect(h.onDisk()).not.toMatch(/gho_|ghr_/);
  });

  it("leaves a file that holds its own token as it is, where no Secrets kept it", async () => {
    const h = setup(keyHost("ghp_enterprise_key"));
    earlierFile(h.root, { token: "ghp_enterprise_key", scopes: [], login: "octo", createdAt: 1 });
    const before = h.file();

    // A home with Secrets that has not moved the file yet, so the seal meets the file's own token.
    await h.service(h.atHome()).sealForLeaving(sealedSignInValues(disposableCustody()));

    expect(h.file()).toEqual(before);
    expect(await h.hidden()).toEqual([]);
  });

  it("keeps the seals through a paused start after a quit at the stop, so the resumed move leaves working sign-ins", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const { h, lock, home } = await keptAtHome(github.provider);
    await home.sealForLeaving(sealedSignInValues(lock));
    const sealed = h.file().sealed;

    const paused = h.service();
    startHomeSignIns(paused, h.secrets.restart(), lock, true);
    await turns(50);

    expect(h.file()).toMatchObject({ sealed });
    expect(h.file()).not.toHaveProperty("secret");
    expect(await h.hidden()).toEqual([]);
    const token = await paused.token(HOST);
    expect(token && github.live(token)).toBe(true);
    // The token answers before its refresh token is sealed, which the paused home finishes first.
    await vi.waitFor(() => expect(h.file().sealed).not.toEqual(sealed));

    // The resumed move completes: this computer's work half opens what the paused home kept.
    const work = h.service(sealedSignInValues(lock));
    h.later(EIGHT_HOURS_S * 1000);
    const later = await work.token(HOST);
    expect(later && github.live(later)).toBe(true);
    expect(new Set(github.refreshes).size).toBe(github.refreshes.length);
  });

  it("seals the refresh token a renewal asked during the seal keeps, when the seal began behind a move", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const h = setup(github.provider);
    earlierFile(h.root, {
      token: "gho_from_file",
      refreshToken: "ghr_1",
      scopes: ["repo"],
      login: "octo",
      createdAt: START - 1000,
      expiresAt: START + EIGHT_HOURS_S * 1000,
    });
    const lock = disposableCustody();
    const moveHeld = gate();
    const sealHeld = gate();
    let sealing = false;
    const atHome = h.atHome();
    let renewals = 0;
    const secondRenewal = gate();
    const signIns = h.service({
      ...atHome,
      keep: async (value, label, into) => {
        await moveHeld.opened;
        return atHome.keep(value, label, into);
      },
      use: async (input) => {
        const used = await atHome.use(input);
        if (input.use === "renew" && ++renewals === 2) secondRenewal.open();
        return used;
      },
    });
    const lockValues = sealedSignInValues(lock);
    const slowSeal: ForgeSignInValues = {
      ...lockValues,
      keep: async (value, label, into) => {
        sealing = true;
        await sealHeld.opened;
        return lockValues.keep(value, label, into);
      },
    };

    const moved = signIns.move();
    await turns(20);
    const sealed = signIns.sealForLeaving(slowSeal);
    await turns(20);
    moveHeld.open();
    await moved;
    await vi.waitFor(() => expect(sealing).toBe(true));
    // Past the token the move's renewal issued, so this request renews.
    h.later(EIGHT_HOURS_S * 1000 + 60_000);
    const asked = signIns.token(HOST);
    // The seal goes on once a renewal racing it has spent its refresh token,
    // or, where the renewal waits for the seal and so never reaches Secrets,
    // after two seconds: a Secrets use answers in tens of milliseconds, and
    // nothing marks a renewal that is waiting.
    await Promise.race([secondRenewal.opened, new Promise((resolve) => setTimeout(resolve, 2000))]);
    sealHeld.open();
    await Promise.all([sealed, asked]);

    expect(h.file().sealed).toBeDefined();
    expect(await h.hidden()).toEqual([]);
    const token = await h.service(sealedSignInValues(lock)).token(HOST);
    expect(token && github.live(token)).toBe(true);
    expect(new Set(github.refreshes).size).toBe(github.refreshes.length);
  });

  it("still seals when Secrets cannot forget the entry, and says so in the health log", async () => {
    const github = renewingGitHub({ token: "gho_from_file", refresh: "ghr_1" });
    const { h, lock } = await keptAtHome(github.provider);
    const ref = h.file().secret;
    const unforgetting = h.service({
      ...secretsSignInValues(h.secrets.restart(), sealedSignInValues(lock)),
      forget: async () => false,
    });

    await unforgetting.sealForLeaving(sealedSignInValues(lock));

    expect(h.file().sealed).toBeDefined();
    expect(h.file()).not.toHaveProperty("secret");
    expect((await h.hidden()).map((entry) => entry.ref)).toEqual([ref]);
    // A start here after a failed move forgets it.
    expect(h.store.forgetting()).toEqual([{ secret: ref }]);
    expect(readFileSync(join(h.root, "health.log"), "utf8")).toContain(
      "its Secrets entry could not be forgotten",
    );
    const token = await h.service(sealedSignInValues(lock)).token(HOST);
    expect(token && github.live(token)).toBe(true);
  });
});

/** Lets other work run for a number of event-loop turns. */
async function turns(count: number): Promise<void> {
  for (let turn = 0; turn < count; turn += 1) await new Promise((resolve) => setImmediate(resolve));
}
