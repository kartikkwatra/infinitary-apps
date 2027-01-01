import { RELEASE_REQUIREMENT } from "@shared/releaseRequirement";
import type { UpdateDownload } from "@shared/workUpdate";
import {
  CRAWL_BYTES_PER_SECOND,
  CRAWL_SECONDS,
  githubTwin,
  HOME_COPY_BYTES_PER_SECOND,
  SLEPT_SECONDS,
  TEST_AGAIN_SECONDS,
  TEST_BYTES,
  TEST_SECONDS,
  TIMES_FASTER,
} from "../update/updateSource";
import { shellWord } from "./shellWord";

export { RELEASE_REQUIREMENT };

export const UPDATE_STARTING = "infinitary:starting-update";
export const DOWNLOAD_FETCHED = "infinitary:downloaded";
export const VERIFY_MAC_APP = `/usr/bin/codesign --verify --deep --strict -R ${shellWord("=" + RELEASE_REQUIREMENT)} "$B" || exit 7`;
export const DOWNLOAD_READY = "infinitary:ready-to-update";
export const DOWNLOAD_INSTALL = "install";
/** Two minutes with no byte moving stops a download (docs/devices.md, "Downloading over the connection"). */
export const DOWNLOAD_IDLE_SECONDS = 120;

/** Runs on an older Mac too: only the instructions travel over SSH.
 * $1 is the destination, $2 the published SHA-256, $3 the HTTPS address
 * (`macDownloadWords`).
 * Optional: $4 stops it after that many seconds with no byte moving, for a
 * caller with no watch of its own - a join command, or a Mac updated over
 * the connection. $5, in seconds since 1970, is when a copy of the same app
 * from elsewhere must be able to finish instead, at $6 bytes a second: it
 * stops once the time left before $5 is no more than a copy of the stated
 * size needs at that rate - a join command, whose link lasts only so long.
 * $7 is GitHub's copy of the same file, which it goes on from when $3 crawls
 * or fails, by `downloadFromSources`' rule with `homeSends`
 * (../update/updateSource.ts): a crawl GitHub does not better ends it, so
 * the first mate's computer sends its copy.
 * Any of these stops exits 6, as a failed fetch does.
 * Only a checked, completely unpacked app is moved into the destination.
 * stdout carries byte observations, not shell output interpreted as words.
 */
// i18n-exempt: a shell script run on the other computer, never shown
export const MAC_DOWNLOAD = [
  'W="$(mktemp -d "$1/.infinitary-fetch-XXXXXX")" || exit 6',
  'P=""; T=""',
  'halt() { for p in $P $T; do kill "$p" 2>/dev/null; wait "$p" 2>/dev/null; done; P=""; T=""; }',
  'cleanup() { halt; rm -rf "$W"; }',
  "trap cleanup EXIT",
  "trap 'exit 6' HUP INT TERM PIPE",
  'F="$W/app.zip"; O="$7"; Q=0; Y=0; A=0',
  // The downloader is this shell's own child, never a function's, so a stop reaches it.
  'get() { rm -f "$F" "$W/headers"; L=0; K=""; G=0; /usr/bin/curl -q -fsSL --no-buffer --max-filesize 2147483648 --proto "=https" --proto-redir "=https" --connect-timeout 15 -D "$W/headers" -o "$F" "$1" & P=$!; }',
  'move() { halt; get "$O"; O=""; }',
  // Reset on each response: never use a redirect's Content-Length.
  `count() { N="$(stat -f %z "$F" 2>/dev/null)"; N="\${N:-0}"; [ "$N" -le 2147483648 ] || exit 6; Z="$(awk '/^HTTP/ {n=0} tolower($1)=="content-length:" {gsub("\\r", "", $2); n=$2} END {print n+0}' "$W/headers" 2>/dev/null)"; Z="\${Z:-0}"; printf "infinitary:download=%s %s\\n" "$N" "$Z" || exit 6; }`,
  // `worthMoving`: the speed here is $S, the other place's $1.
  `worth() { awk -v s="$S" -v o="$1" -v n="$N" -v z="$Z" 'BEGIN { exit !(o > 0 && o >= s * ${TIMES_FASTER} && (z <= 0 || s <= 0 || z / o < (z - n) / s)) }'; }`,
  // A download that picked up during the test is judged by its better speed.
  `judge() { e=$((D - B)); if [ "$e" -lt 1 ]; then e=1; fi; s=$(((N - C) / e)); if [ "$s" -gt "$S" ]; then S=$s; fi; if worth "$X"; then move; elif worth ${HOME_COPY_BYTES_PER_SECOND}; then exit 6; else G=$((D + ${TEST_AGAIN_SECONDS})); fi; }`,
  // The test never reads more than its bytes, even from a server that ignores the range; LC_ALL keeps its times' decimal point.
  `try() { LC_ALL=C /usr/bin/curl -q -fsSL --max-filesize ${TEST_BYTES} -r 0-${TEST_BYTES - 1} --max-time ${TEST_SECONDS} --proto "=https" --proto-redir "=https" -o /dev/null -w "%{size_download} %{time_total}" "$O" > "$W/test" & T=$!; }`,
  // Exit 28 is the test's own time limit: what arrived before it still says how fast it was.
  `tried() { wait "$T"; e=$?; T=""; X=0; if [ "$e" = 0 ] || [ "$e" = 28 ]; then X="$(LC_ALL=C awk '{ printf "%.0f", $1 / ($2 < 0.001 ? 0.001 : $2) }' "$W/test")"; X="\${X:-0}"; fi; }`,
  // $K holds "second:bytes " for each look, the oldest one CRAWL_SECONDS before the newest; a computer that slept starts it again.
  `look() { if [ $((D - A)) -gt ${SLEPT_SECONDS} ] || [ "$D" -lt "$A" ]; then K=""; fi; A=$D; K="$K$D:$N "; while r="\${K#* }"; [ -n "$r" ] && [ $((D - \${r%%:*})) -ge ${CRAWL_SECONDS} ]; do K="$r"; done; }`,
  `crawl() { look; if [ -n "$T" ]; then if ! kill -0 "$T" 2>/dev/null; then tried; judge; fi; elif [ "$D" -ge "$G" ] && [ $((D - \${K%%:*})) -ge ${CRAWL_SECONDS} ]; then r="\${K%% *}"; S=$(((N - \${r#*:}) / (D - \${r%%:*}))); if [ "$S" -lt ${CRAWL_BYTES_PER_SECOND} ]; then B=$D; C=$N; if [ -n "$O" ]; then try; else X=0; judge; fi; fi; fi; }`,
  // Seconds with nothing moving, counted once a second; a heartbeat or a move never resets them.
  'idle() { if [ "$N" -gt "$L" ]; then L=$N; Q=0; else Q=$((Q + 1)); fi; if [ -n "$1" ] && [ "$Q" -ge "$1" ]; then exit 6; fi; }',
  // After a move the size GitHub has yet to say is the one already known.
  `late() { if [ "$Z" -gt 0 ]; then Y=$Z; fi; if [ -n "$1" ] && [ "$D" -ge $(($1 - Y / \${2:-2147483647})) ]; then exit 6; fi; }`,
  'get "$3"',
  // Curl's exit 23 is this Mac's own disk, which another place would fail the same way.
  'while :; do if kill -0 "$P" 2>/dev/null; then D="$(date +%s)"; count; idle "$4"; late "$5" "$6"; crawl; sleep 1; else wait "$P"; E=$?; P=""; count; if [ "$E" = 0 ]; then break; fi; if [ "$E" = 23 ] || [ -z "$O" ]; then exit 6; fi; move; fi; done',
  `printf "${DOWNLOAD_FETCHED}\\n"`,
  'H="$(/usr/bin/shasum -a 256 "$F")" || exit 7',
  '[ "${H%% *}" = "$2" ] || exit 7',
  'mkdir "$W/unpacked" || exit 8',
  '/usr/bin/ditto -x -k "$F" "$W/unpacked" || exit 8',
  'B=""; for b in "$W/unpacked"/*.app; do B="$b"; break; done',
  '[ -d "$B" ] || exit 8',
  VERIFY_MAC_APP,
  'mv "$B" "$1/" || exit 8',
  // Each line is a whole command, so the same steps also run as one line (`oneLine`).
].join("\n");

/** The words `MAC_DOWNLOAD` takes after its name, for a download into `into`. */
export function macDownloadWords(
  into: string,
  download: UpdateDownload,
  options: { idleSeconds?: number } = {},
): string[] {
  const idle = String(options.idleSeconds ?? "");
  return [into, download.sha256, download.url, idle, "", "", githubTwin(download.url) ?? ""];
}

/** A script whose every line is a whole command, as one line: a command a person pastes in Terminal. */
export function oneLine(script: string): string {
  return script.split("\n").join("; ");
}

/** Same work-update entry point as a sent zip; failure leaves its private folder behind nowhere.
 * $1 to $3 are the update's own words, then the published SHA-256, the HTTPS address and GitHub's copy, if any.
 */
export const MAC_DOWNLOAD_UPDATE = [
  'T="$(mktemp -d -t firstmate)" || exit 3',
  "trap 'rm -rf \"$T\"' EXIT",
  "trap 'exit 6' HUP INT TERM PIPE",
  `/bin/sh -c ${shellWord(MAC_DOWNLOAD)} infinitary "$T" "$4" "$5" "" "" "" "$6" || exit $?`,
  'B=""; for b in "$T"/*.app; do B="$b"; break; done',
  '[ -d "$B" ] || exit 8',
  `printf "${DOWNLOAD_READY}\\n"`,
  "IFS= read -r C || exit 6",
  `[ "$C" = ${DOWNLOAD_INSTALL} ] || exit 6`,
  '"$B/Contents/MacOS/$(basename "$B" .app)" work update --fetched "$B" --from-home --home "$1" --device "$2" ${3:+--on-home-mac "$3"}',
].join("\n");

export function readDownloadCount(line: string): { received: number; total?: number } | null {
  const match = /^infinitary:download=(\d+) (\d+)$/.exec(line);
  if (!match) return null;
  const received = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isSafeInteger(received) || !Number.isSafeInteger(total)) return null;
  return { received, ...(total > 0 && received <= total ? { total } : {}) };
}
