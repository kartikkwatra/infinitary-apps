import { DomUtils, parseDocument } from "htmlparser2";
import { describe, expect, it } from "vitest";
import { cardBodyMarkup } from "./cardBodyMarkup";
import { tradeoffProblem, tradeoffTables, withTradeoffCharts } from "./tradeoffChart";

// INF-5510's approved plan, piece 2: the app draws a review question's
// tradeoff table as a chart - a scatter for two headings, a small radar on
// each option for three or more (the captain's chart_layout radar-each) - and
// the card check refuses a chart missing the row of the option a question
// marks as built (INF-6293: a question need not offer one). The question below is
// a real one the captain answered on November 20 (which pages a kept browser
// sign-in keeps), as a reviewer wrote it under the marked-table rules.

const OPTIONS = `<label><input type="radio" name="via" value="as-built" required data-inf-current> Keep every page you open while you hold control <span class="inf-muted">no further change</span></label>
<label><input type="radio" name="via" value="redirects-only" required data-inf-recommended> Keep only pages the site sent you through, not ones you opened <span class="inf-muted">medium</span></label>
<label><input type="radio" name="via" value="site-only" required> Keep no extra pages, only the site itself <span class="inf-muted">small</span></label>
<label><input type="radio" name="via" value="something-else" data-inf-write-in> Something else</label>`;

const THREE = `<table data-inf-tradeoff>
<tr><th></th><th>Security</th><th>Reliability</th><th>Ship fast</th></tr>
<tr data-inf-option="as-built"><th>Keep every page</th><td data-inf-level="low">later tasks open your mail</td><td data-inf-level="high">every sign-in still works</td><td data-inf-level="high">ready now</td></tr>
<tr data-inf-option="redirects-only"><th>Only pages the site sent you through</th><td data-inf-level="high">pages you opened stay yours</td><td data-inf-level="high">every sign-in still works</td><td data-inf-level="medium">a medium change</td></tr>
<tr data-inf-option="site-only"><th>The site only</th><td data-inf-level="high">nothing extra is kept</td><td data-inf-level="low">sign-in through another service breaks</td><td data-inf-level="high">a small change</td></tr>
</table>`;

const question = (table: string) =>
  `<fieldset><legend>Which pages should stay signed in for later tasks along with the site?</legend>${OPTIONS}${table}<p>My pick: only pages the site sent you through.</p></fieldset>`;

/** The same question weighed under two headings: Security and Ship fast. */
const TWO = THREE.replace(/<th>Reliability<\/th>/, "").replace(
  /<td data-inf-level="(?:low|high)">(?:every sign-in still works|sign-in through another service breaks)<\/td>/g,
  "",
);

function parse(html: string) {
  return parseDocument(html) as unknown as { children: unknown[] };
}

function marks(
  html: string,
): { pick: string; current: boolean; recommended: boolean; x?: string; y?: string }[] {
  const found: { pick: string; current: boolean; recommended: boolean; x?: string; y?: string }[] =
    [];
  const walk = (
    node: { attribs?: Record<string, string>; children?: unknown[] },
    cell?: Record<string, string>,
  ) => {
    const attribs = node.attribs ?? {};
    const here = "data-inf-tradeoff-cell" in attribs ? attribs : cell;
    if ("data-inf-tradeoff-pick" in attribs) {
      found.push({
        pick: attribs["data-inf-tradeoff-pick"] ?? "",
        current: "data-inf-tradeoff-current" in attribs,
        recommended: "data-inf-tradeoff-recommended" in attribs,
        x: here?.["data-inf-tradeoff-x"],
        y: here?.["data-inf-tradeoff-y"],
      });
    }
    for (const child of node.children ?? []) walk(child as typeof node, here);
  };
  walk(parse(html));
  return found;
}

describe("a review question's tradeoff table", () => {
  it("draws a small radar on each option for three headings, each option once, with the table folded under it", () => {
    const body = question(THREE);
    const html = withTradeoffCharts(body);
    expect(html).toContain('<div data-inf-tradeoff-chart="radar" aria-hidden="true">');
    expect(marks(html)).toEqual([
      { pick: "as-built", current: true, recommended: false, x: undefined, y: undefined },
      { pick: "redirects-only", current: false, recommended: true, x: undefined, y: undefined },
      { pick: "site-only", current: false, recommended: false, x: undefined, y: undefined },
    ]);
    // One radar per option, each naming the three headings as written.
    expect(html.match(/<svg /g)).toHaveLength(3);
    expect(html.match(/>Reliability<\/text>/g)).toHaveLength(3);
    expect(html).toContain(
      `<details data-inf-tradeoff-table><summary>The tradeoff as a table</summary>${THREE}</details>`,
    );
    expect(html.indexOf("data-inf-tradeoff-chart")).toBeLessThan(
      html.indexOf("<details data-inf-tradeoff-table>"),
    );
  });

  it("shows each option once: the chart stands in the options' place in their own words, their rows out of view but still in the form", () => {
    // The captain, on the first take: "rendering the text version of the
    // selection and then radar version of the same choices feel odd?"
    const html = withTradeoffCharts(question(THREE));
    const charted = [
      ...html.matchAll(
        /<label data-inf-tradeoff-charted><input data-inf-tradeoff-charted type="radio" name="via" value="([^"]+)"/g,
      ),
    ].map((match) => match[1]);
    expect(charted).toEqual(["as-built", "redirects-only", "site-only"]);
    // The write-in is not on the chart and keeps its row, after the chart.
    expect(html).toContain(
      '<label><input type="radio" name="via" value="something-else" data-inf-write-in> Something else</label>',
    );
    expect(html.indexOf("data-inf-tradeoff-chart")).toBeLessThan(
      html.indexOf("<label data-inf-tradeoff-charted>"),
    );
    expect(html.indexOf('value="something-else"')).toBeLessThan(
      html.indexOf("<details data-inf-tradeoff-table>"),
    );
    // Each mark carries its label's words as written, the rough size included.
    expect(html).toContain(
      '<span data-inf-tradeoff-words>Keep only pages the site sent you through, not ones you opened <span class="inf-muted">medium</span></span>',
    );
  });

  it("stands outside an option's flex row, so the chart keeps the question's width", () => {
    // INF-6099's review card wrote each option as a control and a label
    // naming it in a div.inf-row; the chart drawn inside the first row was
    // squeezed beside it to about 115 px, its words broken a letter or two a line.
    const rows = `<div class="inf-row"><input type="radio" id="via-as-built" name="via" value="as-built" required data-inf-current><label for="via-as-built">Keep every page you open while you hold control <span class="inf-muted">no further change</span></label></div>
<div class="inf-row"><input type="radio" id="via-redirects" name="via" value="redirects-only" required data-inf-recommended><label for="via-redirects">Keep only pages the site sent you through, not ones you opened <span class="inf-muted">medium</span></label></div>
<div class="inf-row"><input type="radio" id="via-site" name="via" value="site-only" required><label for="via-site">Keep no extra pages, only the site itself <span class="inf-muted">small</span></label></div>
<div class="inf-row"><label><input type="radio" name="via" value="something-else" data-inf-write-in> Something else</label></div>`;
    for (const table of [TWO, THREE]) {
      const html = withTradeoffCharts(question(table).replace(OPTIONS, rows));
      const [chart] = DomUtils.findAll(
        (each) => "data-inf-tradeoff-chart" in each.attribs,
        parseDocument(html).children,
      );
      expect(chart?.parent && "name" in chart.parent ? chart.parent.name : undefined).toBe(
        "fieldset",
      );
      expect(html.indexOf("data-inf-tradeoff-chart")).toBeLessThan(html.indexOf('class="inf-row"'));
    }
  });

  it("reaches High at the outer ring, so a shape grows outward with more of a heading", () => {
    const html = withTradeoffCharts(question(THREE));
    const shapes = [...html.matchAll(/data-inf-tradeoff-shape points="([^"]+)"/g)].map((match) =>
      (match[1] ?? "").split(" ").map((pair) => Math.hypot(...pair.split(",").map(Number))),
    );
    const outer = Math.max(...shapes.flat());
    // As built: low security, high reliability, high ship fast.
    expect(shapes[0]?.map((r) => Math.round((3 * r) / outer))).toEqual([1, 3, 3]);
    // The recommended way: high, high, medium.
    expect(shapes[1]?.map((r) => Math.round((3 * r) / outer))).toEqual([3, 3, 2]);
  });

  it("draws one plane for two headings, the first up and the second across, each option in the cell its levels name", () => {
    const html = withTradeoffCharts(question(TWO));
    expect(html).toContain('<div data-inf-tradeoff-chart="scatter" aria-hidden="true">');
    expect(html).toContain('<div data-inf-tradeoff-axis="up">Security</div>');
    expect(html).toContain('<div data-inf-tradeoff-axis="across">Ship fast</div>');
    // y 3 is high security and x 3 high ship fast; cells read top row first.
    expect(marks(html)).toEqual([
      { pick: "redirects-only", current: false, recommended: true, x: "2", y: "3" },
      { pick: "site-only", current: false, recommended: false, x: "3", y: "3" },
      { pick: "as-built", current: true, recommended: false, x: "3", y: "1" },
    ]);
  });

  it("reaches every reader through the card's markup, as the window and the phone build it", () => {
    // The reader marks the question and each row as a part to jump to; the
    // chart is drawn over those marks all the same.
    const html = cardBodyMarkup(question(THREE)).html;
    expect(html).toContain('<fieldset data-inf-target="0">');
    expect(marks(html).map((mark) => mark.pick)).toEqual([
      "as-built",
      "redirects-only",
      "site-only",
    ]);
    expect(html).toContain(
      "<details data-inf-tradeoff-table><summary>The tradeoff as a table</summary><table data-inf-tradeoff",
    );
  });

  it("is sound for the card check when every row names its option and every cell its level", () => {
    expect(tradeoffProblem(question(THREE))).toBeUndefined();
    expect(tradeoffProblem(question(TWO))).toBeUndefined();
    expect(tradeoffTables(question(THREE))[0]?.headings).toEqual([
      "Security",
      "Reliability",
      "Ship fast",
    ]);
  });

  it("draws a question that offers nothing as built, as a plan question does", () => {
    // INF-6293's approved plan: any card's question may carry the table, and
    // most plan questions offer no option for what the project does now. The
    // question and options are a real plan card's of November 2026 (what a
    // reset does with the old folder); the table is written under the shared
    // card rules.
    const body = `<fieldset><legend>What happens to the old folder after a reset?</legend>
<label><input type="radio" name="old_folder" value="delete" data-inf-recommended> Delete it right away</label>
<label><input type="radio" name="old_folder" value="keep-7-days"> Keep it hidden for 7 days, with Undo reset</label>
<label><input type="radio" name="old_folder" value="something-else" data-inf-write-in> Something else</label>
<table data-inf-tradeoff>
<tr><td></td><td>Security</td><td>User experience</td></tr>
<tr data-inf-option="delete"><td>Delete right away</td><td data-inf-level="high">nothing stays on disk</td><td data-inf-level="low">a mistaken reset is final</td></tr>
<tr data-inf-option="keep-7-days"><td>Keep 7 days</td><td data-inf-level="medium">sign-ins stay a week</td><td data-inf-level="high">Undo reset for a week</td></tr>
</table>
<p>I recommend deleting right away. It gives up undoing a mistaken reset.</p>
</fieldset>`;
    expect(tradeoffProblem(body)).toBeUndefined();
    expect(marks(withTradeoffCharts(body))).toEqual([
      { pick: "delete", current: false, recommended: true, x: "1", y: "3" },
      { pick: "keep-7-days", current: false, recommended: false, x: "3", y: "2" },
    ]);
  });

  it("marks each option of a checkbox question with a box, and of a radio question with a round ring", () => {
    // INF-6766's approved plan: the captain read a question that let them pick
    // several fixes as a single pick, because the chart drew its options with
    // the radio's round ring. The question is the real one from the velocity
    // review card of November 25, 2026, its labels cut to their bold lead.
    const body = `<fieldset>
<legend>Which fixes should the fleet build? They are ranked by the merge time they would have saved today. (required)</legend>
<label><input type="checkbox" name="fixes" value="run-reached-journeys" required data-inf-recommended> <strong>1. Have a crewmate run the journeys its change plainly reaches, once on GitHub&rsquo;s Linux machines, before its last push.</strong></label>
<label><input type="checkbox" name="fixes" value="window-methods-on-branch" data-inf-recommended> <strong>2. Run the journey that checks the exact list of the app window&rsquo;s methods in every branch&rsquo;s checks.</strong></label>
<label><input type="checkbox" name="fixes" value="fewer-linux-jobs"> <strong>3. Join the batch&rsquo;s short Linux jobs into fewer, longer ones, so a round wants about 21 GitHub machines instead of 28.</strong></label>
<label><input type="checkbox" name="fixes" value="start-inf-6744"> <strong>4. Start INF-6744 now, the task that keeps Mac journey checks running when GitHub lacks a Mac.</strong></label>
<label><input type="checkbox" name="fixes" value="other" data-inf-write-in> Something else</label>
<table data-inf-tradeoff>
<tr><td></td><th>Merge speed</th><th>Save crew time</th><th>Save cost</th></tr>
<tr data-inf-option="run-reached-journeys"><th>1. Run reached journeys</th><td data-inf-level="high">2 or 3 of 3 today</td><td data-inf-level="medium">a search and a request</td><td data-inf-level="medium">8 min of a machine each</td></tr>
<tr data-inf-option="window-methods-on-branch"><th>2. Window methods on every branch</th><td data-inf-level="medium">1 of 3 today</td><td data-inf-level="high">no repair crewmate</td><td data-inf-level="high">15 seconds a check</td></tr>
<tr data-inf-option="fewer-linux-jobs"><th>3. Fewer Linux jobs</th><td data-inf-level="low">no merge held</td><td data-inf-level="high">shorter waits</td><td data-inf-level="high">no new cost</td></tr>
<tr data-inf-option="start-inf-6744"><th>4. Start INF-6744 now</th><td data-inf-level="high">about 90 min on Nov 24</td><td data-inf-level="high">no runs again by hand</td><td data-inf-level="medium">not planned yet</td></tr>
</table>
<p>My pick is fixes 1 and 2: they cut batch holds, and give up about 8 minutes of a GitHub machine per reached change.</p>
</fieldset>`;
    const rings = (html: string) =>
      [...html.matchAll(/<i (data-inf-tradeoff-ring[^>]*)>/g)].map((m) => m[1]);
    expect(rings(withTradeoffCharts(body))).toEqual(
      new Array(4).fill('data-inf-tradeoff-ring="box"'),
    );
    expect(rings(withTradeoffCharts(question(THREE)))).toEqual(
      new Array(3).fill("data-inf-tradeoff-ring"),
    );
  });

  it("is refused with no row for what the code does now, and left undrawn", () => {
    const body = question(THREE.replace(/<tr data-inf-option="as-built">.*?<\/tr>\n/s, ""));
    expect(tradeoffProblem(body)).toContain("has no row for what the code does now");
    expect(withTradeoffCharts(body)).toBe(body);
  });

  it("names the misplaced mark when the as-built way is marked on its label, as a real reviewer wrote it", () => {
    const body = question(THREE).replace(
      '<label><input type="radio" name="via" value="as-built" required data-inf-current>',
      '<label data-inf-current><input type="radio" name="via" value="as-built" required>',
    );
    expect(tradeoffProblem(body)).toContain(
      "put data-inf-current on the <input> of what the code does now, never on its label",
    );
  });

  it.each([
    [
      "a cell with no level",
      THREE.replace('<td data-inf-level="medium">', "<td>"),
      "has a cell with no level",
    ],
    [
      "a row naming no option",
      THREE.replace(' data-inf-option="site-only"', ""),
      'the tradeoff row "The site only" names no option',
    ],
    [
      "a row naming an option the question does not offer",
      THREE.replace('data-inf-option="site-only"', 'data-inf-option="other"'),
      'names the option "other", which its question does not offer',
    ],
    [
      "one heading",
      THREE.replace(/<th>Reliability<\/th><th>Ship fast<\/th>/, ""),
      "names 1 heading in its first row",
    ],
  ])("is refused with %s", (_, table, words) => {
    expect(tradeoffProblem(question(table))).toContain(words);
  });
});

// INF-9058, the captain's "why would we display every option as 'something
// else'?": a card (INF-8942's, below as its author wrote it) gave each row a
// bare data-inf-option, which reads as the empty value its question's write-in
// also held, so the chart drew three tiles in Something else's words, and a
// press on any of them picked Something else. A row names its own option by a
// value, never the write-in and never one another row names.
describe("a tradeoff row names its own option", () => {
  const INF_8942 = `<form>
<fieldset><legend>How should I go on?</legend>
<label><input type="radio" name="next" value="replay" data-inf-recommended> Replay your real refused Sonnet sessions, then measure the refusal wording</label>
<label><input type="radio" name="next" value="ship"> Ship fixes 1 to 3 now; judge them by the planned re-count after merge</label>
<label><input type="radio" name="next" value="stop"> Stop here and ship no wording</label>
<label><input type="radio" name="next" value="" data-inf-write-in> Something else</label>
</fieldset>
</form>
<table data-inf-tradeoff>
<tr><td></td><td>Evidence</td><td>Ship fast</td><td>Save cost</td></tr>
<tr data-inf-option><td>Replay real sessions</td><td data-inf-level="high">Measures fix 1 where real misses happened</td><td data-inf-level="low">A new replay harness to build first</td><td data-inf-level="medium">Rounds within your approved ceilings</td></tr>
<tr data-inf-option><td>Ship now, re-count later</td><td data-inf-level="medium">Real tasks, judged only after merge</td><td data-inf-level="high">Ready for review now</td><td data-inf-level="high">No more eval use</td></tr>
<tr data-inf-option><td>Stop here</td><td data-inf-level="low">Gap stays open and unmeasured</td><td data-inf-level="medium">Nothing ships</td><td data-inf-level="high">No more model use</td></tr>
</table>`;

  it("refuses the card whose bare rows matched its empty-valued write-in, and draws it as written", () => {
    const problem = tradeoffProblem(INF_8942);
    expect(problem).toContain('the tradeoff row "Replay real sessions" names no option');
    // INF-9094 part 4: prints the question's offered option values, omitting the write-in.
    expect(problem).toContain('"replay", "ship", "stop"');
    expect(withTradeoffCharts(INF_8942)).toBe(INF_8942);
  });

  // INF-9094 part 4: unknown and write-in option refusals print the question's valid option values.
  it("lists the question's offered option values when data-inf-option is unknown or names the write-in", () => {
    const unknown = tradeoffProblem(
      question(THREE.replace('data-inf-option="site-only"', 'data-inf-option="other"')),
    );
    expect(unknown).toContain('"as-built", "redirects-only", "site-only"');
    expect(unknown).not.toContain('"something-else"');

    const writeIn = tradeoffProblem(
      question(THREE.replace('data-inf-option="site-only"', 'data-inf-option="something-else"')),
    );
    expect(writeIn).toContain('"as-built", "redirects-only", "site-only"');
  });

  it.each([
    [
      "a row naming the write-in",
      THREE.replace('data-inf-option="site-only"', 'data-inf-option="something-else"'),
      'the tradeoff row "The site only" names the option "something-else", the question\'s write-in',
    ],
    [
      "two rows naming one option",
      THREE.replace('data-inf-option="site-only"', 'data-inf-option="redirects-only"'),
      'the tradeoff rows "Only pages the site sent you through" and "The site only" both name the option "redirects-only"',
    ],
  ])("is refused with %s, and left undrawn", (_, table, words) => {
    const body = question(table);
    expect(tradeoffProblem(body)).toContain(words);
    expect(withTradeoffCharts(body)).toBe(body);
  });

  // Formal verification, a bounded check of the rule "each row of a tradeoff
  // table the card check accepts names a distinct, non-empty option its
  // question offers, never its write-in": every table of one to three rows,
  // each row's data-inf-option absent, bare, one of the three offered values,
  // the write-in's value or a value not offered, under a question with no
  // write-in, a write-in valued "" or one valued "other", or a Something else
  // valued "" with no write-in mark, the table inside the question's fieldset
  // or after its form, as INF-8942's card put it.
  it("accepts a table only when each row names a distinct option its question offers, never the write-in", () => {
    const OFFERED = ["replay", "ship", "stop"];
    const NAMES: (string | undefined)[] = [undefined, "", ...OFFERED, "other", "later"];
    const WRITE_INS: ({ value: string; mark: string } | undefined)[] = [
      undefined,
      { value: "", mark: " data-inf-write-in" },
      { value: "other", mark: " data-inf-write-in" },
      { value: "", mark: "" },
    ];
    const rowsOf = (count: number): (string | undefined)[][] =>
      count === 0
        ? [[]]
        : rowsOf(count - 1).flatMap((rest) => NAMES.map((name) => [...rest, name]));
    let cases = 0;
    for (const writeIn of WRITE_INS) {
      const choices = [
        ...OFFERED.map(
          (value) =>
            `<label><input type="radio" name="next" value="${value}"> Option ${value}</label>`,
        ),
        ...(writeIn === undefined
          ? []
          : [
              `<label><input type="radio" name="next" value="${writeIn.value}"${writeIn.mark}> Something else</label>`,
            ]),
      ].join("\n");
      for (const inside of [true, false]) {
        for (const count of [1, 2, 3]) {
          for (const names of rowsOf(count)) {
            const rows = names
              .map(
                (name, at) =>
                  `<tr${name === undefined ? "" : name === "" ? " data-inf-option" : ` data-inf-option="${name}"`}><td>Row ${at + 1}</td><td data-inf-level="high">more</td><td data-inf-level="low">less</td></tr>`,
              )
              .join("\n");
            const table = `<table data-inf-tradeoff>\n<tr><td></td><td>Evidence</td><td>Ship fast</td></tr>\n${rows}\n</table>`;
            const body = inside
              ? `<fieldset><legend>How should I go on?</legend>\n${choices}\n${table}\n</fieldset>`
              : `<form><fieldset><legend>How should I go on?</legend>\n${choices}\n</fieldset></form>\n${table}`;
            const sound =
              names.every((name) => name !== undefined && OFFERED.includes(name)) &&
              new Set(names).size === names.length;
            const problem = tradeoffProblem(body);
            const html = withTradeoffCharts(body);
            if (sound) {
              expect(problem, body).toBeUndefined();
              expect(tradeoffTables(body)[0]?.rows.map((row) => row.option)).toEqual(names);
              expect(
                marks(html)
                  .map((mark) => mark.pick)
                  .sort(),
              ).toEqual([...(names as string[])].sort());
            } else {
              expect(problem, body).toBeDefined();
              expect(html).toBe(body);
            }
            cases += 1;
          }
        }
      }
    }
    expect(cases).toBe(4 * 2 * (7 + 7 ** 2 + 7 ** 3));
  });
});

// INF-9666: a table written just after its question's fieldset, as 137 of 405
// saved cards with a chart put it, weighs that question. Before, it weighed the
// whole body, so a row naming a value another question offered first, such as
// as-built, drew its chart in that earlier question.
describe("a tradeoff table after its question's fieldset", () => {
  /** Each question's legend and the marks drawn inside it, in the chart's words. */
  function chartsByQuestion(html: string): { question: string; marks: string[] }[] {
    const root = parse(html) as unknown as Parameters<typeof DomUtils.findAll>[1];
    return DomUtils.findAll((each) => each.name === "fieldset", root).map((fieldset) => ({
      question: DomUtils.textContent(
        DomUtils.findOne((each) => each.name === "legend", [fieldset]) ?? fieldset,
      ).trim(),
      marks: DomUtils.findAll(
        (each) => "data-inf-tradeoff-words" in (each.attribs ?? {}),
        fieldset.children,
      ).map((words) => DomUtils.textContent(words).trim()),
    }));
  }

  // card-11b37dff-card-room-plan as its author first wrote it: questions 1
  // and 3 both offer as-built, each followed by its own table.
  const ROOM_PLAN = `<h3>Three earlier choices this changes</h3>
<fieldset>
  <legend>1. How should file rows behave in a card whose body has to scroll?</legend>
  <label><input type="radio" name="files" value="fold-when-scrolls" data-inf-recommended> Fold two or more files to one named row, only when the body scrolls</label>
  <label><input type="radio" name="files" value="fold-always"> Always fold two or more files to one named row</label>
  <label><input type="radio" name="files" value="as-built" data-inf-current> Keep whole rows for one to four files</label>
  <label><input type="radio" name="files" value="other" data-inf-write-in> Something else</label>
</fieldset>
<table data-inf-tradeoff>
  <tr><td></td><th>Room to read</th><th>Files at a glance</th><th>Same look everywhere</th></tr>
  <tr data-inf-option="fold-when-scrolls"><td>Fold only when the body scrolls</td><td data-inf-level="high">8.9 more lines to read</td><td data-inf-level="high">every file shows when there is room</td><td data-inf-level="medium">two looks, one per body size</td></tr>
  <tr data-inf-option="fold-always"><td>Always one named row</td><td data-inf-level="high">8.9 more lines to read</td><td data-inf-level="low">a press to see each file</td><td data-inf-level="high">one look on every card</td></tr>
  <tr data-inf-option="as-built"><td>Whole rows for one to four files</td><td data-inf-level="low">3.4 lines to read</td><td data-inf-level="high">every file shows</td><td data-inf-level="high">one look on every card</td></tr>
</table>
<p class="inf-muted">My pick: fold only when the body scrolls; it gives up one look on every card.</p>
<fieldset>
  <legend>2. Should the You asked label and its bubble share one row?</legend>
  <label><input type="radio" name="asked" value="one-row" data-inf-recommended> Yes, the bubble beside the label (saves 21 px)</label>
  <label><input type="radio" name="asked" value="stacked" data-inf-current> No, keep the bubble under the label</label>
  <label><input type="radio" name="asked" value="other" data-inf-write-in> Something else</label>
</fieldset>
<fieldset>
  <legend>3. Where should the question count and Decline go when the buttons do not fit on one row?</legend>
  <label><input type="radio" name="footer" value="lift-when-needed" data-inf-recommended> Beside the reply field, only when the buttons would need two rows</label>
  <label><input type="radio" name="footer" value="lift-always"> Always beside the reply field</label>
  <label><input type="radio" name="footer" value="as-built" data-inf-current> A button row of their own, as today</label>
  <label><input type="radio" name="footer" value="other" data-inf-write-in> Something else</label>
</fieldset>
<table data-inf-tradeoff>
  <tr><td></td><th>Room to read</th><th>Room to type</th><th>Same place every card</th></tr>
  <tr data-inf-option="lift-when-needed"><td>Beside the field when needed</td><td data-inf-level="high">one button row fewer</td><td data-inf-level="high">the field keeps its width when there is room</td><td data-inf-level="medium">moves only on crowded cards</td></tr>
  <tr data-inf-option="lift-always"><td>Always beside the field</td><td data-inf-level="high">one button row fewer</td><td data-inf-level="medium">the field is always narrower</td><td data-inf-level="high">one place on every card</td></tr>
  <tr data-inf-option="as-built"><td>A row of their own</td><td data-inf-level="low">two button rows on crowded cards</td><td data-inf-level="high">the field keeps its width</td><td data-inf-level="medium">a second row on crowded cards</td></tr>
</table>`;

  it("draws each question's chart in that question when two questions offer as-built", () => {
    expect(tradeoffProblem(ROOM_PLAN)).toBeUndefined();
    expect(chartsByQuestion(withTradeoffCharts(ROOM_PLAN))).toEqual([
      {
        question: "1. How should file rows behave in a card whose body has to scroll?",
        marks: [
          "Fold two or more files to one named row, only when the body scrolls",
          "Always fold two or more files to one named row",
          "Keep whole rows for one to four files",
        ],
      },
      { question: "2. Should the You asked label and its bubble share one row?", marks: [] },
      {
        question:
          "3. Where should the question count and Decline go when the buttons do not fit on one row?",
        marks: [
          "Beside the reply field, only when the buttons would need two rows",
          "Always beside the reply field",
          "A button row of their own, as today",
        ],
      },
    ]);
  });

  // INF-8231's six record gaps, each question offering record and code and
  // each followed by its table: every chart drew in gap 1.
  const SIX_RECORD_GAPS = `<fieldset>
  <legend>Gap 1: which side changes?</legend>
  <label><input type="radio" name="gap1-automation-mark" value="record" data-inf-recommended> Update the record: one typed fact sets the mark</label>
  <label><input type="radio" name="gap1-automation-mark" value="code"> Change the code: the first mate declares every time again</label>
  <label><input type="radio" name="gap1-automation-mark" value="other" data-inf-write-in> Something else</label>
</fieldset>
<table data-inf-tradeoff>
  <tr><td></td><th>Fewer cards</th><th>Agent judgment</th></tr>
  <tr data-inf-option="record"><th>Update the record</th><td data-inf-level="high">Automation work stays off your cards</td><td data-inf-level="medium">The first mate can still override</td></tr>
  <tr data-inf-option="code"><th>Change the code</th><td data-inf-level="low">FYI cards return when the first mate forgets</td><td data-inf-level="high">The first mate decides each task</td></tr>
</table>
<fieldset>
  <legend>Gap 2: which side changes?</legend>
  <label><input type="radio" name="gap2-decision-model" value="record" data-inf-recommended> Update the record: name the switch as a bounded exception</label>
  <label><input type="radio" name="gap2-decision-model" value="code"> Change the code: remove Screen approval requests</label>
  <label><input type="radio" name="gap2-decision-model" value="other" data-inf-write-in> Something else</label>
</fieldset>
<table data-inf-tradeoff>
  <tr><td></td><th>Fewer asks</th><th>Control</th></tr>
  <tr data-inf-option="record"><th>Update the record</th><td data-inf-level="high">The switch stays for you to turn on</td><td data-inf-level="medium">A model judges, but only under your earlier yes</td></tr>
  <tr data-inf-option="code"><th>Change the code</th><td data-inf-level="low">Every uncovered request asks you</td><td data-inf-level="high">Every outside write waits for your click</td></tr>
</table>
<fieldset>
  <legend>Gap 3: which side changes?</legend>
  <label><input type="radio" name="gap3-backends" value="record" data-inf-recommended> Update the record: three backends, and call sites branch per backend</label>
  <label><input type="radio" name="gap3-backends" value="code"> Change the code: each backend declares its differences once</label>
  <label><input type="radio" name="gap3-backends" value="other" data-inf-write-in> Something else</label>
</fieldset>
<table data-inf-tradeoff>
  <tr><td></td><th>Maintainability</th><th>Reliability</th></tr>
  <tr data-inf-option="record"><th>Update the record</th><td data-inf-level="medium">The next backend adds its own branches</td><td data-inf-level="high">No session code moves</td></tr>
  <tr data-inf-option="code"><th>Change the code</th><td data-inf-level="high">A backend is one factory and one catalog entry</td><td data-inf-level="medium">About 32 branches move under every session start</td></tr>
</table>
<fieldset>
  <legend>Gap 4: which side changes?</legend>
  <label><input type="radio" name="gap4-integrations-forge" value="record"> Update the record: the service keeps the forge's place rules</label>
  <label><input type="radio" name="gap4-integrations-forge" value="code" data-inf-recommended> Change the code: place facts any kind can declare</label>
  <label><input type="radio" name="gap4-integrations-forge" value="other" data-inf-write-in> Something else</label>
</fieldset>
<table data-inf-tradeoff>
  <tr><td></td><th>Maintainability</th><th>Ship fast</th></tr>
  <tr data-inf-option="record"><th>Update the record</th><td data-inf-level="low">Each new kind with removals needs service code</td><td data-inf-level="high">One sentence</td></tr>
  <tr data-inf-option="code"><th>Change the code</th><td data-inf-level="high">A new kind declares removals like a forge</td><td data-inf-level="medium">One folder, plus reading older saved yeses</td></tr>
</table>
<fieldset>
  <legend>Gap 5: which side changes?</legend>
  <label><input type="radio" name="gap5-phone-exceptions" value="record" data-inf-recommended> Update the record: list the three as approved exceptions</label>
  <label><input type="radio" name="gap5-phone-exceptions" value="code"> Change the code: remove them, or build Mac counterparts</label>
  <label><input type="radio" name="gap5-phone-exceptions" value="other" data-inf-write-in> Something else</label>
</fieldset>
<table data-inf-tradeoff>
  <tr><td></td><th>User experience</th><th>Same on every device</th></tr>
  <tr data-inf-option="record"><th>Update the record</th><td data-inf-level="high">Widget, Shortcuts and sample stay</td><td data-inf-level="low">Four phone-only features on record</td></tr>
  <tr data-inf-option="code"><th>Change the code</th><td data-inf-level="low">Phone people lose them, or wait for Mac builds</td><td data-inf-level="high">The phone matches the Mac again</td></tr>
</table>
<fieldset>
  <legend>Gap 6: which side changes?</legend>
  <label><input type="radio" name="gap6-n-new" value="record"> Update the record: the phone stops, the Mac goes round</label>
  <label><input type="radio" name="gap6-n-new" value="code" data-inf-recommended> Change the code: the Mac stops after one pass too</label>
  <label><input type="radio" name="gap6-n-new" value="other" data-inf-write-in> Something else</label>
</fieldset>
<table data-inf-tradeoff>
  <tr><td></td><th>Same on every device</th><th>Reliability</th></tr>
  <tr data-inf-option="record"><th>Update the record</th><td data-inf-level="low">One key, two behaviors</td><td data-inf-level="medium">The Mac can still loop on lost seen marks</td></tr>
  <tr data-inf-option="code"><th>Change the code</th><td data-inf-level="high">One rule on both</td><td data-inf-level="high">N new always ends</td></tr>
</table>`;

  it("draws each of six questions' charts in its own question when all six offer the same values", () => {
    expect(tradeoffProblem(SIX_RECORD_GAPS)).toBeUndefined();
    const drawn = chartsByQuestion(withTradeoffCharts(SIX_RECORD_GAPS));
    expect(drawn.map((each) => each.question)).toEqual([
      "Gap 1: which side changes?",
      "Gap 2: which side changes?",
      "Gap 3: which side changes?",
      "Gap 4: which side changes?",
      "Gap 5: which side changes?",
      "Gap 6: which side changes?",
    ]);
    // The chart orders a question's marks by its own rule; this test owns only
    // which question each mark stands in.
    const sorted = (marks: string[]) => [...marks].sort();
    expect(drawn.map((each) => sorted(each.marks))).toEqual(
      [
        [
          "Update the record: one typed fact sets the mark",
          "Change the code: the first mate declares every time again",
        ],
        [
          "Update the record: name the switch as a bounded exception",
          "Change the code: remove Screen approval requests",
        ],
        [
          "Update the record: three backends, and call sites branch per backend",
          "Change the code: each backend declares its differences once",
        ],
        [
          "Update the record: the service keeps the forge's place rules",
          "Change the code: place facts any kind can declare",
        ],
        [
          "Update the record: list the three as approved exceptions",
          "Change the code: remove them, or build Mac counterparts",
        ],
        [
          "Update the record: the phone stops, the Mac goes round",
          "Change the code: the Mac stops after one pass too",
        ],
      ].map(sorted),
    );
  });

  it("weighs the whole body when no fieldset ends before the table", () => {
    const body = `${THREE}\n${question("")}`;
    expect(tradeoffProblem(body)).toBeUndefined();
    expect(chartsByQuestion(withTradeoffCharts(body))[0]?.marks).toHaveLength(3);
  });
});
