/**
 * The variables a test run inherits from the session that started it, and
 * that a run in CI never has. A Claude crewmate's shell hands every command
 * it runs `CLAUDECODE`, `AI_AGENT` and its own `CLAUDE_*` (its messaging
 * socket and token, its session id, effort, pid and entrypoint); a person's
 * shell may carry `ANTHROPIC_*` for their own client. Through `hostEnv()`
 * they would reach the e2e app and every boxed Claude client, ahead of the
 * SDK's own entrypoint and version (FI3-741). Every crewmate's shell also
 * carries its commit name in `GIT_AUTHOR_*` and `GIT_COMMITTER_*`
 * (`src/core/workspace/commitName.ts`), which git ranks above the names a
 * test's own commits pass or save. And every child the app starts, a
 * crewmate's shell among them, carries the app's git half
 * (`gitRouteEnv` in `src/core/hostEnv.ts`): its route to the real app's git
 * endpoint and the task's key would send a test's git through the real
 * app, and an inherited `GIT_CONFIG_PARAMETERS` stays ahead of the app's
 * own credential-helper resets, so a test reading which hosts the app
 * resets would read the shell's as well (#1148). An older app's shell
 * carries its askpass helper and sign-in folder instead. A test that wants
 * one names it in the environment it builds.
 */
const COMMIT_NAME_VARIABLES = new Set([
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
]);

const APP_GIT_VARIABLES = new Set([
  "CARGO_NET_GIT_FETCH_WITH_CLI",
  "GCM_INTERACTIVE",
  "GIT_ASKPASS",
  "GIT_CONFIG_PARAMETERS",
  "GIT_TERMINAL_PROMPT",
  "INFINITARY_GIT_KEY",
  "INFINITARY_GIT_SIGNIN_DIR",
  "SSH_ASKPASS",
  "SSH_ASKPASS_REQUIRE",
]);

function fromRunnerSession(name: string): boolean {
  return (
    name === "AI_AGENT" ||
    name.startsWith("CLAUDE") ||
    name.startsWith("ANTHROPIC_") ||
    COMMIT_NAME_VARIABLES.has(name) ||
    APP_GIT_VARIABLES.has(name)
  );
}

export function withoutRunnerSession(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !fromRunnerSession(name)));
}

/**
 * Drop the runner's session variables from this process. Each runner's
 * global setup calls it before any worker starts, so every worker, app and
 * client the run starts begins without them.
 */
export function leaveRunnerSession(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of Object.keys(env)) {
    if (fromRunnerSession(name)) delete env[name];
  }
}
