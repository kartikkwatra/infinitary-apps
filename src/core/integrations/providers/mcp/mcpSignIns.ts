import { randomUUID } from "node:crypto";
import {
  type AuthProvider,
  type Client,
  SdkHttpError,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import * as m from "@shared/i18n/messages.generated";
import { INTEGRATION_KIND_NAMES, mcpOwnAppReturn } from "@shared/integrations";
import { isSlackAddress, SLACK_USER_SCOPES } from "@shared/slack";
import { isXAddress, X_SCOPES } from "@shared/x";
import { type HttpCredential, httpSecretBroker } from "../../../secrets/httpBroker";
import type { IntegrationSignInHandle } from "../../binding";
import { forgetEnded } from "../../endingKeys";
import type { IntegrationKeys } from "../../secrets";
import { givenSignIn, McpGivenApps } from "./givenApps";
import { guardedSignInFetch } from "./guardedFetch";
import type { McpIntegrationOptions } from "./mcpIntegrationOptions";
import { McpConnectError, McpSignedOutError, unavailableWords } from "./mcpRefusals";
import { addClient, exchangeForm, keptAppSignIn, ownAppOf } from "./ownApp";
import { parseRuns } from "./runs";
import {
  expiryOf,
  type McpChallenge,
  McpSignInError,
  SIGN_IN_REQUEST_MS,
  signInToServer,
} from "./signIn";
import {
  type McpEndingSignIn,
  type McpSavedServer,
  type McpSavedSignIn,
  McpSignInStore,
} from "./store";
import { xAccountOf } from "./xRow";

/** The broker that renews and revokes a server's sign-in, registered once with Secrets. */
const SIGN_IN_BROKER = "mcp-sign-in";
/** An access key this close to running out is renewed before a request. */
const RENEW_EARLY_MS = 30_000;

/**
 * One attempt's sign-in, made in the browser and not its server's yet, with
 * every access key it was given and `tried`, its record on disk until then.
 */
export type PendingSignIn = {
  record: McpSavedSignIn;
  tried: McpEndingSignIn;
  tokens: Set<string>;
};
/** A renewal running now, which answers the access key it brought, if it brought one. */
type Renewal = Promise<string | undefined>;

const isEnding = (signIn: McpSavedSignIn): signIn is McpEndingSignIn => signIn.ending !== undefined;

/** A sign-in under an id no server has, with the server it was made for, as it waits to be ended. */
const endingOf = (signIn: McpSavedSignIn, ending: McpEndingSignIn["ending"]): McpEndingSignIn => ({
  ...signIn,
  id: randomUUID(),
  ending,
});

const hostOf = (address: string): string =>
  URL.canParse(address) ? new URL(address).host : address;

export function isAddress(line: string): boolean {
  try {
    return parseRuns(line).kind === "address";
  } catch {
    return false;
  }
}

type SignInWays = {
  servers: () => readonly McpSavedServer[];
  serversReadWhole: boolean;
  nameOf: (id: string) => string;
  networkOf: (id: string) => NonNullable<McpSavedServer["network"]>;
  setHealth: (id: string, health: McpSavedServer["health"]) => void;
  reachOf: (address: string) => string;
  restrict: () => boolean;
  now: () => number;
  ownAppPort: number;
};

/**
 * The sign-ins of the servers at an address (docs/integrations.md, "MCP
 * servers that sign in"): the saved list, whose only writer this is, each
 * server's access key, in the app's memory alone, and the broker that renews,
 * trades and revokes the keys Secrets keeps for them.
 */
export function mcpSignIns(
  options: Pick<McpIntegrationOptions, "root" | "keys" | "open" | "resolve">,
  {
    servers,
    serversReadWhole,
    nameOf,
    networkOf,
    setHealth,
    reachOf,
    restrict,
    now,
    ownAppPort,
  }: SignInWays,
) {
  const signInStore = new McpSignInStore(options.root);
  // Undefined when the file is there but not a list of sign-ins: then no
  // sign-in is forgotten for seeming to have no server, and a later save
  // leaves that file as it is.
  const launchedSignIns = signInStore.read();
  // One whose server a build without sign-ins removed still has that server's
  // id: it gets one of its own, so a server added since under the same name
  // never signs in with it.
  let signIns: McpSavedSignIn[] = (launchedSignIns ?? []).map((signIn) =>
    signIn.ending || !serversReadWhole || servers().some((server) => server.id === signIn.id)
      ? signIn
      : endingOf(signIn, { name: hostOf(signIn.issuer), network: "public" }),
  );
  /** What an earlier run of the app was trying or ending as it closed (`endLeft`). */
  const left = signIns.filter(isEnding);
  let leftUnreadable = false;
  const givenApps = new McpGivenApps(options.root, () => options.keys);
  /** A sign-in just made, before its server is saved or it replaces the one before it. */
  const pendingSignIns = new Map<string, PendingSignIn>();
  /** Each signed-in server's access key, in the app's memory only. */
  const access = new Map<string, { token: string; expiresAt?: number }>();
  const renewing = new Map<string, Renewal>();
  /** How many times each server's sign-in ended or was replaced this run of the app. */
  const turns = new Map<string, number>();
  /** Which of a server's sign-ins a request begun now is made under, for `signedOut` to read its refusal by. */
  const turnOf = (id: string) => turns.get(id) ?? 0;
  /**
   * Sign-ins being ended, whose lasting key the broker revokes once more. By
   * an id of each revoke's own: two of one server's sign-ins can be forgotten
   * at once.
   */
  const forgetting = new Map<string, McpEndingSignIn>();
  /**
   * Sign-ins again with the person's own app whose code the broker trades
   * for keys, adding the app's secret kept in Secrets: the sign-in it
   * replaces, and the token address the server's documents name now.
   */
  const exchanging = new Map<string, { signIn: McpSavedSignIn; token: string }>();
  /** The network class each sign-in address the broker sends to was reached under. */
  const brokerNetworks = new Map<string, NonNullable<McpSavedServer["network"]>>();

  const saveSignIns = (next: McpSavedSignIn[]) => {
    if (launchedSignIns !== undefined) {
      // Written first: a save the disk refuses leaves the sign-ins as they were.
      signInStore.write(next);
      signIns = next;
      // One only being tried may not be kept, and the app would go with it.
      givenApps.signedIn(signIns.filter((signIn) => !isEnding(signIn)));
      return;
    }
    signIns = next;
    // A sign-in made this run stays in memory. Writing it would replace
    // every record the file held and this start could not see.
    if (!leftUnreadable) {
      leftUnreadable = true;
      console.warn("[integrations] the MCP sign-ins file could not be read; leaving it as it is");
    }
  };
  const signInOf = (id: string): McpSavedSignIn | undefined =>
    pendingSignIns.get(id)?.record ?? signIns.find((entry) => entry.id === id);

  /**
   * The sign-in ended, or a web server never signed in to asked for one:
   * the row says so, and every request refuses until the person signs in.
   * A request begun in an earlier `turn` was refused under a sign-in since
   * replaced, which says nothing of the one in its place: it alone refuses.
   */
  const signedOut = (id: string, turn: number | undefined): McpConnectError => {
    if (turnOf(id) !== turn) return new McpConnectError(m.integrationsMcpEditChanged());
    access.delete(id);
    setHealth(id, "needs_reauth");
    return new McpSignedOutError(
      signInOf(id)
        ? `${nameOf(id)} is signed out. Sign in again in Settings → Integrations.`
        : `${nameOf(id)} asks for a sign-in. Sign in to it in Settings → Integrations.`,
    );
  };

  /** A saved web server that has not signed in: one whose request is refused for want of a key asks for a sign-in (#1613). */
  const signsInFirst = (id: string): boolean => {
    const server = servers().find((entry) => entry.id === id);
    return server !== undefined && !signInOf(id) && isAddress(server.runs);
  };

  /**
   * A 401 that ends a request: from a signed-in server even with a key
   * just renewed, or from a saved web server that has no sign-in. Either
   * way the request, begun in `turn`, never reached the tool.
   */
  const signedOutBy = (
    id: string,
    error: unknown,
    turn: number | undefined,
  ): McpConnectError | undefined => {
    if (error instanceof McpSignedOutError) return error;
    if (!signInOf(id) && !signsInFirst(id)) return undefined;
    if (
      error instanceof UnauthorizedError ||
      (SdkHttpError.isInstance(error) && error.status === 401)
    )
      return signedOut(id, turn);
    return undefined;
  };

  /** Two servers sending to one sign-in address under different classes: the strictest. */
  const sendsUnder = (url: string, network: NonNullable<McpSavedServer["network"]>) => {
    const href = new URL(url).href;
    const sent = brokerNetworks.get(href);
    brokerNetworks.set(href, sent && sent !== network ? "public" : network);
  };

  let signInRegistered = false;
  /**
   * The sign-in broker: a server's lasting key, in the renewal's
   * refresh_token field or the revocation's token field, sent to the token
   * or revocation address its sign-in named and nowhere else, with the
   * client's own key where the sign-in gave one; and, signing in again with
   * the person's own app, that app's kept secret added to the code's trade
   * for keys, sent only to the token address saved with the sign-in.
   * Signing in to the server in Settings is the consent, so it declares the
   * app's own sign-in and Secrets runs each renewal, each such trade and the
   * revoke at removal without asking (docs/secrets.md, "App sign-ins").
   */
  const registerSignIn = (keys: IntegrationKeys) => {
    if (signInRegistered) return;
    signInRegistered = true;
    keys.registerBroker(
      httpSecretBroker({
        id: SIGN_IN_BROKER,
        label: `${INTEGRATION_KIND_NAMES.mcp} sign-in`,
        signIn: true,
        resolve: (input) => {
          if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
          const { server: id, op } = input;
          if (typeof id !== "string") return undefined;
          if (op === "exchange") return exchangeRequest(id, input.form);
          if (op !== "renew" && op !== "revoke") return undefined;
          // A renewal sent only once its sign-in ended would spend the key of the one in its place.
          if (op === "renew" && input.turn !== turnOf(id)) return undefined;
          // Only a sign-in this binding holds; never a reference a caller made up.
          const held = forgetting.get(id);
          const signIn = op === "renew" ? signInOf(id) : held;
          const url = op === "renew" ? signIn?.token : signIn?.revoke;
          if (!signIn?.key || !url) return undefined;
          const { name, network } = held?.ending ?? { name: nameOf(id), network: networkOf(id) };
          const form: Record<string, string> =
            op === "renew"
              ? {
                  grant_type: "refresh_token",
                  ...(signIn.resource ? { resource: signIn.resource } : {}),
                }
              : { token_type_hint: "refresh_token" };
          const credentials: Record<string, HttpCredential> = {
            refresh: {
              ref: signIn.key,
              delivery: { kind: "form", name: op === "renew" ? "refresh_token" : "token" },
            },
          };
          addClient(signIn, form, credentials);
          sendsUnder(url, network);
          return {
            url,
            method: "POST",
            headers: { accept: "application/json" },
            form,
            credentials,
            operation:
              op === "renew"
                ? m.integrationsMcpRenewOperation({ name })
                : m.integrationsMcpRevokeOperation({ name }),
            read: false,
            result:
              op === "renew"
                ? m.integrationsMcpRenewResult({ name })
                : m.integrationsMcpRevokeResult(),
          };
        },
        send: (url, init) =>
          guardedSignInFetch(
            brokerNetworks.get(url) ?? "public",
            options.resolve,
            restrict(),
          )(url, {
            ...init,
            signal: AbortSignal.timeout(SIGN_IN_REQUEST_MS),
          }),
      }),
    );
  };

  /**
   * The code a sign-in again with the person's own app brought back, traded
   * for keys with the app's secret from Secrets: only for a sign-in again
   * this binding is making, only the fields such a trade sends, only back to
   * its own return address, and only at the token address saved with the
   * sign-in it replaces, whatever the server's documents name now.
   */
  const exchangeRequest = (id: string, sent: unknown) => {
    const held = exchanging.get(id);
    const form = held && exchangeForm(sent, held.signIn, mcpOwnAppReturn(ownAppPort), held.token);
    if (!held || !form) return undefined;
    const credentials: Record<string, HttpCredential> = {};
    addClient(held.signIn, form, credentials);
    const name = nameOf(id);
    sendsUnder(held.token, networkOf(id));
    return {
      url: held.token,
      method: "POST",
      headers: { accept: "application/json" },
      form,
      credentials,
      operation: m.integrationsMcpSignInOperation({ name }),
      read: false,
      result: m.integrationsMcpSignInResult({ name }),
    };
  };

  /**
   * A sign-in again with the person's own app: its code traded for keys
   * through Secrets, which adds the app's secret the person gave at first.
   */
  const exchangeKept = async (
    id: string,
    name: string,
    held: { signIn: McpSavedSignIn; token: string },
    form: URLSearchParams,
  ): Promise<Response> => {
    const keys = options.keys;
    if (!keys?.shown())
      throw new McpSignInError(
        `${name} keeps its app's secret in Secrets, which this computer does not offer.`,
      );
    registerSignIn(keys);
    exchanging.set(id, held);
    try {
      const used = await keys.use({
        id: randomUUID(),
        reason: m.integrationsMcpSignInReason({ name }),
        broker: SIGN_IN_BROKER,
        input: { server: id, op: "exchange", form: Object.fromEntries(form) },
      });
      if (used.state === "completed" && used.result instanceof Response) return used.result;
      throw new McpSignInError(
        used.state === "unavailable"
          ? `${name} could not finish its sign-in: ${unavailableWords(used.why, name, "sign-in")}`
          : `${name} could not finish its sign-in with your app's secret.`,
      );
    } finally {
      if (exchanging.get(id) === held) exchanging.delete(id);
    }
  };

  /**
   * Trade a server's lasting key for a new access key, inside Secrets; one
   * renewal of a sign-in at a time. One whose sign-in ended meanwhile changes
   * nothing of the server's: what it brought is `forgetSignIn`'s, which waits
   * for it.
   */
  const renew = (id: string): Renewal => {
    const running = renewing.get(id);
    if (running) return running;
    const turn = turnOf(id);
    const unavailable = () => {
      if (turnOf(id) === turn) setHealth(id, "unavailable");
    };
    const made: Renewal = (async () => {
      const signIn = signInOf(id);
      const name = nameOf(id);
      if (!signIn?.key) throw signedOut(id, turn);
      const keys = options.keys;
      if (!keys?.shown())
        throw new McpConnectError(
          `${name} keeps its sign-in in Secrets, which this computer does not offer, so it cannot connect here.`,
        );
      registerSignIn(keys);
      const used = await keys.use({
        id: randomUUID(),
        reason: m.integrationsMcpRenewReason({ name }),
        broker: SIGN_IN_BROKER,
        input: { server: id, op: "renew", turn },
      });
      if (used.state === "unavailable") {
        unavailable();
        throw new McpConnectError(
          `${name} could not renew its sign-in: ${unavailableWords(used.why, name, "sign-in")}`,
        );
      }
      const response = used.state === "completed" ? used.result : undefined;
      if (!(response instanceof Response)) {
        unavailable();
        throw new McpConnectError(`Could not reach ${name}'s sign-in to renew it.`);
      }
      const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      const token =
        typeof body.access_token === "string" && body.access_token ? body.access_token : undefined;
      if (!response.ok || !token) {
        // The sign-in refused the lasting key or the client itself: signed out there, or revoked.
        if (response.status === 400 || response.status === 401) throw signedOut(id, turn);
        unavailable();
        throw new McpConnectError(`${name}'s sign-in did not renew (status ${response.status}).`);
      }
      if (turnOf(id) === turn) {
        const expiresAt = expiryOf(body.expires_in, now());
        access.set(id, { token, ...(expiresAt !== undefined ? { expiresAt } : {}) });
        pendingSignIns.get(id)?.tokens.add(token);
      }
      // A new lasting key replaces the old one in place, under its reference.
      if (typeof body.refresh_token === "string" && body.refresh_token)
        await keys.keepHidden({
          ref: signIn.key,
          label: `${name} sign-in`,
          value: Buffer.from(body.refresh_token, "utf8"),
        });
      return token;
    })().finally(() => {
      if (renewing.get(id) === made) renewing.delete(id);
    });
    renewing.set(id, made);
    return made;
  };

  /**
   * The key a signed-in server's requests carry: renewed before it runs
   * out, and once more when the server refuses it; a refusal after that is
   * the transport's, which `signedOutBy` reads as signed out. It serves the
   * sign-in held as it was made: a request begun under one since replaced
   * refuses, for the yes that let it go ended with that sign-in.
   */
  const authOf = (id: string): AuthProvider & { signedOut: () => McpConnectError } => {
    const turn = turnOf(id);
    const held = () => {
      if (turnOf(id) !== turn) throw new McpConnectError(m.integrationsMcpEditChanged());
      return access.get(id);
    };
    return {
      token: async () => {
        const key = held();
        if (!key || (key.expiresAt !== undefined && key.expiresAt - now() < RENEW_EARLY_MS))
          await renew(id);
        return held()?.token;
      },
      onUnauthorized: async () => {
        held();
        access.delete(id);
        await renew(id);
      },
      signedOut: () => signedOut(id, turn),
    };
  };

  /**
   * Tell the server's sign-in to forget a sign-in, as far as it offers and
   * can be reached, then forget its keys here either way. Each access key
   * still in memory is revoked by itself, and the lasting key through Secrets,
   * once a `renewal` still running has brought its last ones. Its record goes
   * last, and only when no key of it is left: one Secrets cannot forget now
   * is asked again at the next start (`endLeft`).
   */
  const forgetSignIn = async (
    signIn: McpEndingSignIn,
    given: Iterable<string> = [],
    renewal?: Renewal,
  ) => {
    const keys = options.keys;
    const { name, network } = signIn.ending;
    const tokens = new Set(given);
    const brought = await renewal?.catch(() => undefined);
    if (brought) tokens.add(brought);
    if (signIn.revoke) {
      for (const token of signIn.clientAuth === "none" ? tokens : [])
        await guardedSignInFetch(
          network,
          options.resolve,
          restrict(),
        )(signIn.revoke, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            token,
            token_type_hint: "access_token",
            client_id: signIn.clientId,
          }).toString(),
          signal: AbortSignal.timeout(SIGN_IN_REQUEST_MS),
        }).catch(() => undefined);
      if (signIn.key && keys?.shown()) {
        registerSignIn(keys);
        const revoke = randomUUID();
        forgetting.set(revoke, signIn);
        await keys
          .use({
            id: randomUUID(),
            reason: m.integrationsMcpRevokeReason({ name }),
            broker: SIGN_IN_BROKER,
            input: { server: revoke, op: "revoke" },
          })
          .catch(() => undefined);
        forgetting.delete(revoke);
      }
    }
    // The client's key last, since two sign-ins can share it (`forgetEnded`).
    await forgetEnded(
      keys,
      [signIn.key, signIn.clientKey],
      (ref) => stillNamed(ref, signIn),
      () => {
        if (signIns.some((entry) => entry.id === signIn.id))
          saveSignIns(signIns.filter((entry) => entry.id !== signIn.id));
      },
    );
  };

  /** End what an earlier run of the app was still trying or ending as it closed. */
  const endLeft = async () => {
    await Promise.all(left.splice(0).map((signIn) => forgetSignIn(signIn)));
  };

  /**
   * A Secrets entry a sign-in other than `but` still names, such as the
   * person's own app's secret, which a sign-in again shares with the one it
   * replaces.
   */
  const stillNamed = (ref: string, but?: McpSavedSignIn) =>
    givenApps.names(ref) ||
    signIns.some((entry) => entry.id !== but?.id && (entry.key === ref || entry.clientKey === ref));

  /** Who a sign-in at X's address is, read once as it is made, kept as the row's account. */
  const noteWho = async (id: string, url: string, link: { client: Client }) => {
    const pending = pendingSignIns.get(id);
    if (!pending || !isXAddress(url)) return;
    const account = await xAccountOf(link.client);
    // In place: the attempt that made this record knows it by identity once it is saved (`dropPending`).
    if (account && pendingSignIns.get(id) === pending) pending.record.account = account;
  };

  /** Another row's kept app, which only a server at the same address may use again. */
  const keptAppAt = (from: string, url: string): McpSavedSignIn => {
    const signIn = keptAppSignIn(from, url, signIns, servers());
    if (signIn) return signIn;
    throw new McpConnectError(
      "That app is not kept here for this server. Paste the app's Client ID instead.",
    );
  };

  /**
   * Sign in to the server saved at `url` in the person's browser, keep its keys -
   * the lasting key and any client key in Secrets, the access key in
   * memory - and hold the sign-in as pending under `as` until it is saved.
   * It answers this attempt's own sign-in, which `dropPending` undoes.
   */
  const signInFor = async (
    id: string,
    name: string,
    url: string,
    network: NonNullable<McpSavedServer["network"]>,
    challenge: McpChallenge,
    handle: IntegrationSignInHandle,
    /** The sign-in with the person's own app this one replaces, whose app it uses again. */
    earlier?: McpSavedSignIn,
    /** An id of its own for one that would replace `id`'s, which serves until then (`takePlace`). */
    as = id,
  ): Promise<PendingSignIn> => {
    const open = options.open;
    const keys = options.keys;
    if (!open || !keys?.shown())
      throw new McpConnectError(
        `${name} asks for a sign-in, which Infinitary keeps in Secrets. Secrets is not offered on this computer.`,
      );
    const choice = handle.app;
    // Another row's app, used again for a second account: only one this
    // binding keeps for a server at the same address, whose saved token
    // address alone then receives the app's secret (`exchangeRequest`).
    const reused = choice && "keptFrom" in choice ? keptAppAt(choice.keptFrom, url) : undefined;
    const given = choice
      ? undefined
      : givenApps.of(
          servers().some((entry) => entry.id === id) ? id : undefined,
          new URL(url).href,
        );
    const again =
      reused ?? (given ? givenSignIn(id, given) : earlier?.ownApp ? earlier : undefined);
    const app = ownAppOf(
      choice && "clientId" in choice ? choice : undefined,
      again,
      (signIn, token, form) => exchangeKept(id, name, { signIn, token }, form),
    );
    const issued = await signInToServer({
      name,
      server: reachOf(url),
      network,
      challenge,
      signal: handle.signal,
      now,
      ...(options.resolve ? { resolve: options.resolve } : {}),
      restrictLoopback: restrict(),
      ...(app ? { app } : {}),
      appPort: ownAppPort,
      ...(isSlackAddress(url)
        ? { declared: SLACK_USER_SCOPES }
        : isXAddress(url)
          ? { declared: X_SCOPES }
          : {}),
      open: async (page, to, tokenHost) => {
        await open(page, to);
        handle.opened({ page, ...(tokenHost ? { tokenHost } : {}), again: () => open(page, to) });
      },
    });
    const { refreshToken, clientSecret } = issued;
    const reserve = (label: string) => keys.reference(label).catch(() => undefined);
    const key = refreshToken ? await reserve(`${name} sign-in`) : undefined;
    const clientKey = clientSecret ? await reserve(`${name} sign-in app`) : undefined;
    // A sign-in again with the person's app shares its secret's entry with the one it replaces.
    const appKey = app?.kept ? again?.clientKey : clientKey;
    const record: McpSavedSignIn = {
      id,
      ...issued.facts,
      ...(appKey ? { clientKey: appKey } : {}),
      ...(key ? { key } : {}),
      signedInAt: now(),
      ...(app ? { ownApp: true as const } : {}),
      ...(app?.kept && again?.rawKey ? { rawKey: true as const } : {}),
    };
    const tried = endingOf(record, { name, network });
    const tokens = new Set([issued.accessToken]);
    const keep = async (ref: string | undefined, label: string, value: string) => {
      if (ref && (await keys.keepHidden({ ref, label, value: Buffer.from(value, "utf8") }))) return;
      throw new McpConnectError(
        "Infinitary keeps a server's sign-in in Secrets, which is locked, not set up or cannot open now. Unlock or set it up in Settings → Secrets.",
      );
    };
    let unsaved: { error: unknown } | undefined;
    try {
      // Before its keys: closing the app from here on leaves them to the next start (`endLeft`).
      try {
        saveSignIns([...signIns, tried]);
      } catch (error) {
        // Kept all the same, for the revoke below: a server that gave the client a key takes the
        // lasting one back only with it, which Secrets adds.
        unsaved = { error };
      }
      // Revoked by itself until Secrets has it.
      if (refreshToken) tokens.add(refreshToken);
      // The client's key first: the server takes back the lasting one only with it.
      if (clientSecret)
        await keep(
          clientKey,
          `${name} sign-in app`,
          issued.facts.clientAuth === "client_secret_basic"
            ? Buffer.from(`${issued.facts.clientId}:${clientSecret}`, "utf8").toString("base64")
            : clientSecret,
        );
      if (refreshToken) {
        await keep(key, `${name} sign-in`, refreshToken);
        tokens.delete(refreshToken);
      }
      if (unsaved) throw unsaved.error;
      // An attempt whose wait ended while it kept its keys keeps none of them.
      handle.signal.throwIfAborted();
    } catch (error) {
      await forgetSignIn(tried, tokens);
      throw error;
    }
    const made = { record, tried, tokens };
    pendingSignIns.set(as, made);
    access.set(as, {
      token: issued.accessToken,
      ...(issued.expiresAt !== undefined ? { expiresAt: issued.expiresAt } : {}),
    });
    return made;
  };

  /**
   * End `id`'s sign-in, made for `server`, with `made` in its place if there
   * is one, in one step no request comes between, and answer the one that
   * ended with what else `forgetSignIn` takes: its access key and the renewal
   * of it still running. The same save keeps its record as one still to be
   * ended, which it is until that is through, whenever the app closes.
   */
  const endSignIn = (id: string, server: McpEndingSignIn["ending"], made?: PendingSignIn) => {
    const signIn = signIns.find((entry) => entry.id === id);
    const ended = signIn && endingOf(signIn, server);
    const key = access.get(id);
    const renewal = renewing.get(id);
    if (ended || made)
      saveSignIns([
        ...signIns.filter((entry) => entry.id !== id && entry.id !== made?.tried.id),
        ...[made?.record, ended].filter((entry) => entry !== undefined),
      ]);
    turns.set(id, turnOf(id) + 1);
    access.delete(id);
    renewing.delete(id);
    return ended && { signIn: ended, tokens: key ? [key.token] : [], renewal };
  };

  /** Put `made`, the sign-in tried under `as`, in the place of its server's, which it answers as `endSignIn` does. */
  const takePlace = (as: string, made: PendingSignIn) => {
    const { id } = made.record;
    const replaced = endSignIn(id, made.tried.ending, made);
    const key = access.get(as);
    if (key) access.set(id, key);
    pendingSignIns.delete(as);
    access.delete(as);
    return replaced;
  };

  /**
   * Save the sign-in a server being added as `id` was tried with, if it asked
   * for one, as that server's own, then the server itself with `save`. A
   * server the disk refuses leaves the sign-in one being tried, for
   * `dropPending` to end.
   */
  const takeFirst = (id: string, save: () => void) => {
    const made = pendingSignIns.get(id);
    const without = (one: McpSavedSignIn) => signIns.filter((entry) => entry.id !== one.id);
    if (made) saveSignIns([...without(made.tried), made.record]);
    try {
      save();
    } catch (error) {
      if (made) saveSignIns([...without(made.record), made.tried]);
      throw error;
    }
    pendingSignIns.delete(id);
  };

  /**
   * An attempt's sign-in, held as pending under `as`, that did not lead to a
   * working server: the server forgets it too, with every access key it gave
   * it - one a list refused may still work elsewhere. A renewal still running
   * ends first, for it would keep a key here after this forgot them.
   */
  const dropPending = async (as: string, mine: PendingSignIn | undefined) => {
    if (!mine || signIns.includes(mine.record)) return;
    await renewing.get(as)?.catch(() => undefined);
    pendingSignIns.delete(as);
    access.delete(as);
    await forgetSignIn(mine.tried, mine.tokens);
  };

  return {
    signIns: (): readonly McpSavedSignIn[] => signIns,
    signInsReadWhole: launchedSignIns !== undefined,
    saveSignIns,
    endLeft,
    signInOf,
    pendingSignIns,
    access,
    turnOf,
    signedOut,
    signedOutBy,
    authOf,
    forgetSignIn,
    noteWho,
    signInFor,
    endSignIn,
    takePlace,
    takeFirst,
    dropPending,
    /** The renewal of a server's access key running now, if any. */
    renewal: (id: string) => renewing.get(id),
    givenApps,
    stillNamed,
  };
}
