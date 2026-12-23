package com.yawf.stream.tv;

/** A page attempt can be resolved once, regardless of late renderer callbacks. */
final class WebPageStartup {
    static final long ATTEMPT_TIMEOUT_MS = 10_000;
    static final long PROBE_INTERVAL_MS = 250;

    // The existence of a document or a successful HTTP status alone does not
    // mean the screen rendered. Also allow a same-origin login/interstitial
    // that is not part of the React shell, without extracting any page text.
    static final String PAGE_READY_SCRIPT = """
        (() => {
            const root = document.getElementById('root');
            if (root) return !!root.firstElementChild;
            const body = document.body;
            return document.readyState !== 'loading' && !!body &&
                (!!body.querySelector('form, iframe') || !!body.innerText.trim());
        })();
        """;

    enum Timeout { IGNORE, RETRY, SHOW_ERROR }

    private final boolean retryAllowed;
    private boolean pending = true;

    WebPageStartup(boolean retryAllowed) {
        this.retryAllowed = retryAllowed;
    }

    boolean ready() {
        if (!pending) return false;
        pending = false;
        return true;
    }

    Timeout timeout() {
        if (!pending) return Timeout.IGNORE;
        pending = false;
        return retryAllowed ? Timeout.RETRY : Timeout.SHOW_ERROR;
    }

    void cancel() {
        pending = false;
    }
}
