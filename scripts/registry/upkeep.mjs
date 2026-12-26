/**
 * The registry's upkeep, with no model (docs/public-ci.md, "The registry"): starting again what
 * waits, marking listings whose repository or commit is gone, and an author's appeal.
 */

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { LISTING_REPORT } from "../intake-labels.mjs";
import { dayOf } from "../intake/shadow/day.mjs";
import { fileAt, gitHub } from "./github.mjs";
import {
  AGREEMENT_STATUS,
  INDEX_PATH,
  indexText,
  isRegistryComment,
  latestVerdict,
  listingPath,
  listingText,
  NEEDS_MAINTAINER,
  readRecord,
  REGISTRY_BRANCH,
  reviewRoom,
} from "./rules.mjs";
import { commitRegistry, listingsAt, reviewsOn } from "./settle.mjs";

const WORKFLOW = "registry.yml";

/**
 * Starts the registry's workflow again for each listing pull request and report still waiting.
 * `agreed` is the start after an agreement check: any pull request of the project sets one off, so it
 * takes only the listings that waited for theirs, and one whose own run fails is tried hourly.
 */
export async function sweep({ gh, day, agreed = false }) {
  const reviews = agreed ? [] : await reviewsOn(gh, day);
  const started = [];
  const record = async (number) =>
    readRecord((await gh.all(`/{repo}/issues/${number}/comments?per_page=100`)).find(isRegistryComment)?.body);
  const start = async (inputs) => {
    await gh.send("POST", `/{repo}/actions/workflows/${WORKFLOW}/dispatches`, { ref: "main", inputs });
    started.push(inputs);
  };
  for (const pull of await gh.all(`/{repo}/pulls?state=open&base=${REGISTRY_BRANCH}&per_page=100`)) {
    const verdict = latestVerdict(await record(pull.number), pull.head.sha);
    if (verdict === "pass") {
      const statuses = await gh.all(`/{repo}/commits/${pull.head.sha}/statuses?per_page=100`);
      if (statuses.find((status) => status.context === AGREEMENT_STATUS)?.state === "success")
        await start({ pull: String(pull.number) });
    } else if (!agreed && (!verdict || verdict === "failed") && reviewRoom(reviews, { author: pull.user.id, day }).ok) {
      await start({ pull: String(pull.number) });
    }
  }
  if (agreed) return started;
  const reports = await gh.all(`/{repo}/issues?state=open&labels=${encodeURIComponent(LISTING_REPORT)}&per_page=100`);
  for (const issue of reports) {
    // A report is answered once; only a review that could not run starts again.
    if (issue.pull_request || (await record(issue.number)).verdicts.some((v) => v.result !== "failed")) continue;
    if (reviewRoom(reviews, { author: issue.user.id, day }).ok) await start({ report: String(issue.number) });
  }
  return started;
}

/**
 * Whether a clone of the repository holds the commit, as the app's add fetches it. Null when git
 * could not answer, which says nothing about the commit and marks nothing.
 */
export async function commitServed(address, commit) {
  const run = promisify(execFile);
  const dir = await mkdtemp(join(tmpdir(), "infinitary-registry-"));
  // A partial clone would otherwise fetch a missing commit from the server by its id.
  const env = { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
  try {
    await run("git", ["clone", "--quiet", "--bare", "--filter=tree:0", "--", address, dir], { env, timeout: 120_000 });
    const asked = run("git", ["-C", dir, "cat-file", "--batch-check"], { env });
    asked.child.stdin.end(`${commit}\n`);
    const answer = (await asked).stdout.trim();
    if (answer === `${commit} missing`) return false;
    return answer.startsWith(`${commit} commit `) ? true : null;
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The nightly pass: marks every listing whose repository or newest commit GitHub no longer serves,
 * and makes the index again from the listing files, so a maintainer's edit reaches it.
 */
export async function markGone({ gh, served = commitServed }) {
  const gone = new Set();
  for (const listing of await listingsAt(gh, REGISTRY_BRANCH)) {
    if (listing.withdrawn) continue;
    const repository = await gh.find(`/repositories/${listing.repositoryId}`);
    if (!repository || repository.private) gone.add(listing.id);
    else if ((await served(listing.repository, listing.versions.at(-1).commit)) === false) gone.add(listing.id);
  }
  await commitRegistry(gh, {
    message: gone.size > 0 ? `Mark ${[...gone].join(", ")} as gone` : "Make the index from the listings again",
    change: async (at) => {
      const listings = (await listingsAt(gh, at)).map((listing) =>
        gone.has(listing.id) && !listing.withdrawn ? { ...listing, withdrawn: { reason: "gone" } } : listing,
      );
      const index = indexText(listings);
      if (gone.size === 0 && (await fileAt(gh, INDEX_PATH, at))?.text === index) return null;
      return [
        ...listings
          .filter((listing) => gone.has(listing.id))
          .map((listing) => ({ path: listingPath(listing.id), content: listingText(listing) })),
        { path: INDEX_PATH, content: index },
      ];
    },
  });
  return [...gone];
}

/** An author's "/appeal" on their own listing pull request brings it to a maintainer. */
export async function appeal({ gh, number, commenter, body }) {
  if (body.trim() !== "/appeal") return false;
  const pull = await gh.get(`/{repo}/pulls/${number}`);
  if (pull.base.ref !== REGISTRY_BRANCH || pull.user.id !== commenter) return false;
  await gh.send("POST", `/{repo}/issues/${number}/labels`, { labels: [NEEDS_MAINTAINER] });
  return true;
}

async function main() {
  const gh = gitHub({ repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  const [step] = process.argv.slice(2);
  if (step === "sweep" || step === "agreed")
    console.log(JSON.stringify(await sweep({ gh, day: dayOf(Date.now()), agreed: step === "agreed" })));
  else if (step === "gone") console.log(JSON.stringify(await markGone({ gh })));
  else if (step === "appeal")
    console.log(
      await appeal({
        gh,
        number: Number(process.env.ITEM),
        commenter: Number(process.env.COMMENTER),
        body: process.env.COMMENT ?? "",
      }),
    );
  else {
    console.error("Usage: upkeep.mjs sweep|agreed|gone|appeal");
    process.exit(2);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
