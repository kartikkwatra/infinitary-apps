import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test } from "@playwright/test";
import { initOverflowDir, type MessageFile, withPastedFiles } from "../../src/core/overflow";
import { CardStore } from "../../src/core/storage/cardStore";
import { openDatabase } from "../../src/core/storage/db";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import { scratchDir } from "../helpers/scratchDirs";
import { crewLines, crewmateView } from "./crewmateTab";
import { launchApp } from "./launch";
import { atRest, resizeWindow } from "./layout";
import { heroShot, windowShot } from "./pictures";
import {
  expandDock,
  nowFrame,
  nowRow,
  openRecord,
  recordBarButton,
  recordCard,
  recordTab,
} from "./rails";
import { focusOn, pressKey, untilFocused } from "./windowKeys";

test("keyboard Start again carries the usable attachment, moves waits and leaves dropped work closed", async () => {
  // The stale-path request and contribution review preserve read-first instructions, precedence and saved replies.
  const userDataDir = scratchDir("infinitary-start-again-");
  // The app reads a kept text only from its own home's folder.
  initOverflowDir(join(userDataDir, "overflow"));
  const content =
    "Entry 42: Harbour chart\nKeep the western approach off the chart until it is surveyed.\n";
  const instruction =
    "Read the attached survey notes first. Use /Volumes/Survey archive/charts for the chart sources.";
  const fileName = "survey-notes.txt";
  const messageFiles: MessageFile[] = [];
  const survey = { name: fileName, text: content };
  const submitted = withPastedFiles(instruction, [survey, survey], messageFiles);
  const oldPaths = messageFiles.map(
    (file) => `/Volumes/Retired data/Infinitary/overflow/${basename(file.path)}`,
  );
  const [firstPath, secondPath] = oldPaths;
  if (!firstPath || !secondPath) throw new Error("Missing retained survey attachments");
  const unrelatedPaths = [
    `full text: ${secondPath} supplements/index.txt`,
    `full text: ${firstPath} (backup)`,
  ];
  const legacyPointers = [
    [
      firstPath,
      `[attached file: ${fileName}] — read entry 42 first. full text: ${firstPath} (item 42)`,
    ],
    [secondPath, `[attached file: ${basename(secondPath)}]\nfull text: ${secondPath} (item 42)`],
  ] as const;
  const userWords = `${messageFiles.reduce(
    (words, file, index) => words.replace(file.path, oldPaths[index] ?? file.path),
    submitted,
  )}\n${unrelatedPaths.join("\n")}\n${legacyPointers.map(([, words]) => words).join("\n\n")}`;
  const db = openDatabase(userDataDir);
  const tasks = new TaskService({ db, strict: true });
  const old = seedTask(tasks, {
    id: "dropped-chart",
    title: "Finish the harbour chart",
    status: "cancelled",
    shape: { kind: "research", kind_source: "firstmate:declared", deliverable: "answer" },
    intent: { goal: "The harbour chart is ready to share.", userWords },
  });
  tasks.capture.openAsk({ id: "harbour-survey", text: submitted, messageFiles });
  tasks.capture.attachAsk("harbour-survey", old.id, "tool:create_task");
  const cards = new CardStore(db);
  const replies = [
    { area: "west", title: "What can the chart show on the western approach?" },
    { area: "harbour", title: "What should the published harbour chart include?" },
  ].map(({ area, title }, index) => {
    const cardId = `card-${old.id}-${area}`;
    const caption = `Check the ${area} recommendation against the full survey notes.`;
    const files: MessageFile[] = [];
    const reply = withPastedFiles(caption, [survey], files);
    const kept = files[0];
    if (!kept) throw new Error(`Missing retained reply attachment for ${area}`);
    const obsoletePath = `/Volumes/Retired data/Infinitary/overflow/${basename(kept.path)}`;
    const text = reply.replace(kept.path, obsoletePath);
    cards.upsert({
      id: cardId,
      taskId: old.id,
      author: "crewmate",
      title,
      body: "<p>Use entry 42 to check the recommendation.</p>",
      meta: "crew",
      status: "ready",
      priority: 10,
      createdAt: Date.now() + index,
      actions: [{ id: "keep", label: "Keep as a reference", default: true }],
    });
    const line = cards.appendMessage({ cardId, who: "captain", text, captainText: caption, files });
    tasks.capture.openAsk({
      id: cardId,
      text,
      captainText: caption,
      messageFiles: files,
      typedUnder: { cardId, line: line.id },
    });
    tasks.capture.attachAsk(cardId, old.id, "tool:steer_crewmate");
    cards.resolve(cardId, "keep", undefined, { how: "chose", by: "captain" });
    return { cardId, caption, text, obsoletePath };
  });
  tasks.placement.markWorkspaceRemoved(old.id);
  const waiter = seedTask(tasks, {
    id: "share-chart",
    title: "Share the chart",
    status: "queued",
    startPolicy: "on-request",
  });
  tasks.graph.link(old.id, waiter.id, "blocks", "host");
  db.close();
  const app = await launchApp({ userDataDir, withMockProvider: true });
  try {
    const { page } = app;
    await expandDock(page, "now");
    await expect(nowFrame(page).locator('[data-now-group="backlog"]')).toBeVisible();
    const search = page
      .locator('[data-side-panel="now"]')
      .getByRole("button", { name: "Search tasks" });
    await pressKey(search, "Enter");
    await nowFrame(page).locator("[data-now-query]").fill(old.key);
    const row = nowRow(page, old.key);
    await focusOn(row);
    await untilFocused(row);
    await page.keyboard.press("Enter");
    await expect(recordCard(page)).toHaveAttribute("data-task-record", old.id);
    // Tab reaches the new control without needing focus inside its body frame.
    await focusOn(recordCard(page).getByRole("button", { name: "Hide", exact: true }));
    const next = recordBarButton(page, "next");
    for (let count = 0; count < 12; count++) {
      await page.keyboard.press("Tab");
      if (await next.evaluate((element) => element === document.activeElement)) break;
    }
    await expect(next).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(recordCard(page)).toHaveCount(0);
    const readOld = () => page.evaluate((id) => window.infinitary.tasks.detail(id), old.id);
    await expect.poll(async () => (await readOld()).replacedBy).toBeTruthy();
    const dropped = await readOld();
    expect(dropped.status).toBe("dropped");
    const board = await page.evaluate(() => window.infinitary.tasks.board());
    const freshId = board.links.find(
      (link) => link.fromId === old.id && link.type === "replaced-by",
    )?.toId;
    if (!freshId) throw new Error("No replacement task");
    const readTask = (id: string) =>
      page.evaluate((taskId) => window.infinitary.tasks.detail(taskId), id);
    const verifyAttachment = async (id: string, copiedReplies: typeof replies = []) => {
      const readBrief = async () =>
        (await readTask(id)).events.find((event) => event.kind === "briefed")?.text ?? "";
      await expect.poll(readBrief).toContain(`Attached file ${fileName}:`);
      const brief = await readBrief();
      await test
        .info()
        .attach(`replacement-brief-${id}`, { body: brief, contentType: "text/plain" });
      const prefix = `Attached file ${fileName}: `;
      const lines = brief.split("\n").filter((line) => line.startsWith(prefix));
      expect(lines).toHaveLength(1);
      const handedPath = lines[0]?.slice(prefix.length).split(" (the full copy")[0];
      if (!handedPath) throw new Error("Replacement brief did not name the delivered survey notes");
      expect(messageFiles.map((file) => file.path)).not.toContain(handedPath);
      const deliveredContent = readFileSync(handedPath, "utf8");
      expect(deliveredContent).toBe(content);
      expect(brief).toContain(instruction);
      expect
        .soft(brief.split("\n")[0])
        .toBe(
          "The user's words, with attachment locations updated - these outrank every elaboration below, including your own:",
        );
      for (const reply of copiedReplies) {
        expect
          .soft(brief)
          .toContain(`- captain: ${reply.text.replace(reply.obsoletePath, handedPath)}`);
        expect.soft(brief).not.toContain(reply.obsoletePath);
      }
      for (const unrelated of unrelatedPaths) expect(brief.split(unrelated)).toHaveLength(3);
      for (const obsoletePath of oldPaths)
        expect(brief).not.toContain(`full text: ${obsoletePath}]`);
      expect(brief.split(`full text: ${handedPath}]`)).toHaveLength(5 + copiedReplies.length);
      for (const [oldPath, words] of legacyPointers)
        expect(brief.split(words.replace(oldPath, handedPath))).toHaveLength(3);
      return { handedPath, deliveredContent };
    };
    await expect.poll(async () => (await readTask(freshId)).status).toBe("active");
    const fresh = await readTask(freshId);
    const evidenceDir = process.env.INFINITARY_START_AGAIN_EVIDENCE_DIR;
    const heroDir = process.env.INFINITARY_START_AGAIN_HERO_DIR;
    if (evidenceDir || heroDir) {
      await resizeWindow(app.app, page, { width: 1200, height: 850 });
      await nowFrame(page).locator("[data-now-query]").fill(fresh.key);
      await openRecord(page, fresh.key, fresh.id);
      await recordTab(page, "crewmate").click();
      const view = crewmateView(page, fresh.id);
      const briefRow = crewLines(view, "brief");
      await briefRow.locator("[data-crew-fold]").click();
      await atRest(briefRow);
      await briefRow.evaluate((row) => row.scrollIntoView({ block: "start" }));
      if (evidenceDir) await windowShot(page, join(evidenceDir, "replacement-brief.png"));
      if (heroDir) {
        await heroShot(app.app, page, {
          region: view.locator("[data-crew-log]"),
          anchors: [view.locator('[data-task-tab="crewmate"]')],
          name: "replacement-brief-attachment-paths",
          dir: heroDir,
        });
      }
    }
    const first = await verifyAttachment(freshId, replies);
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.goal).toBe(old.goal);
    const waiting = await page.evaluate((id) => window.infinitary.tasks.detail(id), waiter.id);
    expect(waiting.blockedBy).toContain(fresh.key);
    expect(waiting.blockedBy).not.toContain(old.key);
    expect(dropped.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor: "captain",
          data: expect.objectContaining({ via: "task-card", startAgain: fresh.key }),
        }),
      ]),
    );
    const before = dropped.events;
    const refused = await page.evaluate(
      (id) => window.infinitary.task.run(id, "start-again"),
      old.id,
    );
    expect(refused.ok).toBe(false);
    expect((await readOld()).events).toEqual(before);

    const stop = await page.evaluate((id) => window.infinitary.task.run(id, "stop-task"), freshId);
    expect(stop.ok).toBe(true);
    await expect.poll(async () => (await readTask(freshId)).status).toBe("dropped");
    const again = await page.evaluate(
      (id) => window.infinitary.task.run(id, "start-again"),
      freshId,
    );
    expect(again.ok).toBe(true);
    const secondId = async () => {
      const current = await page.evaluate(() => window.infinitary.tasks.board());
      return current.links.find((link) => link.fromId === freshId && link.type === "replaced-by")
        ?.toId;
    };
    await expect.poll(secondId).toBeTruthy();
    const latestId = await secondId();
    if (!latestId) throw new Error("No second replacement task");
    const second = await verifyAttachment(latestId);
    const latest = await readTask(latestId);
    expect(second.handedPath).not.toBe(first.handedPath);
    expect((await readTask(waiter.id)).blockedBy).toContain(latest.key);
    expect((await readTask(freshId)).status).toBe("dropped");
    for (const reply of replies) {
      const thread = await page.evaluate((id) => window.infinitary.cards.thread(id), reply.cardId);
      expect(thread.messages.filter((line) => line.who === "captain")).toEqual([
        expect.objectContaining({
          text: reply.text,
          words: reply.caption,
          files: [{ name: fileName, bytes: Buffer.byteLength(content) }],
        }),
      ]);
    }
    console.info(
      "Start again persisted result",
      JSON.stringify({
        predecessor: { key: dropped.key, status: dropped.status, replacedBy: dropped.replacedBy },
        replacement: { key: fresh.key, status: fresh.status, goal: fresh.goal },
        waiter: { key: waiting.key, blockedBy: waiting.blockedBy },
        attachments: [first, second].map(({ handedPath, deliveredContent }) => ({
          deliveredName: basename(handedPath),
          deliveredContent,
        })),
        repeatedReplacement: { key: latest.key, status: latest.status, goal: latest.goal },
        duplicateRefusal: refused,
        historyUnchangedAfterRefusal: true,
        savedRepliesUnchanged: replies.map(({ cardId, text }) => ({ cardId, text })),
      }),
    );
    await test.info().attach("replacement-and-wait", {
      body: JSON.stringify({ dropped, fresh, waiting, refused, latest }, null, 2),
      contentType: "application/json",
    });
  } finally {
    await app.close();
  }
});
