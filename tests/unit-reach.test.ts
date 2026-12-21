import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CONTRACTS_PATH } from "../scripts/generate-personal-env.ts";
import { REACH_TIMINGS_FILE, SHARD_TIMINGS_FILE } from "../scripts/shard-balance.ts";
import { unitFiles } from "../scripts/unit-files.ts";
import { directUnitReach, TWO_HOP_IMPORTER_CAP } from "../scripts/unit-reach.ts";
import { PNPM_LOCKFILE } from "../scripts/unit-reach-links.ts";
import { selectLinuxReach } from "../scripts/unit-repeats.ts";

// INF-2394 measure 3: exercise the actual consumers that motivated local
// direct reach, without a synthetic graph or a transitive dependency sweep.
const root = resolve(import.meta.dirname, "..");
describe("local direct unit reach", () => {
  it("selects relative, aliased, and capped two-hop imports but not unrelated or hub two-hop readers", () => {
    const readers = [
      "tests/generate-self-source.test.ts",
      "tests/phone-order.test.ts",
      "tests/unit-repeats.test.ts",
    ];
    expect(directUnitReach(["src/shared/ipc.ts"], readers, root)).toEqual([
      "tests/generate-self-source.test.ts",
    ]);
    // The phone order test reads the contract's version from its own file, so an edit there selects it.
    expect(directUnitReach(["src/shared/protocolVersion.ts"], readers, root)).toEqual([
      "tests/phone-order.test.ts",
    ]);
    // INF-9437: unit-repeats.test imports unit-repeats (under TWO_HOP_IMPORTER_CAP test importers), which imports unit-reach.
    expect(
      directUnitReach(["scripts/unit-reach.ts"], ["tests/unit-repeats.test.ts"], root),
    ).toEqual(["tests/unit-repeats.test.ts"]);
    // A middle module with more than TWO_HOP_IMPORTER_CAP test importers (src/core/storage/db.ts)
    // does not select arbitrary two-hop importers that have no explicit contract row.
    expect(TWO_HOP_IMPORTER_CAP).toBe(25);
    expect(
      directUnitReach(
        ["src/core/storage/migrations.ts"],
        ["src/core/storage/cardStore.test.ts"],
        root,
      ),
    ).toEqual([]);
  });

  it("resolves the renderer UI alias for its direct panel consumers", () => {
    expect(
      directUnitReach(
        ["src/renderer/src/design/index.ts"],
        ["src/panels/now/boardMoves.test.ts"],
        root,
      ),
    ).toEqual(["src/panels/now/boardMoves.test.ts"]);
  });

  it("selects workflow readers by literal path, not just module imports", () => {
    const readers = [
      "tests/unit-repeats-workflow.test.ts",
      "tests/release-workflows-main-check.test.ts",
      "tests/phone-order.test.ts",
      "src/shared/actions.test.ts",
    ];
    // phone-order.test.ts reads every workflow's job names through
    // tests/helpers/ciJobNames.ts, a declared reader since INF-7820's audit.
    expect(directUnitReach([".github/workflows/ci.yml"], readers, root)).toEqual([
      "tests/phone-order.test.ts",
      "tests/release-workflows-main-check.test.ts",
      "tests/unit-repeats-workflow.test.ts",
    ]);
    expect(directUnitReach(["unrelated/ci.yml"], readers, root)).toEqual([]);
    expect(
      directUnitReach(
        [".github/workflows/main.yml"],
        ["tests/unit-repeats-workflow.test.ts"],
        root,
      ),
    ).toEqual([]);
  });

  it("selects joined paths and workflow template directory readers", () => {
    expect(
      directUnitReach(
        ["packaging/old-cask-switch.json"],
        ["tests/release-workflows-resolve.test.ts"],
        root,
      ),
    ).toEqual(["tests/release-workflows-resolve.test.ts"]);
    expect(
      directUnitReach(
        [".github/workflows/republish-casks.yml"],
        ["tests/release-workflows-pr-checks.test.ts"],
        root,
      ),
    ).toEqual(["tests/release-workflows-pr-checks.test.ts"]);
  });

  // INF-2426: b4c11e3fd and 61ba81374 edited the testing runbook's text and
  // broke the crewmate budget and the guidance contract on main, because the
  // runbook text is imported by piResources.ts, never by a test.
  // INF-1988 moves Testing to Markdown; Care remains a real imported JSON fixture.
  it("selects the tests that read a runbook's text through the module importing it", () => {
    const readers = [
      "tests/crewmate-fixed-context.test.ts",
      "src/core/pi/piResources.test.ts",
      // seat.ts imports piResources.ts: an importer of the importer stays out.
      "src/core/orchestrator/seat.test.ts",
    ];
    expect(directUnitReach(["resources/runbooks/care/default.json"], readers, root)).toEqual([
      "src/core/pi/piResources.test.ts",
      "tests/crewmate-fixed-context.test.ts",
    ]);
    expect(
      directUnitReach(
        ["resources/runbooks/naming/runbook.json"],
        ["tests/naming-replacement.test.ts", "src/core/workspace/naming.test.ts", ...readers],
        root,
      ),
    ).toEqual(["tests/naming-replacement.test.ts"]);
  });

  // INF-2925's audit, the captain's fix-1: "Widen the pull request's unit
  // selection one step for served text, so a runbook or generated-fallback
  // change runs the budget and prompt tests." PR 1166 changed exactly these
  // files; its pull request selected only tests/release-notes.test.ts, and
  // its 41 tokens over the crew budget first failed in the swept batch.
  it("selects the budget and prompt tests for a runbook and generated-fallback change", () => {
    const changed = [
      "docs/runbooks.md",
      "release-notes/changes/repairs-stop-on-evidence.json",
      "resources/runbooks/delivery/crew.md",
      "src/core/pi/piResources.test.ts",
      "src/core/runbooks/fallback.generated.ts",
      "src/core/runbooks/runbooks.test.ts",
    ];
    const readers = [
      "tests/crewmate-fixed-context.test.ts",
      "tests/firstmate-fixed-context.test.ts",
      "tests/served-boundary.test.ts",
      // seat.ts imports piResources.ts: an importer of the importer stays out.
      "src/core/orchestrator/seat.test.ts",
    ];
    expect(directUnitReach(changed, readers, root)).toEqual([
      "tests/crewmate-fixed-context.test.ts",
      "tests/firstmate-fixed-context.test.ts",
      "tests/served-boundary.test.ts",
    ]);
    // A runbook the app loads from its folder reaches the tests that name
    // the folder, never ones that only name the resources folder above it.
    expect(
      directUnitReach(
        ["resources/runbooks/care/guide.md"],
        [
          "src/core/runbooks/runbooks.test.ts",
          "tests/eval-host-runbooks.test.ts",
          "src/shared/resources.test.ts",
        ],
        root,
      ),
    ).toEqual(["src/core/runbooks/runbooks.test.ts", "tests/eval-host-runbooks.test.ts"]);
  });

  // INF-3262's accepted repair: these real indirect contracts failed late;
  // declare only their owners, without selecting arbitrary transitive readers.
  it("selects the six audited contracts only for their declared indirect owners", () => {
    const inventories = ["src/shared/actions.test.ts", "src/shared/ipc.test.ts"];
    const migrations = [
      "src/core/storage/decisionMigrations.test.ts",
      "src/core/storage/inboxMigrations.test.ts",
      "src/core/storage/retireKeepOpen.test.ts",
    ];
    const policy = ["src/core/orchestrator/settleService.boundary.test.ts"];
    const readers = [...inventories, ...migrations, ...policy];
    expect(directUnitReach(["src/shared/channels/settings.ts"], readers, root)).toEqual(
      inventories,
    );
    expect(directUnitReach(["src/core/storage/migrations.ts"], readers, root)).toEqual(migrations);
    // Other migration tests directly import taskService; this pins only the
    // formerly missed policy consumer, not the existing direct readers.
    expect(directUnitReach(["src/core/tasks/taskService.ts"], policy, root)).toEqual(policy);
    expect(directUnitReach(["src/renderer/src/design/index.ts"], readers, root)).toEqual([]);
    // The channel folder is an explicit owner, including a deleted definition.
    expect(directUnitReach(["src/shared/channels/removed.ts"], readers, root)).toEqual(inventories);
    expect(
      directUnitReach(["src/shared/channels/settings.ts", ...inventories], readers, root),
    ).toEqual([]);
  });

  // The page's panel places table copies each channel's reach out of the contract, so a reach
  // change in a channel file must run the test that holds the table to it.
  it("selects the panel places test for a channel definition", () => {
    const places = "src/shared/panelChangePlace.test.ts";
    expect(directUnitReach(["src/shared/channels/settings.ts"], [places], root)).toEqual([places]);
    expect(directUnitReach(["src/shared/panelChanges.ts"], [places], root)).toEqual([places]);
    expect(directUnitReach(["src/shared/composer.ts"], [places], root)).toEqual([]);
  });

  // The accepted daily velocity audit asks inventory tests to name their
  // covered files, beyond the six explicit contract edges already installed.
  it.each([
    "src/shared/decisions.ts",
    "src/shared/preferences.ts",
    "src/shared/quota.ts",
    "src/shared/sharing.ts",
    "src/shared/update.ts",
  ])("routes the action inventory to the PR check for its declared schema %s", (schema) => {
    const inventory = "src/shared/actions.test.ts";
    expect(directUnitReach([schema], [inventory], root)).toEqual([inventory]);
    expect(selectLinuxReach([schema], root).run).toContain(inventory);
    expect(directUnitReach([schema, inventory], [inventory], root)).toEqual([]);
  });

  // A contracts edit without `pnpm generate:personal-env` passed its pull
  // request check and failed the merge batch: the freshness test reads the
  // contracts only through the generator's path, so it declares that read.
  it("routes the personal contracts' freshness test to the PR check when the contracts change", () => {
    const freshness = "src/core/personal/infinitaryEnv.test.ts";
    const contracts = relative(root, CONTRACTS_PATH);
    expect(directUnitReach([contracts], [freshness], root)).toEqual([freshness]);
    expect(selectLinuxReach([contracts], root).run).toContain(freshness);
    expect(directUnitReach(["src/shared/voice.ts"], [freshness], root)).toEqual([]);
    expect(directUnitReach([contracts, freshness], [freshness], root)).toEqual([]);
  });

  // INF-3545, INF-3614 and INF-3678: four changes passed their pull request
  // checks and failed the merge batch on a test that pins their output through
  // another module. Each change's own product files, as its pull request had them.
  it("routes the pins of a changed output to the PR check", () => {
    const contract = "src/shared/publishedContract.test.ts";
    const feed = "src/core/orchestrator/crewFacts.test.ts";
    const wakes = [
      "src/core/orchestrator/wakes.words.batches.test.ts",
      "src/core/orchestrator/wakes.words.cards.test.ts",
      "src/core/orchestrator/wakes.words.corrections.test.ts",
      "src/core/orchestrator/wakes.words.crewmate.checks.test.ts",
      "src/core/orchestrator/wakes.words.crewmate.forge.test.ts",
      "src/core/orchestrator/wakes.words.crewmate.test.ts",
      "src/core/orchestrator/wakes.words.firstmate.captain.test.ts",
      "src/core/orchestrator/wakes.words.firstmate.idle.test.ts",
      "src/core/orchestrator/wakes.words.firstmate.notices.test.ts",
      "src/core/orchestrator/wakes.words.firstmate.outages.test.ts",
      "src/core/orchestrator/wakes.words.firstmate.reports.test.ts",
      "src/core/orchestrator/wakes.words.firstmate.starts.test.ts",
      "src/core/orchestrator/wakes.words.firstmate.test.ts",
      "src/core/orchestrator/wakes.words.firstmate.turns.test.ts",
    ];
    const pins = [contract, feed, ...wakes];
    // PR 1408 widened the devices requests and regenerated the contract.
    const devices = ["docs/contract.json", "src/shared/channels/devices.ts"];
    expect(directUnitReach(devices, pins, root)).toEqual([contract]);
    expect(selectLinuxReach(devices, root).run).toContain(contract);
    // PR 1427 renamed the Starting feed line.
    expect(directUnitReach(["src/core/orchestrator/starts.ts"], pins, root)).toEqual([feed]);
    expect(selectLinuxReach(["src/core/orchestrator/starts.ts"], root).run).toContain(feed);
    // PR 1452 added a sentence to the review findings wake, and PR 1444
    // reworded the queue update offer in the notice wakes; wakes.ts itself
    // and its other word modules reach the same pins.
    for (const words of [
      "src/core/orchestrator/reportWakes.ts",
      "src/core/orchestrator/noticeWakes.ts",
      "src/core/orchestrator/wakes.ts",
      "src/core/orchestrator/captainWakes.ts",
    ]) {
      expect(directUnitReach([words], pins, root)).toEqual(wakes);
      expect(selectLinuxReach([words], root).run).toEqual(expect.arrayContaining(wakes));
    }
    expect(directUnitReach(["src/core/orchestrator/mainCheckWake.ts"], pins, root)).toEqual([]);
    expect(directUnitReach(["src/shared/voice.ts"], pins, root)).toEqual([]);
    // An edited pin keeps its own three rounds.
    expect(directUnitReach(["src/core/orchestrator/starts.ts", feed], pins, root)).toEqual([]);
  });

  // INF-4500's weekly audit, addition 6, which the captain chose ("The alpha's
  // build-list test for script changes"): a change gave the message generator
  // a new shared error printer, which the desktop build reaches, without the
  // alpha's build list, and the alpha cut failed. Its scripts, as it had them.
  it("routes the alpha's build-list test to the PR check for a change under scripts/", () => {
    const buildList = "tests/release-workflows-alpha-cut.test.ts";
    const scripts = ["scripts/generate-messages.ts", "scripts/github-errors.ts"];
    expect(directUnitReach(scripts, [buildList], root)).toEqual([buildList]);
    expect(selectLinuxReach(scripts, root).run).toContain(buildList);
    expect(directUnitReach(["src/shared/voice.ts"], [buildList], root)).toEqual([]);
    // An edited build-list test keeps its own three rounds.
    expect(directUnitReach([...scripts, buildList], [buildList], root)).toEqual([]);
  });

  // Two changes passed their pull request checks and failed the merge batch on
  // a Claude test that reaches them only through another file. Each change's
  // product files, as its pull request had them when the batch ran.
  it("routes the Claude session contract and classifier tests to the PR check for their indirect owners", () => {
    const contracts = [
      "src/core/claude/claudeSession.contract.integration.test.ts",
      "src/core/claude/claudeSession.contract.test.ts",
    ];
    const classifier = "src/core/claude/claudeClassifierSession.integration.test.ts";
    const readers = [classifier, ...contracts];
    // PR 1524 stamped the seat's prompt per backend; the contract tests read
    // the stamp through tests/helpers/sessionContract.ts.
    const seat = ["src/core/orchestrator/seat.ts", "src/core/pi/piResources.ts"];
    // The classifier test imports both modules directly, so it runs too.
    for (const owner of seat) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(contracts));
    }
    // PR 1589 gave the provider catalog an import that plain Node could not load.
    // Both integration tests must run even when their middle modules outgrow the two-hop cap.
    expect(directUnitReach(["src/shared/providers.ts"], readers, root)).toEqual([
      classifier,
      "src/core/claude/claudeSession.contract.integration.test.ts",
    ]);
    expect(selectLinuxReach(["src/shared/providers.ts"], root).run).toContain(classifier);
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
    expect(directUnitReach(["src/core/orchestrator/seatDigest.ts"], contracts, root)).toEqual([]);
    // An edited reader keeps its own three rounds.
    expect(directUnitReach([...seat, ...contracts], contracts, root)).toEqual([]);
  });

  // INF-6259's weekly audit, the captain's pick "Twelve reach links": twelve
  // changes passed their branch checks and failed the merge batch on a test
  // that reaches the changed file only through a helper or an import chain.
  // Each case is one change's product file, as it had it, and the tests it
  // broke.
  it.each([
    [
      "src/core/forge/forge.ts",
      [
        "src/core/orchestrator/changeCutover.test.ts",
        "src/core/orchestrator/changePublication.stories.test.ts",
        "src/core/orchestrator/mergeReviews.test.ts",
      ],
    ],
    ["src/core/orchestrator/changePublication.ts", ["src/core/placed/placedWorkingCopies.test.ts"]],
    ["src/core/orchestrator/changeContext.ts", ["src/core/placed/placedWorkingCopies.test.ts"]],
    ["src/core/pi/taskTools.ts", ["tests/firstmate-fixed-context.test.ts"]],
    ["src/core/pi/forgeTools.ts", ["tests/crewmate-fixed-context.test.ts"]],
    ["src/core/tasks/workPresentation.ts", ["src/core/core.projects.test.ts"]],
    ["src/core/storage/cardStore.ts", ["src/core/storage/cardThreadMigrations.test.ts"]],
    ["src/core/storage/cardThreadRows.ts", ["src/core/storage/cardThreadMigrations.test.ts"]],
    ["src/core/placed/placedLedger.ts", ["src/core/placed/placedClaude.contract.test.ts"]],
    ["src/core/program/programRunner.ts", ["src/core/orchestrator/crewPrograms.test.ts"]],
    ["src/core/placed/placedCopies.ts", ["src/core/placed/placedCallbacks.test.ts"]],
    ["src/shared/holds.ts", ["src/core/orchestrator/wakes.words.crewmate.test.ts"]],
    ["src/core/forge/index.ts", ["tests/gitlabMergeReview.test.ts"]],
    ["src/core/placed/placedCopies.ts", ["src/core/placed/placedSignIns.test.ts"]],
    [
      "src/core/notifications.ts",
      ["src/core/core.projects.test.ts", "src/main/shell.beside.test.ts"],
    ],
  ])(
    "routes the readers a change to %s broke in the merge batch to the PR check",
    (owner, broke) => {
      expect(directUnitReach([owner], broke, root)).toEqual(broke);
      expect(directUnitReach(["src/shared/voice.ts"], broke, root)).toEqual([]);
      // An edited reader keeps its own three rounds.
      expect(directUnitReach([owner, ...broke], broke, root)).toEqual([]);
    },
  );

  // INF-7820's weekly audit, the captain's pick "Four reach rows": each case
  // is one late failure's changed file and the tests the merge batch failed
  // on, with the readers that hold the same assertion.
  const workflowReaders = [
    "tests/batch-pull.alpha.test.ts",
    "tests/batch-pull.confirm.test.ts",
    "tests/batch-pull.main.test.ts",
    "tests/batch-pull.test.ts",
    "tests/ci-job-names.test.ts",
    "tests/cut-stop.test.ts",
    "tests/installer-reuse.test.ts",
    "tests/journey-budget.test.ts",
    "tests/phone-order.test.ts",
    "tests/release-workflows-main-check.test.ts",
    "tests/release-workflows-verification.test.ts",
  ];
  const migrationReaders = [
    "src/core/storage/cardThreadMigrations.test.ts",
    "src/core/storage/settingsMigrations.test.ts",
  ];
  // The four tests the batch repair for the project filter change re-typed.
  const cardReplyReaders = [
    "src/core/orchestrator/cardActions.settle.test.ts",
    "src/core/orchestrator/cardAnnotations.test.ts",
    "src/core/orchestrator/idleLadder.test.ts",
    "src/core/orchestrator/starts.queued.test.ts",
  ];
  it.each([
    [".github/workflows/ci.yml", workflowReaders],
    [".github/workflows/release.yml", workflowReaders],
    ["src/core/storage/migrations.ts", migrationReaders],
    ["src/core/storage/queryIndexes.ts", migrationReaders],
    ["src/core/prompts/cardContract.ts", ["src/core/orchestrator/firstmateAgent.turns.test.ts"]],
    ["src/core/orchestrator/cardActions.ts", cardReplyReaders],
    ["src/core/orchestrator/crewSupervisorOptions.ts", cardReplyReaders],
    ["src/core/orchestrator/firstmateAgent.ts", cardReplyReaders],
    ["src/core/orchestrator/firstmateContext.ts", cardReplyReaders],
    ["src/core/orchestrator/projectFilter.ts", cardReplyReaders],
  ])("routes the readers a change to %s failed late to the PR check", (owner, broke) => {
    expect(directUnitReach([owner], broke, root)).toEqual(broke);
    expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(broke));
    expect(directUnitReach(["src/shared/voice.ts"], broke, root)).toEqual([]);
    // An edited reader keeps its own three rounds.
    expect(directUnitReach([owner, ...broke], broke, root)).toEqual([]);
  });

  // The workspace split keeps revision reads in reach through the service, home and helper.
  it("selects workspace review revision readers without selecting unrelated tests", () => {
    const readers = [
      "src/core/helper/workingCopies.test.ts",
      "src/core/orchestrator/reviews.version.test.ts",
      "src/core/workspace/workspaceService.test.ts",
    ];
    expect(
      directUnitReach(
        ["src/core/workspace/reviewRevision.ts"],
        [...readers, "src/core/workspace/worktreePool.test.ts"],
        root,
      ),
    ).toEqual(readers);
  });

  // The checkout split keeps real-Git refresh coverage even behind the workspace service hub.
  it("selects managed checkout refresh readers without selecting unrelated workspace tests", () => {
    const readers = [
      "src/core/orchestrator/inPlaceWork.folders.test.ts",
      "src/core/workspace/managedCheckoutRefresh.test.ts",
    ];
    expect(
      directUnitReach(
        ["src/core/workspace/managedCheckout.ts"],
        [...readers, "src/core/workspace/worktreePool.test.ts"],
        root,
      ),
    ).toEqual(readers);
  });

  // The card actions split keeps the automatic decisions that the crew harness drives in reach.
  it("selects the automatic decision tests for changes to their owner", () => {
    const readers = ["src/core/orchestrator/cardActions.automatic.test.ts"];
    expect(
      directUnitReach(["src/core/orchestrator/cardDecisionActions.ts"], readers, root),
    ).toEqual(readers);
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the owners the task service keeps behind its
  // own methods select the tests that drive them, which reach them only through that hub.
  it("keeps the task service's readers selected for the owners behind its methods", () => {
    const readers: Record<string, string[]> = {
      "src/core/tasks/recordCloses.ts": [
        "src/core/orchestrator/doneClose.test.ts",
        "src/core/orchestrator/taskDrop.test.ts",
        "src/core/tasks/recordConcerns.test.ts",
        "src/core/tasks/taskService.graph.test.ts",
        "src/core/tasks/taskService.stepDrop.test.ts",
        "src/core/tasks/taskService.test.ts",
      ],
      "src/core/tasks/crewFilings.ts": [
        "src/core/orchestrator/crewStarted.automation.test.ts",
        "src/core/tasks/taskProtocol.view.test.ts",
        "src/core/tasks/taskService.graph.test.ts",
        "src/core/tasks/taskService.test.ts",
      ],
      "src/core/tasks/taskCardClicks.ts": [
        "src/core/orchestrator/idleLadder.test.ts",
        "src/core/tasks/taskService.graph.test.ts",
      ],
    };
    for (const [owner, read] of Object.entries(readers)) {
      expect(directUnitReach([owner], read, root)).toEqual(read);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(read));
      expect(directUnitReach(["src/shared/voice.ts"], read, root)).toEqual([]);
    }
  });

  // docs/testing.md, "What a task branch requests" and "The split tasks": an owner split out of a
  // file selects every test an edit to that file selects, though only that file imports it.
  it.each([
    // It removes waits through `tasks.graph.unlink`, reaching the link writes only through the graph.
    [
      "src/core/tasks/taskGraph.ts",
      "src/core/tasks/taskLinkWrites.ts",
      "src/core/orchestrator/starts.queued.test.ts",
    ],
    // It drives a run's claims through `LoadLine.forTask`, reaching the claim owner only through the line.
    [
      "src/core/placed/loadLine.ts",
      "src/core/placed/loadClaims.ts",
      "src/core/placed/loadLineWsl.test.ts",
    ],
    // The supervisor split keeps the restart recovery test, which drives it through the placed home.
    [
      "src/core/orchestrator/crewSupervisor.ts",
      "src/core/orchestrator/crewSessionPlacement.ts",
      "src/core/placed/placedRestartRecovery.test.ts",
    ],
    // It pins the tests a change selects, which the split owners' rows help decide.
    [
      "scripts/unit-reach-links.ts",
      "scripts/unit-reach-split-links.ts",
      "tests/unit-repeats.test.ts",
    ],
  ])("keeps the readers of %s selected for %s split out of it", (original, owner, reader) => {
    const readers = directUnitReach([original], unitFiles(root), root);
    expect(readers).toContain(reader);
    expect(directUnitReach([owner], readers, root)).toEqual(readers);
    const { run, elsewhere } = selectLinuxReach([owner], root);
    expect([...run, ...elsewhere.map(({ file }) => file)]).toEqual(expect.arrayContaining(readers));
    expect(directUnitReach(["src/shared/voice.ts"], [reader], root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the owners split out of TaskDeliveries
  // keep the tests their code selected while it lived there, and select its after-merge tests.
  it("keeps the delivery records' readers selected for the owners split out of them", () => {
    const read = [
      "src/core/batches/line.test.ts",
      "src/core/core.capture.test.ts",
      "src/core/forge/providers/bitbucket/workflows.test.ts",
      "src/core/forge/providers/github/runChecks.test.ts",
      "src/core/forge/providers/github/runDiagnosis.test.ts",
      "src/core/orchestrator/changeCutover.test.ts",
      "src/core/orchestrator/changePresentations.files.test.ts",
      "src/core/orchestrator/changePresentations.part.test.ts",
      "src/core/orchestrator/changePresentations.sections.test.ts",
      "src/core/orchestrator/changePresentations.test.ts",
      "src/core/orchestrator/changePublication.test.ts",
      "src/core/orchestrator/firstmateAgent.turns.test.ts",
      "src/core/orchestrator/hostOps.test.ts",
      "src/core/orchestrator/ownBatchAfterMerge.test.ts",
      "src/core/orchestrator/reviewHandoff.test.ts",
      "src/core/orchestrator/runWatch.test.ts",
      "src/core/orchestrator/settleCardFacts.test.ts",
      "src/core/orchestrator/settleFeed.test.ts",
      "src/core/orchestrator/starts.classify.test.ts",
      "src/core/orchestrator/taskMoves.test.ts",
      "src/core/orchestrator/taskTitles.test.ts",
      "src/core/session/refusalSites.test.ts",
      "src/core/tasks/afterMergeSteps.test.ts",
      "tests/githubStub.test.ts",
      "tests/gitlabStub.test.ts",
      "tests/replay-captain-session.test.ts",
    ];
    for (const owner of ["src/core/tasks/afterMergeSteps.ts", "src/core/tasks/mergeClick.ts"]) {
      expect(directUnitReach([owner], read, root)).toEqual(read);
      const linux = selectLinuxReach([owner], root);
      expect([...linux.run, ...linux.elsewhere]).toEqual(expect.arrayContaining(read));
    }
    expect(directUnitReach(["src/shared/voice.ts"], read, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the owners split out of ChangePresentations
  // keep the tests their code selected while it lived there.
  it("keeps the saved story's readers selected for the owners split out of it", () => {
    const read = [
      "src/core/core.capture.test.ts",
      "src/core/orchestrator/changeCutover.test.ts",
      "src/core/orchestrator/changePresentations.contributor.test.ts",
      "src/core/orchestrator/changePresentations.deliveryMove.test.ts",
      "src/core/orchestrator/changePresentations.files.test.ts",
      "src/core/orchestrator/changePresentations.issue.test.ts",
      "src/core/orchestrator/changePresentations.part.test.ts",
      "src/core/orchestrator/changePresentations.sections.test.ts",
      "src/core/orchestrator/changePresentations.test.ts",
      "src/core/orchestrator/changePresentations.words.test.ts",
      "src/core/orchestrator/changePublication.test.ts",
      "src/core/orchestrator/changeRebuild.local.git.test.ts",
      "src/core/orchestrator/changeRebuild.test.ts",
      "src/core/orchestrator/ownBatchBranch.bounded.test.ts",
      "src/core/orchestrator/ownBatchChange.held.test.ts",
      "src/core/orchestrator/ownBatchChange.ownPull.test.ts",
      "src/core/orchestrator/ownBatchChange.test.ts",
      "src/core/orchestrator/ownBatches.test.ts",
      "src/core/orchestrator/ownBatchesWords.test.ts",
      "src/core/orchestrator/reviewHandoff.test.ts",
      "src/core/orchestrator/sinceSeen.test.ts",
      "src/core/orchestrator/stackApproval.test.ts",
      "src/core/orchestrator/taskOwnBranch.resolver.test.ts",
      "src/core/orchestrator/taskOwnBranch.test.ts",
      "src/core/orchestrator/workingBranchMerge.test.ts",
      "src/core/placed/placedAccounts.test.ts",
      "src/core/placed/placedCutOff.test.ts",
      "src/core/placed/placedRebuild.test.ts",
      "src/core/placed/placedRestartRecovery.test.ts",
      "src/core/placed/placedRunsOn.test.ts",
      "src/core/placed/placedSignIns.test.ts",
      "src/core/session/refusalSites.test.ts",
      "src/core/workspace/projectContributions.test.ts",
      "tests/affected-journeys.test.ts",
      "tests/githubStub.test.ts",
      "tests/gitlabStub.test.ts",
    ];
    for (const owner of ["storyAttachments", "storyHostWords", "storyRetainedMedia"]) {
      const path = `src/core/orchestrator/${owner}.ts`;
      expect(directUnitReach([path], read, root)).toEqual(read);
      const linux = selectLinuxReach([path], root);
      expect([...linux.run, ...linux.elsewhere]).toEqual(expect.arrayContaining(read));
    }
    expect(directUnitReach(["src/shared/voice.ts"], read, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the answers at /pair and /firstmate, split
  // out of the connection, select the tests that post to them through startConnection.
  it("keeps the connection's readers selected for the answers behind its listener", () => {
    const readers: Record<string, string[]> = {
      "src/core/connection/pairRequest.ts": [
        "src/core/connection/connection.test.ts",
        "src/core/connection/localDoor.test.ts",
        "src/core/tailscale/admissionEquivalence.test.ts",
        "src/main/shell.test.ts",
      ],
      "src/core/connection/homeApp.ts": [
        "src/core/devices/computerUpdate.test.ts",
        "src/core/devices/computerUpdateDownload.test.ts",
        "src/core/devices/computerUpdateLimit.test.ts",
        "src/core/devices/computerUpdateTrial.test.ts",
        "src/core/devices/joinCommand.test.ts",
        "src/core/devices/packageConnectionUpdate.test.ts",
        "src/core/devices/packageKeptCopy.test.ts",
        "src/core/tailscale/admissionEquivalence.test.ts",
      ],
    };
    for (const [owner, read] of Object.entries(readers)) {
      expect(directUnitReach([owner], read, root)).toEqual(read);
      // The update and join probes go to the probe step; the rest run in the PR check.
      const { run, elsewhere } = selectLinuxReach([owner], root);
      expect([...run, ...elsewhere.map(({ file }) => file)]).toEqual(expect.arrayContaining(read));
      expect(directUnitReach(["src/shared/voice.ts"], read, root)).toEqual([]);
    }
  });

  // docs/testing.md, "What a task branch requests": the answer to a device's request, split out
  // of the connection, selects the tests that ask the home something through startConnection.
  it("keeps the tests that ask the home over a connection selected for its request answer", () => {
    const readers = [
      "src/core/antigravity/antigravityPlaced.integration.test.ts",
      "src/core/connection/connection.pacing.test.ts",
      "src/core/connection/connection.reach.test.ts",
      "src/core/connection/connection.test.ts",
      "src/core/connection/connection.work.test.ts",
      "src/core/connection/localDoor.test.ts",
      "src/core/connection/windowAsks.test.ts",
      "src/core/core.connection.phonePush.test.ts",
      "src/core/core.connection.test.ts",
      "src/core/core.contract.test.ts",
      "src/core/core.feedback.test.ts",
      "src/core/devices/computerRestart.test.ts",
      "src/core/devices/computerUpdate.test.ts",
      "src/core/devices/computerUpdateDownload.test.ts",
      "src/core/devices/computerUpdateLimit.test.ts",
      "src/core/devices/computerUpdateTrial.test.ts",
      "src/core/devices/dialTarget.test.ts",
      "src/core/devices/homeLink.reach.test.ts",
      "src/core/devices/homeLink.test.ts",
      "src/core/devices/packageConnectionUpdate.test.ts",
      "src/core/devices/packageKeptCopy.test.ts",
      "src/core/devices/packageWorkerUpdate.test.ts",
      "src/core/devices/relay.test.ts",
      "src/core/devices/windowsWorkCopy.test.ts",
      "src/core/helper/helper.test.ts",
      "src/core/helper/helperSsh.test.ts",
      "src/core/helper/policyReport.test.ts",
      "src/core/helper/sessionHost.idleLetGo.test.ts",
      "src/core/helper/sessionHost.test.ts",
      "src/core/helper/sessionHostAppCommands.test.ts",
      "src/core/helper/sessionHostCardFiles.test.ts",
      "src/core/helper/sessionHostDeadlines.test.ts",
      "src/core/helper/sessionHostImages.test.ts",
      "src/core/helper/sessionHostJobs.test.ts",
      "src/core/helper/sessionHostPersonal.test.ts",
      "src/core/helper/sessionHostPolicy.test.ts",
      "src/core/helper/sessionHostRestarts.test.ts",
      "src/core/helper/sessionHostUpdateSave.test.ts",
      "src/core/helper/sessionHostWebSearch.test.ts",
      "src/core/helper/signIns.forges.test.ts",
      "src/core/helper/signIns.test.ts",
      "src/core/helper/stoppingLink.test.ts",
      "src/core/helper/workRecordHeld.test.ts",
      "src/core/placed/managedBrowserOpen.integration.test.ts",
      "src/core/placed/placedAccounts.test.ts",
      "src/core/placed/placedActionReview.integration.test.ts",
      "src/core/placed/placedClaude.contract.test.ts",
      "src/core/placed/placedClaudeCost.integration.test.ts",
      "src/core/placed/placedComputers.test.ts",
      "src/core/placed/placedCutOff.test.ts",
      "src/core/placed/placedLostStarts.test.ts",
      "src/core/placed/placedModelLabel.test.ts",
      "src/core/placed/placedPi.contract.test.ts",
      "src/core/placed/placedReach.test.ts",
      "src/core/placed/placedRestartRecovery.test.ts",
      "src/core/placed/placedRunsOn.test.ts",
      "src/core/placed/placedSignIns.test.ts",
      "src/core/placed/placedUpdateSave.test.ts",
      "src/main/shell.signIn.test.ts",
    ];
    const owner = "src/core/connection/deviceRequest.ts";
    expect(directUnitReach([owner], readers, root)).toEqual(readers);
    // Probes and Mac-listed readers run elsewhere; the rest run in the PR check.
    const { run, elsewhere } = selectLinuxReach([owner], root);
    expect([...run, ...elsewhere.map(({ file }) => file)]).toEqual(expect.arrayContaining(readers));
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the tests that drive an update over the
  // connection reach its owner only through tests/helpers/computerUpdateWorld.ts and Computers.
  it("keeps the update tests selected for the update over the connection's owner", () => {
    const readers = [
      "src/core/devices/computerUpdateLimit.test.ts",
      "src/core/devices/packageConnectionUpdate.test.ts",
      "src/core/devices/packageKeptCopy.test.ts",
      "src/core/devices/packageWorkerUpdate.test.ts",
    ];
    const owner = "src/core/devices/computerConnectionUpdates.ts";
    expect(directUnitReach([owner], readers, root)).toEqual(readers);
    // Two of them are probes, which main's full check runs rather than the PR check's reader step.
    const reach = selectLinuxReach([owner], root);
    expect([...reach.run, ...reach.elsewhere.map(({ file }) => file)]).toEqual(
      expect.arrayContaining(readers),
    );
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the pack tests drive the record copy's
  // owner through tests/helpers/homeMoveHarness.ts and OutgoingHomeMove, three hops away.
  it("keeps the pack tests selected for the record copy's owner", () => {
    const readers = ["src/core/homeMove/packs.test.ts"];
    const owner = "src/core/homeMove/outgoingRecord.ts";
    expect(directUnitReach([owner], readers, root)).toEqual(readers);
    expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the record owners device pairing keeps behind
  // its own methods select the tests that drive them. These are readers the Linux reach step runs;
  // Mac-listed and probe readers such as sshConnections.test.ts run elsewhere by design.
  it("keeps the device pairing's readers selected for the record owners behind its methods", () => {
    const readers: Record<string, string[]> = {
      "src/core/devices/pairingSshRecords.ts": [
        "src/core/devices/computerRestart.test.ts",
        "src/core/devices/pairing.test.ts",
        "src/core/devices/pairingRecords.test.ts",
        "src/core/helper/helperSsh.test.ts",
        "src/core/placed/placedUpdateSave.test.ts",
      ],
      "src/core/devices/pairingSystems.ts": [
        "src/core/devices/pairing.test.ts",
        "src/core/devices/pairingAndroid.test.ts",
        "src/core/devices/pairingRecords.test.ts",
      ],
      "src/core/devices/pairingFarewells.ts": [
        "src/core/devices/pairing.test.ts",
        "src/core/devices/pairingRecords.test.ts",
        "src/core/helper/helper.test.ts",
      ],
      "src/core/devices/pairingWayBack.ts": [
        "src/core/devices/homeLink.test.ts",
        "src/core/devices/pairingNames.test.ts",
        "src/core/homeMove/homeMove.test.ts",
      ],
    };
    for (const [owner, read] of Object.entries(readers)) {
      expect(directUnitReach([owner], read, root)).toEqual(read);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(read));
      expect(directUnitReach(["src/shared/voice.ts"], read, root)).toEqual([]);
    }
  });

  // docs/testing.md, "What a task branch requests": src/shared/devices.ts re-exports both owners
  // and is a hub over TWO_HOP_IMPORTER_CAP, so a test naming an export through it, one parsing
  // it as it runs and a browser test whose window parses it reach the owner only by its row.
  it.each([
    {
      owner: "src/shared/homeAddresses.ts",
      readers: [
        "src/core/connection/addressCompatibility.test.ts",
        "src/core/devices/pairingAdded.test.ts",
        "tests/browser/devices-tab-links.test.tsx",
      ],
    },
    {
      owner: "src/shared/thisMac.ts",
      readers: [
        "src/core/placed/placedComputers.test.ts",
        "src/core/standby/stepDown.test.ts",
        "tests/browser/card-overlay-arm.test.tsx",
      ],
    },
  ])("keeps the readers of $owner selected through devices.ts", ({ owner, readers }) => {
    expect(directUnitReach([owner], readers, root)).toEqual(readers);
    const reach = selectLinuxReach([owner], root);
    expect([...reach.run, ...reach.elsewhere.map(({ file }) => file)]).toEqual(
      expect.arrayContaining(readers),
    );
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": src/shared/cards.ts re-exports what a card's
  // footer click carries from its owner and is a hub over TWO_HOP_IMPORTER_CAP, so a test naming
  // an answer export through it, one parsing answers as it runs and a browser test whose window
  // reads them reach the owner only by its row.
  it("keeps the readers of a card's answers selected through cards.ts", () => {
    const readers = [
      "src/core/orchestrator/answeredQuestion.test.ts",
      "src/core/orchestrator/cardEmit.test.ts",
      "tests/browser/card-drafts.test.tsx",
    ];
    expect(directUnitReach(["src/shared/cardAnswers.ts"], readers, root)).toEqual(readers);
    const reach = selectLinuxReach(["src/shared/cardAnswers.ts"], root);
    expect([...reach.run, ...reach.elsewhere.map(({ file }) => file)]).toEqual(
      expect.arrayContaining(readers),
    );
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": CardStore is a hub over TWO_HOP_IMPORTER_CAP,
  // so its thread and evidence owners select the tests that drive their tables through it by their
  // rows.
  it.each([
    [
      "src/core/storage/cardThreadStore.ts",
      [
        "src/core/orchestrator/cardThreads.test.ts",
        "src/core/orchestrator/firstmateAgent.turns.test.ts",
        "src/core/storage/cardOriginalMessages.test.ts",
        "src/core/storage/cardStore.test.ts",
        "src/core/storage/cardThreadMigrations.test.ts",
      ],
    ],
    [
      "src/core/storage/cardEvidenceStore.ts",
      [
        "src/core/orchestrator/cardCaptainInput.test.ts",
        "src/core/orchestrator/cardEvidence.quiet.test.ts",
        "src/core/orchestrator/cardEvidence.test.ts",
        "src/core/storage/cardStore.test.ts",
      ],
    ],
  ])("keeps the readers of %s selected through cardStore.ts", (owner, readers) => {
    expect(directUnitReach([owner], readers, root)).toEqual(readers);
    const reach = selectLinuxReach([owner], root);
    expect([...reach.run, ...reach.elsewhere.map(({ file }) => file)]).toEqual(
      expect.arrayContaining(readers),
    );
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": most shell tests reach the shell's owners
  // only through tests/helpers/viewShell.ts or besideShell.ts and Shell, three hops away.
  it("keeps the shell tests selected for the shell's owners", () => {
    const readers = [
      "src/main/shell.beside.restart.test.ts",
      "src/main/shell.beside.test.ts",
      "src/main/shell.besideKick.test.ts",
      "src/main/shell.besideStartHere.test.ts",
      "src/main/shell.besideStarting.test.ts",
      "src/main/shell.signIn.test.ts",
      "src/main/shell.test.ts",
    ];
    for (const owner of [
      "src/main/shellHome.ts",
      "src/main/shellJoin.ts",
      "src/main/shellOptions.ts",
    ]) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      // The sign-in case is a probe, which main's full check runs rather than the PR check's reader step.
      const { run, elsewhere } = selectLinuxReach([owner], root);
      expect([...run, ...elsewhere.map(({ file }) => file)]).toEqual(
        expect.arrayContaining(readers),
      );
    }
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  it("keeps the task-move readers selected when eligibility moves to its owner", () => {
    const readers = [
      "src/core/orchestrator/taskMoves.computer.test.ts",
      "src/core/orchestrator/taskMoves.computerRecovery.test.ts",
      "src/core/orchestrator/taskMoves.computerUnavailable.test.ts",
      "src/core/orchestrator/taskMoves.test.ts",
    ];
    for (const owner of [
      "src/core/orchestrator/taskMoves.ts",
      "src/core/orchestrator/computerMoveEligibility.ts",
    ]) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    }
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the moves to another computer, split out of
  // TaskMoves, keep the tests an edit to their code selected while it lived in taskMoves.ts.
  it("keeps the task-move readers selected for the computer moves split out of TaskMoves", () => {
    const read = [
      "src/core/claude/claudeFirstmateSession.test.ts",
      "src/core/claude/claudeSession.integration.test.ts",
      "src/core/claude/claudeTimedWait.live.test.ts",
      "src/core/core.capture.test.ts",
      "src/core/orchestrator/cardActions.merge.test.ts",
      "src/core/orchestrator/crewAppCommands.test.ts",
      "src/core/orchestrator/crewCounts.reads.test.ts",
      "src/core/orchestrator/crewPrograms.test.ts",
      "src/core/orchestrator/crewSessions.appCommands.test.ts",
      "src/core/orchestrator/crewSessions.comingSoon.test.ts",
      "src/core/orchestrator/crewStarted.automation.test.ts",
      "src/core/orchestrator/crewTurns.contextSpent.test.ts",
      "src/core/orchestrator/crewTurns.crashHeld.test.ts",
      "src/core/orchestrator/crewTurns.localYesHold.bounded.test.ts",
      "src/core/orchestrator/crewTurns.whoseTurn.test.ts",
      "src/core/orchestrator/crewWatch.git.test.ts",
      "src/core/orchestrator/crewWatch.quiet.test.ts",
      "src/core/orchestrator/crewmateCards.reworkHold.test.ts",
      "src/core/orchestrator/externalMerge.test.ts",
      "src/core/orchestrator/firstmateAgent.lane.test.ts",
      "src/core/orchestrator/firstmateSpentAttempt.test.ts",
      "src/core/orchestrator/handedResult.test.ts",
      "src/core/orchestrator/holdRules.test.ts",
      "src/core/orchestrator/idleLadder.served.test.ts",
      "src/core/orchestrator/idleLadder.test.ts",
      "src/core/orchestrator/idleLadder.waits.test.ts",
      "src/core/orchestrator/intake.taskGraph.test.ts",
      "src/core/orchestrator/modelSwitch.test.ts",
      "src/core/orchestrator/repairConversations.test.ts",
      "src/core/orchestrator/reportIntake.answers.test.ts",
      "src/core/orchestrator/restingBuilder.lane.test.ts",
      "src/core/orchestrator/restingBuilder.test.ts",
      "src/core/orchestrator/reviewHandoff.test.ts",
      "src/core/orchestrator/reviews.crewStop.test.ts",
      "src/core/orchestrator/settleOwners.autonomy.test.ts",
      "src/core/orchestrator/spentStarts.rule.test.ts",
      "src/core/orchestrator/taskMoves.computer.test.ts",
      "src/core/orchestrator/taskMoves.computerCarryOn.test.ts",
      "src/core/orchestrator/taskMoves.computerMoveEnded.test.ts",
      "src/core/orchestrator/taskMoves.computerRecovery.test.ts",
      "src/core/orchestrator/taskMoves.computerUnavailable.test.ts",
      "src/core/orchestrator/taskMoves.test.ts",
      "src/core/orchestrator/taskPlacement.test.ts",
      "src/core/orchestrator/updateSaveLimit.test.ts",
      "src/core/orchestrator/useOnHold.approval.test.ts",
      "src/core/orchestrator/workPosture.test.ts",
      "src/core/pi/crewTools.test.ts",
      "src/core/placed/computerNotices.integration.test.ts",
      "src/core/placed/crewMemoryNotices.integration.test.ts",
      "src/core/placed/olderComputerWaits.test.ts",
      "src/core/placed/placedAccounts.test.ts",
      "src/core/placed/placedClaudeCost.integration.test.ts",
      "src/core/placed/placedCutOff.test.ts",
      "src/core/placed/placedReach.test.ts",
      "src/core/placed/placedUpdateSave.test.ts",
      "tests/replay-claude-session.test.ts",
      "tests/replay-synthetic-recordings.test.ts",
      "tests/scale-check.test.ts",
    ];
    const owner = "src/core/orchestrator/computerMoves.ts";
    expect(directUnitReach([owner], read, root)).toEqual(read);
    const { run, elsewhere } = selectLinuxReach([owner], root);
    expect([...run, ...elsewhere.map(({ file }) => file)]).toEqual(expect.arrayContaining(read));
    expect(directUnitReach(["src/shared/voice.ts"], read, root)).toEqual([]);
  });

  // The Integrations settings split keeps the tab's existing readers selected for each owner.
  it("retains the Integrations settings readers when an extracted owner changes", () => {
    const read = directUnitReach(
      ["src/renderer/src/settings/IntegrationsTab.tsx"],
      unitFiles(root),
      root,
    ).filter((file) => file !== "tests/unit-reach.test.ts");
    expect(read).toContain("src/renderer/src/settings/SettingsScreen.test.tsx");
    for (const owner of [
      "src/renderer/src/settings/IntegrationActions.tsx",
      "src/renderer/src/settings/IntegrationInbox.tsx",
      "src/renderer/src/settings/IntegrationKeys.tsx",
      "src/renderer/src/settings/IntegrationSignInAsides.tsx",
    ]) {
      expect(directUnitReach([owner], read, root), owner).toEqual(read);
      const { run, elsewhere } = selectLinuxReach([owner], root);
      expect([...run, ...elsewhere.map(({ file }) => file)], owner).toEqual(
        expect.arrayContaining(read),
      );
    }
  });

  // docs/testing.md, "What a task branch requests": an owner split out of services.ts selects every
  // test a change to services.ts selects, though only services.ts imports it.
  it("keeps the core-boot tests selected for the owners split out of services.ts", () => {
    // This file names every path below, which makes it a literal-path reader of each.
    const readers = directUnitReach(["src/core/services.ts"], unitFiles(root), root).filter(
      (file) => file !== "tests/unit-reach.test.ts",
    );
    expect(readers).toContain("src/core/core.boot.test.ts");
    const owners = [
      "src/core/accounts/homeAccountCards.ts",
      "src/core/accounts/homeAccountUpkeep.ts",
      "src/core/browser/homeBrowsers.ts",
      "src/core/computers/homeComputerPort.ts",
      "src/core/decisions/homeQuestions.ts",
      "src/core/observe/homeObserve.ts",
      "src/core/personal/homeLaunchWatch.ts",
      "src/core/placed/homeAutomaticPlacement.ts",
      "src/core/placed/homePlacedCrew.ts",
      "src/core/runbooks/homeRunbooks.ts",
      "src/core/secrets/homeSecrets.ts",
      "src/core/sharing/homeSharing.ts",
      "src/core/tailscale/homeTailscale.ts",
      "src/core/tasks/homeWorkPresentation.ts",
      "src/core/update/homeUpdateChecker.ts",
    ];
    for (const owner of owners) expect(directUnitReach([owner], readers, root)).toEqual(readers);
    const { run, elsewhere } = selectLinuxReach(owners, root);
    expect([...run, ...elsewhere.map(({ file }) => file)]).toEqual(expect.arrayContaining(readers));
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // The size-warning split must keep the composition root's existing tests in reach.
  it.each(["src/core/homeAccountStartup.ts", "src/core/homeProjectGit.ts"])(
    "keeps core-boot coverage when only %s changes",
    (owner) => {
      const root = process.cwd();
      const files = unitFiles(root);
      // This selector test names the paths directly, unlike the tests that drive boot.
      const readers = directUnitReach(["src/core/services.ts"], files, root).filter(
        (file) => file !== "tests/unit-reach.test.ts",
      );
      expect(readers).toContain("src/core/core.boot.test.ts");
      expect(directUnitReach([owner], files, root)).toEqual(expect.arrayContaining(readers));
      const { run, elsewhere } = selectLinuxReach([owner], root);
      expect([...run, ...elsewhere.map(({ file }) => file)]).toEqual(
        expect.arrayContaining(readers),
      );
    },
  );

  // docs/testing.md, "What a task branch requests": the work-mode update owner split out of
  // src/core/helper/run.ts keeps its update, restart and package tests selected through run.ts.
  it("keeps the work-mode update tests selected for runUpdates.ts", () => {
    const readers = [
      "src/core/devices/computerRestart.test.ts",
      "src/core/devices/computerUpdate.test.ts",
      "src/core/devices/computerUpdateDownload.test.ts",
      "src/core/devices/computerUpdateLimit.test.ts",
      "src/core/devices/computerUpdateTrial.test.ts",
      "src/core/devices/packageConnectionUpdate.test.ts",
      "src/core/devices/packageKeptCopy.test.ts",
      "src/core/devices/packageWorkerUpdate.test.ts",
    ];
    const owner = "src/core/helper/runUpdates.ts";
    expect(directUnitReach([owner], readers, root)).toEqual(readers);
    const { run, elsewhere } = selectLinuxReach([owner], root);
    expect([...run, ...elsewhere.map(({ file }) => file)]).toEqual(expect.arrayContaining(readers));
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the routing-again owner selects the tests that
  // route a task again off a model that left every level, which reach it only past the two-hop cap.
  it("selects the tests that route a task again when the routing-again owner changes", () => {
    const readers = [
      "src/core/orchestrator/crewSessions.leftModel.test.ts",
      "src/core/orchestrator/crewSessions.leftModelThere.test.ts",
      "src/core/orchestrator/crewSessions.useOnWait.test.ts",
      "src/core/placed/placedRestartRecovery.test.ts",
    ];
    const owner = "src/core/orchestrator/modelReroutes.ts";
    expect(directUnitReach([owner], readers, root)).toEqual(readers);
    expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the completion card's checks gate was one
  // method of CrewmateCards, a hub, so every test that reached the hub reaches the gate's file.
  it("selects the tests that reach CrewmateCards when the completion card's checks gate changes", () => {
    const owner = "src/core/orchestrator/crewmateCardChecks.ts";
    const hub = directUnitReach(["src/core/orchestrator/crewmateCards.ts"], unitFiles(root), root);
    const reach = directUnitReach([owner], unitFiles(root), root);
    const readers = [
      "src/core/orchestrator/cardActions.merge.test.ts",
      "src/core/orchestrator/externalMerge.test.ts",
      "src/core/orchestrator/holdRules.test.ts",
      "src/core/placed/placedAccounts.test.ts",
    ];
    expect(reach).toEqual(expect.arrayContaining(readers));
    expect(reach).toEqual(expect.arrayContaining(hub));
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // The split of mcpIntegration.test.ts keeps its key and sign-in cases
  // selected for every change that selected them in the one file: they reach
  // the binding through tests/helpers/mcpIntegrationHome.ts.
  it("keeps the MCP binding's key and sign-in readers selected for the binding and what it imports", () => {
    const readers = [
      "src/core/integrations/providers/mcp/mcpIntegration.keys.test.ts",
      "src/core/integrations/providers/mcp/mcpIntegration.signIn.test.ts",
    ];
    for (const owner of [
      "src/core/integrations/providers/mcp/mcpIntegration.ts",
      "src/core/integrations/providers/mcp/signIn.ts",
      "src/core/secrets/programBroker.ts",
    ]) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    }
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // The split of core.projects.test.ts keeps its project, panel and theme cases
  // selected for every action module that selected them in the one file: they
  // change settings through the started core's dispatcher, and only the
  // Intelligence catalog case, now in core.intelligence.test.ts, imports the
  // app action catalog itself.
  it("keeps the projects test selected for the action modules the app action catalog gathers", () => {
    const readers = ["src/core/core.projects.test.ts"];
    for (const owner of [
      "src/shared/panelActions.ts",
      "src/shared/themeActions.ts",
      "src/shared/appearanceActions.ts",
    ]) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    }
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the owners the protected Secrets owner keeps
  // behind its own methods select the tests that drive them, which reach them only through that hub.
  it("keeps the protected Secrets owner's readers selected for the owners behind its methods", () => {
    const readers: Record<string, string[]> = {
      "src/core/secrets/brokeredUses.ts": [
        "src/core/homeMove/secrets.test.ts",
        "src/core/integrations/providers/mcp/mcpIntegration.keys.test.ts",
        "src/core/integrations/providers/mcp/mcpIntegration.signIn.test.ts",
        "src/core/integrations/providers/mcp/ownApp.test.ts",
        "src/core/integrations/providers/signInEnded.test.ts",
        "src/core/integrations/savedOutsideData.test.ts",
        "src/core/secrets/brokered.test.ts",
        "src/core/secrets/legacyLinks.test.ts",
        "src/core/secrets/recoveryRestore.test.ts",
        "src/core/secrets/settings.fromAWindow.test.ts",
        "src/core/secrets/settings.test.ts",
        "src/core/secrets/startOver.test.ts",
        "src/core/standby/secrets.test.ts",
        "src/core/usageReport/usageConnection.integration.test.ts",
        "src/core/usageReport/usageConnection.test.ts",
        "src/main/view/macApprover.test.ts",
      ],
      "src/core/secrets/recoverySealing.ts": [
        "src/core/homeMove/secrets.test.ts",
        "src/core/secrets/legacyLinks.test.ts",
        "src/core/secrets/protected.test.ts",
        "src/core/secrets/recoveryOwner.test.ts",
        "src/core/secrets/recoveryRestore.test.ts",
        "src/core/secrets/settings.forTask.test.ts",
        "src/core/secrets/settings.test.ts",
        "src/core/standby/secrets.test.ts",
      ],
      "src/core/secrets/vault.ts": ["src/core/secrets/settings.test.ts"],
    };
    for (const [owner, read] of Object.entries(readers)) {
      expect(directUnitReach([owner], read, root)).toEqual(read);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(read));
      expect(directUnitReach(["src/shared/voice.ts"], read, root)).toEqual([]);
    }
  });

  it("does not broaden inventory coverage to unrelated files or the whole shared folder", () => {
    const inventory = "src/shared/actions.test.ts";
    expect(directUnitReach(["src/shared/voice.ts"], [inventory], root)).toEqual([]);
    expect(selectLinuxReach(["src/shared/voice.ts"], root).run).not.toContain(inventory);
  });

  // INF-9437's audit, the captain's pick "1. Four reach rows" (repo rule):
  // widen *Tools.ts to *Tool.ts (INF-8959), firstmateTools.ts -> firstmateAgent.actions.test.ts
  // (INF-9222), any edited test file -> tests/mac-unit-gates.test.ts (INF-8098), and any
  // src/core/ change -> src/core/core.capture.test.ts (INF-7327).
  it("routes INF-9437's four reach rows to the PR check", () => {
    expect(
      directUnitReach(
        ["src/core/pi/personalizeTool.ts"],
        ["tests/firstmate-fixed-context.test.ts", "tests/crewmate-fixed-context.test.ts"],
        root,
      ),
    ).toEqual(["tests/crewmate-fixed-context.test.ts", "tests/firstmate-fixed-context.test.ts"]);
    expect(
      directUnitReach(
        ["src/core/orchestrator/firstmateTools.ts"],
        ["src/core/orchestrator/firstmateAgent.actions.test.ts"],
        root,
      ),
    ).toEqual(["src/core/orchestrator/firstmateAgent.actions.test.ts"]);
    // Test-only edits still select mac-unit-gates.test.ts; editing mac-unit-gates itself keeps its three rounds.
    expect(
      directUnitReach(["tests/phone-order.test.ts"], ["tests/mac-unit-gates.test.ts"], root),
    ).toEqual(["tests/mac-unit-gates.test.ts"]);
    expect(
      directUnitReach(["tests/mac-unit-gates.test.ts"], ["tests/mac-unit-gates.test.ts"], root),
    ).toEqual([]);
    // Any non-test src/core/ edit selects core.capture.test.ts; non-core and core test-only edits do not.
    expect(directUnitReach(["src/core/paths.ts"], ["src/core/core.capture.test.ts"], root)).toEqual(
      ["src/core/core.capture.test.ts"],
    );
    expect(
      directUnitReach(["src/core/paths.test.ts"], ["src/core/core.capture.test.ts"], root),
    ).toEqual([]);
    expect(
      directUnitReach(["src/shared/voice.ts"], ["src/core/core.capture.test.ts"], root),
    ).toEqual([]);
  });

  // INF-9787's replay: a Tailscale change's branch check failed these two tests, which it reached
  // only through capped two-hop reach (coreServices.ts through a middle module with 7 test
  // importers, dispatcher.ts through one with 1), so the tuned cap must keep them.
  it("keeps the two-hop catches the replay saw under the tuned cap", () => {
    expect(
      directUnitReach(
        ["src/core/coreServices.ts"],
        ["tests/direction-lifecycle-eval.test.ts"],
        root,
      ),
    ).toEqual(["tests/direction-lifecycle-eval.test.ts"]);
    expect(
      directUnitReach(["src/core/dispatcher.ts"], ["tests/reader-offer-eval.test.ts"], root),
    ).toEqual(["tests/reader-offer-eval.test.ts"]);
  });

  // INF-10224's audit, the captain's pick "1. Six reach rows for tests that read files at run
  // time" (repo rule): each case is one late fault's changed files, as its change had them, and
  // the test the merge batch or the alpha failed on.
  it.each([
    // INF-9347 changed when an appearance save settles; merge batch #626 failed the save test.
    [["src/renderer/src/app/appearance.ts"], "src/renderer/src/app/appearance.test.ts"],
    // INF-9098 edited only the native modules test; batch #626 failed the statement census.
    [["tests/linux-native-modules.test.ts"], "tests/statement-check.test.ts"],
    // The batch repair's fix: vitest.config.ts runs the native modules test on its own.
    [["vitest.config.ts"], "tests/statement-check.test.ts"],
    // INF-9109 reworded the refusals; batch #626 failed the first mate capture test.
    [
      ["src/core/orchestrator/askAttribution.ts", "src/shared/refusalList.ts"],
      "src/core/orchestrator/firstmateAgent.capture.test.ts",
    ],
    [["src/core/pi/cardTool.ts"], "src/core/orchestrator/firstmateAgent.capture.test.ts"],
    // INF-9681 uploaded every download file at once; batch #658 failed the release handoff test.
    [
      ["scripts/publish-downloads.ts", "scripts/release-storage.mjs"],
      "tests/release-workflows-handoff.test.ts",
    ],
    // INF-8265 drew Live validation from section files the command process bundles; batch #338
    // failed the secret task folder test, which forks that bundle.
    [
      [
        "src/core/forge/recordSections.ts",
        "src/core/runbooks/cardSections.ts",
        "src/shared/cardSections.ts",
      ],
      "src/core/axi/secretTaskFolder.test.ts",
    ],
    // INF-9638's Tailscale helper failed alphas 136 and 137; the contract test that now holds
    // every Mac packaging job to build the helper reads these by folder listing and built path.
    [
      [
        ".github/workflows/release.yml",
        "electron-builder.yml",
        "scripts/build-tailscale.ts",
        "scripts/verify-app.sh",
      ],
      "tests/release-tailscale-contract.test.ts",
    ],
  ])("routes %j to the test it failed late on", (changed, broke) => {
    for (const file of changed) expect(directUnitReach([file], [broke], root)).toEqual([broke]);
    expect(selectLinuxReach(changed, root).run).toContain(broke);
    expect(directUnitReach(["src/renderer/src/design/index.ts"], [broke], root)).toEqual([]);
    // An edited reader keeps its own three rounds.
    expect(directUnitReach([...changed, broke], [broke], root)).toEqual([]);
  });

  // These paths are selector inputs, not files this test reads. Keeping the directory
  // separate avoids putting this whole suite in the reader round for each audit trigger.
  const inFolder = (folder: string, ...names: string[]) => names.map((name) => `${folder}/${name}`);

  // The Dec 14 audit (INF-13327) uses each missed source path on its own, so another
  // file in the original change cannot hide a missing link.
  it.each(
    [
      // INF-11291 and INF-12322 refreshed timings the repeats tests read at run time.
      {
        changed: [REACH_TIMINGS_FILE, SHARD_TIMINGS_FILE].map((file) => relative(root, file)),
        readers: ["tests/unit-repeats.test.ts"],
      },
      // INF-10458 and INF-11301 changed channels answered by first mate stand-ins.
      {
        changed: [
          ...inFolder("src/core/pi", "appTools.ts"),
          ...inFolder("src/shared", "crewActionsActions.ts"),
        ],
        readers: [
          "src/core/orchestrator/firstmateAgent.handoffs.test.ts",
          "src/core/orchestrator/firstmateAgent.addressWay.test.ts",
        ],
      },
      // INF-11372 split work channels across the work and tools modules.
      {
        changed: inFolder("src/shared", "work.ts", "workTools.ts"),
        readers: ["src/shared/actions.test.ts", "src/shared/ipc.test.ts"],
      },
      // INF-12238 and INF-10421 changed card thread behavior behind the card service harness.
      {
        changed: inFolder("src/core/orchestrator", "cardThreads.ts", "cardMutationText.ts"),
        readers: [
          "src/core/orchestrator/cardThreads.test.ts",
          "src/core/orchestrator/cardService.threads.test.ts",
        ],
      },
    ].flatMap(({ changed, readers }) => changed.map((path) => ({ path, readers }))),
  )("selects the Dec 14 audit readers for $path", ({ path, readers }) => {
    expect(directUnitReach([path], readers, root)).toEqual(readers.toSorted());
  });

  // The app-builder-lib dependency hunk from 31641ea79d (INF-12522) changed asar's API.
  // The semver-only hunk from 409bee92cf changes the same consumer, but not its asar resolution.
  it.each([
    ["asar", "-      '@electron/asar': 3.4.1\n+      '@electron/asar': 4.3.4\n", true],
    ["semver", "-      semver: 7.7.4\n+      semver: 7.8.6\n", false],
  ])(
    "selects the installed-update fixture only for the asar move, not every lockfile edit (%s)",
    (_name, patch, selected) => {
      const reader = "tests/installed-update-fixtures.test.ts";
      expect(directUnitReach([PNPM_LOCKFILE], [reader], root, patch)).toEqual(
        selected ? [reader] : [],
      );
    },
  );

  // A phone change that uses a phrase the other phone does not fails the phrase test, which lists
  // the apps' folders rather than naming their files: the Android change passed its branch check
  // and held merge batch #1832 (INF-14057), and the iPhone change's branch check passed while the
  // test failed on it (INF-14056). Each case is the files of that change that used those phrases.
  it.each([
    [
      [
        "android/app/src/main/kotlin/com/getinfinitary/app/CardMedia.kt",
        "android/app/src/main/kotlin/com/getinfinitary/app/PhonePhotos.kt",
      ],
    ],
    [
      [
        "ios/Infinitary/InfinitaryApp/CardMediaView.swift",
        "ios/Infinitary/InfinitaryApp/PhoneWaitingPhotos.swift",
      ],
    ],
  ])("routes the phone phrase test to the PR check for %j", (changed) => {
    const phrases = "tests/phone-phrase-parity.test.ts";
    for (const file of changed) expect(directUnitReach([file], [phrases], root)).toEqual([phrases]);
    expect(selectLinuxReach(changed, root).run).toContain(phrases);
    // An edited reader keeps its own three rounds.
    expect(directUnitReach([...changed, phrases], [phrases], root)).toEqual([]);
  });

  // INF-14558's audit: the tests that list a phone app's folder and read every file in it, found by
  // tracing each unit test's reads at run time. Each case is a real phone file and the walkers that
  // read it; an Android or iPhone unit test and a desktop file are read by none of them.
  it.each([
    ["ios/Infinitary/Info.plist", ["tests/phone-phrase-parity.test.ts"]],
    ["android/app/src/main/res/drawable/glance_dot.xml", ["tests/phone-phrase-parity.test.ts"]],
    [
      "ios/Infinitary/InfinitaryUITests/PhoneJourney+CardsCarried.swift",
      ["tests/phone-chooser.test.ts", "tests/phone-keyboard.test.ts"],
    ],
    [
      "android/app/src/androidTest/kotlin/com/getinfinitary/app/journeys/TalkComposeJourney.kt",
      ["tests/affected-android.test.ts"],
    ],
    ["android/app/src/test/kotlin/com/getinfinitary/app/MessageDraftTest.kt", []],
    ["ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/ApprovalTests.swift", []],
    ["src/renderer/src/design/index.ts", []],
  ])("selects the phone folder walkers that read %s", (changed, readers) => {
    const walkers = [
      "tests/affected-android.test.ts",
      "tests/phone-chooser.test.ts",
      "tests/phone-keyboard.test.ts",
      "tests/phone-phrase-parity.test.ts",
    ];
    expect(directUnitReach([changed], walkers, root)).toEqual(readers);
  });

  // INF-14573: five tests read a phone file only through a path constant, an imported constant
  // object's property, or a constant folder joined with a file name, so no literal in them names
  // the file and a change to that file alone reached no branch check. Each case is the files that
  // test read when INF-14558 traced every unit test's reads at run time, and a file beside them
  // it does not read.
  const constantReads: [string, string[], string][] = [
    [
      "tests/generate-messages.test.ts",
      ["ios/Infinitary/Info.plist"],
      "ios/Infinitary/NotificationsInfo.plist",
    ],
    [
      "tests/phone-fonts.test.ts",
      [
        "ios/Infinitary/InfinitaryApp/Fonts/Font-licenses.txt",
        "ios/Infinitary/InfinitaryApp/Fonts/JetBrainsMono.ttf",
        "ios/Infinitary/InfinitaryApp/Fonts/SpaceGrotesk.ttf",
      ],
      "ios/Infinitary/InfinitaryApp/Assets.xcassets/Contents.json",
    ],
    [
      "tests/phone-release.test.ts",
      [
        "ios/Infinitary/InfinitaryApp/Assets.xcassets/AppIcon.appiconset/AppIcon.png",
        "ios/Infinitary/InfinitaryApp/Assets.xcassets/AppIcon.appiconset/Contents.json",
      ],
      "ios/Infinitary/InfinitaryApp/Assets.xcassets/LaunchBackground.colorset/Contents.json",
    ],
    [
      "tests/phone-taps.test.ts",
      ["ios/Infinitary/InfinitaryUITests/PhoneKeys.swift"],
      "ios/Infinitary/InfinitaryUITests/PhoneAnimationWait.swift",
    ],
    [
      "src/core/phoneGlance.test.ts",
      [
        "ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/PhoneProjectFocus.generated.json",
        "ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/PhonePush.json",
      ],
      "ios/Infinitary/InfinitaryKit/Tests/InfinitaryKitTests/Fixtures/PhonePushLetters.json",
    ],
  ];
  it.each(constantReads)(
    "selects %s for the phone files it reads through a constant",
    (reader, reads, unread) => {
      for (const file of reads) expect(directUnitReach([file], [reader], root)).toEqual([reader]);
      expect(directUnitReach([unread], [reader], root)).toEqual([]);
    },
  );

  // INF-14573's replay over 400 changes on main: picking a test that joins a folder with a file name
  // only it knows for every file in that folder added 953 picks over 302 changes, through wide
  // folders whose few named files the test reads. The installer test copies the installer scripts
  // it names out of scripts/; a change to the phone work list there leaves it alone.
  it("leaves a reader of a wide folder unpicked for a file it does not name", () => {
    expect(
      directUnitReach(["scripts/phone-work.json"], ["tests/installer-packaging.test.ts"], root),
    ).toEqual([]);
  });

  it("routes the constant-path readers to the PR check for the phone files they read", () => {
    const reads = constantReads.flatMap(([, files]) => files);
    expect(selectLinuxReach(reads, root).run).toEqual(
      expect.arrayContaining(constantReads.map(([reader]) => reader)),
    );
  });

  it("leaves edited tests to their three rounds rather than adding a fourth", () => {
    const reader = "tests/phone-order.test.ts";
    expect(directUnitReach(["src/shared/ipc.ts", reader], [reader], root)).toEqual([]);
  });
});

describe("every Vitest file", () => {
  // A failed browser test leaves its picture in a git-ignored folder named
  // like its test file; tests/mac-unit-gates.test.ts reads every file listed
  // here, so listing that folder fails it with EISDIR.
  it("lists a failed browser test's screenshot folder as no test file", () => {
    const fixture = mkdtempSync(join(tmpdir(), "unit-files-"));
    try {
      const pictures = join(fixture, "tests/browser/__screenshots__/account-arrival.test.tsx");
      mkdirSync(join(fixture, "src"));
      mkdirSync(pictures, { recursive: true });
      writeFileSync(join(fixture, "tests/browser/account-arrival.test.tsx"), "");
      // Vitest names a failure picture by its test, each character but a letter or digit a dash, and a count.
      writeFileSync(
        join(
          pictures,
          "a-card-s-Sign-in-for-a-new-account-lands-on-the-Add-account-foot-and-starts-it-there-1.png",
        ),
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      );
      expect(unitFiles(fixture)).toEqual(["tests/browser/account-arrival.test.tsx"]);
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  });
});
