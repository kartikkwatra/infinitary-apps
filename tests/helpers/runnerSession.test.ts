import { describe, expect, it } from "vitest";
import { leaveRunnerSession, withoutRunnerSession } from "./runnerSession";

const providerKeys = {
  GEMINI_API_KEY: "gemini-key-in-the-shell",
  OPENAI_API_KEY: "openai-key-in-the-shell",
  OPENROUTER_API_KEY: "openrouter-key-in-the-shell",
  HF_TOKEN: "hugging-face-token-in-the-shell",
  COPILOT_GITHUB_TOKEN: "copilot-token-in-the-shell",
  GOOGLE_APPLICATION_CREDENTIALS: "/Users/someone/adc.json",
  GOOGLE_CLOUD_LOCATION: "europe-west1",
  Mistral_Api_Key: "a-key-a-windows-shell-spelled-its-own-way",
  hf_token: "a-token-a-windows-shell-spelled-its-own-way",
};

const kept = {
  PATH: "/usr/bin:/bin",
  HOME: "/Users/someone",
  GITHUB_TOKEN: "a-forge-token",
  INFINITARY_AXI_KEY: "an-app-tool-key",
  GOOGLE_CLOUD_PROJECT: "someones-project",
};

const session = {
  CLAUDE_CODE_SESSION_ID: "a-crewmate-session",
  Claude_Code_Entrypoint: "a-windows-shell-spelling",
  GIT_AUTHOR_NAME: "A Crewmate",
};

const shell = { ...kept, ...providerKeys, ...session };

describe("a test run started from a shell that holds model provider keys", () => {
  it("builds a new environment without them, whatever their case", () => {
    expect(withoutRunnerSession(shell)).toEqual(kept);
  });

  it("deletes them in place from the environment it is given", () => {
    const env: NodeJS.ProcessEnv = { ...shell };
    leaveRunnerSession(env);
    expect(env).toEqual(kept);
  });

  it("keeps them in keep mode, deleting only the session's variables", () => {
    const env: NodeJS.ProcessEnv = { ...shell };
    leaveRunnerSession(env, { providerKeys: "keep" });
    expect(env).toEqual({ ...kept, ...providerKeys });
  });
});
