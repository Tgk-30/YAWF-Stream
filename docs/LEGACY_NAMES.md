# Legacy names

YAWF Stream was called DebridStreamer before it was renamed. Everything people
read now says YAWF Stream: the apps, the website, the docs and the code.

Names that existing installs had saved data under were moved to YAWF Stream
names with migration code that still reads the old name, so nothing is lost on
update. The old name remains only where renaming would break installs that
already exist: data would move out of reach, saved keys would be orphaned, or
the updater would stop recognizing the install. Both groups are listed below.

`node scripts/check_legacy_names.mjs` enforces this list and runs in CI. It
also rejects the phrase "debrid stream". If a new exception is truly needed,
add it here and in that script together.

## Renamed, with the old name still read

| Old name | New name | How existing installs carry over |
| --- | --- | --- |
| `debridstreamer.settings.v1`, `debridstreamer.server.url`, `debridstreamer.server.follow` (`localStorage`) | `yawf-stream.settings.v1`, `yawf-stream.server.url`, `yawf-stream.server.follow` | A saved value is moved to the new key the first time it is read (`web/src/lib/storageKeys.ts`). |
| `debridStreamerNavigation` (`history.state` marker) | `yawfStreamNavigation` | Entries written by an older build are still read as the app's own (`web/src/store/AppStore.tsx`). |
| `debridstreamer:stream-playback:v1` (server signing context for playback grants) | `yawf-stream:stream-playback:v1` | Grants signed under the old context are still accepted until they expire, so an external player keeps working across an update. |
| `VITE_DEBRIDSTREAMER_SERVER_URL` (web build setting) | `VITE_YAWF_SERVER_URL` | The old name is still read as a fallback. |
| `DEBRIDSTREAMER_DESKTOP_SHARE_URL`, `DEBRIDSTREAMER_DESKTOP_SERVER_PORT`, `DEBRIDSTREAMER_SERVER_ENTRY`, `DEBRIDSTREAMER_WEB_DIST`, `DEBRIDSTREAMER_NODE_BIN` (desktop host settings) | The same names with `YAWF_` | The old names are still read as fallbacks; the `YAWF_` names win when both are set. |
| Legacy Swift edition: bundle id `com.tgk30.DebridStreamer`, keychain service `com.debridstreamer.credentials`, the `DebridStreamer` Application Support folder | `com.tgk30.yawfstream.legacy`, `com.tgk30.yawfstream.credentials`, `YAWFStream` | The library folder is moved on first launch and each saved secret on first read. The app installs as `YAWF Stream Legacy.app` so it never replaces the Tauri `YAWF Stream.app`. |

Renamed outright, because nothing an existing install saved depends on them:

- Server bootstrap globals: `__YAWF_SERVER_URL__`, `__YAWF_SERVER_MODE_ENV__`,
  `__YAWF_SETUP_TOKEN__`. A server always serves the matching app, so both
  sides change together.
- Service worker cache: `yawf-stream-shell-v4`. Like any cache version bump,
  each installed copy downloads its offline shell again once.
- OpenSubtitles `User-Agent: YAWF Stream v2`. The API key is each user's own,
  so the name is not tied to a registration.

## Kept, and why

The project owner reviewed this list on 2026-12-20 and chose to keep every
identifier below, including the AllDebrid client name, rather than break
existing installs.

### Installed apps and devices

| Name | Where | Why it stays |
| --- | --- | --- |
| `com.tgk30.debridstreamer` | Desktop bundle identifier, Android phone package | Changing it makes a different app. Android cannot update in place to a new package, and on desktop the app's saved data lives in folders named after it, so the local library and settings would disappear. |
| `com.tgk30.debridstreamer` | Desktop keychain service | Earlier desktop builds kept secrets there. Secrets now live in the local store; this service is only read once, to move them, and cleared on reset. Renaming it would make that move miss them. |
| `debridstreamer` binary and Rust crate (`debridstreamer_lib`, `libdebridstreamer_lib.so`) | `web/src-tauri/Cargo.toml`, installed app contents | After an in-app update on a Linux `.deb` install, the app relaunches the executable path it started from, so a renamed binary would not restart. The release verifier also checks the native library name in already published Android packages. |

### Saved data

| Name | Where | Why it stays |
| --- | --- | --- |
| IndexedDB `debridstreamer`, `debridstreamer_profiles`, `debridstreamer_p_*` | Web and desktop local storage | These hold every local library and profile. A rename would mean copying each database on first launch, with a real risk of losing a library if that copy is interrupted. |
| `debridstreamer.sqlite` | Server database file | Existing servers keep their database, and the installed host updater opens `/data/debridstreamer.sqlite` to check for active playback before it restarts the server. |

### Self-hosted servers

| Name | Where | Why it stays |
| --- | --- | --- |
| Compose service `debridstreamer`, volume `debridstreamer-data`, local image `debridstreamer:local` | `deploy/compose/` | The automatic updater registers and updates this exact service, and the volume holds the data. A renamed service or volume would start an empty second server. |
| Debian package `debridstreamer-server` and release assets `debridstreamer-server_<version>_all.deb` | `scripts/build_deb.sh`, releases | `apt` upgrades in place only under the same package name, and updaters already installed on servers look for these asset names. |
| `/opt/debridstreamer`, `/etc/debridstreamer/debridstreamer.env`, `/var/lib/debridstreamer`, `debridstreamer.service`, the `debridstreamer` system user | Debian package and systemd unit | Upgrades keep the existing configuration and data. |
| `DS_*` environment variables, `ds_*` keys and cookies | Server and web | Short for the old name, and part of every existing deployment's configuration. |

### Websites, other services and published releases

| Name | Where | Why it stays |
| --- | --- | --- |
| `tgk30.com/debridstreamer/` | Website mount | Older links and installed apps point here. The site is also served at `yawf.com/streamer/`. |
| AllDebrid `agent=DebridStreamer` | `AllDebridService` (web and Swift) | AllDebrid may hold a sign-in from a "new location, device or app" until the user confirms it by email, so a new client name could interrupt every existing AllDebrid user once. |
| Identifiers inside already published releases | Release, update and runtime test tooling under `scripts/` and `.github/workflows/` | Checks of published packages and update paths must name what those releases actually contain. |

## Names to use

- Product name in text: **YAWF Stream**.
- Identifiers: `yawf-stream` (files, directories, packages, storage keys),
  `YAWFStream` (Swift types and module), `YAWF_` (environment variables).
- Repository: `https://github.com/Tgk-30/YAWF-Stream`.
