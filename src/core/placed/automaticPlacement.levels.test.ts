import { LEVELS_WAIT, PLACEMENT_FACTS_SINCE } from "@shared/placement";
import type { ComputerSignIns } from "@shared/signIns";
import { expect, it } from "vitest";
import { facts, macMini, opus, pickWorld } from "../../../tests/helpers/automaticPlacementWorld";
import {
  orderPolicyOnlyRoute,
  preparePolicyOnlyRoute,
} from "../../../tests/helpers/policyOnlyRouting";
import type { RoutePreview, Router } from "../routing/router";
import type { WorkDevices } from "./workDevices";

/**
 * The captain's choice: "Work stops, and says why, until a placed account is back." Here the
 * account goes after the app chose a computer for the task, which each later start asks again.
 */
it.each([
  ["this computer", null],
  ["the Mac mini", macMini.id],
])(
  "holds a task already placed on %s while no model in the person's own levels is available, and says why",
  async (_name, computerId) => {
    const none: RoutePreview = { ...opus, result: { bucket: "high", rule: "R1a" } };
    const waits: RoutePreview = { ...opus, result: { ...none.result, levelsWait: true } };
    let paused = false;
    let clock = 0;
    const signIns: ComputerSignIns = { providers: [], accounts: [], quota: null, served: [] };
    const w = pickWorld(undefined, {
      now: () => clock,
      work: {
        onWorkDevice: () => () => {},
        inReach: () => true,
        version: () => ({ contract: PLACEMENT_FACTS_SINCE }),
        ask: async () => ({
          ...facts,
          ...(computerId ? {} : { projectAccess: "unavailable" }),
          physicalComputerId: "b".repeat(64),
          signIns,
        }),
      } as unknown as WorkDevices,
      router: {
        prepare: preparePolicyOnlyRoute,
        inOrder: orderPolicyOnlyRoute,
        preview: (_prompt: string, _shape: unknown, options: { pool?: unknown }) => {
          if (paused) return waits;
          return (options.pool ? macMini.id : null) === computerId ? opus : waits;
        },
        commit: (_taskId: string, preview: RoutePreview) => preview.result,
      } as unknown as Router,
    });
    try {
      const task = w.task("kept", "Trim the log");
      expect(await w.start(task)).toMatchObject({ computerId });
      paused = true;
      // A computer's facts are read again only two seconds after the last read.
      clock += 3_000;
      expect(await w.start(w.tasks.get(task.id) ?? task)).toEqual({ wait: LEVELS_WAIT });
      paused = false;
      clock += 3_000;
      expect(await w.start(w.tasks.get(task.id) ?? task)).toMatchObject({ computerId });
    } finally {
      w.dispose();
    }
  },
);
