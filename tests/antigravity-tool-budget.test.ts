import { describe, expect, it } from "vitest";
import { AcpToolServer } from "../src/core/antigravity/acpToolServer";
import {
  AGY_CUSTOMIZATION_BUDGET,
  agyCut,
  agyFieldGuide,
  agyListTokens,
  agyNotEnabled,
  agyTokens,
} from "../src/core/antigravity/toolBudget";
import { CREWMATE_TOOLS } from "../src/core/pi/crewmateTaskTools";
import { type BoundTool, bindTools } from "../src/core/session/tools";
import { crewmateToolDelegate } from "./helpers/crewmateToolDelegate";
import { firstmateTools } from "./helpers/firstmateTools";
import { overListLine } from "./helpers/promptBudget";

/**
 * Intent: issue #324 and the captain's words on INF-9197, "we should make it
 * so that we can NEVER silently drop a tool when we're exceeding budget".
 * Antigravity cuts the largest of the app's tools once its customization
 * budget (20,000 of its tokens, shared with the person's own skills) is
 * full, so each list the app serves it stays under a ceiling that leaves the
 * person's skills room. The lists are what the tool server serves, read off
 * `AcpToolServer`, never a copy built beside it.
 */

/** The most the app's own tools may take of the budget; the rest is the person's. */
const CEILING = 17_000;

/**
 * Where the prompt-budget check on main asks for a trim of the crewmate list
 * (docs/testing.md, "The prompt budget's two lines"). The captain approved it
 * after the ceiling, the list's only line, failed three changes and two
 * batches in one day.
 */
const CREWMATE_WARNING = 16_000;

function servedBy(tools: readonly BoundTool[]) {
  return new AcpToolServer(tools).served;
}

describe("Antigravity's tool budget", () => {
  it("serves every crewmate tool under its hard line, cutting none", () => {
    const served = servedBy(bindTools(CREWMATE_TOOLS, crewmateToolDelegate()));
    expect(served.map((tool) => tool.name)).toEqual(CREWMATE_TOOLS.map((tool) => tool.name));
    const lines = { warning: CREWMATE_WARNING, limit: CEILING };
    expect(overListLine("Crewmate tool list", lines, agyListTokens(served))).toEqual([]);
    expect(agyCut(served)).toEqual([]);
  });

  it("serves the first mate's tools well under the budget, cutting none", async () => {
    const served = servedBy(await firstmateTools());
    expect(agyListTokens(served)).toBeLessThanOrEqual(CEILING);
    expect(agyCut(served)).toEqual([]);
  });

  it("counts a tool as the program does: UTF-8 bytes of name, description and schema over 3, rounded up", () => {
    // "report" is 6 bytes, "café" 5 (é is two), {"type":"object"} 17: 28 bytes, 10 tokens.
    expect(
      agyTokens({ name: "report", description: "café", inputSchema: { type: "object" } }),
    ).toBe(10);
  });

  it("cuts the largest first, ties by name, until the rest fits", () => {
    const tool = (name: string, bytes: number) => ({
      name,
      description: "x".repeat(bytes - name.length - 17),
      inputSchema: { type: "object" as const },
    });
    // 3,000 + 3,000 + 1,500 + 600 tokens against a 5,000 budget.
    const tools = [tool("b", 9_000), tool("a", 9_000), tool("c", 4_500), tool("d", 1_800)];
    expect(agyCut(tools, 5_000)).toEqual(["a", "b"]);
    expect(agyCut(tools, AGY_CUSTOMIZATION_BUDGET)).toEqual([]);
  });

  it.each([
    ["a crewmate's", async () => bindTools(CREWMATE_TOOLS, crewmateToolDelegate())],
    ["the first mate's", firstmateTools],
  ])(
    "keeps every field description it takes out of %s schemas, in the instructions' field guide",
    async (_, list) => {
      const tools = await list();
      const guide = agyFieldGuide(tools);
      const served = JSON.stringify(servedBy(tools));
      const descriptions = (schema: unknown): string[] => {
        if (Array.isArray(schema)) return schema.flatMap(descriptions);
        if (typeof schema !== "object" || schema === null) return [];
        const found: string[] = [];
        for (const [key, value] of Object.entries(schema)) {
          if (key === "description" && typeof value === "string") found.push(value);
          else if (key === "properties" && typeof value === "object" && value !== null) {
            for (const field of Object.values(value)) found.push(...descriptions(field));
          } else found.push(...descriptions(value));
        }
        return found;
      };
      const fields = tools.flatMap((tool) => descriptions(tool.parameters));
      expect(fields.length).toBeGreaterThan(50);
      for (const description of fields) {
        expect(guide).toContain(description);
        expect(served).not.toContain(JSON.stringify(description));
      }
    },
  );

  it("keeps a description from every place a schema can hold one: a whole input, any-name fields, all-of parts, tuple items and definitions", () => {
    // Intent: review finding f-firstmate-field-guide-unguarded on INF-9194:
    // a note the served schema drops must still reach the field guide.
    const parameters = {
      type: "object",
      description: "Who to tell.",
      properties: {
        labels: {
          type: "object",
          additionalProperties: { type: "string", description: "A label's text." },
        },
        target: { allOf: [{ type: "string", description: "A task key." }] },
        span: { type: "array", prefixItems: [{ type: "number", description: "The first line." }] },
      },
      $defs: { key: { type: "string", description: "A key's shape." } },
    } as unknown as BoundTool["parameters"];
    const tool = {
      name: "notify",
      label: "notify",
      description: "Notify.",
      parameters,
    } as BoundTool;
    const guide = agyFieldGuide([tool]);
    const served = JSON.stringify(servedBy([tool]));
    for (const line of [
      "- (the whole input): Who to tell.",
      "- labels.*: A label's text.",
      "- target|1: A task key.",
      "- span[0]: The first line.",
      "- #key: A key's shape.",
    ]) {
      expect(guide).toContain(line);
    }
    expect(served).not.toMatch(
      /Who to tell|A label's text|A task key|The first line|A key's shape/,
    );
  });

  it("drops an inner object's empty list of fields and nothing else a schema says", () => {
    // Intent: the first test's ceiling, met by leaving out only what says nothing: a list that
    // passed it by one token held a merge batch.
    const open = { type: "object", properties: {}, additionalProperties: true };
    const parameters = {
      type: "object",
      properties: {
        result: open,
        rows: { type: "array", items: open },
        note: {
          type: "object",
          properties: { properties: { type: "string" } },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    } as unknown as BoundTool["parameters"];
    const tool = (name: string, schema: BoundTool["parameters"]) =>
      ({ name, label: name, description: name, parameters: schema }) as BoundTool;
    const [filled, empty] = servedBy([
      tool("save", parameters),
      tool("list", { type: "object", properties: {} } as unknown as BoundTool["parameters"]),
    ]);
    expect(filled?.inputSchema).toEqual({
      type: "object",
      properties: {
        result: { type: "object", additionalProperties: true },
        rows: { type: "array", items: { type: "object", additionalProperties: true } },
        note: {
          type: "object",
          properties: { properties: { type: "string" } },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    });
    expect(empty?.inputSchema).toEqual({ type: "object", properties: {} });
  });

  it("reads which of the app's tools the program says it cut, by bare or prefixed name", () => {
    const own = new Set(["emit_card", "card", "report"]);
    expect(
      agyNotEnabled("tool emit_card is not enabled for server infinitary", own, "infinitary"),
    ).toBe("emit_card");
    expect(
      agyNotEnabled(
        "tool mcp_infinitary_emit_card is not enabled for server infinitary",
        own,
        "infinitary",
      ),
    ).toBe("emit_card");
    expect(agyNotEnabled("tool search is not enabled for server docs", own, "infinitary")).toBe(
      undefined,
    );
    expect(agyNotEnabled("The card was shown.", own, "infinitary")).toBe(undefined);
  });
});
