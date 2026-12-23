package com.yawf.stream.tv;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.hls.DefaultHlsExtractorFactory;
import androidx.media3.exoplayer.hls.HlsMediaSource;

import org.junit.Test;

import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Chunkless preparation names the optimized stream's audio from the playlist
 * alone, which has no language for audio inside the variant, so the player's
 * Audio menu offered "Unknown" instead of the track's language.
 */
public final class HlsSourceTest {
    @Test
    public void preparesFromTheFirstSegmentSoTracksKeepTheirLanguage() throws Exception {
        HlsMediaSource.Factory factory = HlsSource.factory(new DefaultHttpDataSource.Factory());
        Field chunkless = HlsMediaSource.Factory.class.getDeclaredField("allowChunklessPreparation");
        chunkless.setAccessible(true);
        assertFalse(chunkless.getBoolean(factory));
    }

    @Test
    public void offersNoCaptionTrackThePlaylistDoesNotDeclare() throws Exception {
        HlsMediaSource.Factory factory = HlsSource.factory(new DefaultHttpDataSource.Factory());
        Field extractors = HlsMediaSource.Factory.class.getDeclaredField("extractorFactory");
        extractors.setAccessible(true);
        Object extractorFactory = extractors.get(factory);
        assertTrue(extractorFactory instanceof DefaultHlsExtractorFactory);
        Field expose = DefaultHlsExtractorFactory.class.getDeclaredField("exposeCea608WhenMissingDeclarations");
        expose.setAccessible(true);
        assertFalse(expose.getBoolean(extractorFactory));
        Field flags = DefaultHlsExtractorFactory.class.getDeclaredField("payloadReaderFactoryFlags");
        flags.setAccessible(true);
        assertEquals("otherwise the default extractor", 0, flags.getInt(extractorFactory));
    }

    @Test
    public void onlyTheHlsTypeUsesIt() {
        assertTrue(HlsSource.handles(PlaybackContentType.normalize("application/x-mpegURL")));
        assertTrue(HlsSource.handles(PlaybackContentType.normalize("application/vnd.apple.mpegurl")));
        assertFalse(HlsSource.handles("video/mp4"));
        assertFalse(HlsSource.handles(null));
    }

    @Test
    public void thePlayerUsesItForHlsAndKeepsTheDefaultForTheRest() throws Exception {
        String source = mainActivitySource();
        String routing = "            if (HlsSource.handles(contentType)) {\n"
            + "                player.setMediaSource(HlsSource.factory(http).createMediaSource(item));\n"
            + "            } else {\n"
            + "                player.setMediaItem(item);\n"
            + "            }\n";
        assertEquals("route HLS once, before preparing", 1, source.split(java.util.regex.Pattern.quote(routing), -1).length - 1);
        assertTrue("the start position still applies", source.indexOf(routing) < source.indexOf("player.seekTo(Math.round(startSeconds * 1_000));"));
        assertTrue(source.contains(".setMediaSourceFactory(new DefaultMediaSourceFactory(http))"));
    }

    private static String mainActivitySource() throws Exception {
        for (Path path : new Path[] {
            Path.of("src/main/java/com/yawf/stream/tv/MainActivity.java"),
            Path.of("app/src/main/java/com/yawf/stream/tv/MainActivity.java")
        }) {
            if (Files.isRegularFile(path)) {
                return new String(Files.readAllBytes(path), StandardCharsets.UTF_8);
            }
        }
        throw new AssertionError("MainActivity.java not found");
    }
}
