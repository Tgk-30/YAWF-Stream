// SettingsSearch - a "jump to a setting" box above the Settings tabs. Settings
// has grown large; this is a navigation aid, NOT an in-place field filter (that
// would risk the layout the Settings tests assert). Type a term, pick a match,
// and it switches to that setting's tab and scrolls to the setting. The index
// is a hand-authored list of the most-searched settings mapped to their tab id.

import { useMemo, useRef, useState } from "react";
import { useServerSession } from "../lib/ServerSessionContext";
import { isServerMode } from "../lib/serverMode";
import { revealSetting } from "../lib/revealSetting";
import { isDesktopTauri, isTauri } from "../lib/tauri";
import { Icon } from "./Icon";
import "./SettingsSearch.css";

interface SearchEntry {
  label: string;
  tab: string;
  /** The words that name it on its page, when they are not the label. Several
   *  when the page differs per device: the first one present is used. */
  on?: string | string[];
  /** Extra search terms not in the visible label. */
  keywords?: string;
  /** The collapsed group inside the tab that holds it, shown with the tab. */
  section?: string;
  /** Where the setting exists, when that is not everywhere its tab does. */
  only?: Place;
}

type Place = "app" | "desktop" | "localDesktop" | "local" | "server" | "admin";

/** Human labels per tab id (mirrors the Settings TABS list) for the result hint. */
const TAB_LABEL: Record<string, string> = {
  appearance: "Appearance",
  language: "Language & region",
  playback: "Playback",
  privacy: "Privacy",
  install: "Install & setup",
  profiles: "Profiles",
  updates: "Help & updates",
  server: "Server",
  keys: "API keys",
  debrid: "Providers",
  sources: "Sources",
};

const SEARCH_INDEX: SearchEntry[] = [
  { label: "Theme", tab: "appearance", keywords: "dark light color" },
  { label: "Accent color", tab: "appearance", keywords: "tint highlight" },
  { label: "Start on (default tab)", on: "Start on", tab: "appearance", keywords: "landing home screen launch" },
  { label: "Nav position", tab: "appearance", keywords: "bottom bar side rail dock" },
  { label: "Poster size", tab: "appearance", keywords: "density grid" },
  { label: "Text size", tab: "appearance", keywords: "font" },
  { label: "Style presets", on: "Choose a style", tab: "appearance", keywords: "look theme midnight studio compact control daylight room warm rose quiet focus" },
  { label: "Glass blur", tab: "appearance", keywords: "transparency frosted" },
  { label: "Subtitle size and color", on: "Font scale", tab: "appearance", section: "Subtitles", keywords: "captions font scale background opacity" },
  { label: "Motion", tab: "appearance", keywords: "animation reduce" },
  { label: "Smart preloading", tab: "appearance", section: "Extras", keywords: "prefetch faster start" },
  { label: "Show watch stats", tab: "appearance", section: "Extras", keywords: "statistics history time watched" },
  { label: "Show ratings on posters", tab: "appearance", section: "Extras", keywords: "score tmdb stars" },
  { label: "Replay welcome guide", tab: "appearance", section: "Extras", keywords: "tour intro onboarding help" },
  { label: "Replay getting-started", tab: "appearance", section: "Extras", keywords: "tour setup onboarding help simple advanced" },
  { label: "Interface language", tab: "language", keywords: "translation locale ui" },
  { label: "Metadata language", tab: "language", keywords: "tmdb title summary locale" },
  { label: "Metadata region", tab: "language", keywords: "country release rating territory" },
  { label: "Data Saver", tab: "playback", keywords: "bandwidth quality metered" },
  { label: "Show cached streams only", tab: "playback", keywords: "instant" },
  { label: "Maximum quality", tab: "playback", keywords: "resolution limit 720p 1080p 4k" },
  { label: "Maximum file size", tab: "playback", keywords: "limit gb" },
  { label: "Reduce playback bitrate", on: "Reduce playback bitrate (server transcode)", tab: "playback", keywords: "transcode bandwidth quality", only: "server" },
  { label: "Built-in player", tab: "playback", keywords: "mpv embedded", only: "app" },
  { label: "External player", tab: "playback", keywords: "vlc iina mpv", only: "desktop" },
  { label: "Downloads folder", tab: "playback", keywords: "offline save location", only: "localDesktop" },
  { label: "Auto-play next episode", tab: "playback", keywords: "up next auto-advance autoplay" },
  { label: "Default audio language", tab: "playback", keywords: "sound track dub" },
  { label: "Default playback speed", tab: "playback", keywords: "rate tempo" },
  { label: "Default volume", tab: "playback", keywords: "sound loudness mute" },
  { label: "Default subtitles", tab: "playback", keywords: "captions cc behavior" },
  { label: "Preferred subtitle language", tab: "playback", keywords: "captions translation" },
  { label: "Remember audio and subtitle choices per title", tab: "playback", keywords: "tracks preferences saved" },
  { label: "Rating scale", tab: "playback", keywords: "stars ten hundred rate", only: "local" },
  { label: "Local data and privacy", on: "Privacy mode", tab: "privacy", keywords: "storage network device erase" },
  { label: "Back up or move your data", on: ["Profile portability", "Local backup and restore"], tab: "privacy", keywords: "backup restore export import transfer file" },
  { label: "Connect to a server", on: ["Connect to server", "Setup path"], tab: "install", keywords: "address household sign in", only: "local" },
  { label: "Erase all data on this device", tab: "install", keywords: "reset uninstall remove delete" },
  { label: "Profile name", on: "Name", tab: "profiles", keywords: "account user household" },
  { label: "Avatar and profile color", on: "Profile look", tab: "profiles", keywords: "icon portrait palette" },
  { label: "Profile password", on: ["Set a password", "New password"], tab: "profiles", keywords: "pin lock protection sign in" },
  { label: "TMDB key", on: "TMDB API key", tab: "keys", keywords: "api metadata catalog" },
  { label: "OMDb key", on: "OMDB API key", tab: "keys", keywords: "api ratings" },
  { label: "OpenSubtitles key", on: "OpenSubtitles API key", tab: "keys", keywords: "api subtitles captions download" },
  { label: "Trakt", tab: "keys", keywords: "scrobble sync watched account", only: "local" },
  { label: "AI provider", on: ["Credential group", "Assistant AI"], tab: "keys", section: "Assistant AI", keywords: "assistant openai anthropic ollama" },
  { label: "AI model", on: ["Credential group", "Assistant AI"], tab: "keys", section: "Assistant AI", keywords: "assistant gpt claude model" },
  { label: "Debrid provider", tab: "debrid", keywords: "real-debrid torbox alldebrid premiumize" },
  { label: "Sources / indexers", on: "External sources", tab: "sources", keywords: "torrent addon jackett" },
  { label: "Remote access", tab: "server", keywords: "tailscale tunnel away outside home", only: "server" },
  { label: "Sign out", tab: "server", keywords: "log out account", only: "server" },
  { label: "Household accounts and invites", on: "Invite link", tab: "server", keywords: "family kids viewers users add people password", only: "admin" },
  { label: "Server updates", on: "Server automatic updates", tab: "server", keywords: "version automatic install release", only: "admin" },
  { label: "Transcoding", tab: "server", keywords: "encoder ffmpeg conversion", only: "admin" },
  { label: "Auto-update", on: ["Check for desktop updates automatically", "Android APK updates", "Refresh browser app", "Refresh app screens"], tab: "updates", keywords: "version install release" },
  { label: "Diagnostics", on: "Troubleshooting", tab: "updates", keywords: "support logs provider smoke test troubleshooting" },
];

export function SettingsSearch({
  onJump,
  visibleTabs,
}: {
  onJump: (tab: string) => void;
  /** Only surface settings whose tab is currently reachable. */
  visibleTabs: Set<string>;
}) {
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const role = useServerSession()?.role;
  const normalizedQuery = query.trim();

  const results = useMemo(() => {
    const q = normalizedQuery.toLowerCase();
    if (q.length < 2) return [];
    const here: Record<Place, boolean> = {
      app: isTauri(),
      desktop: isDesktopTauri(),
      localDesktop: isDesktopTauri() && !isServerMode(),
      local: !isServerMode(),
      server: isServerMode(),
      admin: role === "owner" || role === "admin",
    };
    return SEARCH_INDEX.filter(
      (e) =>
        visibleTabs.has(e.tab) &&
        (e.only == null || here[e.only]) &&
        (e.label.toLowerCase().includes(q) ||
          (e.keywords ?? "").toLowerCase().includes(q)),
    ).slice(0, 6);
  }, [normalizedQuery, role, visibleTabs]);

  return (
    <div className="settings-search" ref={box}>
      <Icon name="search" size={15} className="settings-search-icon" />
      <input
        className="settings-search-input"
        type="text"
        placeholder="Search settings…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label="Search settings"
      />
      {normalizedQuery.length >= 2 && (
        <ul className="settings-search-results glass-raised">
          {results.length > 0 ? (
            results.map((r) => (
              <li key={r.label}>
                <button
                  type="button"
                  className="settings-search-result"
                  onClick={() => {
                    onJump(r.tab);
                    setQuery("");
                    const page = box.current?.parentElement;
                    if (page != null) revealSetting(page, [r.on ?? r.label].flat());
                  }}
                >
                  <span className="settings-search-result-label">{r.label}</span>
                  <span className="settings-search-result-tab t-secondary">
                    {TAB_LABEL[r.tab] ?? r.tab}
                    {r.section ? ` › ${r.section}` : ""}
                  </span>
                </button>
              </li>
            ))
          ) : (
            <li className="settings-search-empty">
              <span>No settings match “{normalizedQuery}”</span>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  // This button is about to go.
                  box.current?.querySelector("input")?.focus();
                }}
              >
                Clear
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
