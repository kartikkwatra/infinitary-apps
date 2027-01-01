import type { ChannelReply } from "../../src/core/axi/protocol";
import { renderWake } from "../../src/core/orchestrator/wakes";
import { backgroundJobReceipt } from "../../src/core/pi/bashWords";
import type { StubRequest } from "./anthropicDialect";
import { model } from "./placedWorld";

/**
 * A crewmate's commands in its shell on a computer that runs work, and what
 * each answered, read off the requests its model gets
 * (`tests/helpers/placedWorld.ts`).
 */

/** The model runs one command in its shell, in the foreground. */
export function shellCommand(command: string) {
  return { name: "bash", args: { command, description: "Reach the integrations" } };
}

/** What the shell answered the model's last command, as its next request carries it. */
export function shellAnswer(request: StubRequest | undefined): Answered {
  const content = request?.body.messages?.at(-1)?.content;
  const result = Array.isArray(content)
    ? (content as { type?: string; content?: unknown }[]).findLast(
        (block) => block.type === "tool_result",
      )?.content
    : undefined;
  return answerOf(textOf(result));
}

export type Answered = { exit: number; output: string };

/** A command's answer in the bash tool's words: `exit <code>`, then what it printed. */
function answerOf(text: string): Answered {
  const [first = "", ...rest] = text.split("\n");
  return { exit: Number(/^exit (\d+)$/.exec(first)?.[1] ?? Number.NaN), output: rest.join("\n") };
}

/** What the model's request told it last: the shell's answer to its command, or a wake's words. */
function lastHeard(request: StubRequest): string {
  const content = request.body.messages?.at(-1)?.content;
  if (!Array.isArray(content)) return textOf(content);
  return (content as { type?: string; text?: string; content?: unknown }[])
    .map((block) => (block.type === "tool_result" ? textOf(block.content) : (block.text ?? "")))
    .join("\n");
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return (content as { text?: string }[]).map((block) => block.text ?? "").join("");
}

/** Stands for the part of a composer's words a reader looks for around them. */
const HOLE = "\u0000";

/** The job a shell's answer is the receipt for, read in the bash tool's own words; none when it finished. */
function jobOf(heard: string): string | undefined {
  const [before = "", after = ""] = backgroundJobReceipt(HOLE).split(HOLE);
  const end = heard.startsWith(before) ? heard.indexOf(after, before.length) : -1;
  return end < 0 ? undefined : heard.slice(before.length, end);
}

/**
 * How job `job` ended, read from its exit wake in the renderer's own words
 * (`renderWake`): the exit it names and its output's tail; none while the
 * job still runs.
 */
function jobEnd(heard: string, job: string): Answered | undefined {
  const wake = (exitCode: number, tail?: string) =>
    renderWake({
      facts: {
        kind: "job-exit",
        to: "crewmate",
        jobId: job,
        command: HOLE,
        exitCode,
        durationMs: 0,
        ...(tail === undefined ? {} : { tail }),
      },
    });
  // The words before the command and between it and the exit, then those
  // between the run's time and the output's tail.
  const [opening = "", toExit = ""] = sharedStart(wake(0), wake(1)).split(HOLE);
  const [toTail = ""] = wake(0, HOLE)
    .slice(sharedStart(wake(0, HOLE), wake(0)).length)
    .split(HOLE);
  const at = heard.indexOf(opening);
  if (at < 0) return undefined;
  const exit = heard.indexOf(toExit, at + opening.length);
  const rest = exit < 0 ? "" : heard.slice(exit + toExit.length);
  const tail = rest.indexOf(toTail);
  return {
    exit: Number.parseInt(rest, 10),
    output: tail < 0 ? "" : rest.slice(tail + toTail.length),
  };
}

function sharedStart(a: string, b: string): string {
  let at = 0;
  while (at < a.length && a[at] === b[at]) at += 1;
  return a.slice(0, at);
}

/**
 * A task command's words for an answer kept past the shell's limit, which
 * its bare command reads: what any of its commands prints when its answer
 * is kept (`running`), or when it came while a kept one still runs (the
 * `busy` refusal), in the words of the renderer that prints them.
 */
export function keptBy(
  bare: string,
  render: (command: string, reply: ChannelReply<never>, help: string[]) => string,
): { bare: string; kept: (heard: string) => boolean } {
  // A command's name as its words print it, plain, so the printed form quotes nothing new.
  const any = "anycommand";
  let busy = "";
  try {
    render(any, { kind: "busy", command: any }, []);
  } catch (error) {
    busy = (error as Error).message;
  }
  if (!busy) throw new Error(`${bare} prints a busy reply rather than refusing it.`);
  // Its help differs by command: the one that reads the answer is not told never to run again.
  const [running = ""] = render(any, { kind: "running", command: any }, []).split("\nhelp");
  const shapes = [running, busy].map((words) => words.split(any).filter(Boolean));
  return {
    bare,
    kept: (heard) =>
      shapes.some((pieces) => {
        let at = 0;
        for (const piece of pieces) {
          at = heard.indexOf(piece, at);
          if (at < 0) return false;
          at += piece.length;
        }
        return true;
      }),
  };
}

/**
 * A crewmate on the computer that runs work runs each command from its
 * shell there, one after another, then ends its turn with `done`; what it
 * returns fills with how each command answered. A command whose answer is
 * kept past the shell's limit is collected as the product tells it to, by
 * the bare command, and a background job's receipt waits for the job's
 * end, which carries the command's exit and output. On a loaded computer
 * any command can outlast the shell's 3 s limit, so a case never depends
 * on that limit holding (INF-1534, INF-4283; the journeys' stand-ins do the
 * same, INF-1141).
 */
export function collectEach(
  commands: readonly string[],
  tool: { bare: string; kept: (heard: string) => boolean },
  done: string,
): Answered[] {
  const answers: Answered[] = [];
  let job: string | undefined;
  const run = (command: string) => ({ tools: [shellCommand(command)] });
  const waiting = { text: "Waiting for the answer." };
  model((request, index) => {
    if (index === 0) return run(commands[0] ?? tool.bare);
    if (answers.length === commands.length) return { text: done };
    const heard = lastHeard(request);
    let answer: Answered | undefined;
    if (job !== undefined) {
      answer = jobEnd(heard, job);
      if (!answer) return waiting;
      job = undefined;
    } else {
      job = jobOf(heard);
      if (job !== undefined) return waiting;
      answer = answerOf(heard);
    }
    if (tool.kept(answer.output)) return run(tool.bare);
    answers.push(answer);
    const next = commands[answers.length];
    return next ? run(next) : { text: done };
  });
  return answers;
}
