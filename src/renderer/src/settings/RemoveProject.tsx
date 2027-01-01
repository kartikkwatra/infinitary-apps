import * as m from "@shared/i18n/messages.generated";
import {
  REPO_REMOVAL_LINE,
  type RepoView,
  repoRemovalQuestion,
  repoRemovalRefusal,
} from "@shared/repos";
import { useState } from "react";
import { KeyedText } from "../cards/TaskKey";
import { Button } from "../design";
import { RowTitle } from "./RowTitle";

/**
 * The last line of a repository's settings on its project's page (design skill
 * `components/projects/RemoveProject`). Remove first reads the tasks still on
 * the project: any of them is named at once and nothing is asked. Otherwise
 * the line turns into one question with Cancel focused, so Enter never
 * removes. The folder is never touched. Remove takes the project off the page
 * at the press; one that could not be removed is back, with why (`error`).
 */
type Phase = { kind: "rest" } | { kind: "checking" } | { kind: "asking" };

export function RemoveProject({
  repo,
  error,
  onRemove,
}: {
  repo: RepoView;
  error: string | undefined;
  onRemove: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "rest" });
  const [notice, setNotice] = useState<string | null>(null);

  const begin = () => {
    setNotice(null);
    setPhase({ kind: "checking" });
    window.infinitary.repos.removal(repo.id).then(
      ({ tasks }) => {
        if (tasks.length > 0) {
          setNotice(repoRemovalRefusal(repo.name, tasks));
          setPhase({ kind: "rest" });
        } else setPhase({ kind: "asking" });
      },
      () => {
        setNotice(m.settingsProjectsRemoveCheckFailed());
        setPhase({ kind: "rest" });
      },
    );
  };

  const remove = () => {
    setPhase({ kind: "rest" });
    onRemove();
  };

  const asking = phase.kind === "asking";
  const said = notice ?? (phase.kind === "rest" ? error : null);
  return (
    <div
      data-remove-project={repo.id}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
        padding: "10px 0",
        borderTop: "1px solid var(--line-1)",
        flexWrap: "wrap",
      }}
    >
      <div style={{ minWidth: 0, flex: 1 }}>
        {asking ? (
          <div style={{ fontSize: "var(--text-sm)", color: "var(--fg-2)" }}>
            {repoRemovalQuestion(repo.name, repo.path)}
          </div>
        ) : (
          <RowTitle
            title={m.settingsProjectsRemoveNamed({ name: repo.name })}
            note={REPO_REMOVAL_LINE}
          />
        )}
        {said && (
          <div
            role="status"
            data-remove-notice
            style={{ fontSize: "var(--text-xs)", color: "var(--danger)", paddingTop: 4 }}
          >
            <KeyedText text={said} />
          </div>
        )}
      </div>
      {asking ? (
        <span style={{ display: "flex", gap: 8, flexShrink: 0 }}>
          <Button
            variant="secondary"
            size="sm"
            autoFocus
            onClick={() => setPhase({ kind: "rest" })}
          >
            {m.settingsProjectsRemoveCancel()}
          </Button>
          <Button variant="danger" size="sm" onClick={remove}>
            {m.settingsProjectsRemoveConfirm()}
          </Button>
        </span>
      ) : (
        <Button
          variant="danger"
          size="sm"
          pending={phase.kind === "checking"}
          onClick={begin}
          aria-label={m.settingsProjectsRemoveNamed({ name: repo.name })}
        >
          {m.settingsProjectsRemoveConfirm()}
        </Button>
      )}
    </div>
  );
}
