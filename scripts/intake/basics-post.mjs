/**
 * Asks the author of an accepted outside pull request for what its newest version still lacks
 * (docs/outside-intake.md, "Missing basics"), with no model. `basicsPulls` saves what
 * scripts/intake/basics.ts needs of each open pull request; that script finds what is missing from
 * git alone; and `postBasics` writes the one comment a version gets and sets its labels.
 *
 * The findings reach the job that holds the writes as data: `readFindings` keeps only the shapes named
 * here, and each write rests on `askVerdict` over facts read from GitHub just before it.
 */

import { asCode } from "../check-file-flag.mjs";
import { ACCEPTED } from "../intake-labels.mjs";
import { applyDisposition } from "../triage-mark.mjs";
import { BASICS, basicsMark } from "./outside.mjs";
import { GITHUB_ASKS_BASICS, readAsksBasics, SETTING_FILE } from "./sending.mjs";
import { turnReader } from "./turn-facts.mjs";
import { whoseTurn } from "./whose-turn.mjs";

/** Comments in one run; the next run, half an hour later, writes the rest. */
export const MOST_COMMENTS = 30;
/** GitHub asks for a second between writes that notify people. */
const PAUSE_MS = 1_500;
/** Names a comment lists of one kind before it only counts the rest. */
const NAMED = 8;
const MOST_TEXT = 300;
const SHA = /^[0-9a-f]{40}$/;

const ASKED_FOR = '<!-- infinitary-triage v1 disposition=changes-requested -->';
const WRITTEN_BY = "_Written by a script of this project, with no person or AI agent. Reply here if it got something wrong, and a maintainer reads it._";
const page = (project, path) => `https://github.com/${project}/blob/main/${path}`;

/** A name or a message that came from a pull request: inert, on one line and cut short. */
const quoted = (text) => asCode(text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}…` : text);
const plural = (count, one, many = `${one}s`) => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
const rest = (list) => (list.length > NAMED ? [`and ${list.length - NAMED} more`] : []);
const inLine = (list) => [...list.slice(0, NAMED).map(quoted), ...rest(list)].join(", ");
const inRows = (list) => [...list.slice(0, NAMED).map(quoted), ...rest(list)].map((row) => `   - ${row}`);

/** What the comment says of each kind of missing basic. */
const SAYS = {
  conflict: ({ files }) => [`**Bring \`main\` in.** This version conflicts with it in ${inLine(files)}.`],
  size: ({ lines }) => [
    `**Split it.** It changes ${plural(lines, "line")}, not counting generated files and translations, and a first review reads at most 2,100. Please send parts that each work on their own.`,
  ],
  releaseNote: ({ problems }, project) =>
    problems.length === 0
      ? [
          `**Add a release note.** Put a new file in \`release-notes/changes/\` that says in plain words what a person will notice, or an exclusion with its reason for a change nobody sees ([how to](${page(project, "docs/release-notes.md")})).`,
        ]
      : [`**Fix its release note.** The project's check says ([how to](${page(project, "docs/release-notes.md")})):`, ...inRows(problems)],
  languages: ({ problems }, project) => [
    `**Complete every language.** Merged with today's \`main\`, the project's check says ([how to](${page(project, "docs/i18n.md")})):`,
    ...inRows(problems),
  ],
  commits: ({ shas }) => [
    `**Put your name on its commits.** GitHub links ${shas.length === 1 ? "this commit" : "these commits"} to no account, so the merge would not credit you: ${inLine(shas.map((sha) => sha.slice(0, 10)))}. Set your name and an email address of your GitHub account (**Commits as** in Infinitary's settings, or \`git config user.name\` and \`git config user.email\`), then run this on your branch, with \`main\` up to date with this project. It changes no file:`,
    "   ```",
    "   git rebase --keep-base --exec 'git commit --amend --no-edit --reset-author' main",
    "   git push --force-with-lease",
    "   ```",
    "   If you would rather keep them unlinked, say so in a reply.",
  ],
  maintainerEdits: ({ organization }) => [
    organization
      ? "**Allow edits by maintainers.** GitHub offers that only for a copy of the project owned by a personal account, and this one belongs to an organization. Please open the pull request again from a copy of your own."
      : '**Turn on "Allow edits by maintainers"**, at the side of this page, so a maintainer can bring your branch up to date. GitHub tells nobody about that switch, so please reply here once it is on.',
  ],
};

/**
 * The one comment a version gets. `passed` says a review already passed it, and `unanswered` that its
 * author wrote something since the last answer.
 */
export function basicsComment({ head, missing, project, passed = false, unanswered = false }) {
  const asks = BASICS.filter((kind) => missing[kind]);
  const only = asks.length === 1 ? asks[0] : null;
  const version = `\`${head.slice(0, 7)}\``;
  const opening =
    only === "conflict"
      ? `Thank you for this pull request. ${passed ? `A review passed version ${version}, and only a conflict with \`main\` is left.` : `Only one thing keeps version ${version} from its review.`}`
      : `Thank you for this pull request. Before its review goes on, version ${version} needs ${only ? "one thing" : plural(asks.length, "thing")}:`;
  const pushes = asks.some((kind) => kind !== "maintainerEdits");
  return [
    basicsMark(head, asks),
    WRITTEN_BY,
    "",
    opening,
    "",
    ...asks.flatMap((kind, at) => {
      const [first, ...more] = SAYS[kind](missing[kind], project);
      return [`${at + 1}. ${first}`, ...more];
    }),
    "",
    ...(pushes
      ? [
          `Your next push is checked again. Let Infinitary update this pull request after it, so its Careful review record names the new version ([CONTRIBUTING.md](${page(project, "CONTRIBUTING.md")})).`,
        ]
      : []),
    ...(unanswered ? ["This does not answer your newest comment: a maintainer reads it with your next version, or sooner if you reply here that you need the answer first."] : []),
    "",
    ASKED_FOR,
  ].join("\n");
}

/** Whether an author answered a request about their commits' account, which settles it for every later version. */
const commitsSettled = ({ facts, pull }) =>
  pull.scripted.some((said) => said.asks.includes("commits") && facts.authorWords.some((at) => at >= said.at));

/** The findings without what was settled after they were read. */
function stillAsked(missing, item) {
  const { commits, size, ...others } = missing;
  return {
    ...others,
    ...(commits && !commitsSettled(item) ? { commits } : {}),
    ...(size && !item.pull.askedSinceAccepted ? { size } : {}),
  };
}

/** What GitHub says of a pull request now, as `askVerdict` judges it, about the version `head`. */
export function askFacts({ on, item, head, missing, now }) {
  if (item === null) return { on, open: false };
  const { facts, pull, labels } = item;
  const turn = whoseTurn(facts, now);
  const asks = (facts.marks ?? []).filter((mark) => ["changes-requested", "needs-info"].includes(mark.disposition));
  const lastMark = Math.max(-Infinity, ...(facts.marks ?? []).map((mark) => mark.at));
  return {
    on,
    open: true,
    toMain: pull?.base === "main",
    reachable: (pull?.forkOwner ?? null) !== null,
    accepted: labels.includes(ACCEPTED),
    draft: (facts.draftedAt ?? null) !== null,
    sameVersion: item.head === head,
    ours: turn.turn === "us",
    // An answer that came with no new version is for a person to read, never for a second request.
    answeredHere: asks.some((mark) => mark.at === lastMark && mark.at >= facts.versionAt),
    said: (pull?.scripted ?? []).some((said) => said.sha === head),
    crewUpdate: (facts.crewUpdateAt ?? null) !== null,
    approved: pull?.approved ?? false,
    lacks: Object.keys(missing).length > 0,
  };
}

/** Why a version gets no comment, or null when it gets one. */
export function askVerdict(facts) {
  if (!facts.on) return "the setting is off";
  if (!facts.open) return "it is closed or not intake's to answer";
  if (!facts.toMain) return "it does not target main";
  if (!facts.reachable) return "the copy it comes from is gone";
  if (!facts.accepted) return "it is not accepted";
  if (facts.draft) return "it is a draft";
  if (!facts.sameVersion) return "it has a newer version";
  if (facts.said) return "this version was already asked about or given back";
  if (!facts.ours) return "it is its author's turn";
  if (facts.answeredHere) return "its author answered a request about this version, which a person reads";
  if (facts.crewUpdate) return "a maintainer pushed this version";
  if (facts.approved) return "a maintainer approved this version, so they bring main in";
  if (!facts.lacks) return "nothing is missing";
  return null;
}

/** Whether a version may be read by a review as it stands, beside lacking no basic. */
const reviewable = (item, now) =>
  item.labels.includes(ACCEPTED) &&
  item.facts.draftedAt === null &&
  item.pull.requiredPass &&
  !item.pull.passed &&
  !item.pull.approved &&
  !item.pull.givenBack &&
  whoseTurn(item.facts, now).turn === "us";

/** The commits of each pull request whose author GitHub links to no account, twenty-five to a query. */
async function unlinkedCommits({ github, owner, repo }, numbers) {
  const found = new Map();
  for (let at = 0; at < numbers.length; at += 25) {
    const fields = numbers
      .slice(at, at + 25)
      .map((number) => `p${number}: pullRequest(number: ${number}) { number additions deletions commits(last: 100) { nodes { commit { oid author { user { login } } } } } }`);
    const { repository } = await github.graphql(
      `query { repository(owner: ${JSON.stringify(owner)}, name: ${JSON.stringify(repo)}) { ${fields.join(" ")} } }`,
    );
    for (const pull of Object.values(repository))
      found.set(pull.number, {
        lines: pull.additions + pull.deletions,
        unlinked: pull.commits.nodes.filter(({ commit }) => !commit.author?.user).map(({ commit }) => commit.oid),
      });
  }
  return found;
}

/** Each open outside pull request as ./basics.ts takes it: its newest version and what only GitHub knows of it. */
export async function basicsPulls({ github, context, core, crewmateLine, now = Date.now }) {
  const { owner, repo } = context.repo;
  const readAt = now();
  const { items, failed, points } = await turnReader({ github, owner, repo, crewmateLine }).open({ pullsOnly: true });
  for (const { number, why } of failed) core.info(`#${number}: ${why}`);
  const pulls = items.filter((item) => item.pull.base === "main" && item.pull.forkOwner !== null);
  const more = await unlinkedCommits({ github, owner, repo }, pulls.map((item) => item.number));
  core.info(`Query points spent on the list: ${points.spent}; left this hour: ${points.left}.`);
  return {
    readAt: new Date(readAt).toISOString(),
    pulls: pulls.map((item) => ({
      number: item.number,
      head: item.head,
      ...more.get(item.number),
      maintainerEdits: item.pull.maintainerEdits,
      forkOwner: item.pull.forkOwner,
      commitsSettled: commitsSettled(item),
      sizeSettled: item.pull.askedSinceAccepted,
      reviewable: reviewable(item, readAt),
      askable: askVerdict({ ...askFacts({ on: true, item, head: item.head, missing: {}, now: readAt }), lacks: true }) === null,
    })),
  };
}

const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isTexts = (value) => Array.isArray(value) && value.length > 0 && value.every((text) => typeof text === "string" && text !== "");
const SHAPES = {
  conflict: (value) => isTexts(value.files),
  size: (value) => isCount(value.lines),
  releaseNote: (value) => Array.isArray(value.problems) && (value.problems.length === 0 || isTexts(value.problems)),
  languages: (value) => isTexts(value.problems),
  commits: (value) => isTexts(value.shas) && value.shas.every((sha) => SHA.test(sha)),
  maintainerEdits: (value) => typeof value.organization === "boolean",
};

/** The findings of ./basics.ts from their JSON text; one row in any other shape refuses them all. */
export function readFindings(text) {
  const { pulls } = JSON.parse(text);
  if (!Array.isArray(pulls)) throw new Error("the findings name no pull requests");
  return pulls.map(({ number, head, askable, missing }) => {
    const kinds = Object.keys(missing ?? {});
    if (!isCount(number) || !SHA.test(head) || typeof askable !== "boolean" || !kinds.every((kind) => BASICS.includes(kind) && missing[kind] && SHAPES[kind](missing[kind])))
      throw new Error(`the findings hold a row of another shape: ${JSON.stringify(number)}`);
    return { number, head, askable, missing };
  });
}

/** Writes each version that could be asked when it was read its one comment, through actions/github-script's `github` client; `dryRun` only says what it would write. */
export async function postBasics({
  github,
  context,
  core,
  findings,
  dryRun = false,
  crewmateLine,
  now = Date.now,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const { owner, repo } = context.repo;
  const project = `${owner}/${repo}`;
  const reader = turnReader({ github, owner, repo, crewmateLine });
  const settingOn = async () => {
    if (!GITHUB_ASKS_BASICS) return false;
    const { data } = await github.rest.repos.getContent({ owner, repo, path: SETTING_FILE, ref: "main" });
    return readAsksBasics(Buffer.from(data.content, "base64").toString("utf8"));
  };
  const done = { asked: [], passedOver: [], failed: [], left: 0 };
  const lacking = findings.filter((row) => row.askable && Object.keys(row.missing).length > 0);
  for (const [at, { number, head, missing: found }] of lacking.entries()) {
    if (done.asked.length >= MOST_COMMENTS) {
      done.left = lacking.length - at;
      break;
    }
    try {
      const item = await reader.one(number);
      const missing = item?.pull ? stillAsked(found, item) : found;
      const why = askVerdict(askFacts({ on: true, item, head, missing, now: now() })) ?? (dryRun || (await settingOn()) ? null : askVerdict({ on: false }));
      if (why !== null) {
        done.passedOver.push({ number, why });
        continue;
      }
      const lastMark = Math.max(-Infinity, ...item.facts.marks.map((mark) => mark.at));
      const unanswered = item.facts.authorWords.some((words) => words >= lastMark);
      const body = basicsComment({ head, missing, project, passed: item.pull.passed, unanswered });
      if (dryRun) core.info(`#${number} would get:\n${body}\n`);
      else {
        await github.rest.issues.createComment({ owner, repo, issue_number: number, body });
        // A workflow's comment starts no workflow, so its mark is applied here. A label that fails now
        // is set by the recheck of whose turn it is, which reads the comment.
        const issue = { number, state: "open", pull_request: {}, labels: item.labels.map((name) => ({ name })) };
        await applyDisposition({ github, owner, repo, issue, disposition: "changes-requested" });
        await pause(PAUSE_MS);
      }
      done.asked.push(number);
    } catch (error) {
      core.info(`#${number}: ${error.message}`);
      done.failed.push(number);
      // GitHub answers so to a writer it asks to slow down: every further write would only lengthen the wait.
      if (error.status === 403 || error.status === 429) {
        done.left = lacking.length - at - 1;
        break;
      }
    }
  }
  const named = (numbers) => (numbers.length ? `${numbers.length}: ${numbers.map((number) => `#${number}`).join(", ")}` : "none");
  core.summary.addRaw(
    [
      `${dryRun ? "Would ask, in a run that writes nothing" : "Asked"}: ${named(done.asked)}.`,
      ...done.passedOver.map(({ number, why }) => `- #${number}: ${why}.`),
      ...(done.left > 0 ? [`Left for the next run: ${done.left}.`] : []),
      ...(done.failed.length ? [`Not read or written: ${named(done.failed)}.`] : []),
    ].join("\n") + "\n",
  );
  await core.summary.write();
  if (done.failed.length > 0) core.setFailed(`${done.failed.length} pull requests could not be read or written; the next run tries them again.`);
  return done;
}
