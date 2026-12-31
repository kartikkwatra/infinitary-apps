import type { AwakeLine } from "@shared/awake";
import type { OwnComputerNames } from "@shared/devices";
import { FACT_GAP } from "@shared/factGap";
import * as m from "@shared/i18n/messages.generated";

/**
 * This computer's mono line (design skill `components/devices/DevicesTab`,
 * "Rename"): where the first mate lives and, once renamed, the name other
 * places show and its own name. A computer that controls it already draws the
 * chosen name as the row's name, so there it adds only the own name.
 */
export function thisFacts(fromAView: boolean, names: OwnComputerNames | null): string {
  const lives = fromAView ? m.settingsDevicesLivesThere() : m.settingsDevicesLivesHere();
  if (!names?.chosen) return lives;
  const shownAs = fromAView ? [] : [m.settingsDevicesShownAsPart({ name: names.chosen })];
  return [lives, ...shownAs, m.settingsDevicesOwnNamePart({ name: names.name })].join(FACT_GAP);
}

/** How long a quoted direction runs in a row before it is cut; the whole direction stays in the row's title. */
const AWAKE_QUOTE_MAX = 80;

/**
 * A computer's stay-awake line (docs/devices.md, "Staying awake while it
 * works"): what it does while it works on the power it last read, quoting the
 * standing direction that decided when one did.
 */
export function awakeWords(line: AwakeLine): string {
  if (!line.can) return m.settingsDevicesAwakeCannot();
  if (line.direction) {
    const direction =
      line.direction.length > AWAKE_QUOTE_MAX
        ? `${line.direction.slice(0, AWAKE_QUOTE_MAX - 1).trimEnd()}…`
        : line.direction;
    return line.keeps
      ? m.settingsDevicesAwakeKeepsDirection({ direction })
      : m.settingsDevicesAwakeSleepsDirection({ direction });
  }
  if (line.keeps) return m.settingsDevicesAwakeKeeps();
  return line.power === "battery"
    ? m.settingsDevicesAwakeBattery()
    : m.settingsDevicesAwakeSleeps();
}
