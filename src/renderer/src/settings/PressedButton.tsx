import { useCallback, useEffect, useState } from "react";
import { Button, type ButtonProps } from "../design";

/**
 * Whether this control's own press is the one under way, where `busy` holds
 * for several: the pressed one says Working..., and the others only wait.
 */
export function usePressed(busy: boolean): [boolean, () => void] {
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (pressed && !busy) setPressed(false);
  }, [pressed, busy]);
  return [pressed && busy, () => setPressed(true)];
}

/** Pending only while it is: at rest the button keeps the width of its own label. */
export const pendingWhile = (on: boolean): { pending?: true } => (on ? { pending: true } : {});

/** A button whose press shares `busy` with others: only the pressed one reads as working. */
export function PressedButton({
  busy,
  disabled = false,
  onClick,
  ...props
}: Omit<ButtonProps, "pending"> & { busy: boolean }) {
  const [pressed, press] = usePressed(busy);
  return (
    <Button
      {...props}
      {...pendingWhile(pressed)}
      disabled={disabled || busy}
      onClick={(event) => {
        press();
        onClick?.(event);
      }}
    />
  );
}

/**
 * Whether a press of this control still waits for the first mate's computer:
 * give `follow` what the press returned, and a press that asked nothing is
 * done already.
 */
export function useWorking(): [boolean, (asked: unknown) => void] {
  const [working, setWorking] = useState(false);
  const follow = useCallback((asked: unknown) => {
    if (!(asked instanceof Promise)) return;
    setWorking(true);
    const done = () => setWorking(false);
    asked.then(done, done);
  }, []);
  return [working, follow];
}

/** A button that reads as working from its press until the promise `onPress` returns ends. */
export function WorkingButton({
  onPress,
  ...props
}: Omit<ButtonProps, "pending" | "onClick"> & { onPress: () => unknown }) {
  const [working, follow] = useWorking();
  return <Button {...props} {...pendingWhile(working)} onClick={() => follow(onPress())} />;
}
