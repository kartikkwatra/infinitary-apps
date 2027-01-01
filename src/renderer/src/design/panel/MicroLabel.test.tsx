import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Badge } from "../core/Badge";
import { MicroLabel } from "./MicroLabel";

// The ask: small labels read in sentence case,
// whatever the case of the word a caller shares with a sentence.
describe("small labels", () => {
  it("lead a heading's word with a capital and leave the rest as written", () => {
    const html = renderToStaticMarkup(<MicroLabel count={3}>waiting on GitHub</MicroLabel>);
    expect(html).toContain(">Waiting on GitHub<");
    expect(html).not.toMatch(/text-transform|letter-spacing/);
  });

  it("lead a tag's word with a capital, in a language of its own letters too", () => {
    expect(renderToStaticMarkup(<Badge>blocked</Badge>)).toContain("Blocked<");
    expect(renderToStaticMarkup(<Badge>готово</Badge>)).toContain("Готово<");
    expect(renderToStaticMarkup(<Badge>完了</Badge>)).toContain("完了<");
  });
});
