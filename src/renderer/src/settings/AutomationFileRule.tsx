import type { AutomationRule } from "@shared/automation";
import { automationWhenWords } from "@shared/automationWords";
import * as m from "@shared/i18n/messages.generated";
import type React from "react";
import { useState } from "react";
import { Button } from "../design";
import { messageOf } from "./automationParts";
import { ProjectFilesLink } from "./ProjectFilesLink";
import { SettingError } from "./settingRows";

/** A commit as Settings names it: its first seven characters. */
export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

/**
 * Where a rule from a repository's own files comes from, above its Setup
 * (docs/project-files.md, "In Settings"): the file and the default-branch
 * commit it runs, and that its name, times and prompt change in that file.
 */
export function FileRuleSource({ rule }: { rule: AutomationRule }) {
  const source = rule.source;
  if (!source) return null;
  return (
    <div data-automation-source role="note" style={BOX}>
      <span style={{ color: "var(--fg-1)" }}>
        {m.projectFilesSource({
          file: `${source.repository}/${source.md}`,
          commit: shortCommit(source.commit),
        })}
      </span>
      <span>
        {m.projectFilesSetup({ json: source.json, md: source.md })}{" "}
        <ProjectFilesLink section="automations" />
      </span>
    </div>
  );
}

/**
 * A change to the rule's files the captain did not merge: what runs now
 * beside what the file says, and Apply, which takes the change at the
 * commit shown (`inf:automation:apply`). A change that moved since is
 * refused, so Apply never takes text this view did not show.
 */
export function FileRulePending({
  rule,
  onApplied,
}: {
  rule: AutomationRule;
  onApplied: (rule: AutomationRule | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = rule.pending;
  if (!pending) return null;
  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      onApplied(await window.infinitary.automation.apply(rule.id, pending.commit));
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };
  const commit = shortCommit(pending.commit);
  return (
    <section
      data-automation-pending
      aria-label={m.projectFilesApply()}
      style={{ ...BOX, background: "var(--warn-dim)", gap: "var(--space-2)" }}
    >
      <span style={{ color: "var(--fg-1)" }}>
        {"removed" in pending
          ? m.projectFilesPendingRemoved({ commit })
          : m.projectFilesPending({ commit })}
      </span>
      {!("removed" in pending) && (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
            gap: "var(--space-3)",
          }}
        >
          <Side
            title={m.projectFilesBefore()}
            name={rule.name ?? ""}
            when={automationWhenWords(rule.spec, rule)}
            prompt={rule.prompt}
            data="before"
          />
          <Side
            title={m.projectFilesAfter()}
            name={pending.name}
            when={automationWhenWords(pending.spec)}
            prompt={pending.prompt}
            data="after"
          />
        </div>
      )}
      <SettingError error={error} />
      <div>
        <Button
          type="button"
          variant="primary"
          pending={busy}
          onClick={() => void apply()}
          data-automation-apply
        >
          {m.projectFilesApply()}
        </Button>
      </div>
    </section>
  );
}

function Side({
  title,
  name,
  when,
  prompt,
  data,
}: {
  title: string;
  name: string;
  when: string;
  prompt: string;
  data: string;
}) {
  return (
    <div data-automation-side={data} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ fontWeight: 500, color: "var(--fg-1)" }}>{title}</span>
      <span style={{ color: "var(--fg-1)", overflowWrap: "anywhere" }}>{name}</span>
      <span>{when}</span>
      <span
        style={{
          whiteSpace: "pre-wrap",
          overflowWrap: "anywhere",
          fontFamily: "var(--font-ui)",
          fontSize: "var(--text-sm)",
          color: "var(--fg-1)",
        }}
      >
        {prompt}
      </span>
    </div>
  );
}

const BOX: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  padding: "var(--space-2) var(--space-3)",
  borderRadius: "var(--radius-s)",
  background: "var(--bg-2)",
  fontSize: "var(--text-sm)",
  color: "var(--fg-2)",
};
