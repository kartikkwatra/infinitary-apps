import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";
import type { SecretsView } from "@shared/secrets";
import { Button } from "../design";
import { spokenDayOf } from "./secretDays";
import type { Act, Asking } from "./secretsPage";

export function projectYesesOf(view: SecretsView, ref: string) {
  return (view.projectAllowances ?? []).filter((yes) => yes.secret === ref);
}

/**
 * Each project whose tasks may use the secret with no card, under its crew
 * use (docs/secrets.md, "For this project"). A yes the administrator's policy
 * holds back stays listed, so it can still be ended.
 */
export function ProjectYeses({
  entry,
  asking,
  act,
}: {
  entry: SecretsView["entries"][number];
  asking: Asking;
  act: Act;
}) {
  const { view, busy } = asking;
  return projectYesesOf(view, entry.ref).map((yes) => (
    <div key={yes.id} className="fm-secrets-key-read" data-secret-project-yes={yes.project}>
      <span>
        {m.settingsSecretsAllowedForProjectRow({ project: yes.project })}
        <span className="fm-secrets-muted">
          {FACT_GAP}
          {view.alwaysOff
            ? m.allowOffPolicy()
            : m.settingsSecretsAllowedForProjectUsed({ when: spokenDayOf(yes.usedOn) })}
        </span>
      </span>
      <Button
        variant="secondary"
        pending={busy === `allowance:${yes.id}`}
        onClick={() => void act(`allowance:${yes.id}`, { kind: "end-allowance", id: yes.id })}
      >
        {m.settingsSecretsEndAllowance()}
      </Button>
    </div>
  ));
}
