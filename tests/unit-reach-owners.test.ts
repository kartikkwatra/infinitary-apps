import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { selectProbes } from "../scripts/affected-probes.ts";
import { MAC_UNIT_FILES } from "../scripts/mac-unit-tests.ts";
import { ledgerFromReports } from "../scripts/read-ledger.ts";
import { unitFiles } from "../scripts/unit-files.ts";
import { directUnitReach } from "../scripts/unit-reach.ts";
import { selectLinuxReach } from "../scripts/unit-repeats.ts";

// docs/testing.md, "The split tasks": a split loses no test. Each case holds a file its tests reach
// only through a hub, a helper or a chain of imports, or one a split gave two tests, to the tests a
// change to it selects. tests/unit-reach.test.ts holds the selector's own rules and the audits' links.
const root = resolve(import.meta.dirname, "..");
describe("local direct unit reach", () => {
  // Empty for the reason docs/testing/import-only-pins.md gives.
  const noReads = ledgerFromReports([], undefined, () => true, unitFiles(root));

  // INF-22089 moved the backoff these tests import out of inboxStore.ts with no test lost: an
  // edit to the store, or to an owner only it imports, still selects them.
  it.each(["inboxStore.ts", "laneRefusals.ts"])(
    "selects the tests that read a lane's rows after a failed turn when %s changes",
    (file) => {
      const readers = [
        "src/core/orchestrator/crewTurns.ownTurnRetry.test.ts",
        "src/core/orchestrator/crewTurns.startShortage.test.ts",
        "src/core/orchestrator/firstmateAgent.commandWaits.test.ts",
      ];
      expect(directUnitReach([`src/core/storage/${file}`], readers, root, "", noReads)).toEqual(
        readers,
      );
      expect(directUnitReach(["src/shared/voice.ts"], readers, root, "", noReads)).toEqual([]);
    },
  );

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
        [...readers, "src/core/storage/cardStore.test.ts"],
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
        [...readers, "src/core/storage/cardStore.test.ts"],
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
      "src/core/orchestrator/cardActions.settle.test.ts",
      "src/core/orchestrator/cardActions.thread.test.ts",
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

  // INF-17854's approved part "batch tests at real size" runs when batch code changes.
  it("selects the scale check for a batch module it runs a third import away", () => {
    for (const owner of ["turns", "combine", "line", "practice"])
      expect(
        directUnitReach([`src/core/batches/${owner}.ts`], ["tests/scale-check.test.ts"], root),
      ).toEqual(["tests/scale-check.test.ts"]);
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

  // INF-17464 changed the refusal computerMoveSpent.test.ts compares whole, passed its branch
  // check without that test and failed it locally.
  it("selects the tests that read what a move offers or waits for when eligibility changes", () => {
    const readers = [
      "src/core/orchestrator/computerMoveSpent.test.ts",
      "src/core/orchestrator/taskMoves.hours.test.ts",
      "src/core/orchestrator/taskMoves.rehearsal.test.ts",
      "src/core/orchestrator/taskMoves.unfinished.test.ts",
      "src/core/placed/placedStuckStop.test.ts",
      "src/core/placed/placedWorkingCopies.moves.test.ts",
    ];
    const eligibility = "src/core/orchestrator/computerMoveEligibility.ts";
    expect(directUnitReach([eligibility], readers, root)).toEqual(readers);
    expect(selectLinuxReach([eligibility], root).run).toEqual(expect.arrayContaining(readers));
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // The Integrations settings split keeps the tab's existing readers selected for each owner.
  it("retains the Integrations settings readers when an extracted owner changes", () => {
    const read = directUnitReach(
      ["src/renderer/src/settings/IntegrationsTab.tsx"],
      unitFiles(root),
      root,
    ).filter((file) => file !== "tests/unit-reach-owners.test.ts");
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

  // Splitting crewTurns.ts loses no test: what the split owners import still selects the tests
  // that reached it through crewTurns.ts (INF-17533's goal, "with no test or behavior lost").
  it("keeps the crew turns' readers selected for what the owners split out of it import", () => {
    const sorting = [
      "src/core/orchestrator/crewSteer.test.ts",
      "src/core/orchestrator/crewTurns.failures.test.ts",
      "src/core/orchestrator/crewWatch.quiet.test.ts",
      "src/core/placed/placedReach.test.ts",
    ];
    const commits = [
      "src/core/orchestrator/crewSteer.test.ts",
      "src/core/orchestrator/crewToolHooks.test.ts",
      "src/core/orchestrator/crewTurns.failures.test.ts",
      "src/core/orchestrator/crewWatch.quiet.test.ts",
      "src/core/orchestrator/idleLadder.served.test.ts",
      "src/core/placed/placedReach.test.ts",
    ];
    for (const [imported, readers] of [
      ["src/core/orchestrator/crewSupervisorOptions.ts", sorting],
      ["src/core/orchestrator/reportSort.ts", sorting],
      ["src/core/workspace/git.ts", commits],
    ] as const) {
      expect(directUnitReach([imported], readers, root)).toEqual(readers);
      expect(selectLinuxReach([imported], root).run).toEqual(expect.arrayContaining([...readers]));
    }
    expect(directUnitReach(["src/shared/voice.ts"], commits, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the completion card's checks gate was one
  // method of CrewmateCards, a hub, so every test that reached the hub reaches the gate's file.
  it("selects the tests that reach CrewmateCards when the completion card's checks gate changes", () => {
    const owner = "src/core/orchestrator/crewmateCardChecks.ts";
    // crewmateCards.test.ts is linked to the hub by name (INF-14947), not through the gate's file.
    const hub = directUnitReach(
      ["src/core/orchestrator/crewmateCards.ts"],
      unitFiles(root),
      root,
    ).filter((file) => file !== "src/core/orchestrator/crewmateCards.test.ts");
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

  // docs/testing/mcp-sign-ins.md: the MCP binding's sign-ins are in an owner only the binding imports,
  // and a module that owner imports and the binding does not still selects the tests that build it.
  it("keeps the tests that build the MCP binding selected for what only its sign-ins import", () => {
    const readers = [
      "src/core/integrations/groupRules.test.ts",
      "src/core/integrations/providers/mcp/loopbackPolicy.test.ts",
      "src/core/integrations/providers/mcp/mcpIntegration.keys.test.ts",
      "src/core/integrations/providers/mcp/mcpIntegration.signIn.test.ts",
      "src/core/integrations/providers/mcp/mcpIntegration.test.ts",
      "src/core/integrations/providers/mcp/mcpMedia.test.ts",
      "src/core/integrations/providers/mcp/readResource.test.ts",
      "src/core/integrations/providers/mcp/serverPolicy.test.ts",
      "src/core/integrations/providers/mcp/slack.test.ts",
      "src/core/integrations/providers/mcp/slackEvents.test.ts",
      "src/core/integrations/providers/mcp/x.test.ts",
      "src/core/integrations/providers/mcp/xEvents.test.ts",
      "src/core/integrations/providers/signInEnded.test.ts",
    ];
    for (const owner of [
      "src/core/integrations/providers/mcp/ownApp.ts",
      "src/core/secrets/httpBroker.ts",
    ]) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    }
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // These tests build the integration service through the folder's index.ts, a middle module
  // over the two-hop importer cap, so only their link in scripts/unit-reach-links.ts selects them.
  it("keeps the integration service's own tests selected for an edit to the service", () => {
    const readers = [
      "src/core/integrations/providers/signInEnded.test.ts",
      "src/core/integrations/service.reader.test.ts",
      "src/core/integrations/service.test.ts",
    ];
    const service = "src/core/integrations/service.ts";
    expect(directUnitReach([service], readers, root)).toEqual(readers);
    expect(selectLinuxReach([service], root).run).toEqual(expect.arrayContaining(readers));
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing/workspace-watch.md: the panels service's workspace watch is in an owner only the service
  // imports, and a module that owner imports and the service does not still selects the tests that start it.
  it("keeps the tests that start the panels service selected for what only its workspace watch imports", () => {
    const readers = [
      "src/core/personal/panelRemoval.test.ts",
      "src/core/personal/personalExtensions.lostEvent.test.ts",
      "src/core/personal/personalExtensions.presses.test.ts",
      "src/core/personal/personalExtensions.projectPanels.test.ts",
      "src/core/personal/personalExtensions.startAsk.test.ts",
      "src/core/personal/personalExtensions.stop.bounded.test.ts",
      "src/core/personal/personalExtensions.test.ts",
      "src/core/personal/personalExtensions.twoBuilds.test.ts",
      "src/core/personal/personalExtensionsKeptFiles.test.ts",
      "src/core/session/refusalSites.test.ts",
    ];
    const owner = "src/core/folderWatch.ts";
    expect(directUnitReach([owner], readers, root)).toEqual(readers);
    expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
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

  // docs/testing.md, "The split tasks": the size warning's split of liveValidation.test.ts moved
  // its check approval cases into liveValidation.approvals.test.ts and the keyboard check both
  // build on into a test helper, and loses no test a change to the validation code ran in the one
  // file, the tool words its refusals name included.
  it("keeps both halves of the live validation test selected for the validation code they run", () => {
    const readers = [
      "src/core/tasks/liveValidation.approvals.test.ts",
      "src/core/tasks/liveValidation.test.ts",
    ];
    for (const owner of [
      "src/core/tasks/liveValidation.ts",
      "src/shared/liveValidation.ts",
      "src/core/axi/appToolWords.ts",
      "tests/helpers/keyboardCloseValidation.ts",
    ]) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    }
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "The size check's warning line": the split of chromeEngine.integration.test.ts
  // moved its cases on the person's own browser and on Chrome's starts and profiles into files of
  // their own, and the site they all open into a test helper. No run loses a case: each file is
  // still chosen for the code its cases run, and is in the Mac lane, the unit lane of the full
  // check whose computers have a Chrome with windows.
  it("keeps the three Chrome engine probes chosen for the code they run, and in the Mac lane", () => {
    const readers = [
      "src/main/host/chrome/chromeEngine.integration.test.ts",
      "src/main/host/chrome/chromeEngine.ownBrowser.integration.test.ts",
      "src/main/host/chrome/chromeEngine.profiles.integration.test.ts",
    ];
    for (const owner of [
      "src/main/host/chrome/chromePage.ts",
      "src/main/host/pageProtocol.ts",
      "src/core/browser/connectionGuard.ts",
      "src/core/browser/addresses.ts",
      "src/shared/envSettings.ts",
      "tests/helpers/chromeEngineSite.ts",
    ])
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
    for (const owner of [
      "src/main/host/chrome/chromeEngine.ts",
      "tests/helpers/chromeEngineSite.ts",
    ])
      expect([...selectProbes([owner]).keys()]).toEqual(expect.arrayContaining(readers));
    expect(MAC_UNIT_FILES).toEqual(expect.arrayContaining(readers));
  });

  // docs/testing.md, "The split tasks": the size warning's split of mergeReviews.test.ts moved its
  // contributor cases and its merges past the branch rules into files of their own, and loses no
  // test a change to the merge review code they all run ran in the one file.
  it("keeps every part of the merge review test selected for the code they run", () => {
    const readers = [
      "src/core/orchestrator/mergeReviews.contributor.test.ts",
      "src/core/orchestrator/mergeReviews.skipRules.test.ts",
      "src/core/orchestrator/mergeReviews.test.ts",
    ];
    for (const owner of [
      "src/core/orchestrator/mergeReviews.ts",
      "src/core/orchestrator/changeMerge.ts",
      "src/core/forge/sendMerge.ts",
      "src/shared/batches.ts",
      "tests/helpers/mergeReviewsHarness.ts",
    ]) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    }
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "The split tasks": the size warning's split of placedCallbacks.test.ts moved its
  // kept answers' cases into a file of their own, and loses no test a change to the code both run
  // ran in the one file.
  it("keeps both files of the placed callbacks' tests selected for the code they run", () => {
    const readers = [
      "src/core/placed/placedCallbacks.keptAnswers.test.ts",
      "src/core/placed/placedCallbacks.test.ts",
    ];
    for (const owner of [
      "src/core/connection/connection.ts",
      "src/core/orchestrator/crewSessions.ts",
      "src/core/placed/placedCopies.ts",
      "src/core/placed/placedSession.ts",
      "src/core/placed/placedSessions.ts",
      "src/core/placed/placedWork.ts",
      "src/core/storage/appendLog.ts",
      "src/core/tasks/taskService.ts",
      "tests/helpers/placedWorld.ts",
    ]) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    }
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "The split tasks": the size warning's split of placedRestartRecovery.test.ts
  // moved its cleanup cases into a file of their own, and both stay selected for the code both run.
  it("keeps both files of the restart recovery's tests selected for the code they run", () => {
    const readers = [
      "src/core/placed/placedOutside.reopen.test.ts",
      "src/core/placed/placedRestartRecovery.test.ts",
    ];
    for (const owner of [
      "src/core/orchestrator/modelReroutes.ts",
      "src/core/pi/modelRuntime.ts",
      "src/core/pi/storedKeyOnly.ts",
      "src/core/placed/placedLedger.ts",
      "src/core/placed/placedSession.ts",
      "src/core/placed/placedSessions.ts",
      "tests/helpers/piStubRuntime.ts",
      "tests/helpers/placedCodex.ts",
      "tests/helpers/placedWorld.ts",
    ]) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    }
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "The split tasks": the size warning's split of release-workflows-handoff.test.ts
  // moved the publication job's fetch-back into a file of its own, and both stay selected for what
  // both run.
  it("keeps both files of the release handoff's tests selected for the files they run", () => {
    const readers = [
      "tests/release-workflows-fetch-back.test.ts",
      "tests/release-workflows-handoff.test.ts",
    ];
    for (const owner of [
      ".github/workflows/release.yml",
      "packaging/linux/aur/PKGBUILD.in",
      "packaging/linux/nix/package.nix.in",
      "packaging/release-source.json",
      "scripts/linux-recipes.ts",
      "tests/helpers/publicationCheckout.ts",
      "tests/helpers/releaseWorkflows.ts",
    ]) {
      expect(directUnitReach([owner], readers, root)).toEqual(readers);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(readers));
    }
    expect(directUnitReach(["src/shared/voice.ts"], readers, root)).toEqual([]);
  });

  // docs/testing.md, "What a task branch requests": the release handoff and fetch-back tests run
  // the fetch-back and patience scripts from copies they place, never naming them in their text.
  it("selects the release handoff and fetch-back tests for the release scripts they run", () => {
    const fetchBack = "tests/release-workflows-fetch-back.test.ts";
    const handoff = "tests/release-workflows-handoff.test.ts";
    const readers = [fetchBack, handoff];
    const selections: Array<[string, string[]]> = [
      ["scripts/fetch-back-copies.sh", [fetchBack, handoff]],
      ["scripts/fetch-without-credential.sh", [fetchBack, handoff]],
      ["scripts/gh-patience.sh", [handoff]],
    ];
    for (const [owner, selected] of selections) {
      expect(directUnitReach([owner], readers, root)).toEqual(selected);
      expect(selectLinuxReach([owner], root).run).toEqual(expect.arrayContaining(selected));
    }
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
});
