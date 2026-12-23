package com.yawf.stream.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import androidx.media3.common.C;
import androidx.media3.common.Player;

import org.junit.Test;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/** A stream that holds a 10 minute title from 1:30 to, so far, 5:00. */
public final class TitlePlayerTest {
    private static final long OFFSET = 90_000;
    private static final long TITLE = 600_000;

    private long position = 5_000;
    private long duration = 210_000;
    private long buffered = 40_000;
    private boolean playing = true;
    private final List<String> events = new ArrayList<>();

    private final TitlePlayer title = title(TITLE);

    private TitlePlayer title(long titleDuration) {
        return new TitlePlayer(stream(), OFFSET, titleDuration, new TitlePlayer.Jumps() {
            @Override
            public void onJump(long titleMs) {
                events.add("ask " + titleMs);
            }

            @Override
            public void onJumpCancelled() {
                events.add("cancel");
            }
        });
    }

    private Player stream() {
        return (Player) Proxy.newProxyInstance(
            Player.class.getClassLoader(),
            new Class<?>[] {Player.class},
            (proxy, method, args) -> {
                switch (method.getName()) {
                    case "getCurrentPosition":
                        return position;
                    case "getDuration":
                        return duration;
                    case "getBufferedPosition":
                        return buffered;
                    case "getSeekBackIncrement":
                        return 5_000L;
                    case "getSeekForwardIncrement":
                        return 15_000L;
                    case "getPlayWhenReady":
                        return playing;
                    case "setPlayWhenReady":
                        playing = (Boolean) args[0];
                        return null;
                    case "seekTo":
                        position = (Long) args[0];
                        events.add("seek " + position);
                        return null;
                    case "isCommandAvailable":
                        return true;
                    default:
                        throw new AssertionError("unexpected " + method);
                }
            }
        );
    }

    @Test
    public void showsTheTitlesOwnTimeAndLength() {
        assertEquals(95_000, title.getCurrentPosition());
        assertEquals(95_000, title.getContentPosition());
        assertEquals(130_000, title.getContentBufferedPosition());
        assertEquals(TITLE, title.getContentDuration());
        // Until the page knows the length, the stream's end is the best guess.
        assertEquals(300_000, title(C.TIME_UNSET).getDuration());
        // The buttons take lengths from a timeline when they can get one.
        assertFalse(title.isCommandAvailable(Player.COMMAND_GET_TIMELINE));
        assertTrue(title.isCommandAvailable(Player.COMMAND_SEEK_BACK));
        // There is no next title to go to.
        assertFalse(title.isCommandAvailable(Player.COMMAND_SEEK_TO_NEXT));
    }

    @Test
    public void seeksInsideTheStreamWithoutAsking() {
        title.seekForward();
        title.seekTo(100_000);
        title.seekTo(0, 200_000);
        title.seekInStream(1_000);
        title.seekTo(301_000);
        assertEquals(
            Arrays.asList("seek 20000", "seek 10000", "seek 110000", "seek 1000", "seek 210000"),
            events
        );
        assertFalse(title.isJumping());
        assertTrue(playing);
    }

    @Test
    public void rewindsPastTheResumePoint() {
        title.seekBack();
        assertEquals(Collections.singletonList("seek 0"), events);
        events.clear();
        title.seekBack();
        assertTrue(title.isJumping());
        assertFalse("the picture waits", playing);
        assertTrue("the button still says it plays", title.getPlayWhenReady());
        assertEquals(85_000, title.getCurrentPosition());
        // More presses go on from there.
        title.seekBack();
        assertEquals(80_000, title.getCurrentPosition());
        title.seekToPrevious();
        assertEquals(0, title.getCurrentPosition());
        title.seekBack();
        assertEquals(Arrays.asList("ask 85000", "ask 80000", "ask 0", "ask 0"), events);
    }

    @Test
    public void jumpsAheadOfWhatIsConverted() {
        title.seekTo(450_000);
        title.seekTo(999_000);
        assertEquals(Arrays.asList("ask 450000", "ask 595000"), events);
    }

    @Test
    public void comesBackWithoutAnotherStream() {
        title.seekTo(30_000);
        title.seekTo(120_000);
        assertEquals(Arrays.asList("ask 30000", "seek 30000", "cancel"), events);
        assertFalse(title.isJumping());
        assertTrue(playing);
    }

    @Test
    public void carriesOnWhenTheJumpFails() {
        title.seekTo(30_000);
        title.jumpFailed();
        assertEquals(95_000, title.getCurrentPosition());
        assertTrue(playing);
        // Paused before or during the wait stays paused.
        title.seekTo(30_000);
        title.pause();
        title.jumpFailed();
        assertFalse(playing);
        title.seekTo(30_000);
        assertFalse(title.getPlayWhenReady());
        title.jumpFailed();
        assertFalse(playing);
    }

    @Test
    public void aJumpToTheVeryEndLeavesSomeFilmToPlay() {
        title.seekTo(TITLE);
        assertEquals(Collections.singletonList("ask 595000"), events);
    }

    @Test
    public void theEndIsReachedDirectlyWhenTheStreamHoldsIt() {
        duration = TITLE - OFFSET;
        title.seekTo(TITLE);
        assertEquals(Collections.singletonList("seek " + (TITLE - OFFSET)), events);
    }
}
