package com.yawf.stream.tv;

import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * A paired phone controls the native player through the page. Without this
 * bridge the phone shows Nothing playing while the TV plays a title.
 */
public final class MainActivityRemoteControlContractTest {
    @Test
    public void thePageCanSendBoundedPhoneCommandsToThePlayer() throws Exception {
        String source = mainActivitySource();
        int control = source.indexOf("public void control(String payload)");
        assertTrue("missing the control bridge method", control >= 0);
        String annotation = source.substring(Math.max(0, control - 200), control);
        assertTrue("control must be visible to the page", annotation.contains("@JavascriptInterface"));
        String body = source.substring(control, source.indexOf("\n        }\n", control));
        assertTrue("an oversized payload is ignored", body.contains("payload.length() > 256"));
        assertTrue("commands run on the main thread", body.contains("mainHandler.post(() -> applyRemoteControl(payload))"));

        int apply = source.indexOf("private void applyRemoteControl(String payload)");
        assertTrue("missing applyRemoteControl", apply >= 0);
        String handler = source.substring(apply, source.indexOf("\n    }\n", apply));
        assertTrue("nothing to control without a player", handler.contains("current == null || closingPlayer"));
        for (String type : new String[] {"play", "pause", "seek-relative", "seek-absolute", "volume", "mute"}) {
            assertTrue("missing " + type, handler.contains("case \"" + type + "\":"));
        }
        assertTrue("a time that is not a number is ignored", handler.contains("if (!isFinite(value)) return;"));
        assertTrue("an unknown command changes nothing", handler.contains("default:\n                return;"));
        assertTrue(handler.contains("current.setVolume(playerMuted ? 0f : playerVolume)"));
        assertTrue("the phone hears the result at once",
            handler.contains("reportProgress();"));
    }

    @Test
    public void progressTellsThePhoneWhatTheTVIsDoing() throws Exception {
        String source = mainActivitySource();
        int progress = source.indexOf("private JSONObject playbackProgress()");
        assertTrue("missing playbackProgress", progress >= 0);
        String body = source.substring(progress, source.indexOf("\n    }\n", progress));
        assertTrue(body.contains("detail.put(\"playing\", current != null && current.getPlayWhenReady()"));
        assertTrue("a film that has ended is not playing",
            body.contains("&& current.getPlaybackState() != Player.STATE_ENDED)"));
        assertTrue("the page hears of the end at once",
            source.contains("if (state == Player.STATE_ENDED) reportProgress();"));
        assertTrue(body.contains("detail.put(\"volume\", (double) playerVolume)"));
        assertTrue(body.contains("detail.put(\"muted\", playerMuted)"));

        int listener = source.indexOf("public void onPlayWhenReadyChanged(boolean playWhenReady, int reason)");
        assertTrue("the TV's own Play and Pause must reach the phone", listener >= 0);
        int start = source.indexOf("private void startNativePlayback(String payload)");
        assertTrue(start >= 0);
        String playback = source.substring(start, listener);
        assertTrue("only another part of the same title keeps its volume",
            playback.contains("titleTimeline != null && titleTimeline.optBoolean(\"continued\") ? player : null;"));
        assertTrue("each title starts at full volume",
            playback.contains("float volume = previous == null ? 1f : playerVolume;"));
        assertTrue(playback.contains("boolean muted = previous != null && playerMuted;"));
        assertTrue("the choices are read before the old player goes",
            playback.indexOf("previous.getTrackSelectionParameters()") < playback.indexOf("releasePlayer(false);"));
    }

    @Test
    public void aJumpOutsideTheStreamAsksThePageOnceAndAlwaysEnds() throws Exception {
        String source = mainActivitySource();
        int timeline = source.indexOf("private TitlePlayer titlePlayer(ExoPlayer stream, JSONObject timeline)");
        assertTrue("missing the title timeline", timeline >= 0);
        String jumps = source.substring(timeline, source.indexOf("\n    }\n", timeline));
        assertTrue("several presses become one request",
            jumps.indexOf("mainHandler.removeCallbacks(askPageToJump);") <
                jumps.indexOf("mainHandler.postDelayed(askPageToJump, JUMP_SETTLE_MS);"));
        assertTrue("a server that never answers is given up on",
            jumps.contains("mainHandler.postDelayed(giveUpJump, JUMP_TIMEOUT_MS);"));

        int release = source.indexOf("private void releasePlayer(boolean notifyWeb)");
        String body = source.substring(release, source.indexOf("\n    }\n", release));
        assertTrue("closing the player ends a jump", body.contains("clearJump();"));
        assertTrue(body.contains("titlePlayer = null;"));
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
