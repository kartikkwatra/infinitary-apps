import type { AllowYes, WithheldYes } from "@shared/allowMenu";
import { type Said, said } from "@shared/i18n/said";
import type { SecretUseAnswer } from "@shared/secrets";
import type { Offer } from "./offers";
import { SHORT_READ_SECONDS, SHORT_READ_USES } from "./readAccess";

const SHORT_READ_MINUTES = SHORT_READ_SECONDS / 60;

/** One answer a use card offers, before it has a pass. */
export type UseAnswer = {
  label: string;
  run: Offer["run"];
  kind: SecretUseAnswer;
  yes?: AllowYes;
};

/** What a use card's yeses cover, as its menu words them. */
type Covers = {
  /** Several uses wait on the card, each for its own task. */
  rows: boolean;
  /** One use names several secrets. */
  many: boolean;
  /** The computer that runs work the one program runs on. */
  computer?: string;
  /** The secrets the title names, which the phone apps repeat above their buttons otherwise. */
  named?: readonly string[];
  /** The project For this project would cover; on a card of several uses, absent. */
  project?: string;
  /** The yeses past one task the card would offer but for the administrator's policy. */
  off: { project: boolean; always: boolean };
};

/**
 * A use card's answers with what its menu says of each (docs/secrets.md, "The
 * Allow menu"). Allow for this task comes first, and so is the default,
 * wherever the card offers it: a task that needs a secret once usually needs
 * it again, and Only this time as the start made people answer the same card
 * over and over.
 */
export function secretYeses(answers: readonly UseAnswer[], covers: Covers): UseAnswer[] {
  const yeses = answers.map((answer) => {
    const yes = yesOf(answer.kind, covers);
    return yes ? { ...answer, yes } : answer;
  });
  const start =
    yeses.find(({ kind }) => kind === "allow-task") ?? yeses.find(({ kind }) => kind !== "deny");
  if (!start?.yes) return yeses;
  const why = said("allowOffPolicy");
  const without: WithheldYes[] =
    yeses.filter(({ yes }) => yes).length > 1
      ? [
          ...(covers.off.project
            ? [{ kind: "project" as const, row: projectRow(covers.rows), why }]
            : []),
          ...(covers.off.always
            ? [{ kind: "always" as const, row: said("allowRowAlways"), why }]
            : []),
        ]
      : [];
  const drawn: UseAnswer = {
    ...start,
    yes: {
      ...start.yes,
      ...(covers.named ? { named: [...covers.named] } : {}),
      ...(without.length ? { without } : {}),
    },
  };
  return [drawn, ...yeses.filter((answer) => answer !== start)];
}

function yesOf(kind: SecretUseAnswer, covers: Covers): AllowYes | undefined {
  const { rows, many, computer } = covers;
  switch (kind) {
    case "allow-once":
      return {
        kind: "once",
        row: said("secretsAllowOnce"),
        detail: rows ? said("secretsRowsOnce") : said("secretsApprovalOnce"),
        button: said("allowButtonOnce"),
        reach: [rows ? said("allowReachTickedRuns") : said("allowReachRun")],
      };
    case "allow-short":
      return {
        kind: "short",
        row: said("allowRowShort", { minutes: SHORT_READ_MINUTES }),
        detail: said("allowDetailShort", { uses: SHORT_READ_USES }),
        button: said("secretsAllowShort", { minutes: SHORT_READ_MINUTES }),
        reach: [
          said("allowReachShort", {
            minutes: String(SHORT_READ_MINUTES),
            uses: SHORT_READ_USES,
          }),
        ],
      };
    case "allow-task":
      return rows
        ? {
            kind: "task",
            row: said("allowRowEachTask"),
            detail: said("secretsRowsEachTask"),
            button: said("secretsAllowEachTask"),
            reach: [said("allowReachEachTask")],
          }
        : {
            kind: "task",
            row: said("allowRowTask"),
            detail: taskDetail(many, computer),
            button: said("secretsAllowTask"),
            reach: [
              computer
                ? said("allowReachTaskProgramsOn", { computer })
                : said("allowReachTaskPrograms"),
            ],
          };
    case "allow-project":
      return {
        kind: "project",
        row: projectRow(rows),
        detail: covers.project
          ? said("allowDetailProject", { project: covers.project })
          : said("secretsRowsEachProject"),
        button: said(rows ? "secretsAllowEachProject" : "secretsAllowProject"),
        reach: [
          covers.project
            ? said("allowReachProjectSecret", { project: covers.project })
            : said("allowReachEachProject"),
        ],
      };
    case "allow-always":
      return {
        kind: "always",
        row: said("allowRowAlways"),
        detail: rows ? said("secretsRowsAlways") : said("secretsApprovalAlways"),
        button: said("secretsAllowAlways"),
        reach: [said("allowReachAlwaysSecret"), said("secretsApprovalAlwaysCap")],
      };
    default:
      return undefined;
  }
}

function projectRow(rows: boolean): Said {
  return said(rows ? "allowRowEachProject" : "allowRowProject");
}

function taskDetail(many: boolean, computer?: string): Said {
  if (computer)
    return many
      ? said("secretsApprovalTaskManyOn", { computer })
      : said("secretsApprovalTaskOneOn", { computer });
  return many ? said("secretsApprovalTaskMany") : said("secretsApprovalTaskOne");
}
