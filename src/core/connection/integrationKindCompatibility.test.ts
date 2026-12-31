import type { IntegrationsView } from "@shared/integrations";
import { expect, it } from "vitest";
import { connectClient } from "../../../tests/helpers/connectionClient";
import { home } from "../../../tests/helpers/connectionHome";
import type { CoreDispatch } from "../dispatcher";

// Discord's kind (`discord-integration`, part 1 of the approved Discord plan) and a cloud sandbox
// provider's (`cloud-sandboxes`, INF-23026's approved design: "An older window or phone is not
// offered the new kind of row, as with Discord's"): a view from before reads the kind list
// strictly, so it is never answered or pushed such a row or its chip; a view naming the change
// reads both.
const NEWER = [
  {
    change: "discord-integration",
    others: ["x-integration", "cloud-sandboxes"],
    row: {
      id: "discord",
      kind: "discord",
      name: "Discord",
      account: "Harbor Helper",
      health: "ok",
      paused: false,
      actions: [],
      discord: {
        application: "1312154487365537812",
        messageContent: true,
        servers: [{ id: "1290431622385471548", name: "Harbor Crew" }],
      },
    },
  },
  {
    change: "cloud-sandboxes",
    others: ["x-integration", "discord-integration"],
    row: {
      id: "e2b",
      kind: "cloud-sandboxes",
      name: "E2B",
      account: null,
      health: "ok",
      paused: false,
      actions: [],
      cloud: {
        provider: "e2b",
        limitUsd: 10,
        leaseMinutes: 30,
        usedUsd: 3.1,
        tasks: [{ task: "SHOP-12", title: "Fix the cart", running: true }],
        allowed: ["shop"],
      },
    },
  },
] satisfies { change: string; others: string[]; row: IntegrationsView["integrations"][number] }[];

it.each(NEWER)(
  "leaves a kind's rows and chip out for a view without $change",
  async ({ change, others, row }) => {
    const notion = {
      id: "mcp-notion",
      kind: "mcp" as const,
      name: "Notion",
      account: null,
      health: "ok" as const,
      paused: false,
      runs: "https://mcp.notion.com/mcp",
      actions: [],
    };
    const listed: IntegrationsView = {
      integrations: [notion, row],
      addable: [
        { kind: "mcp", name: "MCP server" },
        { kind: row.kind, name: row.name },
      ],
    };
    const at = await home({
      dispatch: (async (channel) => {
        if (channel === "inf:integrations:list") return listed;
        throw new Error("Unexpected request");
      }) as CoreDispatch,
    });
    const grant = await at.join();
    const older = await connectClient(grant, { changes: others });
    const current = await connectClient(grant, { changes: [...others, change] });
    const asOlder = {
      ...listed,
      integrations: [notion],
      addable: [{ kind: "mcp", name: "MCP server" }],
    };
    expect(await older.invoke("inf:integrations:list", [])).toEqual(asOlder);
    expect(await current.invoke("inf:integrations:list", [])).toEqual(listed);
    at.events.emit("inf:integrations", listed);
    expect((await older.push((push) => push.channel === "inf:integrations")).payload).toEqual(
      asOlder,
    );
    expect((await current.push((push) => push.channel === "inf:integrations")).payload).toEqual(
      listed,
    );
    await older.close();
    await current.close();
  },
);
