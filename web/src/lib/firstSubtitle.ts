/** How the players name the file's first subtitle track when its language is not
 * known. Server Optimized streams carry that one track, and say its language
 * only when the file and a newer server do. Older servers call it "subtitle_0". */
export const FIRST_SUBTITLE = "Embedded subtitles";

export function isFirstSubtitle(name: string): boolean {
  return /^subtitle[_ -]?\d+$/i.test(name.trim()) || name.trim() === FIRST_SUBTITLE;
}
