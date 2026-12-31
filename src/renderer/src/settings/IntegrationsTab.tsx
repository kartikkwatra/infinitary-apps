import type { AutomationList, AutomationRule } from "@shared/automation";
import {
  CLOUD_NAMES,
  CLOUD_PROVIDERS,
  type CloudProvider,
  cloudProviderSchema,
} from "@shared/cloudSandboxes";
import { DISCORD_APPLICATIONS_PAGE, DISCORD_NAME } from "@shared/discord";
import { hostOfSignInKey } from "@shared/forgeAccounts";
import { isServerIntegration } from "@shared/forgeKinds";
import type { ForgeSignInView, ForgesView } from "@shared/forges";
import { formatList } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import {
  INTEGRATION_KIND_NAMES,
  INTEGRATION_NOTICES,
  INTEGRATIONS_BROWSER_SIGN_IN_WORDS,
  INTEGRATIONS_MCP_WORDS,
  INTEGRATIONS_SIGN_IN_HOST,
  INTEGRATIONS_WORDS,
  type IntegrationKind,
  type IntegrationMcpAdd,
  type IntegrationPlacesView,
  type IntegrationSettingsPatch,
  type IntegrationSignInConsent,
  type IntegrationsView,
  type IntegrationView,
  integrationRenameWords,
  MCP_SIGN_IN_PICKS,
  NOTICE_ACCEPTED,
} from "@shared/integrations";
import type { RepoView } from "@shared/repos";
import type { KeptOutsideData } from "@shared/savedOutsideData";
import { SLACK_NAME } from "@shared/slack";
import { isXAddress, X_CONNECTED_APPS_PAGE, X_CONSOLE_PAGE, X_NAME } from "@shared/x";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChipLead } from "../accounts/BrandMark";
import { choicesForUseOn, UseOnPanel, useUseOnProjects } from "../accounts/UseOnPanel";
import { useShellStore } from "../app/store";
import { Button } from "../design";
import { focusWithRing } from "../design/focus";
import { useFirstMateName } from "../devices/useFirstMatePlace";
import { googleUpdateThereWords, isView } from "../devices/viewWords";
import { AccountRemoval, projectsUsing } from "./AccountRemoval";
import { messageOf } from "./automationParts";
import {
  CloudAllowStep,
  CloudNewKey,
  CloudRemoveConfirm,
  CloudRowDetail,
  CloudSetup,
} from "./CloudIntegration";
import { CommitsAs } from "./CommitsAs";
import { ComputerGroup } from "./ComputerGroup";
import { cloudRows, drawFirst, drawLimits, isCloudRow } from "./cloudConnections";
import { landOnForge } from "./forgeLanding";
import { IntegrationActions } from "./IntegrationActions";
import { InboxDeleteRow, InboxSection } from "./IntegrationInbox";
import { IntegrationKeys } from "./IntegrationKeys";
import { IntegrationRow, type IntegrationRowPlace } from "./IntegrationRow";
import { IntegrationNoticeAside, ReturnPaste } from "./IntegrationSignInAsides";
import {
  drawEnabled,
  drawForgotten,
  drawGroupRule,
  drawNotNow,
  drawPaused,
  drawRemoved,
  drawRule,
  drawUseOn,
  drawYou,
  INBOX_AT,
  INBOX_LINK_AT,
  rowErrors,
  useIntegrationAsks,
} from "./integrationPresses";
import { splitIntegrations } from "./integrationSplit";
import "./integrations.css";
import { appReadExecutor } from "../plugins/reads/appExecutor";
import { DeviceForgeRows } from "./DeviceForgeRows";
import { DiscordRowDetail, DiscordSetup } from "./DiscordSetup";
import { ForgeSignInStep, HostChip, plusIcon, useForgeHostSignIn } from "./ForgeSection";
import { GoogleClientSetup, googleClientState, useGoogleReturnCheck } from "./GoogleClientSetup";
import {
  GOOGLE_ADD,
  type GoogleAt,
  GoogleOtherAccount,
  GoogleRemoveConfirm,
  needsSetup,
  useGoogleAim,
} from "./GoogleRowAsides";
import { McpAddForm, type McpFormWait, McpSignInWait, takeMcpFormAttempt } from "./McpAddForm";
import { McpCommandEditor } from "./McpCommandEditor";
import { type McpLeftover, mcpLeftover, mcpLeftoverWords } from "./mcpLeftover";
import { OutsideDataRow } from "./OutsideDataRow";
import { PrivateSitesSection } from "./PrivateSitesSection";
import { SlackSetup } from "./SlackSetup";
import { LABEL_GAP, ROW_GAP, SECTION_GAP, SectionLabel, SettingError } from "./settingRows";
import { allSaid, rowAt, type SettingDraw } from "./settingSave";
import { useSettingSave } from "./useSettingSave";
import { XSetup } from "./XSetup";
import "../accounts/connectChips.css";
import "./forges.css";

/**
 * Settings -> Integrations (docs/integrations.md; design skill
 * `components/integrations/IntegrationRow`): what the first mate and the
 * crew reach outside the person's projects, one row per connection signed
 * in as the person. A row's chevron opens its actions, each with what it
 * does and its rule, and a switch that turns it off; its menu checks the
 * sign-in now, pauses it, or signs out and removes it. The chips at the
 * foot connect a kind not yet connected, and add an MCP server: its form
 * takes a name and what the server runs, connects, and opens the new row
 * on the tools the server listed (INF-781, the captain's q7: trust the
 * server's list and show it after).
 *
 * GitHub is the first kind, and its sign-in is the forge's device flow
 * (`docs/forge.md`): this tab starts it, shows the code, and follows the
 * `inf:forges` push for how it ends, as Settings -> Projects did before the
 * sign-in moved here (INF-775, the captain's q2). Under the connections, each
 * other computer that runs work has its own GitHub row, for its own clones
 * and pushes, with its Sign in, its code and its Sign out
 * (`DeviceForgeRows.tsx`); Settings -> Projects holds no sign-in. Google signs in in the
 * person's browser (`integrations.signIn`), after its notice: what
 * Infinitary uses from Google and where it goes, which the
 * person accepts before anything is asked of Google (INF-949). While the
 * app waits for the browser to come back, an aside says so, opens the page
 * again or cancels, and the new row opens once it is back. The Infinitary
 * Inbox, Infinitary's own integration, has its own box under the
 * connections (the captain's reply on INF-1214, moved by INF-1474): what
 * it is and a switch, off until the person turns it on
 * (docs/integrations.md, "The inbox"); on, it shows the line a program
 * runs to send a note, a link for the short name, and whether a rule tells
 * the first mate, which turning the inbox on first adds and turns on (the
 * captain's word on INF-1214). The switch is the inbox's pause, and its
 * delete is in the Data section (INF-1567, the captain's direction C). The
 * Data section at the foot holds the deletes of what the first mate and
 * crew read, Delete Google content whether or not Google is
 * connected, and the inbox's notes while it is kept (the captain:
 * "maybe all data deletion stuff gets put into another "Data" section at
 * the bottom of the integrations tab"). Every change here goes through the
 * same channels the first mate's `app_change` lines reach.
 */

const EMPTY: IntegrationsView = { integrations: [], addable: [] };
const NO_FORGES: ForgesView = { signIns: [], hosts: [], flow: null, ended: null };

const NO_PLACES: IntegrationPlacesView = { places: [], tasks: [] };
/** What belongs to no row, whose refusal stands at the top. */
const SECTION = "";
/** The rows read again behind a press, which no control shows. */
const READ_AT = "read";
/** The two presses on an MCP server's sign-in waiting for the browser. */
const PAGE_AGAIN_AT = "sign-in-page";
const PAGE_CANCEL_AT = "sign-in-cancel";

const keyPress = (slot: string, saving: boolean) => `${saving ? "key" : "key-remove"} ${slot}`;

/** `googleOnly` draws Google's rows, chip and asides alone, as the phone layout's Integrations does. */
export function IntegrationsTab({ googleOnly = false }: { googleOnly?: boolean } = {}) {
  const thisMac = useShellStore((s) => s.thisMac);
  const saved = useSettingSave<IntegrationsView>(() => window.infinitary.integrations.list());
  const { apply, refresh, save, orSay } = saved;
  const writing = useRef(false);
  writing.current = saved.saving;
  // A view answered outside the writer is not taken while a press is out, so the rows are read once that one ends.
  const take = useCallback(
    (next: IntegrationsView) => {
      if (writing.current)
        void save(() => window.infinitary.integrations.list(), undefined, READ_AT);
      else apply(next);
    },
    [apply, save],
  );
  const [forges, setForges] = useState<ForgesView>(NO_FORGES);
  const [loaded, setLoaded] = useState(false);
  const view = (loaded && saved.value) || EMPTY;
  const homeView = saved.saved ?? EMPTY;
  const [open, setOpen] = useState<string | null>(null);
  /**
   * The row whose Use on picker is open (docs/integrations.md, "Use on"),
   * and the row just added, whose picker opens once if its service already
   * had a connection.
   */
  const [useOnOpen, setUseOnOpen] = useState<string | null>(null);
  const [askUseOn, setAskUseOn] = useState<string | null>(null);
  const useOnProjects = useUseOnProjects();
  const [editing, setEditing] = useState<{ id: string; trigger: HTMLButtonElement } | null>(null);
  const [starting, setStarting] = useState(false);
  const [adding, setAdding] = useState(false);
  const addChip = useRef<HTMLButtonElement>(null);
  const slackChip = useRef<HTMLButtonElement>(null);
  const xChip = useRef<HTMLButtonElement>(null);
  const discordChip = useRef<HTMLButtonElement>(null);
  /** What the MCP form opens with - a pick, or a card's server - and whether it connects at once. */
  const [mcpPreset, setMcpPreset] = useState<{ server: IntegrationMcpAdd; go: boolean } | null>(
    null,
  );
  const mcpForm = useRef(0);
  /** Slack's setup takes the MCP form's place, with the name a card asked for (docs/integrations.md, "Slack"). */
  const [slackSetup, setSlackSetup] = useState<{ name?: string } | null>(null);
  /** X's setup, in the form's place as Slack's is (docs/integrations.md, "X"). */
  const [xSetup, setXSetup] = useState<{ name?: string } | null>(null);
  /**
   * Discord's setup, in the form's place as X's is (docs/integrations.md,
   * "Discord"), with the row it connected once Connect went through.
   */
  const [discordSetup, setDiscordSetup] = useState<{ connected?: string } | null>(null);
  /** A cloud sandbox provider's form, in the form's place as Discord's is (docs/integrations.md, "Cloud sandboxes"). */
  const [cloudSetup, setCloudSetup] = useState<CloudProvider | null>(null);
  /** The cloud row just connected, or whose Use on was just saved: projects already in cloud sandboxes are asked about. */
  const [cloudAllowing, setCloudAllowing] = useState<string | null>(null);
  const cloudAllowed = useCallback(() => setCloudAllowing(null), []);
  /** The cloud row whose Remove waits for its answer, since tasks work there. */
  const [cloudRemoving, setCloudRemoving] = useState<string | null>(null);
  /** A Discord row was removed here: its token works until the person resets it in Discord. */
  const [discordRemoved, setDiscordRemoved] = useState(false);
  /** An X row was removed here: X keeps the app's access until the person removes it there. */
  const [xRemoved, setXRemoved] = useState(false);
  /** A web MCP server just removed or signed in again here, whose service may still list Infinitary. */
  const [leftover, setLeftover] = useState<McpLeftover | null>(null);
  /**
   * Where an MCP server's sign-in waits for the browser: the form that
   * connected, by its key and the server's name, or the row signing in
   * again, by its id.
   */
  const [mcpWait, setMcpWait] = useState<McpFormWait | string | null>(null);
  const mcpWaitNow = useRef(mcpWait);
  mcpWaitNow.current = mcpWait;
  const asks = useIntegrationAsks();
  const { ask, say } = asks;
  const asking = (at: string) => asks.working.includes(at);
  const error = asks.errors[SECTION];
  const setError = useCallback((words: string | null) => say(SECTION, words), [say]);
  /** The kind whose sign-in waits for the person's browser. */
  const [browser, setBrowser] = useState<IntegrationKind | null>(null);
  const browserRun = useRef(0);
  /** The kind whose notice is open, and what had the focus when it opened. */
  const [notice, setNotice] = useState<IntegrationKind | null>(null);
  const noticeFrom = useRef<HTMLElement | null>(null);
  /** Google's own-client setup is open (docs/integrations.md, "Google"). */
  const [setup, setSetup] = useState(false);
  const google = useGoogleAim(view);
  const { googleAt, aimedGoogle, aimGoogle, removing, setRemoving, returnRow } = google;
  const { setReturnRow, googleRows, googleAddClient, googleClient, googleRowAt } = google;
  const { googleAdd, googleHere, inFoot } = google;
  const hostSignIn = useForgeHostSignIn();
  const pending = useShellStore((s) => s.pendingForgeSignIn);
  /** Remove asked of one of several accounts on a host that projects use. */
  const [forgeRemoving, setForgeRemoving] = useState<{
    id: string;
    account: ForgeSignInView;
    projects: RepoView[];
  } | null>(null);
  // The words from outside this build keeps for a while, deleted in the Data section below.
  const [kept, setKept] = useState<readonly KeptOutsideData[]>([]);
  // The rules on the inbox, so its box says whether one tells the first mate; null until read.
  const [inboxRules, setInboxRules] = useState<AutomationRule[] | null>(null);
  const firstMateName = useFirstMateName();
  const ids = useId();
  // Always allow here's places and open tasks' yeses, read again after every change of the
  // connections, since a rule change, Off or a replaced connection ends places.
  const savedPlaces = useSettingSave<IntegrationPlacesView>(() =>
    window.infinitary.integrations.places(),
  );
  const { apply: applyPlaces, refresh: refreshPlaces } = savedPlaces;
  const places = savedPlaces.value ?? NO_PLACES;
  const connections = homeView.integrations;
  useEffect(() => {
    if (!loaded) return;
    if (!connections.length) applyPlaces(NO_PLACES);
    // An older home has no such request; its Settings then lists no places, as it keeps none.
    else void refreshPlaces();
  }, [connections, loaded, applyPlaces, refreshPlaces]);

  useEffect(() => {
    let live = true;
    void Promise.all([refresh(true), window.infinitary.forges.list()]).then(([, nextForges]) => {
      if (!live) return;
      setForges(nextForges);
      setLoaded(true);
    });
    const offIntegrations = window.infinitary.integrations.onChange(apply);
    const offForges = window.infinitary.forges.onChange(setForges);
    return () => {
      live = false;
      offIntegrations();
      offForges();
    };
  }, [apply, refresh]);

  useEffect(
    () =>
      appReadExecutor().subscribe(
        "automation.list",
        {},
        {
          onValue: (value) => {
            const list = value as AutomationList;
            // Unreadable is not empty: the box says nothing it cannot tell.
            if (list.state !== "ready") return;
            setInboxRules(
              list.rules.filter(
                (rule) => rule.spec.kind === "event" && rule.spec.integration === "inbox",
              ),
            );
          },
          onError: () => {},
        },
      ),
    [],
  );

  // Read again as rows come and go: a kind's own label shows only while a row fences under it (X's).
  const rowIds = connections.map((row) => row.id).join(" ");
  useEffect(() => {
    let live = true;
    void rowIds;
    void window.infinitary.retention
      .scope()
      .then(({ kept }) => {
        if (live) setKept(kept ?? []);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [rowIds]);

  // A row's own account signs in again under its own key; Add GitHub signs in another.
  const signIn = useCallback(
    (target: string = INTEGRATIONS_SIGN_IN_HOST) => {
      setError(null);
      setStarting(true);
      void window.infinitary.forges
        .signIn(target)
        .catch(() => undefined)
        .finally(() => setStarting(false));
    },
    [setError],
  );

  // A sign-in in the browser: a second one ends the first, whose answer is
  // then nobody's, and so does Cancel.
  const signInInBrowser = useCallback(
    (kind: IntegrationKind, consent?: IntegrationSignInConsent) => {
      const run = ++browserRun.current;
      setError(null);
      setBrowser(kind);
      const target = kind === "google" ? aimedGoogle().target : undefined;
      window.infinitary.integrations
        .signIn(kind, consent, target)
        .then(({ id, view: next }) => {
          if (browserRun.current !== run) return;
          setBrowser(null);
          take(next);
          setEditing(null);
          setOpen(id);
          setAskUseOn(id);
        })
        .catch((caught: unknown) => {
          if (browserRun.current !== run) return;
          setBrowser(null);
          setError(caught instanceof Error ? caught.message : String(caught));
        });
    },
    [aimedGoogle, take, setError],
  );
  // A kind with a notice shows it first (INF-949): its page opens only on
  // the notice's accept, and Cancel, or leaving the tab, asks nothing.
  // `fromSetup` keeps the control that opened Google's setup as the one
  // Cancel returns to, since what has the focus by then is the setup's own.
  const startBrowserSignIn = useCallback(
    (kind: IntegrationKind, fromSetup = false) => {
      if (!INTEGRATION_NOTICES[kind]) {
        signInInBrowser(kind);
        return;
      }
      setError(null);
      if (!fromSetup)
        noticeFrom.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setNotice(kind);
    },
    [signInInBrowser, setError],
  );
  const acceptNotice = (kind: IntegrationKind) => {
    setNotice(null);
    signInInBrowser(kind, NOTICE_ACCEPTED);
  };
  const focusOpener = (kind: IntegrationKind) => {
    // Keeping or removing a client replaces the control that opened its setup:
    // the Set up Google chip and the sign-in chip by each other, a row's Set up
    // again by its next step.
    const row = view.integrations.find((integration) =>
      kind === "google" ? integration.id === aimedGoogle().place : integration.kind === kind,
    );
    const back = noticeFrom.current?.isConnected
      ? noticeFrom.current
      : row
        ? (document.querySelector<HTMLElement>(
            `[data-integration-row="${CSS.escape(row.id)}"] .fm-forges-action button`,
          ) ??
          document.querySelector<HTMLElement>(`[data-integration-toggle="${CSS.escape(row.id)}"]`))
        : document.querySelector<HTMLElement>(`[data-forge-chip="${kind}"]`);
    back?.focus();
  };
  const cancelNotice = (kind: IntegrationKind) => {
    setNotice(null);
    focusOpener(kind);
  };
  // `fromNotice` keeps the control that opened the notice as the one Cancel returns to.
  const openSetup = useCallback(
    (fromNotice = false) => {
      setError(null);
      setNotice(null);
      if (!fromNotice)
        noticeFrom.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setSetup(true);
    },
    [setError],
  );
  const beginSignIn = useCallback(
    (kind: IntegrationKind, at?: GoogleAt) => {
      if (kind === "google" && at) aimGoogle(at);
      const place = aimedGoogle().place;
      const client =
        place === null
          ? view.addable.find((entry) => entry.kind === "google")?.client
          : view.integrations.find((row) => row.id === place)?.client;
      if (kind === "google" && needsSetup(client)) openSetup();
      else startBrowserSignIn(kind);
    },
    [view, aimedGoogle, aimGoogle, openSetup, startBrowserSignIn],
  );
  const cancelSetup = () => {
    setSetup(false);
    focusOpener("google");
  };
  const removeClient = () => {
    setError(null);
    return window.infinitary.integrations
      .forgetClient("google")
      .then((next) => {
        take(next);
        openSetup(true);
      })
      .catch((caught: unknown) => setError(messageOf(caught)));
  };
  const setupKept = (next: IntegrationsView) => {
    take(next);
    setSetup(false);
    startBrowserSignIn("google", true);
  };
  // The page again, for the sign-in waiting now: a kind with a notice waits
  // only once its notice was accepted, so the accept still stands.
  const signInAgain = (kind: IntegrationKind) =>
    signInInBrowser(kind, INTEGRATION_NOTICES[kind] ? NOTICE_ACCEPTED : undefined);
  const cancelBrowser = () => {
    browserRun.current++;
    setBrowser(null);
    void window.infinitary.integrations.cancelSignIn().then(take);
  };
  const openMcpForm = useCallback(
    (preset: { server: IntegrationMcpAdd; go: boolean } | null) => {
      setError(null);
      // The form it replaces may still wait on its own sign-in, whose page
      // names another server: the new form offers Connect rather than the old
      // server's wait (INF-8837), and that attempt alone ends, never one
      // another window or a retry started since. An older home names no
      // attempt, so its sign-in goes on until the person ends it. A blank form
      // names no server yet, so the wait goes on until the person picks one.
      if (typeof mcpWaitNow.current === "object") setMcpWait(null);
      const attempt = preset ? takeMcpFormAttempt() : undefined;
      if (attempt)
        void window.infinitary.integrations.cancelSignIn({ attempt }).then(take, () => undefined);
      mcpForm.current++;
      setMcpPreset(preset);
      setSlackSetup(null);
      setXSetup(null);
      setDiscordSetup(null);
      setCloudSetup(null);
      setAdding(true);
    },
    [take, setError],
  );
  // Slack's setup opens in the form's place, with the form's own wait.
  const openSlackSetup = useCallback(
    (asked: { name?: string }) => {
      openMcpForm(null);
      setSlackSetup(asked);
    },
    [openMcpForm],
  );
  const openXSetup = useCallback(
    (asked: { name?: string }) => {
      openMcpForm(null);
      setXSetup(asked);
    },
    [openMcpForm],
  );
  const openDiscordSetup = useCallback(() => {
    openMcpForm(null);
    setDiscordSetup({});
  }, [openMcpForm]);
  const openCloudSetup = useCallback(
    (provider: CloudProvider) => {
      openMcpForm(null);
      setCloudSetup(provider);
    },
    [openMcpForm],
  );
  // A signed-out MCP server signs in again in the browser; its row waits meanwhile.
  const mcpSignInAgain = (integration: IntegrationView) => {
    const { id } = integration;
    // Read before the sign-in: a row's first sign-in leaves no earlier entry behind.
    const left = mcpLeftover(integration, "signed-in-again");
    setMcpWait(id);
    void ask(rowAt(id, "sign-in"), () =>
      window.infinitary.integrations.signInAgain(id).then((next) => {
        take(next);
        if (left) setLeftover(left);
      }),
    ).finally(() => setMcpWait((current) => (current === id ? null : current)));
  };
  // Read at render, so a form's own callbacks keep its key after it is replaced.
  const mcpFormKey = mcpForm.current;
  // The panel acts on the attempt it shows; an older home names none.
  const shown = view.signingIn;
  const shownAttempt = shown?.attempt ? { attempt: shown.attempt } : undefined;
  // On a computer that controls a first mate, a return this computer could
  // not hand over is pasted instead (docs/view.md, "A sign-in that returns to
  // the first mate's computer").
  const returning =
    isView(thisMac) && thisMac.signInReturn ? { mac: thisMac, ...thisMac.signInReturn } : null;
  const pageAt = (press: string) => `${press} ${shown?.attempt ?? ""}`;
  const mcpSignInWait = mcpWait !== null && shown && (
    <>
      <McpSignInWait
        signingIn={shown}
        paste={returning && <ReturnPaste key={returning.id} {...returning} name={shown.name} />}
        working={
          asking(pageAt(PAGE_CANCEL_AT)) ? "cancel" : asking(pageAt(PAGE_AGAIN_AT)) ? "again" : null
        }
        onAgain={() =>
          void ask(pageAt(PAGE_AGAIN_AT), () =>
            window.infinitary.integrations.openSignInPage(shownAttempt).then(take),
          )
        }
        onCancel={() =>
          void ask(pageAt(PAGE_CANCEL_AT), () =>
            window.infinitary.integrations.cancelSignIn(shownAttempt).then(take),
          )
        }
      />
      <SettingError
        error={allSaid(asks.errors[pageAt(PAGE_AGAIN_AT)], asks.errors[pageAt(PAGE_CANCEL_AT)])}
      />
    </>
  );
  // A form's wait shows only its own attempt's page.
  const formWait =
    typeof mcpWait === "object" &&
    mcpWait?.form === mcpFormKey &&
    shown &&
    (shown.attempt === undefined ? shown.name === mcpWait.name : shown.attempt === mcpWait.attempt)
      ? mcpSignInWait
      : null;

  const formSigningIn = (attempt: Omit<McpFormWait, "form"> | null) =>
    setMcpWait((current) =>
      attempt !== null
        ? { form: mcpFormKey, ...attempt }
        : typeof current === "object" && current?.form === mcpFormKey
          ? null
          : current,
    );
  const formAdded = (id: string) => {
    // A replaced form's late addition leaves the form that replaced it open.
    if (mcpForm.current !== mcpFormKey) return;
    setAdding(false);
    setEditing(null);
    setOpen(id);
    setAskUseOn(id);
  };
  // A second account of a service asks once where to use it, as a new AI account does.
  useEffect(() => {
    if (askUseOn === null) return;
    const added = view.integrations.find((integration) => integration.id === askUseOn);
    if (!added) return;
    setAskUseOn(null);
    if (added.several && added.takesUseOn) setUseOnOpen(added.id);
  }, [askUseOn, view.integrations]);
  const formCancel = () => {
    setAdding(false);
    if (cloudSetup) {
      document.querySelector<HTMLElement>(`[data-integration-cloud-chip="${cloudSetup}"]`)?.focus();
      return;
    }
    (slackSetup
      ? slackChip
      : xSetup
        ? xChip
        : discordSetup
          ? discordChip
          : addChip
    ).current?.focus();
  };

  // A card's Discord (`settingsItem` "discord") opens Discord's setup; nothing starts before Connect.
  const discordArrival = useShellStore((s) =>
    s.settingsItem?.section === "integrations" && /^discord(\?|$)/.test(s.settingsItem.item)
      ? s.settingsItem.item
      : null,
  );
  useEffect(() => {
    if (!discordArrival || !loaded) return;
    useShellStore.getState().clearSettingsItem();
    openDiscordSetup();
  }, [discordArrival, loaded, openDiscordSetup]);
  // A card's cloud sandbox provider (`settingsItem` "cloud-sandboxes?provider=…") opens its form.
  const cloudArrival = useShellStore((s) =>
    s.settingsItem?.section === "integrations" && /^cloud-sandboxes(\?|$)/.test(s.settingsItem.item)
      ? s.settingsItem.item
      : null,
  );
  useEffect(() => {
    if (!cloudArrival || !loaded) return;
    useShellStore.getState().clearSettingsItem();
    const asked = new URLSearchParams(cloudArrival.slice("cloud-sandboxes".length));
    const provider = cloudProviderSchema.safeParse(asked.get("provider"));
    if (provider.success) openCloudSetup(provider.data);
  }, [cloudArrival, loaded, openCloudSetup]);
  // A card's MCP server (`settingsItem` "mcp?name=…&runs=…") opens the form
  // filled in; connecting stays the captain's press.
  const mcpArrival = useShellStore((s) =>
    s.settingsItem?.section === "integrations" && /^mcp(\?|$)/.test(s.settingsItem.item)
      ? s.settingsItem.item
      : null,
  );
  useEffect(() => {
    if (!mcpArrival || !loaded) return;
    useShellStore.getState().clearSettingsItem();
    const asked = new URLSearchParams(mcpArrival.slice("mcp".length));
    openMcpForm({
      server: { name: asked.get("name") ?? "", runs: asked.get("runs") ?? "" },
      go: false,
    });
  }, [mcpArrival, loaded, openMcpForm]);
  // A card's Slack (`settingsItem` "slack?name=…") opens Slack's setup; nothing starts before Connect.
  const slackArrival = useShellStore((s) =>
    s.settingsItem?.section === "integrations" && /^slack(\?|$)/.test(s.settingsItem.item)
      ? s.settingsItem.item
      : null,
  );
  useEffect(() => {
    if (!slackArrival || !loaded) return;
    useShellStore.getState().clearSettingsItem();
    const name = new URLSearchParams(slackArrival.slice("slack".length)).get("name");
    openSlackSetup(name ? { name } : {});
  }, [slackArrival, loaded, openSlackSetup]);
  // A card's X (`settingsItem` "x?name=…") opens X's setup; nothing starts before Connect.
  const xArrival = useShellStore((s) =>
    s.settingsItem?.section === "integrations" && /^x(\?|$)/.test(s.settingsItem.item)
      ? s.settingsItem.item
      : null,
  );
  useEffect(() => {
    if (!xArrival || !loaded) return;
    useShellStore.getState().clearSettingsItem();
    const name = new URLSearchParams(xArrival.slice("x".length)).get("name");
    openXSetup(name ? { name } : {});
  }, [xArrival, loaded, openXSetup]);

  // A card's "Sign in to GitHub" lands here with the sign-in to start, so
  // the code is on screen when the tab opens; a card's Google sign-in opens
  // Google's notice, or its setup while no client of the person's is kept,
  // and the notice's accept opens Google's page.
  useEffect(() => {
    const github = pending ? hostOfSignInKey(pending) === INTEGRATIONS_SIGN_IN_HOST : false;
    if (!loaded || (!github && pending !== "google")) return;
    if (github && pending) {
      useShellStore.getState().clearPendingForgeSignIn();
      landOnForge({ host: INTEGRATIONS_SIGN_IN_HOST });
      // A sign-in through GitHub CLI is signed in again in GitHub CLI; its row says so.
      // A card for one of several accounts names its key, which signs that account in again.
      const row = forges.signIns.find((entry) => (entry.key ?? entry.host) === pending);
      if (row?.way !== "cli") signIn(pending);
      return;
    }
    useShellStore.getState().clearPendingForgeSignIn();
    const kind =
      view.addable.find((entry) => entry.kind === pending)?.kind ??
      view.integrations.find((row) => row.kind === pending)?.kind;
    // A card's Google sign-in names no account: the first row, or the next account with none.
    const first = view.integrations.find((row) => row.kind === "google");
    if (kind) beginSignIn(kind, kind === "google" && first ? googleRowAt(first.id) : GOOGLE_ADD);
  }, [pending, loaded, signIn, view, forges, beginSignIn, googleRowAt]);

  // Only the home can add the inbox, which is on when the answer comes back.
  const turnOnInbox = () =>
    void save(
      async () => (await window.infinitary.integrations.signIn("inbox")).view,
      undefined,
      INBOX_AT,
    );
  const configure = (
    id: string,
    patch: IntegrationSettingsPatch,
    draw: SettingDraw<IntegrationsView>,
    at: string,
  ) => save(() => window.infinitary.integrations.configure(id, patch), draw, at);
  const pause = (id: string, paused: boolean, at = rowAt(id, "pause")) =>
    void configure(id, { paused }, drawPaused(id, paused), at);
  // One return check, for the Google row whose step was pressed last.
  const googleRow = googleRows.find((row) => row.id === returnRow) ?? googleRows[0];
  const googleState = googleRow && googleClientState(googleRow.client, googleRow.health);
  const googleReturn = useGoogleReturnCheck(googleState, async () => {
    if (googleRow) take(await window.infinitary.integrations.check(googleRow.id));
  });
  // Whether the other account can be added is the home's to say; letting it go is drawn at once.
  const answerOther = (row: string, add: boolean) => {
    const answer = () => window.infinitary.integrations.answerOtherAccount("google", add);
    if (!add) {
      void save(async () => (await answer()).view, drawNotNow, rowAt(row, "other"));
      return;
    }
    void ask(rowAt(row, "other"), async () => {
      const { id, view: next } = await answer();
      if (id) setOpen(id);
      take(next);
    });
  };
  const remove = async (integration: IntegrationView) => {
    setRemoving(null);
    const made = await save(
      () => window.infinitary.integrations.remove(integration.id),
      drawRemoved(integration.id),
      rowAt(integration.id, "remove"),
    );
    if (!made) return;
    if (integration.kind === "mcp" && integration.runs && isXAddress(integration.runs))
      setXRemoved(true);
    if (integration.kind === "discord") setDiscordRemoved(true);
    const left = mcpLeftover(integration, "removed");
    if (left) setLeftover(left);
  };

  // The tasks' work comes home before the row goes, which can take long and can be refused.
  const removeCloud = (id: string) => {
    setCloudRemoving(null);
    void ask(rowAt(id, "remove"), () => window.infinitary.integrations.remove(id).then(take));
  };

  const github = forges.signIns.find((row) => row.host === INTEGRATIONS_SIGN_IN_HOST);
  const flowHere = (forges.flow ?? forges.ended)?.host === INTEGRATIONS_SIGN_IN_HOST;
  const aside = flowHere && (
    <ForgeSignInStep
      view={{
        ...forges,
        hosts: [{ host: INTEGRATIONS_SIGN_IN_HOST, name: "GitHub" }, ...forges.hosts],
      }}
      onRetry={() => signIn()}
      githubCli={forges.githubCli === true}
    />
  );
  const browserAside = browser && (
    <div className="fm-connect-aside fm-forges-aside" data-integration-signing-in={browser}>
      <div style={{ fontSize: "var(--text-sm)", color: "var(--fg-2)" }}>
        {INTEGRATIONS_BROWSER_SIGN_IN_WORDS.waiting(INTEGRATION_KIND_NAMES[browser])}
      </div>
      {browser === "google" && googleClient?.kept && (
        <div
          data-integration-sign-in-hint=""
          style={{ fontSize: "var(--text-sm)", color: "var(--fg-3)" }}
        >
          {m.integrationsGoogleSignInHint()}
        </div>
      )}
      {returning && !returning.caught && (
        <ReturnPaste key={returning.id} {...returning} name={INTEGRATION_KIND_NAMES[browser]} />
      )}
      <div className="fm-forges-aside-actions">
        <Button variant="secondary" size="sm" onClick={() => signInAgain(browser)}>
          {INTEGRATIONS_BROWSER_SIGN_IN_WORDS.again}
        </Button>
        <Button variant="ghost" size="sm" onClick={cancelBrowser}>
          {INTEGRATIONS_BROWSER_SIGN_IN_WORDS.cancel}
        </Button>
      </div>
    </div>
  );
  const noticeRow = view.integrations.find((row) => row.id === googleAt.place);
  const clientChangeable =
    googleClient?.kept === true && (!noticeRow || noticeRow.health === "needs_reauth");
  const noticeWords = notice && INTEGRATION_NOTICES[notice];
  const noticeAside = notice && noticeWords && (
    <IntegrationNoticeAside
      kind={notice}
      notice={noticeWords}
      {...(notice === "google" && isView(thisMac) && thisMac.returnsNeedUpdateThere
        ? { there: googleUpdateThereWords(thisMac) }
        : {})}
      onAccept={() => acceptNotice(notice)}
      onCancel={() => cancelNotice(notice)}
      {...(notice === "google" && clientChangeable
        ? {
            onReplaceClient: () => openSetup(true),
            ...(googleAt.place === null && (!isView(thisMac) || thisMac.forgetClient === true)
              ? { onRemoveClient: removeClient }
              : {}),
          }
        : {})}
    />
  );

  const setupAside = setup && (
    <GoogleClientSetup
      refused={googleClient?.refused !== undefined}
      {...(googleAt.target ? { target: googleAt.target } : {})}
      onKept={setupKept}
      onCancel={cancelSetup}
    />
  );

  const { codeHosts, connections: others, inbox } = splitIntegrations(view.integrations);
  // The first mate's computer as its group and its rows name it: this computer here, its name on a computer that controls it.
  const homeName = firstMateName ?? m.placeThisComputer();
  // This computer takes its own phrase: a language bends it where it leaves a name alone.
  const homeWhere = firstMateName
    ? m.placeOn({ computer: firstMateName })
    : m.placeOnThisComputer();
  const hostNames = [...new Set(codeHosts.map((integration) => integration.name))];
  const githubAddable = view.addable.find((entry) => entry.kind === "github");
  /** A host's open sign-in names no account, so of its rows one draws it: the one to sign in again, else the last. */
  const drawsSignIn = (integration: IntegrationView) => {
    const onHost = codeHosts.filter(
      (row) => row.kind === integration.kind && row.host === integration.host,
    );
    const drawn = onHost.find((row) => row.health === "needs_reauth") ?? onHost.at(-1);
    return drawn?.id === integration.id;
  };

  const connectionBlock = (integration: IntegrationView, place: IntegrationRowPlace) => {
    const client =
      integration.kind === "google"
        ? googleClientState(integration.client, integration.health)
        : undefined;
    const returning = client !== undefined && integration.id === googleRow?.id;
    const other =
      integration.kind === "google" && view.otherAccount?.connection === integration.id
        ? view.otherAccount
        : undefined;
    // One row per account: a host with several names each row's account by its login.
    const forgeHost =
      integration.host || integration.kind === "github"
        ? (integration.host ?? INTEGRATIONS_SIGN_IN_HOST)
        : undefined;
    const onHost = forges.signIns.filter((row) => row.host === forgeHost);
    const forge =
      onHost.length > 1
        ? (onHost.find((row) => row.login !== null && row.login === integration.account) ??
          onHost.find((row) => (row.key ?? row.host) === forgeHost))
        : onHost[0];
    return (
      <div key={integration.id} {...(forge ? { "data-forge-block": "" } : {})}>
        <IntegrationRow
          integration={integration}
          place={place}
          client={client}
          onClient={
            (client?.next === "open" || client?.next === "turn-on") && client.link
              ? () => {
                  setReturnRow(integration.id);
                  googleReturn.pressed(client);
                  void window.infinitary.app.openExternal(client.link ?? "");
                }
              : client?.next === "sign-in-again"
                ? () => beginSignIn(integration.kind, googleRowAt(integration.id))
                : () => {
                    aimGoogle(googleRowAt(integration.id));
                    openSetup();
                  }
          }
          way={forge?.way}
          clientChecking={returning && googleReturn.checking}
          open={open === integration.id}
          busy={
            integration.kind === "github"
              ? starting
              : integration.kind === "mcp"
                ? mcpWait === integration.id
                : browser === integration.kind && googleHere(integration.kind, integration.id)
          }
          working={
            asking(rowAt(integration.id, "check")) ||
            asking(rowAt(integration.id, "remove")) ||
            // Until its page is known, the wait under the row has nothing to show yet.
            (mcpWait === integration.id && !shown)
          }
          onToggle={() => {
            setEditing(null);
            setOpen((current) => (current === integration.id ? null : integration.id));
          }}
          onEditCommand={
            integration.runsRevision && integration.runs && editing?.id !== integration.id
              ? (trigger) => {
                  setEditing({ id: integration.id, trigger });
                  setOpen(integration.id);
                }
              : undefined
          }
          onSignIn={
            integration.kind === "github"
              ? () => signIn(forge?.key ?? INTEGRATIONS_SIGN_IN_HOST)
              : integration.kind === "mcp"
                ? () => mcpSignInAgain(integration)
                : integration.kind === "discord"
                  ? // A bot signs in again with a new token, pasted in the field under its row.
                    () =>
                      document
                        .querySelector<HTMLInputElement>(
                          `[data-integration-discord-new-token="${CSS.escape(integration.id)}"]`,
                        )
                        ?.focus()
                  : integration.host
                    ? () => hostSignIn.connect(integration.host ?? "")
                    : () =>
                        beginSignIn(
                          integration.kind,
                          integration.kind === "google" ? googleRowAt(integration.id) : undefined,
                        )
          }
          onCheck={() =>
            void ask(rowAt(integration.id, "check"), () =>
              window.infinitary.integrations.check(integration.id).then(take),
            )
          }
          onPause={(paused) => pause(integration.id, paused)}
          onFirst={
            integration.cloud && cloudRows(view)[0]?.id !== integration.id
              ? () =>
                  void save(
                    async () =>
                      (
                        await window.infinitary.integrations.cloud({
                          ask: "first",
                          id: integration.id,
                        })
                      ).view,
                    drawFirst(integration.id),
                    rowAt(integration.id, "first"),
                  )
              : undefined
          }
          onRemove={() => {
            if (integration.cloud) {
              if (integration.cloud.tasks.length) setCloudRemoving(integration.id);
              else removeCloud(integration.id);
              return;
            }
            // Removing a Google account deletes the Google content read through every one, so
            // with another Google row standing the remove waits for its confirm.
            if (integration.kind === "google" && googleRows.length > 1) {
              setRemoving(integration.id);
              return;
            }
            // One of several code-host accounts that projects use asks first where they go.
            if (forge && onHost.length > 1 && forge.projects > 0) {
              void ask(rowAt(integration.id, "remove"), async () => {
                const using = projectsUsing(forge, await window.infinitary.repos.list());
                if (using.length === 0) void remove(integration);
                else setForgeRemoving({ id: integration.id, account: forge, projects: using });
              });
              return;
            }
            void remove(integration);
          }}
          useOn={
            integration.takesUseOn
              ? {
                  projects: choicesForUseOn(useOnProjects, integration.useOn),
                  onOpen: () => setUseOnOpen(integration.id),
                }
              : undefined
          }
        />
        {rowErrors(integration.id, saved.errors, savedPlaces.errors, asks.errors).map((words) => (
          <SettingError key={words} error={words} />
        ))}
        {useOnOpen === integration.id && integration.takesUseOn && (
          <UseOnPanel
            account={integration.name}
            useOn={integration.useOn}
            offer={{
              projects: choicesForUseOn(useOnProjects, integration.useOn),
              // The write's own refusal rejects, so the picker stays open with its words.
              onSave: (projects) => {
                const at = `use-on:${integration.id}`;
                const draw = drawUseOn(integration.id, projects);
                const saved = orSay(configure(integration.id, { useOn: projects }, draw, at), at);
                return integration.cloud
                  ? saved.then(() => setCloudAllowing(integration.id))
                  : saved;
              },
            }}
            onClose={() => setUseOnOpen(null)}
          />
        )}
        {forgeRemoving?.id === integration.id && forge && (
          <AccountRemoval
            account={forgeRemoving.account}
            others={onHost.filter(
              (row): row is typeof row & { user: string } =>
                !!row.user && row.user !== forgeRemoving.account.user,
            )}
            projects={forgeRemoving.projects}
            onDone={() => {
              setForgeRemoving(null);
              void remove(integration);
            }}
            onCancel={() => setForgeRemoving(null)}
          />
        )}
        {isCloudRow(integration) && integration.health === "needs_reauth" && (
          <CloudNewKey row={integration} onView={take} />
        )}
        {isCloudRow(integration) && cloudRemoving === integration.id && (
          <CloudRemoveConfirm
            row={integration}
            onRemove={() => removeCloud(integration.id)}
            onCancel={() => {
              setCloudRemoving(null);
              document
                .querySelector<HTMLElement>(
                  `[data-integration-toggle="${CSS.escape(integration.id)}"]`,
                )
                ?.focus();
            }}
          />
        )}
        {isCloudRow(integration) &&
          cloudAllowing === integration.id &&
          askUseOn !== integration.id &&
          useOnOpen !== integration.id && (
            <CloudAllowStep
              row={integration}
              busy={asking(rowAt(integration.id, "allow"))}
              onAllow={(repoIds) =>
                void ask(rowAt(integration.id, "allow"), async () => {
                  const request = { ask: "allow" as const, ids: [integration.id], repoIds };
                  take((await window.infinitary.integrations.cloud(request)).view);
                  setCloudAllowing(null);
                })
              }
              onDone={cloudAllowed}
            />
          )}
        {isCloudRow(integration) && open === integration.id && (
          <CloudRowDetail
            row={integration}
            onLimits={(limits) =>
              save(
                async () =>
                  (
                    await window.infinitary.integrations.cloud({
                      ask: "limits",
                      id: integration.id,
                      limits,
                    })
                  ).view,
                drawLimits(integration.id, limits),
                rowAt(integration.id, Object.keys(limits).join()),
              )
            }
          />
        )}
        {integration.kind === "discord" && (
          <DiscordRowDetail
            integration={integration}
            onView={take}
            onYou={(member) => {
              const at = `you:${integration.id}`;
              const request = { ask: "you" as const, id: integration.id, member };
              return orSay(
                save(
                  async () => (await window.infinitary.integrations.discord(request)).view,
                  drawYou(integration.id, member),
                  at,
                ),
                at,
              );
            }}
          />
        )}
        {integration.outOfCredits && (
          <p className="fm-integrations-renamed" data-integration-out-of-credits={integration.id}>
            {m.integrationsXOutOfCredits()}{" "}
            <Button
              variant="ghost"
              size="sm"
              data-integration-x-billing={integration.id}
              onClick={() => void window.infinitary.app.openExternal(X_CONSOLE_PAGE)}
            >
              {m.integrationsXSetupOpenPage()}
            </Button>
          </p>
        )}
        {(integration.held || integration.blocked) && (
          <p className="fm-integrations-renamed" data-integration-held={integration.id}>
            {!integration.blocked
              ? m.integrationsMcpHeldDetail()
              : integration.kind === "google"
                ? m.integrationsGoogleBlockedDetail()
                : m.integrationsMcpBlockedDetail()}
          </p>
        )}
        {integration.renamed && (
          <p className="fm-integrations-renamed" data-integration-renamed={integration.id}>
            {integrationRenameWords(integration.renamed)}
          </p>
        )}
        {client && (
          <p className="fm-integrations-renamed" data-integration-client-detail={integration.id}>
            {(returning ? googleReturn.detail : undefined) ?? client.detail}
          </p>
        )}
        {integration.kind === "google" && (
          <p
            className="fm-integrations-renamed"
            role="status"
            aria-live="polite"
            data-integration-client-cleared={integration.id}
          >
            {returning ? googleReturn.cleared : ""}
          </p>
        )}
        {removing === integration.id && (
          <GoogleRemoveConfirm
            integration={integration}
            onRemove={() => void remove(integration)}
            onCancel={() => setRemoving(null)}
          />
        )}
        {other && (
          <GoogleOtherAccount
            integration={integration}
            other={other}
            adding={asking(rowAt(integration.id, "other"))}
            onAnswer={(add) => answerOther(integration.id, add)}
          />
        )}
        {open === integration.id &&
          editing?.id === integration.id &&
          integration.runsRevision &&
          integration.runs && (
            <McpCommandEditor
              runs={integration.runs}
              revision={integration.runsRevision}
              onClose={() => {
                setEditing(null);
                focusWithRing(editing.trigger);
              }}
              onSave={async (runs, expected) => {
                const next = await window.infinitary.integrations.configure(integration.id, {
                  runs,
                  expected,
                });
                if (!next.refreshPending) take(next);
                setError(next.refreshPending ? m.integrationsMcpEditRefreshPending() : null);
              }}
            />
          )}
        {open === integration.id && (
          <IntegrationActions
            integration={integration}
            places={places}
            onForget={(action, scope) =>
              void savedPlaces.save(
                () => window.infinitary.integrations.forgetPlace(integration.id, action, scope),
                drawForgotten(integration.id, action, scope),
                rowAt(integration.id, `forget/${action}/${scope}`),
              )
            }
            onRule={(name, allowed) =>
              void save(
                () =>
                  window.infinitary.integrations.rule(
                    integration.id,
                    name,
                    allowed,
                    integration.runsRevision,
                  ),
                drawRule(integration.id, name, allowed),
                rowAt(integration.id, `rule/${name}`),
              )
            }
            onAction={(name, enabled) =>
              void configure(
                integration.id,
                { actions: { [name]: enabled } },
                drawEnabled(integration.id, name, enabled),
                rowAt(integration.id, `on/${name}`),
              )
            }
            onGroupRule={(effect, allowed) =>
              void save(
                () =>
                  window.infinitary.integrations.groupRule(
                    integration.id,
                    effect,
                    allowed,
                    integration.runsRevision,
                  ),
                drawGroupRule(integration.id, effect, allowed),
                rowAt(integration.id, `group/${effect}`),
              )
            }
          />
        )}
        {open === integration.id && forge?.way === "cli" && (
          // The app's git keeps its own sign-ins from crewmates; GitHub CLI's stays readable to them.
          <p className="fm-integrations-runs" data-integration-cli-reach={integration.id}>
            {m.settingsIntegrationsCliCrewReach()}
          </p>
        )}
        {open === integration.id &&
          integration.kind === "mcp" &&
          integration.runs &&
          editing?.id !== integration.id && (
            // The whole command, which the row's line never draws: it can hold a key's name or a path.
            <p className="fm-integrations-runs inf-mono" data-integration-runs={integration.id}>
              {integration.runs}
            </p>
          )}
        {open === integration.id && integration.secrets && (
          <IntegrationKeys
            integration={integration}
            working={(slot, saving) => asking(rowAt(integration.id, keyPress(slot, saving)))}
            // Never through the rows' ordered writer: a typed key is sent at the press, not kept waiting.
            onSave={(slot, value) =>
              void ask(rowAt(integration.id, keyPress(slot, value !== null)), () =>
                window.infinitary.integrations.secret(integration.id, slot, value).then(take),
              )
            }
          />
        )}
        {forge && <CommitsAs connection={forge} hostName={integration.name} where={homeWhere} />}
        {integration.host && drawsSignIn(integration) && hostSignIn.asideFor(integration.host)}
        {integration.kind === "github" && drawsSignIn(integration) && aside}
        {integration.kind === "google" && googleAt.place === integration.id && setupAside}
        {notice === integration.kind && googleHere(notice, integration.id) && noticeAside}
        {browser === integration.kind && googleHere(browser, integration.id) && browserAside}
        {mcpWait === integration.id && mcpSignInWait && (
          <div className="fm-connect-aside fm-forges-aside">{mcpSignInWait}</div>
        )}
      </div>
    );
  };

  const homeFoot = (githubAddable ||
    hostSignIn.hasChips ||
    hostSignIn.footOpen ||
    (!github && aside)) && (
    <>
      {(githubAddable || hostSignIn.hasChips) && (
        <div className="fm-connect-chips" data-connect-chips="foot">
          {githubAddable && (
            <span data-integration-add="github" style={{ display: "contents" }}>
              <HostChip
                host={{ host: INTEGRATIONS_SIGN_IN_HOST, name: githubAddable.name }}
                busy={starting || forges.flow?.host === INTEGRATIONS_SIGN_IN_HOST}
                onConnect={() => signIn()}
              />
            </span>
          )}
          {hostSignIn.chips}
        </div>
      )}
      {hostSignIn.foot}
      {!github && aside}
    </>
  );

  const connectionKinds = view.addable.filter(
    (entry) =>
      !isServerIntegration(entry.kind) &&
      entry.kind !== "inbox" &&
      entry.kind !== "github" &&
      entry.kind !== "discord" &&
      entry.kind !== "cloud-sandboxes",
  );
  const cloudAddable = view.addable.some((entry) => entry.kind === "cloud-sandboxes");
  const discordAddable = view.addable.some((entry) => entry.kind === "discord");
  const mcpAddable = view.addable.some((entry) => entry.kind === "mcp");
  const xOffered = !isView(thisMac) || thisMac.xIntegration === true;
  const connectionsFootOpen =
    connectionKinds.length > 0 ||
    discordAddable ||
    cloudAddable ||
    adding ||
    (setup && googleAt.place === null) ||
    (notice !== null && inFoot(notice)) ||
    (browser !== null && inFoot(browser));

  const googleKind = connectionKinds.find((entry) => entry.kind === "google");
  const googleChip = googleKind && needsSetup(googleAddClient) && (
    <button
      type="button"
      className="fm-connect-chip"
      data-forge-chip="google"
      aria-expanded={setup && googleAt.place === null}
      disabled={browser === "google"}
      onClick={() => {
        aimGoogle(googleAdd());
        openSetup();
      }}
    >
      {plusIcon}
      <span>{googleKind.name}</span>
    </button>
  );

  if (googleOnly)
    return (
      <section
        data-integrations=""
        style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}
      >
        <SettingError error={error} />
        {others
          .filter((integration) => integration.kind === "google")
          .map((integration) => connectionBlock(integration, { where: homeWhere }))}
        {googleKind && (
          <div className="fm-connect-chips" data-connect-chips="connections">
            {googleChip || (
              <HostChip
                host={{ host: "google", name: googleKind.name }}
                busy={browser === "google" && googleHere("google", null)}
                onConnect={() => beginSignIn("google", googleAdd())}
              />
            )}
          </div>
        )}
        {googleAt.place === null && setupAside}
        {notice === "google" && inFoot(notice) && noticeAside}
        {browser === "google" && inFoot(browser) && browserAside}
      </section>
    );

  return (
    <section
      data-integrations=""
      style={{ display: "flex", flexDirection: "column", gap: ROW_GAP }}
    >
      <div>
        <div style={{ fontSize: "var(--text-md)", color: "var(--fg-1)", fontWeight: 500 }}>
          {INTEGRATIONS_WORDS.title}
        </div>
        {codeHosts.length + others.length > 0 && (
          <div style={{ fontSize: "var(--text-sm)", color: "var(--fg-3)", marginTop: LABEL_GAP }}>
            {INTEGRATIONS_WORDS.intro}
          </div>
        )}
      </div>
      <SettingError error={error} />
      {/* Each computer's own sign-ins where projects live, the first mate's computer first (docs/forge.md, "A computer's own sign-in"). */}
      <section
        className="fm-forges-box"
        data-integrations-list=""
        data-forge-places=""
        aria-labelledby={`${ids}-places`}
      >
        <div className="fm-private-sites-head">
          <div id={`${ids}-places`} className="fm-integrations-inbox-title">
            {m.settingsIntegrationsPlacesTitle()}
          </div>
          {codeHosts.length > 0 && (
            <p className="fm-integrations-door-lead">{m.settingsIntegrationsPlacesLead()}</p>
          )}
        </div>
        <ComputerGroup
          id="home"
          quiet={codeHosts.length === 0}
          label={homeName}
          line={
            hostNames.length > 0
              ? m.settingsIntegrationsHomeLine({
                  count: hostNames.length,
                  hosts: formatList(hostNames),
                })
              : m.settingsIntegrationsHomeLineNone()
          }
          foot={homeFoot}
        >
          {codeHosts.map((integration) =>
            connectionBlock(integration, { codeHost: true, where: homeWhere }),
          )}
        </ComputerGroup>
        <DeviceForgeRows />
      </section>
      <section
        className="fm-forges-box"
        data-integrations-connections=""
        aria-labelledby={`${ids}-connections`}
      >
        <div className="fm-private-sites-head">
          <div id={`${ids}-connections`} className="fm-integrations-inbox-title">
            {m.settingsIntegrationsConnectionsTitle()}
          </div>
          {others.length > 0 && (
            <p className="fm-integrations-door-lead">{m.settingsIntegrationsConnectionsLead()}</p>
          )}
        </div>
        {others.map((integration) => connectionBlock(integration, { where: homeWhere }))}
        {discordRemoved && (
          <p className="fm-integrations-renamed" role="status" data-integration-discord-removed="">
            {m.integrationsDiscordRemoved()}{" "}
            <Button
              variant="ghost"
              size="sm"
              data-integration-discord-portal-removed=""
              onClick={() => void window.infinitary.app.openExternal(DISCORD_APPLICATIONS_PAGE)}
            >
              {m.integrationsDiscordOpenPortal()}
            </Button>
          </p>
        )}
        {xRemoved && (
          <p className="fm-integrations-renamed" role="status" data-integration-x-removed="">
            {m.integrationsXRemoved()}{" "}
            <Button
              variant="ghost"
              size="sm"
              data-integration-x-connected-apps=""
              onClick={() => void window.infinitary.app.openExternal(X_CONNECTED_APPS_PAGE)}
            >
              {m.integrationsXOpenConnectedApps()}
            </Button>
          </p>
        )}
        {leftover && (
          <p
            className="fm-integrations-renamed"
            role="status"
            data-integration-mcp-leftover={leftover.after}
          >
            {mcpLeftoverWords(leftover)}
          </p>
        )}
        {connectionsFootOpen && (
          <div className="fm-forges-add">
            {(connectionKinds.length > 0 || discordAddable) && (
              <div className="fm-connect-chips" data-connect-chips="connections">
                {connectionKinds.map((kind) => (
                  <span
                    key={kind.kind}
                    data-integration-add={kind.kind}
                    style={{ display: "contents" }}
                  >
                    {kind.kind === "mcp" ? (
                      <button
                        ref={addChip}
                        type="button"
                        className="fm-connect-chip"
                        aria-label={INTEGRATIONS_MCP_WORDS.title}
                        aria-expanded={
                          adding &&
                          slackSetup === null &&
                          xSetup === null &&
                          discordSetup === null &&
                          cloudSetup === null
                        }
                        onClick={() => openMcpForm(null)}
                      >
                        {plusIcon}
                        <span>{INTEGRATIONS_MCP_WORDS.add}</span>
                      </button>
                    ) : kind.kind === "google" && googleChip ? (
                      googleChip
                    ) : (
                      <HostChip
                        host={{ host: kind.kind, name: kind.name }}
                        busy={browser === kind.kind && googleHere(kind.kind, null)}
                        onConnect={() =>
                          beginSignIn(kind.kind, kind.kind === "google" ? googleAdd() : undefined)
                        }
                      />
                    )}
                  </span>
                ))}
                {/* A pick stays after the first account; another one asks for its own name first. */}
                {mcpAddable &&
                  MCP_SIGN_IN_PICKS.map((pick) => (
                    <button
                      key={pick.runs}
                      type="button"
                      className="fm-connect-chip"
                      data-integration-mcp-pick={pick.name}
                      aria-label={m.integrationsMcpAdd({ name: pick.name })}
                      onClick={() =>
                        openMcpForm(
                          view.integrations.some(
                            (row) => row.kind === "mcp" && row.runs === pick.runs,
                          )
                            ? { server: { name: "", runs: pick.runs }, go: false }
                            : { server: pick, go: true },
                        )
                      }
                    >
                      <ChipLead name={pick.name} plus={plusIcon} />
                      <span>{pick.name}</span>
                    </button>
                  ))}
                {/* Slack signs in only with the team's own app; a second workspace adds another row. */}
                {mcpAddable && (!isView(thisMac) || thisMac.mcpOwnApps === true) && (
                  <button
                    ref={slackChip}
                    type="button"
                    className="fm-connect-chip"
                    data-integration-slack=""
                    aria-label={m.integrationsMcpAdd({ name: SLACK_NAME })}
                    aria-expanded={adding && slackSetup !== null}
                    onClick={() => openSlackSetup({})}
                  >
                    {plusIcon}
                    <span>{SLACK_NAME}</span>
                  </button>
                )}
                {/* X signs in only with the person's own app; another account adds another row. */}
                {mcpAddable && xOffered && (
                  <button
                    ref={xChip}
                    type="button"
                    className="fm-connect-chip"
                    data-integration-x=""
                    aria-label={m.integrationsMcpAdd({ name: X_NAME })}
                    aria-expanded={adding && xSetup !== null}
                    onClick={() => openXSetup({})}
                  >
                    {plusIcon}
                    <span>{X_NAME}</span>
                  </button>
                )}
                {/* Discord connects a bot of the person's own; another bot adds another row. */}
                {discordAddable && (
                  <button
                    ref={discordChip}
                    type="button"
                    className="fm-connect-chip"
                    data-integration-discord=""
                    aria-label={m.integrationsMcpAdd({ name: DISCORD_NAME })}
                    aria-expanded={adding && discordSetup !== null}
                    onClick={openDiscordSetup}
                  >
                    {plusIcon}
                    <span>{m.integrationsDiscordChip()}</span>
                  </button>
                )}
              </div>
            )}
            {cloudAddable && (
              <>
                <div id={`${ids}-cloud`} className="fm-integrations-chips-label">
                  {m.integrationsCloudHeading()}
                </div>
                {/* biome-ignore lint/a11y/useSemanticElements: a run of chips, named by the line over it */}
                <div
                  role="group"
                  className="fm-connect-chips"
                  data-connect-chips="cloud"
                  aria-labelledby={`${ids}-cloud`}
                >
                  {CLOUD_PROVIDERS.map((provider) => (
                    <button
                      key={provider}
                      type="button"
                      className="fm-connect-chip"
                      data-integration-cloud-chip={provider}
                      aria-label={m.integrationsMcpAdd({ name: CLOUD_NAMES[provider] })}
                      aria-expanded={adding && cloudSetup === provider}
                      onClick={() => openCloudSetup(provider)}
                    >
                      <ChipLead name={CLOUD_NAMES[provider]} plus={plusIcon} />
                      <span>{m.integrationsCloudChip({ provider: CLOUD_NAMES[provider] })}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
            {adding && cloudSetup && (
              <CloudSetup
                key={mcpForm.current}
                provider={cloudSetup}
                named={cloudRows(view).some((row) => row.cloud.provider === cloudSetup)}
                onAdded={(id, next) => {
                  take(next);
                  formAdded(id);
                  setCloudAllowing(id);
                }}
                onCancel={formCancel}
              />
            )}
            {adding && slackSetup && (
              <SlackSetup
                key={mcpForm.current}
                name={slackSetup.name}
                attempts={!isView(thisMac) || thisMac.signInAttempts === true}
                waiting={formWait}
                onSigningIn={formSigningIn}
                onAdded={formAdded}
                onCancel={formCancel}
              />
            )}
            {adding && xSetup && (
              <XSetup
                key={mcpForm.current}
                name={xSetup.name}
                kept={view.integrations
                  .filter((row) => row.kind === "mcp" && row.runs && isXAddress(row.runs))
                  .map((row) => ({ id: row.id, name: row.name }))}
                attempts={!isView(thisMac) || thisMac.signInAttempts === true}
                waiting={formWait}
                onSigningIn={formSigningIn}
                onAdded={formAdded}
                onCancel={formCancel}
              />
            )}
            {adding && discordSetup && (
              <DiscordSetup
                key={mcpForm.current}
                connected={view.integrations.find((row) => row.id === discordSetup.connected)}
                onAdded={(id, next) => {
                  take(next);
                  setDiscordSetup({ connected: id });
                }}
                onView={take}
                onDone={() => {
                  const connected = discordSetup.connected;
                  setAdding(false);
                  setDiscordSetup(null);
                  if (connected) setOpen(connected);
                  else discordChip.current?.focus();
                }}
              />
            )}
            {adding && !slackSetup && !xSetup && !discordSetup && !cloudSetup && (
              <McpAddForm
                key={mcpForm.current}
                preset={mcpPreset}
                attempts={!isView(thisMac) || thisMac.signInAttempts === true}
                ownApps={!isView(thisMac) || thisMac.mcpOwnApps === true}
                waiting={formWait}
                onSigningIn={formSigningIn}
                onAdded={formAdded}
                onCancel={formCancel}
              />
            )}
            {googleAt.place === null && setupAside}
            {notice && inFoot(notice) && noticeAside}
            {browser && inFoot(browser) && browserAside}
          </div>
        )}
      </section>
      <InboxSection
        inbox={inbox}
        rules={inboxRules}
        loaded={loaded}
        turning={saved.working?.includes(INBOX_AT) === true}
        linking={saved.working?.includes(INBOX_LINK_AT) === true}
        error={allSaid(saved.errors?.[INBOX_AT], saved.errors?.[INBOX_LINK_AT])}
        onTurn={(on) => {
          // The switch is the inbox's pause once it is kept (INF-1567).
          if (inbox) pause(inbox.id, !on, INBOX_AT);
          else if (on) turnOnInbox();
        }}
        onLink={() =>
          void save(() => window.infinitary.integrations.linkInbox(), undefined, INBOX_LINK_AT)
        }
      />
      {/* What task browsers may reach beyond public websites (docs/task-browser.md). */}
      <PrivateSitesSection />
      {(kept.length > 0 || inbox) && (
        // A section is 32 above, and the tab's column already spaces each child by 12.
        <div data-integrations-data="" style={{ marginTop: `calc(${SECTION_GAP} - ${ROW_GAP})` }}>
          <SectionLabel>{INTEGRATIONS_WORDS.data}</SectionLabel>
          {xOffered ? (
            kept.map((entry) => (
              <OutsideDataRow key={entry.label} kept={[entry]} label={entry.label} />
            ))
          ) : (
            <OutsideDataRow kept={kept} />
          )}
          {inbox && (
            <InboxDeleteRow
              onDelete={() => window.infinitary.integrations.remove(inbox.id).then(take)}
            />
          )}
        </div>
      )}
    </section>
  );
}
