import { useState } from "react";

/**
 * A text field over a saved value: it reads the saved one until it is typed
 * in, and what was typed then stays until its save is made, so a refusal
 * never takes the words back.
 */
export function useDraft(saved: string) {
  const [typed, setTyped] = useState<string | null>(null);
  return {
    value: typed ?? saved,
    type: (next: string) => setTyped(next === saved ? null : next),
    /** The save of `sent` was made: the field reads the saved value again, unless more was typed since. */
    made: (sent: string) => setTyped((now) => (now === sent ? null : now)),
  };
}
