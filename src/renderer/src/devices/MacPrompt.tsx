import * as m from "@shared/i18n/messages.generated";
import { screenSharingHost } from "@shared/thisMac";
import { useCallback, useEffect, useRef, useState } from "react";
import { useShellStore } from "../app/store";
import { Button } from "../design";
import { thisDesktop } from "../design/core/desktop";

/** Only a live read can offer Stop. A task's older timeline lines outlive its command. */
export function MacPrompt({ task }: { task?: { id: string } }) {
  const taskId = task?.id;
  const mac = thisDesktop().mac;
  const share = useShellStore((s) => screenSharingHost(s.thisMac, mac));
  const [prompt, setPrompt] = useState<{ computer: string; token?: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(0);
  const read = useCallback(async () => {
    const request = ++latest.current;
    const answer = await window.infinitary.devices.macPrompt?.(task?.id).catch(() => null);
    if (request === latest.current) setPrompt(answer ?? null);
  }, [task]);
  useEffect(() => {
    void read();
    window.addEventListener("focus", read);
    return () => {
      latest.current += 1;
      window.removeEventListener("focus", read);
    };
  }, [read]);
  if (!prompt) return null;
  const { computer, token } = prompt;
  const act = async (action: Promise<boolean>) => {
    setFailed(!(await action.catch(() => false)));
    await read();
  };
  return (
    <div
      role="status"
      style={{ display: "grid", gap: "var(--space-2)", marginBlock: "var(--space-3)" }}
    >
      <span>
        {taskId ? m.accountsPrivacyOn({ computer }) : m.accountsLocalNetworkOn({ computer })}
      </span>
      {(share || (taskId && token)) && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--space-2)" }}>
          {taskId && token && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void act(window.infinitary.devices.stopCommand(taskId, token))}
            >
              {m.accountsStopCommand()}
            </Button>
          )}
          {share && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void act(window.infinitary.devices.screenSharing())}
            >
              {m.accountsOpenScreenSharing()}
            </Button>
          )}
        </div>
      )}
      {failed && <span>{m.accountsMacPromptFailed({ computer })}</span>}
    </div>
  );
}
