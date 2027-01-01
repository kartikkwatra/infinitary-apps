/**
 * Starts and reruns an outside pull request's checks with no model and no click
 * (docs/outside-intake.md, "Check starts"; docs/public-ci.md, "How an outside pull request moves").
 *
 * GitHub holds every run of an outside pull request until someone allows it. This allows the runs of
 * one exact version once a review passed that version: the review leaves `passMark` as the last line
 * of its comment, and only a comment from a person's account that can write to the project counts.
 * The crew's own update of a passed version with main starts on that pass, in its place in line, so
 * one script holds the limits for both and no two crewmates start checks on the same room.
 *
 * A version starts in two steps, since GitHub's Macs are what the line waits for: every run that takes
 * no Mac first, then `contributors-mac` once all of those passed. A crew update of a version that
 * passed everything, its Macs included, takes none again: its Mac run is deleted unrun, because the
 * app reads a run nobody allowed as a check still owed. The batch runs every check after the click.
 *
 * `startVerdict` is the whole rule for a start and `rerunVerdict` for a rerun; both judge facts read
 * from GitHub just before the one write they allow, never the facts that made a pull request a candidate.
 *
 * The workflow that runs this (outside-start.yml) checks out only the project's own scripts, never a
 * pull request's code, reads everything a contributor wrote as data, and can write nothing but Actions
 * runs: it merges, comments and labels nothing.
 *
 * It keeps looking while a version waits only for room, or a run it started has not ended and may
 * need a rerun. Nothing else would wake it in time: GitHub raises no event when an automatic alpha
 * ends, and starts this project's schedules hours late.
 *
 * GitHub raises its usual events for a run this approves, as for one a person approves, but documents
 * none for what a workflow's own token does, a rerun included. So this starts the failed-check note
 * and the stop of a failed contributors run itself, for reruns only.
 *
 * Started by hand with a pull request's number it is a dry run: it says what it would do and why.
 */

import { isBatchPullRun } from "../batch-pull.mjs";
import { failed, jobsOf, leaveOutMain, mainJobs, WORKFLOWS } from "../failed-checks.mjs";
import {
  ACCEPTED,
  crewUpdatedFrom,
  fileReads,
  ownFiles,
  readPass,
  REQUIRED,
  requiredStates,
  WRITERS,
} from "../intake-labels.mjs";
import { readMark } from "../triage-mark.mjs";
import { GITHUB_STARTS, readStarts, SETTING_FILE } from "./sending.mjs";

/** Outside versions whose checks may run at the same time, each on at most 9 Macs. */
export const AT_ONCE = 3;
/** The same while one of them was made before the check was split, so its one run takes up to 22 Macs. */
export const AT_ONCE_WHOLE = 2;
/** Outside versions whose checks may start in any 24 hours. */
export const A_DAY = 60;
/** Reruns each of a version's runs may get. */
export const RERUNS = 3;

const DAY = 24 * 60 * 60_000;
/** GitHub deletes a run nobody allowed after 30 days, and refuses to rerun one that old. */
const KEPT = 30 * DAY;
/** Every outside version has a run of it in its first step, so one run of it stands for one started version. */
const START_SIGN = "ci";
/** The batch's checks but its Mac lanes; on a version made before the split, those too. */
const FULL_CHECK = "contributors";
/** The batch's Mac lanes, on a version made since the split. */
const MAC_CHECK = "contributors-mac";
const PASSED = ["success", "skipped", "neutral"];
const isWaiting = (run) => run.conclusion === "action_required";
/** Main's run queues the alpha in its last job, so an alpha is on its way until that run ends. */
const OWN_RUNS = [".github/workflows/release.yml", ".github/workflows/main.yml"];
/** How long after a batch passed its merge, and so main's run, may still be on its way. */
const MERGING = 10 * 60_000;
/**
 * GitHub's names for a run that has not ended, in the order a run moves through them: read in this
 * order, a run that moves on between two reads is seen by the later one.
 */
const UNFINISHED = ["requested", "waiting", "pending", "queued", "in_progress"];
/**
 * GitHub can lose a run before giving it any job: it then lists the run as `queued` for weeks and
 * refuses to cancel it, so counting it would hold every start for as long. GitHub names no such
 * state; a day in `queued` with no change is this script's own line for it.
 */
const isLost = (run, now) => run.status === "queued" && Date.parse(run.updated_at) < now - DAY;
/** Allowing a run makes its second attempt, so any later one is a rerun. */
const isRerun = (run) => run.run_attempt > 2;
const RERUNNABLE = ["failure", "cancelled", "timed_out"];
const LOOKS = 12;
const LOOK_PAUSE_MS = 5_000;
/** GitHub allows a repository's workflows 1,000 requests an hour together, so this looks seldom. */
const NEXT_LOOK_MS = 10 * 60_000;
/** GitHub ends a job after six hours. */
const STAY = 5 * 60 * 60_000;
/** Who GitHub says started a run that a workflow's own token allowed or reran. */
const BOT = "github-actions[bot]";
const NO_MACS = "since the version the crew brought up to date passed every check";
/** Room for everything, which leaves a verdict only the reasons that waiting does not end. */
const ROOM = { busy: false, othersRunning: 0, wholeRunning: false, authorRunning: false, startedToday: 0 };

/** Whether a changed path is in .github/. A Mac or a Windows PC reads the folder's name in any case. */
const inGitHub = (path) => /^\.github(\/|$)/i.test(path ?? "");

/** Why a pull request itself lets nothing run on it now, or null. */
function pullRefusal(facts) {
  if (!facts.on) return "the setting is off";
  if (!facts.open) return "it is closed";
  if (!facts.outside) return "it is not from another copy of the project";
  if (!facts.toMain) return "it does not target main";
  if (!facts.accepted) return "it is not accepted";
  if (facts.draft) return "it is a draft";
  return null;
}

/** Why no other version may run beside those that do, or null. */
function placesHeld({ othersRunning, whole, wholeRunning }) {
  const most = whole || wholeRunning ? AT_ONCE_WHOLE : AT_ONCE;
  return othersRunning >= most ? `${othersRunning} other outside versions are running` : null;
}

/** Why no version may start now, whichever it is, or null. A new version runs beside the project's own runs. */
function startsHeld(facts) {
  const places = placesHeld(facts);
  if (places) return places;
  if (facts.startedToday >= A_DAY) return `${A_DAY} outside versions started in the last 24 hours`;
  return null;
}

/** Why no run may be rerun now, whichever it is, or null. A rerun comes after the project's own runs, and no day's limit counts it. */
function rerunsHeld(facts) {
  if (facts.busy) return "a batch or release of the project's own is on its way or running";
  return placesHeld(facts);
}

const authorHeld = (facts) => (facts.authorRunning ? "another version of the same author is running" : null);

/** Why a version's waiting runs may not start, or null when they may. */
export function startVerdict(facts) {
  const pull = pullRefusal(facts);
  if (pull) return pull;
  if (facts.pass === "none") return "no review passed its newest version or the one the crew brought up to date";
  if (facts.pass === "withdrawn") return "a later reply took the review's pass back";
  if (!facts.required) return "a required check has not passed on its newest version";
  if (!facts.filesComplete) return "GitHub does not list all its files for certain";
  if (facts.changesGitHub) return "it changes .github/, which waits for a maintainer's click";
  if (facts.sharedHead) return "another open pull request has the same branch";
  if (facts.waiting === 0) return "no run waits on its newest version";
  if (facts.linux === "running") return "its Linux checks have not ended";
  if (facts.linux === "failed") return "its Linux checks have not all passed";
  return startsHeld(facts) ?? authorHeld(facts);
}

/** Why one ended run may not run its failed and cancelled jobs again, or null when it may. */
export function rerunVerdict(facts) {
  const pull = pullRefusal(facts);
  if (pull) return pull;
  if (facts.askedForChanges) return "its author was asked for changes";
  if (facts.unfinished) return "its checks are still running";
  if (!RERUNNABLE.includes(facts.conclusion)) return "the run did not fail";
  // A run nobody allowed is at attempt 1 and never ran; allowing it makes attempt 2.
  if (facts.attempt < 2) return "nobody allowed the run yet";
  if (facts.attempt - 2 >= RERUNS) return `it was rerun ${RERUNS} times`;
  if (facts.onlyMainFails) return "every check it fails also fails on main";
  return rerunsHeld(facts) ?? authorHeld(facts);
}

/**
 * Where one version's newest runs stand: `due` is what its next step starts, and `linux` how the runs
 * that take no Mac stand. A version made before the split is `whole`: its `contributors` run takes the
 * Macs, so that run goes second and only the others go first.
 */
function stageOf(runs) {
  const waiting = runs.filter(isWaiting).length;
  const mac = runs.find((run) => run.name === MAC_CHECK) ?? runs.find((run) => run.name === FULL_CHECK);
  const whole = mac?.name === FULL_CHECK;
  const first = runs.filter((run) => run !== mac);
  const held = first.filter(isWaiting);
  const full = first.find((run) => run.name === FULL_CHECK);
  const stage = (linux, due = []) => ({ waiting, whole, linux, due, full });
  if (held.length > 0) return stage("waiting", held);
  if (first.some((run) => run.status !== "completed")) return stage("running");
  if (!(whole || full) || !first.every((run) => PASSED.includes(run.conclusion))) return stage("failed");
  return stage("passed", mac && isWaiting(mac) ? [mac] : []);
}

const keyOf = (run) => `${run.head_repository?.full_name}@${run.head_sha}`;
const versionOf = (pull) => `${pull.head.repo?.full_name}@${pull.head.sha}`;

/** The reads of one run of this script, each through GitHub's API. */
function reader({ github, owner, repo, now }) {
  const at = { owner, repo };
  const project = `${owner}/${repo}`;
  const { actions, git, issues, pulls, repos } = github.rest;
  const writes = new Map();
  const ends = new Map();
  const allowed = new Map();
  /** What GitHub last said of the limits every version shares. */
  const last = { busy: false, outside: [], startedToday: new Set() };
  /** Whether each running outside version was made before the split. */
  const wholes = new Map();
  /** Whether a version made before the split waits only for the third place to stay free, so none behind it takes that place. */
  let kept = false;
  const wholeAmong = (versions) => kept || [...versions].some((version) => wholes.get(version));
  const others = (runs, version) => new Set(runs.map(keyOf).filter((each) => each !== version));
  const isOutside = (name) => Boolean(name) && name !== project;
  const reads = {
    async on() {
      if (!GITHUB_STARTS) return false;
      const { data } = await repos.getContent({ ...at, path: SETTING_FILE, ref: "main" });
      return readStarts(Buffer.from(data.content, "base64").toString("utf8"));
    },
    async canWrite(user) {
      if (!user?.login || user.type !== "User") return false;
      if (!writes.has(user.login)) {
        const { data } = await repos.getCollaboratorPermissionLevel({ ...at, username: user.login });
        writes.set(user.login, WRITERS.has(data.permission));
      }
      return writes.get(user.login);
    },
    /** The project's own batch or release, and each outside version, whose runs have not ended. */
    async running() {
      const runs = new Map();
      for (const status of UNFINISHED)
        for (const run of await github.paginate(actions.listWorkflowRunsForRepo, { ...at, status, per_page: 100 }))
          runs.set(run.id, run);
      const all = [...runs.values()].filter((run) => !isLost(run, now()));
      last.outside = all.filter((run) => run.event === "pull_request" && isOutside(run.head_repository?.full_name));
      for (const run of last.outside)
        if (!wholes.has(keyOf(run))) wholes.set(keyOf(run), stageOf(await reads.runsAt(run)).whole);
      last.busy = all.some((run) => isBatchPullRun(run, project) || OWN_RUNS.includes(run.path)) || (await reads.merging());
      return { busy: last.busy, outside: last.outside };
    },
    /**
     * Reads the limits every version shares, so `held` can turn a version away before anything of it is read.
     * Reading one takes about 24 requests, and one full day once had 68 read in turn to say so of each.
     */
    async limits() {
      await reads.running();
      await reads.startedToday();
    },
    /** Why nothing may start, and why nothing may be rerun, by what GitHub last said. A version never counts against itself. */
    held(version) {
      const running = others(last.outside, version);
      const facts = {
        busy: last.busy,
        othersRunning: running.size,
        wholeRunning: wholeAmong(running),
        startedToday: [...last.startedToday].filter((each) => each !== version).length,
      };
      return { start: startsHeld(facts), rerun: rerunsHeld(facts) };
    },
    /** Whether every place is taken, by what GitHub last said. */
    full() {
      const running = others(last.outside);
      return placesHeld({ othersRunning: running.size, wholeRunning: wholeAmong(running) }) !== null;
    },
    /** Whether a version started in the last 24 hours, by what GitHub last said. */
    startedLately: (version) => last.startedToday.has(version),
    /** Keeps the third place free for a version made before the split that only it holds up, or new ones would pass it without end. */
    keepPlace(facts) {
      kept ||= facts.whole && placesHeld(facts) !== null;
    },
    /** Whether a batch passed so lately that main's run for it may not have started yet. */
    async merging() {
      const { data } = await actions.listWorkflowRuns({
        ...at,
        workflow_id: "batch-pull-request.yml",
        event: "pull_request",
        status: "success",
        per_page: 20,
      });
      return data.workflow_runs.some(
        (run) => isBatchPullRun(run, project) && Date.parse(run.updated_at) > now() - MERGING,
      );
    },
    open: () => github.paginate(pulls.list, { ...at, state: "open", per_page: 100 }),
    pull: async (number) => (await pulls.get({ ...at, pull_number: number })).data,
    /** The newest run of each workflow on one version of a pull request, its newest unless named. */
    runsOf: (pull, sha = pull.head.sha) =>
      reads.runsAt({ head_sha: sha, head_branch: pull.head.ref, head_repository: pull.head.repo }),
    /** The newest run of each workflow at one run's version. */
    async runsAt({ head_sha, head_branch, head_repository }) {
      const runs = await github.paginate(actions.listWorkflowRunsForRepo, {
        ...at,
        head_sha,
        event: "pull_request",
        per_page: 100,
      });
      const newest = new Map();
      for (const run of runs) {
        // GitHub names no pull request on an outside run, so its branch and copy of the project tie it to one.
        if (run.head_repository?.full_name !== head_repository?.full_name || run.head_branch !== head_branch) continue;
        if (!(newest.get(run.workflow_id)?.id > run.id)) newest.set(run.workflow_id, run);
      }
      return [...newest.values()];
    },
    /**
     * What accounts that can write last decided on one version, in comments listed oldest first. `passed`
     * and `turned` are positions in time; passing a version again keeps its first pass, and so its place in line.
     * A pass on a version the crew's updates lead from counts as this one's: its pull request has waited since
     * then, and an update sent to the end of the line would be out of date again by its turn.
     * `from` names those versions.
     */
    async decision(comments, sha) {
      const from = await crewUpdatedFrom({ github, owner, repo, comments, head: sha, canWrite: reads.canWrite });
      const versions = [sha, ...from];
      let passed = null;
      let turned = null;
      for (const comment of comments) {
        const mark = readMark(comment.body);
        const turnsBack = mark !== null && mark !== "accepted";
        const passes = versions.includes(readPass(comment.body));
        if (!(turnsBack || passes) || !(await reads.canWrite(comment.user))) continue;
        if (turnsBack) [passed, turned] = [null, Date.parse(comment.created_at)];
        else [passed, turned] = [passed ?? Date.parse(comment.created_at), null];
      }
      return { passed, turned, from };
    },
    async decided(pull) {
      const comments = await github.paginate(issues.listComments, { ...at, issue_number: pull.number, per_page: 100 });
      return reads.decision(comments, pull.head.sha);
    },
    /**
     * Whether one version passed every check, a job on GitHub's Macs among them. The jobs say so, not the
     * runs' names: an update whose Mac run was deleted has the same runs as a version made before the split.
     */
    async passedEverything(pull, sha) {
      const runs = await reads.runsOf(pull, sha);
      if (!runs.every((run) => PASSED.includes(run.conclusion))) return false;
      const jobs = await jobsOf(github, owner, repo, runs.filter((run) => [FULL_CHECK, MAC_CHECK].includes(run.name)));
      return jobs.some((job) => job.conclusion === "success" && job.labels?.some((label) => label.startsWith("macos-")));
    },
    /** One workflow's ended outside runs of the last 30 days, by how they ended, each list read once a look. */
    async ended(name, conclusions) {
      const created = `>=${new Date(now() - KEPT).toISOString().slice(0, 19)}Z`;
      const lists = [];
      for (const status of conclusions) {
        const key = `${name} ${status}`;
        if (!ends.has(key))
          ends.set(
            key,
            await github.paginate(actions.listWorkflowRuns, {
              ...at,
              workflow_id: `${name}.yml`,
              event: "pull_request",
              status,
              created,
              per_page: 100,
            }),
          );
        lists.push(...ends.get(key));
      }
      return lists.filter((run) => isOutside(run.head_repository?.full_name));
    },
    /** The outside versions whose checks started in the last 24 hours, whoever allowed them, by the runs `running` last read. */
    async startedToday() {
      const since = now() - DAY;
      const runs = [
        ...(await reads.ended(START_SIGN, ["success", ...RERUNNABLE])),
        ...last.outside.filter((run) => run.name === START_SIGN),
      ];
      const versions = new Set();
      for (const run of runs) {
        if (run.run_attempt < 2 || Date.parse(run.run_started_at) < since) continue;
        // A rerun moves the run's start, so the attempt that was allowed says when the version started.
        if (run.run_attempt === 2) allowed.set(run.id, run.run_started_at);
        else if (!allowed.has(run.id)) {
          const { data } = await actions.getWorkflowRunAttempt({ ...at, run_id: run.id, attempt_number: 2 });
          allowed.set(run.id, data.run_started_at);
        }
        if (Date.parse(allowed.get(run.id)) >= since) versions.add(keyOf(run));
      }
      last.startedToday = versions;
      return versions;
    },
    /** Git's own ids of `.github/` in one version: the same ids are the same files, whatever a list of changes leaves out. */
    async gitHubFolder(version) {
      const { data } = await git.getTree({ ...at, tree_sha: version });
      return JSON.stringify(data.tree.filter(({ path }) => inGitHub(path)).map(({ path, mode, sha }) => [path, mode, sha]));
    },
    /** Whether GitHub gives a version's own files for certain, and whether they or git's ids say that it changes .github/. */
    async files(pull) {
      try {
        const { files, complete, from } = await ownFiles(pull, fileReads({ github, owner, repo, number: pull.number }));
        const [before, after] = [await reads.gitHubFolder(from), await reads.gitHubFolder(pull.head.sha)];
        return {
          filesComplete: complete,
          changesGitHub:
            before !== after || files.some((file) => inGitHub(file.filename) || inGitHub(file.previous_filename)),
        };
      } catch (error) {
        // A version GitHub refuses to compare waits alone; failing here would hold every version behind it too.
        if (error?.status === undefined) throw error;
        return { filesComplete: false, changesGitHub: true };
      }
    },
    /** What both rules ask of the pull request itself. */
    asked: (pull) => ({
      open: pull.state === "open",
      outside: isOutside(pull.head.repo?.full_name),
      toMain: pull.base.ref === "main",
      accepted: pull.labels.some((label) => label.name === ACCEPTED),
      draft: Boolean(pull.draft),
    }),
    /** What both rules ask of the setting and of GitHub's machines, read last, so nothing slower stands between it and the write. */
    async room(pull, open) {
      const { busy, outside } = await reads.running();
      const beside = outside.filter((run) => keyOf(run) !== versionOf(pull));
      const versions = others(beside);
      const authorOf = (run) =>
        open.find((each) => each.head.repo?.full_name === run.head_repository.full_name && each.head.ref === run.head_branch)
          ?.user?.login;
      return {
        on: await reads.on(),
        busy,
        othersRunning: versions.size,
        wholeRunning: wholeAmong(versions),
        authorRunning: beside.some(
          (run) => authorOf(run) === pull.user?.login || run.head_repository.full_name === pull.head.repo?.full_name,
        ),
      };
    },
    stage: async (pull) => stageOf(await reads.runsOf(pull)),
    /**
     * Whether a version's next step may start, and when not, whether only room is missing. `drop` says
     * that this step is a Mac run to delete instead, which takes no room.
     */
    async start(number) {
      const [pull, open] = [await reads.pull(number), await reads.open()];
      const { waiting, whole, linux, due: runs } = await reads.stage(pull);
      const { passed, turned, from } = await reads.decided(pull);
      const states = await requiredStates({ github, owner, repo, sha: pull.head.sha });
      const files = await reads.files(pull);
      const room = await reads.room(pull, open);
      const startedToday = [...(await reads.startedToday())].filter((version) => version !== versionOf(pull));
      const facts = {
        ...reads.asked(pull),
        ...files,
        pass: passed !== null ? "passed" : turned !== null ? "withdrawn" : "none",
        required: states.length === REQUIRED.length && states.every((state) => state === "success"),
        sharedHead: open.some(
          (each) =>
            each.number !== pull.number &&
            each.head.repo?.full_name === pull.head.repo?.full_name &&
            each.head.ref === pull.head.ref,
        ),
        waiting,
        linux,
        whole,
        startedToday: startedToday.length,
        ...room,
      };
      // The day's count goes by this run, so it goes first: a start GitHub cuts short still counts.
      runs.sort((a, b) => Number(b.name === START_SIGN) - Number(a.name === START_SIGN));
      const why = startVerdict(facts);
      const may = startVerdict({ ...facts, ...ROOM }) === null;
      if (may && linux === "passed" && !whole)
        for (const sha of from) if (await reads.passedEverything(pull, sha)) return { runs, why: null, held: false, drop: true };
      const held = why !== null && may;
      if (held && !facts.authorRunning && facts.startedToday < A_DAY) reads.keepPlace(facts);
      return { runs, why, held, drop: false };
    },
    /** Which of a version's runs may run again. The room is read only when one of them may but for it. */
    async rerun(number, main) {
      const pull = await reads.pull(number);
      const newest = await reads.runsOf(pull);
      const { whole } = stageOf(newest);
      const all = newest.filter((run) => WORKFLOWS.includes(run.name));
      const { turned } = await reads.decided(pull);
      const judged = [];
      for (const run of all) {
        const jobs = RERUNNABLE.includes(run.conclusion) && run.run_attempt >= 2 ? await jobsOf(github, owner, repo, [run]) : [];
        const broken = jobs.filter(failed);
        const facts = {
          ...reads.asked(pull),
          ...ROOM,
          whole,
          on: true,
          askedForChanges: turned !== null && turned > Date.parse(run.created_at),
          unfinished: all.some((each) => each.status !== "completed"),
          conclusion: run.conclusion,
          attempt: run.run_attempt,
          onlyMainFails: broken.length > 0 && leaveOutMain(broken, main).named.length === 0,
        };
        judged.push({ run, facts, why: rerunVerdict(facts) });
      }
      if (judged.every(({ why }) => why)) return judged.map(({ run, why }) => ({ run, why, held: false }));
      const room = await reads.room(pull, await reads.open());
      if (!room.busy && !room.authorRunning) reads.keepPlace({ whole, ...room });
      return judged.map(({ run, facts, why }) => {
        const now = why ?? rerunVerdict({ ...facts, ...room });
        return { run, why: now, held: why === null && now !== null };
      });
    },
    /**
     * Every version that may be due a start or a rerun, in one line, the longest passed first. Room is
     * short and new versions keep coming, so by pull request number, or with reruns after every start,
     * one could wait without end. A version without a pass that counts comes last: its author could have
     * typed one early, and one a click started has none.
     */
    async line() {
      const line = new Map();
      for (const each of await reads.passedCandidates()) line.set(`${each.number}@${each.sha}`, { ...each, named: true });
      for (const each of await reads.rerunCandidates()) {
        const key = `${each.number}@${each.sha}`;
        line.set(key, { passed: Number.MAX_VALUE, ...line.get(key), ...each, ended: true });
      }
      return [...line.values()].toSorted((a, b) => a.passed - b.passed);
    },
    /** Accepted open pull requests with a pass that names or reaches their newest version among their last 100 comments, and when it was given. */
    async passedCandidates() {
      const found = [];
      for (let after = null; ; ) {
        const { repository } = await github.graphql(
          `query($owner: String!, $repo: String!, $label: String!, $after: String) {
            repository(owner: $owner, name: $repo) {
              pullRequests(states: OPEN, labels: [$label], first: 50, after: $after) {
                nodes { number headRefOid headRepository { nameWithOwner } comments(last: 100) { nodes { body createdAt author { __typename login } } } }
                pageInfo { hasNextPage endCursor }
              }
            }
          }`,
          { ...at, label: ACCEPTED, after },
        );
        const { nodes, pageInfo } = repository.pullRequests;
        for (const { number, headRefOid: sha, headRepository, comments } of nodes) {
          const said = comments.nodes.map(({ body, createdAt, author }) => ({
            body,
            created_at: createdAt,
            user: { login: author?.login, type: author?.__typename },
          }));
          const { passed } = await reads.decision(said, sha);
          if (passed !== null || said.some((comment) => readPass(comment.body) === sha))
            found.push({ number, sha, version: `${headRepository?.nameWithOwner}@${sha}`, passed: passed ?? Number.MAX_VALUE });
        }
        if (!pageInfo.hasNextPage) return found;
        after = pageInfo.endCursor;
      }
    },
    /** Accepted open pull requests whose newest version holds an ended run that may run again, the longest ended first. */
    async rerunCandidates() {
      const runs = [];
      for (const name of WORKFLOWS) runs.push(...(await reads.ended(name, RERUNNABLE)));
      const open = (await reads.open()).filter((pull) => pull.labels.some((label) => label.name === ACCEPTED));
      const due = runs
        .filter((run) => run.run_attempt >= 2 && run.run_attempt - 2 < RERUNS)
        .toSorted((a, b) => Date.parse(a.run_started_at) - Date.parse(b.run_started_at))
        .map((run) => open.find((pull) => keyOf(run) === versionOf(pull)))
        .filter((pull) => pull !== undefined);
      return [...new Set(due)].map((pull) => ({ number: pull.number, sha: pull.head.sha, version: versionOf(pull) }));
    },
  };
  return reads;
}

/**
 * Runs through actions/github-script's `github` client and `context` until nothing waits for room and
 * no run it started is still going.
 */
export async function startChecks({
  github,
  context,
  core,
  pullNumber,
  now = Date.now,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const { owner, repo } = context.repo;
  const { actions } = github.rest;
  const said = new Set();
  const say = (number, words) => {
    const line = `#${number}: ${words}`;
    core.info(line);
    said.add(line);
  };
  const finish = async () => {
    core.summary.addRaw(`${said.size ? [...said].map((line) => `- ${line}`).join("\n") : "Nothing to start or rerun."}\n`);
    await core.summary.write();
  };

  if (context.eventName === "workflow_dispatch" && pullNumber) {
    const number = Number(pullNumber);
    if (!Number.isInteger(number) || number <= 0) return core.setFailed(`No pull request number: ${JSON.stringify(pullNumber)}`);
    const reads = reader({ github, owner, repo, now });
    const { runs, why, drop } = await reads.start(number);
    const ids = runs.map((run) => run.id).join(", ");
    say(number, why ? `would not start: ${why}` : drop ? `would delete the Mac run ${ids}, ${NO_MACS}` : `would start runs ${ids}`);
    for (const { run, why: whyNot } of await reads.rerun(number, await mainJobs(github, owner, repo)))
      say(number, `run ${run.id} ${whyNot ? `would not rerun: ${whyNot}` : "would rerun"}`);
    return finish();
  }

  const until = now() + STAY;
  /**
   * Passed versions not read again: those with no waiting run, since only a new version or a reopened pull request
   * brings new runs, and the latter's wait for the next job; and those whose Linux checks failed, until a rerun.
   */
  const settled = new Set();
  /** Versions whose Mac run was found not to be one to delete, so they wait for room as any other does. */
  const needsMacs = new Set();
  /** The runs a workflow's token started that had not ended at the last look, by id. */
  let going = new Map();
  let held = false;
  let refused = false;

  /** Starts one of the project's own workflows, which GitHub does for this token when asked by name. */
  const wake = async (workflow_id, inputs = {}) => {
    try {
      await actions.createWorkflowDispatch({ owner, repo, workflow_id, ref: context.ref, inputs });
    } catch (error) {
      core.setFailed(`GitHub refused to start ${workflow_id} (${error?.status ?? "no answer"}).`);
    }
  };
  /**
   * Asks GitHub for one write on each run, then waits until GitHub shows the new attempt, so the next
   * read counts it. GitHub shows the new status before the new attempt's number.
   */
  const send = async (number, runs, write, word) => {
    const sent = [];
    try {
      for (const run of runs) {
        await write({ owner, repo, run_id: run.id });
        sent.push(run);
      }
      say(number, `${word} ${sent.map((run) => run.id).join(", ")}`);
    } catch (error) {
      refused = true;
      say(number, `GitHub refused run ${runs[sent.length].id} (${error?.status ?? "no answer"})${sent.length ? ` after it ${word} ${sent.map((run) => run.id).join(", ")}` : ""}`);
      core.setFailed(`GitHub refused to start or rerun checks on #${number}.`);
    }
    for (const run of sent) {
      going.set(run.id, run);
      const next = { ...run, run_attempt: run.run_attempt + 1 };
      for (let look = 0; look < LOOKS; look += 1) {
        const { data } = await actions.getWorkflowRun({ owner, repo, run_id: run.id });
        if (data.run_attempt >= next.run_attempt) break;
        await pause(LOOK_PAUSE_MS);
      }
      if ([FULL_CHECK, MAC_CHECK].includes(run.name) && isRerun(next))
        await wake("contributor-stop.yml", { run: String(run.id), attempt: String(next.run_attempt) });
    }
  };
  /** Deletes an update's Mac run, then has the failed-check note read the version, whose checks all passed only now. */
  const drop = async (number, run, full) => {
    try {
      await actions.deleteWorkflowRun({ owner, repo, run_id: run.id });
    } catch (error) {
      refused = true;
      say(number, `GitHub refused to delete run ${run.id} (${error?.status ?? "no answer"})`);
      return core.setFailed(`GitHub refused to delete the Mac run on #${number}.`);
    }
    say(number, `deleted the Mac run ${run.id}, ${NO_MACS}`);
    await wake("failed-checks.yml", { run: String(full.id), version: full.head_sha });
  };
  /** Has the failed-check note read each version with a rerun that ended and did not start again, once a version. */
  const tell = async (ended) => {
    const runs = [];
    for (const id of ended) runs.push((await actions.getWorkflowRun({ owner, repo, run_id: id })).data);
    // The note reads the whole version, and nothing at all for a cancelled run without a failed job.
    const rank = (run) => ["success", "cancelled"].indexOf(run.conclusion);
    const told = new Set();
    for (const run of runs.filter((each) => each.status === "completed" && isRerun(each)).toSorted((a, b) => rank(a) - rank(b))) {
      if (told.has(keyOf(run))) continue;
      told.add(keyOf(run));
      await wake("failed-checks.yml", { run: String(run.id), version: run.head_sha });
    }
  };
  /**
   * Starts and reruns what may go now, each version in its turn, and says whether anything waits only for room.
   * The caller has just read what is running.
   * Once something is known to wait, a version that the shared limits turn away is not read: it could add nothing.
   */
  const look = async (reads) => {
    let waits = false;
    let main;
    await reads.startedToday();
    for (const { number, sha, version, named, ended } of await reads.line()) {
      const place = `${number}@${sha}`;
      const noStart = reads.held(version).start;
      // A version whose Linux checks ran may need only its Mac run deleted, which takes no room.
      const mayDrop = reads.startedLately(version) && !needsMacs.has(place);
      if (named && !settled.has(place) && (mayDrop || !(noStart && waits))) {
        const { waiting, linux, full } = await reads.stage(await reads.pull(number));
        if (waiting === 0 || linux === "failed") {
          if (waiting > 0) say(number, "takes no Mac: its Linux checks have not all passed");
          settled.add(place);
        } else if (linux === "running") waits = true;
        else if (noStart && linux === "waiting") {
          say(number, `waits, as every version not yet started does: ${noStart}`);
          waits = true;
        } else {
          const { runs, why, held: onlyRoom, drop: noMacs } = await reads.start(number);
          if (noMacs) await drop(number, runs[0], full);
          else if (!why) {
            await send(number, runs, actions.approveWorkflowRun, "started");
            await reads.limits();
          } else {
            say(number, `not started: ${why}`);
            if (linux === "passed") needsMacs.add(place);
            waits ||= onlyRoom;
          }
          if (!why) continue;
        }
      }
      if (!ended || (reads.held(version).rerun && waits)) continue;
      main ??= await mainJobs(github, owner, repo);
      const judged = await reads.rerun(number, main);
      const runs = judged.filter(({ why }) => !why).map(({ run }) => run);
      if (runs.length > 0) {
        settled.delete(place);
        await send(number, runs, actions.reRunWorkflowFailedJobs, "reran");
        await reads.limits();
      } else for (const { run, why } of judged) if (why && RERUNNABLE.includes(run.conclusion)) say(number, `run ${run.id} not rerun: ${why}`);
      if (judged.some((each) => each.held)) waits = true;
    }
    return waits;
  };

  for (;;) {
    const reads = reader({ github, owner, repo, now });
    if (!(await reads.on())) {
      core.info("The setting is off: nothing was started.");
      return finish();
    }
    const running = await reads.running();
    const before = going;
    going = new Map(running.outside.filter((run) => run.triggering_actor?.login === BOT).map((run) => [run.id, run]));
    // While every place is taken nothing starts or is rerun, so what waited still does and nothing need be read again.
    if (!(reads.full() && held)) held = await look(reads);
    await tell([...before.keys()].filter((id) => !going.has(id)));
    // A refusal shows only once the job ends, and the review that waits on it then starts the checks itself.
    if (refused || (!held && going.size === 0)) return finish();
    if (now() >= until) {
      await wake("outside-start.yml");
      return finish();
    }
    await pause(NEXT_LOOK_MS);
  }
}
