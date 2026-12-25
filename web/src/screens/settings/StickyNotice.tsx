import { useEffect } from "react";

import { Icon } from "../../components/Icon";

/** How long a success message stays before it clears itself. */
const MESSAGE_MS = 8000;

/** The result of an action on a long Settings page. It stays at the top of the
 *  screen while the page scrolls, because the button that was pressed can be
 *  many screens below the start of the page. It takes no room of its own, so
 *  the page does not move when it appears or goes away. Errors stay until they
 *  are closed or the next action starts. */
export function StickyNotice({
  message,
  error,
  onClear,
}: {
  message: string | null;
  error: string | null;
  onClear: () => void;
}) {
  useEffect(() => {
    if (message == null || error != null) return;
    const timer = window.setTimeout(onClear, MESSAGE_MS);
    return () => window.clearTimeout(timer);
    // Only a new message restarts the clock, not a parent re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message, error]);

  // Nothing is drawn while there is nothing to say: an element that sticks costs
  // a drawing layer, and pushes everything after it into layers of its own.
  if (message == null && error == null) return null;

  return (
    <div className="settings-notice">
      <div className="settings-notice-card">
        <div>
          {error != null && (
            <p className="settings-status is-error" role="alert">
              {error}
            </p>
          )}
          {message != null && (
            <p className="settings-status" role="status">
              {message}
            </p>
          )}
        </div>
        <button
          type="button"
          className="settings-notice-close"
          aria-label="Close message"
          onClick={onClear}
        >
          <Icon name="xmark" size={14} />
        </button>
      </div>
    </div>
  );
}
