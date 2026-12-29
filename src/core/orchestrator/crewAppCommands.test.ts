import { expect, it } from "vitest";
import { type AppToolRuntime, appToolCommandsOn } from "../axi/appToolSwitch";
import { appToolWordsChosen } from "../axi/appToolWords";
import { contractChange } from "../connection/contractChanges";
import { LOCAL_MACHINE_ID } from "../session/session";
import { openInWords, opensGuides, servesAppCommands } from "./crewAppCommands";
import type { TaskRuntime } from "./crewRuntime";
import type { CrewmateSpec } from "./crewSession";

// Intent: INF-9584's approved plan, part 6 (`switch`), and its review, with
// part 9 (`switch-on`): commands on in alpha builds, off in release builds,
// INF-14533's answer `claude-release`: on in release builds for Claude
// crewmates, INF-15568's answer: for Antigravity crewmates too, and INF-15109's
// answer `release`: for Pi crewmates too; and INF-15538's approved plan, part 6
// (`shell-less`): an unsafe data reader and a crewmate with no task channel get
// them through a command tool, following their runtime's switch. A bounded
// check over every case below, run on the real switch and the real open, of
// four rules:
// 1. With no environment setting, a crewmate on every runtime is switched to
//    commands in every build; with `none` it opens with the spec it had and in
//    tools words.
// 2. An unsafe data reader, which has no shell, is never served commands in a
//    shell, only through its command tool.
// 3. Here, a crewmate is served commands in its shell where this Mac's task
//    channel grants them, and otherwise through its command tool.
// 4. A computer that runs work is never asked for commands in a shell unless
//    it lists the app-tool-commands contract change and supports task
//    commands, whether or not it supports a task browser (INF-10427,
//    policy-browser-off), and never for the command tool unless it lists
//    app-command-tool.
// And, from INF-16001's approved plan, part 4 ("Move them"), with every setup
// keeping every rule: a guide is named only where the crewmate can open it.
// 5. An unsafe data reader never opens guides. Here, any other crewmate opens
//    them through the commands it is served or the shell this Mac's task
//    channel grants; there, only on a computer that lists crew-guides and
//    serves it commands or supports task commands. Every other is opened with
//    no guides, which puts each guide's text in its prompt.
// Bound: 3 runtimes x 2 reader states x 2 builds x 5 environment settings x
// 34 places (2 local grant states and 32 combinations of the remote facts).

const RUNTIMES: AppToolRuntime[] = ["claude", "pi", "antigravity"];
const ALPHA = "0.8.16-alpha.131";
const BUILDS = [ALPHA, "0.8.16"];
const SETTINGS: (string | undefined)[] = [undefined, "all", "pi", "claude,antigravity", "none"];
type Place =
  | { local: true; grant: boolean }
  | {
      local: false;
      lists: boolean;
      tool: boolean;
      commands: boolean;
      browsers: boolean;
      guides: boolean;
    };
const PLACES: Place[] = [
  { local: true, grant: true },
  { local: true, grant: false },
  ...[true, false].flatMap((lists) =>
    [true, false].flatMap((tool) =>
      [true, false].flatMap((commands) =>
        [true, false].flatMap((browsers) =>
          [true, false].map((guides) => ({
            local: false as const,
            lists,
            tool,
            commands,
            browsers,
            guides,
          })),
        ),
      ),
    ),
  ),
];
const CHANGE = contractChange("app-tool-commands");
const TOOL_CHANGE = contractChange("app-command-tool");
const GUIDES_CHANGE = contractChange("crew-guides");
const REMOTE = "mac-studio";

function reachAt(place: Place, version: string, setting: string | undefined) {
  const env = setting === undefined ? {} : { INFINITARY_APP_TOOL_COMMANDS: setting };
  return {
    appToolCommands: (backend: string) => appToolCommandsOn("crewmate", backend, { version, env }),
    ...(place.local && place.grant ? { taskCommands: { grantAppTools: () => undefined } } : {}),
    machines: {
      keepsBrowsers: (id: string) => id === REMOTE && !place.local && place.browsers,
      keepsTaskCommands: (id: string) => id === REMOTE && !place.local && place.commands,
      listsChange: (id: string, change: string) =>
        id === REMOTE &&
        !place.local &&
        ((change === CHANGE && place.lists) ||
          (change === TOOL_CHANGE && place.tool) ||
          (change === GUIDES_CHANGE && place.guides)),
    },
  } as unknown as Parameters<typeof servesAppCommands>[0];
}

it("serves commands only where every rule allows, across every bounded case", async () => {
  let cases = 0;
  for (const runtime of RUNTIMES)
    for (const fenced of [false, true])
      for (const version of BUILDS)
        for (const setting of SETTINGS)
          for (const place of PLACES) {
            cases++;
            const crewmate = {
              taskId: "t1",
              cwd: "/work/t1",
              machineId: place.local ? LOCAL_MACHINE_ID : REMOTE,
              fenced,
            } as CrewmateSpec;
            const reach = reachAt(place, version, setting);
            const named = setting?.split(",") ?? [];
            const settingOn = !named.includes("none");
            const shellHolds = place.local ? place.grant : place.lists && place.commands;
            const toolHolds = place.local || place.tool;
            const expected = !settingOn
              ? undefined
              : !fenced && shellHolds
                ? "shell"
                : toolHolds
                  ? "tool"
                  : undefined;
            const at = `${runtime} fenced=${fenced} ${version} ${setting} ${JSON.stringify(place)}`;
            expect(servesAppCommands(reach, runtime, crewmate), at).toBe(expected);
            const shellRuns = place.local ? place.grant : place.commands;
            const guides =
              !fenced && (place.local || place.guides) && (expected !== undefined || shellRuns);
            expect(opensGuides(reach, crewmate, expected), at).toBe(guides);
            const held = guides ? { ...crewmate, guides: true } : crewmate;
            const task = {} as TaskRuntime;
            let opened: CrewmateSpec | undefined;
            let words: string | undefined;
            await openInWords(reach, task, runtime, crewmate, async (served) => {
              opened = served;
              words = appToolWordsChosen();
            });
            if (expected === "shell") {
              expect(opened, at).toEqual({ ...held, appCommands: true });
              expect([task.appToolWords, words], at).toEqual(["commands", "commands"]);
            } else if (expected === "tool") {
              expect(opened, at).toEqual({ ...held, appCommands: true, appCommandTool: true });
              expect([task.appToolWords, words], at).toEqual(["commands", "commands"]);
            } else {
              // Rule 1: the open receives the spec it had, in tools words.
              expect(opened, at).toEqual(held);
              expect([task.appToolWords, words], at).toEqual(["tools", "tools"]);
            }
            if (fenced) expect(expected, at).not.toBe("shell");
          }
  expect(cases).toBe(2040);
});
