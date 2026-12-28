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
