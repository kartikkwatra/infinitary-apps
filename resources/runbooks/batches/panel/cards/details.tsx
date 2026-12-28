import type { PanelBatchRepo, PanelBatchTask, PanelProps, PanelTaskRow } from "@infinitary/contracts";
import { Button, focusWithRing, StatusDot, type StatusDotTone, useMinute } from "@infinitary/ui";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import * as m from "../messages.generated";
import styles from "../panel.css";
import {
  batchFocusOf,
  batchTitle,
  clock,
  fixRunLine,
  fixRunOf,
  holdOf,
  holdSentence,
  leftOutWhy,
  nextOf,
  nextSentence,
  nextTone,
  practiceSummary,
  showsAny,
  startFailedLine,
  stateFull,
  taskName,
  toneOf,
  took,
  waitCells,
} from "../words";

/**
 * The Batches panel's details card (docs/forge.md, "The Batches panel"): the
 * panel's groups in full words - the open batch with its state, checks, every
 * failed check by its whole name, its fix and the fix its checks run with
 * before approval, and every member; the changes waiting, a row each with its
 * state and when it joins a batch; the changes left out, a row each with its
 * next step and why; and the batches that ended in the last day. Like the panel it
 * only points: a task opens its task, Open in Settings opens the held
 * batch in Settings → Projects, which it offers for every hold, even while a
 * repair has it. The tasks and the last day's batches are one Tab stop with
 * the arrows inside, and Enter on a task opens it. Put up from a batch's row
 * in the panel, the card opens on that batch: in view, marked and its roving
 * stop. A card's page takes the window's focus only from the person's own key
 * or click, so the batch holds focus once the keyboard comes into the card.
 */
export default function BatchesDetails({ reads, point, view, card }: PanelProps) {
  // The revision it answered and the batch it marked ride `card.keep`, so a
  // page born again when the person pages back neither moves focus again nor
  // loses the mark, and a marked Last day row stays its roving stop.
  const kept = keptOf(card?.kept);
  const [repos, setRepos] = useState<PanelBatchRepo[] | null>(null);
  const [stop, setStop] = useState<string | null>(
    kept.marked?.startsWith("done:") ? kept.marked : null,
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const now = useMinute();
  const answered = useRef(kept.answered);
  const [marked, setMarked] = useState<string | null>(kept.marked);
  const [reveal, setReveal] = useState<{ mark: string; stop: string | null } | null>(null);

  const [rows, setRows] = useState<PanelTaskRow[] | null>(null);

  useEffect(() => reads.subscribe("batches.list", (value) => setRepos(value.repos)), [reads]);
  useEffect(
    () => reads.subscribe("tasks.board", { closed: false }, (value) => setRows(value.tasks)),
    [reads],
  );

  const focused = view.focusedProjectId;
  const shown = (repos ?? []).filter(
    (repo) => showsAny(repo) && (focused === null || repo.projectId === focused),
  );

  const stops: string[] = [];
  for (const repo of shown) {
    for (const member of repo.open?.members ?? []) stops.push(`member:${member.taskId}`);
    for (const change of repo.line) stops.push(`line:${change.taskId}`);
    for (const entry of repo.leftOut) stops.push(`left:${entry.taskId}`);
    for (const batch of repo.finished) stops.push(`done:${repo.repoId}:${batch.number}`);
  }
  const current = stops.includes(stop ?? "") ? stop : (stops[0] ?? null);

  const revision = card?.revision ?? 0;
  const data = card?.data ?? null;
  const keep = card?.keep;
  useEffect(() => {
    if (repos === null || revision <= answered.current) return;
    answered.current = revision;
    const focus = batchFocusOf(data);
    const repo = focus ? repos.find((each) => each.repoId === focus.repoId) : undefined;
    let mark: string | null = null;
    let to: string | null = null;
    if (focus && repo?.open && (focus.batch === "open" || focus.batch === repo.open.number)) {
      mark = `open:${repo.repoId}`;
      const first = repo.open.members[0];
      to = first ? `member:${first.taskId}` : null;
    } else if (focus && repo?.finished.some((batch) => batch.number === focus.batch)) {
      mark = `done:${repo.repoId}:${focus.batch}`;
      to = mark;
    }
    setMarked(mark);
    if (to) setStop(to);
    if (mark) setReveal({ mark, stop: to });
    void keep?.({ answered: revision, marked: mark }).catch(() => undefined);
  }, [repos, revision, data, keep]);
  useEffect(() => {
    const root = rootRef.current;
    const page = root?.ownerDocument.defaultView;
    if (!reveal || !root || !page) return;
    const show = () => {
      // The open batch leads the card, which opens at its top.
      if (reveal.mark.startsWith("done:"))
        scrollWhenSized(root.querySelector<HTMLElement>('[aria-current="true"]'));
      const target = reveal.stop
        ? root.querySelector<HTMLElement>(`[data-batches-stop="${CSS.escape(reveal.stop)}"]`)
        : null;
      if (target && target.ownerDocument.activeElement !== target)
        focusWithRing(target, { preventScroll: true });
    };
    // The host sizes the card's frame to its page only after the first draw: each
    // resize shows the batch again until the person's own pointer, key or wheel
    // takes over.
    const done = () => {
      page.removeEventListener("resize", show);
      for (const type of ["pointerdown", "keydown", "wheel"])
        page.removeEventListener(type, done, true);
    };
    show();
    page.addEventListener("resize", show);
    for (const type of ["pointerdown", "keydown", "wheel"]) page.addEventListener(type, done, true);
    return done;
  }, [reveal]);
  // F6 gives the card's page the keyboard with nothing focused in it: the roving
  // stop takes it, the marked batch when the card opened on one. A press's focus
  // stays where the press put it.
  const currentRef = useRef(current);
  currentRef.current = current;
  useEffect(() => {
    let pressing = false;
    const down = () => {
      pressing = true;
    };
    const up = () => {
      pressing = false;
    };
    const land = () => {
      if (pressing) return;
      if (document.activeElement !== document.body && document.activeElement !== null) return;
      const id = currentRef.current;
      const target = id
        ? rootRef.current?.querySelector<HTMLElement>(`[data-batches-stop="${CSS.escape(id)}"]`)
        : null;
      // The stage focuses a card's page as it arrives, while the card still
      // grows: a scroll then would leave the card's body scrolled past its top.
      if (target) focusWithRing(target, { preventScroll: true });
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("focus", land);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("focus", land);
    };
  }, []);
  function onKey(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const at = stops.indexOf(current ?? "");
    const next =
      event.key === "ArrowDown" || event.key === "ArrowRight"
        ? Math.min(stops.length - 1, at + 1)
        : event.key === "ArrowUp" || event.key === "ArrowLeft"
          ? Math.max(0, at - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? stops.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    const id = stops[next];
    if (!id) return;
    setStop(id);
    const target = rootRef.current?.querySelector<HTMLElement>(
      `[data-batches-stop="${CSS.escape(id)}"]`,
    );
    if (target) focusWithRing(target);
  }
  const taskButton = (id: string, task: PanelBatchTask) => (
    <button
      type="button"
      className="fm-batches-panel-chip"
      data-batches-stop={id}
      title={task.title}
      tabIndex={id === current ? 0 : -1}
      onFocus={() => setStop(id)}
      onKeyDown={onKey}
      onClick={() => void point.openTask(task.taskId).catch(() => false)}
    >
      {taskName(task)}
    </button>
  );

  if (repos !== null && shown.length === 0)
    return (
      <div className="fm-batches-details">
        <style>{styles}</style>
        <p className="fm-batches-details-said">{m.batchesPanelEmpty()}</p>
      </div>
    );

  return (
    <div ref={rootRef} className="fm-batches-details" data-batches-details="">
      <style>{styles}</style>
      {shown.map((repo) => (
        <section key={repo.repoId} className="fm-batches-details-repo" aria-label={repo.name}>
          {shown.length > 1 && <h2 className="fm-batches-details-repo-name">{repo.name}</h2>}
          {repo.open && (() => {
            const open = repo.open;
            const hold = holdOf(open, rows);
            const repairRow = open.repair
              ? rows?.find((task) => task.id === open.repair?.taskId)
              : undefined;
            const repairCardId =
              hold === "approve" || hold === "card" ? (repairRow?.waitingCardId ?? null) : null;
            return (
            <div
              className="fm-batches-details-group"
              data-batches-details-open=""
              aria-current={marked === `open:${repo.repoId}` ? "true" : undefined}
            >
              <h3>
                <StatusDot tone={toneOf(open, hold)} label={stateFull(open)} />{" "}
                {batchTitle(open.number, open.members.length)}
              </h3>
              <p>{stateFull(open)}</p>
              {hold && <p data-batches-details-who={hold}>{holdSentence(open, hold)}</p>}
              {open.checks && (
                <p className="fm-batches-details-mono">
                  {m.batchesPanelChecksFull({
                    passed: String(open.checks.passed),
                    failed: String(open.checks.failed),
                    running: String(open.checks.running),
                    time: clock(open.checks.at),
                  })}
                </p>
              )}
              {open.checks?.queued ? (
                <p data-batches-details-queued="">
                  {m.batchesPanelCountQueued({ count: String(open.checks.queued) })}
                </p>
              ) : null}
              {open.hold && open.hold.checks.length > 0 && (
                <p>
                  {hold === "passed"
                    ? m.batchesPanelPassedOnRerun({ names: open.hold.checks.join(", ") })
                    : m.batchesPanelFailedNames({ names: open.hold.checks.join(", ") })}
                </p>
              )}
              {open.fixKeys.length > 0 && (
                <p>{m.batchesPanelFix({ keys: open.fixKeys.join(", ") })}</p>
              )}
              {fixRunLine(open) && (
                <p
                  data-batches-details-trial=""
                  data-batches-details-trial-phase={fixRunOf(open)?.phase}
                >
                  {fixRunLine(open)}
                </p>
              )}
              {(repairCardId || open.hold) && (
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  {repairCardId && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => void point.showCard(repairCardId).catch(() => false)}
                    >
                      {hold === "approve" ? m.batchesPanelReviewFix() : m.batchesPanelOpenCard()}
                    </Button>
                  )}
                  {open.hold && (
                    <Button
                      size="sm"
                      onClick={() =>
                        void point.openSettings("projects", `batch:${repo.repoId}`).catch(() => false)
                      }
                    >
                      {m.batchesPanelOpenSettings()}
                    </Button>
                  )}
                </div>
              )}
              <ul className="fm-batches-details-tasks" aria-label={m.batchesPanelMembersLabel()}>
                {open.members.map((member) => (
                  <li key={member.taskId}>
                    {taskButton(`member:${member.taskId}`, member)}
                    <span>{member.title}</span>
                  </li>
                ))}
              </ul>
            </div>
            );
          })()}
          {(repo.starting !== undefined || repo.startFailed) && (
            <div className="fm-batches-details-group" data-batches-details-start="">
              {repo.starting !== undefined && (
                <p>{m.batchesPanelStartingLine({ time: clock(repo.starting) })}</p>
              )}
              {repo.startFailed && <p>{startFailedLine(repo.startFailed)}</p>}
            </div>
          )}
          {repo.paused != null && (
            <div className="fm-batches-details-group" data-batches-details-paused="">
              <h3>
                <StatusDot tone="captain" label={m.batchesPanelPausedHeading()} />{" "}
                {m.batchesPanelPausedHeading()}
              </h3>
              <p>{m.batchesPanelPausedLine({ time: clock(repo.paused) })}</p>
            </div>
          )}
          {repo.line.length > 0 && (
            <div className="fm-batches-details-group" data-batches-details-line="">
              <h3 id={`batches-line-${repo.repoId}`}>
                {m.batchesPanelWaiting({ count: repo.line.length })}
              </h3>
              <p className="fm-batches-details-said" data-batches-details-line-practice="">
                {practiceSummary(repo, false, now).join(" · ")}
              </p>
              {repo.practiceOnTrial && repo.open?.number != null && (
                <p className="fm-batches-details-said" data-batches-details-trial-practice="">
                  {m.batchesPanelPracticeTrialNote({ number: String(repo.open.number) })}
                </p>
              )}
              {!repo.practiceOnTrial && repo.practiceOnHeld && repo.open?.number != null && (
                <p className="fm-batches-details-said" data-batches-details-held-practice="">
                  {m.batchesPanelPracticeHeldNote({ number: String(repo.open.number) })}
                </p>
              )}
              <table
                className="fm-batches-details-changes"
                aria-labelledby={`batches-line-${repo.repoId}`}
              >
                <thead>
                  <tr>
                    <th scope="col" colSpan={2}>
                      {m.batchesPanelColumnChange()}
                    </th>
                    <th scope="col">{m.batchesPanelColumnState()}</th>
                    <th scope="col">{m.batchesPanelColumnJoins()}</th>
                  </tr>
                </thead>
                <tbody>
                  {repo.line.map((change) => {
                    const cells = waitCells(repo, change);
                    return (
                      <tr
                        key={change.taskId}
                        data-batches-details-change={change.taskId}
                        data-batches-details-state={cells.kind}
                      >
                        <td className="fm-batches-details-key">
                          {taskButton(`line:${change.taskId}`, change)}
                        </td>
                        <td className="fm-batches-details-title">{change.title}</td>
                        <td
                          className={
                            cells.kind === "refused"
                              ? "fm-batches-details-state fm-batches-details-sentence"
                              : "fm-batches-details-state"
                          }
                        >
                          <StateMark tone={cells.tone} words={cells.state} />
                          {keepWhole(cells.state, change)}
                        </td>
                        <td className="fm-batches-details-joins">{keepWhole(cells.joins, change)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {repo.leftOut.length > 0 && (
            <div className="fm-batches-details-group" data-batches-details-left-out="">
              <h3 id={`batches-left-out-${repo.repoId}`}>
                {m.batchesPanelLeftOutCount({ count: repo.leftOut.length })}
              </h3>
              <table
                className="fm-batches-details-changes"
                aria-labelledby={`batches-left-out-${repo.repoId}`}
              >
                <thead>
                  <tr>
                    <th scope="col" colSpan={2}>
                      {m.batchesPanelColumnChange()}
                    </th>
                    <th scope="col">{m.batchesPanelColumnNext()}</th>
                    <th scope="col">{m.batchesPanelColumnWhy()}</th>
                  </tr>
                </thead>
                <tbody>
                  {repo.leftOut.map((entry) => {
                    const next = nextOf(entry, rows);
                    const sentence = nextSentence(entry, next);
                    return (
                      <tr key={entry.taskId} data-batches-details-change={entry.taskId}>
                        <td className="fm-batches-details-key">
                          {taskButton(`left:${entry.taskId}`, entry)}
                        </td>
                        <td className="fm-batches-details-title">{entry.title}</td>
                        <td className="fm-batches-details-state fm-batches-details-sentence">
                          <StateMark tone={nextTone(next)} words={sentence} />
                          <span data-batches-details-next={entry.taskId}>{sentence}</span>
                        </td>
                        <td className="fm-batches-details-why fm-batches-details-sentence">
                          <span data-batches-details-why={entry.taskId}>{leftOutWhy(entry)}</span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {repo.finished.length > 0 && (
            <div className="fm-batches-details-group" data-batches-details-last-day="">
              <h3>{m.batchesPanelLastDay()}</h3>
              <table className="fm-batches-details-table">
                <thead>
                  <tr>
                    <th scope="col">{m.batchesPanelColumnBatch()}</th>
                    <th scope="col">{m.batchesPanelColumnChanges()}</th>
                    <th scope="col">{m.batchesPanelColumnFormed()}</th>
                    <th scope="col">{m.batchesPanelColumnEnded()}</th>
                    <th scope="col">{m.batchesPanelColumnTook()}</th>
                    <th scope="col">{m.batchesPanelColumnHeld()}</th>
                  </tr>
                </thead>
                <tbody>
                  {repo.finished.map((batch) => {
                    const id = `done:${repo.repoId}:${batch.number}`;
                    return (
                    <tr
                      key={batch.number}
                      data-batches-finished-row={batch.number}
                      data-batches-stop={id}
                      aria-current={marked === id ? "true" : undefined}
                      tabIndex={id === current ? 0 : -1}
                      onFocus={() => setStop(id)}
                      onKeyDown={onKey}
                    >
                      <td>
                        {batch.outcome === "merged"
                          ? m.batchesPanelMergedNumber({ number: String(batch.number) })
                          : batch.stopped
                            ? m.batchesPanelStoppedNumber({ number: String(batch.number) })
                            : m.batchesPanelClosedNumber({ number: String(batch.number) })}
                      </td>
                      <td>{batch.members.map(taskName).join(", ")}</td>
                      <td>{clock(batch.formed)}</td>
                      <td>{clock(batch.ended)}</td>
                      <td>{took(batch.ended - batch.formed)}</td>
                      <td>{batch.holds}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

/**
 * A change row's dot beside the words it stands for: those words are its name already, so the dot
 * stays out of assistive technology, and of the Tab order (docs/keyboard.md, "Facts shown on rest").
 */
function StateMark({ tone, words }: { tone: StatusDotTone; words: string }) {
  return (
    <span className="fm-batches-details-dot" aria-hidden="true">
      <StatusDot tone={tone} label={words} nativeTitle={false} />
    </span>
  );
}

/** A clock time's digits, in any numbering system: `9:25`, `21.25`, `٩:٢٥`. */
const CLOCK_DIGITS = /\p{Nd}+(?:[:.]\p{Nd}+)+/gu;

/**
 * `words` with the change key it names and each clock time's digits kept on one line: a column
 * that wraps on a narrow card would otherwise break a key after its hyphen, which then no longer
 * reads as one key, and the iPhone's WebKit breaks a time after its colon under the narrow card's
 * `word-break: keep-all` (9: / 25 م), where Chromium keeps it whole.
 */
function keepWhole(words: string, change: PanelBatchRepo["line"][number]): ReactNode {
  const key = [
    change.practiceAheadKey,
    change.practiceWaitsKey,
    change.practiceClashesKey,
    change.afterKey,
  ].find((each): each is string => typeof each === "string" && each !== "" && words.includes(each));
  const pieces = [
    ...(key ? [{ at: words.indexOf(key), text: key }] : []),
    ...[...words.matchAll(CLOCK_DIGITS)].map((match) => ({ at: match.index, text: match[0] })),
  ].sort((a, b) => a.at - b.at);
  if (pieces.length === 0) return words;
  const parts: ReactNode[] = [];
  let from = 0;
  for (const piece of pieces) {
    if (piece.at < from) continue;
    parts.push(words.slice(from, piece.at));
    parts.push(
      <span key={piece.at} className="fm-batches-details-whole">
        {piece.text}
      </span>,
    );
    from = piece.at + piece.text.length;
  }
  parts.push(words.slice(from));
  return <>{parts}</>;
}

/** What `card.keep` holds: the revision the card answered and the batch it marked. */
function keptOf(value: unknown): { answered: number; marked: string | null } {
  const kept = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  return {
    answered: typeof kept.answered === "number" ? kept.answered : 0,
    marked: typeof kept.marked === "string" ? kept.marked : null,
  };
}

/**
 * Brings `element` into the card's view. The card's frame grows to its page,
 * so the scroll goes to the card around it; from a page the host has not yet
 * sized to its height it would scroll the window's own stage instead, so it
 * waits for that size, and every focus here takes `preventScroll`.
 */
function scrollWhenSized(element: HTMLElement | null): void {
  if (!element) return;
  const doc = element.ownerDocument;
  const page = doc.defaultView;
  if (!page || page.innerHeight < doc.documentElement.scrollHeight - 1) return;
  element.scrollIntoView({ block: "nearest" });
}
