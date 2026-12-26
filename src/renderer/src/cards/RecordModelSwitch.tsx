import * as m from "@shared/i18n/messages.generated";
import type { EffortSwitchView, ModelSwitchView } from "@shared/modelSwitch";
import { reasoningWord } from "@shared/reasoning";
import { useEffect, useState } from "react";
import { Button } from "../design";

type Answer = Promise<{ ok: boolean; text?: string }>;

/**
 * A started task's switch to another model on its record (docs/task-record.md,
 * "Switching a started task to another model"): the switch that waits for
 * the crewmate's turn to end, and Keep, which ends it.
 */
export type RecordModelSwitch = {
  view: ModelSwitchView;
  /** Ends the switch still waiting: the task goes on on the model it runs on. */
  keep: () => Answer;
  /**
   * Stops the running turn as the Crewmate tab's Stop does, so the waiting
   * switch runs at that turn's end now.
   */
  switchNow: () => Answer;
};

/**
 * A started task's change of reasoning effort on its record
 * (docs/task-record.md, "Changing a started task's effort"): the change that
 * waits for the crewmate's turn to end, Change now and Keep.
 */
export type RecordEffortSwitch = {
  view: EffortSwitchView;
  /** Ends the change still waiting: the conversation goes on at the effort it runs at. */
  keep: () => Answer;
  /** Stops the running turn, so the conversation reopens at the new effort now. */
  changeNow: () => Answer;
};

/**
 * The footer's line for a switch to another model, beside a move to another
 * computer's: while it waits, what it switches to and what keeps working
 * until then, with Switch now and Keep <running>, each its own Tab stop;
 * while it runs, only the line. A refusal is said under it.
 */
export function ModelSwitchLine({ change }: { change: RecordModelSwitch }) {
  const { view } = change;
  const to = view.to ?? m.crewmateModelSwitchAnother();
  return (
    <WaitingLine
      mark="switch"
      state={view.state}
      reading={[view.state, view.to, view.running]}
      words={
        view.state === "waiting"
          ? m.recordSwitchWaiting({ to, running: view.running })
          : m.recordSwitchRunning({ to })
      }
      now={{ label: m.recordSwitchNow(), act: change.switchNow }}
      keep={{ label: m.recordSwitchKeep({ running: view.running }), act: change.keep }}
    />
  );
}

/**
 * The footer's line for a change of effort, under a model switch's: while it
 * waits, the effort it goes to and the one the conversation works at until
 * then, with Change now and Keep <running>; while the conversation reopens,
 * only the line.
 */
export function EffortSwitchLine({ change }: { change: RecordEffortSwitch }) {
  const { view } = change;
  const to = reasoningWord({ level: view.to });
  const running = view.running ? reasoningWord({ level: view.running }) : undefined;
  return (
    <WaitingLine
      mark="effort"
      state={view.state}
      reading={[view.state, view.to, view.running]}
      words={
        view.state === "switching"
          ? m.recordEffortRunning({ to })
          : running
            ? m.recordEffortWaiting({ to, running })
            : m.recordEffortWaitingUnknown({ to })
      }
      now={{ label: m.recordEffortNow(), act: change.changeNow }}
      keep={{
        label: running ? m.recordEffortKeep({ running }) : m.recordEffortKeepCurrent(),
        act: change.keep,
      }}
    />
  );
}

/** One waiting line of the footer, its two buttons each a Tab stop, with a refusal said under it. */
function WaitingLine({
  mark,
  state,
  reading,
  words,
  now,
  keep,
}: {
  /** Its data attributes' name: `data-record-<mark>` and the line's and buttons' own. */
  mark: "switch" | "effort";
  state: "waiting" | "switching";
  /** What it shows; a new reading settles whatever was in flight. */
  reading: readonly unknown[];
  words: string;
  now: { label: string; act: () => Answer };
  keep: { label: string; act: () => Answer };
}) {
  const [pending, setPending] = useState<"now" | "keep" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const settled = reading.join("\u0000");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the line's reading is the trigger.
  useEffect(() => {
    setPending(null);
    setError(null);
  }, [settled]);
  const act = (which: "now" | "keep") => {
    setPending(which);
    setError(null);
    (which === "now" ? now.act() : keep.act())
      .then((answer) => {
        if (answer.ok) return;
        setPending(null);
        setError(answer.text ?? null);
      })
      .catch((caught: unknown) => {
        setPending(null);
        setError(caught instanceof Error ? caught.message : String(caught));
      });
  };
  const waiting = state === "waiting";
  return (
    <div
      {...{ [`data-record-${mark}`]: state }}
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
        <span
          {...{ [`data-record-${mark}-line`]: "" }}
          style={{
            flex: "1 1 0",
            minWidth: 0,
            fontSize: "var(--text-sm)",
            color: "var(--fg-2)",
            whiteSpace: "normal",
          }}
        >
          {words}
        </span>
        {waiting && (
          <div style={{ display: "flex", flexShrink: 0, gap: "var(--space-2)" }}>
            <Button
              variant="secondary"
              {...{ [`data-record-${mark}-now`]: "" }}
              pending={pending === "now"}
              disabled={pending !== null}
              onClick={() => act("now")}
            >
              {now.label}
            </Button>
            <Button
              variant="secondary"
              {...{ [`data-record-${mark}-keep`]: "" }}
              pending={pending === "keep"}
              disabled={pending !== null}
              onClick={() => act("keep")}
            >
              {keep.label}
            </Button>
          </div>
        )}
      </div>
      {error && (
        <p role="alert" style={{ margin: 0, color: "var(--danger)", fontSize: "var(--text-sm)" }}>
          {error}
        </p>
      )}
    </div>
  );
}
