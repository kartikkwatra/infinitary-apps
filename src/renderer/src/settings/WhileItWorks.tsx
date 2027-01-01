import type { AwakeLine } from "@shared/awake";
import * as m from "@shared/i18n/messages.generated";
import { useEffect, useRef, useState } from "react";
import { Button, Switch } from "../design";
import { awakeWords } from "./ownComputerNames";

/**
 * What a computer that runs work does while its crew works, under What it
 * can do on its row (docs/devices.md, "While it works"): its awake line and
 * its System resource scheduler switch. Turning the switch on asks nothing;
 * turning it off asks in place only when the home refuses because runs wait
 * there, naming how many. Escape or Keep it on gives focus back to the switch.
 */
export function WhileItWorks({
  computerId,
  label,
  awake,
  scheduler,
  onTurn,
}: {
  /** The computer's device id, or null for the first mate's own computer. */
  computerId: string | null;
  /** The computer's own name, never "This computer": each language's sentences take a name in place. */
  label: string;
  awake?: AwakeLine | undefined;
  /** Absent where the home keeps no switch for it, such as an older home. */
  scheduler?: boolean | undefined;
  /** Turns it: answers how many runs wait there when turning it off would start them, null once turned. */
  onTurn: (on: boolean, startWaiting: boolean) => Promise<number | null>;
}) {
  const [waiting, setWaiting] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const row = useRef<HTMLDivElement | null>(null);
  const refocus = useRef(false);
  const presses = useRef(0);

  useEffect(() => {
    if (waiting !== null || !refocus.current) return;
    refocus.current = false;
    row.current?.querySelector<HTMLElement>('[role="switch"]')?.focus();
  }, [waiting]);

  if (!awake && scheduler === undefined) return null;

  const close = () => {
    refocus.current = true;
    setWaiting(null);
  };

  const turn = (next: boolean, startWaiting: boolean) => {
    const press = ++presses.current;
    setProblem(null);
    onTurn(next, startWaiting).then(
      (runs) => {
        // One turned on again since asks nothing.
        if (press === presses.current) setWaiting(runs);
      },
      (caught: unknown) =>
        setProblem(caught instanceof Error ? caught.message : m.settingsSaveFailed()),
    );
  };

  return (
    <fieldset className="fm-device-abilities" data-device-while={computerId ?? "this"}>
      <legend className="fm-device-abilities-label">{m.settingsDevicesWhileItWorks()}</legend>
      {awake && (
        <span className="fm-device-ability-line" data-device-awake="" title={awake.direction}>
          {awakeWords(awake)}
        </span>
      )}
      {scheduler !== undefined && (
        // biome-ignore lint/a11y/noStaticElementInteractions: Escape bubbles from the question's buttons.
        <div
          className="fm-device-ability"
          data-device-scheduler={scheduler ? "on" : "off"}
          ref={row}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || waiting === null) return;
            event.stopPropagation();
            close();
          }}
        >
          <span className="fm-device-ability-text">
            <span className="fm-device-ability-title">{m.settingsDevicesScheduler()}</span>
            {waiting === null && (
              <span className="fm-device-ability-line">
                {m.settingsDevicesSchedulerLine({ device: label })}
              </span>
            )}
          </span>
          <Switch
            checked={scheduler}
            aria-label={m.settingsDevicesSchedulerNamed({ device: label })}
            onChange={(next) => turn(next, false)}
          />
          {waiting !== null && (
            <div className="fm-device-ability-question" data-scheduler-question="">
              <span className="fm-devices-question">
                {m.settingsDevicesSchedulerOffAsk({ device: label })}
              </span>
              <span className="fm-devices-question">
                {m.settingsDevicesSchedulerOffWaiting({ count: waiting })}
              </span>
              <span className="fm-devices-question">{m.settingsDevicesSchedulerOffGoing()}</span>
              <span className="fm-device-ability-acts">
                <Button variant="ghost" size="sm" autoFocus onClick={close}>
                  {m.settingsDevicesAbilityKeepOn()}
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  data-scheduler-turn-off=""
                  onClick={() => {
                    close();
                    turn(false, true);
                  }}
                >
                  {m.settingsDevicesAbilityTurnOff()}
                </Button>
              </span>
            </div>
          )}
        </div>
      )}
      {problem && (
        <span className="fm-device-ability-problem" role="alert">
          {problem}
        </span>
      )}
    </fieldset>
  );
}
