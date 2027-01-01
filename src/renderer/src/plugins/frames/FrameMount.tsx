import { windowFrameMessage, windowFrameText } from "@shared/browserFrames";
import { saysSwipes } from "@shared/browserSwipes";
import * as m from "@shared/i18n/messages.generated";
import type { FrameEntryRef, HostMessage } from "@shared/plugins/bridge";
import { FRAME_ALLOW, FRAME_ALLOW_WITH_SOUND, FRAME_SANDBOX } from "@shared/plugins/containment";
import type {
  FrameTemplate,
  FrameTheme,
  FrameMount as Mount,
  PanelFrameConfig,
  PanelModule,
  PanelMountRefusal,
} from "@shared/plugins/frameDocument";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { themeFrameStyle, useThemeColorsDrawn } from "../../app/colorTheme";
import { offerNotTypingKey } from "../../app/focusLanding";
import { fontFrameStyle, useFontsDrawn } from "../../app/fonts";
import { framePrivacy, useFramePrivacy } from "../../app/privateFrames";
import { hideShownPrivate, pageShowsPrivate } from "../../app/privateOnScreen";
import { railsFolded } from "../../app/shellLayout";
import { reportFrameTyping } from "../../app/typingMarkState";
import { Button } from "../../design";
import { hasShellPainted } from "../../design/reveals";
import { expectSwipes, hearSwipes } from "../../phone/swipes";
import { appReadExecutor } from "../reads/appExecutor";
import { windowReads } from "../reads/oneTime";
import { onResync } from "../reads/resync";
import { cardBinaryBytes } from "./cardBinary";
import { pressPageForSound } from "./frameActivation";
import { FrameController, type FrameMountSpec } from "./frameController";
import { focusFrame, focusIsIn, trackFrame } from "./frameFocus";
import { expectPresses, hearPresses, holdsAdmittedFocus } from "./framePress";
import { frameStylesheet, panelStylesheet } from "./frameStylesheet";
import { type FramePage, PAGE_SETTLE_MOST_MS, PageSettling } from "./pageSettling";
import { postToFrame } from "./postToFrame";
import { ServedDocuments } from "./servedDocuments";

/**
 * A template mounted in the frame vehicle (docs/ui-plugins.md, phase 1):
 * the host serves the document over its own scheme, the iframe loads it
 * sandboxed, and this component owns the mount's lifetime and its
 * controller. The template is instantiated once; everything that changes
 * afterwards - data, theme - is pushed over the bridge, never re-rendered
 * into the document.
 *
 * The same component mounts a PANEL in the frame realm (one plugin vehicle,
 * Phase A item 4): given `panel` instead of `template`, the host serves a
 * document that boots the lib's runtime and draws that panel module - the
 * app's own Tasks or Activity, or a panel the captain added - with the
 * panel stylesheet rather than the card-body one. Everything after the
 * mount is the same vehicle: one controller, one bridge, the same checks.
 *
 * `layout: "fill"` sizes the frame to its container (a settings section);
 * `layout: "auto"` follows the document's own height as the bridge reports
 * it (a card body).
 */

export const AUTO_MIN_HEIGHT = 48;

export type FramePanelSource = { module: PanelModule; config: PanelFrameConfig };

type MountSource =
  | { template: FrameTemplate; panel?: undefined }
  | { panel: FramePanelSource; template?: undefined };

/**
 * Shown when an armed watchdog tore a wedged panel down (the card body's line,
 * for a panel): the window words it as `m.panelUnresponsiveLine()` where it
 * draws it. This English is what the window tells the crew (a stopped body's
 * `why`, ../panelMounts.ts), which stays English (docs/i18n.md).
 */
export const PANEL_UNRESPONSIVE_LINE = "This panel stopped responding."; // i18n-exempt: served to the crew

/**
 * A hidden page may not answer a ping. The watchdog does not count that as
 * a wedge: the window is hidden (the screen is off), this frame sits in a
 * panel that is collapsed or off its rail, or its rail is folded away under a
 * wide card or the expanded message box. Windows runs a hidden frame's
 * renderer at idle priority, so a busy computer gives it no time to answer
 * (#475). A showing card is watched.
 */
export function frameWatchPaused(frame: HTMLIFrameElement | null): boolean {
  if (document.hidden) return true;
  // A crewmate's build is drawn out of sight, for its capture alone.
  if (frame?.closest("[data-panel-draft]")) return true;
  // A populated task tab is retained but cannot draw while parked.
  if (frame?.closest('[data-stage-entry="parked"]')) return true;
  if (railsFolded() && frame?.closest("[data-rail]")) return true;
  const panel = frame?.closest("[data-side-panel]");
  if (!panel) return false;
  return panel.hasAttribute("hidden") || panel.hasAttribute("data-side-panel-collapsed");
}

/** The window's page as the frame watchdog follows it: hidden, and its word once it shows. */
const windowPage = {
  hidden: () => document.hidden,
  onShown: (listener: () => void) => {
    const changed = () => {
      if (!document.hidden) listener();
    };
    document.addEventListener("visibilitychange", changed);
    return () => document.removeEventListener("visibilitychange", changed);
  },
};

/** Why a mount drew nothing: a reason the host typed, or a rejection it did not. */
type MountFailure = PanelMountRefusal | "unexpected";

/** What the panel's place says for each failure, worded when it is shown. */
function mountFailureWords(failure: MountFailure): string {
  switch (failure) {
    case "other-version":
      return m.panelMountOtherVersion();
    case "first-mate-out-of-reach":
      return m.panelMountOutOfReach();
    case "not-served-now":
      return m.panelMountNotServed();
    case "too-large":
      return m.panelMountTooLarge();
    case "no-entry":
      return m.panelMountNoEntry();
    case "too-many-open":
      return m.panelMountTooMany();
    case "unexpected":
      return m.panelMountFailed();
  }
}

/**
 * The failures asking again may clear with nothing else changing; the rest
 * wait for another version or other files, which a returning link or a new
 * panel list mounts anew.
 */
const RETRIED: ReadonlySet<MountFailure> = new Set([
  "unexpected",
  "first-mate-out-of-reach",
  "not-served-now",
  "too-many-open",
]);

export type FrameMountProps = MountSource & {
  title: string;
  spec: FrameMountSpec;
  theme: FrameTheme;
  layout: "fill" | "auto";
  /** Bounds for `auto`: a card body never shrinks under AUTO_MIN_HEIGHT; a strip may. */
  minAutoHeight?: number;
  maxAutoHeight?: number;
  /** Allows a measuring parent to reveal the mount failure instead of waiting for a resize. */
  onMountError?: () => void;
  /**
   * Called once the document reports its initialized positive drawing
   * after host appearance, DOM and fonts are ready. Never on provisional height. The host shows controls that act on the frame's
   * contents only from then on (Rail.tsx).
   */
  onDrawn?: () => void;
  /** Owner captures boot snapshots before asynchronous content arrives. */
  reveal?: boolean;
  /**
   * Its documents may start sound on the window's press (FRAME_ALLOW_WITH_SOUND):
   * a panel the captain has pressed in before. From the frame's next document on.
   */
  soundHandedDown?: boolean;
  /**
   * Names what the mount draws, so its own newer document can take its place
   * with nothing blank between: the document on screen stays until the newer
   * one has drawn (`ServedPage`). Absent, or under another name, a new
   * document starts from an empty place.
   */
  keepsPage?: string;
};

export function useFrameController(
  frameRef: React.RefObject<HTMLIFrameElement | null>,
  spec: FrameMountSpec,
  theme: FrameTheme,
  /**
   * Names the document the iframe is loading (a mount URL). Each new key
   * tells a watchdog-armed controller to expect a document's birth.
   */
  documentKey?: string,
  /** The mount's current page, for a caller that waits for it to settle. */
  pageRef?: React.RefObject<FramePage | null>,
): React.RefObject<FrameController | null> {
  const controllerRef = useRef<FrameController | null>(null);
  const specRef = useRef(spec);
  specRef.current = spec;

  // The controller lives as long as the iframe element. The theme it starts
  // with is the one at attach time; later themes are pushed by the effect
  // below, and the spec is read through a ref so a re-render never
  // re-attaches the listener.
  // biome-ignore lint/correctness/useExhaustiveDependencies: theme is pushed separately; specRef is a ref
  useLayoutEffect(() => {
    let reportFrame: HTMLIFrameElement | null = null;
    const forgetTyping = () => {
      if (reportFrame) reportFrameTyping(reportFrame, undefined);
      reportFrame = null;
    };
    const settling = new PageSettling(
      () => controller.heard(),
      () => frameRef.current,
    );
    const port = {
      post: (message: HostMessage, transfer: Transferable[] = []) => {
        settling.toPage(message);
        postToFrame(frameRef.current?.contentWindow, message, transfer);
      },
    };
    const controller: FrameController = new FrameController(
      {
        ...specRef.current,
        onKey: (press) => {
          if (holdsAdmittedFocus(frameRef.current))
            offerNotTypingKey(press, frameRef.current?.name);
        },
        // Wired for every frame, since the controller outlives the spec it
        // started with: a card the stage prepared has no Chat until it is
        // shown in place. A frame with no send of its own still offers the
        // key back, asking nothing, so the main process lets its witness go.
        onSend: (press, asks) => {
          const frame = frameRef.current;
          if (!frame?.name) return;
          const asked =
            asks && holdsAdmittedFocus(frame) && specRef.current.onQuestionSend !== undefined;
          void window.infinitary.keyboard
            .send(press, frame.name, asked)
            .then(({ sent }) => {
              if (sent && frameRef.current === frame) specRef.current.onQuestionSend?.();
            })
            .catch(() => {});
        },
        onAsking: (asking) => specRef.current.onAsking?.(asking),
        // A page's word that it draws a shown detail counts only from the frame that holds focus, where a press can
        // show one; a card's own script elsewhere cannot keep the window's Esc hiding (docs/live-prototype-security.md).
        onPrivateShown: (page, shown) => {
          if (!shown || holdsAdmittedFocus(frameRef.current)) pageShowsPrivate(page, shown);
        },
        onPrivateHide: () => {
          if (holdsAdmittedFocus(frameRef.current)) hideShownPrivate();
        },
        onTyping: (typing) => {
          if (typing === undefined) forgetTyping();
          else {
            const frame = frameRef.current;
            if (!frame) return;
            if (frame !== reportFrame) forgetTyping();
            reportFrame = frame;
            reportFrameTyping(frame, typing);
          }
        },
        onAction: (id, value) =>
          specRef.current.onAction(id, value, frameRef.current?.getBoundingClientRect(), settling),
        onResize: (height, initialized) => specRef.current.onResize?.(height, initialized),
        onDrawn: (height, width, held) => specRef.current.onDrawn?.(height, width, held),
        onReady: () => specRef.current.onReady?.(),
        onBorn: () => specRef.current.onBorn?.(),
        onInteraction: () => specRef.current.onInteraction?.(),
        onPressed: () => specRef.current.onPressed?.(frameRef.current),
        onLiveChange: () => specRef.current.onLiveChange?.(),
        onLink: (href) => specRef.current.onLink?.(href),
        onDraft: (text, starter) => specRef.current.onDraft?.(text, starter),
        // Only a mount that opens pictures makes them stops for the keyboard.
        ...(specRef.current.onImage
          ? {
              onImage: (index, pictures, _frame, asked) =>
                specRef.current.onImage?.(index, pictures, frameRef.current, asked),
            }
          : {}),
        ...(specRef.current.onDemo
          ? { onDemo: (demo) => specRef.current.onDemo?.(demo, frameRef.current) }
          : {}),
        ...(specRef.current.onLog
          ? { onLog: (log) => specRef.current.onLog?.(log, frameRef.current) }
          : {}),
        // Only a mount that plays sound draws a clip's Listen button.
        ...(specRef.current.onSound
          ? { onSound: (sound) => specRef.current.onSound?.(sound) }
          : {}),
        // Only a card on the stage offers its code the camera and microphone.
        ...(specRef.current.capture
          ? {
              capture: {
                ask: (ask) =>
                  specRef.current.capture?.ask(ask) ??
                  // i18n-exempt: not shown (an error for the card's code)
                  Promise.reject(new Error("this card offers no camera or microphone now")),
                documentGone: () => specRef.current.capture?.documentGone(),
              },
            }
          : {}),
        holdSends: (needs, href) => specRef.current.holdSends?.(needs, href) ?? null,
        onTask: (point) => specRef.current.onTask?.(point, frameRef.current),
        onEntry: (point) => specRef.current.onEntry?.(point),
        ...(specRef.current.onEscape ? { onEscape: () => specRef.current.onEscape?.() } : {}),
        ...(specRef.current.onQuestioned
          ? { onQuestioned: (where) => specRef.current.onQuestioned?.(where) }
          : {}),
        ...(specRef.current.onExpand
          ? { onExpand: (index, state) => specRef.current.onExpand?.(index, state) }
          : {}),
        ...(specRef.current.onUnresponsive
          ? { onUnresponsive: () => specRef.current.onUnresponsive?.() }
          : {}),
        onSteady: () => specRef.current.onSteady?.(),
        ...(specRef.current.form
          ? {
              form: {
                fill: () => specRef.current.form?.fill(),
                onAnswers: (answers) => specRef.current.form?.onAnswers(answers),
                onDocumentChange: () => specRef.current.form?.onDocumentChange?.(),
                ...(specRef.current.form.readOnly ? { readOnly: true as const } : {}),
              },
            }
          : {}),
      },
      theme,
      {
        executor: appReadExecutor(),
        fetch: (call) => window.infinitary.plugins.fetch(call),
        // A window viewing another computer that reads everything again
        // missed the store's changes meanwhile (docs/view.md, "A gap").
        store: { ...window.infinitary.plugins.db, onResync },
        data: async (name) => (await window.infinitary.cards.data(name)).data,
        bytes: cardBinaryBytes,
        paused: () => frameWatchPaused(frameRef.current),
        page: windowPage,
        askMain: () => window.infinitary.plugins.mainAlive(),
      },
      port,
    );
    // Born with the window's choice on personal details, so its first theme carries it.
    controller.setPrivacy(framePrivacy());
    controllerRef.current = controller;
    if (pageRef) pageRef.current = settling;
    const listener = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      if (saysSwipes(event.data)) {
        if (event.ports[0]) hearSwipes(frame, event.ports[0]);
        return;
      }
      if (event.ports[0]) hearPresses(frame, event.ports[0]);
      settling.fromPage(windowFrameMessage(event.data));
      controller.receive(event.data);
    };
    window.addEventListener("message", listener);
    const untrack = trackFrame(frameRef, controller);
    return () => {
      untrack();
      window.removeEventListener("message", listener);
      specRef.current.onEnd?.(controller.liveReads());
      settling.end();
      controller.dispose();
      forgetTyping();
      controllerRef.current = null;
      if (pageRef) pageRef.current = null;
    };
  }, [frameRef, pageRef]);

  // Compared by content: the host hands a fresh list on every render.
  const revisionOffer = spec.revision?.offerId;
  const revisionStarts = spec.revision?.starts.join(",");
  useLayoutEffect(() => {
    controllerRef.current?.update({
      revision:
        revisionOffer && revisionStarts !== undefined
          ? {
              offerId: revisionOffer,
              starts: revisionStarts ? revisionStarts.split(",").map(Number) : [],
            }
          : undefined,
    });
  }, [revisionOffer, revisionStarts]);

  const readsKey = spec.reads.join(",");
  const viewsKey = (spec.grant?.sql ?? []).join(",");
  useEffect(() => {
    controllerRef.current?.update({
      reads: readsKey ? readsKey.split(",") : [],
      actions: spec.actions,
      grant: { sql: viewsKey ? viewsKey.split(",") : [] },
    });
  }, [readsKey, viewsKey, spec.actions]);

  // A revised body may name other data files: compared by content.
  const dataKey = spec.data ? [...spec.data].join(",") : undefined;
  useEffect(() => {
    controllerRef.current?.update({
      data: dataKey === undefined ? undefined : new Set(dataKey ? dataKey.split(",") : []),
    });
  }, [dataKey]);

  const binaryKey = spec.binary ? [...spec.binary].join(",") : undefined;
  useEffect(() => {
    controllerRef.current?.update({
      binary: binaryKey === undefined ? undefined : new Set(binaryKey ? binaryKey.split(",") : []),
    });
  }, [binaryKey]);

  // A color theme changes the colors and keeps the base: it is pushed as the base is.
  const colorsDrawn = useThemeColorsDrawn();
  // biome-ignore lint/correctness/useExhaustiveDependencies: colorsDrawn moves with themeFrameStyle
  useEffect(() => {
    controllerRef.current?.setTheme(theme, themeFrameStyle(theme));
  }, [theme, colorsDrawn]);

  // Whether the page hides personal details, as the window does (docs/private-details.md).
  const privacy = useFramePrivacy();
  useEffect(() => {
    controllerRef.current?.setPrivacy(privacy);
  }, [privacy]);

  useEffect(() => {
    controllerRef.current?.setState(spec.state);
  }, [spec.state]);

  useEffect(() => {
    controllerRef.current?.setWidth(spec.width, spec.maximized);
  }, [spec.width, spec.maximized]);

  const insetWidth = spec.inset?.width;
  const insetHeight = spec.inset?.height;
  useEffect(() => {
    controllerRef.current?.setInset(
      insetWidth === undefined || insetHeight === undefined
        ? undefined
        : { width: insetWidth, height: insetHeight },
    );
  }, [insetWidth, insetHeight]);

  useEffect(() => {
    controllerRef.current?.setFactsCut(spec.factsCut);
  }, [spec.factsCut]);

  useEffect(() => {
    controllerRef.current?.setMarkup(spec.markup);
  }, [spec.markup]);

  // Compared by content, like the reads: the card hands a fresh list on every render.
  const taskKeys = spec.taskKeys?.join(" ");
  useEffect(() => {
    controllerRef.current?.setTaskKeys(
      taskKeys === undefined ? undefined : taskKeys.split(" ").filter(Boolean),
    );
  }, [taskKeys]);

  const privateSites = spec.privateSites?.join(" ");
  useEffect(() => {
    controllerRef.current?.setPrivateSites(
      privateSites === undefined ? undefined : privateSites.split(" ").filter(Boolean),
    );
  }, [privateSites]);

  const litKey = spec.litKey ?? null;
  useEffect(() => {
    controllerRef.current?.setLitKey(litKey);
  }, [litKey]);

  // Compared by content too: the references and the words each is read by.
  const entryRefs = spec.entryRefs ? JSON.stringify(spec.entryRefs) : undefined;
  useEffect(() => {
    controllerRef.current?.setEntryRefs(
      entryRefs === undefined ? undefined : (JSON.parse(entryRefs) as FrameEntryRef[]),
    );
  }, [entryRefs]);

  // A layout effect runs in the commit that points the iframe at the new
  // document, before any message task can deliver that document's `ready`,
  // so expecting a birth can never un-ready a document already born.
  useLayoutEffect(() => {
    expectPresses(frameRef);
    expectSwipes(frameRef);
    if (documentKey !== undefined) controllerRef.current?.expectDocument();
    else specRef.current.form?.onDocumentChange?.();
  }, [documentKey, frameRef]);

  // After the birth is expected above: one commit both swaps the document and ends its being superseded.
  const superseded = spec.superseded ?? false;
  useLayoutEffect(() => {
    controllerRef.current?.setSuperseded(superseded);
  }, [superseded]);

  return controllerRef;
}

/** A served document and its place in the mount. */
type ServedPage = {
  mount: Mount;
  /** `keepsPage` as the document was mounted. */
  keptAs: string | undefined;
  /** The box the document it replaces had, which it lays out in before it shows. */
  box?: { width: number; height: number };
};

/**
 * The documents a mount holds: the one on screen, and at most one newer that
 * draws out of sight until it can take its place.
 */
type ServedPages = {
  shown: ServedPage | null;
  next: ServedPage | null;
  /** A newer document is asked for and not served yet. */
  asked?: true;
  /**
   * The view state both pages keep from the next one's birth until it is
   * shown. A press handed down as view state (`asks`) must be acted on once,
   * by the page that stays, and counts as the captain's only once that page
   * has the focus the old one held.
   */
  held?: { state: unknown };
  /** The page now shown takes the focus the one it replaced held. */
  takesFocus?: boolean;
};

const NO_PAGES: ServedPages = { shown: null, next: null };

export function FrameMount({
  title,
  template,
  panel,
  spec,
  theme,
  layout,
  minAutoHeight = AUTO_MIN_HEIGHT,
  maxAutoHeight = 280,
  onMountError,
  onDrawn,
  reveal: revealRequested,
  soundHandedDown = false,
  keepsPage,
}: FrameMountProps) {
  const [reveal] = useState(() => revealRequested ?? hasShellPainted());
  const [pages, setPages] = useState<ServedPages>(NO_PAGES);
  const [failure, setFailure] = useState<MountFailure | null>(null);
  const [height, setHeight] = useState(minAutoHeight);
  const shownFrame = useRef<HTMLIFrameElement | null>(null);
  // A watchdog-armed mount that stopped answering, and the retry that
  // remounts it: a fresh document, from the same source. The first stop
  // after each start remounts on its own; a second shows Retry (INF-936).
  // A start is the first mount, a Retry, and a page mounted again on its own
  // once it has answered as many pings in a row as a stop misses (INF-3798):
  // that reload worked, so a stop hours later remounts on its own again,
  // while a page that stops again at once is left to Retry.
  const [wedged, setWedged] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const reloadedRef = useRef(false);
  const onMountErrorRef = useRef(onMountError);
  onMountErrorRef.current = onMountError;
  // Read as a document is mounted: the captain's first press in a panel never remounts it.
  const soundRef = useRef(soundHandedDown);
  soundRef.current = soundHandedDown;
  const keepsRef = useRef(keepsPage);
  keepsRef.current = keepsPage;
  // A panel source is compared by content: its owner hands a fresh object
  // on every render, and a remount rebuilds the whole document.
  const panelKey = panel ? JSON.stringify(panel) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed by content above
  const panelSource = useMemo(() => panel, [panelKey]);

  const [served] = useState(
    () =>
      new ServedDocuments((mountId) => {
        void window.infinitary.plugins.unmountFrame(mountId).catch(() => {});
      }),
  );
  useEffect(() => {
    served.committed(
      [pages.shown, pages.next].flatMap((page) => (page ? [page.mount.mountId] : [])),
    );
  }, [served, pages]);
  useEffect(() => () => served.endAll(), [served]);

  // One mount per template: the theme at mount time seeds the served
  // document, and every later theme is pushed over the bridge rather than
  // re-mounting (data never rebuilds the document - the point of the split).
  // The fonts are in the document's stylesheet, so a new font mounts it anew
  // (docs/fonts.md).
  const fontsDrawn = useFontsDrawn();
  // biome-ignore lint/correctness/useExhaustiveDependencies: theme is pushed, not re-mounted; attempt is the retry
  useEffect(() => {
    let active = true;
    const keptAs = keepsRef.current;
    setPages(({ shown }) =>
      shown !== null && keptAs !== undefined && shown.keptAs === keptAs
        ? { shown, next: null, asked: true }
        : NO_PAGES,
    );
    setFailure(null);
    setWedged(false);
    const request = panelSource
      ? {
          kind: "panel" as const,
          title,
          theme,
          style: `${panelStylesheet(layout === "auto")}\n${fontFrameStyle()}\n${themeFrameStyle(theme)}`,
          panel: panelSource.module,
          config: { ...panelSource.config, ...(soundRef.current ? { sound: true as const } : {}) },
        }
      : {
          title,
          theme,
          style: `${frameStylesheet()}\n${fontFrameStyle()}\n${themeFrameStyle(theme)}`,
          template: template as FrameTemplate,
        };
    const fail = (refused: MountFailure) => {
      if (!active) return;
      setPages(NO_PAGES);
      setFailure(refused);
      onMountErrorRef.current?.();
    };
    void window.infinitary.plugins
      .mountFrame(request)
      .then((mount) => {
        if ("refused" in mount) {
          fail(mount.refused);
          return;
        }
        if (!active) {
          void window.infinitary.plugins.unmountFrame(mount.mountId).catch(() => {});
          return;
        }
        served.add(mount.mountId);
        const old = shownFrame.current;
        const box = old ? { width: old.offsetWidth, height: old.offsetHeight } : undefined;
        setPages(({ shown }) =>
          shown === null
            ? { shown: { mount, keptAs }, next: null }
            : { shown, next: { mount, keptAs, ...(box ? { box } : {}) } },
        );
      })
      .catch((caught: unknown) => {
        // The rejection's text is the transport's and the main process's
        // English: the log keeps it, and the panel's place says one line.
        console.warn(`"${title}" could not be mounted:`, caught);
        fail("unexpected");
      });
    return () => {
      active = false;
    };
  }, [title, template, panelSource, layout, attempt, fontsDrawn]);

  // A mount refused while the link to the first mate was down, or while the
  // first mate beside this window was on another version around an update,
  // is asked again once the link comes back; a drawn frame stays as it is.
  useEffect(
    () => (failure === null ? undefined : windowReads.follow(() => setAttempt((n) => n + 1))),
    [failure],
  );

  const onUnresponsive = (page: ServedPage) => {
    // Removing the iframe detaches the wedged document; the browser reaps its
    // dedicated process, and the served document goes too. A page that
    // stopped is never kept on screen for the one that replaces it, since
    // its script may still be running away.
    if (page === pages.shown && pages.next !== null) {
      setPages(({ next }) => ({ shown: next, next: null }));
      return;
    }
    if (!reloadedRef.current) {
      reloadedRef.current = true;
      setPages(({ shown }) => ({ shown: shown === page ? null : shown, next: null }));
      setAttempt((n) => n + 1);
      return;
    }
    setPages(NO_PAGES);
    setWedged(true);
    spec.onUnresponsive?.();
  };

  /** The next page has drawn: it takes the shown one's place, and the focus that page held. */
  const swap = async (page: ServedPage) => {
    const takesFocus = await focusIsIn(shownFrame.current);
    setPages((now) => (now.next === page ? { shown: page, next: null, takesFocus } : now));
  };
  // A layout effect, so focus is there before the press that waited in `held` is pushed.
  useLayoutEffect(() => {
    if (pages.takesFocus) focusFrame(shownFrame.current);
  }, [pages]);

  if (wedged) {
    // The card's stopped state, for a panel (design skill Panel.prompt.md).
    return (
      <div
        data-frame-mount-unresponsive=""
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--space-3)",
        }}
      >
        <p style={{ margin: 0, color: "var(--fg-3)", fontSize: "var(--text-sm)" }}>
          {m.panelUnresponsiveLine()}
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            reloadedRef.current = false;
            setAttempt((n) => n + 1);
          }}
        >
          {m.panelRetry()}
        </Button>
      </div>
    );
  }

  if (failure) {
    return (
      <div
        data-frame-mount-failed={failure}
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "var(--space-3)",
          padding: "var(--space-3)",
        }}
      >
        <p style={{ margin: 0, color: "var(--fg-3)", fontSize: "var(--text-sm)" }}>
          {mountFailureWords(failure)}
        </p>
        {RETRIED.has(failure) ? (
          <Button variant="secondary" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {m.panelRetry()}
          </Button>
        ) : null}
      </div>
    );
  }
  const { shown, next, asked, held } = pages;
  if (!shown)
    return (
      <div data-frame-mount-pending="" style={{ height: layout === "fill" ? "100%" : height }} />
    );
  // The shown page comes first and each keeps its key, so the swap removes one
  // iframe and never moves the other: an iframe moved in the document loads anew.
  return [shown, next].flatMap((page) => {
    if (page === null) return [];
    const waits = page === next;
    return [
      <MountedPage
        key={page.mount.mountId}
        page={page}
        waits={waits}
        renewing={asked === true || next !== null}
        frame={waits ? undefined : shownFrame}
        title={title}
        spec={held ? { ...spec, state: held.state } : spec}
        theme={theme}
        layout={layout}
        startHeight={height}
        minAutoHeight={minAutoHeight}
        maxAutoHeight={maxAutoHeight}
        reveal={reveal && page.box === undefined}
        soundHandedDown={soundHandedDown}
        onHeight={setHeight}
        onBorn={() => {
          if (waits) {
            const { state } = spec;
            setPages((now) => (now.next === page ? { ...now, held: { state } } : now));
          }
          spec.onBorn?.();
        }}
        onDrawn={onDrawn}
        onSteady={() => {
          reloadedRef.current = false;
          spec.onSteady?.();
        }}
        onUnresponsive={() => onUnresponsive(page)}
        onSwap={() => void swap(page)}
      />,
    ];
  });
}

/**
 * One served document in its iframe, with its own controller: on screen, or
 * (`waits`) out of sight over the window's corner, where it lays out at the
 * size it will have until it has drawn what it first asked for. It has
 * `PAGE_SETTLE_MOST_MS` for that, then shows as it is.
 */
function MountedPage({
  page: { mount, box },
  waits,
  renewing,
  frame: shownRef,
  title,
  spec,
  theme,
  layout,
  startHeight,
  minAutoHeight,
  maxAutoHeight,
  reveal,
  soundHandedDown,
  onHeight,
  onBorn,
  onDrawn,
  onSteady,
  onUnresponsive,
  onSwap,
}: {
  page: ServedPage;
  waits: boolean;
  /** A newer page is on its way, which a picture of the panel waits for (panelCapture.ts). */
  renewing: boolean;
  /** Set to the iframe while it is the one on screen. */
  frame: React.RefObject<HTMLIFrameElement | null> | undefined;
  title: string;
  spec: FrameMountSpec;
  theme: FrameTheme;
  layout: "fill" | "auto";
  startHeight: number;
  minAutoHeight: number;
  maxAutoHeight: number;
  reveal: boolean;
  soundHandedDown: boolean;
  onHeight: (height: number) => void;
  onBorn: () => void;
  onDrawn: (() => void) | undefined;
  onSteady: () => void;
  onUnresponsive: () => void;
  onSwap: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const pageRef = useRef<FramePage | null>(null);
  const [frameName] = useState(() => crypto.randomUUID());
  const [height, setHeight] = useState(startHeight);
  const [scrolls, setScrolls] = useState(false);
  const [born, setBorn] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const [empty, setEmpty] = useState(false);
  const [settled, setSettled] = useState(false);
  const [steady, setSteady] = useState(false);

  useFrameController(
    frameRef,
    {
      ...spec,
      ...(soundHandedDown ? { onReady: pressPageForSound } : {}),
      onBorn: () => {
        setBorn(true);
        onBorn();
      },
      // Only the page on screen says what its panel's page held as it ended.
      onEnd: waits ? undefined : spec.onEnd,
      onDrawn: (height, width, held) => {
        setDrawn(true);
        spec.onDrawn?.(height, width, held);
      },
      onResize: (reported, initialized) => {
        // The document viewport is pixel-rounded. Auto-height panel documents
        // leave scrolling to their host; round up so the full fractional
        // content also fits that viewport without clipping its bottom edge.
        setHeight(Math.min(maxAutoHeight, Math.max(minAutoHeight, Math.ceil(reported))));
        setEmpty(initialized && reported === 0);
        spec.onResize?.(reported, initialized);
      },
      onScrollsItself: setScrolls,
      ...(spec.onUnresponsive
        ? {
            onSteady: () => {
              setSteady(true);
              onSteady();
            },
            onUnresponsive,
          }
        : {}),
    },
    theme,
    mount.url,
    pageRef,
  );

  useLayoutEffect(() => {
    if (shownRef) shownRef.current = frameRef.current;
    return () => {
      if (shownRef) shownRef.current = null;
    };
  }, [shownRef]);
  useLayoutEffect(() => {
    if (!waits) onHeight(height);
  }, [waits, height, onHeight]);

  const onDrawnRef = useRef(onDrawn);
  onDrawnRef.current = onDrawn;
  useEffect(() => {
    if (drawn && !waits) onDrawnRef.current?.();
  }, [drawn, waits]);

  useEffect(() => {
    if (!waits || !born) return;
    let watching = true;
    void pageRef.current?.settled().then((done) => {
      if (watching && done) setSettled(true);
    });
    return () => {
      watching = false;
    };
  }, [waits, born]);
  const onSwapRef = useRef(onSwap);
  onSwapRef.current = onSwap;
  useEffect(() => {
    if (!waits || !settled) return;
    // A folded or hidden panel lays nothing out, so its page never says it drew.
    const laidOut = (frameRef.current?.getClientRects().length ?? 0) > 0;
    if (drawn || empty || !laidOut) onSwapRef.current();
  }, [waits, settled, drawn, empty]);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => onSwapRef.current(), PAGE_SETTLE_MOST_MS);
    return () => clearTimeout(timer);
  }, [waits]);

  return (
    <iframe
      ref={frameRef}
      name={frameName}
      title={title}
      sandbox={FRAME_SANDBOX}
      allow={soundHandedDown ? FRAME_ALLOW_WITH_SOUND : FRAME_ALLOW}
      src={windowFrameText(mount.url)}
      inert={waits}
      data-frame-mount={mount.mountId}
      data-frame-waits={waits ? "" : undefined}
      data-frame-renewing={renewing ? "" : undefined}
      data-frame-drawn={drawn ? "" : undefined}
      data-frame-scrolls={scrolls ? "" : undefined}
      data-frame-steady={steady ? "" : undefined}
      data-frame-reveal={reveal ? "" : undefined}
      style={{
        width: "100%",
        height: layout === "fill" ? "100%" : height,
        border: "none",
        display: "block",
        background: "transparent",
        opacity: reveal && !drawn ? 0 : undefined,
        ...(waits
          ? {
              position: "fixed",
              insetBlockStart: 0,
              insetInlineStart: 0,
              width: box?.width,
              height: layout === "fill" ? box?.height : height,
              opacity: 0,
              pointerEvents: "none",
            }
          : {}),
      }}
    />
  );
}
