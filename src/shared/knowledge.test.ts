import { describe, expect, it } from "vitest";
import { directionAsksIn, knowledgeIdsIn } from "./knowledge";
import {
  DIRECTION_ID_EXACT,
  KNOWLEDGE_ID_EXACT,
  KNOWLEDGE_REFS_MAX,
  knowledgeRefsArgsSchema,
} from "./knowledgeReadArgs";

describe("knowledgeIdsIn", () => {
  it("finds every concept and finding id, once each, in order", () => {
    expect(knowledgeIdsIn("f-ejtt2f and c-9ab0cd, then f-ejtt2f again; (f-dqgwov).")).toEqual([
      "f-ejtt2f",
      "c-9ab0cd",
      "f-dqgwov",
    ]);
  });

  it("reads ids in markup and in the text around tags", () => {
    expect(
      knowledgeIdsIn(
        '<li>Retries keep it <span class="inf-mono">f-ejtt2f</span>,<code>c-abc123</code></li>',
      ),
    ).toEqual(["f-ejtt2f", "c-abc123"]);
  });

  it("leaves words that only look like ids", () => {
    expect(
      knowledgeIdsIn(
        "F-ejtt2f s-abc123 xf-abc123 f-abc1234 f-abc12 f-ABC123 f_abc123 claim:f-abc123-x",
      ),
    ).toEqual([]);
  });

  it("stops at KNOWLEDGE_REFS_MAX, which a refs read takes whole", () => {
    const ids = Array.from(
      { length: KNOWLEDGE_REFS_MAX + 4 },
      (_, n) => `f-${String(n).padStart(6, "0")}`,
    );
    const found = knowledgeIdsIn(ids.join(" "));
    expect(found).toHaveLength(KNOWLEDGE_REFS_MAX);
    expect(found.every((id) => KNOWLEDGE_ID_EXACT.test(id))).toBe(true);
    expect(knowledgeRefsArgsSchema.safeParse({ ids: found }).success).toBe(true);
    expect(
      knowledgeRefsArgsSchema.safeParse({ ids: ids.slice(0, KNOWLEDGE_REFS_MAX + 1) }).success,
    ).toBe(false);
  });
});

/** docs/knowledge.md, "Directions a card names": every `d:` id a body writes, and the revision a host line read. */
describe("directionAsksIn", () => {
  it("finds a direction's whole id or a start of it, in words and in markup, once each", () => {
    expect(
      directionAsksIn(
        "<p>Under your direction d:d-k0ymxe.</p><li><code>d:release-review</code>, (d:d-04f0b74c) and d:d-k0ymxe again</li>",
      ),
    ).toEqual([{ id: "d:d-k0ymxe" }, { id: "d:release-review" }, { id: "d:d-04f0b74c" }]);
  });

  it("leaves words that only look like one", () => {
    expect(
      directionAsksIn("D:d-k0ymxe id:d-k0ymxe d:D-K0YMXE d:d-k0ymxe- d:d_k0ymxe d: d-k0ymxe"),
    ).toEqual([]);
  });

  it("asks a host line's direction at the revision the line read, beside the same id elsewhere", () => {
    expect(
      directionAsksIn(
        '<p>See d:d-k0ymxe.</p><span class="inf-muted" data-inf-direction-revision="3" data-inf-said="{}">Under your direction d:d-k0ymxe.</span>',
      ),
    ).toEqual([{ id: "d:d-k0ymxe", revision: 3 }, { id: "d:d-k0ymxe" }]);
  });

  it("stops at KNOWLEDGE_REFS_MAX, which a refs read takes whole, and a read asks for something", () => {
    const asks = directionAsksIn(
      Array.from({ length: KNOWLEDGE_REFS_MAX + 4 }, (_, n) => `d:rule-${n}`).join(" "),
    );
    expect(asks).toHaveLength(KNOWLEDGE_REFS_MAX);
    expect(asks.every(({ id }) => DIRECTION_ID_EXACT.test(id))).toBe(true);
    expect(knowledgeRefsArgsSchema.safeParse({ ids: [], directions: asks }).success).toBe(true);
    expect(knowledgeRefsArgsSchema.safeParse({ ids: [] }).success).toBe(false);
    expect(knowledgeRefsArgsSchema.safeParse({ ids: [], directions: [] }).success).toBe(false);
  });
});
