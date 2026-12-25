import { isBundledAndroidApp, saveServerURL } from "./serverMode";

const CHECK_TIMEOUT_MS = 10_000;
const UNREACHABLE =
  "YAWF Stream could not reach that server. Check the address and that the server is running.";
const NOT_TRUSTED =
  "That server is running, but it does not let this app connect to it directly. Open its address in a browser instead, or ask its owner to trust this app.";

async function requestHealth(baseURL: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    return await fetch(`${baseURL}/api/health`, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** Whether anything answers there. The reply stays hidden from the page, so
 * this needs no permission from the server. */
async function answers(baseURL: string): Promise<boolean> {
  try {
    await requestHealth(baseURL, { mode: "no-cors", credentials: "omit", cache: "no-store" });
    return true;
  } catch {
    return false;
  }
}

/** Check a server address typed in Settings and switch to it.
 *
 * The Android app opens the server itself, as the first-run choice does: a
 * server does not let the app's own pages sign in from another address.
 * Everywhere else the app keeps its page and reloads into Server Mode. */
export async function connectToServer(
  baseURL: string,
): Promise<"opening" | "sign-in" | "setup"> {
  if (isBundledAndroidApp()) {
    if (!(await answers(baseURL))) throw new Error(UNREACHABLE);
    saveServerURL(baseURL, { follow: true });
    window.location.assign(baseURL);
    return "opening";
  }

  let response: Response;
  let text: string;
  try {
    response = await requestHealth(baseURL, { method: "GET", credentials: "include" });
    text = await response.text();
  } catch {
    throw new Error((await answers(baseURL)) ? NOT_TRUSTED : UNREACHABLE);
  }
  let health: { ok?: unknown; setupRequired?: unknown } = {};
  try {
    health = JSON.parse(text) as typeof health;
  } catch {
    // Something else answered. It is reported below as a failed check.
  }
  if (!response.ok || health.ok !== true) {
    throw new Error(`That address did not answer like a YAWF Stream server (${response.status}).`);
  }
  saveServerURL(baseURL);
  return health.setupRequired === true ? "setup" : "sign-in";
}
