/**
 * A turn whose client cannot start because the task's folder on this
 * computer is missing (issue #3590; docs/task-record.md, "A folder that is
 * away"): the home cannot read this disk, so the turn's end names the folder
 * and the home keeps the task open; any other failure's end names none.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { placed, sessionHostHooks, TASK } from "../../../tests/helpers/sessionHostWorld";
import type { ModelSession, SessionFactory } from "../session/session";
import type { SessionHostOptions } from "./sessionHost";

sessionHostHooks();

const CANNOT_START = "Failed to spawn Claude Code process: spawn /opt/claude ENOENT";

it.each([
  { folder: "missing", names: true },
  { folder: "there", names: false },
])("ends a turn whose client could not start with its folder $folder", async ({ names }) => {
  const at = await placed({ copies: true });
  const work = join(at.dataDir, "worktrees", TASK);
  mkdirSync(work, { recursive: true });
  const { options } = at.host() as unknown as { options: SessionHostOptions };
  const factory = options.factories.pi as SessionFactory;
  const open = factory.open.bind(factory);
  vi.spyOn(factory, "open").mockImplementation(async (spec) => {
    const session: ModelSession = await open(spec);
    session.prompt = () => Promise.reject(new Error(CANNOT_START));
    return session;
  });
  await at.order("inf:session:open", [{ orderId: `open:${TASK}:1`, task: TASK, spec: at.spec }]);
  if (names) rmSync(work, { recursive: true });
  await at.order("inf:session:prompt", [{ orderId: "rows:5", task: TASK, text: "Go." }]);
  await at.ended(1);
  const end = at.home.events.find(({ event }) => event.type === "turn_ended")?.event;
  expect(end).toMatchObject({ outcome: "failed", error: CANNOT_START });
  expect((end as { failure?: { folderMissing?: string } }).failure?.folderMissing).toBe(
    names ? work : undefined,
  );
});
