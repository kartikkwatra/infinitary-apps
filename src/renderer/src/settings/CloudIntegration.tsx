import {
  CLOUD_NAMES,
  type CloudLimits,
  type CloudProvider,
  LEASE_MINUTES,
} from "@shared/cloudSandboxes";
import { formatUsd } from "@shared/costLimit";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { INTEGRATIONS_MCP_WORDS, type IntegrationsView } from "@shared/integrations";
import { type ReactNode, useEffect, useId, useState } from "react";
import { Button, Input, SecretField } from "../design";
import { typedBudgetUsd } from "./BudgetSheet";
import { type CloudProjectAsk, type CloudRow, projectsToAllow } from "./cloudConnections";
import { PolicyRow } from "./PolicyRow";
import { useDraft } from "./useDraft";

/**
 * What an account at a cloud sandbox provider adds to Settings → Integrations
 * (docs/integrations.md, "Cloud sandboxes"; design skill
 * `components/integrations/CloudSandboxes`): the form that connects one, and
 * under its row its limit, its stop time, the tasks running there, the yes to
 * projects' code going there, another key for a refused one, and the question
 * before Remove.
 */

const said = (caught: unknown) => (caught instanceof Error ? caught.message : String(caught));

/** The account's name and its key, tried with the provider before anything is kept. */
export function CloudSetup({
  provider,
  named,
  onAdded,
  onCancel,
}: {
  provider: CloudProvider;
  /** The provider has an account here, so this one takes a name of its own. */
  named: boolean;
  onAdded: (id: string, view: IntegrationsView) => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const title = CLOUD_NAMES[provider];
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [problem, setProblem] = useState("");
  const first = `${ids}-${named ? "name" : "key"}`;
  useEffect(() => document.getElementById(first)?.focus(), [first]);
  const ready = key.trim() !== "" && (!named || name.trim() !== "") && !connecting;
  const connect = async () => {
    setConnecting(true);
    setProblem("");
    try {
      const { id, view } = await window.infinitary.integrations.cloud({
        ask: "add",
        provider,
        key,
        ...(named ? { name } : {}),
      });
      if (id) onAdded(id, view);
    } catch (caught) {
      setProblem(said(caught));
      setConnecting(false);
    }
  };
  return (
    <div className="fm-connect-aside fm-forges-aside">
      <form
        className="fm-integrations-notice"
        data-integration-cloud-setup={provider}
        aria-labelledby={`${ids}-title`}
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void connect();
        }}
      >
        <div id={`${ids}-title`} className="fm-integrations-notice-title">
          {m.integrationsCloudAddTitle({ provider: title })}
        </div>
        {named && (
          <div className="fm-forges-field">
            <label htmlFor={`${ids}-name`}>{m.integrationsCloudNameField()}</label>
            <Input
              id={`${ids}-name`}
              value={name}
              maxLength={40}
              autoComplete="off"
              aria-describedby={`${ids}-name-why`}
              disabled={connecting}
              onChange={(event) => setName(event.target.value)}
            />
            <span id={`${ids}-name-why`} className="fm-integrations-cloud-hint">
              {m.integrationsCloudNameHint({ provider: title })}
            </span>
          </div>
        )}
        <KeyField
          id={`${ids}-key`}
          provider={provider}
          value={key}
          onValue={setKey}
          wrong={problem !== ""}
        />
        <span role="alert" className="fm-integrations-setup-problem">
          {problem}
        </span>
        <div className="fm-forges-aside-actions">
          <Button
            type="submit"
            variant="primary"
            size="sm"
            pending={connecting}
            pendingLabel={m.integrationsSlackSetupConnecting()}
            disabled={!ready}
          >
            {m.integrationsSlackSetupConnect()}
          </Button>
          <Button variant="ghost" size="sm" disabled={connecting} onClick={onCancel}>
            {m.integrationsSignInCancel()}
          </Button>
        </div>
      </form>
    </div>
  );
}

function KeyField({
  id,
  provider,
  value,
  onValue,
  wrong,
}: {
  id: string;
  provider: CloudProvider;
  value: string;
  onValue: (value: string) => void;
  wrong: boolean;
}) {
  const title = CLOUD_NAMES[provider];
  return (
    <div className="fm-forges-field">
      <label htmlFor={id}>{m.integrationsCloudKeyField({ provider: title })}</label>
      <SecretField
        id={id}
        value={value}
        onValue={onValue}
        aria-invalid={wrong || undefined}
        aria-describedby={`${id}-stays`}
        spellCheck={false}
        autoComplete="off"
      />
      <span id={`${id}-stays`} className="fm-integrations-cloud-hint">
        {m.integrationsCloudKeyHint({ provider: title })}
      </span>
    </div>
  );
}

/** Another key in place of the one the provider refused; the account keeps its limit, projects and tasks. */
export function CloudNewKey({
  row,
  onView,
}: {
  row: CloudRow;
  onView: (view: IntegrationsView) => void;
}) {
  const ids = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const keep = async () => {
    setBusy(true);
    setProblem("");
    try {
      const request = { ask: "key" as const, id: row.id, key };
      onView((await window.infinitary.integrations.cloud(request)).view);
    } catch (caught) {
      setProblem(said(caught));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="fm-integrations-renamed fm-integrations-notice-group"
      data-integration-cloud-new-key={row.id}
      onSubmit={(event) => {
        event.preventDefault();
        if (key.trim() && !busy) void keep();
      }}
    >
      <p style={{ margin: 0 }}>{m.integrationsCloudNewKeyWords({ provider: row.name })}</p>
      <KeyField
        id={`${ids}-key`}
        provider={row.cloud.provider}
        value={key}
        onValue={setKey}
        wrong={problem !== ""}
      />
      <span role="alert" className="fm-integrations-setup-problem">
        {problem}
      </span>
      <div className="fm-forges-aside-actions">
        <Button
          type="submit"
          variant="secondary"
          size="sm"
          pending={busy}
          disabled={!key.trim() || busy}
        >
          {m.integrationsCloudNewKeySave()}
        </Button>
      </div>
    </form>
  );
}

/** An open row's own settings and the tasks running there now, over its actions. */
export function CloudRowDetail({
  row,
  onLimits,
}: {
  row: CloudRow;
  /** Saves one limit; false when it was not made, which its row then says. */
  onLimits: (limits: Partial<CloudLimits>) => Promise<boolean>;
}) {
  const { limitUsd, leaseMinutes, usedUsd, tasks } = row.cloud;
  const draft = useDraft(String(limitUsd));
  const [wrong, setWrong] = useState(false);
  const running = tasks.filter((task) => task.running);
  const commit = () => {
    const sent = draft.value;
    const usd = typedBudgetUsd(sent);
    setWrong(usd === undefined);
    if (usd === limitUsd) draft.made(sent);
    else if (usd !== undefined)
      void onLimits({ limitUsd: usd }).then((made) => made && draft.made(sent));
  };
  return (
    <div className="fm-integrations-cloud" data-integration-cloud={row.id}>
      <PolicyRow
        title={m.integrationsCloudLimit()}
        note={m.integrationsCloudLimitNote({ provider: CLOUD_NAMES[row.cloud.provider] })}
        line={m.integrationsCloudUsed({ amount: formatUsd(usedUsd) })}
        error={wrong ? m.settingsBudgetAmountWrong() : undefined}
        control={
          <span className="fm-integrations-cloud-amount">
            <span aria-hidden="true">$</span>
            <Input
              aria-label={m.integrationsCloudLimitAmount()}
              inputMode="decimal"
              autoComplete="off"
              value={draft.value}
              aria-invalid={wrong || undefined}
              onChange={(event) => {
                draft.type(event.target.value);
                setWrong(false);
              }}
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === "Enter") commit();
              }}
            />
          </span>
        }
      />
      <PolicyRow
        title={m.integrationsCloudLease()}
        note={m.integrationsCloudLeaseNote()}
        control={
          <select
            aria-label={m.integrationsCloudLease()}
            className="fm-runs-on"
            value={leaseMinutes}
            onChange={(event) => {
              const minutes = LEASE_MINUTES.find((each) => String(each) === event.target.value);
              if (minutes) void onLimits({ leaseMinutes: minutes });
            }}
          >
            {LEASE_MINUTES.map((minutes) => (
              <option key={minutes} value={minutes}>
                {m.integrationsCloudLeaseMinutes({ minutes })}
              </option>
            ))}
          </select>
        }
      />
      {running.length > 0 && (
        <div className="fm-integrations-cloud-running" data-integration-cloud-running="">
          <div>{m.integrationsCloudRunningNow()}</div>
          <ul>
            {running.map(({ task, title }) => (
              <li key={`${task} ${title}`}>
                <span className="inf-mono">{task}</span>
                <span>{title}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The one yes before projects' code goes to a provider (docs/worker-environments.md, "Cloud sandboxes"). */
export function CloudYes({
  projects,
  providers,
  busy,
  error,
  onAllow,
  onLeave,
  leaveWords,
}: {
  projects: readonly string[];
  providers: readonly string[];
  busy: boolean;
  error?: ReactNode;
  onAllow: () => void;
  /** Absent where the choice is already saved, and only the yes is left to give. */
  onLeave?: (() => void) | undefined;
  leaveWords?: string;
}) {
  return (
    <div className="fm-integrations-notice" data-cloud-yes="">
      <p className="fm-integrations-notice-lead">
        {m.integrationsCloudAllowWords({
          count: providers.length,
          projects: formatList([...projects]),
          providers: formatList([...providers]),
        })}
      </p>
      {error}
      <div className="fm-forges-aside-actions">
        <Button variant="primary" size="sm" pending={busy} data-cloud-allow="" onClick={onAllow}>
          {m.integrationsAheadAllow()}
        </Button>
        {onLeave && (
          <Button variant="ghost" size="sm" disabled={busy} onClick={onLeave}>
            {leaveWords ?? m.integrationsConfirmNotNow()}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * Asked once an account was connected or its Use on was saved, when projects
 * already in cloud sandboxes would go there too. Nothing shows for none.
 */
export function CloudAllowStep({
  row,
  busy,
  onAllow,
  onDone,
}: {
  row: CloudRow;
  busy: boolean;
  onAllow: (repoIds: string[]) => void;
  onDone: () => void;
}) {
  const [asked, setAsked] = useState<CloudProjectAsk[] | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.all([window.infinitary.projects.list(), window.infinitary.repos.list()]).then(
      ([projects, repos]) => {
        if (!live) return;
        const runsOn = new Map(repos.map((repo) => [repo.id, repo.runsOn]));
        const waiting = projectsToAllow(
          row,
          projects.map((project) => ({
            ...project,
            repos: (project.repos ?? (project.repo ? [project.repo] : [])).flatMap(({ id }) =>
              id === undefined ? [] : [{ id, runsOn: runsOn.get(id) }],
            ),
          })),
        );
        if (waiting.length) setAsked(waiting);
        else onDone();
      },
      onDone,
    );
    return () => {
      live = false;
    };
  }, [row, onDone]);
  if (!asked) return null;
  return (
    <div className="fm-connect-aside fm-forges-aside">
      <CloudYes
        projects={asked.map(({ name }) => name)}
        providers={[row.name]}
        busy={busy}
        onAllow={() => onAllow(asked.flatMap(({ repoIds }) => repoIds))}
        onLeave={onDone}
      />
    </div>
  );
}

/** The question before Remove while tasks have work there. */
export function CloudRemoveConfirm({
  row,
  onRemove,
  onCancel,
}: {
  row: CloudRow;
  onRemove: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="fm-connect-aside fm-forges-aside" data-integration-remove={row.id}>
      <p className="fm-integrations-notice-lead">
        {m.integrationsCloudRemoveWords({
          tasks: formatList(row.cloud.tasks.map(({ task, title }) => task || title)),
          provider: row.name,
        })}
      </p>
      <div className="fm-forges-aside-actions">
        <Button variant="danger" size="sm" onClick={onRemove}>
          {INTEGRATIONS_MCP_WORDS.remove}
        </Button>
        <Button variant="ghost" size="sm" autoFocus onClick={onCancel}>
          {m.integrationsSignInCancel()}
        </Button>
      </div>
    </div>
  );
}
