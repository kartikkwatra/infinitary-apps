import { expect, it } from "vitest";
import { readClaudePersonEnv, withClaudePersonEnv } from "./claudePersonEnv";

/**
 * Bounded check of an outside report: a person who turned Claude Code's
 * telemetry off in their own Claude settings had it on in every client the
 * app started. The rule: a client gets each privacy switch as the person's
 * settings file writes it, else as their login shell does, else as the app
 * was started with it, an empty value included; a switch set nowhere stays
 * unset, and nothing else of the three changes the client's environment.
 *
 * Every switch Claude Code names, over every combination of the three
 * places, each leaving it out or holding one of the values people write, a
 * settings file that cannot be read included, on macOS and on Windows.
 */

const SWITCHES = [
  "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
  "DISABLE_TELEMETRY",
  "DO_NOT_TRACK",
  "DISABLE_ERROR_REPORTING",
  "CLAUDE_CODE_DISABLE_FEATURE_FLAGS",
  "DISABLE_GROWTHBOOK",
  "DISABLE_FEEDBACK_COMMAND",
  "DISABLE_BUG_COMMAND",
  "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY",
  "CLAUDE_CODE_DISABLE_OFFICIAL_MARKETPLACE_AUTOINSTALL",
];
const VALUES = [undefined, "", "0", "1", "true"];
const UNREADABLE = Symbol("a settings file that cannot be read");
const FILES: (string | undefined | typeof UNREADABLE)[] = [...VALUES, UNREADABLE];

type Resolve = NonNullable<Parameters<typeof readClaudePersonEnv>[0]>;

/** The person's settings file with one switch, among keys that must stay out of a client. */
function settingsFile(key: string, value: string | undefined | typeof UNREADABLE): Resolve {
  return async () => {
    if (value === UNREADABLE) throw new Error("settings unreadable");
    return {
      effective: {},
      provenance: {},
      sources: [
        {
          source: "user",
          settings: {
            env: {
              ANTHROPIC_API_KEY: "sk-made-up",
              NODE_OPTIONS: "--require ./x.js",
              ...(value === undefined ? {} : { [key]: value }),
            },
            hooks: {},
            permissions: { allow: ["Bash"] },
          },
        },
        { source: "managed", settings: { env: { [key]: "managed" } } },
      ],
    } as Awaited<ReturnType<Resolve>>;
  };
}

it("gives a client each switch as the settings file writes it, else the login shell, else the app's own environment, and changes nothing else", async () => {
  const OTHER = { PATH: "/usr/bin", OTEL_LOGS_EXPORTER: "otlp" };
  let cases = 0;
  for (const platform of ["darwin", "win32"] as const)
    for (const key of SWITCHES)
      for (const launch of VALUES)
        for (const shell of VALUES)
          for (const file of FILES) {
            cases += 1;
            const person = await readClaudePersonEnv(settingsFile(key, file), async () => ({
              OTEL_LOGS_EXPORTER: "none",
              ...(shell === undefined ? {} : { [key]: shell }),
            }));
            const env = withClaudePersonEnv(
              { ...OTHER, ...(launch === undefined ? {} : { [key]: launch }) },
              person,
              platform,
            );
            const wanted = (file === UNREADABLE ? undefined : file) ?? shell ?? launch;
            expect(
              env,
              `${platform} ${key}: app ${launch}, shell ${shell}, file ${String(file)}`,
            ).toEqual({ ...OTHER, ...(wanted === undefined ? {} : { [key]: wanted }) });
          }
  expect(cases).toBe(2 * 10 * 5 * 5 * 6);
});
