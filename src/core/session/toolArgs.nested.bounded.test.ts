import { describe, expect, it } from "vitest";
import { crewmateToolDelegate } from "../../../tests/helpers/crewmateToolDelegate";
import { firstmateTools } from "../../../tests/helpers/firstmateTools";
import { CREWMATE_TOOLS } from "../pi/crewmateTaskTools";
import { piToolOf } from "../pi/toolSpec";
import { type JsonSchema, toolValidationSchema, validateToolArgs } from "./toolArgs";
import { type BoundTool, bindTools } from "./tools";

// Intent: INF-21966's approved plan, "zodParameter and zodObjectOf drop unknown nested fields
// silently: refuse them by name". Thirteen crewmates lost a field that way and were told only
// that it was missing. The rule: a field that an object inside a call does not list is refused
// by name, in every object of every tool the app serves, on every kind of model.

const STRAY = "misplaced_field";

/** A value the schema takes, with every field it lists, down to where a union picks a branch. */
function sample(schema: JsonSchema): unknown {
  const type = Array.isArray(schema.type)
    ? schema.type.find((entry) => entry !== "null")
    : schema.type;
  const members = schema.anyOf ?? schema.oneOf;
  if (members) return sample(members.find((member) => member.type !== "null") as JsonSchema);
  if (schema.const !== undefined) return schema.const;
  if (schema.enum) return schema.enum[0];
  if (type === "array") return [sample(schema.items as JsonSchema)];
  if (type === "object")
    return Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([name, field]) => [name, sample(field)]),
    );
  if (type === "boolean") return true;
  if (type === "integer" || type === "number") return schema.minimum ?? 1;
  return "x".repeat(Math.max(1, schema.minLength ?? 1));
}

type Place = { at: string; closed: boolean; value: unknown };

/** The schema's sample once for each object inside it, with the stray field added there. */
function strays(schema: JsonSchema, at: string): Place[] {
  const members = schema.anyOf ?? schema.oneOf;
  if (members) return members.flatMap((member) => strays(member, at));
  if (schema.items)
    return strays(schema.items, `${at}[]`).map((place) => ({ ...place, value: [place.value] }));
  if (!schema.properties) return [];
  const whole = sample(schema) as Record<string, unknown>;
  return [
    { at, closed: !schema.additionalProperties, value: { ...whole, [STRAY]: "kept?" } },
    ...inside(schema, at, whole),
  ];
}

function inside(schema: JsonSchema, at: string, whole: Record<string, unknown>): Place[] {
  return Object.entries(schema.properties ?? {}).flatMap(([name, field]) =>
    strays(field, `${at}.${name}`).map((place) => ({
      ...place,
      value: { ...whole, [name]: place.value },
    })),
  );
}

const placesOf = (tool: BoundTool): Place[] => {
  const schema = toolValidationSchema(tool);
  return inside(schema, tool.name, sample(schema) as Record<string, unknown>);
};

describe("a field inside a call that its object does not list", () => {
  it("is refused by name in every object of every tool, and kept where the object is open", async () => {
    const tools = [
      ...bindTools(CREWMATE_TOOLS, crewmateToolDelegate()),
      ...(await firstmateTools()),
    ];
    const places = tools.flatMap((tool) => placesOf(tool).map((place) => ({ tool, ...place })));
    const silent = places.filter(({ tool, closed, value }) => {
      const checked = validateToolArgs(tool, value);
      return closed !== (!checked.ok && checked.message.includes(STRAY));
    });
    expect(silent.map(({ at }) => at)).toEqual([]);
    const reached = places.map(({ at }) => at);
    for (const place of [
      "show_merge_card.story",
      "show_merge_card.story.views[].after[].faults[]",
      "prepare_change.story.risk.blast",
      "emit_card.actions[]",
    ])
      expect(reached).toContain(place);
  });

  it("is refused by name through Pi, whose own check lets it through", () => {
    const [tool] = bindTools(CREWMATE_TOOLS, crewmateToolDelegate()).filter(
      ({ name }) => name === "check_change",
    );
    expect(() =>
      piToolOf(tool as BoundTool).prepareArguments?.({
        rerun: { headSha: "a".repeat(40), check: "Unit", evidence: "None.", reason: "Slow." },
      }),
    ).toThrow("check_change refused: rerun has unrecognized field reason; remove it.");
  });
});
