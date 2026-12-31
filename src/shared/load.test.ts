import { describe, expect, it } from "vitest";
import { HERE } from "./deviceNames.ts";
import { inLanguage } from "./i18n/current.ts";
import { type LoadRun, loadRunUnavailableWords, loadRunWords } from "./load.ts";

const GIB = 1024 ** 3;
const base = { id: "6f1c2b7e-1f0a-4c55-9d3e-2b8a4f6c9e10", taskId: "A" } as const;
const running: LoadRun = {
  ...base,
  demand: { cpu: 3, memoryBytes: 4 * GIB },
  state: "running",
  ahead: 0,
};
const inLine: LoadRun = {
  ...base,
  demand: { cpu: 1, memoryBytes: 1.5 * GIB },
  state: "waiting",
  ahead: 2,
  reason: "line",
  ageMs: 5 * 60_000,
};
const words = (tag: string) =>
  inLanguage(tag, () => [
    loadRunWords(running, "Mac mini"),
    loadRunWords(inLine, "Mac mini"),
    loadRunWords({ ...inLine, ahead: 0, reason: "pressure" }, "Mac mini"),
    loadRunWords({ ...inLine, ahead: 0, reason: "unavailable", ageMs: undefined }, "Mac mini"),
  ]);
const name = "\u2068Mac mini\u2069";

// Intent (INF-17794): the value under a task record's Run label "reads whole in the
// window's language from the catalog".
describe("a task record's Run value", () => {
  it("reads as before in English, with the computer's name isolated", () => {
    expect(words("en")).toEqual([
      `Running on ${name}\u20033 processors\u20034.00 GB declared`,
      `Waiting in line to run on ${name}\u2003waited 5 minutes\u20032 ahead\u20031 processor\u20031.50 GB declared`,
      `Waiting in line to run on ${name}\u2003waited 5 minutes\u2003memory pressure\u20031 processor\u20031.50 GB declared`,
      `Waiting in line to run on ${name}\u2003readings unavailable\u20031 processor\u20031.50 GB declared`,
    ]);
  });

  // INF-19640's approved plan: "The line's words say why the run goes ahead."
  it("says a run goes ahead for an approved change's rebuild in place of its task's priority", () => {
    const rebuild = (tag: string) =>
      inLanguage(tag, () => loadRunWords({ ...inLine, priority: 3, rebuild: true }, "Mac mini"));
    expect(rebuild("en")).toBe(
      `Waiting in line to run on ${name}\u2003goes ahead: rebuilds an approved change\u2003waited 5 minutes\u20032 ahead\u20031 processor\u20031.50 GB declared`,
    );
    expect(rebuild("de")).toContain("\u2003hat Vorrang: baut eine freigegebene Änderung neu\u2003");
  });

  it("reads whole in German, Russian and Arabic, with the language's decimals and plurals", () => {
    expect(words("de")).toEqual([
      `Läuft auf ${name}\u20033 Prozessoren\u20034,00 GB angegeben`,
      `Wartet in der Warteschlange für ${name}\u2003wartet seit 5 Minuten\u20032 davor\u20031 Prozessor\u20031,50 GB angegeben`,
      `Wartet in der Warteschlange für ${name}\u2003wartet seit 5 Minuten\u2003Arbeitsspeicher knapp\u20031 Prozessor\u20031,50 GB angegeben`,
      `Wartet in der Warteschlange für ${name}\u2003keine Messwerte verfügbar\u20031 Prozessor\u20031,50 GB angegeben`,
    ]);
    expect(words("ru")).toEqual([
      `Выполняется на компьютере ${name}\u20033 процессора\u2003заявлено 4,00 ГБ`,
      `В очереди на запуск на компьютере ${name}\u2003ожидание: 5 минут\u2003впереди: 2\u20031 процессор\u2003заявлено 1,50 ГБ`,
      `В очереди на запуск на компьютере ${name}\u2003ожидание: 5 минут\u2003нехватка памяти\u20031 процессор\u2003заявлено 1,50 ГБ`,
      `В очереди на запуск на компьютере ${name}\u2003показания недоступны\u20031 процессор\u2003заявлено 1,50 ГБ`,
    ]);
    const [arRunning, arInLine] = words("ar");
    expect(arRunning?.startsWith(`يعمل على ${name}\u2003`)).toBe(true);
    expect(arInLine?.startsWith(`بانتظار الدور للتشغيل على ${name}\u2003`)).toBe(true);
    expect(words("ar").join(" ")).not.toMatch(/[A-Za-z]{3,}(?![^\u2068]*\u2069)/);
  });

  it("words the home before its name is known as this computer in the language spoken", () => {
    const here = (tag: string) =>
      inLanguage(tag, () => [
        loadRunWords(running, HERE.this),
        loadRunWords({ ...running, processesLeft: 2 }, HERE.this),
        loadRunWords(inLine, HERE.this),
        loadRunUnavailableWords(HERE.this),
      ]);
    expect(here("en")).toEqual([
      "Running on this computer\u20033 processors\u20034.00 GB declared",
      "Program ended on this computer\u20032 processes left\u20033 processors\u20034.00 GB declared",
      "Waiting in line to run on this computer\u2003waited 5 minutes\u20032 ahead\u20031 processor\u20031.50 GB declared",
      "Run status unavailable on this computer",
    ]);
    expect(here("ru")).toEqual([
      "Выполняется на этом компьютере\u20033 процессора\u2003заявлено 4,00 ГБ",
      "Программа завершилась на этом компьютере\u2003осталось 2 процесса\u20033 процессора\u2003заявлено 4,00 ГБ",
      "В очереди на запуск на этом компьютере\u2003ожидание: 5 минут\u2003впереди: 2\u20031 процессор\u2003заявлено 1,50 ГБ",
      "Состояние запуска недоступно на этом компьютере",
    ]);
    expect(inLanguage("de", () => loadRunUnavailableWords("Mac mini"))).toBe(
      `Laufstatus auf ${name} nicht verfügbar`,
    );
  });
});
