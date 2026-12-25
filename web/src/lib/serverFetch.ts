/** Every request to the YAWF server goes through here, so a server that went
 * away is reported the same way on every page: in plain words instead of the
 * browser's "Failed to fetch", and with the connection message shown at once
 * (HostAvailabilityBanner listens for the event and checks for itself). */

export const SERVER_REQUEST_FAILED_EVENT = "yawf:server-request-failed";
/** Sent once the server answers again after the connection was lost. */
export const SERVER_RETURNED_EVENT = "yawf:server-returned";
/** Sent once settings that could not be saved are stored after all (AppStore). */
export const LOST_SETTINGS_SAVED_EVENT = "yawf:lost-settings-saved";
/** Another profile is shown. The detail is its id with the mode in front. */
export const PROFILE_CHANGED_EVENT = "yawf:profile-changed";
export const SERVER_UNREACHABLE_MESSAGE = "The server could not be reached.";

function reportFailure(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(SERVER_REQUEST_FAILED_EVENT));
  }
}

export async function serverFetch(
  url: string,
  init: RequestInit,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    // A cancelled request is a DOMException and stays as it is.
    if (!(error instanceof TypeError)) throw error;
    reportFailure();
    throw new Error(SERVER_UNREACHABLE_MESSAGE);
  }
  // What a proxy in front of a stopped server answers.
  if (response.status === 502 || response.status === 503 || response.status === 504) {
    reportFailure();
  }
  return response;
}
