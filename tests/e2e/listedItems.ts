import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Listing } from "../../src/shared/listings";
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
  writeFileSync(
    join(notes, "guide.md"),
    "When the captain asks for standup notes, gather what each task did yesterday into one note.\n",
  );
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

/** The public index, as the registry branch serves it, with every request it was sent. */
export async function standInIndex(listings: Listing[]) {
  const requests: { method?: string; url?: string; headers: IncomingHttpHeaders }[] = [];
  let served = listings;
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, headers: request.headers });
    response
      .writeHead(200, { "Content-Type": "text/plain; charset=utf-8" })
      .end(JSON.stringify({ version: 1, listings: served }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/index.json`,
    requests,
    serve: (next: Listing[]) => {
      served = next;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
