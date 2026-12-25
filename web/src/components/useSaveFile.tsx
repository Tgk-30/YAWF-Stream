// Save text as a file, or be honest that this app can't.
//
// A page saves a file through a link's `download` attribute. Browsers do that,
// but the Mac app and the Android apps drop it without a word, so "Backup
// downloaded" was shown for a backup that did not exist. Those apps are asked
// to put the file in Downloads. Where that fails the text is offered to copy,
// and the caller is told which of the three happened.

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { isAndroidAppUiContext } from "../lib/androidExternalPlayer";
import { copyText } from "../lib/copyText";
import { hasAndroidTVBridge } from "../lib/androidTV";
import { deviceKind } from "../lib/platform";
import { saveToDownloads } from "../lib/saveToDownloads";
import { isTauri } from "../lib/tauri";
import { useModalA11y } from "./useModalA11y";
import "./Confirm.css";

/** "saved" by the browser, "in Downloads" by the app, "copied" by hand. */
export type SaveResult = "saved" | "in Downloads" | "copied" | "none";

/** What happened, to end "The backup was …". */
export const SAVED_AS: Record<Exclude<SaveResult, "none">, string> = {
  saved: "downloaded",
  "in Downloads": "saved to your Downloads folder",
  copied: "copied",
};

interface TextFile {
  text: string;
  name: string;
}

function canSaveFiles(): boolean {
  return !(
    (isTauri() && deviceKind() === "mac") ||
    isAndroidAppUiContext() ||
    hasAndroidTVBridge()
  );
}

export function useSaveFile(): [
  (text: string, name: string, type: string) => Promise<SaveResult>,
  ReactNode,
] {
  const [file, setFile] = useState<TextFile | null>(null);
  const reply = useRef<((result: SaveResult) => void) | null>(null);
  const finish = useCallback((result: SaveResult) => {
    reply.current?.(result);
    reply.current = null;
    setFile(null);
  }, []);
  const mounted = useRef(true);
  const save = useCallback(async (text: string, name: string, type: string) => {
    if (canSaveFiles()) {
      const url = URL.createObjectURL(new Blob([text], { type }));
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      return "saved";
    }
    try {
      await saveToDownloads(name, text);
      return "in Downloads";
    } catch {
      if (!mounted.current) return "none";
    }
    reply.current?.("none");
    setFile({ text, name });
    return new Promise<SaveResult>((resolve) => {
      reply.current = resolve;
    });
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reply.current?.("none");
    };
  }, []);

  return [save, file && <CopyDialog key={file.name} file={file} onDone={finish} />];
}

function CopyDialog({
  file,
  onDone,
}: {
  file: TextFile;
  onDone: (result: SaveResult) => void;
}) {
  const close = () => onDone("none");
  const ref = useModalA11y<HTMLDivElement>(close);
  const text = useRef<HTMLTextAreaElement>(null);
  const [failed, setFailed] = useState(false);

  async function copy() {
    try {
      await copyText(file.text);
      onDone("copied");
    } catch {
      setFailed(true);
      text.current?.select();
    }
  }

  return createPortal(
    <div className="confirm-backdrop" onClick={close}>
      <div
        ref={ref}
        className="confirm glass-hero glass-lit"
        role="dialog"
        aria-modal="true"
        aria-labelledby="copy-title"
        aria-describedby="copy-body"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="copy-title">Copy this to keep it</h2>
        <p id="copy-body" className="t-secondary">
          The file couldn't be saved here. Copy the text and paste it into a
          plain text file named <strong>{file.name}</strong>
        </p>
        <textarea
          ref={text}
          className="confirm-text glass-rest"
          aria-label="Text to copy"
          readOnly
          rows={6}
          value={file.text}
        />
        {failed && (
          <p role="alert">It couldn't be copied for you. The text is selected, so copy it by hand.</p>
        )}
        <div className="confirm-actions">
          <button type="button" className="btn" onClick={close}>
            Close
          </button>
          <button type="button" className="btn btn-prominent" onClick={() => void copy()}>
            Copy text
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
