import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { joinHome } from "@core/helper/join";
import { type HelperRun, startHelper } from "@core/helper/run";
import type { Core } from "@core/index";
import type { EmittedAction } from "@core/session/tools";
import { seedTask } from "@core/tasks/seedTask";
import { DEVICE_SETUP_ACTIONS, deviceSetupCardId } from "@shared/deviceSetup";
import type { PersonalSnapshot } from "@shared/personal/manifest";
import { MOCK_PROVIDER_ID } from "../e2e/mockModels";
import { fillMapPart } from "./architectureMap";
import { budgetTimer } from "./budgets";
import { launchMap } from "./launchMap";
import { launchOrderPage } from "./launchOrderPage";
import { LAUNCH_WORDS, type LaunchWords } from "./launchWords";
import { buildPanelLibrary } from "./phonePanels";
import { scratchDir } from "./scratchDirs";

/**
 * The store pictures' computer (docs/ios.md, "The pictures"; docs/android/store-capture.md): the launch video's made-up work, as the website's
 * launch recordings stage it, on the phone check's disposable test home. Everything here is invented: a launch with
 * eight crewmates, a game's weekend playtest, a seed shop's returns, a plant shop's Monday sales report and a running
 * club's panel. Nothing reaches a real project, account or sign-in.
 */

/** The computer the phone joins, named as the launch video names it. */
export const LAUNCH_HOME_NAME = "Mac mini";
/** The two other computers the vendor picture shows beside it. */
export const LAUNCH_COMPUTERS = ["Linux VPS", "Windows PC"] as const;

/** The launch video's models, each as the person's subscriptions name it, served by the test home's stand-in. */
export const LAUNCH_MODELS = [
  { id: "claude-opus-5.5", name: "Claude Opus 5.5" },
  { id: "claude-sonnet-5.5", name: "Claude Sonnet 5.5" },
  { id: "claude-haiku-5.5", name: "Claude Haiku 5.5" },
  { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
  { id: "gpt-6.1-terra", name: "GPT-6.1 Terra" },
  { id: "gpt-6-luna", name: "GPT-6 Luna" },
  { id: "grok-4.7", name: "Grok 4.7" },
] as const;
type LaunchModel = (typeof LAUNCH_MODELS)[number]["id"];

/** The eight launch tasks and their models, in the order the launch recording starts them. */
const LAUNCH_CREW: {
  id: keyof LaunchWords["crew"];
  model: LaunchModel;
  on?: (typeof LAUNCH_COMPUTERS)[number];
}[] = [
  { id: "landing", model: "claude-opus-5.5" },
  { id: "email", model: "gpt-6.1-sol" },
  { id: "social", model: "grok-4.7", on: "Linux VPS" },
  { id: "press", model: "claude-sonnet-5.5", on: "Linux VPS" },
  { id: "demo", model: "gpt-6.1-terra", on: "Windows PC" },
  { id: "faq", model: "claude-haiku-5.5" },
  { id: "listing", model: "gpt-6-luna", on: "Windows PC" },
  { id: "support", model: "grok-4.7", on: "Linux VPS" },
];

const PROJECTS = {
  launch: { name: "launch", key: "LCH" },
  game: { name: "lantern-hop", key: "LAN" },
  shop: { name: "sprigwell-shop", key: "SPW" },
  plants: { name: "mossgate-plants", key: "MOSS" },
} as const;

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "app-store", "launch");

const question = (
  name: string,
  legend: string,
  options: { value: string; label: string; recommended?: boolean }[],
) =>
  [
    `<fieldset data-inf-options-only><legend>${legend}</legend>`,
    ...options.map(
      (o) =>
        `<label><input type="radio" name="${name}" value="${o.value}" required${o.recommended ? " data-inf-recommended" : ""}> ${o.label}</label>`,
    ),
    "</fieldset>",
  ].join("");

/** A right-to-left card starts its steps at the right, where SVG text of that direction also starts. */
const step = (i: number, x: number, head: string, line: string, back: 1 | -1) =>
  [
    `<circle cx="${x + 16 * back}" cy="22" r="15" fill="var(--accent-dim)" stroke="var(--accent)"/>`,
    `<text x="${x + 16 * back}" y="27" text-anchor="middle" font-size="14" fill="var(--accent)">${i}</text>`,
    `<text x="${x}" y="66" font-size="14" fill="var(--fg-1)">${head}</text>`,
    `<text x="${x}" y="88" fill="var(--fg-3)">${line}</text>`,
  ].join("");

/** The deck's three cards, the launch video's deck part: a choice, a plan and a yes or no. */
const deck = (
  { plan, hero, refund }: LaunchWords,
  rtl: boolean,
): {
  id: string;
  task: string;
  title: string;
  body: string;
  actions: EmittedAction[];
}[] => [
  {
    id: "plan",
    task: plan.task,
    title: plan.title,
    body: [
      `<p>${plan.lead}</p>`,
      `<figure aria-label="${plan.picture}">`,
      '<svg viewBox="0 0 750 100" width="100%" role="img">',
      `<path d="${rtl ? "M702 22 H190" : "M48 22 H560"}" stroke="var(--line-2)" stroke-dasharray="4 5"/>`,
      ...plan.steps.map(([head, line], i) =>
        rtl ? step(i + 1, 750 - i * 260, head, line, -1) : step(i + 1, i * 260, head, line, 1),
      ),
      "</svg></figure>",
      question("day", plan.question, [
        { value: "friday", label: plan.friday },
        { value: "saturday", label: plan.saturday, recommended: true },
      ]),
    ].join(""),
    actions: [
      { id: "defer", label: plan.defer },
      { id: "approve-build", label: plan.approve, default: true },
    ],
  },
  {
    id: "hero",
    task: hero.task,
    title: hero.title,
    body: [
      `<p>${hero.lead}</p>`,
      question("hero", hero.question, [
        { value: "knight", label: hero.knight },
        { value: "mage", label: hero.mage, recommended: true },
      ]),
    ].join(""),
    actions: [
      { id: "not-now", label: hero.notNow, declines: true },
      { id: "use", label: hero.use, default: true },
    ],
  },
  {
    id: "refund",
    task: refund.task,
    title: refund.title,
    body: `<p>${refund.lead}</p>`,
    actions: [
      { id: "no", label: refund.no, declines: true },
      { id: "yes", label: refund.yes, default: true },
    ],
  },
];

// The sales report, the launch video's automation part: Mossgate Plants' revenue, Monday to Sunday.
const BEFORE = [820, 910, 760, 1010, 1180, 1420, 880];
const LAST = [940, 1080, 900, 1190, 1420, 1690, 1020];
const sum = (a: number[]) => a.reduce((s, n) => s + n, 0);
/** The report's numbers as `language` writes them, in Latin digits as every one of the app's own numbers is. */
const written = (language: string) => {
  const tag = `${language}-u-nu-latn`;
  // Arabic's own form spells out US$, which reads backwards beside a number in a right-to-left line.
  const money = language === "ar" ? "en" : tag;
  const dollars = new Intl.NumberFormat(money, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 0,
  });
  const cents = new Intl.NumberFormat(money, {
    style: "currency",
    currency: "USD",
    currencyDisplay: "narrowSymbol",
  });
  const percent = new Intl.NumberFormat(tag, { style: "percent" });
  const day = new Intl.DateTimeFormat(tag, { weekday: "short", timeZone: "UTC" });
  return {
    money: (n: number) => dollars.format(n),
    price: (n: number) => cents.format(n),
    percent: (n: number) => percent.format(n / 100),
    // 9 November 2026 is a Monday.
    days: LAST.map((_, i) => day.format(Date.UTC(2026, 10, 9 + i))),
  };
};
type Written = ReturnType<typeof written>;
const pct = (a: number, b: number) => Math.round(((a - b) / b) * 100);

function salesChart(words: LaunchWords["sales"], { money, days: names }: Written): string {
  const running = (a: number[]) => a.map((_, i) => sum(a.slice(0, i + 1)));
  const last = running(LAST);
  const before = running(BEFORE);
  const [x0, x1, y0, h, top] = [46, 560, 146, 132, 9000];
  const x = (i: number) => x0 + ((x1 - x0) * i) / 6;
  const y = (v: number) => y0 - (v / top) * h;
  const line = (a: number[]) =>
    a.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const grid = [3000, 6000, 9000]
    .map(
      (v) =>
        `<path d="M${x0} ${y(v)} H${x1}" stroke="var(--line-1)" stroke-dasharray="2 4"/><text x="${x0 - 8}" y="${y(v) + 4}" text-anchor="end" font-family="var(--font-mono)" font-size="11" fill="var(--fg-3)">$${v / 1000}k</text>`,
    )
    .join("");
  const days = names
    .map(
      (d, i) =>
        `<text x="${x(i)}" y="${y0 + 20}" text-anchor="middle" font-family="var(--font-mono)" font-size="11" fill="var(--fg-3)">${d}</text>`,
    )
    .join("");
  const end = x(6);
  const lastEnd = y(last[6] ?? 0);
  const beforeEnd = y(before[6] ?? 0);
  return [
    `<figure aria-label="${words.picture(money(sum(LAST)), money(sum(BEFORE)))}">`,
    // Time runs left to right in every language, so the words beside the last day start at its right.
    '<svg viewBox="0 0 750 168" width="100%" role="img" style="direction:ltr">',
    '<defs><linearGradient id="mm-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4ade80" stop-opacity="0.32"/><stop offset="1" stop-color="#4ade80" stop-opacity="0"/></linearGradient></defs>',
    grid,
    `<path d="M${x0} ${y0} H${x1}" stroke="var(--line-2)"/>`,
    days,
    `<path d="${line(last)} L${x(6)} ${y0} L${x(0)} ${y0} Z" fill="url(#mm-fill)"/>`,
    `<path d="${line(before)}" fill="none" stroke="var(--fg-3)" stroke-width="2" stroke-dasharray="5 5" stroke-linecap="round"/>`,
    `<path d="${line(last)}" fill="none" stroke="#4ade80" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`,
    last.map((v, i) => `<circle cx="${x(i)}" cy="${y(v)}" r="3.5" fill="#4ade80"/>`).join(""),
    `<path d="M${end + 14} ${lastEnd} H${end + 22} V${beforeEnd} H${end + 14}" fill="none" stroke="#4ade80" stroke-width="1.5"/>`,
    `<text x="${end + 32}" y="${(lastEnd + beforeEnd) / 2 + 6}" font-size="18" font-weight="600" fill="#4ade80">+${money(sum(LAST) - sum(BEFORE))}</text>`,
    `<text x="${end + 32}" y="${lastEnd - 4}" fill="var(--fg-1)">${words.lastWeek(money(sum(LAST)))}</text>`,
    `<text x="${end + 32}" y="${beforeEnd + 20}" fill="var(--fg-3)">${words.weekBefore(money(sum(BEFORE)))}</text>`,
    "</svg></figure>",
  ].join("");
}

const salesBody = (words: LaunchWords["sales"], write: Written) => {
  const { money, percent } = write;
  const up = (n: number) => `<span class="mm-up">▲ ${percent(n)}</span>`;
  return [
    "<style>",
    ".mm-head{display:flex;align-items:flex-end;gap:14px;flex-wrap:wrap}",
    ".mm-big{font-size:40px;line-height:1;font-weight:600;letter-spacing:-0.02em;color:var(--fg-1);font-variant-numeric:tabular-nums}",
    ".mm-pill{display:inline-flex;align-items:center;gap:6px;padding:5px 11px;border-radius:999px;background:rgba(74,222,128,0.14);color:#4ade80;font-size:15px;font-weight:600;margin-bottom:4px}",
    ".mm-sub{color:var(--fg-3);margin:6px 0 4px}",
    ".mm-tiles{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-top:12px}",
    ".mm-tile{background:var(--bg-2);border:1px solid var(--line-1);border-radius:10px;padding:10px 12px}",
    ".mm-k{color:var(--fg-3);font-size:11px;font-family:var(--font-mono);text-transform:uppercase;letter-spacing:.06em}",
    ".mm-v{display:flex;align-items:baseline;flex-wrap:wrap;gap:6px;margin-top:4px;color:var(--fg-1);font-size:20px;font-weight:600;font-variant-numeric:tabular-nums}",
    ".mm-up{color:#4ade80;font-size:12.5px;font-weight:600}",
    "</style>",
    `<div class="mm-head"><span class="mm-big">${money(sum(LAST))}</span><span class="mm-pill">▲ ${words.change(percent(pct(sum(LAST), sum(BEFORE))))}</span></div>`,
    `<p class="mm-sub">${words.lead}</p>`,
    salesChart(words, write),
    '<div class="mm-tiles">',
    `<div class="mm-tile"><div class="mm-k">${words.orders}</div><div class="mm-v">236 ${up(pct(236, 207))}</div></div>`,
    `<div class="mm-tile"><div class="mm-k">${words.customers}</div><div class="mm-v">61 ${up(pct(61, 50))}</div></div>`,
    `<div class="mm-tile"><div class="mm-k">${words.bestSeller}</div><div class="mm-v">${words.plant} <span class="mm-up">${words.sold}</span></div></div>`,
    "</div>",
  ].join("");
};

/** The running club's panel, the launch video's panels part. */
const runsPanel = ({
  runs,
}: LaunchWords) => `import type { PanelProps } from "@infinitary/contracts";
import { MicroLabel, Row } from "@infinitary/ui";

const RUNS = ${JSON.stringify(
  runs.runs.map(([title, trailing], i) => ({ title, tone: ["ok", "busy", "idle"][i], trailing })),
  null,
  2,
)} as const;

export default function Panel(_props: PanelProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "var(--text-sm)" }}>
          <span style={{ color: "var(--fg-2)" }}>{${JSON.stringify(runs.miles)}}</span>
          <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-1)" }}>{${JSON.stringify(runs.total)}}</span>
        </div>
        <div style={{ height: 4, borderRadius: "var(--radius-s)", background: "var(--bg-3)" }}>
          <div style={{ width: "72%", height: "100%", borderRadius: "var(--radius-s)", background: "var(--accent)" }} />
        </div>
      </div>
      <MicroLabel count={RUNS.length}>{${JSON.stringify(runs.week)}}</MicroLabel>
      {RUNS.map((run) => (
        <Row key={run.title} title={run.title} tone={run.tone} trailing={run.trailing} />
      ))}
    </div>
  );
}
`;
export const RUNS_PANEL_ID = "weekly-runs";

const returnsRisk = ({ risks }: LaunchWords["returns"]) => ({
  declared: {
    blast: { level: "low" as const, why: risks.blast },
    behavior: { level: "medium" as const, why: risks.behavior },
    undo: { level: "medium" as const, why: risks.undo },
    evidence: { level: "low" as const, why: risks.evidence },
    sensitivity: { level: "high" as const, why: risks.sensitivity },
    novelty: { level: "medium" as const, why: risks.novelty },
    deps: { level: "low" as const, why: risks.deps },
  },
});

/** The map part as the Advanced architecture runbook ships it, which a card copies whole. */
export const MAP_PART = readFileSync(
  new URL(
    "../../resources/runbooks/architecture/skills/advanced-architecture/parts/map.html",
    import.meta.url,
  ),
  "utf8",
);

/** Waits for `check` to hold, read again on every event the core publishes. */
async function heard(core: Core, check: () => Promise<boolean>, failure: string): Promise<void> {
  if (await check()) return;
  await new Promise<void>((resolve, reject) => {
    const off = core.events.subscribe(() => {
      void check().then((done) => {
        if (!done) return;
        timer.cancel();
        off();
        resolve();
      });
    });
    const timer = budgetTimer(() => {
      off();
      reject(new Error(failure));
    }, 90_000);
  });
}

export type LaunchStage = "hero" | "deck" | "rigor" | "automation" | "vendor";

export function phoneLaunchWorld(
  core: Core,
  userData: string,
  frameLib: { dir: string; pins: Record<string, string> },
  ready: () => Promise<void>,
) {
  const tasks = core.services.tasks;
  const cards = core.services.supervisor.cards;
  const card: Record<string, string> = {};
  const computers: Record<string, string> = {};
  const helpers: HelperRun[] = [];
  let words = LAUNCH_WORDS.en as LaunchWords;
  const showOnly = async (shown: string[]) => {
    // Joining leaves its own note, which no picture shows: only the launch's cards stay.
    const launchCards = new Set(Object.values(card));
    for (const other of await core.dispatch("inf:cards:list", []))
      if (!launchCards.has(other.id)) await core.dispatch("inf:cards:close", [other.id]);
    for (const [name, id] of Object.entries(card))
      await core.dispatch("inf:cards:minimize", [id, !shown.includes(name)]);
    cards.flushBroadcast();
  };
  return {
    /** Stops the other computers' runs. */
    async close() {
      await Promise.all(helpers.splice(0).map((run) => run.stop()));
    },
    /** Everything but the other computers, before the phone joins, so its first read shows the launch. `asked` is a
     * catalog tag, or empty for English. */
    async seed(asked = "") {
      const language = asked || "en";
      const chosen = LAUNCH_WORDS[language];
      if (!chosen) throw new Error(`The launch pictures have no words in ${language}`);
      words = chosen;
      const write = written(language);
      // Withdrawn by its author: a Got it would put the test home's own note in the conversation above the ask, and a
      // note only put aside still waits on the captain in Tasks.
      for (const open of await core.dispatch("inf:cards:list", []))
        cards.close(
          open.id,
          { kind: "firstmate" },
          "The launch pictures show only the launch's work.",
        );
      for (const open of tasks.list())
        if (open.status !== "done" && open.status !== "dropped")
          tasks.close(open.id, { status: "dropped", reason: "cancelled", actor: "host" });
      const repo = async (project: { name: string; key: string }) =>
        (await core.dispatch("inf:repos:setup", [{ kind: "init", ...project }])).repo.id;
      const repos = {
        launch: await repo(PROJECTS.launch),
        game: await repo(PROJECTS.game),
        shop: await repo(PROJECTS.shop),
        plants: await repo(PROJECTS.plants),
      };
      const model = (id: LaunchModel) => ({ provider: MOCK_PROVIDER_ID, id });
      const modelName = (id: LaunchModel) => LAUNCH_MODELS.find((each) => each.id === id)?.name;

      // The ask the launch video opens on, and the first mate's line beside it.
      const ask = tasks.capture.openAsk({ id: "launch-ask", text: words.ask });
      tasks.capture.setAskReply(ask.id, { text: words.reply });

      for (const crewmate of LAUNCH_CREW) {
        const id = `launch-${crewmate.id}`;
        const title = words.crew[crewmate.id];
        seedTask(tasks, {
          id,
          title,
          goal: `${title}.`,
          status: "running",
          repoId: repos.launch,
          model: model(crewmate.model),
        });
        tasks.noteProgress(id, crewmate.id === "social" ? words.socialNow : `${title}.`);
      }

      // The deck: three crewmates of the game project, each waiting on its card.
      for (const each of deck(words, language === "ar")) {
        const id = `launch-deck-${each.id}`;
        seedTask(tasks, {
          id,
          title: each.task,
          status: "idle",
          repoId: repos.game,
          model: model("claude-opus-5.5"),
        });
        card[each.id] = cards.emitCrewmateCard(
          id,
          { id: each.id, title: each.title, body: each.body, actions: each.actions },
          each.task,
          modelName("claude-opus-5.5"),
        );
        cards.closeOut({ kind: "crewmate", taskId: id }, "idle");
      }

      // The returns merge card, the launch video's rigor part: its risk, its proof picture and its map of order states.
      const returns = "launch-returns";
      seedTask(tasks, {
        id: returns,
        title: words.returns.task,
        status: "idle",
        repoId: repos.shop,
        model: model("claude-opus-5.5"),
      });
      const media = join(userData, "crewmates", returns, "cards");
      mkdirSync(media, { recursive: true });
      const before = `${returns}-${"d".repeat(32)}.png`;
      const after = `${returns}-${"e".repeat(32)}.png`;
      // The launch video's order page before and after the change: in English the recording's own pictures of it, in
      // another language the same page drawn with that language's words.
      copyFileSync(join(FIXTURES, "order-before.png"), join(media, before));
      copyFileSync(join(FIXTURES, "order-after.png"), join(media, after));
      const page = (state: "before" | "after", picture: string, alt: string) =>
        words === LAUNCH_WORDS.en
          ? `<figure><img src="app-frame://images/${picture}" alt="${alt}"></figure>`
          : `<figure aria-label="${alt}">${launchOrderPage(words, state, write, language === "ar")}</figure>`;
      const map = launchMap(readFileSync(join(FIXTURES, "map-data.json"), "utf8"), words.map);
      card.rigor = cards.emitCrewmateCard(
        returns,
        {
          id: "returns-merge",
          title: words.returns.title,
          body: [
            `<h3>${words.returns.why}</h3>`,
            `<p>${words.returns.whyText}</p>`,
            `<h3>${words.returns.changed}</h3>`,
            `<ul>${words.returns.changes.map((change) => `<li>${change}</li>`).join("")}</ul>`,
            `<h3>${words.returns.before}</h3>`,
            `<p>${words.returns.beforeText}</p>`,
            page("before", before, words.returns.beforePicture),
            `<h3>${words.returns.after}</h3>`,
            `<p>${words.returns.afterText}</p>`,
            page("after", after, words.returns.afterPicture),
            `<section><p>${words.returns.map}</p>${fillMapPart(MAP_PART, map)}</section>`,
          ].join(""),
          risk: returnsRisk(words.returns),
          actions: [
            { id: "discard", label: words.returns.discard },
            {
              id: "merge",
              label: words.returns.merge,
              default: true,
              effect: { kind: "merge" as const, after: "close" as const },
            },
          ],
        },
        words.returns.task,
        modelName("claude-opus-5.5"),
      );
      cards.closeOut({ kind: "crewmate", taskId: returns }, "idle");

      // The Monday sales report, the launch video's automation part: a rule's crewmate brought it back.
      const report = "launch-sales";
      seedTask(tasks, {
        id: report,
        title: words.sales.task,
        status: "idle",
        repoId: repos.plants,
        model: model("claude-opus-5.5"),
      });
      card.automation = cards.emitCrewmateCard(
        report,
        {
          title: words.sales.title,
          body: salesBody(words.sales, write),
          actions: [],
          answering: true,
        },
        words.sales.task,
        modelName("claude-opus-5.5"),
      );
      cards.closeOut({ kind: "crewmate", taskId: report }, "idle");

      // The running club's panel, built as the computer builds a person's own panel.
      Object.assign(frameLib.pins, (await buildPanelLibrary(frameLib.dir)).pins);
      const panel = join(core.paths.personalWorkspaceDir, RUNS_PANEL_ID);
      mkdirSync(panel, { recursive: true });
      writeFileSync(join(panel, "panel.tsx"), runsPanel(words));
      writeFileSync(
        join(panel, "manifest.json"),
        `${JSON.stringify({ title: words.runs.title, size: "content" }, null, 2)}\n`,
      );
      await heard(
        core,
        async () =>
          (
            (await core.dispatch("inf:plugins:personal:list", [])) as PersonalSnapshot
          ).extensions.some(
            (extension) => extension.id === RUNS_PANEL_ID && Boolean(extension.frame),
          ),
        "The running club's panel was not built",
      );
      await showOnly([]);
      return { panel: words.runs.miles };
    },
    /** The test home's control requests for the launch pictures, or undefined for any other request. */
    async command(name: string, body: () => Promise<string>) {
      if (name === "POST launch-world") return await this.seed((await body()).trim());
      if (name === "POST launch-stage")
        return await this.stage((await body()).trim() as LaunchStage);
      return undefined;
    },
    /** One picture's stage: the cards it shows, and for the vendor picture the other two computers and their crew. */
    async stage(stage: LaunchStage) {
      if (stage === "vendor") {
        for (const name of LAUNCH_COMPUTERS) {
          if (computers[name]) continue;
          const invitation = await core.dispatch("inf:devices:invite", [{ kind: "mac" }]);
          await ready();
          // A real computer's run of Infinitary, joined by the link and kept running, so the home has it in reach.
          const dataDir = scratchDir("infinitary-launch-computer-");
          const joined = await joinHome({
            text: invitation.link,
            platform: name === "Linux VPS" ? "linux" : "win32",
            dataDir,
            io: { say: () => {}, ask: async () => "yes" },
            device: { name, user: { name: "crew", uid: 502 } },
            timeoutMs: 10_000,
          });
          if (!joined.ok) throw new Error(joined.reason);
          const started = startHelper({ dataDir, say: () => {} });
          if (!started.ok) throw new Error(`${name} did not start: ${started.reason}`);
          helpers.push(started.run);
          const grant = joined.grant;
          computers[name] = grant.deviceId;
        }
        await heard(
          core,
          async () => {
            const reach = await core.dispatch("inf:computers:presence", []);
            return LAUNCH_COMPUTERS.every((name) =>
              reach.some((computer) => computer.name === name && computer.inReach),
            );
          },
          "The other computers never came in reach",
        );
        // A computer in reach raises its setup card, which comes back until it is set up or turned down, so each is
        // turned down with Not now.
        await heard(
          core,
          async () =>
            LAUNCH_COMPUTERS.every((name) =>
              cards.get(deviceSetupCardId(computers[name] as string)),
            ),
          "The other computers never raised their setup cards",
        );
        for (const name of LAUNCH_COMPUTERS) {
          const deferred = await core.dispatch("inf:cards:act", [
            deviceSetupCardId(computers[name] as string),
            DEVICE_SETUP_ACTIONS.notNow,
            "chrome",
          ]);
          if (deferred.refusal) throw new Error(deferred.refusal);
        }
        for (const crewmate of LAUNCH_CREW)
          if (crewmate.on)
            tasks.placement.setDevice(`launch-${crewmate.id}`, computers[crewmate.on] as string);
        // The phone shows the two newest rounds, and each Not now is one: two later messages keep them off the screen.
        for (const [id, text, reply] of [
          ["launch-ask-again", words.ask, words.reply],
          ["launch-move", words.moveAsk, words.moveReply],
        ] as const) {
          const ask = tasks.capture.openAsk({ id, text });
          tasks.capture.setAskReply(ask.id, { text: reply });
        }
      }
      await showOnly(
        stage === "deck"
          ? ["plan", "hero", "refund"]
          : stage === "rigor"
            ? ["rigor"]
            : stage === "automation"
              ? ["automation"]
              : [],
      );
      return { stage, ...shown(stage, words) };
    },
  };
}

/** A stage's card by its title, a line of its body, and for the returns the line over its map, as a store part waits for
 * each before it takes the picture. */
function shown(stage: LaunchStage, { plan, returns, sales }: LaunchWords) {
  if (stage === "deck") return { title: plan.title, body: plan.lead };
  if (stage === "rigor") return { title: returns.title, body: returns.whyText, foot: returns.map };
  if (stage === "automation") return { title: sales.title, body: sales.lead };
  return {};
}

/** Readies the test home for the launch pictures before its core starts, and gives back the stand-in provider's models
 * with the launch video's names added, so each crewmate's model reads as it does there. */
export function prepareLaunchHome(models: {
  providers: Record<string, { models: { id: string; name: string }[] }>;
}) {
  // The launch pictures' Linux VPS and Windows PC run on this Mac, so the home takes every computer that joins as
  // another one, as the launch video shows them; the core reads this once, as it starts.
  process.env.INFINITARY_JOINS_FROM_ANOTHER_MAC = "1";
  return withLaunchModels(models);
}

function withLaunchModels(models: {
  providers: Record<string, { models: { id: string; name: string }[] }>;
}) {
  const provider = models.providers[MOCK_PROVIDER_ID];
  if (!provider) throw new Error("The test home serves no stand-in provider");
  provider.models.push(...LAUNCH_MODELS.map((each) => ({ ...each, input: ["text"] })));
  return models;
}
