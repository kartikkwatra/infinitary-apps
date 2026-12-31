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
 *
 * A person's shell may also carry a model provider's key, such as
 * `GEMINI_API_KEY` or `OPENAI_API_KEY`. Pi serves a built-in provider whose
 * key it finds in the process environment, so the app under test would list
 * that provider's models and the first mate's automatic pick could land on
 * one no account serves: the first launch then never records its stage
 * greeting. Pi reads such keys from `<NAME>_API_KEY` variables, two tokens
 * (`HF_TOKEN`, `COPILOT_GITHUB_TOKEN`) and Vertex's
 * `GOOGLE_APPLICATION_CREDENTIALS`. Vertex also falls back to gcloud's
 * default credentials in the home folder once a project and
 * `GOOGLE_CLOUD_LOCATION` are set, and a unit run or an installed-app launch
 * keeps the real home, so the location goes too. Amazon Bedrock's `AWS_*`
 * stay with `withoutAwsEnvironment` (`src/shared/awsEnvironment.ts`).
 *
 * Windows looks environment names up whatever their case, so a shell's
 * `Gemini_Api_Key` reaches Pi as `GEMINI_API_KEY` there; names are matched
 * in upper case on every platform.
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

const PROVIDER_KEY_VARIABLES = new Set([
  "HF_TOKEN",
  "COPILOT_GITHUB_TOKEN",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_LOCATION",
]);

type ProviderKeys = { providerKeys?: "drop" | "keep" };

function fromRunnerSession(name: string, { providerKeys = "drop" }: ProviderKeys): boolean {
  const key = name.toUpperCase();
  return (
    key === "AI_AGENT" ||
    key.startsWith("CLAUDE") ||
    key.startsWith("ANTHROPIC_") ||
    (providerKeys === "drop" && (key.endsWith("_API_KEY") || PROVIDER_KEY_VARIABLES.has(key))) ||
    COMMIT_NAME_VARIABLES.has(key) ||
    APP_GIT_VARIABLES.has(key)
  );
}

export function withoutRunnerSession(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !fromRunnerSession(name, {})));
}

/**
 * Drop the runner's session variables from this process. Each runner's
 * global setup calls it before any worker starts, so every worker, app and
 * client the run starts begins without them. A live benchmark attempt
 * (`scripts/bench/attempt.ts`) keeps the provider keys: it enforces its own
 * credential policy (`assertLiveEnvironment`) before it leaves the session,
 * so the test-only filtering stays out of it.
 */
export function leaveRunnerSession(
  env: NodeJS.ProcessEnv = process.env,
  options: ProviderKeys = {},
): void {
  for (const name of Object.keys(env)) {
    if (fromRunnerSession(name, options)) delete env[name];
  }
}
