package com.yawf.stream.tv;

import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public final class WebPageStartupTest {
    @Test
    public void aRenderedPageSuppressesTheTimeout() {
        WebPageStartup start = new WebPageStartup(true);
        assertTrue(start.ready());
        assertEquals(WebPageStartup.Timeout.IGNORE, start.timeout());
        assertFalse(start.ready());
    }

    @Test
    public void onlyOneAutomaticRetryIsAllowedAndLateResultsAreIgnored() {
        WebPageStartup initial = new WebPageStartup(true);
        assertEquals(WebPageStartup.Timeout.RETRY, initial.timeout());
        assertFalse(initial.ready());
        assertEquals(WebPageStartup.Timeout.IGNORE, initial.timeout());

        WebPageStartup retry = new WebPageStartup(false);
        assertEquals(WebPageStartup.Timeout.SHOW_ERROR, retry.timeout());
        assertFalse(retry.ready());
        assertEquals(WebPageStartup.Timeout.IGNORE, retry.timeout());
    }

    @Test
    public void anAbandonedPageCannotRecoverOrRetry() {
        WebPageStartup abandoned = new WebPageStartup(true);
        abandoned.cancel();
        assertFalse(abandoned.ready());
        assertEquals(WebPageStartup.Timeout.IGNORE, abandoned.timeout());

        WebPageStartup replacement = new WebPageStartup(true);
        assertTrue(replacement.ready());
    }
}
