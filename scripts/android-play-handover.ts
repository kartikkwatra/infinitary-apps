/**
 * The Play handover check (docs/android.md, "Releases on Google Play"), run by android.yml's checks job:
 *
 *   node scripts/android-play-handover.ts          the plugin's handover, then the steps to everyone
 *   node scripts/android-play-handover.ts steps    the steps alone, which need no Java, Gradle or Android SDK
 *
 * The release's Play jobs let Gradle Play Publisher upload the bundle or the listing into an edit it leaves open
 * (play.commit false), and `scripts/android-release.ts commit` commits that edit; `move` sends a build in an edit of its
 * own. Each asks Play to refuse while Google reviews earlier changes, except a stopped build's replacement, which the
 * steps part covers. This runs the real plugin tasks and those real commands against a stand-in for the Android
 * Publisher API on this machine: a build alone, a listing alone, and each again while a review runs. A plugin upgrade
 * that commits the edit itself, or keeps its id elsewhere, fails here before any upload, and so does a request that
 * sends more than it names. It sends nothing to Google: the plugin and the commands reach Play's host through a proxy
 * that answers for it, and the service account's key and token are made up here.
 *
 * The steps part runs the real `move` command for every step from testers to everyone (docs/android/release-steps.md)
 * against the same stand-in, with this workflow's runs answered as GitHub lists them.
 */
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { TLSSocket } from "node:tls";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync } from "node:zlib";

// The check imports nothing from the release script and runs it as the workflow does, so what it asserts is typed here:
// the app's package (android/app/build.gradle.kts) and the value every commit must send.
const PLAY_HOST = "androidpublisher.googleapis.com";
const API = "/androidpublisher/v3/applications/com.getinfinitary.app";
const IN_REVIEW_BEHAVIOR = "ERROR_IF_IN_REVIEW";
const VERSION_CODE = 4242;
const THINGS_TO_TRY = "Join a computer|Read one long card to its end|Swipe through Home";
const REPOSITORY = "handover/handover";

export type PlayRequest = { method: string; path: string; query: URLSearchParams };
type PlayReply = { status: number; json?: unknown; location?: string };
/** What an edit holds, and what Play holds once it is committed: each language's listing and each track's releases. */
type PlayState = { listings: Record<string, unknown>; tracks: Record<string, unknown[]> };
type StandInRelease = { name?: string; versionCodes?: string[]; status?: string };
/** A build people could get from a track, newest last; a halted one gives its place to the one before. */
type Served = { code: string; name?: string; halted: boolean };

/**
 * A stand-in for Play that answers one call at a time by the Android Publisher API's reference. An account has one open
 * edit, which opening another drops. A committed edit is in review until `decide`; while one is, a commit is refused
 * and its edit stays open when it asks for that, and cancels the review when it does not (edits.commit,
 * changesInReviewBehavior). That page does not say which changes skip a review, so here none does.
 *
 * The closed test and production sit behind Managed publishing: people get a committed release only once `publish`, the
 * Console's Publish, sends every approved change at once. Google does not say whether a halt waits there too, so
 * `haltWaits` picks. A halted release stays in the track's edit beside the one served in its place, and in the list of
 * releases as published (android-publisher/tracks, "Halt a completed rollout"; applications.tracks.releases).
 */
export function standInPlay(tracks: PlayState["tracks"] = {}, { haltWaits = false }: { haltWaits?: boolean } = {}) {
  const edits: string[] = [];
  const canceled: string[] = [];
  let open: { id: string; state: PlayState } | undefined;
  let committed: PlayState = { listings: {}, tracks };
  let inReview: string | undefined;
  let unsent = false;
  let served: Record<string, Served[]> = Object.fromEntries(
    Object.entries(tracks).map(([track, releases]) => [
      track,
      (releases as StandInRelease[]).flatMap(({ name, versionCodes = [] }) => versionCodes.map((code) => ({ code: String(code), name, halted: false }))),
    ]),
  );

  const releasesOn = (state: PlayState, track: string) => (state.tracks[track] ?? []) as StandInRelease[];
  /** Applies a track's committed releases to what people get: its halts and resumes, and its new builds when `fresh`. */
  function serve(state: PlayState, track: string, fresh: boolean): void {
    const now = (served[track] ??= []);
    for (const { name, versionCodes = [], status } of releasesOn(state, track)) {
      for (const code of versionCodes.map(String)) {
        const held = now.find((build) => build.code === code);
        if (held) held.halted = status === "halted";
        else if (fresh && status === "completed") now.push({ code, name, halted: false });
      }
    }
  }
  const current = (track: string) => served[track]?.findLast((build) => !build.halted);
  /** applications.tracks.releases.list: what people get, each halted release above it, and what they do not get yet. */
  function listed(track: string) {
    const now = served[track] ?? [];
    const from = Math.max(0, now.findLastIndex((build) => !build.halted));
    const release = (code: string, state: string, name?: string) => ({
      releaseName: name, track, activeArtifacts: [{ versionCode: Number(code) }], releaseLifecycleState: `RELEASE_LIFECYCLE_STATE_${state}`,
    });
    const waiting = releasesOn(committed, track).flatMap(({ name, versionCodes = [], status }) =>
      status === "completed" ? versionCodes.map(String).filter((code) => !now.some((build) => build.code === code)).map((code) => release(code, unsent ? "NOT_SENT_FOR_REVIEW" : inReview ? "IN_REVIEW" : "APPROVED_NOT_PUBLISHED", name)) : [],
    );
    return [...waiting, ...now.slice(from).reverse().map((build) => release(build.code, "PUBLISHED", build.name))];
  }

  function commit(id: string, state: PlayState, query: URLSearchParams): PlayReply {
    if (inReview && query.get("changesInReviewBehavior") === IN_REVIEW_BEHAVIOR) {
      // Google's "Changes in review error message sample" on the edits.commit reference page.
      const message = "You already have changes in review. Cancel this review or wait for it to complete before you try again. See https://developers.google.com/android-publisher/api-ref/rest/v3/applications.tracks.releases";
      const metadata = { editId: id, method: "edits.commit", service: "androidpublisher.googleapis.com" };
      const details = [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "CHANGES_ALREADY_IN_REVIEW", domain: "googleapis.com", metadata }];
      return { status: 400, json: { error: { code: 400, message, status: "FAILED_PRECONDITION", details } } };
    }
    for (const track of ["alpha", "production"]) {
      const releases = releasesOn(state, track);
      const halted = releases.filter((release) => release.status === "halted").flatMap(({ versionCodes = [] }) => versionCodes.map(String));
      if (halted.length === 0 || releases.some((release) => release.status === "completed")) continue;
      const fallback = (served[track] ?? []).findLast((build) => !build.halted && !halted.includes(build.code));
      if (!fallback) return { status: 400, json: { error: { code: 400, message: "Only a release with a published one before it can be halted." } } };
      state.tracks[track] = [...releases, { name: fallback.name, versionCodes: [fallback.code], status: "completed" }];
    }
    if (inReview) canceled.push(inReview);
    [committed, inReview, open, unsent] = [state, id, undefined, false];
    serve(committed, "internal", true);
    if (!haltWaits) for (const track of ["alpha", "production"]) serve(committed, track, false);
    return { status: 200, json: { id } };
  }

  /** The answer to one call; undefined for a call it does not know, one on an edit that is not open included. */
  function answer(request: PlayRequest, body: string): PlayReply | undefined {
    const { method, path, query } = request;
    const api = path.startsWith("/upload") ? path.slice("/upload".length) : path;
    if (!api.startsWith(API)) return undefined;
    const rest = api.slice(API.length);
    if (method === "POST" && rest === "/edits") {
      const id = `handover-${edits.length + 1}`;
      edits.push(id);
      open = { id, state: structuredClone(committed) };
      return { status: 200, json: { id, expiryTimeSeconds: "4102444800" } };
    }
    const list = /^\/tracks\/(\w+)\/releases$/.exec(rest)?.[1];
    if (list && method === "GET") {
      const releases = listed(list);
      return releases.length === 0 ? { status: 204 } : { status: 200, json: { releases } };
    }
    const edit = /^\/edits\/([\w-]+)(.*)$/.exec(rest);
    if (!edit || !open || open.id !== edit[1]) return undefined;
    const { id, state } = open;
    const part = edit[2] ?? "";
    const sent = body ? (JSON.parse(body) as { releases?: unknown[] }) : {};
    if (part === "" && method === "GET") return { status: 200, json: { id } };
    if (part === "" && method === "DELETE") {
      open = undefined;
      return { status: 204 };
    }
    if (part === ":validate") return { status: 200, json: { id } };
    if (part === ":commit") return commit(id, state, query);
    if (part === "/details") return { status: 200, json: method === "GET" ? { defaultLanguage: "en-US" } : sent };
    if (part === "/listings" && method === "GET") return { status: 200, json: { listings: Object.values(state.listings) } };
    const language = /^\/listings\/([\w-]+)$/.exec(part)?.[1];
    if (language) {
      if (method !== "GET") state.listings[language] = sent;
      return { status: 200, json: state.listings[language] ?? {} };
    }
    if (/^\/listings\/[\w-]+\/\w+$/.test(part)) {
      if (method === "GET") return { status: 200, json: { images: [] } };
      if (method === "DELETE") return { status: 200, json: { deleted: [] } };
      return { status: 200, json: { image: { id: "1" } } };
    }
    if (part === "/tracks" && method === "GET") {
      return { status: 200, json: { tracks: Object.entries(state.tracks).map(([track, releases]) => ({ track, releases })) } };
    }
    const track = /^\/tracks\/(\w+)$/.exec(part)?.[1];
    if (track) {
      if (method !== "GET") state.tracks[track] = sent.releases ?? [];
      return { status: 200, json: { track, releases: state.tracks[track] ?? [] } };
    }
    if (part === "/bundles" && method === "POST" && query.get("uploadType") === "resumable" && !query.has("upload_id")) {
      return { status: 200, location: `https://${PLAY_HOST}${path}?${query}&upload_id=1` };
    }
    if (part === "/bundles") return { status: 200, json: { versionCode: VERSION_CODE, sha1: "0", sha256: "0" } };
    return undefined;
  }

  return {
    answer,
    /** Every edit's id, in the order they were opened. */
    edits,
    /** The reviews a commit canceled, by what was in review. */
    canceled,
    openEdit: () => open?.id,
    committed: () => committed,
    inReview: () => inReview,
    /** Play Console sends changes for review, such as a listing saved there or a commit held for it. */
    startReview: (what: string) => void ([inReview, unsent] = [what, false]),
    /** The last commit waits for Send for review in Play Console, as one sent with changesNotSentForReview does. */
    holdForSend: () => void ([inReview, unsent] = [undefined, true]),
    /** Google finishes its review. */
    decide: () => void (inReview = undefined),
    /** Someone presses Publish in Play Console: every change Google approved reaches people. */
    publish: () => {
      if (!inReview && !unsent) for (const track of ["alpha", "production"]) serve(committed, track, true);
    },
    /** Someone halts or resumes a build people have, in Play Console. */
    console: (track: string, code: string, status: "halted" | "completed") => {
      const others = releasesOn(committed, track).filter((release) => !release.versionCodes?.includes(code) && release.status === "completed");
      for (const build of served[track] ?? []) if (build.code === code) build.halted = status === "halted";
      const under = current(track);
      const before = status === "halted" && others.length === 0 && under ? [{ name: under.name, versionCodes: [under.code], status: "completed" }] : others;
      committed.tracks[track] = [{ versionCodes: [code], status }, ...(status === "halted" ? before : [])];
    },
    /** The build new phones get from a track. */
    current: (track: string) => current(track)?.code,
    /** Everything the stand-in holds, and `restore` to return to it. */
    save: () => structuredClone({ open, committed, inReview, unsent, served, canceled: [...canceled] }),
    restore: (state: { open: typeof open; committed: PlayState; inReview: string | undefined; unsent: boolean; served: Record<string, Served[]>; canceled: string[] }) => {
      ({ open, committed, inReview, unsent, served } = structuredClone(state));
      canceled.splice(0, canceled.length, ...state.canceled);
    },
  };
}

const RUNS_PATH = "/actions/workflows/android-release.yml/runs";
const noRuns = (path: string) => (path === RUNS_PATH ? { total_count: 0, workflow_runs: [] } : undefined);

/**
 * A stand-in Play behind an HTTPS proxy on this machine, which also hands out the made-up service account's token and
 * answers `github` for the paths of GitHub's API the commands read.
 */
export async function startPlay(certificate: { key: string; cert: string }, tracks: PlayState["tracks"] = {}, github: (path: string) => unknown = noRuns) {
  const requests: PlayRequest[] = [];
  const unknown: string[] = [];
  const standIn = standInPlay(tracks);
  const play = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", `https://${PLAY_HOST}`);
      const call = { method: request.method ?? "GET", path: url.pathname, query: url.searchParams };
      requests.push(call);
      // Google's Java client gzips the bodies it sends.
      const raw = Buffer.concat(chunks);
      const body = (request.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8");
      const isJson = /json/.test(request.headers["content-type"] ?? "");
      let reply: PlayReply | undefined;
      try {
        reply = standIn.answer(call, isJson ? body : "");
      } catch (error) {
        unknown.push(`${call.method} ${call.path} (${error instanceof Error ? error.message : String(error)})`);
        reply = undefined;
      }
      if (!reply) {
        if (!unknown.some((line) => line.startsWith(`${call.method} ${call.path}`))) unknown.push(`${call.method} ${call.path}`);
        response.writeHead(404, { "Content-Type": "application/json" });
        return response.end(JSON.stringify({ error: { code: 404, message: "The stand-in Play does not know this call.", errors: [{ reason: "notFound" }] } }));
      }
      response.writeHead(reply.status, {
        ...(reply.json === undefined ? {} : { "Content-Type": "application/json" }),
        ...(reply.location ? { Location: reply.location } : {}),
      });
      response.end(reply.json === undefined ? undefined : JSON.stringify(reply.json));
    });
  });
  const proxy = createServer((request, response) => {
    if (request.method === "POST" && request.url === "/token") {
      request.resume();
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ access_token: "handover-token", expires_in: 3600, token_type: "Bearer" }));
    }
    const answer = request.method === "GET" ? github(new URL(request.url ?? "/", "http://127.0.0.1").pathname.replace(`/repos/${REPOSITORY}`, "")) : undefined;
    response.writeHead(answer === undefined ? 404 : 200, { "Content-Type": "application/json" }).end(JSON.stringify(answer ?? {}));
  });
  // Play's host is answered here; Gradle's own downloads pass through unread, and no other Google API is reached.
  proxy.on("connect", (request: IncomingMessage, socket, head: Buffer) => {
    const [host = "", port = "443"] = (request.url ?? "").split(":");
    if (host === PLAY_HOST) {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      const tls = new TLSSocket(socket, { isServer: true, key: certificate.key, cert: certificate.cert });
      if (head.length > 0) tls.unshift(head);
      play.emit("connection", tls);
      return;
    }
    if (host.endsWith(".googleapis.com")) {
      socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  return {
    port: (proxy.address() as AddressInfo).port,
    requests,
    unknown,
    standIn,
    stop: () => new Promise<void>((done) => proxy.close(() => done())),
  };
}

/** A certificate for Play's host. */
export function makeCertificate(work: string) {
  execFileSync("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", `/CN=${PLAY_HOST}`,
    "-addext", `subjectAltName=DNS:${PLAY_HOST}`, "-keyout", join(work, "play.key"), "-out", join(work, "play.pem"),
  ], { stdio: "pipe" });
  return {
    key: readFileSync(join(work, "play.key"), "utf8"),
    cert: readFileSync(join(work, "play.pem"), "utf8"),
    pem: join(work, "play.pem"),
  };
}

/** A trust store that adds the certificate to the JDK's, for the plugin. */
function makeTrustStore(work: string): string {
  const javaHome = process.env.JAVA_HOME;
  if (!javaHome) throw new Error("JAVA_HOME names no JDK, whose trust store the plugin's must extend.");
  const trust = join(work, "trust.p12");
  copyFileSync(join(javaHome, "lib", "security", "cacerts"), trust);
  // The copy keeps the JDK's read-only mode, which keytool cannot write to.
  chmodSync(trust, 0o600);
  execFileSync(join(javaHome, "bin", "keytool"), [
    "-importcert", "-noprompt", "-alias", "handover-play", "-file", join(work, "play.pem"),
    "-keystore", trust, "-storepass", "changeit",
  ], { stdio: "pipe" });
  return trust;
}

/** A made-up service account whose token the stand-in on `port` hands out. */
export function makeAccount(port: number): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return JSON.stringify({
    type: "service_account",
    project_id: "handover",
    private_key_id: "handover",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
    client_email: "handover@handover.iam.gserviceaccount.com",
    client_id: "1",
    token_uri: `http://127.0.0.1:${port}/token`,
  });
}

const commits = (requests: PlayRequest[]) => requests.filter((request) => request.path.endsWith(":commit"));

const root = resolve(import.meta.dirname, "..");

/** What a release command reads besides its request: the made-up account, and Play and GitHub answered here. */
const commandEnv = (port: number, account: string, pem: string) => ({
  ...process.env,
  ANDROID_PUBLISHER_CREDENTIALS: account,
  NODE_USE_ENV_PROXY: "1",
  HTTPS_PROXY: `http://127.0.0.1:${port}`,
  NO_PROXY: "127.0.0.1,localhost",
  NODE_EXTRA_CA_CERTS: pem,
  GITHUB_API_URL: `http://127.0.0.1:${port}`,
  GITHUB_REPOSITORY: REPOSITORY,
  GITHUB_TOKEN: "handover",
  GITHUB_STEP_SUMMARY: "",
});

async function checkPlugin() {
  const work = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "play-handover-"));
  const playFolder = join(root, "android", "app", "src", "main", "play");
  if (existsSync(playFolder)) throw new Error(`${playFolder} already exists; the check writes its own listing there.`);
  const failures: string[] = [];
  const certificate = makeCertificate(work);
  const trust = makeTrustStore(work);
  const play = await startPlay(certificate);
  const { standIn } = play;
  const account = makeAccount(play.port);
  // The stand-in answers on this process's event loop, so every child runs without blocking it.
  const run = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) =>
    new Promise<number | null>((done, fail) => {
      spawn(command, args, { ...options, stdio: "inherit" }).on("error", fail).on("close", done);
    });
  const gradle = async (task: string, ...extra: string[]) => {
    const status = await run("./gradlew", [
      "--no-daemon", "--stacktrace",
      `-Dhttps.proxyHost=127.0.0.1`, `-Dhttps.proxyPort=${play.port}`,
      `-Djavax.net.ssl.trustStore=${trust}`, "-Djavax.net.ssl.trustStorePassword=changeit",
      task, `-Pinfinitary.versionCode=${VERSION_CODE}`, "-Pinfinitary.versionName=0.0.0", ...extra,
    ], { cwd: join(root, "android"), env: { ...process.env, ANDROID_PUBLISHER_CREDENTIALS: account } });
    if (status !== 0) throw new Error(`./gradlew ${task} failed against the stand-in Play.`);
  };
  const release = (command: string[], mode: string) =>
    run(process.execPath, [join(root, "scripts", "android-release.ts"), ...command], {
      cwd: root,
      env: {
        ...commandEnv(play.port, account, certificate.pem),
        // What the move job hands its command, for the build the upload put on the internal track.
        ANDROID_VERSION: "0.0.0",
        MODE: mode,
        VERSION_CODE: String(VERSION_CODE),
        ...(mode === "closed" ? { THINGS_TO_TRY } : {}),
      },
    });
  /** Play holds exactly what it held before, but for what `changed` names. */
  const holds = (what: string, before: PlayState, changed: Partial<PlayState> = {}) => {
    const wanted = {
      listings: { ...before.listings, ...changed.listings },
      tracks: { ...before.tracks, ...changed.tracks },
    };
    const held = standIn.committed();
    if (!isDeepStrictEqual(held, wanted)) failures.push(`${what}: Play holds ${JSON.stringify(held)}, not ${JSON.stringify(wanted)}.`);
  };
  /**
   * The request opens one edit and sends one commit, and leaves no edit open. Taken, its change is what Google reviews;
   * refused, the review that ran before goes on. Either way no review is canceled.
   */
  const request = async (what: string, { publish, command, mode = "", refused = false }: { publish?: () => Promise<void>; command: string[]; mode?: string; refused?: boolean }) => {
    const from = play.requests.length;
    const opened = standIn.edits.length;
    const review = standIn.inReview();
    if (publish) {
      await publish();
      if (!standIn.openEdit()) failures.push(`${what}: the plugin left no edit open.`);
      if (commits(play.requests.slice(from)).length > 0) failures.push(`${what}: the plugin committed its edit itself.`);
    }
    const status = await release(command, mode);
    if ((status !== 0) !== refused) failures.push(`${what}: android-release.ts ${command.join(" ")} ${refused ? "passed, not refused" : "failed"}.`);
    // A new edit for each request also shows the command forgot the last one, which the plugin would otherwise reopen.
    const edit = standIn.edits.at(-1);
    if (standIn.edits.length !== opened + 1) failures.push(`${what}: ${standIn.edits.length - opened} edits were opened, not one.`);
    const sent = commits(play.requests.slice(from));
    const wanted = `${API}/edits/${edit}:commit`;
    if (sent.length !== 1 || sent[0]!.path !== wanted || sent[0]!.query.get("changesInReviewBehavior") !== IN_REVIEW_BEHAVIOR) {
      failures.push(`${what}: it sent ${sent.map((call) => `${call.path}?${call.query}`).join(", ") || "no commit"}, not one commit of ${wanted} with changesInReviewBehavior=${IN_REVIEW_BEHAVIOR}.`);
    }
    if (standIn.openEdit()) failures.push(`${what}: edit ${standIn.openEdit()} is still open.`);
    const reviewed = refused ? review : edit;
    if (standIn.inReview() !== reviewed || standIn.canceled.length > 0) {
      failures.push(`${what}: Google reviews ${standIn.inReview() ?? "nothing"}, not ${reviewed}, and lost its review of ${standIn.canceled.join(", ") || "nothing"}.`);
    }
    console.log(`${what}: ${refused ? `Play refused edit ${edit}, and the review of ${standIn.inReview()} still runs` : `Play took edit ${edit}, and Google reviews it`}.`);
  };
  /** A listing in the plugin's folder, as the listing job copies it. */
  const writeListing = (words: string) => {
    const listing = join(playFolder, "listings", "en-US");
    mkdirSync(listing, { recursive: true });
    writeFileSync(join(listing, "title.txt"), "Infinitary\n");
    writeFileSync(join(listing, "short-description.txt"), "The handover check's listing.\n");
    writeFileSync(join(listing, "full-description.txt"), `${words}\n`);
  };
  try {
    // The upload and the move have no listing folder.
    const bundles = join(work, "bundle");
    mkdirSync(bundles);
    writeFileSync(join(bundles, "app-release.aab"), "a stand-in bundle");
    await request("upload", {
      publish: () => gradle(":app:publishReleaseBundle", "--artifact-dir", bundles),
      command: ["commit", "upload"],
    });
    if (!play.requests.some((call) => /^\/upload\/.*\/bundles$/.test(call.path))) failures.push("upload: the plugin uploaded no bundle.");
    const internal = standIn.committed().tracks.internal as { versionCodes?: unknown[]; status?: string }[] | undefined;
    if (!internal?.some((held) => held.status === "completed" && held.versionCodes?.map(String).includes(String(VERSION_CODE)))) {
      failures.push(`upload: Play's internal track holds ${JSON.stringify(internal ?? [])}, not a completed release of version code ${VERSION_CODE}.`);
    }

    // Google decided on the upload, or its review would refuse the move.
    standIn.decide();
    let before = structuredClone(standIn.committed());
    await request("build alone", { command: ["move"], mode: "closed" });
    const text = "Please try three things:\n1. Join a computer\n2. Read one long card to its end\n3. Swipe through Home\nIf Infinitary closes, freezes or looks wrong, post in infinitary-feedback on Discord.";
    holds("build alone", before, {
      tracks: { alpha: [{ name: "0.0.0", versionCodes: [String(VERSION_CODE)], status: "completed", releaseNotes: [{ language: "en-US", text }] }] },
    });

    // Google now reviews that build.
    before = structuredClone(standIn.committed());
    writeListing("A listing sent while Google reviews a build.");
    await request("listing during a review", {
      publish: () => gradle(":app:publishListing"),
      command: ["commit", "listing"],
      refused: true,
    });
    holds("listing during a review", before);
    // Testers get the build, which its move to production below needs.
    standIn.decide();
    standIn.publish();

    const words = "The handover check's listing, sent only to a stand-in for Play.";
    writeListing(words);
    await request("listing alone", { publish: () => gradle(":app:publishListing"), command: ["commit", "listing"] });
    const { listings } = standIn.committed();
    const sent = (listings["en-US"] as { fullDescription?: string } | undefined)?.fullDescription?.trim();
    if (sent !== words) failures.push(`listing alone: Play holds the listing "${sent}", not "${words}".`);
    holds("listing alone", before, { listings });
    rmSync(playFolder, { recursive: true, force: true });

    // Google now reviews that listing. Production lacks the build, so a move that got through would change it.
    before = structuredClone(standIn.committed());
    await request("build during a review", { command: ["move"], mode: "production", refused: true });
    holds("build during a review", before);
  } finally {
    rmSync(playFolder, { recursive: true, force: true });
    await play.stop();
    rmSync(work, { recursive: true, force: true });
  }
  if (play.unknown.length > 0) failures.push(`The stand-in Play does not know ${[...new Set(play.unknown)].join(", ")}.`);
  if (failures.length > 0) throw new Error(failures.join("\n"));
}

/**
 * Every step from testers to everyone, each the real `move` command in a process of its own, for a build 4242, its
 * replacements 4243 and 4244 and a later 4245 over a public 4241.
 */
async function checkSteps() {
  const work = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "play-steps-"));
  const HOUR = 3_600_000;
  const versions: Record<string, string> = { "4241": "0.0.9", "4242": "0.1.0", "4243": "0.1.1", "4244": "0.1.2", "4245": "0.2.0" };
  const completed = (code: string) => ({ name: versions[code], versionCodes: [code], status: "completed" });
  type StepRun = { id: number; run_number: number; display_title: string; conclusion: string | null; created_at: string; completed_at?: string };
  const runs: StepRun[] = Object.entries(versions).map(([code, version]) => ({
    id: Number(code), run_number: Number(code), display_title: `Infinitary for Android ${version} — internal track${code === "4244" ? ` from ${"a".repeat(40)}` : ""}`, conclusion: "success", created_at: new Date(0).toISOString(),
  }));
  // An upload that failed made no tag, so it takes nothing from the version's next one.
  runs.push({ ...runs.at(-2)!, id: 4240, run_number: 4240, conclusion: "failure" });
  const certificate = makeCertificate(work);
  const play = await startPlay(certificate, { internal: ["4242", "4243", "4244", "4245"].map(completed), alpha: [completed("4241")], production: [completed("4241")] }, (path) => {
    if (path === RUNS_PATH) return { total_count: runs.length, workflow_runs: runs };
    if (path === "/compare/android-v0.1.0...android-v0.1.2") return { status: "ahead", ahead_by: 2 };
    // Build 4244 is build 4243 plus one commit.
    if (path === "/compare/android-v0.1.1...android-v0.1.2") return { status: "ahead", ahead_by: 1 };
    const [, id, jobs] = /^\/actions\/runs\/(\d+)(\/jobs)?$/.exec(path) ?? [];
    const run = runs.find((known) => String(known.id) === id);
    if (!run || !jobs) return run;
    return { jobs: [{ name: "Requested Play move · Read or change the build on Play's tracks", conclusion: run.conclusion, completed_at: run.completed_at }] };
  });
  const { standIn } = play;
  const env = commandEnv(play.port, makeAccount(play.port), certificate.pem);
  const failures: string[] = [];
  /** One request; `wants` is what its answer says, and `refused` whether it must fail. */
  const ask = async (step: string, build: string, wants: string, { refused = false, ...inputs }: { refused?: boolean; [input: string]: string | boolean | undefined } = {}) => {
    const run: StepRun = {
      id: 9000 + runs.length, run_number: 9000 + runs.length, display_title: `Infinitary for Android ${versions[build]} — move build ${build} to ${step}`, conclusion: null, created_at: new Date().toISOString(),
    };
    runs.push(run);
    const from = play.requests.length;
    const said = await new Promise<{ status: number | null; text: string }>((done, fail) => {
      const child = spawn(process.execPath, [join(root, "scripts", "android-release.ts"), "move"], {
        cwd: root,
        env: { ...env, GITHUB_RUN_ID: String(run.id), ANDROID_VERSION: versions[build], MODE: step, VERSION_CODE: build, ...(step === "closed" ? { THINGS_TO_TRY } : {}), ...(inputs as Record<string, string>) },
      });
      let text = "";
      child.stdout.on("data", (chunk: Buffer) => (text += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (text += chunk.toString()));
      child.on("error", fail).on("close", (status) => done({ status, text: text.trim() }));
    });
    run.conclusion = said.status === 0 ? "success" : "failure";
    run.completed_at = new Date().toISOString();
    const sent = commits(play.requests.slice(from)).map(({ query }) => query.get("changesInReviewBehavior"));
    const what = `${step} ${build}${Object.entries(inputs).map(([name, value]) => ` ${name}=${value}`).join("")}`;
    console.log(`\n$ ${what}\n${said.status === 0 ? "passed" : "refused"}${sent.length ? `, committing with ${sent.join(", ")}` : ", committing nothing"}\n${said.text}`);
    if ((said.status !== 0) !== refused) failures.push(`${what}: ${refused ? "passed, not refused" : "failed"}.`);
    if (!said.text.includes(wants)) failures.push(`${what}: did not say "${wants}".`);
    const behavior = step === "closed" && inputs.REPLACES ? "CANCEL_IN_REVIEW_AND_SUBMIT" : IN_REVIEW_BEHAVIOR;
    if (sent.some((sentBehavior) => sentBehavior !== behavior)) failures.push(`${what}: committed with ${sent.join(", ")}, not ${behavior}.`);
    if (standIn.openEdit()) failures.push(`${what}: left an edit open.`);
    return run;
  };
  const event = (what: string, happens: () => void) => {
    happens();
    console.log(`\n> ${what}`);
  };
  /** The builds new phones get, from the closed test and from production. */
  const gives = (testers: string, everyone: string) => {
    const now = [standIn.current("alpha"), standIn.current("production")];
    console.log(`  New phones get build ${now[0]} as testers and build ${now[1]} from the public release.`);
    if (!isDeepStrictEqual(now, [testers, everyone])) failures.push(`New phones get builds ${now.join(" and ")}, not ${testers} and ${everyone}.`);
  };
  /** The reviews canceled since the last look are these alone. */
  const cancels = (...reviews: string[]) => {
    const canceled = standIn.canceled.splice(0);
    if (!isDeepStrictEqual(canceled, reviews)) failures.push(`Google lost its review of ${canceled.join(", ") || "nothing"}, not ${reviews.join(", ") || "nothing"}.`);
  };
  const decides = () => event("Google approves what it reviews.", standIn.decide);
  const publishes = () => event("Publish is pressed in Play Console.", standIn.publish);
  const publish = { CAPTAIN_CHOICE: "publish" };
  try {
    console.log("== The steps in order, each refused before its time ==");
    await ask("production", "4242", "Testers do not have build 4242", { refused: true });
    await ask("closed", "4242", "Play committed version code 4242");
    await ask("soaking", "4242", "Google has not finished reviewing it", { refused: true });
    decides();
    await ask("publishable", "4242", "Publish may be pressed now to give testers build 4242");
    publishes();
    gives("4242", "4241");
    const soaking = await ask("soaking", "4242", "Testers have build 4242");
    await ask("closed", "4243", "Build 4242 is between testers and everyone", { refused: true });
    await ask("production", "4242", "Managed publishing holds it");
    decides();
    gives("4242", "4241");
    event("23 hours pass.", () => (soaking.completed_at = new Date(Date.now() - 23 * HOUR).toISOString()));
    await ask("publishable", "4242", "Testers have had build 4242 for 23 h 0 min of 24 h", { refused: true, ...publish });
    await ask("publishable", "4242", "accepts that the testers' time is short", { CAPTAIN_CHOICE: "publish-before-testers-time" });
    event("One more hour passes.", () => (soaking.completed_at = new Date(Date.now() - 24 * HOUR).toISOString()));
    await ask("publishable", "4242", "The captain has not chosen Publish", { refused: true });
    await ask("publishable", "4242", "Publish may be pressed now for build 4242", publish);
    publishes();
    gives("4242", "4242");

    console.log("\n== A halt, a resume, and a stop made in Play Console ==");
    await ask("halted", "4242", "Play committed build 4242 as halted on alpha and production");
    gives("4241", "4241");
    await ask("production", "4242", "Build 4242 is halted", { refused: true });
    decides();
    await ask("resumed", "4242", "Play committed build 4242 as resumed");
    gives("4242", "4242");
    decides();
    event("Build 4242 is halted in Play Console.", () => standIn.console("production", "4242", "halted"));
    gives("4242", "4241");
    await ask("production", "4242", "Build 4242 is halted", { refused: true });
    event("Build 4242 is resumed in Play Console.", () => standIn.console("production", "4242", "completed"));
    await ask("production", "4242", "Everyone already has build 4242");

    console.log("\n== A stop while Google reviews, and the fix that replaces the build ==");
    event("Google starts reviewing a store listing.", () => standIn.startReview("the store listing"));
    await ask("halted", "4242", "press Halt on the release in Play Console now", { refused: true });
    await ask("closed", "4243", "The commit never cancels a review Google is running", { refused: true });
    cancels();
    event("Build 4242 is halted in Play Console.", () => ["alpha", "production"].forEach((track) => standIn.console(track, "4242", "halted")));
    gives("4241", "4241");
    await ask("closed", "4243", "Play committed version code 4243", { REPLACES: "4242" });
    cancels("the store listing");
    const notes = (standIn.committed().tracks.alpha as { releaseNotes?: { text: string }[] }[])[0]?.releaseNotes?.[0]?.text;
    console.log(`  What's new for testers: ${notes}`);
    if (!notes?.includes("1. Join a computer\n2. Read one long card to its end\n3. Swipe through Home")) failures.push("The replacement's What's new does not name the three things to try.");
    decides();
    await ask("publishable", "4243", "to give testers build 4243");
    publishes();
    gives("4243", "4241");
    await ask("soaking", "4243", "Testers have build 4243");
    await ask("production", "4243", "Managed publishing holds it");
    const review = standIn.inReview()!;
    await ask("halted", "4243", "press Halt on the release in Play Console now", { refused: true });
    cancels();
    await ask("closed", "4244", "Play committed version code 4244", { REPLACES: "4243" });
    cancels(review);
    if (JSON.stringify(standIn.committed().tracks.production).includes("4243")) failures.push("The replacement left the stopped build in the public review.");
    decides();
    await ask("publishable", "4244", "to give testers build 4244");
    publishes();
    gives("4244", "4241");
    const fixed = await ask("soaking", "4244", "Testers have build 4244");
    await ask("production", "4244", "Managed publishing holds it");
    decides();
    event("Five hours pass.", () => (fixed.completed_at = new Date(Date.now() - 5 * HOUR).toISOString()));
    await ask("publishable", "4244", "5 h 0 min of 6 h as a fix alone on build 4243", { refused: true, REPLACES: "4243", ...publish });
    event("One more hour passes.", () => (fixed.completed_at = new Date(Date.now() - 6 * HOUR).toISOString()));
    // Over build 4242 it holds two commits, so it is no fix alone of that one.
    await ask("publishable", "4244", "6 h 0 min of 24 h, not the 6 h of a fix alone", { refused: true, REPLACES: "4242", ...publish });
    await ask("publishable", "4244", "6 h 0 min of 6 h as a fix alone on build 4243", { REPLACES: "4243", ...publish });
    publishes();
    gives("4244", "4244");

    console.log("\n== A build sent to testers in Play Console ==");
    event("Build 4245 is released to testers in Play Console.", () => {
      standIn.answer({ method: "POST", path: `${API}/edits`, query: new URLSearchParams() }, "{}");
      const edit = `${API}/edits/${standIn.openEdit()}`;
      standIn.answer({ method: "PUT", path: `${edit}/tracks/alpha`, query: new URLSearchParams() }, JSON.stringify({ releases: [completed("4245")] }));
      standIn.answer({ method: "POST", path: `${edit}:commit`, query: new URLSearchParams() }, "");
    });
    decides();
    publishes();
    gives("4245", "4244");
    await ask("closed", "4245", "Testers already have build 4245");
    await ask("soaking", "4245", "Testers have build 4245");
    await ask("production", "4245", "Managed publishing holds it");
  } finally {
    await play.stop();
    rmSync(work, { recursive: true, force: true });
  }
  if (play.unknown.length > 0) failures.push(`The stand-in Play does not know ${[...new Set(play.unknown)].join(", ")}.`);
  if (failures.length > 0) throw new Error(failures.join("\n"));
}

async function main() {
  if (process.argv[2] !== "steps") await checkPlugin();
  await checkSteps();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "The Play handover check failed.");
    process.exitCode = 1;
  });
}
