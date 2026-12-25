package com.yawf.stream.tv;

import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * The page keeps Android's keyboard closed while the remote only moves onto a
 * text field; Select must open it, or the field cannot be typed into at all.
 */
public final class MainActivityKeyboardContractTest {
    @Test
    public void selectAsksThePageAndOpensTheKeyboardForAHeldField() throws Exception {
        String source = mainActivitySource();
        int dispatch = source.indexOf("public boolean dispatchKeyEvent(KeyEvent event)");
        assertTrue("missing dispatchKeyEvent", dispatch >= 0);
        String body = source.substring(dispatch, source.indexOf("\n    }\n", dispatch));
        assertTrue(body.contains("KeyEvent.ACTION_DOWN"));
        assertTrue(body.contains("getRepeatCount() == 0"));
        assertTrue("the player has its own Select", body.contains("player == null"));
        assertTrue(body.contains("openKeyboardIfPageAsks(event.getKeyCode() == KeyEvent.KEYCODE_DPAD_CENTER)"));
        assertTrue("the key must still reach the page", body.contains("return super.dispatchKeyEvent(event);"));

        assertTrue(source.contains("keyCode == KeyEvent.KEYCODE_DPAD_CENTER"));
        // The page's raw answer: true (keyboard) or "select" (a combobox option).
        assertTrue(source.contains("? window.__yawfTVEdit() : false"));
        int open = source.indexOf("private void openKeyboardIfPageAsks(boolean centerKey)");
        assertTrue("missing openKeyboardIfPageAsks", open >= 0);
        String opener = source.substring(open, source.indexOf("\n    }\n", open));
        assertTrue(opener.contains("evaluateJavascript(TV_EDIT_SCRIPT"));
        assertTrue(opener.contains("\"true\".equals(result)"));
        assertTrue("a replaced WebView must not open the keyboard", opener.contains("acceptsWebViewCallback(view, sessionId)"));
        assertTrue(opener.contains("showSoftInput(view"));
    }

    @Test
    public void selectOnAComboboxSendsTheDroppedCentreKeyOnAsEnter() throws Exception {
        String source = mainActivitySource();
        int open = source.indexOf("private void openKeyboardIfPageAsks(boolean centerKey)");
        assertTrue(open >= 0);
        String opener = source.substring(open, source.indexOf("\n    }\n", open));
        // Only the D-pad centre: a keyboard's Enter already reached the page.
        assertTrue(opener.contains("centerKey && \"\\\"select\\\"\".equals(result)"));
        assertTrue(opener.contains("new KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_ENTER)"));
        assertTrue(opener.contains("new KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_ENTER)"));
        int select = opener.indexOf("select");
        assertTrue("checked only for a current WebView",
            opener.indexOf("acceptsWebViewCallback(view, sessionId)") < select);
    }

    @Test
    public void theKeyboardTickConnectsAndTheKeyboardCloses() throws Exception {
        String source = mainActivitySource();
        int address = source.indexOf("EditText address = new EditText(this);");
        assertTrue("missing the address field", address >= 0);
        String setup = source.substring(address, source.indexOf("root.addView(panel, panelParams);", address));
        assertTrue(setup.contains("setImeOptions(EditorInfo.IME_ACTION_GO)"));
        assertTrue(setup.contains("address.setOnEditorActionListener("));
        assertTrue(setup.contains("connect.performClick()"));
        assertTrue("Enter arrives twice and must connect once",
            setup.contains("event == null || event.getAction() == KeyEvent.ACTION_DOWN"));
        int hide = setup.indexOf("hideSoftInputFromWindow(");
        assertTrue("missing hideSoftInputFromWindow", hide >= 0);
        assertTrue("close the keyboard before the page opens", hide < setup.indexOf("requestWebApp();"));
    }

    private static String mainActivitySource() throws IOException {
        for (Path path : new Path[] {
            Path.of("src/main/java/com/yawf/stream/tv/MainActivity.java"),
            Path.of("app/src/main/java/com/yawf/stream/tv/MainActivity.java")
        }) {
            if (Files.isRegularFile(path)) {
                return new String(Files.readAllBytes(path), StandardCharsets.UTF_8);
            }
        }
        throw new IOException("MainActivity.java not found from the test working directory");
    }
}
