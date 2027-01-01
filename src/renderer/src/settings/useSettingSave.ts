import * as m from "@shared/i18n/messages.generated";
import { useEffect, useRef, useState } from "react";
import { useShellStore } from "../app/store";
import { SettingSave, type SettingSaveState } from "./settingSave";

/** The window's one line for a press whose own place is gone. */
const sayInWindow = (words: string) =>
  useShellStore.setState({
    pressNotice: { card: null, words: m.settingsPressNotMade({ words }) },
  });

export function useSettingSave<T>(read: () => Promise<T>, recoveryHint?: string) {
  const readRef = useRef(read);
  readRef.current = read;
  const [state, setState] = useState<SettingSaveState<T>>({
    value: null,
    saved: null,
    error: null,
    saving: false,
  });
  const [writer] = useState(
    () => new SettingSave(() => readRef.current(), setState, recoveryHint, sayInWindow),
  );
  useEffect(() => writer.follow(), [writer]);
  return {
    ...state,
    refresh: writer.refresh,
    apply: writer.apply,
    save: writer.save,
    send: writer.send,
    orSay: writer.orSay,
  };
}
