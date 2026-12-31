import { expect, it } from "vitest";
import { rootHasProblems } from "../scripts/root-has";

// The approved plan (INF-21859, part page-styles): a style that asks html or
// :root about the whole page with :has is refused, and the thing is marked instead.

const SHEET = "src/renderer/src/app/gate.css";
const refused = (css: string) =>
  rootHasProblems({ [SHEET]: css }, []).map((problem) =>
    problem.replace(/^(\S+:\d+: )(.*) searches the whole page.*$/, "$2 @ $1").trim(),
  );

it("refuses the first-launch rules that slowed typing, naming each and the mark to use instead", () => {
  const css = [
    "/* The gate hides the input. */",
    'html:has(.fm-gate[data-open="true"]) {',
    "  --last-turn-foot: 0px;",
    "}",
    "",
    'html:has(.fm-gate[data-open="true"]) [data-prompt-dock] {',
    "  pointer-events: none;",
    "}",
    'html:has(.fm-gate[data-open="true"]) [data-prompt-dock] > :not([data-last-turn-slot]) {',
    "  visibility: hidden;",
    "}",
  ].join("\n");
  expect(refused(css)).toEqual([
    `html:has(.fm-gate[data-open="true"]) @ ${SHEET}:2:`,
    `html:has(.fm-gate[data-open="true"]) [data-prompt-dock] @ ${SHEET}:6:`,
    `html:has(.fm-gate[data-open="true"]) [data-prompt-dock] > :not([data-last-turn-slot]) @ ${SHEET}:9:`,
  ]);
  expect(rootHasProblems({ [SHEET]: css }, [])[0]).toContain("mark the thing itself");
});

it("refuses the same question behind :root, an attribute, a list, a media query, :is and :not", () => {
  expect(refused(":root:has(.gate) .box { opacity: 0; }")).toHaveLength(1);
  expect(refused('html[data-theme="dark"]:has(.gate) { --a: 1px; }')).toHaveLength(1);
  expect(refused(".box,\nhtml:has(.gate) .box { opacity: 0; }")).toEqual([
    `.box, html:has(.gate) .box @ ${SHEET}:1:`,
  ]);
  expect(refused("@media (max-height: 700px) {\n  html:has(.gate) { --a: 1px; }\n}")).toHaveLength(
    1,
  );
  expect(refused(":is(html:has(.gate)) .box { opacity: 0; }")).toHaveLength(1);
  expect(refused("html:not(:has(.gate)) .box { opacity: 0; }")).toHaveLength(1);
  expect(refused("html:is(.dark, :has(.gate)) .box { opacity: 0; }")).toHaveLength(1);
});

it("accepts :has on a part of the page, a mark on the root, and words about either", () => {
  expect(
    refused(
      [
        "/* html:has(.gate) would search the page. */",
        "[data-prompt-dock][data-gate-up] > * { visibility: hidden; }",
        "html[data-gate-up] .row:has(+ .row) { margin: 0; }",
        "html .row:has(.open) { margin: 0; }",
        "html:not(.dark) .row:has(.open) { margin: 0; }",
        '.row[title="html:has(.gate)"] { margin: 0; }',
      ].join("\n"),
    ),
  ).toEqual([]);
});

it("keeps only the listed rules, and refuses a listed one that is gone", () => {
  const kept = [`${SHEET}: html:has( [data-rail] > .panel )`];
  expect(
    rootHasProblems({ [SHEET]: "html:has(\n  [data-rail] > .panel\n) { --a: 1px; }" }, kept),
  ).toEqual([]);
  expect(rootHasProblems({ [SHEET]: ".panel { margin: 0; }" }, kept)).toEqual([
    `scripts/root-has.ts: KEPT lists ${kept[0]}, which is gone; remove it`,
  ]);
});
