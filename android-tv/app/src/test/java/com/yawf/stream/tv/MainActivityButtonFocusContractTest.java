package com.yawf.stream.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/** The Connect, Try again and Change server buttons must show focus clearly. */
public final class MainActivityButtonFocusContractTest {
    @Test
    public void everyNativeButtonComesFromTheFocusStyledHelper() throws Exception {
        String source = mainActivitySource();
        assertEquals(1, occurrences(source, "new Button(this)"));
        int helper = source.indexOf("private Button nativeStatusButton(int text)");
        assertTrue("missing nativeStatusButton", helper >= 0);
        String body = source.substring(helper, source.indexOf("\n    }\n", helper));
        assertTrue(body.contains("new Button(this)"));
        assertTrue(body.contains("android.R.attr.state_focused"));
        assertTrue(body.contains("setBackgroundTintList("));
        assertTrue(body.contains("R.color.yawf_cyan"));
        assertTrue("focused text must not stay black on gray", !body.contains("Color.BLACK"));
    }

    @Test
    public void connectRetryAndChangeServerUseTheHelper() throws Exception {
        String source = mainActivitySource();
        assertTrue(source.contains("Button connect = nativeStatusButton(R.string.connect);"));
        assertTrue(source.contains("Button retry = nativeStatusButton(R.string.try_again);"));
        assertTrue(source.contains("Button change = nativeStatusButton(R.string.change_server);"));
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

    private static int occurrences(String source, String value) {
        int count = 0;
        int offset = 0;
        while ((offset = source.indexOf(value, offset)) >= 0) {
            count += 1;
            offset += value.length();
        }
        return count;
    }
}
