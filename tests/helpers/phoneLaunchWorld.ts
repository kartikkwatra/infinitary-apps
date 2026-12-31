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
import { buildPanelLibrary } from "./phonePanels";
import { scratchDir } from "./scratchDirs";

/**
 * The App Store pictures' computer (docs/ios.md, "The pictures"): the launch video's made-up work, as the website's
 * launch recordings stage it, on the phone check's disposable test home. Everything here is invented: a launch with
 * eight crewmates, a game's weekend playtest, a seed shop's returns, a plant shop's Monday sales report and a running
 * club's panel. Nothing reaches a real project, account or sign-in.
 */

/** The computer the phone joins, named as the launch video names it. */
export const LAUNCH_HOME_NAME = "Mac mini";
/** The two other computers the vendor picture shows beside it. */
export const LAUNCH_COMPUTERS = ["Linux VPS", "Windows PC"] as const;

export const LAUNCH_ASK = "Continue the remaining work for our launch";
export const LAUNCH_REPLY = "Eight crewmates are on the launch.";
const MOVE_ASK = "Run the social posts on the Linux VPS and the demo on the Windows PC";
const MOVE_REPLY = "Five crewmates moved to your other computers.";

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
  id: string;
  title: string;
  model: LaunchModel;
  on?: (typeof LAUNCH_COMPUTERS)[number];
}[] = [
  { id: "landing", title: "Write the landing page copy", model: "claude-opus-5.5" },
  { id: "email", title: "Draft the launch email", model: "gpt-6.1-sol" },
  { id: "social", title: "Write three social posts", model: "grok-4.7", on: "Linux VPS" },
  { id: "press", title: "Draft the press release", model: "claude-sonnet-5.5", on: "Linux VPS" },
  { id: "demo", title: "Script the demo video", model: "gpt-6.1-terra", on: "Windows PC" },
  { id: "faq", title: "Write the launch FAQ", model: "claude-haiku-5.5" },
  { id: "listing", title: "Refresh the store listing", model: "gpt-6-luna", on: "Windows PC" },
  { id: "support", title: "Brief the support team", model: "grok-4.7", on: "Linux VPS" },
];

/** What each crewmate is doing now, the line its summary shows. */
const NOW: Record<string, string> = {
  social: "Writing the second post, about the crew working while you sleep.",
};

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

const step = (i: number, x: number, head: string, line: string) =>
  [
    `<circle cx="${x + 16}" cy="22" r="15" fill="var(--accent-dim)" stroke="var(--accent)"/>`,
    `<text x="${x + 16}" y="27" text-anchor="middle" font-size="14" fill="var(--accent)">${i}</text>`,
    `<text x="${x}" y="66" font-size="14" fill="var(--fg-1)">${head}</text>`,
    `<text x="${x}" y="88" fill="var(--fg-3)">${line}</text>`,
  ].join("");

/** The deck's three cards, the launch video's deck part: a choice, a plan and a yes or no. */
const DECK: { id: string; task: string; title: string; body: string; actions: EmittedAction[] }[] =
  [
    {
      id: "plan",
      task: "Plan a weekend playtest",
      title: "Plan: a weekend playtest of the demo",
      body: [
        "<p>Twenty players try the demo over one weekend; it takes three steps.</p>",
        '<figure aria-label="Three steps: invite twenty players, share the demo build, and read their notes on Monday.">',
        '<svg viewBox="0 0 750 100" width="100%" role="img">',
        '<path d="M48 22 H560" stroke="var(--line-2)" stroke-dasharray="4 5"/>',
        step(1, 0, "Invite 20 players", "From the mailing list"),
        step(2, 260, "Share the demo build", "With a short survey"),
        step(3, 520, "Read their notes", "On Monday morning"),
        "</svg></figure>",
        question("day", "Which day should it start?", [
          { value: "friday", label: "Friday evening" },
          { value: "saturday", label: "Saturday morning", recommended: true },
        ]),
      ].join(""),
      actions: [
        { id: "defer", label: "Save and defer" },
        { id: "approve-build", label: "Approve and build", default: true },
      ],
    },
    {
      id: "hero",
      task: "Prototype the hero",
      title: "Pick the hero for the demo",
      body: [
        "<p>I drew two heroes with their attacks; both play here at the game's speed.</p>",
        question("hero", "Which hero goes in the demo?", [
          { value: "knight", label: "Knight" },
          { value: "mage", label: "Mage", recommended: true },
        ]),
      ].join(""),
      actions: [
        { id: "not-now", label: "Not now", declines: true },
        { id: "use", label: "Use in the demo", default: true },
      ],
    },
    {
      id: "refund",
      task: "Check the refund on order 1042",
      title: "Refund $14 for order #1042?",
      body: "<p>The game crashed on launch for this buyer, and their crash report matches a known bug.</p>",
      actions: [
        { id: "no", label: "No", declines: true },
        { id: "yes", label: "Yes, refund", default: true },
      ],
    },
  ];

// The sales report, the launch video's automation part: Mossgate Plants' revenue, Monday to Sunday.
const BEFORE = [820, 910, 760, 1010, 1180, 1420, 880];
const LAST = [940, 1080, 900, 1190, 1420, 1690, 1020];
const sum = (a: number[]) => a.reduce((s, n) => s + n, 0);
const money = (n: number) => `$${n.toLocaleString("en-US")}`;
const pct = (a: number, b: number) => Math.round(((a - b) / b) * 100);

function salesChart(): string {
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
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
    .map(
      (d, i) =>
        `<text x="${x(i)}" y="${y0 + 20}" text-anchor="middle" font-family="var(--font-mono)" font-size="11" fill="var(--fg-3)">${d}</text>`,
    )
    .join("");
  const end = x(6);
  const lastEnd = y(last[6] ?? 0);
  const beforeEnd = y(before[6] ?? 0);
  return [
    `<figure aria-label="Revenue added up day by day: last week ${money(sum(LAST))}, the week before ${money(sum(BEFORE))}; last week stayed ahead every day.">`,
    '<svg viewBox="0 0 750 168" width="100%" role="img">',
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
    `<text x="${end + 32}" y="${lastEnd - 4}" fill="var(--fg-1)">Last week ${money(sum(LAST))}</text>`,
    `<text x="${end + 32}" y="${beforeEnd + 20}" fill="var(--fg-3)">Week before ${money(sum(BEFORE))}</text>`,
    "</svg></figure>",
  ].join("");
}

const up = (n: number) => `<span class="mm-up">▲ ${n}%</span>`;
const SALES_BODY = [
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
  `<div class="mm-head"><span class="mm-big">${money(sum(LAST))}</span><span class="mm-pill">▲ ${pct(sum(LAST), sum(BEFORE))}% on the week before</span></div>`,
  '<p class="mm-sub">Mossgate Plants revenue, Nov 9–15. Every day beat the same day the week before.</p>',
  salesChart(),
  '<div class="mm-tiles">',
  `<div class="mm-tile"><div class="mm-k">Orders</div><div class="mm-v">236 ${up(pct(236, 207))}</div></div>`,
  `<div class="mm-tile"><div class="mm-k">New customers</div><div class="mm-v">61 ${up(pct(61, 50))}</div></div>`,
  '<div class="mm-tile"><div class="mm-k">Best seller</div><div class="mm-v">Monstera <span class="mm-up">38 sold</span></div></div>',
  "</div>",
].join("");

/** The running club's panel, the launch video's panels part. */
const RUNS_PANEL = `import type { PanelProps } from "@infinitary/contracts";
import { MicroLabel, Row } from "@infinitary/ui";

const RUNS = [
  { title: "Easy · 4 mi", tone: "ok", trailing: "Mon 6 AM" },
  { title: "Intervals · 6 × 800 m", tone: "busy", trailing: "Wed 6 PM" },
  { title: "Long run · 12 mi", tone: "idle", trailing: "Sat 7 AM" },
] as const;

export default function Panel(_props: PanelProps) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "var(--text-sm)" }}>
          <span style={{ color: "var(--fg-2)" }}>Club miles</span>
          <span style={{ fontFamily: "var(--font-mono)", color: "var(--fg-1)" }}>86 / 120 mi</span>
        </div>
        <div style={{ height: 4, borderRadius: "var(--radius-s)", background: "var(--bg-3)" }}>
          <div style={{ width: "72%", height: "100%", borderRadius: "var(--radius-s)", background: "var(--accent)" }} />
        </div>
      </div>
      <MicroLabel count={RUNS.length}>This week</MicroLabel>
      {RUNS.map((run) => (
        <Row key={run.title} title={run.title} tone={run.tone} trailing={run.trailing} />
      ))}
    </div>
  );
}
`;
export const RUNS_PANEL_ID = "weekly-runs";
export const RUNS_PANEL_TITLE = "This week's runs";

const RETURNS_RISK = {
  declared: {
    blast: { level: "low" as const, why: "The order page and the order's own states" },
    behavior: { level: "medium" as const, why: "Adds a return a shopper chooses to start" },
    undo: { level: "medium" as const, why: "Orders saved as return asked need a step back" },
    evidence: { level: "low" as const, why: "One return recorded end to end in a test shop" },
    sensitivity: { level: "high" as const, why: "Sends refunds through the payment provider" },
    novelty: { level: "medium" as const, why: "New return form and refund code beside the order" },
    deps: { level: "low" as const, why: "No new packages" },
  },
};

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
    /** Everything but the other computers, before the phone joins, so its first read shows the launch. */
    async seed() {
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
      const ask = tasks.capture.openAsk({ id: "launch-ask", text: LAUNCH_ASK });
      tasks.capture.setAskReply(ask.id, { text: LAUNCH_REPLY });

      for (const crewmate of LAUNCH_CREW) {
        const id = `launch-${crewmate.id}`;
        seedTask(tasks, {
          id,
          title: crewmate.title,
          goal: `${crewmate.title} for our launch.`,
          status: "running",
          repoId: repos.launch,
          model: model(crewmate.model),
        });
        tasks.noteProgress(id, NOW[crewmate.id] ?? `${crewmate.title}.`);
      }

      // The deck: three crewmates of the game project, each waiting on its card.
      for (const each of DECK) {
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
        title: "Let shoppers return an order",
        status: "idle",
        repoId: repos.shop,
        model: model("claude-opus-5.5"),
      });
      const media = join(userData, "crewmates", returns, "cards");
      mkdirSync(media, { recursive: true });
      const before = `${returns}-${"d".repeat(32)}.png`;
      const after = `${returns}-${"e".repeat(32)}.png`;
      // The launch video's order page before and after the change, kept as pictures of the recording's own page.
      copyFileSync(join(FIXTURES, "order-before.png"), join(media, before));
      copyFileSync(join(FIXTURES, "order-after.png"), join(media, after));
      const map = readFileSync(join(FIXTURES, "map-data.json"), "utf8");
      card.rigor = cards.emitCrewmateCard(
        returns,
        {
          id: "returns-merge",
          title: "Shoppers can return an order within 30 days",
          body: [
            "<h3>Why</h3>",
            "<p>Shoppers who ordered the wrong seeds had to write in to send them back.</p>",
            "<h3>What changed</h3>",
            "<ul><li>A delivered order can be returned from its page for 30 days.</li><li>An order gains two states, return asked and refunded, and refunds itself when the parcel comes back.</li></ul>",
            "<h3>Before</h3>",
            "<p>An order page offered only Contact us.</p>",
            `<figure><img src="app-frame://images/${before}" alt="The order page before: a delivered order offers only Contact us."></figure>`,
            "<h3>After</h3>",
            "<p>A delivered order offers Return this order until 3 December.</p>",
            `<figure><img src="app-frame://images/${after}" alt="The order page after: a delivered order offers Return this order until 3 December."></figure>`,
            `<section><p>What this change moves on the map</p>${fillMapPart(MAP_PART, map)}</section>`,
          ].join(""),
          risk: RETURNS_RISK,
          actions: [
            { id: "discard", label: "Discard" },
            {
              id: "merge",
              label: "Merge",
              default: true,
              effect: { kind: "merge" as const, after: "close" as const },
            },
          ],
        },
        "Let shoppers return an order",
        modelName("claude-opus-5.5"),
      );
      cards.closeOut({ kind: "crewmate", taskId: returns }, "idle");

      // The Monday sales report, the launch video's automation part: a rule's crewmate brought it back.
      const report = "launch-sales";
      seedTask(tasks, {
        id: report,
        title: "Weekly sales report",
        status: "idle",
        repoId: repos.plants,
        model: model("claude-opus-5.5"),
      });
      card.automation = cards.emitCrewmateCard(
        report,
        { title: "Monday morning sales report", body: SALES_BODY, actions: [], answering: true },
        "Weekly sales report",
        modelName("claude-opus-5.5"),
      );
      cards.closeOut({ kind: "crewmate", taskId: report }, "idle");

      // The running club's panel, built as the computer builds a person's own panel.
      Object.assign(frameLib.pins, (await buildPanelLibrary(frameLib.dir)).pins);
      const panel = join(core.paths.personalWorkspaceDir, RUNS_PANEL_ID);
      mkdirSync(panel, { recursive: true });
      writeFileSync(join(panel, "panel.tsx"), RUNS_PANEL);
      writeFileSync(
        join(panel, "manifest.json"),
        `${JSON.stringify({ title: RUNS_PANEL_TITLE, size: "content" }, null, 2)}\n`,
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
      return {
        crew: LAUNCH_CREW.map((each) => each.title),
        deck: DECK.map((each) => each.title),
        panel: RUNS_PANEL_TITLE,
      };
    },
    /** The test home's control requests for the launch pictures, or undefined for any other request. */
    async command(name: string, body: () => Promise<string>) {
      if (name === "POST launch-world") return await this.seed();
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
          ["launch-ask-again", LAUNCH_ASK, LAUNCH_REPLY],
          ["launch-move", MOVE_ASK, MOVE_REPLY],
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
      return {
        stage,
        summary:
          stage === "vendor" ? { task: "launch-social", title: "Write three social posts" } : null,
      };
    },
  };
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
