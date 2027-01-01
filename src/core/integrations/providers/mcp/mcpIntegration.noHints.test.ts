import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { allowIntegrationReads } from "../../../../../tests/helpers/integrationApprovals";
import { integrationKeys } from "../../../../../tests/helpers/integrationKeys";
import {
  closeOpened,
  opened,
  STAND_IN,
  serviceIn,
  task,
} from "../../../../../tests/helpers/mcpIntegrationHome";
import { serveSignInNotes } from "../../../../../tests/helpers/mcpSignInStandIn";
import {
  NOTES_URI,
  type NotesBook,
  publishNotes,
  SAMPLE_NOTES,
  type StandInEra,
} from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";

vi.setConfig({ testTimeout: 20_000 });

/** The app's log, which these tests read: a failed Connect or check leaves one line there. */
let warned: MockInstance<typeof console.warn>;
beforeEach(() => {
  warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(async () => {
  await closeOpened();
  warned.mockRestore();
});

const lines = () =>
  warned.mock.calls.map((call) => String(call[0])).filter((line) => line.includes("MCP server"));

type World = ReturnType<typeof serviceIn>;
const row = (world: World) => world.service.view().integrations[0];
const read = (world: World, action: string, input: Record<string, unknown> = {}) =>
  world.service.call(task, "Notes", action, input, "To read the week's notes.");

async function signedInWorld(era: StandInEra, book: Partial<NotesBook> = {}) {
  const standIn = await serveSignInNotes(era, {}, book);
  let browsed: Promise<string> | undefined;
  const world = serviceIn(scratchDir("mcp-no-hints-"), integrationKeys().keys, {
    open: async (page) => {
      browsed = standIn.browse(page);
    },
  });
  opened.push({
    service: world.service,
    close: () => {
      world.close();
      void standIn.close();
    },
  });
  const added = await world.service.add("mcp", { name: "Notes", runs: standIn.url }, true);
  await browsed;
  allowIntegrationReads(world.service);
  return { ...world, standIn, id: added.id };
}

function programWorld(book: Partial<NotesBook>, era: StandInEra = "modern") {
  const root = scratchDir("mcp-no-hints-");
  const file = join(root, "notes.json");
  writeFileSync(file, JSON.stringify({ notes: SAMPLE_NOTES, ...book }));
  const world = serviceIn(root);
  opened.push({ service: world.service, close: world.close });
  const runs = `'${process.execPath}' '${STAND_IN}' stdio ${era} '${file}'`;
  return {
    ...world,
    file,
    add: () => world.service.add("mcp", { name: "Notes", runs }),
  };
}

/**
 * Outside report #2548: a server on protocol revision 2026-07-28 that leaves
 * `ttlMs` and `cacheScope` out of its lists could not be added, and a saved
 * one stopped working once it moved to that revision.
 */
describe("a server that sends its lists without cache hints (#2548)", () => {
  it("is added with its sign-in kept, and its tools and resources answer", async () => {
    const world = await signedInWorld("modern", { noHints: true });

    expect(row(world)).toMatchObject({ name: "Notes", health: "ok", signIn: true });
    expect(world.standIn.revoked).toEqual([]);
    expect((await read(world, "list_notes")).text).toContain(`1. ${SAMPLE_NOTES[0]}`);
    expect((await read(world, "read_resource", { uri: NOTES_URI })).text).toContain(
      `1. ${SAMPLE_NOTES[0]}`,
    );
    expect(lines()).toEqual([]);
  });

  it("keeps working when it was saved on the 2025 revision and then moves", async () => {
    const world = await signedInWorld("legacy");

    world.standIn.notes.era = "modern";
    world.standIn.notes.book.noHints = true;
    await world.service.check(world.id);

    expect(row(world)).toMatchObject({ health: "ok", signIn: true });
    expect((await read(world, "list_notes")).text).toContain(`1. ${SAMPLE_NOTES[0]}`);
  });

  it("is added when it is a program on this computer that writes a line as it starts", async () => {
    const world = programWorld({ noHints: true, says: "Notes server ready on stdio" });
    await world.add();
    allowIntegrationReads(world.service);

    expect(row(world)?.health).toBe("ok");
    expect((await read(world, "list_notes")).text).toContain(`1. ${SAMPLE_NOTES[0]}`);
  });
});

/**
 * #2548's reporter found no trace of the failure in the app's log, and a
 * program still running was said to have stopped.
 */
describe("a server whose lists cannot be read", () => {
  const LAPSED = "The notes service's sign-in has lapsed; sign in again.";
  const READY = "Notes server ready on stdio";

  it("says a program that answered with an error did so, never that it stopped, and logs the refused Connect", async () => {
    const world = programWorld({ unavailable: LAPSED, says: READY }, "legacy");

    await expect(world.add()).rejects.toThrow(`The server answered with an error: ${LAPSED}`);

    expect(world.service.view().integrations).toEqual([]);
    // The server's own words stay out of the log; its error's code is there.
    expect(lines()).toEqual([
      "[integrations] could not connect the MCP server Notes: the server answered with error -32603",
    ]);
  });

  it("logs a saved server's failed check", async () => {
    const world = programWorld({}, "legacy");
    const { id } = await world.add();
    const { notes } = JSON.parse(readFileSync(world.file, "utf8")) as NotesBook;
    publishNotes(world.file, { notes, unavailable: LAPSED });

    await world.service.check(id);

    expect(row(world)?.health).toBe("unavailable");
    expect(lines()).toEqual([
      "[integrations] could not connect the saved MCP server Notes (mcp-notes): the server answered with error -32603",
    ]);
  });

  it("still says a program that ended stopped, with its last words on the form and not in the log", async () => {
    const world = programWorld({ key: "k-1" });

    await expect(world.add()).rejects.toThrow(
      "The program stopped before it answered. It said: The notes service refused this server: NOTES_KEY is not its key.",
    );
    expect(lines()).toEqual([
      "[integrations] could not connect the MCP server Notes: Connection closed",
    ]);
  });
});
