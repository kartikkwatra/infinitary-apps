import * as m from "@shared/i18n/messages.generated";
import type { IntegrationView } from "@shared/integrations";
import { isSlackAddress } from "@shared/slack";
import { isXAddress } from "@shared/x";

/**
 * The entry a web MCP server's service may keep listing after Remove or Sign
 * in again (docs/integrations.md, "MCP servers that sign in"): each sign-in
 * registers Infinitary there as a new app, and revoking its keys does not take
 * that app off every service's list, so Settings says where to clear it.
 */
export type McpLeftover = {
  name: string;
  after: "removed" | "signed-in-again";
  /**
   * Notion's own place, read in Notion's settings: its Remove under Enabled
   * clients left such entries listed, and only Disconnect under Manage
   * workspace clients cleared them (INF-6509). Every other service is named
   * by its connected apps page.
   */
  place: "notion" | "connected-apps";
};

const NOTION_HOST = "mcp.notion.com";

function webHost(runs: string): string | null {
  try {
    const url = new URL(runs);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.hostname.toLowerCase()
      : null;
  } catch {
    return null;
  }
}

/**
 * The note for a row just removed or signed in again, or none. A program, a
 * server with no sign-in and a row never signed in leave nothing behind; X's
 * removal has its own note, and Sign in again on X or Slack uses the person's
 * own app again rather than registering a new one.
 */
export function mcpLeftover(
  row: Pick<IntegrationView, "kind" | "name" | "runs" | "signIn" | "firstSignIn">,
  after: McpLeftover["after"],
): McpLeftover | null {
  if (row.kind !== "mcp" || !row.signIn || row.firstSignIn || !row.runs) return null;
  const host = webHost(row.runs);
  if (host === null || isXAddress(row.runs)) return null;
  if (after === "signed-in-again" && isSlackAddress(row.runs)) return null;
  return { name: row.name, after, place: host === NOTION_HOST ? "notion" : "connected-apps" };
}

export function mcpLeftoverWords(leftover: McpLeftover): string {
  const name = { name: leftover.name };
  if (leftover.after === "removed")
    return leftover.place === "notion"
      ? m.integrationsMcpLeftoverRemovedNotion(name)
      : m.integrationsMcpLeftoverRemoved(name);
  return leftover.place === "notion"
    ? m.integrationsMcpLeftoverSignedInAgainNotion(name)
    : m.integrationsMcpLeftoverSignedInAgain(name);
}
