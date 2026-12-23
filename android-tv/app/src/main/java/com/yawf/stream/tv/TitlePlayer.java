package com.yawf.stream.tv;

import androidx.media3.common.C;
import androidx.media3.common.ForwardingPlayer;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;

/**
 * The player the on-screen buttons see while a server optimized stream plays.
 *
 * Such a stream holds the title from some point onward, with a clock that
 * starts at zero there. This shows the title's own time and length instead. A
 * jump inside the stream is an ordinary seek. For any other one the page is
 * asked for a stream that starts there, and the picture waits meanwhile.
 */
@UnstableApi
final class TitlePlayer extends ForwardingPlayer {
    /** Jumping this close past the end of the stream means its end. */
    private static final long END_TOLERANCE_MS = 2_000;
    /** A new part needs some film left in it, so a jump to the very end lands
     *  this far before it. */
    private static final long MIN_JUMP_TAIL_MS = 5_000;

    interface Jumps {
        /** Ask for a stream from here. A later call replaces an earlier one. */
        void onJump(long titleMs);

        /** The jump turned out not to be needed. */
        void onJumpCancelled();
    }

    private final long offsetMs;
    private final Jumps jumps;
    private long titleDurationMs;
    private long jumpMs = C.TIME_UNSET;
    private boolean playAfterJump;

    /** @param titleDurationMs the title's length, or C.TIME_UNSET */
    TitlePlayer(Player player, long offsetMs, long titleDurationMs, Jumps jumps) {
        super(player);
        this.offsetMs = offsetMs;
        this.titleDurationMs = titleDurationMs;
        this.jumps = jumps;
    }

    void setTitleDurationMs(long durationMs) {
        titleDurationMs = durationMs;
    }

    /** Seek in the stream's own time, which is what the page works in. */
    void seekInStream(long positionMs) {
        seekTo(offsetMs + positionMs);
    }

    boolean isJumping() {
        return jumpMs != C.TIME_UNSET;
    }

    /** The page could not prepare the jump, so carry on from here. */
    void jumpFailed() {
        if (!isJumping()) return;
        jumpMs = C.TIME_UNSET;
        if (playAfterJump) super.setPlayWhenReady(true);
    }

    private boolean inStream(long titleMs) {
        long start = titleMs - offsetMs;
        long end = super.getDuration();
        return start >= 0 && start <= (
            end == C.TIME_UNSET ? super.getBufferedPosition() : end + END_TOLERANCE_MS
        );
    }

    @Override
    public void seekTo(long titleMs) {
        long length = getDuration();
        long target = Math.max(0, length == C.TIME_UNSET ? titleMs : Math.min(titleMs, length));
        if (!inStream(target) && length != C.TIME_UNSET) {
            target = Math.max(0, Math.min(target, length - MIN_JUMP_TAIL_MS));
        }
        if (inStream(target)) {
            boolean jumping = isJumping();
            jumpMs = C.TIME_UNSET;
            long end = super.getDuration();
            long local = target - offsetMs;
            super.seekTo(end == C.TIME_UNSET ? local : Math.min(local, end));
            if (jumping) {
                jumps.onJumpCancelled();
                if (playAfterJump) super.setPlayWhenReady(true);
            }
            return;
        }
        boolean waiting = isJumping();
        if (!waiting) playAfterJump = super.getPlayWhenReady();
        jumpMs = target;
        if (!waiting) super.setPlayWhenReady(false);
        jumps.onJump(target);
    }

    @Override
    public void seekTo(int mediaItemIndex, long titleMs) {
        seekTo(titleMs == C.TIME_UNSET ? 0 : titleMs);
    }

    @Override
    public void seekToDefaultPosition() {
        seekTo(0);
    }

    @Override
    public void seekToDefaultPosition(int mediaItemIndex) {
        seekTo(0);
    }

    @Override
    public void seekToPrevious() {
        seekTo(0);
    }

    @Override
    public void seekToPreviousMediaItem() {
        seekTo(0);
    }

    @Override
    public void seekBack() {
        seekTo(getCurrentPosition() - getSeekBackIncrement());
    }

    @Override
    public void seekForward() {
        seekTo(getCurrentPosition() + getSeekForwardIncrement());
    }

    @Override
    public void play() {
        setPlayWhenReady(true);
    }

    @Override
    public void pause() {
        setPlayWhenReady(false);
    }

    @Override
    public void setPlayWhenReady(boolean playWhenReady) {
        if (isJumping()) playAfterJump = playWhenReady;
        else super.setPlayWhenReady(playWhenReady);
    }

    @Override
    public boolean getPlayWhenReady() {
        return isJumping() ? playAfterJump : super.getPlayWhenReady();
    }

    @Override
    public long getCurrentPosition() {
        return isJumping() ? jumpMs : offsetMs + super.getCurrentPosition();
    }

    @Override
    public long getContentPosition() {
        return getCurrentPosition();
    }

    @Override
    public long getBufferedPosition() {
        return isJumping() ? jumpMs : offsetMs + super.getBufferedPosition();
    }

    @Override
    public long getContentBufferedPosition() {
        return getBufferedPosition();
    }

    @Override
    public long getDuration() {
        long local = super.getDuration();
        if (local == C.TIME_UNSET) return titleDurationMs;
        return titleDurationMs == C.TIME_UNSET
            ? offsetMs + local
            : Math.max(titleDurationMs, offsetMs + local);
    }

    @Override
    public long getContentDuration() {
        return getDuration();
    }

    /** The buttons read lengths from the timeline when there is one, and that
     *  one only knows the stream. Without it they ask the methods above. Next
     *  would jump to the end of what is converted so far. */
    @Override
    public boolean isCommandAvailable(int command) {
        return command != COMMAND_GET_TIMELINE &&
            command != COMMAND_SEEK_TO_NEXT &&
            super.isCommandAvailable(command);
    }

    @Override
    public Commands getAvailableCommands() {
        return super.getAvailableCommands().buildUpon()
            .removeAll(COMMAND_GET_TIMELINE, COMMAND_SEEK_TO_NEXT)
            .build();
    }
}
