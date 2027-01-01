import type { FrameEntryPoint, FrameEntryRef } from "@shared/plugins/bridge";
import { expect, it } from "vitest";
import { ReadExecutor } from "../reads/executor";
import { FrameController } from "./frameController";

/**
 * What a card body's page may make the window do with a standing direction
 * (docs/knowledge.md, "Directions a card names"), checked on the real
 * `FrameController` over every message up to the bound below.
 *
 * The rule, from the approved design ("links only a direction the window
 * reads; any other id stays text") and docs/ui-plugins.md's bridge, never
 * from the code: the window opens, shows and lets go of a direction only for
 * the document it is showing, only for an id it told that document, and only
 * at the revision it told it, so a page's own script reaches no other
 * direction; a concept or a finding only opens; and a summary has a place.
 *
 * Bound: every set of the four references below, and for each, every gesture
 * and none, on every id told and not, at every revision and none, with and
 * without a place, from the shown document and an earlier one.
 */

const REFS: FrameEntryRef[] = [
  { id: "d:d-k0ymxe", label: "Direction d:d-k0ymxe", tone: "none", direction: {} },
  { id: "d:d-k0ymxe", label: "Direction d:d-k0ymxe", tone: "none", direction: { revision: 2 } },
  { id: "d:d-w807j9", label: "Direction d:d-w807j9", tone: "none", direction: { revision: 1 } },
  { id: "f-abc123", label: "Finding f-abc123", tone: "ok" },
];
const IDS = ["d:d-k0ymxe", "d:d-w807j9", "d:d-secret", "f-abc123", "f-zzz999"];
const GESTURES = ["open", "rest", "leave", undefined] as const;
const REVISIONS = [undefined, 1, 2, 3];
const BOX = { top: 10, right: 80, bottom: 28, left: 12 };

it("acts on a direction only as this document was told it", () => {
  let heard = 0;
  for (let told = 0; told < 2 ** REFS.length; told += 1) {
    const refs = REFS.filter((_, at) => told & (1 << at));
    const points: FrameEntryPoint[] = [];
    const controller = new FrameController(
      {
        pluginId: "card",
        reads: [],
        actions: [],
        entryRefs: refs,
        onAction: () => undefined,
        onEntry: (at) => points.push(at),
      },
      "dark",
      {
        executor: new ReadExecutor({
          read: async () => null,
          onEvent: () => () => {},
          onPush: () => () => {},
        }),
        fetch: async () => ({ ok: false, error: { code: "capability_not_granted", message: "" } }),
      },
      { post: () => {} },
    );
    controller.receive({ fm: 2, type: "ready", document: "shown" });
    for (const document of ["shown", "earlier"])
      for (const id of IDS)
        for (const gesture of GESTURES)
          for (const revision of REVISIONS)
            for (const box of [BOX, undefined]) {
              points.length = 0;
              const message = { id, gesture, revision, box };
              const sent = Object.fromEntries(
                Object.entries(message).filter(([, value]) => value !== undefined),
              );
              controller.receive({ fm: 2, type: "entry", document, ...sent });
              const label = JSON.stringify({ refs, document, ...message });
              const named = refs.some(
                (ref) => ref.id === id && ref.direction?.revision === revision,
              );
              const does = gesture ?? "open";
              const direction = id.startsWith("d:");
              const allowed =
                document === "shown" &&
                named &&
                (does === "open" || direction) &&
                (does !== "rest" || box !== undefined);
              expect(points, label).toEqual(
                allowed
                  ? [
                      {
                        gesture: does,
                        id,
                        ...(revision ? { revision } : {}),
                        ...(box ? { box } : {}),
                      },
                    ]
                  : [],
              );
              heard += points.length;
            }
  }
  expect(heard).toBeGreaterThan(100);
});
