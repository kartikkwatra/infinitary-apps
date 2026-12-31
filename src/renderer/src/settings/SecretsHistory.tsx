import { FACT_GAP } from "@shared/factGap";
import { formatDate, formatDateTime, formatList, formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { secretName } from "@shared/secretNames";
import {
  SECRET_APPROVAL_WORDS,
  SECRET_COPY_WORDS,
  SECRET_STATE_WORDS,
  SECRETS_RECOVERY_WORDS,
  SECRETS_WORDS,
  type SecretsView,
} from "@shared/secrets";
import { secretFailureWords } from "@shared/secretUseFailure";
import { useState } from "react";
import { Button } from "../design";
import { SecretQuestion } from "./SecretQuestion";
import { dayOf } from "./secretDays";
import { type Asking, answeringOf, useThere } from "./secretsPage";

export function historySummary(history: SecretsView["history"]): string {
  if (history.length === 0) return SECRETS_WORDS.noHistory;
  const newest = Math.max(...history.map((item) => item.requestedAt));
  const uses = history.reduce((sum, item) => sum + (item.counted?.uses ?? 1), 0);
  return SECRETS_WORDS.historySummary(uses, dayOf(newest));
}

/** How a counted line's uses ended, in the order the core gives them. */
function countedEnds(states: NonNullable<SecretsView["history"][number]["counted"]>["states"]) {
  return formatList(
    Object.entries(states).map(([state, uses]) =>
      m.settingsSecretsCountedEnded({
        state: SECRET_STATE_WORDS[state as keyof typeof SECRET_STATE_WORDS],
        uses: formatNumber(uses ?? 0),
      }),
    ),
  );
}

export function History({ asking, refresh }: { asking: Asking; refresh: () => Promise<void> }) {
  const { view, busy } = asking;
  const there = useThere();
  const [message, setMessage] = useState<string | null>(null);
  const [working, setWorking] = useState<"export" | "refresh" | null>(null);
  const run = async (press: "export" | "refresh", work: () => Promise<void>) => {
    setWorking(press);
    await work();
    setWorking((now) => (now === press ? null : now));
  };
  return (
    <section className="fm-secrets-area" aria-label={SECRETS_WORDS.historyRegion}>
      <p>{SECRETS_WORDS.history}</p>
      <p className="fm-secrets-muted">
        {SECRETS_WORDS.storageUse(sizeOf(view.historyBytes), there)}
      </p>
      {view.question?.about.kind === "history" ? (
        <SecretQuestion
          question={view.question}
          {...answeringOf(asking)}
          onAnswer={asking.answer}
        />
      ) : (
        <div className="fm-secrets-actions">
          <Button
            variant="secondary"
            pending={working === "export"}
            onClick={() =>
              void run("export", () =>
                window.infinitary.secrets
                  .exportHistory()
                  .then((result) =>
                    setMessage(
                      result.saved
                        ? m.settingsSecretsHistoryExported()
                        : m.settingsSecretsNoExport(),
                    ),
                  )
                  .catch(() => setMessage(m.settingsSecretsExportFailed())),
              )
            }
          >
            {m.settingsSecretsExportHistory()}
          </Button>
          <span data-secret-asks="history">
            <Button
              variant="ghost"
              pending={busy === "history"}
              off={busy !== null}
              onClick={() => asking.ask({ kind: "delete-history" }, "history", "history")}
            >
              {m.settingsSecretsDeleteHistory()}
            </Button>
          </span>
          <Button
            variant="ghost"
            pending={working === "refresh"}
            onClick={() => void run("refresh", refresh)}
          >
            {m.settingsSecretsRefresh()}
          </Button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {view.history.length === 0 ? (
        <p>{m.settingsSecretsNoHistory()}</p>
      ) : (
        [...view.history].reverse().map((item) => (
          <div
            className="fm-secrets-history"
            data-secret-history-item=""
            data-secret-history-counted={item.counted ? "" : undefined}
            key={item.request}
          >
            <div className="fm-secrets-actions">
              <strong>{item.secrets.map((ref) => secretName(view.entries, ref)).join(", ")}</strong>
              <span className="fm-secrets-muted">
                {item.counted ? (
                  m.settingsSecretsCountedUses({
                    count: item.counted.uses,
                    day: formatDate(item.requestedAt, { dateStyle: "medium" }),
                  })
                ) : (
                  <>
                    {item.copied && item.computer && item.state === "completed"
                      ? m.settingsSecretsCopyAuthorized()
                      : SECRET_STATE_WORDS[item.state]}
                    {item.failure && (
                      <span data-secret-history-failure={item.failure.reason}>
                        {FACT_GAP}
                        {secretFailureWords(item.failure)}
                      </span>
                    )}
                    {FACT_GAP}
                    {dateOf(item.requestedAt)}
                  </>
                )}
              </span>
            </div>
            {!item.copied && <p>{item.reason}</p>}
            {item.recoveredFrom && (
              <details>
                <summary>{SECRETS_RECOVERY_WORDS.recoveredHistory}</summary>
                <p className="fm-secrets-mono">
                  {m.settingsSecretsRecoveredSource({ source: item.recoveredFrom })}
                </p>
                <p className="fm-secrets-mono">
                  {m.settingsSecretsRecoveredAt({ at: dateOf(item.recoveredAt ?? null) })}
                </p>
              </details>
            )}
            <p className="fm-secrets-muted">
              {item.copied ? (
                item.computer ? (
                  item.approval === "remote" ? (
                    m.settingsSecretsCopyAuthorizedOn({ computer: item.computer })
                  ) : (
                    m.settingsSecretsCopyRequestedOn({ computer: item.computer })
                  )
                ) : (
                  SECRET_COPY_WORDS.byYou
                )
              ) : (
                <span className="fm-secrets-mono">{item.program}</span>
              )}
              {item.bySetting
                ? `${FACT_GAP}${m.settingsSecretsAllowedBySetting()}`
                : item.approval
                  ? `${FACT_GAP}${SECRET_APPROVAL_WORDS[item.approval]}`
                  : ""}
              {item.signIn ? `${FACT_GAP}${SECRETS_WORDS.yourSignIn}` : ""}
              {item.given ? `${FACT_GAP}${m.settingsSecretsAddedWithProgram()}` : ""}
              {item.forTask
                ? `${FACT_GAP}${
                    item.computer
                      ? m.settingsSecretsAllowedForItsTaskOn({ computer: item.computer })
                      : m.settingsSecretsAllowedForItsTask()
                  }`
                : ""}
              {item.forProject
                ? `${FACT_GAP}${
                    item.computer
                      ? m.settingsSecretsAllowedForItsProjectOn({ computer: item.computer })
                      : m.settingsSecretsAllowedForItsProject()
                  }`
                : ""}
              {item.brought
                ? `${FACT_GAP}${m.settingsSecretsBroughtFrom({ tool: item.brought })}`
                : ""}
              {item.reconciled && !item.recoveredFrom
                ? `${FACT_GAP}${SECRETS_RECOVERY_WORDS.reconciledAfterRestart}`
                : ""}
              {item.counted ? `${FACT_GAP}${countedEnds(item.counted.states)}` : ""}
            </p>
          </div>
        ))
      )}
    </section>
  );
}

function sizeOf(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function dateOf(at: number | null): string {
  return at === null ? m.settingsSecretsNotRequested() : formatDateTime(at);
}
