import * as m from "@shared/i18n/messages.generated";
import { chordLabel, commandEntry, type NextKey } from "@shared/keyboard";
import type React from "react";
import { useEffect, useState } from "react";
import { useCardVisual } from "../cards/cardVisual";
import { thisDesktop } from "../design/core/desktop";
import { useInstalledKeymap } from "../design/core/installedKeys";
import { KeyCap } from "../design/core/KeyCap";
import { KeyHintBox } from "./KeyHintBox";
import { useCommandKeys } from "./keyHints";

/**
 * The next-keys hint (design skill `components/core/NextKeysHint.prompt.md`,
 * docs/keyboard.md "Two-key shortcuts"): while the window waits for a
 * two-key shortcut's second key, a quiet strip (./KeyHintBox)
 * lists each key that may follow and what the pair does. The main process
 * says which pairs; the strip only draws them, and takes no pointer.
 */
export function NextKeysHint() {
  const [next, setNext] = useState<readonly NextKey[] | null>(null);
  const { panels } = useInstalledKeymap();
  const visual = useCardVisual((s) => s.frame !== null);
  useEffect(() => window.infinitary.keyboard.onNext(setNext), []);
  const first = next?.[0];
  if (!next || !first) return visual ? <VisualStrip /> : null;
  const system = thisDesktop().keys;
  return (
    <Strip label={m.shellNextKeysLabel()} data-next-keys="">
      <span style={{ display: "inline-flex", alignItems: "baseline", gap: "var(--space-2)" }}>
        <KeyCap lit>{chordLabel(first.binding, system)}</KeyCap>
        <span style={{ color: "var(--fg-3)" }}>{m.shellNextKeysThen()}</span>
      </span>
      {next.map(({ id, binding }) => (
        <span
          key={`${id} ${chordLabel(binding.second, system)}`}
          data-next-key={id}
          style={{ display: "inline-flex", alignItems: "baseline", gap: "var(--space-2)" }}
        >
          <KeyCap>{chordLabel(binding.second, system)}</KeyCap>
          <span style={{ color: "var(--fg-2)" }}>
            {commandEntry(id, panels, system)?.label ?? id}
          </span>
        </span>
      ))}
      <span style={{ marginInlineStart: "auto", fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>
        {m.shellNextKeysHint()}
      </span>
    </Strip>
  );
}

/**
 * The mode strip while the cursor or visual selection is active in a card
 * (docs/keyboard.md, "Selecting words by keys"): Cursor or Visual lit, then
 * each key the mode hears and what it does, Vim's own keys where the preset
 * has them. On a decision option, Cursor leads with Space Pick, ⏎ Pick and
 * next, and the option numbers.
 */
function VisualStrip() {
  const { mode, vim, defaultCursor, annotate, options } = useCardVisual();
  const nextQuestionKeys = useCommandKeys("cards.next-question").keys;
  if (mode === "cursor") {
    const questionsCap = vim ? "{ }" : nextQuestionKeys;
    // i18n-exempt: key names stay as the keyboard writes them
    const keys: { id: string; cap: string; words: string }[] = [
      ...(options > 0
        ? [
            { id: "pick", cap: "Space", words: m.shellCursorPick() },
            { id: "pick-next", cap: "⏎", words: m.shellCursorPickNext() },
            ...(options > 1
              ? [{ id: "option", cap: `1–${options}`, words: m.shellCursorOption() }]
              : []),
            ...(questionsCap
              ? [{ id: "questions", cap: questionsCap, words: m.shellCursorQuestions() }]
              : []),
            { id: "move", cap: vim ? "h j k l" : "← ↓ ↑ →", words: m.shellVisualMove() },
          ]
        : [
            { id: "move", cap: vim ? "h j k l" : "← ↓ ↑ →", words: m.shellVisualMove() },
            ...(vim
              ? [
                  { id: "words", cap: "w b e", words: m.shellVisualWords() },
                  { id: "line", cap: "0 $", words: m.shellVisualLine() },
                  { id: "questions", cap: "{ }", words: m.shellCursorQuestions() },
                ]
              : [{ id: "ends", cap: "Home End", words: m.shellVisualEnds() }]),
          ]),
      { id: "select", cap: vim ? "v" : "⇧← →", words: m.shellCursorSelect() },
      ...(options === 0 && vim && annotate
        ? [{ id: "part", cap: "V", words: m.shellVisualWholePart() }]
        : []),
      ...(options === 0 && vim
        ? [{ id: "matches", cap: "n N", words: m.shellCursorMatches() }]
        : []),
      {
        id: "leave",
        cap: "Esc",
        words: defaultCursor ? m.shellCursorHide() : m.shellVisualLeave(),
      },
    ];
    return (
      <Strip label={m.shellCursorLabel()} data-visual-keys="cursor">
        <KeyCap lit>{m.shellCursorMode()}</KeyCap>
        {keys.map(({ id, cap, words }) => (
          <span
            key={id}
            data-visual-key={id}
            style={{ display: "inline-flex", alignItems: "baseline", gap: "var(--space-2)" }}
          >
            <KeyCap>{cap}</KeyCap>
            <span style={{ color: "var(--fg-2)" }}>{words}</span>
          </span>
        ))}
      </Strip>
    );
  }
  // i18n-exempt: key names stay as the keyboard writes them
  const keys: { id: string; cap: string; words: string }[] = [
    { id: "move", cap: vim ? "h j k l" : "← ↓ ↑ →", words: m.shellVisualMove() },
    ...(vim
      ? [
          { id: "words", cap: "w b e", words: m.shellVisualWords() },
          { id: "line", cap: "0 $", words: m.shellVisualLine() },
          { id: "parts", cap: "{ }", words: m.shellVisualParts() },
          { id: "other-end", cap: "o", words: m.shellVisualOtherEnd() },
        ]
      : [{ id: "ends", cap: "Home End", words: m.shellVisualEnds() }]),
    { id: "copy", cap: "y", words: m.cardNoteCopy() },
    ...(annotate ? [{ id: "annotate", cap: "⏎", words: m.cardNoteAnnotate() }] : []),
    ...(vim && annotate ? [{ id: "part", cap: "V", words: m.shellVisualWholePart() }] : []),
    { id: "leave", cap: "Esc", words: m.shellVisualBackToCursor() },
  ];
  return (
    <Strip label={m.shellVisualLabel()} data-visual-keys="visual">
      <KeyCap lit>{m.shellVisualMode()}</KeyCap>
      {keys.map(({ id, cap, words }) => (
        <span
          key={id}
          data-visual-key={id}
          style={{ display: "inline-flex", alignItems: "baseline", gap: "var(--space-2)" }}
        >
          <KeyCap>{cap}</KeyCap>
          <span style={{ color: "var(--fg-2)" }}>{words}</span>
        </span>
      ))}
    </Strip>
  );
}

/** A quiet strip that takes no pointer (./KeyHintBox). */
function Strip({
  label,
  children,
  ...data
}: { label: string; children: React.ReactNode } & Record<`data-${string}`, string>) {
  return (
    <KeyHintBox wide role="status" aria-label={label} {...data}>
      {children}
    </KeyHintBox>
  );
}
