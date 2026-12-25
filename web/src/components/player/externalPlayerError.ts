/** What to say when another player on the computer could not be opened. This
 * app's own errors explain themselves; the rest is the system's wording. */
export function externalPlayerError(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "No other player could be opened. Install VLC, IINA or mpv, then try again.";
}
