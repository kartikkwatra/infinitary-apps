import { SECRETS_USE_ENDED_LEAD } from "../../src/core/orchestrator/wakes";
import { browserShellMessages } from "../e2e/browserScript";
import type { Scenario } from "../e2e/mockProvider";
import { providerMessages, sinceLastUser } from "../e2e/providerRequest";
import type { ScriptedCall } from "../helpers/scriptedCalls";

export const TITLE = "run the website's work inside its container";
export const REPORT = "The page is pushed, and its build answers inside.";
export const PAGE_TITLE = "Built inside";
export const COMMIT = "feat: the page the crewmate wrote inside";
export const BRANCH = "inf/container-journey";
/**
 * Outside every shared folder, so only the task's own container holds it. On
 * Linux the crewmate's commands run as the person's own user, not root.
 */
export const MARK = "/var/tmp/infinitary-written-inside";

/** What the crewmate's shell printed under one heading. */
export function reading(printed: string, name: string): string {
  return new RegExp(`^== ${name}\\n([\\s\\S]*?)(?=^== )`, "m").exec(printed)?.[1]?.trim() ?? "";
}

const work = (repository: string) =>
  [
    "exec 2>&1",
    `echo "== os"; uname -s; date +%s%N > ${MARK}`,
    'echo "== env"; env',
    'echo "== folder"; pwd; ls',
    "echo '<p>Written inside</p>' > page.html",
    `git add page.html && git -c user.name=Crew -c user.email=crew@localhost commit -q -m '${COMMIT}'`,
    `echo "== push"; git push '${repository}' HEAD:refs/heads/${BRANCH}`,
    `echo "== main"; git push '${repository}' HEAD:refs/heads/main`,
    'echo "== end"',
  ].join("\n");

/** Serves the mark, which this computer has no copy of. */
const server = (port: number) =>
  `exec node -e 'require("http").createServer((_, s) => { s.setHeader("content-type", "text/html"); s.end("<title>${PAGE_TITLE}</title><p>" + require("fs").readFileSync("${MARK}", "utf8") + "</p>"); }).listen(${port}, "127.0.0.1")'`;

const quoted = (words: string) => `'${words.replaceAll("'", "'\\''")}'`;
const appCommand = (command: string): ScriptedCall => ({ name: "app_command", args: { command } });

/** The task's evidence folder, as its own instructions name it. */
export const evidenceFolder = (body: string): string =>
  /\/[^\s"'`\\]+\/evidence\b/.exec(body)?.[0] ?? "";

/**
 * A crewmate that works in its container: it commits and pushes in its shell,
 * then uses the app's commands to keep a stop, open its page, which the app
 * starts inside, and report.
 */
export function containerCrew(given: {
  repository: string;
  port: number;
  /** What each finished call answered, in order. */
  answered: string[];
}): Scenario {
  return () =>
    ({ body, isFirstmate, wantsStream }) => {
      if (isFirstmate || !wantsStream || !body.includes(TITLE)) return undefined;
      const { readings, pending } = browserShellMessages(providerMessages(body));
      if (pending) return { text: "" };
      const answers = readings.filter(({ role }) => role === "tool").map(({ text }) => text);
      const running = (text: string) => /^running: /m.test(text);
      const finished = answers.filter((text) => !running(text));
      given.answered.splice(0, Number.POSITIVE_INFINITY, ...finished);
      if (running(answers.at(-1) ?? "")) return { calls: [appCommand("infinitary-browser-axi")] };
      const steps: ScriptedCall[] = [
        { name: "bash", args: { command: work(given.repository) } },
        appCommand(
          `infinitary-stops-axi add --label 'keep the mark' ${quoted(`cp ${MARK} ${evidenceFolder(body)}/stopped`)}`,
        ),
        appCommand(
          `infinitary-browser-axi open http://127.0.0.1:${given.port}/ --start ${quoted(server(given.port))} --within 60`,
        ),
        appCommand(`infinitary-task-axi report --text '${REPORT}' --summary '${REPORT}'`),
      ];
      const next = steps[finished.length];
      return next ? { calls: [next] } : { text: "done" };
    };
}

export const PLACED_REPORT = "The page is written on the other computer.";
export const PLACED_COMMIT = "feat: the page written on the other computer";

/** A Claude crewmate's two shell calls and its report: what the first leaves its shell in, the second starts from. */
export const placedCrew =
  (answered: string[]): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream) return undefined;
    const { readings, pending } = browserShellMessages(providerMessages(body));
    if (pending) return { text: "" };
    const finished = readings.filter(({ role }) => role === "tool").map(({ text }) => text);
    answered.splice(0, Number.POSITIVE_INFINITY, ...finished);
    const steps: ScriptedCall[] = [
      {
        name: "bash",
        args: {
          command: [
            `echo "== os"; uname -s; date +%s%N > ${MARK}`,
            "mkdir -p pages && cd pages && echo '<p>Written inside</p>' > page.html",
            "export LEFT_BEHIND=1",
            'echo "== end"',
          ].join("\n"),
        },
      },
      {
        name: "bash",
        args: {
          command: [
            'echo "== folder"; pwd; echo "== setting"; echo "$LEFT_BEHIND"',
            `git add page.html && git -c user.name=Crew -c user.email=crew@localhost commit -q -m '${PLACED_COMMIT}'`,
            'echo "== end"',
          ].join("\n"),
        },
      },
      appCommand(
        `infinitary-task-axi report --text '${PLACED_REPORT}' --summary '${PLACED_REPORT}'`,
      ),
    ];
    const next = steps[finished.length];
    return next ? { calls: [next] } : { text: "done" };
  };

/** Names the project, or the stand-in first mate files the task in the personal workspace. */
export const MOVING_TITLE = "keep the website's server up inside its container";

/** The stop a moving crewmate keeps in each container: it finds that container's own mark, or fails. */
export const markStop = (mark: string) => `server ${mark}`;

/**
 * A crewmate that marks each container it finds itself in and registers a
 * stop for it, at its start and again each time it is told it moved.
 */
export const movingCrew =
  (/** Each mark whose stop is registered. */ kept: Set<string>): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(MOVING_TITLE)) return undefined;
    const { results } = sinceLastUser(body);
    if (results.length === 0)
      return {
        calls: [
          {
            name: "bash",
            args: {
              command: `[ -e ${MARK} ] || date +%s%N > ${MARK}; echo "== mark"; cat ${MARK}; echo "== end"`,
            },
          },
        ],
      };
    const mark = reading(results[0] ?? "", "mark");
    if (results.length > 1) {
      kept.add(mark);
      return { text: "The server is up." };
    }
    return {
      calls: [
        appCommand(
          `infinitary-stops-axi add --label ${quoted(markStop(mark))} ${quoted(`grep -q ${mark} ${MARK}`)}`,
        ),
      ],
    };
  };

export const SECRET_TITLE = "check the website's deploy key inside its container";
export const SECRET_REPORT = "The deploy key works inside the container.";
export const SECRET_REFERENCE = "website-deploy";
export const SECRET_VALUE = "invented-website-deploy-value";
/** The program and what it received are outside every shared folder, so only the task's own container holds them. */
const SECRET_PROGRAM = "/var/tmp/infinitary-check-key.sh";
export const SECRET_RECEIVED = "/var/tmp/infinitary-received";

/**
 * A crewmate that writes a program inside its container and asks Secrets to
 * run it there: a check first, then the ask, and once its end arrives the
 * receipt and a report. The program prints the value, as a careless one can.
 */
export const secretCrew =
  (/** What each app command answered, in order. */ answered: string[]): Scenario =>
  () => {
    const inject = (verb: string) =>
      appCommand(
        `infinitary-secrets-axi ${verb} --env ${quoted(JSON.stringify({ DEPLOY_KEY: SECRET_REFERENCE }))} ${verb === "inject" ? `--reason ${quoted(SECRET_TITLE)} --id container-proof ` : ""}-- /bin/sh ${SECRET_PROGRAM}`,
      );
    let asked = false;
    return ({ body, isFirstmate, wantsStream }) => {
      if (isFirstmate || !wantsStream || !body.includes(SECRET_TITLE)) return undefined;
      const { user, results } = sinceLastUser(body);
      const said = results.at(-1) ?? "";
      const end = /: completed\./.test(user) && user.includes(SECRETS_USE_ENDED_LEAD);
      if (!end) {
        if (asked) {
          if (said) answered[1] = said;
          return { text: "The protected run waits." };
        }
        if (results.length === 0)
          return {
            calls: [
              {
                name: "bash",
                args: {
                  command: `printf '%s\\n' 'uname -s > ${SECRET_RECEIVED}' 'printf %s "$DEPLOY_KEY" >> ${SECRET_RECEIVED}' 'echo "$DEPLOY_KEY"' > ${SECRET_PROGRAM}`,
                },
              },
            ],
          };
        if (results.length === 1) return { calls: [inject("check")] };
        answered[0] = said;
        asked = true;
        return { calls: [inject("inject")] };
      }
      if (results.length === 0) return { calls: [appCommand("infinitary-secrets-axi")] };
      if (results.length === 1) {
        answered[2] = said;
        return {
          calls: [
            appCommand(
              `infinitary-task-axi report --text '${SECRET_REPORT}' --summary '${SECRET_REPORT}'`,
            ),
          ],
        };
      }
      return { text: "done" };
    };
  };

export const INSIDE_TITLE = "write the website's page with nothing shared";
export const INSIDE_REPORT = "The page is committed inside its container.";
export const INSIDE_COMMIT = "feat: the page kept inside the container";
export const INSIDE_PAGE = "<p>Written where nothing is shared</p>\n";
export const INSIDE_STEP = "Keep the page inside";
/** Loopback inside is the container's own, so no other test has this port. */
const INSIDE_PORT = 8123;

/**
 * A crewmate whose working copy is in its container too: its own file tools
 * write and read a page there, its shell commits it and leaves a proof in the
 * task's evidence folder, and a stop leaves another as the task closes. One
 * app command reads a plan its shell left in the temporary folder, and another
 * takes a picture its shell then reads.
 */
export const insideCrew =
  (answered: string[]): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(INSIDE_TITLE)) return undefined;
    const { readings, pending } = browserShellMessages(providerMessages(body));
    if (pending) return { text: "" };
    const answers = readings.filter(({ role }) => role === "tool").map(({ text }) => text);
    const running = (text: string) => /^running: /m.test(text);
    const finished = answers.filter((text) => !running(text));
    answered.splice(0, Number.POSITIVE_INFINITY, ...finished);
    if (running(answers.at(-1) ?? "")) return { calls: [appCommand("infinitary-browser-axi")] };
    const evidence = evidenceFolder(body);
    const plan = `${evidence.slice(0, -"evidence".length)}temp/plan.json`;
    const steps: ScriptedCall[] = [
      { name: "write", args: { path: "page.html", content: INSIDE_PAGE } },
      { name: "read", args: { path: "page.html" } },
      {
        name: "bash",
        args: {
          command: [
            "exec 2>&1",
            'echo "== page"; cat page.html',
            `git add page.html && git -c user.name=Crew -c user.email=crew@localhost commit -q -m '${INSIDE_COMMIT}'`,
            `cat page.html > ${quoted(`${evidence}/proof.html`)}`,
            `echo ${quoted(JSON.stringify([{ label: INSIDE_STEP, short: "Keep", state: "current" }]))} > ${quoted(plan)}`,
            'echo "== end"',
          ].join("\n"),
        },
      },
      appCommand(`infinitary-task-axi progress --text 'Kept' --plan-json ${quoted(`@${plan}`)}`),
      appCommand(
        `infinitary-browser-axi open http://127.0.0.1:${INSIDE_PORT}/page.html --start ${quoted(`exec python3 -m http.server ${INSIDE_PORT} --bind 127.0.0.1`)} --within 60`,
      ),
      appCommand("infinitary-browser-axi screenshot page"),
      {
        name: "bash",
        args: {
          // xargs leaves one space between the bytes, where macOS's od writes two.
          command: `echo "== picture"; head -c 4 ${quoted(`${evidence}/page.png`)} | od -An -tx1 | xargs; echo "== end"`,
        },
      },
      appCommand(
        `infinitary-stops-axi add --label 'keep the page' ${quoted(`cp page.html ${quoted(`${evidence}/stopped.html`)}`)}`,
      ),
      appCommand(
        `infinitary-task-axi report --text '${INSIDE_REPORT}' --summary '${INSIDE_REPORT}'`,
      ),
    ];
    const next = steps[finished.length];
    return next ? { calls: [next] } : { text: "done" };
  };

export const CLAUDE_INSIDE_TITLE = "change the website's page with Claude and nothing shared";
export const CLAUDE_INSIDE_REPORT = "The page is changed and committed inside its container.";
export const CLAUDE_INSIDE_COMMIT = "feat: the page Claude changed inside the container";
export const CLAUDE_INSIDE_PAGE = "<h1>Website</h1>\n<p>Changed inside</p>\n";

/**
 * A Claude crewmate whose working copy is inside its environment: its own
 * Write, Read and Edit make and change a page there, and its next command
 * commits it. Before each step it tells `at` the working copy's folder.
 */
export const claudeInsideCrew =
  (answered: string[], at: (folder: string) => void): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(CLAUDE_INSIDE_TITLE)) return undefined;
    const { readings, pending } = browserShellMessages(providerMessages(body));
    if (pending) return { text: "" };
    const finished = readings.filter(({ role }) => role === "tool").map(({ text }) => text);
    answered.splice(0, Number.POSITIVE_INFINITY, ...finished);
    const folder = reading(finished[0] ?? "", "folder");
    if (folder) at(folder);
    const page = `${folder}/page.html`;
    const steps: ScriptedCall[] = [
      {
        name: "bash",
        args: {
          command: 'echo "== os"; uname -s; echo "== folder"; pwd; echo "== end"',
        },
      },
      {
        name: "Write",
        args: { file_path: page, content: "<h1>Website</h1>\n<p>Draft</p>\n" },
      },
      { name: "Read", args: { file_path: page } },
      {
        name: "Edit",
        args: { file_path: page, old_string: "Draft", new_string: "Changed inside" },
      },
      {
        name: "bash",
        args: {
          command: [
            'echo "== page"; cat page.html; echo "== end"',
            `git add page.html && git -c user.name=Crew -c user.email=crew@localhost commit -q -m '${CLAUDE_INSIDE_COMMIT}'`,
          ].join("\n"),
        },
      },
      appCommand(
        `infinitary-task-axi report --text '${CLAUDE_INSIDE_REPORT}' --summary '${CLAUDE_INSIDE_REPORT}'`,
      ),
    ];
    const next = steps[finished.length];
    return next ? { calls: [next] } : { text: "done" };
  };

export const CLOUD_TITLE = "write the website's page in a cloud machine";
export const CLOUD_REPORT = "The page is committed in the cloud machine.";
export const CLOUD_COMMIT = "feat: the page kept in the cloud machine";
export const CLOUD_PAGE = "<p>Written at a cloud provider</p>\n";
/** Loopback inside is the machine's own, so no other test has this port. */
export const CLOUD_PORT = 8124;

/**
 * A crewmate whose commands run at a cloud provider: its own file tools write
 * a page there, its shell commits it and says what else is inside, the task's
 * browser opens the page the app served there, and a stop leaves a proof in
 * the evidence folder as the task closes.
 */
export const cloudCrew =
  (answered: string[]): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(CLOUD_TITLE)) return undefined;
    const { readings, pending } = browserShellMessages(providerMessages(body));
    if (pending) return { text: "" };
    const answers = readings.filter(({ role }) => role === "tool").map(({ text }) => text);
    const running = (text: string) => /^running: /m.test(text);
    const finished = answers.filter((text) => !running(text));
    answered.splice(0, Number.POSITIVE_INFINITY, ...finished);
    if (running(answers.at(-1) ?? "")) return { calls: [appCommand("infinitary-browser-axi")] };
    const evidence = evidenceFolder(body);
    const steps: ScriptedCall[] = [
      { name: "write", args: { path: "page.html", content: CLOUD_PAGE } },
      {
        name: "bash",
        args: {
          command: [
            "exec 2>&1",
            'echo "== page"; cat page.html',
            'echo "== app"; command -v infinitary-task-axi || echo none',
            'echo "== env"; env',
            `git add page.html && git -c user.name=Crew -c user.email=crew@localhost commit -q -m '${CLOUD_COMMIT}'`,
            'echo "== end"',
          ].join("\n"),
        },
      },
      appCommand(
        `infinitary-browser-axi open http://127.0.0.1:${CLOUD_PORT}/page.html --start ${quoted(`exec python3 -m http.server ${CLOUD_PORT} --bind 127.0.0.1`)} --within 60`,
      ),
      appCommand(
        `infinitary-stops-axi add --label 'keep the page' ${quoted(`cp page.html ${quoted(`${evidence}/stopped.html`)}`)}`,
      ),
      appCommand(`infinitary-task-axi report --text '${CLOUD_REPORT}' --summary '${CLOUD_REPORT}'`),
    ];
    const next = steps[finished.length];
    return next ? { calls: [next] } : { text: "done" };
  };

/** Two tasks, since each leaves its machine once: by its record, and by the card. */
export const LEAVING_TITLE = "draw website page";
export const LEAVING_BY_CARD_TITLE = "check website page";
export const LEAVING_MISSING = "Xcode 27, which needs macOS";
export const LEAVING_REPORT =
  "The page is drawn; its test needs a program this machine cannot have.";
export const LEFT_REPORT = "The work goes on outside the cloud machine.";
export const LEAVING_COMMIT = "feat: the page drawn in the cloud machine";
export const LEAVING_PAGE = "<p>Drawn at a cloud provider</p>\n";
export const LEAVING_NOTES = "the page's colors\n";

/**
 * A crewmate that commits a page, leaves notes in no commit and a proof in its
 * evidence folder, then reports; the one that leaves by the card says what its
 * cloud machine lacks. Told that its task left the machine, it says where its
 * shell is and what is there.
 */
export const leavingCrew =
  (
    /** What its shell printed after the move, by the task's title. */ after: Map<string, string>,
  ): Scenario =>
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream) return undefined;
    const title = [LEAVING_TITLE, LEAVING_BY_CARD_TITLE].find((words) => body.includes(words));
    if (!title) return undefined;
    const { user, results } = sinceLastUser(body);
    const report = (text: string, more = "") =>
      appCommand(`infinitary-task-axi report --text '${text}' --summary '${text}'${more}`);
    const steps: ScriptedCall[] = user.includes("Your task left its cloud sandbox")
      ? [
          {
            name: "bash",
            args: {
              command: `exec 2>&1; echo "== inside"; [ -e ${MARK} ] && echo yes || echo no; echo "== log"; git log --format=%s; echo "== status"; git status --short; echo "== notes"; cat notes.md; echo "== end"`,
            },
          },
          // Outside the sandbox the app's commands run in its own shell.
          {
            name: "bash",
            args: {
              command: `infinitary-task-axi report --text '${LEFT_REPORT}' --summary '${LEFT_REPORT}'`,
            },
          },
        ]
      : user.includes(title)
        ? [
            { name: "write", args: { path: "page.html", content: LEAVING_PAGE } },
            {
              name: "bash",
              args: {
                command: [
                  `git add page.html && git -c user.name=Crew -c user.email=crew@localhost commit -q -m '${LEAVING_COMMIT}'`,
                  `printf '${LEAVING_NOTES.trim().replaceAll("'", "'\\''")}\\n' > notes.md; date > ${MARK}`,
                  `cat page.html > ${quoted(`${evidenceFolder(body)}/drawn.html`)}`,
                ].join("\n"),
              },
            },
            report(
              LEAVING_REPORT,
              title === LEAVING_BY_CARD_TITLE ? ` --sandbox-lacks '${LEAVING_MISSING}'` : "",
            ),
          ]
        : [];
    if (results.length === steps.length && steps.length === 2) after.set(title, results[0] ?? "");
    const next = steps[results.length];
    return next ? { calls: [next] } : { text: "done" };
  };
