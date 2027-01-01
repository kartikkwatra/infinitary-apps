import { formatDate } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { SECRETS_WORDS } from "@shared/secrets";
import {
  AUTOMATIC_SIGN_IN_NOTICE,
  type SavedSignIn,
  type SavedSignInsView,
  SIGN_IN_RULE_LABEL,
} from "@shared/taskBrowser";
import { useEffect } from "react";
import { useShellStore } from "../app/store";
import { Button } from "../design";
import { useFirstMateName, useHereAs } from "../devices/useFirstMatePlace";
import "./secrets.css";
import { ROW_GAP, SECTION_GAP, SectionLabel, SettingError } from "./settingRows";
import { rowAt, type SettingDraw } from "./settingSave";
import { useSettingSave } from "./useSettingSave";

/**
 * The signed-in sites each computer keeps for task browsers
 * (docs/task-browser.md, "Signed-in sites"; the design skill's
 * `components/cards/TaskBrowser`, "Signed-in sites"): one row per site, with
 * when the captain signed in, the rule for later tasks and Remove, this
 * Mac's first, then one list per computer that runs work. Shown only where
 * this Mac keeps task browsers, so a host with no browser engine draws
 * nothing here.
 *
 * It sits last in Settings → Secrets on every window, its one place
 * (`secretsTabOf`).
 */

/** "signed in today", "signed in yesterday" or "signed in Oct 1": when the captain signed in. */
export function savedWhen(at: number, now: number): string {
  const date = new Date(at);
  const day = new Date(now);
  if (date.toDateString() === day.toDateString()) return m.settingsWebsiteSignInsSavedToday();
  day.setDate(day.getDate() - 1);
  if (date.toDateString() === day.toDateString()) return m.settingsWebsiteSignInsSavedYesterday();
  return m.settingsWebsiteSignInsSavedOn({
    date: formatDate(date, { month: "short", day: "numeric" }),
  });
}

export const WEBSITE_SIGN_INS_WORDS = {
  get empty() {
    return m.settingsWebsiteSignInsEmpty();
  },
} as const;

/** Where a signed-in site is kept: this Mac, or a computer that runs work by its id. */
export type SignInPlace = { deviceId?: string };

/** One site's place in the writer, or `EVERY_SITE`'s, on the computer that keeps it. */
export const placeOf = (site: string, deviceId?: string) => `${deviceId ?? ""}/${site}`;

const drawSites =
  (
    { deviceId }: SignInPlace,
    change: (sites: SavedSignIn[]) => SavedSignIn[],
  ): SettingDraw<SavedSignInsView | null> =>
  (view) => {
    const keptAt = (keeper: string | undefined, sites: SavedSignIn[]) =>
      keeper === deviceId ? change(sites) : sites;
    return (
      view && {
        ...view,
        signIns: keptAt(undefined, view.signIns),
        computers: view.computers?.map((computer) => ({
          ...computer,
          signIns: keptAt(computer.deviceId, computer.signIns),
        })),
      }
    );
  };

/** A change the home answers with its own words when it was not made. */
const done = async (answer: Promise<{ ok: true } | { ok: false; text: string }>) => {
  const made = await answer;
  if (!made.ok) throw new Error(made.text);
};

function SignInList({
  label,
  signIns,
  empty,
  now,
  errorOf,
  onRemove,
  onAutomatic,
}: {
  label: string;
  signIns: readonly SavedSignIn[];
  empty: string;
  now: number;
  errorOf: (site: string) => string | undefined;
  onRemove: (site: string) => void;
  onAutomatic?: (signIn: SavedSignIn, automatic: boolean) => void;
}) {
  return (
    <ul aria-label={label} className="fm-settings-list fm-site-list">
      {signIns.length === 0 ? (
        <li
          data-website-sign-ins-empty=""
          style={{
            padding: "var(--space-3) var(--space-4)",
            fontSize: "var(--text-sm)",
            color: "var(--fg-3)",
          }}
        >
          {empty}
        </li>
      ) : (
        signIns.map((signIn) => {
          const name = <span className="fm-site-name">{signIn.site}</span>;
          const saved = (
            <span className="fm-site-saved" data-website-sign-in-saved="">
              {savedWhen(signIn.savedAt, now)}
            </span>
          );
          const rule = signIn.automatic ? m.cardBrowserRuleAutomatic() : m.cardBrowserRuleAsk();
          const controls = (
            <>
              {onAutomatic && (
                <label
                  className="fm-site-select"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "var(--space-2)",
                    fontSize: "var(--text-xs)",
                    color: "var(--fg-2)",
                  }}
                >
                  {SIGN_IN_RULE_LABEL}
                  <select
                    data-website-sign-in-rule=""
                    value={signIn.automatic ? "automatic" : "ask"}
                    disabled={!signIn.id}
                    onChange={(event) => onAutomatic(signIn, event.target.value === "automatic")}
                    style={{
                      font: "inherit",
                      color: "var(--fg-1)",
                      background: "var(--bg-2)",
                      border: "1px solid var(--field-line, var(--line-2))",
                      borderRadius: "var(--radius-s)",
                      padding: "var(--space-1) var(--space-2)",
                    }}
                  >
                    <option value="ask">{m.cardBrowserRuleAsk()}</option>
                    <option value="automatic">{m.cardBrowserRuleAutomatic()}</option>
                  </select>
                </label>
              )}
              <Button variant="secondary" size="sm" onClick={() => onRemove(signIn.site)}>
                {m.settingsWebsiteSignInsRemove()}
              </Button>
            </>
          );
          return (
            <li key={signIn.site} data-website-sign-in={signIn.site}>
              <details>
                <summary className="fm-settings-list-line">
                  <span className="fm-site-identity">
                    {name}
                    {saved}
                  </span>
                  <span className="fm-site-rule">{rule}</span>
                </summary>
                <div className="fm-site-controls fm-settings-list-body">{controls}</div>
              </details>
              {errorOf(signIn.site) && (
                <div style={{ padding: "0 var(--space-4) var(--space-3)" }}>
                  <SettingError error={errorOf(signIn.site)} surface="website-sign-in" />
                </div>
              )}
            </li>
          );
        })
      )}
    </ul>
  );
}

/** A computer's Remove all, as a place beside its sites. */
const EVERY_SITE = "*";

/**
 * A computer's Remove all, under its list: it signs that computer out of
 * every site, listed or not, so it shows with an empty list too.
 */
function RemoveAll({
  computer,
  busy,
  error,
  onRemoveAll,
}: {
  computer: string;
  busy: boolean;
  error: string | undefined;
  onRemoveAll: () => void;
}) {
  return (
    <div
      data-website-sign-ins-remove-all=""
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: "var(--space-3)",
        marginTop: "var(--space-2)",
      }}
    >
      <span style={{ flex: 1, fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>
        {m.settingsWebsiteSignInsRemoveAllHint({ computer })}
      </span>
      <Button variant="secondary" size="sm" pending={busy} onClick={onRemoveAll}>
        {m.settingsWebsiteSignInsRemoveAll()}
      </Button>
      {error && (
        <div style={{ flexBasis: "100%" }}>
          <SettingError error={error} surface="website-sign-ins" />
        </div>
      )}
    </div>
  );
}

export function WebsiteSignInsSectionView({
  view,
  now,
  working,
  errors,
  onRemove,
  onAutomatic,
  onRemoveAll,
}: {
  view: SavedSignInsView | null;
  now: number;
  /** The places (`placeOf`) of the changes under way that the list does not show. */
  working?: readonly string[] | undefined;
  /** Why a change was not made, by its place. */
  errors?: Readonly<Record<string, string>> | undefined;
  onRemove: (site: string, place: SignInPlace) => void;
  onAutomatic?: (signIn: SavedSignIn, automatic: boolean, place: SignInPlace) => void;
  /** Remove all on one computer: it signs out of every site, listed or not. */
  onRemoveAll?: (place: SignInPlace) => void;
}) {
  const here = useHereAs();
  const firstMateName = useFirstMateName();
  const thisComputer = firstMateName ?? m.placeThisComputer();
  if (!view?.available) return null;
  const computers = view.computers ?? [];
  const errorOf = (deviceId?: string) => (site: string) => errors?.[placeOf(site, deviceId)];
  const removingAll = (deviceId?: string) =>
    working?.includes(placeOf(EVERY_SITE, deviceId)) ?? false;
  const any = view.signIns.length > 0 || computers.some((one) => one.signIns.length > 0);
  const label = SECRETS_WORDS.signedInSites;
  const heading = (words: string) => (
    <div
      style={{
        fontSize: "var(--text-xs)",
        color: "var(--fg-2)",
        margin: "var(--space-3) 0 var(--space-2)",
      }}
    >
      {words}
    </div>
  );
  return (
    <div data-website-sign-ins="" tabIndex={-1} style={{ marginTop: SECTION_GAP, outline: "none" }}>
      <SectionLabel>{label}</SectionLabel>
      <div
        style={{
          fontSize: "var(--text-sm)",
          color: "var(--fg-2)",
          marginTop: -4,
          marginBottom: ROW_GAP,
        }}
      >
        {m.settingsWebsiteSignInsStorage()}
      </div>
      {computers.length > 0 &&
        heading(
          // This computer takes its own heading: a language bends it where it leaves a name alone.
          firstMateName
            ? m.settingsWebsiteSignInsOn({ computer: firstMateName })
            : m.settingsWebsiteSignInsOnHere(),
        )}
      <SignInList
        label={label}
        signIns={view.signIns}
        empty={WEBSITE_SIGN_INS_WORDS.empty}
        now={now}
        errorOf={errorOf()}
        onRemove={(site) => onRemove(site, {})}
        {...(onAutomatic
          ? { onAutomatic: (signIn, automatic) => onAutomatic(signIn, automatic, {}) }
          : {})}
      />
      {onRemoveAll && (
        <RemoveAll
          computer={thisComputer}
          busy={removingAll()}
          error={errorOf()(EVERY_SITE)}
          onRemoveAll={() => onRemoveAll({})}
        />
      )}
      {computers.map((computer) => (
        <div key={computer.deviceId} data-website-sign-ins-computer={computer.deviceId}>
          {heading(m.settingsWebsiteSignInsOn({ computer: computer.name }))}
          <SignInList
            label={m.settingsWebsiteSignInsOn({ computer: computer.name })}
            signIns={computer.signIns}
            empty={
              computer.unreachable
                ? m.settingsWebsiteSignInsUnreachable({ computer: computer.name })
                : WEBSITE_SIGN_INS_WORDS.empty
            }
            now={now}
            errorOf={errorOf(computer.deviceId)}
            onRemove={(site) => onRemove(site, { deviceId: computer.deviceId })}
            {...(onAutomatic && !computer.browserDisabled
              ? {
                  onAutomatic: (signIn, automatic) =>
                    onAutomatic(signIn, automatic, { deviceId: computer.deviceId }),
                }
              : {})}
          />
          {onRemoveAll && (
            <RemoveAll
              computer={computer.name}
              busy={removingAll(computer.deviceId)}
              error={errorOf(computer.deviceId)(EVERY_SITE)}
              onRemoveAll={() => onRemoveAll({ deviceId: computer.deviceId })}
            />
          )}
        </div>
      ))}
      {any && (
        <p style={{ color: "var(--fg-3)", fontSize: "var(--text-xs)" }}>
          {here(AUTOMATIC_SIGN_IN_NOTICE)}
        </p>
      )}
    </div>
  );
}

export function WebsiteSignInsSection() {
  const disabled = useShellStore((s) => s.browserDisabled);
  const { value, errors, working, refresh, send } = useSettingSave<SavedSignInsView | null>(() =>
    window.infinitary.browser.signIns(),
  );
  useEffect(() => {
    void refresh();
    return window.infinitary.policy?.onWorkerChange?.(() => void refresh());
  }, [refresh]);
  return (
    <WebsiteSignInsSectionView
      view={value}
      now={Date.now()}
      working={working}
      errors={errors}
      onRemove={(site, where) =>
        void send(
          () => done(window.infinitary.browser.removeSignIn(site, where.deviceId)),
          drawSites(where, (sites) => sites.filter((one) => one.site !== site)),
          rowAt(placeOf(site, where.deviceId), "remove"),
        )
      }
      {...(!disabled
        ? {
            onAutomatic: (signIn, automatic, where) => {
              const { site, id } = signIn;
              if (!id) return;
              void send(
                () =>
                  done(
                    window.infinitary.browser.allowAutomaticSignIn(
                      site,
                      id,
                      automatic,
                      where.deviceId,
                    ),
                  ),
                drawSites(where, (sites) =>
                  sites.map((one) =>
                    one.site === site ? { ...one, automatic: automatic || undefined } : one,
                  ),
                ),
                rowAt(placeOf(site, where.deviceId), "automatic"),
              );
            },
          }
        : {})}
      // It signs out of sites the list does not hold too, so the button says it is working.
      onRemoveAll={(where) =>
        void send(
          () => done(window.infinitary.browser.removeAllSignIns(where.deviceId)),
          undefined,
          placeOf(EVERY_SITE, where.deviceId),
        )
      }
    />
  );
}
