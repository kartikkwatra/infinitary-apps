import {
  type BridgeToolSpec,
  fieldToFlag,
  fieldToKebab,
  type JsonSchema,
} from "../../src/core/axi/appToolCommands";

/**
 * Calls made up from a tool's own schema with a fixed seed, and written as the command line that
 * makes them, for the checks that a command line reads back as the call it was written from
 * (docs/axi-commands.md).
 */

/** A small seeded generator (mulberry32), so every run tries the same cases. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pick<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)] as T;
}

const STRING_POOL = [
  "simple-value",
  "two words with spaces",
  "quoted \"double\" and 'single' text",
  "--leading-dash-flag",
  "--help",
  "@handle-with-at",
  "R&D | a < b > c",
  "path\\with\\backslashes",
  "line one\nline two",
  "unicode: café 日本語",
  "$HOME `whoami` $(id)",
  "true",
  "false",
  "",
];

/** Generates a schema-valid value for any TypeBox JSON Schema shape using `rng`. */
export function generateForSchema(schema: JsonSchema, rng: () => number, depth = 0): unknown {
  if (Object.hasOwn(schema, "const")) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return pick(rng, schema.enum);
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    const member = pick(rng, schema.anyOf as JsonSchema[]);
    return generateForSchema(member, rng, depth + 1);
  }
  if (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) {
    const member = pick(rng, schema.oneOf as JsonSchema[]);
    return generateForSchema(member, rng, depth + 1);
  }

  const type = schema.type;
  if (type === "boolean") return rng() < 0.5;
  if (type === "integer") {
    const min = typeof schema.minimum === "number" ? schema.minimum : -10;
    const max = typeof schema.maximum === "number" ? schema.maximum : 100;
    return Math.floor(min + rng() * (max - min + 1));
  }
  if (type === "number") {
    const min = typeof schema.minimum === "number" ? schema.minimum : 0;
    const max = typeof schema.maximum === "number" ? schema.maximum : 100;
    return Math.round((min + rng() * (max - min)) * 100) / 100;
  }
  if (type === "string") {
    return pick(rng, STRING_POOL);
  }
  if (type === "array") {
    const items = (schema.items ?? { type: "string" }) as JsonSchema;
    const count = depth > 2 ? 0 : Math.floor(rng() * 3);
    const out: unknown[] = [];
    for (let i = 0; i < count; i++) out.push(generateForSchema(items, rng, depth + 1));
    return out;
  }
  if (type === "object") {
    const props = (schema.properties ?? {}) as Record<string, JsonSchema>;
    const required = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
    const keys = Object.keys(props);
    if (keys.length === 0) {
      // Free-form object (e.g. `validation`, `result`, `args`, `effect`).
      return { kind: pick(rng, ["a", "b"]), count: Math.floor(rng() * 10) };
    }
    const out: Record<string, unknown> = {};
    for (const key of keys) {
      if (required.has(key) || (depth < 3 && rng() < 0.45)) {
        out[key] = generateForSchema(props[key] as JsonSchema, rng, depth + 1);
      }
    }
    return out;
  }
  // `Type.Any()` / empty schema: return a JSON-safe scalar or object.
  return pick(rng, [{ kind: "manual", label: "Done" }, "value", 42, true]);
}

/**
 * Serializes a parameter object for `tool` into CLI `argv` tokens for
 * round-trip testing, writing each boolean in a form `rng` picks: bare or
 * `--no-<flag>`, or its value after a space or `=`. A field that takes text
 * or something else is written as the plain text, as a session writes it.
 * `objectFlag` `"json"` writes an object as `--<flag>-json`, which only a seat without files takes.
 */
export function serializeAppToolCall(
  tool: BridgeToolSpec,
  params: Record<string, unknown>,
  rng: () => number,
  objectFlag: "plain" | "json" = "plain",
): string[] {
  const props = (tool.parameters.properties ?? {}) as Record<string, JsonSchema>;
  const argv: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    const schema = props[key];
    if (!schema) continue;
    const flag = fieldToFlag(key);
    const kebab = fieldToKebab(key);
    if (schema.type === "boolean") {
      const forms =
        value === true
          ? [[flag], [flag, "true"], [`${flag}=true`]]
          : [[`--no-${kebab}`], [flag, "false"], [`${flag}=false`]];
      argv.push(...pick(rng, forms));
      continue;
    }
    if (schema.type === "string") {
      const str = String(value);
      if (str.startsWith("--")) argv.push(`${flag}=${str}`);
      else argv.push(flag, str);
      continue;
    }
    if (schema.type === "integer" || schema.type === "number") {
      argv.push(flag, String(value));
      continue;
    }
    if (
      schema.type === "array" &&
      schema.items &&
      typeof schema.items === "object" &&
      ["string", "integer", "number", "boolean"].includes(String((schema.items as JsonSchema).type))
    ) {
      const list = Array.isArray(value) ? value : [];
      if (list.length === 0) {
        argv.push(`${flag}-json`, "[]");
      } else {
        for (const item of list) {
          const str = String(item);
          if (str.startsWith("--")) argv.push(`${flag}=${str}`);
          else argv.push(flag, str);
        }
      }
      continue;
    }
    const members = (schema.anyOf ?? []) as JsonSchema[];
    const takesText = members.some((member) => member.type === "string");
    const takesNumbers =
      members.length === 2 &&
      ["integer", "number"].includes(String(members[0]?.type)) &&
      members[1]?.type === "array";
    const takesItems = takesText || takesNumbers;
    // One flag is the item by itself, so a list of one is written as JSON.
    if (takesItems && Array.isArray(value) && value.length < 2) {
      argv.push(`${flag}-json`, JSON.stringify(value));
      continue;
    }
    if (takesItems && value !== null) {
      for (const item of Array.isArray(value) ? value : [value])
        argv.push(...(String(item).startsWith("--") ? [`${flag}=${item}`] : [flag, String(item)]));
      continue;
    }
    argv.push(objectFlag === "json" ? `--${kebab}-json` : flag, JSON.stringify(value));
  }
  return argv;
}

export function bashQuote(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`;
}
