import * as m from "@shared/i18n/messages.generated";
import { INTEGRATIONS_WORDS, type IntegrationsView } from "@shared/integrations";
import type { RepoView } from "@shared/repos";
import { CLOUD } from "@shared/runsIn";
import type { DeviceSignIns } from "@shared/signIns";
import { type KeyboardEvent, type ReactNode, useEffect, useState } from "react";
import { openIntegrations } from "../app/shellCommands";
import { useShellStore } from "../app/store";
import { Button } from "../design";
import { isView } from "../devices/viewWords";
import { CloudYes } from "./CloudIntegration";
import { type CloudRow, cloudRows, projectClouds } from "./cloudConnections";
import { PolicyRow } from "./PolicyRow";
import { RunsOnControl, runsOnDescription } from "./RunsOn";
import { SettingError } from "./settingRows";
import { useFocusAfter } from "./UsageConnectionRow";
import { useSettingSave } from "./useSettingSave";

const ALLOW_AT = "allow";

/**
 * A project's Runs on with what Cloud sandbox needs under it (design skill
 * `components/devices/RunsOn`; docs/worker-environments.md, "Cloud
 * sandboxes"): one yes before the project's code first goes to the accounts
 * that serve it, and then where its next task goes. The accounts themselves,
 * their limits and their keys are rows of Settings → Integrations. Cloud sandbox is
 * saved only after that yes, except where no account could be asked about.
 */
export function RunsOnRows({
  repo,
  projectId,
  computers,
  here,
  error,
  onChoose,
}: {
  repo: RepoView;
  /** The project an account's Use on names. */
  projectId: string | null;
  /** Null where there are none to choose, which leaves the row out unless a cloud sandbox can be. */
  computers: readonly DeviceSignIns[] | null;
  /** Names the first mate's computer in words that say it. */
  here: (words: string) => string;
  /** Why the last choice of Runs on was not made. */
  error?: string | undefined;
  onChoose: (place: string | null) => void;
}) {
  const [asking, setAsking] = useState(false);
  const accounts = useSettingSave<IntegrationsView>(() => window.infinitary.integrations.list());
  const { apply, refresh, value: view } = accounts;
  useEffect(() => {
    void refresh();
    return window.infinitary.integrations.onChange(apply);
  }, [apply, refresh]);

  const connected = view ? cloudRows(view) : [];
  const { serving, open, asks } = projectClouds(connected, projectId, repo.id);
  const thisMac = useShellStore((s) => s.thisMac);
  // A home from before Runs on named a cloud sandbox refuses it there.
  const taken = thisMac !== null && (!isView(thisMac) || thisMac.cloudRunsOn === true);
  const offered =
    taken &&
    (connected.length > 0 || view?.addable.some(({ kind }) => kind === "cloud-sandboxes") === true);
  const saved = repo.runsOn === CLOUD;
  const chosen = asking || saved;
  // The first mate can save Cloud sandbox and never the yes, which then still waits here.
  const waits = view !== null && chosen && asks.length > 0;

  const focusAfter = useFocusAfter(() => document.body, [asking]);
  const leave = () => {
    setAsking(false);
    focusAfter("[data-runs-on]");
  };
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !asking) return;
    // The settings window closes on Escape too; here it only closes the question.
    event.preventDefault();
    event.stopPropagation();
    leave();
  };
  const allow = async () => {
    const request = {
      ask: "allow" as const,
      ids: asks.map(({ id }) => id),
      repoIds: [repo.id],
    };
    const made = await accounts.save(
      async () => (await window.infinitary.integrations.cloud(request)).view,
      undefined,
      ALLOW_AT,
    );
    if (!made) return;
    setAsking(false);
    if (!saved) onChoose(CLOUD);
    focusAfter("[data-runs-on]");
  };

  if (!computers && !offered && !chosen) return <SettingError error={error} surface="runs-on" />;
  const shown = asking ? { ...repo, runsOn: CLOUD } : repo;
  return (
    <>
      <PolicyRow
        title={m.settingsRunsOnLabel()}
        note={here(runsOnDescription(shown))}
        line={
          saved && view && !waits ? (
            <Where open={open} serving={serving} connected={connected} />
          ) : undefined
        }
        control={
          <RunsOnControl
            repo={shown}
            computers={computers ?? []}
            cloud={offered}
            onKeyDown={closeOnEscape}
            onChoose={(place) => {
              const first = place === CLOUD && asks.length > 0;
              setAsking(first);
              if (!first && place !== repo.runsOn) onChoose(place);
            }}
          />
        }
      />
      <SettingError error={error} surface="runs-on" />
      {waits && (
        // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes it from any of its own controls
        <div style={{ paddingBottom: "var(--space-3)" }} onKeyDown={closeOnEscape}>
          <CloudYes
            projects={[repo.name]}
            providers={asks.map(({ name }) => name)}
            busy={accounts.working?.includes(ALLOW_AT) === true}
            error={<SettingError error={accounts.errors?.[ALLOW_AT]} surface="cloud-allow" />}
            onAllow={() => void allow()}
            onLeave={saved ? undefined : leave}
            leaveWords={m.integrationsSignInCancel()}
          />
        </div>
      )}
    </>
  );
}

/** Where the next task goes, or what keeps it from going anywhere, with the way to change either. */
function Where({
  open,
  serving,
  connected,
}: {
  open: readonly CloudRow[];
  serving: readonly CloudRow[];
  connected: readonly CloudRow[];
}): ReactNode {
  const refused = serving.find((row) => !row.paused);
  const words = open.length
    ? open
        .map(({ name }) => name)
        .reduce((first, next) => m.settingsRunsInCloudThen({ first, next }))
    : refused
      ? m.integrationsCloudNewKeyWords({ provider: refused.name })
      : serving.length
        ? m.settingsRunsInCloudPaused()
        : connected.length
          ? m.settingsRunsInCloudNotServed()
          : m.settingsRunsInCloudNone();
  return (
    <span data-runs-on-cloud="">
      {words}{" "}
      <Button variant="ghost" size="sm" data-runs-on-integrations="" onClick={openIntegrations}>
        {INTEGRATIONS_WORDS.title}
      </Button>
    </span>
  );
}
