import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectorTlsFixture } from "../../../../../tests/helpers/collectorTlsFixture";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import {
  closeOpened,
  opened,
  serviceIn,
  task,
} from "../../../../../tests/helpers/mcpIntegrationHome";
import { serveSignIn } from "../../../../../tests/helpers/mcpSignInStandIn";
import { SAMPLE_NOTES, serveNotesHttp } from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";

vi.setConfig({ testTimeout: 10_000 });

afterEach(closeOpened);

/**
 * Outside report #1379: a signed-in 2025-era server answered the version
 * probe (`server/discover`) with HTTP 200 and a JSON-RPC error carrying
 * another id, so the probe never heard its own answer. The person expects it
 * to connect the older way and keep the sign-in they just gave.
 */
describe("a signed-in MCP server whose version probe answer carries another id", () => {
  /** The reply the report describes, to the probe alone; every other request reaches the notes. */
  const answerProbe =
    (probes: string[]) =>
    (request: IncomingMessage, reply: ServerResponse): boolean => {
      if (request.method !== "POST" || request.headers["mcp-method"] !== "server/discover")
        return false;
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const probe = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: unknown };
        probes.push(String(probe.id));
        reply.writeHead(200, { "content-type": "application/json" });
        reply.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: -32603,
            error: { code: -32603, message: "Unknown request tag" },
          }),
        );
      });
      return true;
    };

  it("connects the older way after the probe's wait and keeps its sign-in", async () => {
    const root = scratchDir("mcp-probe-");
    const secrets = integrationKeys();
    const probes: string[] = [];
    const standIn = await serveSignIn((guard) =>
      serveNotesHttp("legacy", undefined, (request, reply) =>
        guard(request, reply) ? true : answerProbe(probes)(request, reply),
      ),
    );
    let browsed: Promise<string> | undefined;
    const world = serviceIn(root, secrets.keys, {
      open: async (page) => {
        browsed = standIn.browse(page, "approve");
      },
      now: () => Date.now(),
      probeWaitMs: 500,
    });
    opened.push({
      service: world.service,
      close: () => {
        world.close();
        void standIn.close();
      },
    });

    const { id, view } = await world.service.add("mcp", { name: "Notes", runs: standIn.url }, true);
    await browsed;

    // The probe with the new key reached the server and heard only another id.
    expect(probes).toHaveLength(1);
    expect(probes[0]).not.toBe("-32603");
    expect(view.integrations.find((one) => one.id === id)).toMatchObject({
      name: "Notes",
      health: "ok",
      signIn: true,
    });
    expect(view.integrations[0]?.actions.map((action) => action.name)).toEqual([
      "list_notes",
      "get_note",
      "add_note",
      "read_resource",
    ]);
    // The sign-in stays: nothing revoked at the sign-in, its lasting key kept in Secrets.
    expect(standIn.revoked).toEqual([]);
    expect(standIn.lasting.size).toBe(1);
    expect(await secrets.entries()).toEqual([expect.objectContaining({ label: "Notes sign-in" })]);

    allowIntegrationReads(world.service);
    const listed = await world.service.call(
      task,
      "Notes",
      "list_notes",
      {},
      "To perform the task’s requested action.",
    );
    expect(listed.refused).toBeUndefined();
    expect(listed.text).toContain(`1. ${SAMPLE_NOTES[0]}`);
  });
});

/**
 * INF-10299: over HTTP the version probe is the first request, and the MCP
 * client reports its failure as "Version negotiation probe failed: ..." with
 * a raw address or Node's own advice in it. The person reads the app's
 * sentence for what happened instead.
 */
describe("an MCP server whose address fails its first request", () => {
  const servers: Server[] = [];
  const listen = async (server: Server): Promise<number> => {
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return (server.address() as AddressInfo).port;
  };
  afterEach(async () => {
    for (const server of servers.splice(0))
      await new Promise<void>((done) => server.close(() => done()));
  });

  /** What adding a server at `runs` is refused with, once no row was left behind. */
  const refusalOf = async (runs: string): Promise<unknown> => {
    const { service, close } = serviceIn(scratchDir("mcp-refusal-"));
    opened.push({ service, close });
    const refusal = await service.add("mcp", { name: "Notes", runs }).then(
      () => undefined,
      (error: unknown) => (error as Error).message,
    );
    expect(service.view().integrations).toEqual([]);
    return refusal;
  };

  it("says the server could not be reached when its address refuses the connection", async () => {
    // Port 1 is privileged, so no other test's server can be answering there.
    expect(await refusalOf("https://127.0.0.1:1/mcp")).toBe("The server could not be reached.");
  });

  it("says the certificate could not be verified when no authority here signed it", async () => {
    const tls = collectorTlsFixture(scratchDir("mcp-refusal-tls-"));
    const port = await listen(
      createTlsServer({ cert: tls.serverCert, key: tls.serverKey }, (_request, reply) =>
        reply.end(),
      ),
    );
    expect(await refusalOf(`https://127.0.0.1:${port}/mcp`)).toBe(
      "The server's certificate could not be verified.",
    );
  });

  it("says what to do about a redirect in the app's words alone", async () => {
    const port = await listen(
      createServer((_request, reply) => {
        reply.writeHead(307, { location: "https://notes.example.test/mcp" });
        reply.end();
      }),
    );
    expect(await refusalOf(`http://127.0.0.1:${port}/mcp`)).toBe(
      "The server redirected the request elsewhere; add the address it ends at instead.",
    );
  });
});
