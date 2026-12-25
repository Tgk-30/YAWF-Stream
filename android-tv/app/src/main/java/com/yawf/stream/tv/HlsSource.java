package com.yawf.stream.tv;

import androidx.media3.common.MimeTypes;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.exoplayer.hls.DefaultHlsExtractorFactory;
import androidx.media3.exoplayer.hls.HlsMediaSource;
import androidx.media3.extractor.text.DefaultSubtitleParserFactory;

/**
 * The server's optimized stream carries its audio inside each HLS variant,
 * with no audio rendition tag in the playlist. Media3's chunkless preparation
 * names tracks from the playlist alone, so the player's Audio menu called that
 * track "Unknown". Preparing from the first segment reads the language and
 * channels the segment itself carries.
 *
 * Preparing that way also exposes a caption track that the playlist does not
 * declare, which the CC menu showed as a selected "Unknown". Chunkless
 * preparation never offered it, so it stays off; declared captions still show.
 */
@UnstableApi
final class HlsSource {
    private HlsSource() {}

    /** The page sends HLS as this type; PlaybackContentType normalizes it. */
    static boolean handles(String contentType) {
        return MimeTypes.APPLICATION_M3U8.equals(contentType);
    }

    /** Subtitle handling matches what DefaultMediaSourceFactory gives HLS. */
    static HlsMediaSource.Factory factory(DataSource.Factory dataSource) {
        return new HlsMediaSource.Factory(dataSource)
            .setAllowChunklessPreparation(false)
            .setExtractorFactory(new DefaultHlsExtractorFactory(
                /* payloadReaderFactoryFlags= */ 0,
                /* exposeCea608WhenMissingDeclarations= */ false
            ))
            .setSubtitleParserFactory(new DefaultSubtitleParserFactory())
            .experimentalParseSubtitlesDuringExtraction(true);
    }
}
