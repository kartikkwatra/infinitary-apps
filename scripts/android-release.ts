/**
 * The Android app's Google Play releases (part android-release of INF-10335's approved plan;
 * docs/android.md, "Releases on Google Play"). android-release.yml runs each command:
 *
 *   resolve        the request's version, version code, source commit and mode
 *   check-bundle   the signed bundle's own facts, before Play sees it
 *   check-listing  the listing under packaging/play-store/ against Play's limits
 *   internal       Play's internal track holds the uploaded build
 *   find-listing   the reviewed listing one named capture run kept, for a request that sends only the listing
 *   commit         Play commits the edit Gradle Play Publisher left open (the upload or the listing)
 *   move           a build already on the internal track goes to the closed test or production, with no listing;
 *                  soaking, publishable, halted and resumed are the other steps to everyone
 *                  (scripts/android-release-steps.ts)
 *   dry-run        the exact requests a move sends to Play, printed and not sent
 *   tag            the source of a build Play confirmed is tagged android-v<version>
 *
 * Gradle Play Publisher uploads the bundle and the listing into an edit it leaves open; this script
 * commits that edit, reads and moves through the Android Publisher API with the service account in ANDROID_PUBLISHER_CREDENTIALS. Plain Node
 * type stripping, no install.
 */
import { execFileSync } from "node:child_process";
import { createSign } from "node:crypto";
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { releaseVersion, tagRelease } from "./phone-release.ts";

export const ANDROID_PACKAGE = "com.getinfinitary.app";
type Environment = Record<string, string | undefined>;

/** The steps a build Play holds takes from testers to everyone (scripts/android-release-steps.ts). */
export const MOVES = ["closed", "soaking", "production", "publishable", "halted", "resumed"] as const;

/** What a request asks: a new build to the internal track, one built for a first upload by hand, a move, or the listing. */
export type Mode = "upload" | "hand" | "listing" | (typeof MOVES)[number];

/** Play's track for each move: the closed test is Play's default closed track, `alpha`. */
export const MOVE_TRACKS = { closed: "alpha", production: "production" } as const;

/** Play refuses a version code above this (developer.android.com, "Version your app"). */
const LARGEST_VERSION_CODE = 2_100_000_000;

export function resolveRequest(env: Environment) {
  if (env.GITHUB_EVENT_NAME !== "workflow_dispatch" || env.GITHUB_REF !== "refs/heads/main") {
    throw new Error("Android releases and moves must be requested from main.");
  }
  const source = env.GITHUB_SHA ?? "";
  if (!/^[a-f0-9]{40}$/.test(source)) throw new Error("Missing exact source commit.");
  const move = env.MOVE ?? "none";
  // A replacement's own source, which android-fix-source.ts checks against main before anything is built.
  const fix = env.SOURCE ?? "";
  if (env.LISTING_RUN) {
    captureRun(env.LISTING_RUN);
    const build = [env.ANDROID_VERSION, env.BUILD, fix, env.THINGS_TO_TRY, env.REPLACES].some(Boolean) || env.HAND_UPLOAD === "true";
    if (build || move !== "none" || (env.CAPTAIN_CHOICE || "none") !== "none") {
      throw new Error("A listing request sends the store listing alone. Name only its capture run, and send a build in a request of its own.");
    }
    return { version: "", version_code: "", source_commit: source, mode: "listing" as Mode };
  }
  const version = releaseVersion(env.ANDROID_VERSION ?? "");
  if (fix && !/^[a-f0-9]{40}$/.test(fix)) throw new Error("Name the fix's source by its full commit id, as android-fix-source.ts printed it, or leave it empty to build main.");
  if (fix && (move !== "none" || env.HAND_UPLOAD === "true")) throw new Error("Only an upload to the internal track takes a fix's source.");
  if (move === "none") {
    // A rerun would upload the same version code again after an upload whose outcome is unknown.
    // The bundle job runs this again itself, because rerunning failed jobs keeps resolve's outputs.
    if (env.GITHUB_RUN_ATTEMPT !== "1") {
      throw new Error("An Android release cannot be rerun. Start a new request; Play keeps whatever the earlier one uploaded.");
    }
    const run = env.GITHUB_RUN_NUMBER ?? "";
    if (!/^[1-9]\d*$/.test(run) || Number(run) > LARGEST_VERSION_CODE) throw new Error("Missing valid workflow run number.");
    if (env.BUILD) throw new Error("A build number names a build to move; leave it empty to upload a new build.");
    return { version, version_code: run, source_commit: fix || source, mode: (env.HAND_UPLOAD === "true" ? "hand" : "upload") as Mode };
  }
  const mode = MOVES.find((known) => known === move);
  if (!mode) throw new Error("Move to closed or production, or to soaking, publishable, halted or resumed, or choose none to upload.");
  if (env.HAND_UPLOAD === "true") throw new Error("A move sends a build Play already holds; it uploads nothing by hand.");
  const build = env.BUILD ?? "";
  if (!/^[1-9]\d*$/.test(build) || Number(build) > LARGEST_VERSION_CODE) {
    throw new Error("Name the version code of the internal-track build to move, the run number of its upload.");
  }
  return { version, version_code: build, source_commit: source, mode: mode as Mode };
}

/** The run id a listing request names, the number at the end of the capture run's address. */
function captureRun(value: string): string {
  if (!/^[1-9]\d{0,15}$/.test(value)) throw new Error("Name the capture run by its id, the number at the end of the run's address.");
  return value;
}

/**
 * What keeps a bundle from going to Play, from its entries (`unzip -Z1`) and jarsigner's verdict.
 * The paths are where AGP writes R8's mapping and the merged Baseline Profile in a bundle.
 */
export function bundleFindings(entries: readonly string[], jarsigner: string): string[] {
  const findings: string[] = [];
  if (!/^jar verified\.$/m.test(jarsigner) || /jar is unsigned/.test(jarsigner)) {
    findings.push("The bundle is not signed with an upload key that jarsigner verifies.");
  }
  if (!entries.includes("BUNDLE-METADATA/com.android.tools.build.profiles/baseline.prof")) {
    findings.push("The bundle carries no Baseline Profile.");
  }
  // AGP writes this mapping whether or not R8 minifies, so it proves only that Play can read crash reports.
  if (!entries.includes("BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map")) {
    findings.push("The bundle carries no R8 mapping, which Play needs to read its crash reports.");
  }
  if (!entries.includes("base/manifest/AndroidManifest.xml")) findings.push("The bundle has no base module.");
  return findings;
}

function checkBundle(path: string): string {
  const entries = execFileSync("unzip", ["-Z1", path], { encoding: "utf8" }).split("\n").filter(Boolean);
  let jarsigner: string;
  try {
    jarsigner = execFileSync("jarsigner", ["-verify", path], { encoding: "utf8" });
  } catch (error) {
    jarsigner = String((error as { stdout?: string }).stdout ?? "");
  }
  const findings = bundleFindings(entries, jarsigner);
  if (findings.length > 0) throw new Error(findings.join(" "));
  return `The bundle is signed and carries its R8 mapping and Baseline Profile (${entries.length} entries).`;
}

/** Play's listing limits (support.google.com/googleplay/android-developer/answer/9859152). */
export const LISTING_LIMITS = { "title.txt": 30, "short-description.txt": 80, "full-description.txt": 4000 } as const;

/** Play folder, Android locale and catalog tag (packaging/play-store/README.md). */
export const LISTING_LANGUAGES = [
  ["en-US", "en-US", "en"], ["ar", "ar", "ar"], ["cs-CZ", "cs-CZ", "cs"], ["de-DE", "de-DE", "de"],
  ["es-ES", "es-ES", "es"], ["fr-FR", "fr-FR", "fr"], ["ja-JP", "ja-JP", "ja"],
  ["ko-KR", "ko-KR", "ko"], ["pl-PL", "pl-PL", "pl"], ["pt-BR", "pt-BR", "pt-BR"],
  ["ru-RU", "ru-RU", "ru"], ["vi", "vi", "vi"], ["zh-CN", "zh-Hans-CN", "zh-Hans"],
  ["zh-TW", "zh-Hant-TW", "zh-Hant"],
] as const;
export const LISTING_LOCALES = LISTING_LANGUAGES.map(([locale]) => locale);

const PNG = "\x89PNG\r\n\x1a\n";

/** A PNG's width, height and whether it keeps an alpha channel, from its IHDR chunk. */
export function pngFacts(bytes: Buffer): { width: number; height: number; alpha: boolean } {
  if (bytes.subarray(0, 8).toString("latin1") !== PNG || bytes.subarray(12, 16).toString("latin1") !== "IHDR") {
    throw new Error("Not a PNG.");
  }
  const colorType = bytes[25];
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), alpha: colorType === 4 || colorType === 6 };
}

export const PLAY_SCREENSHOTS = {
  "phone-screenshots": 8,
  "foldable-screenshots": 3,
  "ten-inch-screenshots": 4,
} as const;

/** The one shape Google features on phones (9:16) and on tablets (16:9), at the size the listing's pictures are drawn. */
export const PLAY_SHAPES = {
  "phone-screenshots": { width: 1080, height: 1920 },
  "ten-inch-screenshots": { width: 2560, height: 1440 },
} as const;

/** The words above the phone pictures (scripts/play-store-pictures.ts), and what Play's metadata policy keeps out of
 * them: a price or a promotion (support.google.com/googleplay/android-developer/answer/9898842). The policy is about
 * meaning, so only the English, which the other languages are written from, is read for it. */
const HEADLINES = "headlines.json";
const PRICE_WORD = /\b(free|price|sale|discount|cheap|deal|trial)\b|[$€£%]/i;

const FOLD_ASPECTS = [[1, 1], [4, 3], [10, 16]] as const;

function pictures(listings: string, locale: string, folder: string): string[] {
  const path = join(listings, locale, "graphics", folder);
  return existsSync(path) ? readdirSync(path).filter((name) => name.endsWith(".png")).map((name) => join(path, name)) : [];
}

function screenshotFacts(path: string, folder: keyof typeof PLAY_SCREENSHOTS) {
  const size = statSync(path).size;
  if (size > 8_000_000) throw new Error("a screenshot must be at most 8 MB");
  const facts = pngFacts(readFileSync(path));
  const shown = `${facts.width} by ${facts.height}${facts.alpha ? " with alpha" : ""}`;
  if (folder !== "foldable-screenshots") {
    const { width, height } = PLAY_SHAPES[folder];
    if (facts.alpha || facts.width !== width || facts.height !== height) throw new Error(`${shown}; use ${width} by ${height} without alpha`);
    return facts;
  }
  const [short, long] = [Math.min(facts.width, facts.height), Math.max(facts.width, facts.height)];
  if (facts.alpha || short < 960 || long > 3840) throw new Error(`${shown}; use sides of 960 to 3,840 pixels without alpha`);
  return facts;
}

function screenshotFindings(listings: string, locale: string, required: boolean): string[] {
  const findings: string[] = [];
  for (const [folder, count] of Object.entries(PLAY_SCREENSHOTS) as [keyof typeof PLAY_SCREENSHOTS, number][]) {
    const paths = pictures(listings, locale, folder);
    if (required && paths.length !== count) findings.push(`${locale} has ${paths.length} ${folder}; the listing needs ${count}.`);
    const ratios = new Set<string>();
    for (const path of paths) {
      try {
        const { width, height } = screenshotFacts(path, folder);
        if (folder === "foldable-screenshots") {
          const aspect = FOLD_ASPECTS.find(([w, h]) => width * h === height * w);
          if (!aspect) throw new Error(`${width} by ${height}; use 1:1, 4:3 landscape or 10:16 portrait`);
          ratios.add(aspect.join(":"));
        }
      } catch (error) {
        findings.push(`${path}: ${(error as Error).message}.`);
      }
    }
    if (required && folder === "foldable-screenshots" && paths.length === count && ratios.size !== FOLD_ASPECTS.length) {
      findings.push(`${locale} needs a 1:1 inner, 4:3 inner landscape and 10:16 outer portrait foldable screenshot.`);
    }
  }
  return findings;
}

function headlineFindings(root: string): string[] {
  const path = join(root, HEADLINES);
  if (!existsSync(path)) return [`The listing has no ${HEADLINES}.`];
  const headlines = JSON.parse(readFileSync(path, "utf8")) as Record<string, Record<string, Record<string, string>>>;
  const english = headlines["en-US"] ?? {};
  const findings: string[] = [];
  for (const locale of LISTING_LOCALES) {
    for (const [picture, lines] of Object.entries(english)) {
      for (const line of Object.keys(lines)) {
        if (!headlines[locale]?.[picture]?.[line]?.trim()) findings.push(`${locale}'s ${picture} picture is missing its ${line === "no" ? "No" : line} line.`);
      }
    }
  }
  for (const [picture, lines] of Object.entries(english)) {
    for (const words of Object.values(lines)) {
      const price = PRICE_WORD.exec(words)?.[0];
      if (price) findings.push(`The ${picture} picture says "${price}"; Play takes no price or promotion in a picture.`);
    }
  }
  if (Object.keys(english).length !== PLAY_SCREENSHOTS["phone-screenshots"]) {
    findings.push(`${HEADLINES} has words for ${Object.keys(english).length} pictures; the listing needs ${PLAY_SCREENSHOTS["phone-screenshots"]}.`);
  }
  return findings;
}

export function listingFindings(root: string, { forMove }: { forMove: boolean }): string[] {
  const findings: string[] = [];
  const listings = join(root, "listings");
  for (const locale of LISTING_LOCALES) {
    for (const [file, limit] of Object.entries(LISTING_LIMITS)) {
      const path = join(listings, locale, file);
      if (!existsSync(path)) {
        findings.push(`${locale} has no ${file}.`);
        continue;
      }
      const words = readFileSync(path, "utf8").trim();
      // Play limits characters, not UTF-8 bytes.
      const length = [...words].length;
      if (length === 0 || length > limit) findings.push(`${locale}'s ${file} has ${length} characters; Play takes 1 to ${limit}.`);
    }
  }
  findings.push(...headlineFindings(root));
  const picture = (folder: string) => pictures(listings, "en-US", folder);
  const [icon] = picture("icon");
  if (!icon) findings.push("The listing has no icon.");
  else {
    const facts = pngFacts(readFileSync(icon));
    if (facts.width !== 512 || facts.height !== 512) findings.push(`The icon is ${facts.width} by ${facts.height}; Play takes 512 by 512.`);
  }
  const [feature] = picture("feature-graphic");
  if (!feature) findings.push("The listing has no feature graphic.");
  else {
    const facts = pngFacts(readFileSync(feature));
    if (facts.width !== 1024 || facts.height !== 500 || facts.alpha) {
      findings.push(`The feature graphic is ${facts.width} by ${facts.height}${facts.alpha ? " with alpha" : ""}; Play takes 1024 by 500 without alpha.`);
    }
  }
  for (const locale of LISTING_LOCALES) findings.push(...screenshotFindings(listings, locale, forMove));
  return findings;
}

/** The artifact android-play-pictures.yml keeps a checked listing in. */
const LISTING_ARTIFACT = "play-store-listing";

type CaptureRun = {
  path?: string;
  event?: string;
  head_branch?: string | null;
  conclusion?: string | null;
  repository?: { id?: number };
  head_repository?: { id?: number } | null;
};
type CaptureArtifact = { id: number; name: string; expired: boolean; expires_at?: string | null };

/**
 * The id of the one listing a capture run kept, for the request to download and send. Only a capture someone started
 * on main counts: a pull request's run is this repository's too, and can keep any files under the same name. A
 * capture that passed and then ran again whole keeps two listings, and nothing tells which one was reviewed; one that
 * failed and passed on its rerun keeps one, since the job that keeps it runs only after every picture job passed.
 */
export async function findListing(env: Environment, request: typeof fetch = fetch): Promise<{ artifact: string; line: string }> {
  const id = captureRun(env.LISTING_RUN ?? "");
  const repository = env.GITHUB_REPOSITORY ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !env.GITHUB_TOKEN) throw new Error("Missing GITHUB_REPOSITORY or GITHUB_TOKEN.");
  const again = "Capture the listing again (android.yml from main with parts play-listing), review its pictures, and name that run.";
  const read = async (path: string) => {
    const response = await request(`${env.GITHUB_API_URL || "https://api.github.com"}/repos/${repository}/actions/runs/${id}${path}`, {
      redirect: "error", signal: AbortSignal.timeout(30_000),
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${env.GITHUB_TOKEN}`, "X-GitHub-Api-Version": "2022-11-28" },
    });
    if (response.status === 404) throw new Error(`GitHub has no run ${id}. ${again}`);
    if (!response.ok) throw new Error(`Reading capture run ${id} answered HTTP ${response.status}; nothing was sent to Play.`);
    return (await response.json()) as unknown;
  };
  const run = (await read("")) as CaptureRun;
  // GitHub documents a run's path as one that may end in "@" and a ref.
  const captured = run.path?.split("@")[0] === ".github/workflows/android.yml" && run.event === "workflow_dispatch";
  const fromMain = run.head_branch === "main" && run.repository?.id !== undefined && run.head_repository?.id === run.repository.id;
  if (!captured || !fromMain) throw new Error(`Run ${id} is not a listing capture requested from main. ${again}`);
  if (run.conclusion !== "success") throw new Error(`Capture run ${id} has not passed, so its listing is not complete. ${again}`);
  const { artifacts } = (await read(`/artifacts?name=${LISTING_ARTIFACT}&per_page=100`)) as { artifacts: CaptureArtifact[] };
  const kept = artifacts.filter((artifact) => artifact.name === LISTING_ARTIFACT);
  const [listing] = kept;
  if (!listing) throw new Error(`Run ${id} keeps no store listing: it captured none, or GitHub has already removed it. ${again}`);
  if (kept.length > 1) throw new Error(`Capture run ${id} was run again and keeps ${kept.length} listings, so which one was reviewed is unclear. ${again}`);
  if (listing.expired) {
    const day = listing.expires_at?.slice(0, 10);
    throw new Error(`The listing captured in run ${id} expired${day ? ` on ${day}` : ""}; GitHub keeps one for 14 days. ${again}`);
  }
  return { artifact: String(listing.id), line: `This request sends the listing capture run ${id} kept (artifact ${listing.id}).` };
}

type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };

/** A short-lived Android Publisher token for the service account, by Google's signed-assertion grant. */
export async function playToken(credentials: string, request: typeof fetch = fetch, now = Date.now, api: "androidpublisher" | "playdeveloperreporting" = "androidpublisher"): Promise<string> {
  let account: ServiceAccount;
  try {
    account = JSON.parse(credentials) as ServiceAccount;
  } catch {
    throw new Error("ANDROID_PUBLISHER_CREDENTIALS is not a service account's JSON key.");
  }
  if (!account.client_email || !account.private_key) throw new Error("ANDROID_PUBLISHER_CREDENTIALS is not a service account's JSON key.");
  const audience = account.token_uri ?? "https://oauth2.googleapis.com/token";
  const issued = Math.floor(now() / 1000);
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({
    iss: account.client_email,
    scope: `https://www.googleapis.com/auth/${api}`,
    aud: audience,
    iat: issued,
    exp: issued + 600,
  })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(account.private_key).toString("base64url");
  const response = await request(audience, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }),
    signal: AbortSignal.timeout(30_000),
  });
  const answer = (await response.json().catch(() => null)) as { access_token?: string } | null;
  if (!response.ok || !answer?.access_token) throw new Error(`Google refused the service account's token request with HTTP ${response.status}.`);
  return answer.access_token;
}

export type PlayCall = (method: string, path: string, body?: unknown) => Promise<unknown>;

/** Play's refusal of one call, with its HTTP status and the reason Play gave. */
export class PlayRefusal extends Error {
  readonly status: number;
  readonly reason: string;
  constructor(status: number, reason: string, what: string) {
    super(`Play answered HTTP ${status} to ${what}${reason ? `: ${reason}` : ""}.`);
    this.status = status;
    this.reason = reason;
  }
}

/** Calls under one app's Android Publisher API; Play's answer about what was asked fails the call. */
export function playCaller(token: string, request: typeof fetch = fetch): PlayCall {
  return async (method, path, body) => {
    const response = await request(`https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${ANDROID_PACKAGE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    if (!response.ok) {
      const reason = (() => {
        try {
          return (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? "";
        } catch {
          return "";
        }
      })();
      throw new PlayRefusal(response.status, reason, `${method} ${path}`);
    }
    return text ? JSON.parse(text) : null;
  };
}

export type Release = {
  name?: string;
  versionCodes?: string[];
  status?: string;
  userFraction?: number;
  releaseNotes?: { language: string; text: string }[];
};
type Track = { track?: string; releases?: Release[] };

/** Reads one track inside a throwaway edit, which is deleted again: a read never commits. */
async function readTrack(call: PlayCall, track: string): Promise<Track> {
  const edit = (await call("POST", "/edits", {})) as { id: string };
  try {
    return (await call("GET", `/edits/${edit.id}/tracks/${track}`)) as Track;
  } finally {
    await call("DELETE", `/edits/${edit.id}`);
  }
}

function holds(track: Track, versionCode: string): Release | undefined {
  return track.releases?.find((release) => release.versionCodes?.includes(versionCode));
}

/** Play's internal track holds the build in a release that reached testers (status completed). */
export async function confirmInternal(call: PlayCall, versionCode: string): Promise<string> {
  const release = holds(await readTrack(call, "internal"), versionCode);
  if (!release) throw new Error(`Play's internal track holds no release with version code ${versionCode}.`);
  if (release.status !== "completed") throw new Error(`Play's internal release of version code ${versionCode} is ${release.status ?? "without a status"}, not completed.`);
  return `Play's internal track holds version code ${versionCode} (${release.name ?? "unnamed"}), completed.`;
}

/**
 * A commit asks Play to refuse it while Google reviews earlier changes: without this, Play cancels that review
 * and sends everything for review again (edits.commit, changesInReviewBehavior). The refusal leaves the review running.
 * Only a build that replaces a stopped one cancels it (scripts/android-release-steps.ts).
 */
export const IN_REVIEW_BEHAVIOR = "ERROR_IF_IN_REVIEW";
export type ReviewBehavior = typeof IN_REVIEW_BEHAVIOR | "CANCEL_IN_REVIEW_AND_SUBMIT";

/**
 * Where Gradle Play Publisher keeps the id of the edit it opened, from the repository root. android/app/build.gradle.kts
 * sets play.commit false, so the plugin leaves that edit open here and `commit` commits it: the plugin's own commit
 * cannot name changesInReviewBehavior (it sets only changesNotSentForReview, up to its 4.1.2).
 */
export const PUBLISHER_EDIT_FILE = `android/app/build/gpp/${ANDROID_PACKAGE}.txt`;

/**
 * Commits an open edit, with IN_REVIEW_BEHAVIOR unless told otherwise; a refused commit deletes the edit, so Play keeps nothing of it.
 * `what` names the edit's change for the refusal's message.
 */
export async function commitEdit(call: PlayCall, editId: string, what: string, behavior: ReviewBehavior = IN_REVIEW_BEHAVIOR): Promise<void> {
  const commit = `/edits/${editId}:commit?changesInReviewBehavior=${behavior}`;
  try {
    try {
      await call("POST", commit);
    } catch (error) {
      // Gradle Play Publisher's rule, kept from before its commit moved here: Play refuses to send some changes for
      // review by itself and names this parameter, which leaves them for Send for review in Play Console.
      if (!(error instanceof PlayRefusal && error.status === 400 && error.reason.includes("changesNotSentForReview"))) throw error;
      await call("POST", `${commit}&changesNotSentForReview=true`);
      console.log(`Play holds ${what} without a review: press Send for review in Play Console, Publishing overview.`);
    }
  } catch (error) {
    await call("DELETE", `/edits/${editId}`).catch(() => undefined);
    const reason = error instanceof Error ? error.message : String(error);
    if (behavior !== IN_REVIEW_BEHAVIOR) throw new Error(`Play did not commit ${what}, and kept nothing of it. ${reason}`);
    throw new Error(
      `Play did not commit ${what}, and kept nothing of it. ${reason} The commit never cancels a review Google is running (${IN_REVIEW_BEHAVIOR}): if Google is reviewing earlier changes, start a new request once it decides.`,
    );
  }
}

/** The id of the edit Gradle Play Publisher left open, from its edit file. */
export function openEdit(file: string): string {
  const id = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  if (!/^[\w-]+$/.test(id)) {
    throw new Error(`Gradle Play Publisher left no open edit in ${file}, so nothing was committed; android/app/build.gradle.kts must set play.commit to false.`);
  }
  return id;
}

/**
 * Sends a build the internal track holds to the closed test or production, in the open edit its caller names, and
 * commits it. The build replaces the target track's releases. Only a build testers already had moves; any other
 * drops the edit.
 */
export async function moveBuild(call: PlayCall, editId: string, mode: "closed" | "production", versionCode: string, version: string, { releaseNotes, behavior }: { releaseNotes?: Release["releaseNotes"]; behavior?: ReviewBehavior } = {}): Promise<string> {
  const target = MOVE_TRACKS[mode];
  try {
    const internal = (await call("GET", `/edits/${editId}/tracks/internal`)) as Track;
    if (holds(internal, versionCode)?.status !== "completed") {
      throw new Error(`Play's internal track holds no completed release with version code ${versionCode}; only a build testers already had moves.`);
    }
    await call("PUT", `/edits/${editId}/tracks/${target}`, {
      track: target,
      releases: [{ name: version, versionCodes: [versionCode], status: "completed", ...(releaseNotes ? { releaseNotes } : {}) }],
    });
  } catch (error) {
    await call("DELETE", `/edits/${editId}`).catch(() => undefined);
    throw error;
  }
  await commitEdit(call, editId, `the move of version code ${versionCode} to the ${target} track`, behavior);
  return `Play committed version code ${versionCode} (${version}) on its ${target} track; Play reviews it before people get it.`;
}

function moveOf(env: Environment): (typeof MOVES)[number] {
  const mode = MOVES.find((known) => known === env.MODE);
  if (!mode) throw new Error(`Set MODE to one of ${MOVES.join(", ")}.`);
  return mode;
}

async function main() {
  const env = process.env;
  const command = process.argv[2];
  const say = (line: string) => {
    console.log(line);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  };
  if (command === "resolve") {
    const request = resolveRequest(env);
    // A step with a wrong input ends here, before any job that holds Play's credentials.
    if (request.mode !== "upload" && request.mode !== "hand" && request.mode !== "listing") (await import("./android-release-steps.ts")).stepRequest(env, request);
    const lines = Object.entries(request).map(([key, value]) => `${key}=${value}`).join("\n") + "\n";
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, lines); else process.stdout.write(lines);
    return;
  }
  if (command === "dry-run") {
    const { dryRun, stepRequest } = await import("./android-release-steps.ts");
    return say(await dryRun(stepRequest(env, { mode: moveOf(env), version: releaseVersion(env.ANDROID_VERSION ?? ""), version_code: env.VERSION_CODE ?? "" })));
  }
  if (command === "check-bundle") return say(checkBundle(resolve(process.argv[3] ?? "")));
  if (command === "check-listing") {
    const findings = listingFindings(resolve(process.argv[3] ?? "packaging/play-store"), { forMove: process.argv[4] === "--move" });
    if (findings.length > 0) throw new Error(findings.join("\n"));
    return say("The listing has every language within Play's limits and its pictures at Play's sizes.");
  }
  if (command === "find-listing") {
    const { artifact, line } = await findListing(env);
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `artifact=${artifact}\n`);
    return say(line);
  }
  if (command === "tag") {
    // tagRelease reads PHONE_VERSION; the Android tags keep their own prefix.
    return say(await tagRelease({ ...env, PHONE_VERSION: env.ANDROID_VERSION }, fetch, "android-v"));
  }
  if (command === "commit") {
    const what = { upload: "the upload", listing: "the listing" }[process.argv[3] ?? ""];
    if (!what) throw new Error("Commit the upload or the listing.");
    const file = resolve(PUBLISHER_EDIT_FILE);
    const id = openEdit(file);
    try {
      await commitEdit(playCaller(await playToken(env.ANDROID_PUBLISHER_CREDENTIALS ?? "")), id, what);
    } finally {
      // The plugin reopens an edit its folder still names, so a later publish task opens a new one only without it.
      rmSync(dirname(file), { recursive: true, force: true });
    }
    return say(`Play committed ${what} in edit ${id}.`);
  }
  const versionCode = env.VERSION_CODE ?? "";
  if (!/^[1-9]\d*$/.test(versionCode)) throw new Error("Missing VERSION_CODE.");
  const call = playCaller(await playToken(env.ANDROID_PUBLISHER_CREDENTIALS ?? ""));
  if (command === "internal") {
    say(await confirmInternal(call, versionCode));
    // Play offers no API for the pre-launch report, so the summary says where it is read.
    return say(`Play's pre-launch report for version code ${versionCode} is in Play Console, Test and release, Pre-launch report, when Google makes one; a missing report is not a pass.`);
  }
  if (command === "move") {
    const { githubRecords, runStep, stepRequest } = await import("./android-release-steps.ts");
    const request = stepRequest(env, { mode: moveOf(env), version: releaseVersion(env.ANDROID_VERSION ?? ""), version_code: versionCode });
    return say(await runStep(call, githubRecords(env), request));
  }
  throw new Error("Use resolve, check-bundle, check-listing, find-listing, commit, internal, move, dry-run or tag.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "The Android release failed.");
    process.exitCode = 1;
  });
}
