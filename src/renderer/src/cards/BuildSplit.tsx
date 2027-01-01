import type { BuildMenu } from "@shared/buildMenu";
import type { BuildSetting, BuildSettings, StoredBuildSettings } from "@shared/buildSettings";
import type { CardAction } from "@shared/cards";
import { formatList, formatTime } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { SWITCH_MISS_MESSAGES } from "@shared/modelSwitch";
import { CLOUD } from "@shared/runsIn";
import type React from "react";
import { useState } from "react";
import type { MenuView } from "../app/menuReads";
import { useShellStore } from "../app/store";
import { Button } from "../design/core/Button";
import { Input } from "../design/core/Input";
import type { CascadeItem } from "../design/core/MenuCascade";
import { MENU_FIELD, type RowMenuItem } from "../design/core/MenuPanel";
import { slotWords } from "../design/quota/SlotBadge";
import { MenuSplit, type SplitHalf } from "./MenuSplit";
import { useMenuRead } from "./useMenuRead";

/** The time the Start row's field opens at before one is picked. */
const FIRST_TIME = "03:00";

/** A 24-hour clock reading in the person's own form, such as 3:00 AM, whatever zone it was picked in. */
function clockWords(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return formatTime(Date.UTC(2000, 0, 1, hour, minute), {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
}

const PRIORITIES = {
  urgent: { row: m.uiTaskPriorityUrgent, line: m.uiTaskPriorityUrgent },
  high: { row: m.uiTaskPriorityHigh, line: m.buildMenuHighPriority },
  low: { row: m.uiTaskPriorityLow, line: m.buildMenuLowPriority },
} as const;

const MERGING = {
  own: { row: m.recordMergingOnItsOwn, detail: m.buildMenuMergesOnItsOwnDetail },
  asks: { row: m.recordMergingAsksFirst, detail: m.buildMenuAsksFirstDetail },
} as const;

/** What each row says of its pick, or undefined while it stands as usual. */
function pickedValue(picks: StoredBuildSettings, setting: BuildSetting): string | undefined {
  const { settings, names } = picks;
  switch (setting) {
    case "computer":
      return settings.computer === CLOUD
        ? m.recordRunsOnCloud()
        : settings.computer && (names?.computer ?? settings.computer);
    case "start":
      return settings.start && clockWords(settings.start.time);
    case "model":
      return settings.model && (names?.model ?? settings.model);
    case "priority":
      return settings.priority && PRIORITIES[settings.priority].row();
    case "merging":
      return settings.merging && MERGING[settings.merging].row();
  }
}

/** The picks as the line above the buttons names them, in the rows' order, each whole on its own. */
export function buildPickWords(picks: StoredBuildSettings): string[] {
  const { start, priority } = picks.settings;
  return [
    pickedValue(picks, "computer"),
    start && m.buildMenuStartsAt({ time: clockWords(start.time) }),
    pickedValue(picks, "model"),
    priority && PRIORITIES[priority].line(),
    pickedValue(picks, "merging"),
  ].filter((words) => words !== undefined);
}

/** The picks with one setting changed, or taken back to usual by undefined; null once none is left. */
function withSetting<K extends BuildSetting>(
  picks: StoredBuildSettings | undefined,
  actionId: string,
  setting: K,
  value: BuildSettings[K] | undefined,
  name?: string,
): StoredBuildSettings | null {
  const { [setting]: _was, ...others } = picks?.settings ?? {};
  const settings: BuildSettings = value === undefined ? others : { ...others, [setting]: value };
  if (Object.keys(settings).length === 0) return null;
  const { [setting as "computer"]: _name, ...otherNames } = picks?.names ?? {};
  const names = name === undefined ? otherNames : { ...otherNames, [setting]: name };
  return { actionId, settings, ...(Object.keys(names).length > 0 ? { names } : {}) };
}

/**
 * The menu's rows: Usual settings first, checked while nothing is picked,
 * then each setting with its value now, opening its choices, whose first is
 * what an approval with nothing picked does. A row with nothing to choose,
 * such as Computer on the only one, is left out. The models are the picked
 * computer's own: while they are not read, every other row still stands.
 */
export function buildMenuItems(
  { read, latest }: Pick<MenuView<BuildMenu>, "read" | "latest">,
  actionId: string,
  picks: StoredBuildSettings | undefined,
  choose: (next: StoredBuildSettings | null) => void,
): CascadeItem[] {
  const usual: CascadeItem = {
    id: "usual",
    label: m.buildMenuUsual(),
    chosen: picks === undefined,
    onSelect: () => choose(null),
  };
  const why = read && !read.ok ? ("reason" in read ? m.buildMenuNone() : read.error) : undefined;
  if (!latest)
    return [
      usual,
      { separator: true },
      why === undefined
        ? { id: "reading", label: m.buildMenuReading(), disabled: true }
        : { id: "unread", label: m.buildMenuUnread(), detail: why, disabled: true },
    ];
  const set = <K extends BuildSetting>(
    setting: K,
    value: BuildSettings[K] | undefined,
    name?: string,
  ) => choose(withSetting(picks, actionId, setting, value, name));
  const row = (
    setting: BuildSetting,
    label: string,
    usually: string,
    choices: RowMenuItem[],
    foot?: (close: () => void) => React.ReactNode,
  ): CascadeItem => {
    const value = picks && pickedValue(picks, setting);
    return {
      id: setting,
      label,
      trailing: (
        <span
          data-build-value={value === undefined ? "usual" : "picked"}
          style={{ color: value === undefined ? "var(--fg-3)" : "var(--accent)" }}
        >
          {value ?? usually}
        </span>
      ),
      submenu: {
        label,
        items: [
          {
            id: `${setting}:usual`,
            label: usually,
            chosen: value === undefined,
            onSelect: () => set(setting, undefined),
          },
          ...choices,
        ],
        ...(foot ? { foot } : {}),
      },
    };
  };
  const settings = picks?.settings;
  return [
    usual,
    { separator: true },
    ...(latest.computers.length > 0 || settings?.computer
      ? [
          row(
            "computer",
            m.buildMenuComputer(),
            m.buildMenuAutomatic(),
            latest.computers.map(({ id, name }) => ({
              id: `computer:${id}`,
              label: id === CLOUD ? m.recordRunsOnCloud() : name,
              chosen: settings?.computer === id,
              onSelect: () => set("computer", id, name),
            })),
          ),
        ]
      : []),
    row("start", m.buildMenuStart(), m.buildMenuAsSoonAsItCan(), [], (close) => (
      <StartTime
        time={settings?.start?.time ?? FIRST_TIME}
        onSet={(time) => {
          close();
          set("start", { time, zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
        }}
      />
    )),
    row(
      "model",
      m.uiTaskFactsModel(),
      m.buildMenuAutomatic(),
      read?.ok
        ? read.models.map(({ key, name, level, miss }) => ({
            id: `model:${key}`,
            label: name,
            chosen: settings?.model === key,
            trailing: <span style={{ color: "var(--fg-3)" }}>{slotWords(level)}</span>,
            ...(miss ? { disabled: true, detail: m[SWITCH_MISS_MESSAGES[miss]]() } : {}),
            onSelect: () => set("model", key, name),
          }))
        : [
            why === undefined
              ? { id: "model:reading", label: m.recordModelMenuReading(), disabled: true }
              : {
                  id: "model:unread",
                  label: m.recordModelMenuUnread(),
                  detail: why,
                  disabled: true,
                },
          ],
    ),
    row(
      "priority",
      m.uiTaskFactsPriority(),
      m.uiTaskPriorityNormal(),
      (["urgent", "high", "low"] as const).map((priority) => ({
        id: `priority:${priority}`,
        label: PRIORITIES[priority].row(),
        chosen: settings?.priority === priority,
        onSelect: () => set("priority", priority),
      })),
    ),
    ...(latest.merging || settings?.merging
      ? [
          row(
            "merging",
            m.buildMenuMerging(),
            m.buildMenuAsProject(),
            (["own", "asks"] as const).map((merging) => ({
              id: `merging:${merging}`,
              label: MERGING[merging].row(),
              detail: MERGING[merging].detail(),
              chosen: settings?.merging === merging,
              onSelect: () => set("merging", merging),
            })),
          ),
        ]
      : []),
  ];
}

/** The Start row's time: typing changes nothing until Set or Enter picks it. */
function StartTime({ time, onSet }: { time: string; onSet: (time: string) => void }) {
  const [typed, setTyped] = useState(time);
  const pick = () => {
    if (typed) onSet(typed);
  };
  const field = { [MENU_FIELD]: "" };
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "var(--space-2)",
        padding: "4px 10px",
        fontFamily: "var(--font-ui)",
        fontSize: "var(--text-sm)",
        color: "var(--fg-1)",
      }}
    >
      <span aria-hidden="true">{m.buildMenuAt()}</span>
      <Input
        {...field}
        type="time"
        data-build-time=""
        aria-label={m.buildMenuStartTime()}
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
        onSend={pick}
        style={{
          width: "auto",
          minHeight: 30,
          padding: "4px 8px",
          fontSize: "var(--text-sm)",
          background: "var(--bg-1)",
          borderColor: "var(--line-2)",
          borderRadius: "var(--radius-s)",
        }}
      />
      <Button {...field} variant="secondary" size="sm" disabled={!typed} onClick={pick}>
        {m.buildMenuSet()}
      </Button>
    </div>
  );
}

/**
 * A ready plan card's approval with its settings menu (`MenuSplit`;
 * docs/task-graph.md, "Settings picked at approval"). A pick starts nothing
 * and holds on this card only: the button's words stay as they are, the line
 * above the buttons names the picks, and the press carries them.
 */
export function BuildSplit({
  cardId,
  action,
  label,
  variant,
  busy,
  children,
}: {
  cardId: string;
  action: CardAction;
  /** The button's own words, which the menu's labels name. */
  label: string;
  variant: NonNullable<CardAction["variant"]>;
  /** The card's press is in flight: the chevron waits with the button. */
  busy: boolean;
  children: SplitHalf;
}) {
  const stored = useShellStore((s) => s.buildSettings[cardId]);
  const picks = stored?.actionId === action.id ? stored : undefined;
  const setPicks = useShellStore((s) => s.setBuildSettings);
  const computer = picks?.settings.computer ?? null;
  const { view, onOpen, onPointed } = useMenuRead(
    { entry: cardId, kind: "build", about: computer ?? "" },
    () => window.infinitary.cards.buildMenu?.(cardId, action.id, computer),
  );

  const choose = (next: StoredBuildSettings | null) => setPicks(cardId, next);

  return (
    <MenuSplit
      mark="build"
      variant={variant}
      busy={busy}
      words={label}
      chevronLabel={
        picks
          ? m.buildMenuChevronPicked({ button: label, picks: formatList(buildPickWords(picks)) })
          : m.buildMenuChevron({ button: label })
      }
      menuLabel={m.buildMenuHead({ button: label })}
      items={buildMenuItems(view, action.id, picks, choose)}
      picked={picks !== undefined}
      onClear={() => choose(null)}
      onOpen={onOpen}
      onPointed={onPointed}
    >
      {children}
    </MenuSplit>
  );
}
