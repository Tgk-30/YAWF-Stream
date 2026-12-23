// Two apps drop a page's file downloads without a word: the Mac app and the
// Android phone app. Both can put the file in Downloads themselves when asked.

import { deviceKind } from "./platform";
import { isDesktopTauri } from "./tauri";

const BRIDGE_NAME = "__YAWF_SAVE_FILE__";
const REPLY_TIMEOUT_MS = 30_000;

interface SaveFileBridge {
  postMessage(message: string): void;
  addEventListener(type: "message", listener: (event: { data?: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data?: unknown }) => void): void;
}

function androidBridge(): SaveFileBridge | null {
  const bridge = (globalThis as Record<string, unknown>)[BRIDGE_NAME] as
    Partial<SaveFileBridge> | null | undefined;
  return typeof bridge?.postMessage === "function" &&
    typeof bridge.addEventListener === "function" &&
    typeof bridge.removeEventListener === "function"
    ? (bridge as SaveFileBridge)
    : null;
}

function requestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function saveOnAndroid(bridge: SaveFileBridge, name: string, text: string): Promise<void> {
  const id = requestId();
  return new Promise<void>((resolve, reject) => {
    const finish = (saved: boolean) => {
      window.clearTimeout(timer);
      bridge.removeEventListener("message", onReply);
      if (saved) resolve();
      else reject(new Error("The file could not be saved."));
    };
    const onReply = (event: { data?: unknown }) => {
      let reply: { requestId?: unknown; saved?: unknown };
      try {
        reply = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (reply?.requestId === id) finish(reply.saved === true);
    };
    const timer = window.setTimeout(() => finish(false), REPLY_TIMEOUT_MS);
    bridge.addEventListener("message", onReply);
    try {
      bridge.postMessage(JSON.stringify({ requestId: id, name, text }));
    } catch {
      finish(false);
    }
  });
}

/** Save the text through the app around this page. Rejects when the app is too
 * old to do it or could not. */
export async function saveToDownloads(name: string, text: string): Promise<void> {
  const bridge = androidBridge();
  if (bridge != null) return saveOnAndroid(bridge, name, text);
  if (!isDesktopTauri() || deviceKind() !== "mac") {
    throw new Error("This app can't save files.");
  }
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke<string>("save_to_downloads", { name, text });
}
