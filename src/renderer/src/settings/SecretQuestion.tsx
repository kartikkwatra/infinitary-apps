import type { SecretsView } from "@shared/secrets";
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "../design";

type Question = NonNullable<SecretsView["question"]>;

/**
 * The view with the question just kept closed from its press: Keep changes
 * nothing, so it waits for no answer. Once that is in, `settle` shows what
 * the home has, which is the question again if Keep did not reach it.
 */
export function useKeptQuestion(home: SecretsView | null) {
  const [kept, setKept] = useState<string | null>(null);
  const view =
    home?.question && home.question.keep.pass === kept ? { ...home, question: null } : home;
  return { view, keep: setKept, settle: () => setKept(null) };
}

/**
 * The question Secrets asks on the row it is about (docs/secrets.md, "Asking
 * in place"; design skill `components/secrets/SecretsTab`): its title, its
 * sentences, then Keep, which has focus so Enter never confirms, and the
 * danger answer. Both answers send the one-time pass the host made for them;
 * the page never decides by itself. Used in Settings -> Secrets and under the
 * switch in Settings -> Devices, the same way Remove project asks.
 */
export function SecretQuestion({
  question,
  answering,
  waiting = answering,
  onAnswer,
  first = false,
}: {
  question: Question;
  /** Nothing sits above it in its row, so the row's own divider is enough: no line or space of its own. */
  first?: boolean;
  /** Its danger answer is with the first mate's computer. */
  answering: boolean;
  /** Any Secrets request is still in flight; both buttons wait. */
  waiting?: boolean;
  onAnswer: (pass: string, confirmed: boolean) => void;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  const focusedPass = useRef<string | null>(null);
  const keepPass = question.keep.pass;
  useLayoutEffect(() => {
    // A change notification can draw the question before the request that opened it finishes.
    // Focus the safe answer once per question, after the DOM enables it.
    if (waiting || focusedPass.current === keepPass || !keep.current) return;
    keep.current.focus();
    focusedPass.current = keepPass;
  }, [waiting, keepPass]);
  return (
    <div
      data-secret-question={question.about.kind}
      style={{
        display: "grid",
        gap: "var(--space-2)",
        paddingBlockStart: first ? 0 : "var(--space-3)",
        paddingBlockEnd: "var(--space-3)",
        borderBlockStart: first ? "none" : "1px solid var(--line-1)",
        inlineSize: "100%",
      }}
    >
      <div style={{ fontSize: "var(--text-sm)", fontWeight: 500, color: "var(--fg-1)" }}>
        {question.title}
      </div>
      {question.lines.map((line) => (
        <div key={line} style={{ fontSize: "var(--text-sm)", color: "var(--fg-2)" }}>
          {line}
        </div>
      ))}
      <span
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "var(--space-2)",
          paddingBlockStart: "var(--space-1)",
        }}
      >
        <Button
          variant="secondary"
          size="sm"
          ref={keep}
          disabled={waiting}
          onClick={() => onAnswer(keepPass, false)}
        >
          {question.keep.label}
        </Button>
        <Button
          variant="danger"
          size="sm"
          disabled={waiting}
          pending={answering}
          onClick={() => onAnswer(question.confirm.pass, true)}
        >
          {question.confirm.label}
        </Button>
      </span>
    </div>
  );
}
