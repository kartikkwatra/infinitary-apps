import { panelSamplesSchema } from "@shared/panelPreview";
import { PANEL_INTEGRATIONS_ACTION } from "@shared/plugins/frameDocument";
import { describe, expect, it } from "vitest";
import { sampleHost } from "./sampleHost";

// The approved plan for a picture of every shared panel: "the panel draws only those" made-up answers.
// What is left out is named to whoever wrote them (docs/listing-share.md, "A panel's pictures").
const SAMPLES = panelSamplesSchema.parse({
  store: { note: "Water the plants", "list/one": 1 },
  integrations: [{ name: "Linear", action: "list_issues", answer: { text: "[]" } }],
});

describe("what a panel hears while its preview is drawn", () => {
  it("answers from the samples, and names each ask they leave out", async () => {
    const host = sampleHost(SAMPLES, () => {});
    const store = host.deps.store?.request;
    if (!store) throw new Error("a preview has no store");
    const extensionId = "open-work";
    const get = (key: string) => store({ extensionId, op: "get", key });
    const call = (action: string) =>
      host.onAction(PANEL_INTEGRATIONS_ACTION, { op: "call", name: "Linear", action });

    expect(await get("note")).toEqual({ value: "Water the plants" });
    expect(await store({ extensionId, op: "list", prefix: "list/" })).toMatchObject({
      entries: [{ key: "list/one", value: 1 }],
    });
    expect(await call("list_issues")).toEqual({ text: "[]" });
    expect(host.unanswered()).toEqual([]);

    expect(await get("theme")).toEqual({});
    expect(await store({ extensionId, op: "list", prefix: "done/" })).toEqual({ entries: [] });
    expect(await call("list_projects")).toMatchObject({ refused: "refused" });
    expect(
      await host.deps.fetch({
        pluginId: "open-work",
        alias: "weather",
        request: { method: "GET", path: "/now" },
      }),
    ).toMatchObject({ ok: false });
    expect(host.unanswered()).toEqual([
      'stored value "theme"',
      'stored values under "done/"',
      "integration call Linear list_projects {}",
      "network weather /now",
    ]);
  });
});
