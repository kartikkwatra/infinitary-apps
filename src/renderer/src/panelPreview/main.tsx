import {
  PANEL_PREVIEW_CSS_WIDTH,
  PANEL_PREVIEW_FILL_CSS_HEIGHT,
  type PanelPreviewDrawn,
  type PanelPreviewJob,
} from "@shared/panelPreview";
import { FRAME_ALLOW, FRAME_SANDBOX } from "@shared/plugins/containment";
import { createRoot } from "react-dom/client";
import { IconButton } from "../design";
import { FrameController } from "../plugins/frames/frameController";
import { panelStylesheet } from "../plugins/frames/frameStylesheet";
import { postToFrame } from "../plugins/frames/postToFrame";
import { PANEL_ICONS } from "../plugins/PanelHeaderButtons";
import { SidePanelChrome } from "../plugins/SidePanelChrome";
import { sampleHost } from "./sampleHost";
import "../design/styles.css";

/**
 * The hidden page a shared panel's preview is drawn in (docs/listing-share.md, "A panel's pictures";
 * src/main/panelPreviewWindow.ts): the app's own panel chrome around the panel's own code, in the frame
 * every window draws it in. The main process asks for the frame's stylesheet, mounts the panel's compiled
 * files with it, hands the address and the made-up answers here, and photographs the page once `draw` answers.
 */

/** The panel has settled once nothing was asked and its height held for this long. */
const SETTLED_MS = 400;
/** A panel that never settles, such as one that asks on a clock, is photographed as it stands. */
const SETTLE_LIMIT_MS = 6_000;

const PLAIN_LOOK = {
  hide: false,
  hidden: 0,
  shown: false,
  words: {
    point: { email: "", address: "", key: "" },
    focus: { email: "", address: "", key: "" },
  },
};

function draw(job: PanelPreviewJob, url: string): Promise<PanelPreviewDrawn> {
  document.documentElement.lang = "en";
  document.body.dataset.theme = job.theme;
  let said: "nothing" | "drawn" | "stopped" = "nothing";
  let stopped: string | undefined;
  const host = sampleHost(job.samples, (body) => {
    said = body.state;
    if (body.state === "stopped") stopped = body.why;
  });
  const fill = job.size === "fill";
  const root = document.getElementById("root");
  if (!root) throw new Error("the preview page has no root");
  // The picture is cut from the page's corner, so a margin would shift the panel out of it.
  document.body.style.margin = "0";
  root.style.width = `${PANEL_PREVIEW_CSS_WIDTH}px`;
  root.style.height = "auto";
  // A panel is as wide as its rail less the rail's own padding; any narrower leaves a bare strip beside it.
  root.style.setProperty("--rail-width", `calc(${PANEL_PREVIEW_CSS_WIDTH}px + 2 * var(--space-3))`);

  let frame: HTMLIFrameElement | null = null;
  const reads = [...job.config.reads, ...(job.config.sql.length ? ["sql"] : [])];
  const controller = new FrameController(
    {
      pluginId: `installed:${job.id}`,
      reads,
      grant: { sql: job.config.sql },
      actions: host.actions,
      onAction: host.onAction,
      store: { extensionId: job.id },
      state: {
        asks: {},
        askedBy: {},
        typedAhead: {},
        focus: 0,
        view: { openTaskIds: [], shownTaskId: null, litTaskId: null, focusedProjectId: null },
        collapsed: false,
        keys: {},
        kept: null,
      },
      onResize: (height) => {
        if (!fill && frame) frame.style.height = `${Math.ceil(height)}px`;
      },
    },
    job.theme,
    host.deps,
    { post: (message, transfer) => postToFrame(frame?.contentWindow, message, transfer) },
  );
  controller.setPrivacy(PLAIN_LOOK);
  window.addEventListener("message", (event) => {
    if (frame && event.source === frame.contentWindow) controller.receive(event.data);
  });
  controller.activate();

  createRoot(root).render(
    <SidePanelChrome
      id={job.id}
      title={job.title}
      attribution={null}
      size={job.size}
      placementY="top"
      collapsed={false}
      onToggleCollapsed={() => {}}
      headerTool={job.header.map((button) => (
        <IconButton key={button.id} label={button.label} size={24} style={{ color: "var(--fg-3)" }}>
          {PANEL_ICONS[button.icon]}
        </IconButton>
      ))}
    >
      <iframe
        title={job.title}
        ref={(node) => {
          frame = node;
        }}
        src={url}
        sandbox={FRAME_SANDBOX}
        allow={FRAME_ALLOW}
        style={{
          border: "none",
          display: "block",
          width: "100%",
          height: fill ? PANEL_PREVIEW_FILL_CSS_HEIGHT : 0,
        }}
      />
    </SidePanelChrome>,
  );

  return new Promise((resolve) => {
    const began = performance.now();
    let since = began;
    let last = "";
    const look = () => {
      const now = performance.now();
      const height = Math.ceil(root.getBoundingClientRect().height);
      const state = `${said} ${height} ${host.asked()}`;
      if (state !== last) {
        last = state;
        since = now;
      }
      const settled = said !== "nothing" && now - since >= SETTLED_MS;
      if (!settled && now - began < SETTLE_LIMIT_MS) {
        setTimeout(look, 50);
        return;
      }
      resolve({
        height,
        // i18n-exempt: served to the crewmate as why there is no picture
        ...(said === "nothing" ? { stopped: "it drew nothing" } : {}),
        ...(stopped === undefined ? {} : { stopped }),
        unanswered: host.unanswered(),
      });
    };
    look();
  });
}

const page = { style: (auto: boolean) => panelStylesheet(auto), draw };
export type PanelPreviewPage = typeof page;

declare global {
  interface Window {
    panelPreview: PanelPreviewPage;
  }
}
window.panelPreview = page;
