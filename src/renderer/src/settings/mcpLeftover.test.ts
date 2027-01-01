import * as m from "@shared/i18n/messages.generated";
import { SLACK_MCP_ADDRESS } from "@shared/slack";
import { X_MCP_ADDRESS } from "@shared/x";
import { describe, expect, it } from "vitest";
import { mcpLeftover, mcpLeftoverWords } from "./mcpLeftover";

const NOTION = {
  kind: "mcp",
  name: "Notion",
  runs: "https://mcp.notion.com/mcp",
  signIn: true,
} as const;
const LINEAR = { ...NOTION, name: "Linear", runs: "https://mcp.linear.app/mcp" } as const;

describe("the note on a web MCP server's leftover entry", () => {
  it("names Notion's own place after Remove and after Sign in again", () => {
    const removed = mcpLeftover(NOTION, "removed");
    expect(removed).toEqual({ name: "Notion", after: "removed", place: "notion" });
    expect(removed && mcpLeftoverWords(removed)).toBe(
      m.integrationsMcpLeftoverRemovedNotion({ name: "Notion" }),
    );
    const again = mcpLeftover({ ...NOTION, name: "Work notes" }, "signed-in-again");
    expect(again && mcpLeftoverWords(again)).toBe(
      m.integrationsMcpLeftoverSignedInAgainNotion({ name: "Work notes" }),
    );
  });

  it("names any other service's connected apps page by the row's name", () => {
    const removed = mcpLeftover(LINEAR, "removed");
    expect(removed && mcpLeftoverWords(removed)).toBe(
      m.integrationsMcpLeftoverRemoved({ name: "Linear" }),
    );
    const again = mcpLeftover(LINEAR, "signed-in-again");
    expect(again && mcpLeftoverWords(again)).toBe(
      m.integrationsMcpLeftoverSignedInAgain({ name: "Linear" }),
    );
  });

  it("says nothing where nothing earlier stays registered", () => {
    expect(mcpLeftover({ ...LINEAR, signIn: undefined }, "removed")).toBeNull();
    expect(mcpLeftover({ ...LINEAR, firstSignIn: true }, "signed-in-again")).toBeNull();
    expect(mcpLeftover({ ...LINEAR, runs: "npx -y @example/mcp" }, "removed")).toBeNull();
    expect(mcpLeftover({ ...LINEAR, kind: "google" }, "removed")).toBeNull();
    // X has its own removal note, and X and Slack sign in again with the person's own app.
    expect(mcpLeftover({ ...LINEAR, runs: X_MCP_ADDRESS }, "removed")).toBeNull();
    expect(mcpLeftover({ ...LINEAR, runs: SLACK_MCP_ADDRESS }, "signed-in-again")).toBeNull();
    expect(mcpLeftover({ ...LINEAR, runs: SLACK_MCP_ADDRESS }, "removed")).not.toBeNull();
  });
});
