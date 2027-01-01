import { formatList } from "./i18n/format.ts";
import * as m from "./i18n/messages.generated.ts";

/**
 * The Allow box on each row of a Secrets card listing several uses, ticked as
 * the card comes (docs/secrets.md, "Uses that wait together"): one question per
 * row, named by its use's request, so a row that joins comes ticked. A ticked
 * box sends its one value; an unticked one sends none. An approving phone,
 * Mac or Windows PC window reads the same name to sign every ticked row at
 * once, or, from an older home, the oldest ticked row.
 */
export const SECRET_ROW_FIELD = "inf-secret-allow-";
export const SECRET_ROW_VALUE = "allow";
export function secretRowField(request: string): string {
  return `${SECRET_ROW_FIELD}${request}`;
}

/**
 * How a click read one row's box: `ticked` with its one value, `unticked`
 * with none, `unread` when the click carried no reading of it (a window that
 * draws no field), and `unreadable` for any other answer, which refuses the
 * whole click.
 */
export function secretRowReading(
  answers: readonly { name: string; values: readonly string[] }[] | undefined,
  request: string,
): "ticked" | "unticked" | "unread" | "unreadable" {
  const answer = answers?.find((one) => one.name === secretRowField(request));
  if (!answer) return "unread";
  if (answer.values.length === 0) return "unticked";
  return answer.values.length === 1 && answer.values[0] === SECRET_ROW_VALUE
    ? "ticked"
    : "unreadable";
}

/**
 * What keeps a click on a Secrets card's rows from running: the boxes read as
 * no answer they offer, or an allow (`arg`, its pass) with every row unticked;
 * undefined when the rows may run.
 */
export function secretRowsProblem(
  answers: readonly { name: string; values: readonly string[] }[] | undefined,
  arg: string | undefined,
): { unreadable: string[] } | "nothing-ticked" | undefined {
  const rows = (answers ?? []).filter((answer) => answer.name.startsWith(SECRET_ROW_FIELD));
  const unreadable = rows
    .filter(
      (answer) =>
        secretRowReading([answer], answer.name.slice(SECRET_ROW_FIELD.length)) === "unreadable",
    )
    .map((answer) => answer.name);
  if (unreadable.length > 0) return { unreadable };
  if (
    rows.length > 0 &&
    rows.every((answer) => answer.values.length === 0) &&
    arg?.startsWith("allow-")
  )
    return "nothing-ticked";
  return undefined;
}

/** The words of a Secrets card listing several uses (docs/secrets.md, "Uses that wait together"). */
export const SECRET_ROWS_WORDS = {
  title: (count: number) => m.secretsRowsTitle({ count }),
  get lead() {
    return m.secretsRowsLead();
  },
  get allow() {
    return m.secretsRowsAllow();
  },
  askedBy: (task: string) => m.secretsRowsAskedBy({ task }),
  on: (computer: string) => m.secretsRowsOn({ computer }),
  get joined() {
    return m.secretsRowsJoined();
  },
  /** The tally under the rows, which the frame stylesheet counts: "2 of 3 ticked". */
  get of() {
    return m.secretsRowsOf();
  },
  get ticked() {
    return m.secretsRowsTicked();
  },
  /** One line beside each button's name, saying what it does to the rows. */
  get deny() {
    return m.secretsRowsDeny();
  },
  get once() {
    return m.secretsRowsOnce();
  },
  get task() {
    return m.secretsRowsEachTask();
  },
  get project() {
    return m.secretsRowsEachProject();
  },
  get always() {
    return m.secretsRowsAlways();
  },
  get confirm() {
    return m.secretsRowsConfirm();
  },
  confirmElsewhere: (devices: readonly string[]) =>
    m.secretsRowsConfirmElsewhere({ devices: formatList(devices, "or") }),
  get noneTicked() {
    return m.secretsRowsNoneTicked();
  },
  /** The system's own confirmation, which names what one press allows. */
  confirmOnce: (count: number) => m.secretsRowsConfirmOnce({ count }),
  confirmTask: (count: number) => m.secretsRowsConfirmTask({ count }),
  confirmProject: (count: number) => m.secretsRowsConfirmProject({ count }),
  confirmAlways: (count: number) => m.secretsRowsConfirmAlways({ count }),
};
