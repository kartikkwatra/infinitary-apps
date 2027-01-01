import { deepEqual, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { ListedAdds, ListedHolds, Listing } from "../../src/shared/listings";
import { scratchDir } from "../helpers/scratchDirs";

/**
 * What a listed panel and runbook need around the app: their author's
 * GitHub repository and the public index, both on this computer. The app
 * still names the author's https://github.com address everywhere; the
 * launch's own git settings send that address to the local copy
 * (`redirectGitClones`), and `INFINITARY_LISTINGS_URL` names the index.
 */

export const AUTHOR = "ana-r";
const REPOSITORY = `https://github.com/${AUTHOR}/desk`;

/** What the listed runbook's guide says. */
export const NOTES_GUIDE =
  "When the captain asks for standup notes, gather what each task did yesterday into one note.";

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", ["-C", dir, "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
  }).trim();

/** The sample clock panel and a small runbook, each in a folder of one repository of its author's. */
export function authorRepository() {
  const local = scratchDir("infinitary-listed-author-");
  git(local, "init", "--quiet", "--initial-branch=main");
  git(local, "config", "user.name", "Ana");
  git(local, "config", "user.email", "ana@example.invalid");
  const clock = join(local, "tokyo-clock");
  cpSync(join(process.cwd(), "tests/fixtures/personal-skills/tokyo-clock"), clock, {
    recursive: true,
  });
  const manifest = JSON.parse(readFileSync(join(clock, "manifest.json"), "utf8"));
  writeFileSync(
    join(clock, "manifest.json"),
    JSON.stringify({ ...manifest, name: "Ana", version: "1.0.0", reads: ["tasks.board"] }),
  );
  const notes = join(local, "standup-notes");
  mkdirSync(notes);
  writeFileSync(
    join(notes, "runbook.json"),
    JSON.stringify({
      id: "standup-notes",
      name: "Standup notes",
      description: "Gathers what each task did yesterday into one morning note.",
      author: "Ana",
      version: "1.0.0",
      firstmate: "guide.md",
    }),
  );
  writeFileSync(join(notes, "guide.md"), `${NOTES_GUIDE}\n`);
  const commit = (message: string) => {
    git(local, "add", ".");
    git(local, "commit", "--quiet", "-m", message);
    return git(local, "rev-parse", "HEAD");
  };
  const listed = commit("Share the clock and the notes");
  return { local, address: REPOSITORY, commit, listed };
}

export function listing(change: Partial<Listing> & Pick<Listing, "id" | "kind">): Listing {
  return {
    name: "Tokyo clock",
    description: "The time in Tokyo, beside your own.",
    author: AUTHOR,
    repository: REPOSITORY,
    repositoryId: 123_456_789,
    folder: change.id,
    license: "MIT",
    versions: [],
    ...change,
  };
}

/** The kept copy is the listed commit's folder, byte for byte. */
export function expectListedFiles(userDataDir: string, id: string, local: string, commit: string) {
  const kept = join(userDataDir, "plugins", id);
  const names = execFileSync("git", ["-C", local, "ls-tree", "--name-only", `${commit}:${id}`], {
    encoding: "utf8",
  })
    .trim()
    .split("\n");
  deepEqual(readdirSync(kept).sort(), names.sort());
  for (const name of names)
    ok(
      readFileSync(join(kept, name)).equals(
        execFileSync("git", ["-C", local, "show", `${commit}:${id}/${name}`]),
      ),
      name,
    );
}

/** What the registry writes beside its index: how often each item was added, and what each holds. */
export type RegistryFacts = {
  adds?: Record<string, ListedAdds>;
  holds?: Record<string, ListedHolds>;
};

/** One picture as the registry's `details.json` records it. */
const recorded = (theme: "dark" | "light", bytes: Buffer) => ({
  path: `preview-${theme}.png`,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  bytes: bytes.length,
  width: bytes.readUInt32BE(16),
  height: bytes.readUInt32BE(20),
});

/**
 * The public index, as the registry branch serves it, with every request it was sent. The files
 * beside it answer as GitHub does for ones the branch does not have, until `tell` or `draw` gives them;
 * under `files/` stand the authors' own files as GitHub's file host serves them.
 */
export async function standInIndex(listings: Listing[], facts: RegistryFacts = {}) {
  const requests: { method?: string; url?: string; headers: IncomingHttpHeaders }[] = [];
  let served = listings;
  let told = facts;
  const items: unknown[] = [];
  const fileAt = (url: string | undefined): unknown => {
    if (url === "/index.json") return { version: 1, listings: served };
    if (url === "/adds.json" && told.adds)
      return {
        version: 1,
        through: "2026-12-26",
        items: Object.entries(told.adds).map(([id, adds]) => ({ id, ...adds })),
      };
    if (url === "/details.json" && (told.holds || items.length > 0))
      return {
        version: 1,
        items: [
          ...Object.entries(told.holds ?? {}).map(([id, holds]) => ({
            ...{ id, ...holds },
            commit: served.find((one) => one.id === id)?.versions.at(-1)?.commit,
          })),
          ...items,
        ],
      };
  };
  let failing = false;
  let held: Promise<void> | undefined;
  const files = new Map<string, Buffer>();
  /** An author's own file at the item's newest listed commit, as GitHub's file host serves it. */
  const put = (item: Listing, name: string, bytes: Buffer) => {
    const commit = item.versions.at(-1)?.commit;
    const folder = item.folder ? `${item.folder}/` : "";
    const at = `/files/${new URL(item.repository).pathname.slice(1)}/${commit}/${folder}`;
    files.set(`${at}${name}`, bytes);
  };
  const server = createServer(async (request, response) => {
    requests.push({ method: request.method, url: request.url, headers: request.headers });
    await held;
    if (failing) {
      response.writeHead(503).end();
      return;
    }
    if (request.url?.startsWith("/files/")) {
      const file = files.get(request.url);
      response.writeHead(file ? 200 : 404).end(file);
      return;
    }
    const file = fileAt(request.url);
    if (!file) {
      response.writeHead(404).end();
      return;
    }
    const body = JSON.stringify(file);
    // GitHub names each version of the file, and sends none a reader already holds.
    const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
    if (request.headers["if-none-match"] === etag) {
      response.writeHead(304, { ETag: etag }).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", ETag: etag }).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/index.json`,
    requests,
    serve: (next: Listing[]) => {
      served = next;
    },
    tell: (next: RegistryFacts) => {
      told = next;
    },
    put,
    /** Records a panel's pictures; `held` is what its author's repository answers in their place. */
    draw: (
      item: Listing,
      pictures: { dark: Buffer; light: Buffer },
      held: { dark?: Buffer; light?: Buffer } = pictures,
    ) => {
      const commit = item.versions.at(-1)?.commit;
      items.push({
        id: item.id,
        commit,
        pictures: (["dark", "light"] as const).map((theme) => recorded(theme, pictures[theme])),
      });
      for (const theme of ["dark", "light"] as const) {
        const file = held[theme];
        if (file) put(item, `preview-${theme}.png`, file);
      }
    },
    /** Out of reach, or back. */
    fail: (now: boolean) => {
      failing = now;
    },
    /** Answers nothing until the returned call. */
    hold: () => {
      let release = () => {};
      held = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        held = undefined;
        release();
      };
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/**
 * The add counter on this computer, with every byte it was sent after each request's own address.
 * Diagnostics goes to the same place, which is what lets a run send anything at all; its events are
 * only numbered, which says the app is up and sending.
 */
export async function standInCounter() {
  const adds: { line: string; headers: IncomingHttpHeaders; body: string }[] = [];
  let events = 0;
  let answer: number | "silent" = 204;
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (part: string) => {
      body += part;
    });
    request.on("end", () => {
      if (request.url === "/api/send") {
        events += 1;
        response.writeHead(200).end();
        return;
      }
      adds.push({ line: `${request.method} ${request.url}`, headers: request.headers, body });
      if (answer !== "silent") response.writeHead(answer).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    adds,
    events: () => events,
    /** What each count is answered from now on: a status, or nothing at all. */
    answers: (next: number | "silent") => {
      answer = next;
    },
    env: {
      INFINITARY_ADD_COUNTER_URL: `${origin}/v1/adds`,
      INFINITARY_UMAMI_HOST: origin,
      INFINITARY_UMAMI_WEBSITE_ID: "e2e-site",
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
