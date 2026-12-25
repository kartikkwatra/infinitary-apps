import { fileSizeWords } from "@shared/attachments";
import * as m from "@shared/i18n/messages.generated";
import { viewableType } from "@shared/viewableFiles";
import { useEffect, useRef, useState } from "react";
import { PictureViewer } from "../design/cards/PictureViewer";
import { TextReader } from "../design/cards/TextReader";
import { Button } from "../design/core/Button";
import { LABEL_GAP, ROW_GAP, SETTINGS_QUIET_TEXT, SettingError } from "./settingRows";

/** No runbook file loads as a page: even HTML, SVG and panel source open as plain text. */
async function readFile(id: string | undefined, file: string, signal: AbortSignal) {
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  let size: number | undefined;
  do {
    const next = await window.infinitary.settings.readRunbook(id, file, offset);
    signal.throwIfAborted();
    const bytes = Uint8Array.from(atob(next.data), (c) => c.charCodeAt(0));
    if ((size !== undefined && next.size !== size) || (bytes.length === 0 && next.size !== 0))
      throw new Error(m.settingsRunbooksFileFailed());
    pieces.push(bytes);
    offset += bytes.length;
    size = next.size;
  } while (offset < size);
  const type = pieces[0] && viewableType(pieces[0]);
  if (type?.kind === "picture") return { picture: new Blob(pieces, { type: type.type }) };
  return { text: await new Blob(pieces).text(), size };
}

export function RunbookFiles({ id, computer }: { id: string | undefined; computer: string }) {
  const [files, setFiles] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [shown, setShown] = useState<
    { name: string; src: string } | { name: string; text: string; size: number } | null
  >(null);
  const opener = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    void window.infinitary.settings.runbookFiles(id).then(
      (names) => {
        if (!controller.signal.aborted) setFiles(names);
      },
      () => {
        if (!controller.signal.aborted) setError(m.settingsRunbooksOpenFailed());
      },
    );
    return () => controller.abort();
  }, [id]);
  useEffect(
    () => () => {
      if (shown && "src" in shown) URL.revokeObjectURL(shown.src);
    },
    [shown],
  );

  const open = async (name: string, button: HTMLButtonElement) => {
    const signal = request.current?.signal;
    if (!signal || pending) return;
    opener.current = button;
    setPending(name);
    setError(null);
    try {
      const file = await readFile(id, name, signal);
      if (!signal.aborted)
        setShown(
          file.picture
            ? { name, src: URL.createObjectURL(file.picture) }
            : { name, text: file.text, size: file.size },
        );
    } catch {
      if (!signal.aborted) setError(m.settingsRunbooksFileFailed());
    } finally {
      if (!signal.aborted) setPending(null);
    }
  };
  const back = () => {
    setShown(null);
    opener.current?.focus();
  };
  const title = m.settingsRunbooksFilesOn({ computer });
  return (
    <section
      data-runbook-files=""
      aria-label={title}
      style={{
        flex: "0 0 100%",
        minWidth: 0,
        marginBlockStart: ROW_GAP,
        paddingBlockStart: ROW_GAP,
        borderBlockStart: "1px solid var(--line-1)",
      }}
    >
      {id && (
        <div
          style={{
            color: SETTINGS_QUIET_TEXT,
            fontSize: "var(--text-sm)",
            overflowWrap: "anywhere",
            marginBlockEnd: LABEL_GAP,
          }}
        >
          {title}
        </div>
      )}
      {!files && !error && <span>{m.uiButtonPending()}</span>}
      {files?.length === 0 ? (
        <span>{m.settingsRunbooksFilesEmpty()}</span>
      ) : (
        <div
          aria-busy={!files && !error}
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: LABEL_GAP,
            maxHeight: "30vh",
            overflow: "auto",
            padding: "var(--space-1)",
          }}
        >
          {files?.map((name) => (
            <Button
              key={name}
              size="sm"
              variant="secondary"
              pending={pending === name}
              disabled={pending !== null}
              style={{ whiteSpace: "normal", overflowWrap: "anywhere", maxWidth: "100%" }}
              onClick={(event) => void open(name, event.currentTarget)}
            >
              {name}
            </Button>
          ))}
        </div>
      )}
      <SettingError error={error} />
      {shown &&
        ("src" in shown ? (
          <PictureViewer
            title={title}
            pictures={[{ src: shown.src, alt: shown.name, width: 0, height: 0 }]}
            index={0}
            onClose={back}
          />
        ) : (
          <TextReader
            marker="data-runbook-reader"
            label={title}
            name={shown.name}
            size={fileSizeWords(shown.size)}
            content={{ text: shown.text }}
            closeLabel={m.uiPictureViewerClose()}
            onClose={back}
          />
        ))}
    </section>
  );
}
