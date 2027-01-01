/**
 * The note a task cut by a restart gets while it waits (`RestartWatch`):
 * read from a real task record, as Activity and the feed read it.
 */
import { inLanguage } from "@shared/i18n/current";
import { saidPart, wordSaid } from "@shared/i18n/said";
import { expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { seedTask } from "../tasks/seedTask";
import { savedSaid } from "../tasks/taskFeed";
import { TaskService } from "../tasks/taskService";
import { RestartWatch } from "./restartWatch";

it("saves a restart's On demand wait as a fact, and a reason given as words inside its own fact", () => {
  const tasks = new TaskService({ db: freshDatabase() });
  seedTask(tasks, { id: "meter", title: "Read the meter", status: "idle" });
  seedTask(tasks, { id: "gauge", title: "Read the gauge", status: "idle" });
  const watch = new RestartWatch({ tasks }, { now: () => 1_795_975_200_000 });
  watch.observe("meter");
  watch.observe("gauge");
  const premium = saidPart("placePremiumModelWait", { model: "openrouter/meter-1" });
  const english =
    "Waiting: openrouter/meter-1, the model named for this task, is now at On demand, and an on demand model was not asked for. Existing work stays where it started.";
  watch.recordRestartOutcome("meter", "waiting", english, premium);
  watch.recordRestartOutcome("gauge", "waiting", "its account is signed out");

  const meter = tasks.timeline("meter").findLast((event) => event.data?.restartOutcome);
  expect(meter?.text).toBe(`Has not carried on after the app reopened. ${english}`);
  expect(meter?.data?.said).toEqual({ m: "restartNotCarriedOn", a: { reason: premium } });
  const savedFact = savedSaid(meter?.data?.said);
  expect(inLanguage("de", () => savedFact && wordSaid(savedFact))).toBe(
    "Hat nach dem erneuten Öffnen der App nicht weitergemacht. Wartet: openrouter/meter-1, das für diese Aufgabe genannte Modell, liegt jetzt in der Stufe „Auf Abruf“, und ein Modell auf Abruf wurde nicht angefragt. Bestehende Arbeit bleibt, wo sie begonnen hat.",
  );
  const gauge = tasks.timeline("gauge").findLast((event) => event.data?.restartOutcome);
  expect(gauge?.text).toBe("Has not carried on after the app reopened: its account is signed out.");
  expect(gauge?.data?.said).toEqual({
    m: "restartWaiting",
    a: { reason: "its account is signed out" },
  });
  const gaugeFact = savedSaid(gauge?.data?.said);
  expect(inLanguage("de", () => gaugeFact && wordSaid(gaugeFact))).toBe(
    "Hat nach dem erneuten Öffnen der App nicht weitergemacht: its account is signed out.",
  );
});

it("saves each restart outcome as a fact whose English is the line it always wrote", () => {
  const tasks = new TaskService({ db: freshDatabase() });
  for (const id of ["resumed", "stopped", "waiting"])
    seedTask(tasks, { id, title: id, status: "idle" });
  const watch = new RestartWatch({ tasks }, { now: () => 1_795_975_200_000 });
  for (const id of ["resumed", "stopped", "waiting"]) watch.observe(id);
  watch.recordRestartOutcome("resumed", "resumed");
  watch.recordRestartOutcome("stopped", "stopped", saidPart("restartWhySubscriptionGone"));
  watch.recordRestartOutcome(
    "waiting",
    "waiting",
    saidPart("restartWhyUpdatingOn", { computer: "Studio" }),
  );

  const outcome = (id: string) =>
    tasks.timeline(id).findLast((event) => event.data?.restartOutcome);
  const read = (id: string, language: string) => {
    const fact = savedSaid(outcome(id)?.data?.said);
    return inLanguage(language, () => fact && wordSaid(fact));
  };
  expect(["resumed", "stopped", "waiting"].map((id) => outcome(id)?.text)).toEqual([
    "Carried on by itself after the app reopened.",
    "Stopped after the app reopened: it ran on a subscription Infinitary does not offer now.",
    "Has not carried on after the app reopened: Infinitary on Studio is being updated.",
  ]);
  expect(outcome("waiting")?.data?.restartOutcome).toMatchObject({
    reason: "Infinitary on Studio is being updated",
  });
  expect(["resumed", "stopped", "waiting"].map((id) => read(id, "de"))).toEqual([
    "Hat nach dem erneuten Öffnen der App von selbst weitergemacht.",
    "Nach dem erneuten Öffnen der App angehalten: sie lief mit einem Abo, das Infinitary derzeit nicht anbietet.",
    "Hat nach dem erneuten Öffnen der App nicht weitergemacht: Infinitary auf Studio wird gerade aktualisiert.",
  ]);
});
