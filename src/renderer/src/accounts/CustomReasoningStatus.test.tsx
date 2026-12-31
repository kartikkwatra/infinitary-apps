// Intent: INF-9029's plan, part 2: a line whose listed levels were kept without
// a reply showing them says "Level sent, reasoning not shown", not that it
// follows the reasoning level.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CustomReasoningStatus } from "./CustomReasoningStatus";

describe("a checked custom model's reasoning tag", () => {
  it("names a level sent without visible reasoning, and a found way otherwise", () => {
    expect(renderToStaticMarkup(<CustomReasoningStatus way="effort" unseen />)).toContain(
      "Level sent, reasoning not shown",
    );
    expect(renderToStaticMarkup(<CustomReasoningStatus way="effort" />)).toContain(
      "Follows your reasoning level",
    );
  });
});
