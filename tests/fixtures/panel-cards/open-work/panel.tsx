import type { PanelProps, PanelTaskBoard } from "@firstmate/contracts";
import { useEffect, useState } from "react";

/**
 * The open-work fixture (tests/e2e/share-from-app.spec.ts): every task's title, the note it stored and
 * what an integration told it, each beside a swatch: red for the person's own, which is marked private or
 * counted by the stand-in integration, and green for any other, so a picture's pixels say whose words it
 * was drawn from.
 */
const OWN = /^(?:Private|The stand-in)/;

export default function Panel({ reads, store, integrations }: PanelProps) {
  const [board, setBoard] = useState<PanelTaskBoard | null>(null);
  const [note, setNote] = useState("");
  const [count, setCount] = useState("");
  useEffect(() => reads.subscribe("tasks.board", setBoard), [reads]);
  useEffect(() => {
    void store.get("note").then((kept) => setNote(typeof kept === "string" ? kept : ""));
    void integrations.call("stand-in", "count_items", {}).then(({ text }) => setCount(text));
  }, [store, integrations]);
  const lines = [...(board?.tasks.map(({ title }) => title) ?? []), note, count].filter(Boolean);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
      {lines.map((line) => (
        <div key={line} style={{ display: "flex", gap: "var(--space-2)", color: "var(--fg-1)" }}>
          <span
            style={{
              flex: "none",
              width: 16,
              height: 16,
              background: OWN.test(line) ? "#ff0000" : "#00ff00",
            }}
          />
          <span>{line}</span>
        </div>
      ))}
    </div>
  );
}
