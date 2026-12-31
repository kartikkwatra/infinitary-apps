import { onTestFinished } from "vitest";
import { configureGitRoute } from "../../src/core/hostEnv";

/**
 * This computer signed in to GitHub, for the rest of the test: the git the app
 * starts reaches github.com at the app's own endpoint (docs/forge.md, "Crew
 * git through the app"). Nothing listens at the port, so a test that fetches fails.
 */
export function routeGitHubThroughEndpoint(): void {
  configureGitRoute({
    endpoint: "http://127.0.0.1:9",
    helper: "/helper",
    resetHosts: () => ["github.com"],
    hosts: () => ["github.com"],
    taskKey: (taskId) => `/keys/${taskId}.key`,
    fetchKey: () => "/keys/fetch.key",
    operationKey: () => ({ file: "/keys/operation.key", done: () => {} }),
  });
  onTestFinished(() => configureGitRoute(undefined));
}
