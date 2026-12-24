import { isTauri } from "./tauri";

/** Browsers keep the app shell in a service worker so it opens offline. The
 * packaged apps carry their own pages and must not have one: on Windows the
 * worker's requests miss those pages and reach whatever answers on port 80 of
 * this computer, and that page then has the app's access to native commands. */
export async function startAppWorker(
  workers: Pick<ServiceWorkerContainer, "register" | "getRegistrations">,
): Promise<void> {
  if (!isTauri()) {
    await workers.register("/sw.js");
    return;
  }
  const registered = await workers.getRegistrations();
  await Promise.all(registered.map((worker) => worker.unregister()));
}
