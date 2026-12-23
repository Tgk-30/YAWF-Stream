// What a restart of the desktop app would cut off, besides what is on screen.

import { getStore } from "../storage";
import { isServerMode } from "./serverMode";
import { desktopServerStatus } from "./tauri";

/** True while this computer hosts for others, or is still saving a film. */
export async function isDesktopWorking(): Promise<boolean> {
  const [hosting, saving] = await Promise.all([
    desktopServerStatus()
      .then((status) => status.running || status.starting === true)
      .catch(() => false),
    isServerMode()
      ? false
      : getStore()
          .listDownloads()
          .then((all) =>
            all.some(({ status }) =>
              ["queued", "resolving", "downloading", "optimizing"].includes(status),
            ),
          )
          .catch(() => false),
  ]);
  return hosting || saving;
}
