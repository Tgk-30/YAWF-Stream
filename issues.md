# Issues

Bugs found while cleaning up the test suites and finishing the rename from
DebridStreamer to YAWF Stream (2026-12-20, against `origin/main` cf8ee3e7).
Each entry records how it was found and what was verified. Nothing here was
fixed unless the entry says so.

## 1. Legacy Swift player window is over-released when it closes (crash, fixed)

- **Where:** `Sources/YAWFStream/Views/Player/PlayerWindowController.swift`
  (was `Sources/DebridStreamer/...` before the module rename), `show()`.
- **What happens:** `show()` creates an `NSWindow` in code and never sets
  `isReleasedWhenClosed = false`. For a window created this way AppKit
  defaults that property to `true`, so closing the window releases it once
  more than ARC expects. `close()` calls `window.performClose(nil)`, the
  delegate's `windowWillClose` drops the controller's strong reference, and
  the extra release later frees an object that is still referenced.
- **How it shows up:** `swift test` crashes with `SIGSEGV`
  (`EXC_BAD_ACCESS` in `objc_release` while the main-queue autorelease pool
  drains) in the `AppState Logic Tests` case "closePlayer is idempotent and
  clears state even when nothing is open". It reproduces every run, whether
  the suite runs alone or in the full run. The crash aborts the whole Swift
  run after 123 of 778 tests, so the legacy Swift suite does not currently
  pass. Closing a player window in the app goes through the same `close()`
  path, so it should crash the same way. That was not reproduced in the
  running app.
- **Fix (applied):** `show()` now sets `window.isReleasedWhenClosed = false`
  before the window is configured, so ARC alone owns the window.
- **Verified:** with the fix the affected suite passes (23/23) and the full
  Swift run passes (785 tests in 120 suites). Removing only that line brings
  the `SIGSEGV` back in the same test. Tested with Xcode-beta on macOS 27.2,
  with all build output on the Work drive.
- **Scope:** legacy Swift edition only. The shipped Tauri desktop app does
  not use this code.

## 2. `scripts/capture_website_media.mjs` no longer matched the app's first-run flow (fixed)

- **Where:** `scripts/capture_website_media.mjs`.
- **What happened:** the script drives the first-run flow with Playwright to
  capture the website screenshots. It waited for the old product name, then
  for a "Power up search" step and a "Test key & continue" button that no
  longer exist, so it stopped on its first step. Its first rewrite also
  failed: on a fresh install the setup wizard is required, so the device
  path's "Add later" button for the debrid step is never shown.
- **Fix:** the script now takes the no-credential path (Skip the welcome,
  Quick setup, tick the acknowledgement, Continue with Quick setup), skips
  the tour, then enters the TMDB key under Settings, API keys, saves, and
  returns to Discover before the existing screenshots.
- **Verified:** a copy of the script with TMDB stubbed and every other
  outside request blocked ran to the end against the built app and wrote all
  three screenshots. After the save, Discover requested the live TMDB
  endpoints, so the key was applied. Real artwork was not fetched in this
  check because no real key was used. The phone Settings screenshot still
  shows "Mac setup" because the capture uses one desktop browser for every
  size; the published screenshot has the same text.

## 3. Desktop keychain read-failure guard can no longer trigger (dead code)

- **Where:** `web/src/storage/KeychainSecretStore.ts` and its use in
  `web/src/App.tsx` (`secretReadsFailedThisSession()`).
- **What happens:** desktop builds stopped keeping secrets in the OS keychain;
  `getSecretStore()` in `web/src/storage/index.ts` now returns the local
  Dexie store, and the keychain is only read once by `keychainMigration.ts`
  and cleared by `keychainWipe.ts`. Nothing in the app constructs
  `KeychainSecretStore` any more, and its read-failure counter is only
  incremented inside that class. So `secretReadsFailedThisSession()` always
  returns `false`, and the App.tsx check that skips forced key onboarding
  "when the keychain is locked" never runs.
- **Impact:** none for users today (secrets are no longer read from the
  keychain at startup). The class and its two test files
  (`KeychainSecretStore.test.ts`, `KeychainSecretStore.loader.test.ts`) test
  code the app does not use.
- **Not changed:** removing the class touches the keychain code path, so it
  is left for a deliberate cleanup. `KEYCHAIN_SERVICE`, which the migration
  and the wipe still need, would have to move to its own module first.

# Found while using the app as a user (2026-12-20)

These came from driving the built Server Mode app in a muted, loopback-only
browser against a synthetic catalog, add-on and debrid fixture, and looking
at a screenshot of every step. The evidence and step scripts are kept outside
this repository.

## 4. Choosing "Custom URL" for a source did nothing (fixed)

- **Where:** `web/src/screens/Settings.tsx`, Sources tab, `URL preset`.
- **What happened:** picking "Custom URL" ignored the choice. The select
  value was derived only from the saved URL, which still matched the preset,
  so the select snapped back and the Custom URL field never opened. You
  could not point Jackett, Prowlarr, Zilean or a Stremio add-on at anything
  but the built-in default address. This has been the case since the first
  public release.
- **Fix:** the tab remembers which sources the user switched to Custom URL,
  and clears that when the protocol changes, a preset is picked, or the
  source is removed. New test in `Settings.partA.test.tsx` fails without the
  fix. Verified in the app: the field opens, takes
  `https://addon.qa.invalid/manifest.json`, saves, and the add-on's streams
  then appear on the movie.

## 5. Add-on stream titles were shown twice (fixed)

- **Where:** `web/src/services/indexers/StremioAddonIndexer.ts` (also used by
  the server).
- **What happened:** for Torrentio-style results the title was built as the
  first line plus the whole collapsed title, which already starts with that
  first line, so every row read like
  "Movie.2026.1080p Movie.2026.1080p 👤 30 💾 3 MB". The legacy Swift indexer
  has the same line and was not changed.
- **Fix:** use the collapsed title once. Quality, codec and size parsing see
  the same text as before. The three tests that encoded the duplicate were
  updated. Verified on the movie's stream list after restarting the server.

## 6. Player keyboard shortcuts stopped working after clicking a control (fixed)

- **Where:** `shouldIgnoreShortcut` in `web/src/components/VideoPlayer.tsx`.
- **What happened:** any focused button made the player ignore every
  shortcut, not just Space and Enter. Chromium focuses a button when you
  click it, so after clicking Pause, the arrow keys, J/L, M, F and the number
  keys did nothing until focus moved. Reproduced in the app: after clicking
  Pause, Right Arrow left the time at 0:23.
- **Fix:** a focused button or link now only keeps Space and Enter. Text
  fields, sliders, tabs, menu items and switches still keep every key. New
  test fails without the fix. Verified in the app: after clicking Pause,
  Right Arrow moved 0:21 to 0:26 and L moved it to 0:36, matching the frame
  counter burned into the test video.

## 7. Embedded subtitles were missing after a resume or seek (fixed)

- **Where:** Server Mode HLS subtitles: `server/src/transcode.ts`,
  `server/src/transcodeSession.ts`, `server/src/transcodeHls.ts` and the
  WebVTT route in `server/src/app.ts`.
- **What happened:** when playback started part-way in (resume from
  Continue Watching, or a seek that starts a new stream), a subtitle that
  began before that point never appeared. The test file has one cue from
  0:20 to 5:00. After resuming at 0:21 and turning on Embedded subtitles,
  the track was "showing" with zero cues, and every WebVTT fragment the
  server returned was header-only, both on disk and over HTTP. Two causes:
  FFmpeg's input seek drops cues that started before the seek point, and
  FFmpeg writes a cue only into the fragment where it starts, while a player
  that turns subtitles on mid-stream loads only the fragment at the playhead.
- **Fix:** before a stream that keeps subtitles starts part-way in, the
  server runs a short FFmpeg read of the subtitle track from 10 s before the
  start point (1.5 s timeout, 256 KB cap, stopped on cancel) and keeps the
  cues still showing at the start. Each served subtitle fragment also carries
  cues from up to 10 earlier fragments of the same stream that are still
  showing when it begins. Cue timing is unchanged and repeated cues are not
  added twice. Building this exposed issue 24.
- **Verified:** new tests in `transcodeSession.test.ts`,
  `transcodeSubtitleOverlap.test.ts`, `transcodeHls.test.ts` and
  `app.test.ts` fail without the fix. In the app, resuming at 0:25 with every
  generated WebVTT file lacking the cue, turning on Embedded subtitles showed
  "Second subtitle line for the fixture clock." over the video; after a seek
  to 0:22 with subtitles turned on mid-stream, the line showed at 0:28.
- **Limits:** a cue that started more than 10 s before the resume point is
  still missed, and the carry looks back 10 fragments. The bounded scan and
  late-fragment repair in the unreleased 2.3.117 candidate
  covers longer gaps and should replace this when it lands.

## 8. The saved theme flashed dark on every Server Mode load (fixed)

- **Where:** `web/index.html` (inline script that applies the saved theme
  before React loads), the server's `script-src 'self'` policy in
  `server/src/app.ts`, and the "Connecting" check in
  `web/src/components/ServerModeGate.tsx`.
- **What happened:** every Server Mode page load logged "Executing inline
  script violates the following Content Security Policy directive
  'script-src 'self''", so the script never ran. Measured with Daylight room
  (light) saved: first paint at 52 ms and first contentful paint at 72 ms had
  no `data-theme` and the dark default background (rgb(6, 7, 10)); the light
  theme was applied at 99 ms. A screen recording of a reload (CPU slowed 20
  times) showed 41 dark frames over about 1.1 s. The "Connecting" check shown
  on reload also always used the dark video backdrop.
- **Fix:** the server sends the app page with a policy that allows exactly
  that page's inline scripts by SHA-256 hash; every other response keeps
  `script-src 'self'`. No startup bytes were added. The "Connecting" check
  now uses the saved theme's colors.
- **Verified:** a new server test checks the hash matches the page as
  served and fails without the fix. The same recording now has 114 frames
  and every one is light (lowest mean brightness 183 of 255), and the console
  has no policy violation on reload.

## 9. "Open settings" from the stream list landed on the wrong category (fixed)

- **Where:** `web/src/screens/Detail.tsx` passed `navigate("settings")` as
  `onOpenSettings` to `StreamPicker`.
- **What happened:** the "No sources yet" panel told you to add a source in
  Settings, but its "Open settings" button opened Settings on whatever
  category was last shown (here "Install & setup"), not Sources. The same
  callback served the missing-IMDb and no-streams panels.
- **Fix:** each panel opens its own category. "No sources yet" opens
  Sources, the missing-IMDb panel opens API keys (its text now names the TMDB
  key), the no-streams panel opens Providers when no streaming account is set
  up and Sources otherwise, and "Add a key" opens API keys. Play opens
  Providers when no streaming account is set up, and API keys when the title
  has no IMDb id. Fixing this exposed issue 25.
- **Verified:** updated Detail and StreamPicker tests fail without the fix.
  In the app, each button lands on the category it names.

## 10. Server Mode calendar hid episodes that already aired (fixed)

- **Where:** `getUpcomingEpisodes` in `server/src/metadata-runtime.js`.
- **What happened:** Local Mode's calendar keeps the last 14 days of aired
  episodes (`CALENDAR_RECENT_DAYS` in `web/src/data/calendar.ts`), but the
  Server Mode endpoint only returned episodes airing today or later. With a
  followed series whose Season 2 episodes air on Dec 11, Dec 18 and Dec 24,
  the December month view on Dec 20 showed only Dec 24. The Calendar nav
  badge, which counts episodes that aired since your last visit, could also
  never count anything older than today in Server Mode.
- **Fix:** the server uses the same 14-day window. New test in
  `server/test/metadata-runtime.test.ts` fails without the fix. Verified in
  the app: month and agenda views now show all three episodes.

## 11. The open Library folder had no selected look (fixed)

- **Where:** `web/src/screens/Library.tsx` and `LibraryScreens.css`.
- **What happened:** the folder chips get an `is-active` class, but nothing
  styled it in Library (only the Watchlist folder bar had a rule), so "All
  saved", "Release Wait", "Watched" and your own folders all looked the same
  whichever was open. Screen readers had no pressed state either.
- **Fix:** an `is-active` style matching the Watchlist folder bar, plus
  `aria-pressed` on each chip. The Library test now checks the pressed state.
  Verified in the app with create, rename and delete of a folder.

## 12. History showed the same title twice with no explanation (fixed)

- **Where:** `web/src/screens/History.tsx`.
- **What happened:** History shows a "Continue Watching" rail and then the
  full history grid, but the grid had no heading, so a title you are part way
  through appeared twice under one heading, the second copy slightly out of
  line.
- **Fix:** a "Recently opened" heading above the grid (whenever there is
  history; showing it only next to the rail cost 15 more gzip bytes than the
  startup budget allows). Covered by History tests.

## 13. Smaller things noticed, not changed

A design observation rather than a defect; it works as built.

- **Ratings appear twice on poster cards** (badge on the poster and again
  under the title), with a large gap between the title and the year line.

## 14. Detail hero text was dark on dark in the Daylight theme (fixed)

- **Where:** `web/src/components/DetailHero.css`.
- **What happened:** the hero art is dark in every theme, but the TMDB rating
  row and the Mark watched, Watchlist and Request buttons had no color of
  their own, so in Daylight room they inherited the near-black body text
  (rgba(22, 25, 42, 0.94)) on the dark hero. The "In watchlist" and
  "Requested" states used Daylight's deep violet accent, which also
  disappeared on the hero. External rating labels had the same problem.
- **Fix:** light text for the rating row and these buttons, and a light
  violet for their "on" state in Daylight only. A CSS test in
  `VisualMaterial.test.ts` fails without the fix. Verified in the app with
  the buttons in both states.

## 15. A title you already requested showed "Request" again (fixed)

- **Where:** `web/src/screens/Detail.tsx`.
- **What happened:** the request button always started as "Request" when a
  title opened, so after a reload, or on another device, a title you had
  requested looked unrequested until you tapped it and the server answered
  409 "Already requested". `listOwnRequests` existed in `serverApi.ts` but
  nothing called it.
- **Fix:** in Server Mode, Detail checks your own pending requests when a
  title opens and starts as "Already requested" when one matches. A failure
  is ignored and the button still works. New Detail tests fail without the
  fix. Verified in the app: Quiet Harbor shows "Already requested" after a
  reload, and Glass Mountain still shows "Request".

## 16. Approving a request scrolled Settings back to the top (fixed)

- **Where:** `ServerTab` in `web/src/screens/Settings.tsx`.
- **What happened:** every admin action on the Server tab (Approve, Deny,
  Terminate, invites, sessions) refreshes the panel, and the refresh replaced
  the whole panel with the first-load skeleton. The page collapsed and the
  admin landed at the top of Settings, far from the request list they were
  working through.
- **Fix:** only the first load shows the skeleton. Later refreshes keep the
  panel in place and mark it busy. New test in `Settings.partB.test.tsx`
  holds the refresh open and fails without the fix. Verified in the app:
  after approving Glass Mountain the view stayed on "Title requests", which
  then read "No pending title requests".

## 17. Watchlist said "Stored on this device" in Server Mode (fixed)

- **Where:** `web/src/screens/Watchlist.tsx`, empty state.
- **What happened:** the empty Watchlist told Server Mode users their list
  was stored on this device, but it is saved to the server profile and
  follows them to other devices.
- **Fix:** the note now says "Saved to this profile". The Watchlist test
  checks it.

## 18. Arabic flipped the layout while only the navigation was translated (fixed)

- **Where:** `web/src/lib/localization.ts`, `web/src/components/NavRail.tsx`.
- **What happened:** seven interface languages are offered, and each
  translates the navigation. Choosing Arabic switched the whole document to
  right-to-left, so English sentences rendered with their full stop at the
  start of the line while the sidebar stayed on the left. The sidebar section
  labels (PRIMARY, LIBRARY, ACCOUNT), Switch and More stayed in English, the
  "See all" arrows pointed away from the text, and the right-aligned
  "Continue Watching" heading sat directly under the search box.
- **Fix:** the page stays left-to-right English until a screen is actually
  translated, and the navigation carries the chosen language. The section
  labels, Switch and More are translated in all six other languages.
- **Verified:** new localization and NavRail tests fail without the fix. In
  the app in Arabic: the sidebar headings and Switch are in Arabic, the page
  stays left-to-right, the arrows point the right way and nothing overlaps.
  The language was set back to the device default afterwards.
- **Scope:** other screens are still English. The setting's help text
  already says only navigation and TV controls are translated so far.

## 19. The header profile button showed "Y" for every Server Mode user (fixed)

- **Where:** `web/src/components/ProfileMenu.tsx`.
- **What happened:** the avatar in the top right read the Local Mode
  `settings.userName` and fell back to "You", so in Server Mode it showed
  "Y" for every account and profile, while the sidebar and profile picker
  showed the right initial. Opening it showed a "Your name" field that edited
  the Local Mode setting, so a name typed there never reached the server
  profile.
- **Fix:** in Server Mode the button uses the signed-in profile's name and
  color, and the menu shows that name with "Rename profiles from Switch
  profile" instead of the local field. Startup size went down overall, see
  issue 22.
- **Verified:** new ProfileMenu test fails without the fix. In the app the
  header shows "Q" for QA Owner, the menu shows "QA Owner" with no text box,
  and Switch profile opens the picker with Manage profiles.

## 20. Player title and menus were unreadable in the Daylight theme (fixed)

- **Where:** `web/src/components/VideoPlayer.css`.
- **What happened:** the player is always dark, but it set no text color and
  its menus and chips use the theme tokens. In Daylight room the title, the
  Playback settings and Subtitles section labels (Audio track, External
  player, Video fit, Appearance, Size, Color), the size and background values,
  and the selected chips all rendered near-black on the black player.
- **Fix:** in Daylight, the player gets the default dark text and glass tokens
  and a lighter shade of Daylight's violet. A CSS test in
  `VisualMaterial.test.ts` fails without it. Verified in the app at 390 px:
  both menus and the title read white again.

## 21. The subtitle search row overflowed a narrow player (fixed)

- **Where:** `.captions-search-row` in `web/src/components/VideoPlayer.css`.
- **What happened:** in the desktop player layout at phone width (a narrow
  window), the title field, language list and Search button kept their
  content width (379 px in a 340 px panel), so Search was cut off and the
  Subtitles panel scrolled sideways. The touch player layout already handled
  this.
- **Fix:** the row is pinned to the panel width and may shrink, so the title
  field gives up the space. Verified in the app: Search is fully visible and
  the panel has no horizontal scroll.

## 22. Glass panels lost their blur in Chrome, Edge and Android WebView (fixed)

- **Where:** the production CSS build (`web/vite.config.ts`, minified by
  Lightning CSS) and every stylesheet that wrote `backdrop-filter` followed
  by `-webkit-backdrop-filter`.
- **What happened:** Lightning CSS treats the two as one property and keeps
  only the last, the WebKit-prefixed one, which Chromium ignores. 31 of the
  43 blur declarations in the built CSS were WebKit-only, so the mobile More
  sheet, the Keyboard shortcuts dialog, Browse, the command palette and parts
  of the player had no blur in Chromium-based browsers and apps. In Daylight
  room the content behind showed through the More sheet, and in Midnight the
  Erase all data confirmation was close to transparent.
- **Fix:** stylesheets write only `backdrop-filter`, and the CSS target adds
  Safari 14 (the macOS 11 desktop app's WebKit floor), so the minifier emits
  both forms everywhere. The built CSS now has 43 of each. A new check in
  `scripts/check_app_responsive_contract.mjs` fails if a stylesheet writes the
  prefixed form by hand. To stay inside the 220 KiB startup budget, the
  Watchlist import dialog now loads when it is opened; startup went from
  225,268 to about 223,430 gzip bytes.
- **Verified:** in Chromium the More sheet, Erase confirmation, command
  palette and Keyboard shortcuts dialog have a computed blur, and the content
  behind no longer reads through, including the 390 px install card over
  the Discover posters. The Watchlist import dialog's code is fetched only on
  open and the dialog works.

## 23. More small things noticed, not changed

Design observations rather than defects; each works as built.

- **Theme names differ between places.** The command palette's "Theme:
  Aurora / Daybreak / Midnight / Sunset" switches only the base theme, while
  Settings, Appearance offers complete styles (Midnight Studio, Daylight room
  and so on) that also set density, text size and corners. Both work, but the
  two sets of names can read as the same thing.
- **Typing a command name in the palette and pressing Enter runs a catalog
  search** unless you first move down to the command. This looks deliberate,
  but it surprised me as a user.
- **Sample titles can never show sources.** The bundled sample catalog
  (`web/src/data/fixtures.ts`) has TMDB ids but no IMDb ids, and sources are
  searched by IMDb id, so after Quick setup every sample title says "Can't
  search for this title yet".
- **"Server Optimized" sits inline in the phone playback sheet.** Under
  Streaming mode, the "Device Original" chip is followed on the same line by
  "Server Optimized" as plain text, then the quality chips. It works, but
  the label reads like a stray heading at 390px wide.

## 24. A one-slot server never kept subtitles on optimized streams (fixed)

- **Where:** `probeStreams` in `server/src/transcodeSession.ts`.
- **What happened:** with `maxTranscodes: 1`, the subtitle probe that runs
  while a stream is being created counted that stream's own slot as busy and
  was refused, so subtitles were silently dropped from every optimized stream
  on a one-slot server.
- **Fix:** the probe is told which reservation it belongs to and does not
  count it.
- **Verified:** the new resume-subtitle test runs with `maxTranscodes: 1`
  and fails without this change.

## 25. Settings ignored a requested category that Simple mode hides (fixed)

- **Where:** `web/src/screens/Settings.tsx`.
- **What happened:** opening Settings at a category that exists but is
  hidden in Simple mode (for example Sources from the stream list) fell back
  to Appearance.
- **Fix:** that category is opened and added to the list for the visit.
  Categories the current mode does not have at all still fall back to
  Appearance.
- **Verified:** two new tests fail without the fix; the fallback test still
  passes. In the app with Simple mode on and no sources, "Open settings" in
  the "No sources yet" panel opened Sources and added it to the category
  list; after a reload the list was back to the Simple categories.

## 26. An approved title could be requested again (fixed)

- **Where:** `web/src/screens/Detail.tsx`, `web/src/components/DetailHero.tsx`
  and `POST /api/library/requests` in `server/src/app.ts`.
- **What happened:** after the owner approved Glass Mountain, its Detail
  showed "Request" again while Library listed it under "Requested by your
  household", and the server accepted a second request because its unique
  index only covers pending requests.
- **Fix:** Detail also checks the household's approved list and shows a
  disabled "Approved" button. The server refuses a new request for a title
  already approved for the same account (409), while another account and a
  previously denied title can still be requested.
- **Verified:** new Detail, DetailHero and server tests fail without the fix.
  In the app, Glass Mountain shows "Approved" for QA Owner.

## 27. A calendar episode opened the series on Season 1 (fixed)

- **Where:** `web/src/screens/Calendar.tsx`, `web/src/data/calendar.ts`, and
  the new `web/src/lib/episodeOverrides.ts` (moved out of Detail).
- **What happened:** choosing S02E03 in the calendar opened Signal Lines with
  Season 1 selected.
- **Fix:** calendar episode entries carry their season and episode, and
  opening one remembers that episode the same way picking it in the episode
  list does, so Detail opens on it.
- **Verified:** calendar and helper tests fail without the fix. In the app,
  S02E03 opens Season 2 with Horizon selected.

## 28. Unaired episodes looked like aired ones (fixed)

- **Where:** `web/src/components/EpisodePicker.tsx`.
- **What happened:** Signal Lines S2E3 airs on Dec 24 but was listed exactly
  like aired episodes, with a watched toggle.
- **Fix:** an episode with a future air date reads "Airs <date>", is dimmed,
  and has no watched toggle unless it is already marked watched. It can
  still be opened. The season and series watched buttons are unchanged.
- **Verified:** new EpisodePicker test fails without the fix. Seen in the app
  on Signal Lines Season 2.

## 29. Providers opened on TorBox for a Real-Debrid household (fixed)

- **Where:** the Providers tab in `web/src/screens/Settings.tsx` and
  `web/src/screens/settings/ServerProviderStatus.tsx`.
- **What happened:** the tab always opened on the first provider in the
  list, so a Real-Debrid household first saw "No TorBox credential is saved".
- **Fix:** it opens on the highest-priority saved provider, or in Server Mode
  on the first provider the server reports as configured, unless you have
  already picked one.
- **Verified:** two new tests fail without the fix and the priority-chip test
  was updated for the new starting choice. In the app, Providers opens on
  Real-Debrid.

## 30. Play did not say Resume for a title with saved progress (fixed)

- **Where:** `web/src/screens/Detail.tsx`.
- **What happened:** the hero button said "Play" even though it resumes from
  saved progress.
- **Fix:** it says "Resume" exactly when the player will resume (unfinished
  progress for the movie or the selected episode).
- **Verified:** new Detail test fails without the fix. In the app, Synthetic
  Fixture Movie shows "Resume".

## 31. "Recommended" and "Not recommended" badges looked the same (fixed)

- **Where:** `web/src/components/FirstRunWizard.tsx` and `.css`.
- **What happened:** both setup-choice badges used the same accent
  gradient, so the warning on Quick setup did not stand out.
- **Fix:** the "Not recommended" badge uses a warning-tinted, outlined
  style instead of the accent.
- **Verified:** the wizard test checks the caution class. In a fresh browser
  profile the two badges are clearly different.

## 32. The add-profile password placeholder was nearly invisible (fixed)

- **Where:** `web/src/components/ProfilePicker.css`.
- **What happened:** the profile picker is always dark, but its placeholders
  used the theme's tertiary text color, which is dark in the light themes.
- **Fix:** profile form placeholders use a light color that matches the
  picker.
- **Verified:** a CSS check in `VisualMaterial.test.ts`. In Daylight room,
  "Leave blank for a quick-switch profile" is now readable.

## 33. The web player did not remember subtitle choices (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** "Remember audio and subtitle choices per title" is on
  by default. The web and Server Mode player restored a saved subtitle
  choice but never saved one, so captions turned on before Resume came back
  off. Only the desktop native player saved it.
- **Fix:** choosing a subtitle track or Off is now saved with progress. A
  track with no language is saved by name. Server Optimized subtitles are
  named "subtitle_0" because the server does not pass the source language
  into the HLS playlist, so restore also matches that exact name.
- **Verified:** three new player tests, each failing without its part of the
  fix. In the app, Embedded subtitles chosen at 0:24 came back on Resume
  with the caption on screen. Off chosen later stayed off on the next
  Resume.
- **Still limited:** a caption that began more than 10 seconds before the
  resume point still does not show until the next one starts (issue 7).
  This was seen again when resuming at 1:01.

## 34. Closing the player too soon forgot the remembered audio track (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** a Server Mode stream starts on its default track, then
  switches to the remembered one (French in the test) about two seconds
  later. Closing before the switch finished saved English, so the next
  Resume stayed in English. A switch that was refused or failed did the
  same.
- **Fix:** a remembered audio track now changes only when the viewer picks
  a track, or the stream is already running on a chosen one. Until then, a
  progress report that does not match the remembered track leaves it alone.
- **Changed expectation:** an existing test expected a failed restore to
  save the English the stream fell back to. It now expects the remembered
  French to be kept. Nothing is saved as if French had played.
- **Verified:** two new player tests and the updated one fail with the old
  behavior. A third proves an explicit choice is still saved over a
  different remembered track, and fails if reports are blocked entirely. In
  the app, opening and closing within a second kept French three times in a
  row, and the next open switched to French within two seconds. Before the
  fix the same steps saved English.

## 35. The API keys panels had no inner padding (fixed)

- **Where:** `web/src/screens/Settings.css`.
- **What happened:** the bordered TMDB/OMDb/OpenSubtitles, Assistant AI and
  Trakt panels were padded only in the phone layout. On wider screens their
  labels, inputs and links sat on the panel border.
- **Fix:** the panels are padded at every width.
- **Verified:** a CSS check in `VisualMaterial.test.ts`, which fails without
  the fix. Measured 12px of padding in all three panels in Server and Local
  Mode, and checked them in screenshots.

## 36. The Trakt scrobble description started with a stray hyphen (fixed)

- **Where:** `web/src/screens/Settings.tsx`.
- **What happened:** the description wraps under "Scrobble to Trakt", so the
  inline " - " joiner showed as a dangling hyphen at the start of the line.
- **Fix:** it is now its own sentence: "Mark what you watch as watching or
  watched on your Trakt profile."

## 37. Avatar tiles stretched far beyond their emoji (fixed)

- **Where:** `web/src/components/AvatarPicker.css`.
- **What happened:** in the wide Settings > Profiles panel each square tile
  grew to about 95px around a 20px emoji.
- **Fix:** tiles are capped at 3.5rem (56px). Narrow pickers and the phone
  layout are unchanged, and arrow-key movement still uses eight columns.
- **Verified:** a CSS check, the avatar picker tests, and a screenshot of
  Settings > Profiles.

## 38. Restoring a backup lost its result message, and Server Mode Settings opened on setup (fixed)

- **Where:** `web/src/screens/Settings.tsx`.
- **What happened:** after "Import portable server profile" (Server Mode) or
  "Restore local backup" (Local Mode) the app reloads. The success message
  was gone after the reload and Settings opened on Install & setup, so it
  looked as if nothing had happened. Separately, Server Mode Settings always
  opened on Install & setup because the first-category choice only looked at
  the profile's own provider keys, which Server Mode keeps on the server.
- **Fix:** the result is kept for the reload in session storage (category and
  message only, validated and length-capped, removed once shown), and
  Settings reopens on Privacy with it. Server Mode opens on Appearance.
- **Verified:** five Settings tests (each fails without the fix), and in the
  browser: the server import reopened on Privacy with "Imported 20 record(s)
  into this server profile.", the local restore reopened on Privacy with
  "Restored 59 record(s) across 1 profile(s). A copy of the data it replaced
  was downloaded first." and saved the pre-restore copy, and the message did
  not return on the next visit.

## 39. Signing in on a new device reset the server profile's look (fixed)

- **Where:** `web/src/data/settings.ts` (`applyDesignRefresh`), run at
  startup from `web/src/store/AppStore.tsx`.
- **What happened:** a one-time "redesign" migration resets theme, accent,
  text size, corners, blur, chrome, hero and poster size to the defaults, and
  records that it ran in the device's `localStorage`. In Server Mode those
  settings belong to the profile on the server, which every device shares. So
  the first sign-in on any new phone, tablet or browser sent 8 settings writes
  and replaced the profile's chosen look (for example Daylight room) with the
  dark defaults on every device. Found on the Android emulator: the profile was
  Daylight room in the desktop browser and Midnight Studio on the phone, and
  the server log showed 8 `PUT /api/settings/profile` right after the phone's
  sign-in.
- **Fix:** the migration is skipped in Server Mode. Local Mode keeps it: the
  device owns that data, and the app hydrates (and marks the migration done)
  before a backup restore can run.
- **Verified:** a new test fails without the fix. In the browser a fresh
  sign-in previously sent 8 writes and switched the profile from Daylight room
  to Midnight Studio; after the fix it sent none, the server kept Daylight
  room, and the new device showed it.

## 40. The welcome tour told touch and Windows users to press ⌘K (fixed)

- **Where:** `web/src/components/WelcomeGuide.tsx`,
  `web/src/components/CommandPalette.tsx`.
- **What happened:** the "Move fast" step said "Press ⌘K ... In the player,
  press ? ..." with ⌘ K keycaps, and the last step said "one click (or ⌘K)".
  That showed on Android and iPhone, which have no such keys, on the TV screen,
  and on Windows and Linux, where the key is Ctrl. The command palette footer
  also always showed ⌘ K.
- **Fix:** the tour picks its wording by input: Mac keeps ⌘K, Windows and
  Linux get Ctrl K, phones and tablets get "use the navigation bar ... tap
  More", and the TV screen gets remote directions. The palette footer shows
  the modifier for the keyboard in use.
- **Verified:** new tests (they fail against the old components), and the
  tour on the Android emulator.

## 41. On Android, Help & updates offered a desktop update for server screens (fixed)

- **Where:** `web/src/screens/Settings.tsx` (Help & updates).
- **What happened:** when the Android app shows a server's screens, the
  update card used the browser wording ("Refresh browser app") and its hint
  talked about the browser. Those screens come from the server, and the
  Android app updates itself separately, so the card did not say what Reload
  app actually does.
- **Fix:** in that case the card is titled "Refresh app screens" and explains
  that reloading fetches the server's current screens and does not update the
  Android app, which offers its own updates.
- **Verified:** a new test (fails against the old card), and Reload app on the
  Android emulator loaded the new build while keeping the session and theme.

## 42. Phone pages scrolled under the status bar (fixed)

- **Where:** `web/src/App.css` (phone `.app-content`),
  `scripts/check_app_responsive_contract.mjs`.
- **What happened:** in the Android app on a phone, page content scrolled up
  behind the clock and status icons, so text and posters showed through them.
- **Fix:** the phone scroll area now starts below the native status bar
  (with a `100dvh` height where supported), so content stops at its edge.
- **Verified:** the responsive contract, `scripts/app_scrollport_safearea.test.mjs`
  (new Android case) and the GlobalSearch layout test check the new shape and
  fail on the old CSS. On the emulator, scrolled Discover and Settings stop
  below the status bar. In a browser the phone scroll area is unchanged
  (top 0, full height, safe-area padding as before).

## 43. Settings search could not find the Extras toggles (fixed)

- **Where:** `web/src/components/SettingsSearch.tsx`.
- **What happened:** searching Settings for "tour", "preloading", "watch
  stats" or "ratings on posters" found nothing, though those toggles exist in
  Appearance › Extras.
- **Fix:** added entries for Smart preloading, Show watch stats, Show ratings
  on posters, Replay welcome guide and Replay getting-started. Results can now
  name a section, shown as "Appearance › Extras".
- **Verified:** new tests, and on the emulator "tour" lists both replays.

## 44. The phone navigation bar covered fields while typing (fixed)

- **Where:** new `web/src/lib/softKeyboard.ts`, `web/src/main.tsx`,
  `web/src/components/NavRail.css`.
- **What happened:** in the Android app the bottom navigation bar rode up
  with the on-screen keyboard and sat over the field being typed in (for
  example Settings search), hiding results and text.
- **Fix:** while a text field has focus and the viewport has shrunk by a
  keyboard's height, the page is marked `data-soft-keyboard="open"` and the
  phone navigation bar hides. It returns when the keyboard closes.
- **Verified:** new tests, and on the emulator the bar hides during Settings
  search typing and returns afterwards.

## 45. The first Resume or Play tap on a movie did not reveal its streams (fixed)

- **Where:** `web/src/screens/Detail.tsx`, `web/src/screens/Detail.css`, new
  `web/src/lib/revealElement.ts`.
- **What happened:** on Android 11 (WebView 91), the first tap on Resume or
  Play after opening a movie started a smooth scroll to "Available streams"
  that stopped after a few pixels, so nothing seemed to happen. A second tap
  worked. Once scrolled, the pinned back button and the status bar also
  covered the start of the "Available streams" heading. The cause of the
  cancelled scroll was not pinned down (moving focus and suppressing the
  hover style did not help); an instant scroll always worked.
- **Fix:** the reveal starts a smooth scroll, checks that it keeps moving,
  and finishes without animation if it stalls short of the list. Any touch,
  wheel or key input hands control back to the person. Focus moves to the
  list heading for keyboard and screen reader users. The Detail scroll area's
  padding now clears the pinned back button and status bar, so the heading
  lands fully visible.
- **Verified:** new tests (the stall case fails without the fallback), and on
  the emulator one tap now brings the list into view with the heading below
  the back button.

## 46. Seeking to an unbuffered point turned subtitles off (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx` (`PlaybackHandoffState`,
  `currentRecoveryState`, the embedded caption controller).
- **What happened:** with Server Optimized playback, turning on Embedded
  subtitles and then seeking outside the buffered range (which starts a new
  stream) left the subtitles off, and the Subtitles menu showed Off. Audio
  choices already carried over; the subtitle choice only came from the
  per-title preference loaded when the player opened. Found on the Android
  emulator: the new stream was requested with `subtitles=preserve`, but its
  subtitle playlist was never loaded.
- **Fix:** the subtitle choice made during playback travels with the other
  playback state to the next stream, and outranks the saved per-title choice.
- **Verified:** new tests for both halves (each fails without its part). On
  the emulator, after an out-of-buffer seek the subtitles stayed on, the new
  subtitle playlist loaded, and the cue rendered on the new stream.

## 47. Subtitles overflowed the screen in portrait Fill (fixed)

- **Where:** `web/src/components/VideoPlayer.css` (`.player-video::cue`).
- **What happened:** on a phone in portrait with Fill screen and subtitles
  on, the cue was not wrapped and ran off the right edge ("Second subtitle
  line for the" was all that showed). The player places cues with
  `snapToLines` off so they clear the controls, and Chromium then lays a
  long line out unwrapped and clips it at the cue box. Placement itself was
  correct: Chromium positions cues against the video element whether the
  picture is fitted or cropped.
- **Fix:** `::cue` uses `white-space: pre-line`, which restores wrapping and
  keeps the cue's own line breaks.
- **Verified:** a CSS contract test (fails without the rule). In Chromium
  145 the clipped cue wrapped once the rule was added. On the Android 11
  emulator (WebView 91) in portrait Fill, the same cue now shows on two
  lines inside the screen, above the controls. In macOS system WebKit
  (WKWebView at 390x844), using the app's own cue placement for portrait
  Fill and the compiled `::cue` rule, the cue wrapped onto two lines both
  with and without the rule (identical pixels), so WebKit did not have this
  problem and the rule does not change it there. In Safari on an iPhone SE
  (3rd generation) simulator with iOS 26.5, the cue also showed on two lines
  inside the screen in portrait Fill. Not checked on a physical iPhone.

## 48. Android external players start from the beginning (fixed)

- **Where:** the Android chooser handoff: `scripts/patch_tauri_android.mjs`,
  `web/src-tauri/src/mobile_external_player.rs`,
  `web/src/lib/androidExternalPlayer.ts`, `androidServerExternalPlayer.ts`,
  `web/src/components/VideoPlayer.tsx`.
- **What happened:** opening the stream in Just Player at 0:45 started the
  file at 0:00, so the person had to seek back to where they were.
- **Fix (approved native change):** YAWF now sends the film's own position
  (not the page's shorter optimized clip) as the `position` extra many Android
  players read. The page only sends it when the installed app says it accepts
  it, so older apps and newer servers still work together. The value is one
  bounded whole number. Recorded in `docs/SECURITY_DECISIONS.md` (SEC-015).
- **Verified:** on an Android 11 emulator with the rebuilt app, after seeking
  to 2:00 and playing to 2:20 (the page's own video clock said 20 seconds),
  Just Player's burned-in counter read 142.7 s about three seconds after it
  opened and kept advancing. Back left YAWF paused at the same place. Players
  that ignore the extra still start at 0:00.

## 49. Device Original playback on Android offered no embedded subtitles (fixed)

- **Where:** `web/src/components/player/CaptionsMenu.tsx`,
  `web/src/components/VideoPlayer.tsx`.
- **What happened:** Android's WebView does not expose an MP4's embedded
  subtitle track, so with Device Original the Subtitles menu showed only Off
  and online search. The same subtitles work with a Server Optimized
  quality, but the menu did not say so.
- **Fix:** while Device Original is playing and the server offers optimized
  qualities, a menu with no embedded tracks explains that the file's
  subtitles show with Server Optimized playback and offers "Switch to Server
  Optimized" (the best listed quality, from the current position).
- **Verified:** component tests (the offer appears only with Device Original
  and no embedded tracks, and switches at the best listed quality; forcing
  the condition off fails the player test). On the Android 11 emulator with
  an MP4 copy of the test file playing as Device Original, the menu showed
  the offer; tapping it switched to 1080p at the same position and the
  embedded subtitle rendered on screen.

## 50. The light theme leaves white Android status and navigation icons (fixed)

- **Where:** the Android app shell, `scripts/patch_tauri_android.mjs`,
  `web/src/lib/androidSystemBars.ts`.
- **What happened:** with Daylight room the status bar clock and icons and
  the navigation buttons stay white over the light page, so they are hard to
  see.
- **Fix (approved native change):** the page tells the app only "light" or
  "dark", and the app switches the icon colour. Dark covers (sign-in, player,
  sheets, dialogs) keep white icons in every theme. Recorded in
  `docs/SECURITY_DECISIONS.md` (SEC-020).
- **Verified:** on the Android 11 emulator, dark icons on Discover, a title
  page and after a full restart in the light theme; white icons on sign-in,
  the player, playback settings, the More sheet and the welcome tour. A test
  classifies every full-screen cover, so a new one cannot be missed.

## 51. Title details scrolled under the Android status bar (fixed)

- **Where:** `web/src/screens/Detail.css` (`.detail::before`).
- **What happened:** the title details overlay covers the whole screen,
  including the status bar area, so when it scrolled its buttons and text
  passed behind the clock and status icons. Issue 42 fixed this for ordinary
  pages, which scroll inside the app's content area; the overlay is a
  separate scroll area.
- **Fix:** a sticky strip the height of the Android app's native status bar
  inset, in the page background colour, sits at the top of the overlay. It
  takes no layout space and ignores touches. Browsers and installed web apps
  report a zero inset, so nothing changes there.
- **Verified:** a CSS contract test. On the Android 11 emulator the strip is
  24 CSS px; at rest the hero card starts just below it, and after scrolling,
  content is cut off at the strip's edge instead of passing behind the
  clock. In the light theme the white status icons are still hard to see on
  the light strip; that is issue 50.

## 52. Simple and Advanced stacked on phones (fixed)

- **Where:** `web/src/screens/Settings.css` (`.settings-experience`).
- **What happened:** on a phone, the Experience tier switch at the bottom of
  Settings showed Simple above Advanced in a narrow box instead of side by
  side. The phone rule for segmented controls uses auto-fit columns, which
  collapse to one column inside the switch's fit-content wrapper. Found in
  the new website screenshot capture.
- **Fix:** the Experience switch keeps one row of columns; other segmented
  controls keep their phone layout.
- **Verified:** a CSS contract test (fails without the fix). In the built
  app the two options sit side by side at 320, 390 and 1440 px wide, each
  92 by 44 px, both hit-tested, with no horizontal overflow.

## 53. The first optimized stream had no embedded subtitles (fixed)

- **Where:** `web/src/screens/Detail.tsx` (the first 480p compatibility
  stream and the WebView fallback stream).
- **What happened:** when a file cannot play directly (an MKV on Android),
  playback starts on a 480p Server Optimized stream. That request, and the
  WebView fallback request, did not ask the server to keep subtitles, so the
  Subtitles menu showed only Off until the viewer changed quality or sought
  outside the buffer. Every later optimized stream already asked for them.
- **Fix:** both requests ask for subtitles when the server says it can keep
  them. On a resume the server's existing bounded subtitle read (1.5 s at
  most) runs first; a stream from the start adds only the subtitle output.
- **Verified:** Detail tests for the first stream, a resume, a server that
  cannot keep subtitles, and the WebView fallback (five fail without the
  fix). On the Android 11 emulator, resuming an MKV now requested
  `subtitles=preserve`, loaded the subtitle playlist, and showed the cue on
  the first stream.

## 54. Playback settings opened without a title or Close button on Android 11 (fixed)

- **Where:** `web/src/components/VideoPlayer.css` (the player's settings and
  subtitle sheets).
- **What happened:** on the Android 11 emulator (WebView 91), every time
  Playback settings opened, the sticky header with its title and Close
  button stayed blank. It was in the page and could be tapped, but was not
  painted. The sheet's lit-glass top highlight is an absolutely placed,
  masked layer over the scrolling sheet; with it hidden the header painted
  every time.
- **Fix:** the player's two sheets drop that highlight. It sat inside the
  scrolling sheet, so it scrolled away with the content anyway.
- **Verified:** a CSS contract test. On the emulator four opens before the
  change were all blank and four opens after it all showed the title and
  Close button. Not confirmed against the published build, so it may be
  older than this branch.


## 55. The Default badge overlapped a style name on phones and tablets (fixed)

- **Where:** `web/src/screens/settings/AppearanceSettings.tsx` and
  `web/src/screens/Settings.css` (Settings > Appearance > Choose a style).
- **What happened:** the "Default" badge on the Midnight Studio card was
  pinned to the card's top right corner. On a 320 px phone and an 820 px
  tablet the card was narrow enough that the badge sat on top of the
  "Midnight Studio" title. It only shows when another style is active.
- **Fix:** the badge now sits in the same row as the style name, after it,
  and wraps under the name when the card is too narrow.
- **Verified:** a component test and a CSS contract test, both failing on
  the old code. In the browser, with Daylight room active, the badge and
  title had zero overlap at 320x568, 820x1180 and 1440x900. Cropped
  screenshots show the badge under the name on the phone and tablet and
  beside it on the desktop.

## 56. A paused subtitle sat under the center playback buttons on phones (fixed)

- **Where:** `web/src/lib/captionLayout.ts` and
  `web/src/components/VideoPlayer.tsx` (subtitle placement in the touch
  player).
- **What happened:** in Safari on an iPhone SE simulator (iOS 26.5), with
  the player paused in portrait Fill and the controls showing, the subtitle
  was lifted to the middle of the screen, where the Back 10, Play and
  Forward 10 buttons covered part of its first line. Placement only avoided
  the bottom control bar, not the center buttons.
- **Fix:** subtitle placement now also knows where the center buttons are
  while the controls show, and moves the subtitle to the nearest clear band
  above or below them. This ports the same fix already verified in the
  separate caption-center-clear candidate worktree, which started from the
  same commit.
- **Verified:** three layout tests (two fail on the old code; the third
  checks that a clear layout is unchanged), plus the full player suite. On
  the same iPhone screen, before the change the buttons covered the
  subtitle; after it the subtitle sits fully readable above them, and
  playback continued with it still clear. In the touch player in a phone
  sized browser (390x844, real touch taps), the subtitle sat at the bottom
  while playing with the controls hidden, moved above the bottom bar and
  clear of the center buttons when the controls were shown and paused, and
  dropped back to the bottom once playback resumed and the controls hid on
  their own.

## 57. A long subtitle that began well before a resume point is not shown (accepted limit)

- **Where:** `server/src/transcode.ts` (`SUBTITLE_LOOKBEHIND_SECONDS`).
- **What happened:** when a Server Optimized stream starts partway through
  a title (resume, or a seek outside what is buffered), the server looks
  back only 10 seconds for a subtitle that is already on screen. On the
  iPhone, resuming at 1:18 inside a test subtitle that began at 0:20 gave
  37 subtitle files that were all empty, so nothing showed until the next
  subtitle. Resuming at 0:24, inside the 10 second window, showed it.
- **Why it is like this:** the code documents this as a deliberate trade-off,
  since every resume reads the whole window first and a longer window
  delays the start. Ordinary dialogue subtitles last a few seconds, so this
  mostly affects long on-screen text such as signs or song lyrics. Changing
  it is a product decision.
- **Decision (2026-12-23):** leave it. The owner prefers the faster start.


## 58. The TV app could stay blank on a cold start (fixed)

- **Where:** `web/public/sw.js` (service worker) and
  `android-tv/.../MainActivity.java` with the new `WebPageStartup.java`.
- **What happened:** on an Android TV 36 emulator running this branch's TV
  app, after the first sign-in registered the service worker, every cold
  start (four in a row) stayed on a blank screen. The page was stuck in
  `loading` with no body, although the server answered the requests in
  milliseconds. Pressing Menu and then Connect did not recover it, and the
  app had no retry for a first load that never finished.
- **Fix:** ported from the earlier 2.3.117 candidate. The TV
  app loads `/tv?native_tv=1`, which the service worker now leaves to the
  network (browsers and every other route keep the offline shell). The app
  shows "Opening YAWF Stream" while it waits, checks that the page actually
  rendered, retries once after 10 seconds, and then offers Try again or
  Change server.
- **Also fixed:** once the page rendered, the WebView put focus on the
  "Skip to content" link above the nav (or on nothing), so the first Right
  press went to the nav's collapse button. The TV now starts on the current
  nav item, and the first press lands there if nothing has focus.
- **Verified:** a service worker test (fails on the old worker) and the
  WebPageStartup and MainActivity tests in the TV app. On the emulator, the
  first cold start with the old worker still installed stalled and then
  recovered by itself through the retry (Discover at about 20 seconds); the
  next four cold starts all showed Discover within 5 seconds. Six more cold
  starts began on the Discover nav item, either straight away or on the
  first press. Not checked on a physical TV.

## 59. The TV remote could move focus behind the welcome tour and other dialogs (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts` (TV D-pad navigation; it was
  `tvMode.ts` until issue 71 moved it).
- **What happened:** with the welcome tour open on a TV, the first D-pad
  press moved focus to a poster behind the tour. Nothing visible showed
  where focus was, and pressing select would open that hidden title. The
  TV navigation picked from every focusable control on the page, ignoring
  open dialogs and controls made inert behind them.
- **Fix:** while a dialog is open, the remote only moves between that
  dialog's controls, and controls behind an inert cover are skipped. The
  first press from outside an open dialog moves into it.
- **Verified:** jsdom tests (three fail on the old code). On the Android TV
  emulator, Down, Up, Left and Right stayed inside the tour with a visible
  focus ring, and select paged through all seven steps to Discover. (Right
  used to page the tour forward and also move focus to Skip, so a select
  right after it skipped the tour. Since issue 72, Right only moves focus
  while there is a control to move to, and pages the tour otherwise.)

## 60. The TV remote skipped the stream list below the quality chips (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts` (`nextSpatialCandidate`).
- **What happened:** on a title's page, Down from the 1080p or 480p chip
  jumped past every stream row to the "More like this" posters, so the
  streams could not be reached that way. The navigation measured distance
  between centers, and the full-width rows have their center far to the
  side of a small chip.
- **Fix:** distance is now measured between edges, a control overlapping
  the current one on the other axis wins, and a candidate has to start past
  the current control's middle (so a lifted, focused poster does not count
  its neighbour as being below it).
- **Verified:** unit tests (the chip case fails on the old code; a lifted
  poster case guards rails). On the emulator, Down went Watchlist, 1080p
  row, 480p row, then the posters, and Down from a poster went to the next
  row instead of sideways.

## 61. The TV focus ring was cut off at the top of poster rows (fixed)

- **Where:** `web/src/components/TVRemote.css`.
- **What happened:** a focused poster lifts to the top of its row, and the
  TV focus outline sits 9px outside it. The row clips anything above it, so
  the top of the ring was cut off.
- **Fix:** in TV mode the row has 14px more room above it, pulled back by
  the same amount so rows keep their spacing.
- **Verified:** a CSS contract test (fails on the old code) and the density
  contract. On the emulator the row now starts at 113px, above the ring's
  top at 119px, and the screenshot shows the whole rounded ring.

## 62. The TV remote's Up jumped to floating buttons, and focus got lost after the player (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`, `web/src/components/useModalA11y.ts`
  and `web/src/components/TVRemote.css`.
- **What happened:** on a scrolled title page, Up from the 480p stream row
  went to the floating Back button instead of the 1080p row above it, and on
  Discover, Up from the second row of posters went to the floating search
  bar, which also covered the "Continue Watching" heading. After Back from
  the native player, focus landed on the title page itself instead of the
  stream that was playing, and on the first title opened after a cold
  start, closing the title page left focus nowhere.
- **Fix:** in TV mode the search bar and profile button sit in a normal
  first row instead of floating (ported from the earlier clearance
  candidate, without its onboarding change). Up and Down stay among controls
  in the same layer as the focused one (page content, the nav rail, a title
  page, its sticky header) and only then cross to another. A dialog that is
  covered by another layer (the title page under the player) now resumes on
  the control that opened that layer and keeps its original return target.
  If closing a dialog still leaves focus nowhere, the TV puts it back on the
  last control focused outside any dialog.
- **Verified:** jsdom tests for each part, all failing on the old code. On
  the emulator, the round trip Discover card, title page, 1080p stream,
  native player, Back, Back returned focus to the stream row and then the
  card in three cold-start runs in a row, with the app still in the
  foreground. Up from the stream rows reaches the rows above before the
  Back button. Up from the rows goes through "Check provider" before the
  quality chips because of where it sits; every control stays reachable.

## 63. The TV player's subtitle menu showed "subtitle_0" (fixed)

- **Where:** `server/src/transcodeHls.ts` (`rewriteTranscodeManifest`) and
  `web/src/components/VideoPlayer.tsx`.
- **What happened:** in the TV app's native player, the subtitle choices
  were "None" and "subtitle_0". FFmpeg names the subtitle rendition
  `subtitle_0` with no language, and Media3 shows that name as is (1.10.1 has
  no public way to rename tracks in its menu).
- **Fix:** the server's playlist rewrite renames that rendition "Embedded
  subtitles", the label the web player already shows. The web player saves
  a subtitle choice without a language by its name, so it now treats
  "subtitle_0" and "Embedded subtitles" as the same track; a choice saved
  with either name still restores with an older or newer server.
- **Verified:** a server test and two web tests (all fail on the old code).
  On the emulator with the rebuilt server, the native menu showed "None" and
  "Embedded subtitles". The cue itself was not on screen in that run: the
  stream resumed at 1:18 and the cue on screen there began at 0:20, which is
  issue 57.

## 64. The TV's native buttons barely showed focus (fixed)

- **Where:** `android-tv/.../MainActivity.java` (`nativeStatusButton`).
- **What happened:** with the D-pad on Connect (and on Try again or Change
  server on the error screen), the button only turned a slightly lighter
  gray (about 110 vs 90) and kept dark gray text. From across a room it was
  hard to tell it was selected.
- **Fix:** every native button comes from one helper. The focused one turns
  the brand cyan with dark text; the others are dark gray with light text.
- **Verified:** a TV contract test (fails on the old code). On the emulator,
  the "Cannot reach your server" screen and the Connect screen showed the
  focused button clearly, and Connect reconnected.

## 65. "Skip to content" was dark text on a dark box in the light theme (fixed)

- **Where:** `web/src/App.css` (`.skip-to-content`).
- **What happened:** the link's background used `--bg-elevated`, which no
  theme defines, so it always fell back to a fixed dark color. In the light
  theme the dark text disappeared on it. It shows only to keyboard and TV
  remote users, the people who need it.
- **Fix:** the background uses `--bg-2`, which every theme defines and pairs
  with `--text-primary`.
- **Verified:** a CSS test that both colors come from tokens every theme
  defines (fails on the old CSS). On the TV emulator in the light theme the
  link now reads "Skip to content".

## 66. The TV remote skipped the top of a page after choosing a nav item (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts` (`nextFromContainer`).
- **What happened:** after choosing Library, Watchlist, Search or Calendar,
  focus sits on the page itself. Down then measured from the page's middle,
  so Library jumped to a card 690px down, Search to a result 1,453px down,
  and Watchlist to the phone remote button, skipping the controls at the top.
- **Fix:** from a focused page (or any container), Down and Right enter it
  at its first control on screen, and Up and Left leave it from its edge.
- **Verified:** jsdom tests (fail on the old code). On the emulator, Down
  from each page reached its first control (Library's first card,
  Watchlist's Import, Search's field, Calendar's "All"), Up reached the
  search bar and Left the nav.

## 67. The TV Back button did not close dialogs (fixed)

- **Where:** `android-tv/.../MainActivity.java` (Back) and
  `web/src/lib/tvSpatialNavigation.ts` (`handleTVBack`).
- **What happened:** with the Watchlist Import dialog open, Back went back
  in history behind it and the dialog stayed open. The app's dialogs close
  on Escape, and Android Back never sends one.
- **Fix:** Back first asks the page. If a dialog is open, the page closes it
  the way Escape does and the app stops there; otherwise the app goes back
  as before. A page that never answers (still loading, or an older server)
  gets the usual Back after 1.5 seconds.
- **Verified:** jsdom tests and a TV contract test (all fail on the old
  code). On the emulator, Back closed the Import dialog with focus back on
  Import, a second Back went to Discover, and Back closed title pages.

## 68. On the TV, reaching a text field opened the keyboard at once (fixed)

- **Where:** the Android WebView with any text field (the search bar,
  "Search watchlist", the Import box); `web/src/lib/tvSpatialNavigation.ts`
  and `android-tv/.../MainActivity.java`.
- **What happened:** when the D-pad landed on a text field, Android showed
  the on-screen keyboard immediately and the next D-pad presses moved around
  the keyboard, so a Select typed a letter ("pq" ended up in a search).
- **Fix:** a field the remote moves onto holds the keyboard back
  (`inputmode="none"`) until Select. On Select the TV app asks the page
  whether a held field has focus (`window.__yawfTVEdit`); the page releases
  it and the app opens the keyboard. Leaving the field restores its own
  setting. The Select key still reaches the page. The app's key hook
  overrides the framework's public `Activity.dispatchKeyEvent`; lint's
  `RestrictedApi` error there comes from androidx.core marking its own
  override as internal, so that one check is suppressed on the method.
- **Verified:** jsdom tests and a TV source contract test (fail without the
  change). On the emulator the keyboard stayed closed as the remote passed
  over the search bar and "Search watchlist", Select opened it, typing
  filtered the list, and nothing was typed by accident. TV lint passes
  with no errors.

## 69. The TV "Show phone remote code" button floated over content and dialogs (fixed)

- **Where:** `web/src/components/TVPairingDock.tsx`, `TVRemote.css`,
  `NavRail.tsx` and `App.tsx`.
- **What happened:** the collapsed button sat in the bottom right corner of
  every TV screen, over poster cards and the Calendar's Saturday column, and
  above the backdrop of route dialogs such as Watchlist Import. It was also
  a D-pad stop: from Watchlist's Import button, Down went to it.
- **Fix:** the nav rail's Account group has a "Remote" item (title "Phone
  remote") that opens the code in its own dialog. Back or Close returns to
  the rail. Nothing floats over the screens, and a covering overlay closes
  the dialog. The TV keeps its remote session ready while the dialog is
  closed.
- **Verified:** component tests for the dialog and the rail item. On the
  emulator the rail item opened the dialog, Back returned focus to it, and
  a phone at `/remote` paired with the code shown.

## 70. The TV player's audio menu lists the optimized stream's audio as "Unknown" (fixed)

- **Where:** the Server Optimized HLS stream played in the TV app's native
  Media3 player; `android-tv/.../HlsSource.java` and `MainActivity.java`.
- **What happened:** in the player's settings, Audio offered "Auto" and
  "Unknown" for a title whose source audio is tagged English. The web player
  is not affected: it lists audio tracks from the server's own inventory.
- **Cause:** the segments do carry the language (`ffprobe` reads `eng` from
  each one), but the playlist declares the audio only through `CODECS`, with
  no audio rendition tag. Media3 prepares HLS from the playlist alone by
  default ("chunkless preparation"), so the track had no language and no
  channel count.
- **Fix:** the TV app prepares HLS from the first segment instead, which
  reads the language and channels the segment carries. Preparing that way
  also turned on a caption track the playlist does not declare, which showed
  as a selected "Unknown" in the CC menu, so that stays off as it was before.
  Subtitle settings match what Media3's default source factory uses. Other
  sources play as before, and the server is unchanged.
- **Verified:** TV unit tests (fail without each setting; 45 tests pass). On
  the emulator, Audio listed "English, Stereo", the CC menu listed only None
  and Embedded subtitles, and both embedded subtitles showed from the start
  of a title while the picture kept playing. Start-up time was not measured
  against the old build.

## 71. The TV remote skipped rows in Settings and jumped from a page's controls to the nav (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts` (`nextSpatialCandidate`).
- **What happened:** in Settings > Playback, Down from the section's info
  button jumped about 460px to the next section's info button, past Data
  Saver, server transcode, cached streams only and auto-play; Up skipped
  them the same way. Further down, Down from the auto-play row skipped the
  default audio language and speed fields. A control lined up with the
  current one always won, however far away it was, and among the others
  the closest in line won over the next row.
- **Fix:** as in Android's own focus search, a lined-up control wins Up and
  Down only while no other control is a whole row closer, and controls
  outside the line compare by distance with the direction of travel
  weighted 13 to 1. The TV-only navigation also moved to its own module,
  loaded only on TVs, which took it out of every other platform's startup
  download (the extra code had left only 23 bytes under the budget).
- **Verified:** unit tests from the measured Settings layout (fail on the
  old code). On the emulator, Down visited every Playback row in order,
  Up retraced it, and Discover, title pages, the welcome tour and the
  calendar still navigate as before.

## 72. Moving the TV remote across Settings changed the rating scale (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts` (the D-pad key handler).
- **What happened:** the rating scale picks its next option on an arrow
  key, as choice groups do on a keyboard. The TV's navigation listened after
  it, so Down from "1-10" both changed the scale to "0-100" and moved
  focus to the next row, and Up switched it to "Thumbs". Nothing showed the
  change except "Save changes" lighting up. The calendar grid and the tour
  also got the same press twice.
- **Fix:** on TVs the remote's arrow keys reach the navigation first. When
  it moves focus, the press stops there; when there is nowhere to move, it
  still reaches the page's own handlers (issue 78 covers the browser's). Sliders keep Left and Right so the remote
  can adjust them.
- **Verified:** jsdom tests (fail on the old code, including with either
  half of the change removed). On the emulator, walking down and up past
  the rating scale left it unchanged and "Up to date"; Right moved focus
  across its options and Select picked one; Left and Right moved the
  default volume slider by 1 and Down left it.

## 73. On the TV, other calendar days and their releases could not be reached (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** the calendar keeps only the selected day in the tab
  order and moved between days with its own arrow keys. Once the remote's
  arrows stopped at the navigation (issue 72), no other day could take
  focus, and a release inside the focused day was out of reach too.
- **Fix:** every calendar day is a remote stop, so the day panel follows
  the focused day. Down from a day enters its releases and Up from a
  release returns to its day.
- **Verified:** jsdom tests (fail without the change). On the emulator the
  remote moved day by day across weeks with the day panel following,
  entered December 11's release, opened it with Select, and Back returned
  to it.

## 74. Enter on a release in the calendar's month grid did nothing (fixed)

- **Where:** `web/src/screens/Calendar.tsx` (the day cell's key handler).
- **What happened:** a release chip inside a day is a button, but the day
  around it treats Enter as "select this day" and cancelled the key, so the
  button's click never came. This affected keyboards on every platform and
  the TV remote's Select.
- **Fix:** the day leaves Enter and Space to a control inside it. Arrow keys
  from a chip still move between days.
- **Verified:** a component test (fails on the old code). On the emulator,
  Select on the December 11 release opened Signal Lines.

## 75. A paired phone could not control or follow the TV app's own player (fixed)

- **Where:** `web/src/components/player/useTVRemotePlayback.ts`,
  `web/src/lib/androidTV.ts`, `VideoPlayer.tsx` and
  `android-tv/.../MainActivity.java`.
- **What happened:** the Android TV app plays in its native Media3 player,
  but the phone remote only drove a page `<video>` element. With a title
  playing on the TV, the phone said "Nothing playing", and its buttons did
  nothing.
- **Fix:** the TV app has a `control` bridge method (play, pause, relative
  and absolute seek, volume, mute) and reports playing, volume and mute with
  its progress. The page sends the phone's commands there while the native
  player plays (title time converted for an HLS window, seeks kept inside
  the title) and reports the native player's state to the phone. Close
  player stops it. An older TV app without `control` is left alone.
- **Verified:** hook and VideoPlayer tests and a TV source contract test
  (fail without the change). On the emulator with a phone at `/remote`:
  the phone showed the title and time; Pause held the TV at 00:30 for 4 s;
  +10s moved it to 00:40; Play resumed it; Mute set Android's player state
  to `mutedState:clientVolume` and Unmute cleared it; Close player returned
  the TV to the source list.

## 76. The phone kept showing the last title after the TV stopped playing (fixed)

- **Where:** `web/src/components/player/useTVRemotePlayback.ts` and
  `server/src/remoteControl.ts`.
- **What happened:** the TV reported playback while a player was open but
  never said when it closed. After Close player (from the phone or the
  TV's Back) the phone kept "Now playing" with a frozen time and a Pause
  button that did nothing. If the TV app stopped without closing the player,
  the phone kept that until the session expired 12 hours later. This
  affected browser playback on a TV as well as the TV app.
- **Fix:** a closing player reports that nothing is playing. The server
  also tells the phone nothing is playing once a title has had no report
  for 15 s (an open player reports every 1.5 s, paused or not).
- **Verified:** hook and server tests (fail without each change). On the
  emulator the phone showed "Nothing playing" after Close player from the
  phone and after the TV's Back.
- **Still open:** after the TV app restarts, the phone still says
  "Connected" to the old session and needs the new code. Reconnecting
  would need the TV to keep its session across restarts.

## 77. After a server restart the TV showed a remote code that could not pair (fixed)

- **Where:** `web/src/components/TVPairingDock.tsx`.
- **What happened:** remote sessions live in the server's memory, and the
  TV created its session once. After the server restarted (an update, for
  example), the Phone remote dialog showed the old code, and the phone said
  "Pairing code is invalid or expired" until the code's 15 minutes ran out
  or someone pressed New code.
- **Fix:** opening the dialog checks the session; if the server no longer
  has it, the TV gets a new one. A network error keeps the code shown.
- **Verified:** component tests (fail without the check). On the emulator,
  after a server restart, the dialog's code paired the phone first time.

## 78. At the end of a TV page the remote could focus a hidden play icon (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** with nowhere to move, an arrow key went on to the
  WebView's own TV spatial navigation. On a title page, Down from the last
  "More like this" card focused the card's decorative play icon (hidden
  from accessibility, with no label), and Select there started that card's
  title. Arrow presses there also scrolled the page behind the title
  dialog, so after closing it the focused card was partly off screen.
- **Fix:** with nowhere to move, the remote scrolls the nearest scrollable
  area one step itself, the open dialog's content but never the page behind
  it. Text fields and selects keep their own arrow keys, and the page's own
  handlers (such as the welcome tour's Right) still get the press.
- **Verified:** jsdom tests (fail without each part). On the emulator, Down
  past the last card kept focus on it, the title page scrolled to its end
  and stopped, and the page behind stayed put. In the welcome tour, Right
  from Skip (nothing further right) still turned to the next page.

## 79. TV focus rings: a second ring inside cards, and the first card's ring cut off (fixed)

- **Where:** `web/src/components/TVMode.css` and `ContinueWatchingRail.css`.
- **What happened:** on the TV, a focused poster showed two rings, the TV
  ring around the whole card and the poster's own thinner one inside it.
  The first card in a row lost the left side of its ring, and the first
  Continue Watching card lost its top and left. Discover's rows skip
  rendering offscreen (`content-visibility: auto`), which clips like the
  scroller does, and Continue Watching's mandatory snapping scrolled its
  own room at the start away (on desktop too, where it clipped the hover
  shadow).
- **Fix:** in TV mode the poster ring is dropped and rows, the Discover
  rail around them, and Continue Watching get room at the start, pulled
  back by the same amount so nothing moves, with matching snap padding.
- **Verified:** CSS contract tests. On the emulator the first card of
  Continue Watching and Top 10 showed the full ring, on arrival and after
  moving right and back.

## 80. On the TV, removing a title from Watchlist lost focus (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** removing a title removes its card, including the
  focused Remove button. Focus fell to the page, and the next D-pad press
  started from the top of the screen.
- **Fix:** when the focused control disappears, the remote moves to the
  control now nearest where it was.
- **Verified:** jsdom tests (fail without the change). On the emulator,
  Remove left focus on the next title's Remove button.

## 81. On the TV, a field the page focuses itself trapped the remote (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`,
  `web/src/components/CommandPalette.tsx` and
  `android-tv/.../MainActivity.java`.
- **What happened:** the command palette focuses its search when it opens
  (Ctrl+K). While Android's keyboard owns a focused field, the D-pad never
  reaches the page: Down did not move through the results, and Select
  neither opened the keyboard nor ran the highlighted command. Only Back
  got out. Any field a page focuses on its own behaves the same. The
  palette's field also did not tell assistive technology which result was
  highlighted.
- **Fix:** every field that takes focus on the TV holds the keyboard until
  Select (issue 68), so the D-pad reaches the page. The palette's field is
  now a combobox that names its listbox and active result
  (`aria-activedescendant`). For such a combobox, the app's Select asks
  the page and gets "select" instead of opening the keyboard, and sends the
  Enter that the WebView drops on a field. An older TV app ignores the new
  answer, as before.
- **Verified:** jsdom, component and TV source contract tests (fail without
  each change). On the emulator Ctrl+K opened the palette with the keyboard
  closed, Down moved the highlight to "Show welcome tour", and Select
  opened the tour.


## 82. On the TV, grid rows clipped the focused card's ring (fixed)

- **Where:** `web/src/components/TVMode.css`.
- **What happened:** a focused poster grows, lifts and draws its ring about
  40px above the card. In History, Watchlist, Browse and Search grids the
  ring took in the year and rating of the card above, and on the first row
  it ran over the search field or filters. When the remote scrolled a card
  into view, only its box was kept on screen, so the lifted ring could sit
  against the top or bottom edge.
- **Fix:** on the TV, grids get 44px between rows and 32px above the first
  row, and focusable controls keep 44px of block scroll margin (block only,
  so rails still snap as before). All scale with display density.
- **Verified:** CSS contract tests (fail without each rule). On the
  emulator the History and Watchlist rows were clear and the whole ring
  showed on the first row and after scrolling.

## 83. Down at the end of a TV page walked into the nav rail (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** when nothing was below the focused control in its own
  layer, Up and Down fell back to every control on screen. At the end of
  Watchlist, Down from the last card jumped to an item in the nav rail.
- **Fix:** that fallback stays on the same side of the nav rail, in both
  directions. Down at the end of a page stays put; Left and Right still
  move between the page and the nav.
- **Verified:** jsdom test (fails without the change). On the emulator,
  Down on the last Watchlist card kept focus on it.

## 84. The TV app was shown browser app wording in Settings (fixed)

- **Where:** `web/src/screens/Settings.tsx`.
- **What happened:** the Android TV app loads its screens from the server,
  so Settings treated it as a browser tab. Install & setup offered to
  install the web app, Reset & uninstall gave browser instructions, and
  Help & updates said reloading would update the app, which only refreshes
  the screens the server delivers.
- **Fix:** with the TV bridge present, Install & setup shows "Android TV
  app installed", Reset & uninstall gives the Android steps, and Help &
  updates offers "Refresh app screens" and says it does not update the
  Android TV app itself.
- **Verified:** Settings component tests (fail without the change). On the
  emulator, all three categories showed the TV wording.

## 85. Marking a title watched or unwatched lost its saved position (fixed)

- **Where:** `web/src/screens/Detail.tsx` (`toggleMovieWatched`,
  `persistWatchedEpisodes`).
- **What happened:** on the TV, Quiet Harbor was in Continue Watching with
  3 minutes left. Mark watched, then Mark unwatched, both saved: the server
  then had no history for the title. Its page still said "Resume", Play
  would still seek to the old position, and Discover still showed its
  Continue Watching card. After restarting the app the card was gone and the
  page said "Play".
- **Why:** marking watched replaced the title's history row with a finished
  one, and marking unwatched deleted it, so the saved position was gone while
  the page kept the list it had already loaded. The commit that added the
  controls (5b2c993c) says "Continue-watching and resume are untouched by
  manual toggles", which was not true.
- **Fix:** The owner chose to keep the resume position. The new
  `web/src/data/markWatched.ts` changes only the watched mark on a row that
  has a real position and keeps the rest. Continue Watching and Resume now
  follow the saved position rather than the mark, in Local Mode and on the
  server. Titles that really played to the end still leave the row, because
  that only happens in the last 5 percent. A queued "Next" episode that is
  marked watched leaves the row once its title is closed.
- **Checked:** marked Quiet Harbor watched with 1 minute left. The badge, the
  Resume button and its Continue Watching card all stayed, also after a
  reload and after marking it unwatched again. Playing it from the card
  continued at 3:47. Starting playback clears the badge, as it already did
  for finished titles, because a new viewing has begun.

## 86. In Watchlist, the remove button hid a title's "Watched" check (fixed)

- **Where:** `web/src/screens/LibraryScreens.css` and
  `web/src/components/TVMode.css`.
- **What happened:** a watched title shows a green check in its card's
  top-right corner, and Watchlist puts its remove button in the same
  corner. On a computer the button covered the check whenever it showed
  (hovering or focusing the card, and after removing the card before it).
  On phones, tablets and the TV the button is always shown and larger, so
  a watched title in Watchlist never showed its check at all.
- **Fix:** on Watchlist cards the check sits to the left of the remove
  button, with the button's size on each kind of screen. Other grids keep
  the check in the corner.
- **Verified:** CSS tests (fail without the change). In the browser the
  check and button no longer overlap on a computer with the button
  focused, on a touch phone layout, or in TV mode, and each corner was
  checked in a screenshot.

## 87. Nothing in the app could put a title into Library or its folders (fixed)

- **Where:** `web/src/screens/Library.tsx`, the title page
  (`web/src/components/DetailHero.tsx`, `web/src/screens/Detail.tsx`) and
  the new `web/src/data/useLibraryMembership.ts`.
- **What happened:** Library reads the saved "favorites" list and lets you
  create, rename and delete folders, and its Organize mode moves a saved
  title between them. But no screen ever added a title to that list, so
  Library only said "Showing your watchlist - add favorites to build your
  library", a new folder said "Save titles to this folder", and Organize
  never appeared. The Swift edition's title page has an "Add Library" /
  "Remove Library" button (`DetailView.swift`); the web app never had it.
- **Fix:** the title page has a Library button next to Watchlist. It saves
  the title to Library's top level, shows "In Library" once saved, and
  removes every saved copy (including ones moved into folders) when tapped
  again. Organize still moves titles between folders.
- **Verified:** tests for the hook (loading, saving, removing every copy,
  a second tap, switching titles, a failed load), the button and the title
  page wiring; each fails without its part. In the browser (Server Mode),
  Quiet Harbor was saved from its page, showed "In Library", appeared under
  "All saved" with Organize available, was moved into a new "QA Shelf"
  folder and shown there, then removed from its page, which emptied the
  folder and hid Organize again. On phone sizes the button sits beside
  Watchlist at 390 pixels wide and stacks at 320, with no sideways
  overflow; in short landscape it fits on the first row.
- **Noticed, not changed:** Organize's folder list includes the system
  folders "Release Wait" and "Watched".

## 88. Watching a finished title again forgot its remembered audio and subtitles (fixed)

- **Where:** `web/src/screens/Detail.tsx` (`prefsFor`) and
  `web/src/data/useWatchedIds.ts`.
- **What happened:** with "Remember audio and subtitle choices per title"
  on, Glass Mountain was watched to the end in French. Played again, it
  started in English, and the first progress report saved English over the
  remembered French. The server still had French on the finished row; the
  page only looked for remembered choices in Continue Watching, which drops
  a title once it is finished.
- **Fix:** the page already loads the title's own history row (to show
  "Watched"); it now keeps that row and reads remembered choices from it
  when Continue Watching has none. A finished title still starts from the
  beginning.
- **Verified:** a Detail test (fails without the change) and the watched
  state tests. In the browser, Synthetic Fixture Movie (finished, with
  Embedded subtitles remembered) played again from 0:00 with subtitles on
  and the caption on screen at 0:06.
- **Still limited:** Mark watched replaces the row with a fresh finished
  one, so it drops the remembered choices (see issue 85).

## 89. The phone remote showed the length encoded so far, not the title's length (fixed)

- **Where:** `web/src/components/player/useTVRemotePlayback.ts` and the
  browser player in `web/src/components/VideoPlayer.tsx`.
- **What happened:** with a phone paired to a TV browser, a 5:00 title
  played through a server optimized stream showed 1:36, then 3:48, then
  4:09 as its total on the phone. The TV's own player said 5:00. The phone
  got the video element's clock, which only covers the part of the title
  the server has encoded, starting wherever playback resumed. A resumed
  title also showed the wrong position, and +10s and -10s moved inside that
  part only, so they could not reach time not yet encoded. This was there
  before the rename. The TV app's own Android player already used title time.
- **Fix:** the browser player now gives the remote the same title clock its
  own controls use. The phone gets title position and length, and its seeks
  go through the player's normal seek, which asks the server for a new part
  when needed.
- **Verified:** hook tests for both report and seek (each fails without its
  half of the change) and a player test (fails without the wiring). In the
  browser, a resumed play started at 1:40 inside a stream whose own length
  grew from 6 to 202 seconds: the phone said 5:00 throughout and stayed
  within 2 seconds of the TV's 1:42 / 5:00 clock while playing. Paused, the
  phone and TV matched exactly through +10s (1:55 to 2:05) and -10s (back to
  1:55). After closing and resuming at 2:02, +10s took both from 2:11 to
  2:21, and the burned in clock in the picture read 141.0 seconds.

## 90. Starting the next episode for a moment dropped the show from Continue Watching (fixed)

- **Where:** the history write in `server/src/app.ts` (`PUT /api/history`)
  and `web/src/storage/DexieStore.ts` (`recordHistory`).
- **What happened:** when an episode ends, the next one is queued and
  Continue Watching shows it as "Next". Starting that episode wrote its
  progress as an ordinary row. Continue Watching only lists a row past the
  first 2% of its length, so stopping in the first moments (about a minute
  of a 45 minute episode) took the show out of Continue Watching entirely.
  In the browser, Signal Lines S1 E3 was started from Up Next, played for 4
  seconds and closed, and the show was gone from the rail; its row had
  progress 4 of 300 and was no longer queued.
- **Fix:** both stores keep a queued episode queued until its progress is a
  real resume point. Past 2% it becomes an ordinary resume as before; a
  finished episode is never queued.
- **Verified:** server and local store tests (each fails without its
  change). In the browser, S2 E1 ran to its end, Up Next opened S2 E2's
  sources, S2 E2 played for 4 seconds and closed, and Discover listed
  "Signal Lines, Next, S2 E2". The server row showed progress 4 and still
  queued.

## 91. The title just watched was added out of sight in Continue Watching (fixed)

- **Where:** `web/src/components/ContinueWatchingRail.tsx`.
- **What happened:** the rail snaps to cards, and when its list changes the
  browser keeps the snapped card where it was. So the title just watched,
  which moves to the front, landed off screen to the left of the rail with
  no arrow or hint. On a fresh Discover after watching Quiet Harbor, its
  card sat at x -81 behind the rail's left edge and the rail was scrolled
  one card in.
- **Fix:** when a different title becomes the first card, the rail scrolls
  back to its start, unless focus is already on one of its cards.
- **Verified:** rail tests for the reset, for leaving other scrolling alone
  and for leaving focus alone (each fails without its part). In the
  browser, the same flow with the fix removed left Quiet Harbor hidden at x
  -81; with it, the next watched title (Synthetic Fixture Movie) showed
  first at the rail's start.

## 92. "Download desktop app" was underlined unlike every other button (fixed)

- **Where:** `web/src/theme/theme.css` (`.btn`).
- **What happened:** on the browser Downloads and Debrid screens, the
  "Download desktop app" action is a link with the button look, and it kept
  the browser's link underline. Seven links in the app use that look.
- **Fix:** the shared button style removes the link underline.
- **Verified:** a style test (fails without the change). In the browser
  (Local Mode, Sunset theme) the link on both screens now has no underline
  and stays 44 pixels tall.

## 93. The Continue Watching play button covered the title on short cards (fixed)

- **Where:** `web/src/components/ContinueWatchingRail.css`.
- **What happened:** each card centered its white play button on the card
  and pinned the title to the bottom. On short cards the button covered the
  top of the title's letters. Measured overlap: 15.5 CSS pixels on the
  Android TV app (960 by 540 at TV text size), 14 pixels on a 320 pixel
  phone, 6 pixels in phone landscape (844 by 390), and 5 pixels on a 390
  pixel phone at the largest text size. Wide layouts were fine.
- **Fix:** the button and title now stack in a column, and the button is
  centered in the space above the title. If a very large text size leaves no
  room, the button gives way at the top and the title stays readable.
- **Verified:** a layout test (fails on the old stylesheet). In the browser
  at 1920, 1280, 960, 390, 320 and 844 by 390, at normal and largest text,
  every card now leaves at least 11 pixels between button and title. On the
  TV emulator the gap is 17 pixels, the title reads cleanly, and a focused
  card still enlarges its button without touching the title.

## 94. On the TV, pressing Library or Request dropped the remote's focus (fixed)

- **Where:** `web/src/components/DetailHero.tsx`, `DetailHero.css`.
- **What happened:** on a title page, both buttons were disabled while
  their action ran (and Request stays disabled once sent). A disabled button
  loses focus, so after one press the TV showed no focus ring anywhere. The
  next D-pad press started over: Left went to Resume instead of the button
  beside Library, and Up from Request went to the Back button. Library was
  added in issue 87 with this mistake; Request had it before.
- **Fix:** Library stays focusable while it saves, marked busy, and ignores
  a second press until the first finishes. A request sent from the button
  keeps it focusable (and dimmed, ignoring presses) until focus moves away;
  after that a sent request is skipped by the remote as before.
- **Verified:** hero tests for both buttons (each fails without its
  change). On the Android TV emulator with the remote, Library was saved
  and removed twice and the focus ring stayed on the button each time, with
  Left then moving to Watchlist. Before the fix, Request on Synthetic
  Fixture Movie left no focus ring and Up went to Back. With the fix,
  Request on Signal Lines kept the ring on "Requested" (dimmed), a second
  press sent nothing (the server holds one request for it), and Left went
  to Library; the sent request was then skipped by the remote.
- **Noticed, not changed:** opening a title page records a view that moves
  the title to the front of Continue Watching (and History) without playing
  it. The code says this is deliberate (`AppStore.tsx` `openDetail`), so it
  was left alone.

## 95. The TV's phone remote dialog never says a phone has connected (fixed)

- **Where:** `web/src/components/TVPairingDock.tsx`.
- **What happened:** on the Android TV app, a phone entered the code from
  the Remote dialog and showed "Connected". The TV dialog did not change: it
  still showed the used one-time code and "Creating a new code disconnects
  any paired phone", with no sign that a phone was now paired. The pairing
  itself worked: the phone paused, skipped 10 seconds, resumed and closed
  the TV's native player, and the TV picture matched each command.
- **Fix:** within two seconds of pairing, the dialog says "Your phone is
  paired" instead of the used code, and offers "Pair another phone".
- **Verified:** paired a phone-sized browser and looked at both screens.

## 96. Android Back moved the page behind an open sheet (fixed)

- **Where:** `web/src/store/AppStore.tsx`, `web/src/components/backDismiss.ts`,
  `useModalA11y.ts` and the dialogs that use it.
- **What happened:** with the More sheet, profile menu or another dialog open,
  Back left the dialog on screen and changed the page behind it, or left the
  app from the first page. Over the player it would have closed the film
  instead of its settings sheet.
- **Fix:** Back closes the top dialog first. The page and the player stay.
- **Verified:** on the Android 11 emulator: the More sheet and profile menu on
  the first page, the More sheet over Settings, and playback settings over a
  playing film (the sheet closed and the film kept playing). Six history tests
  cover it; four fail without the change.
- **Known remainder:** after closing a sheet with its own X on the first page,
  leaving the app takes one extra Back.

## 97. Settings > Connect to server always failed in the Android app (fixed)

- **Where:** `web/src/screens/Settings.tsx`, new `web/src/lib/connectServer.ts`.
- **What happened:** a correct address showed "Failed to fetch". The app reads
  the server's reply from another origin, which the server rightly refuses.
- **Fix:** the Android app checks that something answers and then opens the
  server itself, as the first-run setup already did. Wrong addresses get a
  plain message. The server's origin rules are unchanged.
- **Verified:** on the emulator an address with nothing running showed "could
  not reach that server"; the right address opened its sign-in page, sign-in
  worked, a force stop and relaunch returned to the same server still signed
  in, and Back offered Retry, Cancel and Use Local Mode.

## 98. Colours that were used but never defined (fixed)

- **Where:** `web/src/theme/theme.css`, `Calendar.css`, `TVRemote.css`,
  `SpotlightTour.css`, `WatchStatsCard.css`, `NavRail.css`, `Detail.css`.
- **What happened:** fourteen theme names were read by the stylesheets but
  defined nowhere, so the rules failed silently:
  - the app tour was dark text on a dark card in the light theme: its title,
    explanation and "Skip tour" could not be seen;
  - the release calendar had no grid lines, panel borders or toolbar edges in
    any theme;
  - the phone remote's buttons had no shape and its progress bar no track;
  - selected chips and today's date were white on pale blue or orange (2.3:1
    contrast in the default theme).
- **Fix:** the missing names are defined per theme or replaced with the real
  ones.
- **Verified:** viewed in the default, light and sunset themes; the phone
  remote was driven against a playing TV page. A new test fails when any
  stylesheet reads a name that nothing defines, and checks each theme's text
  on its solid accent.

## 99. Light theme labels and the phone search bar were hard to read (fixed)

- **Where:** `theme.css`, `ContinueWatchingRail.css`, `GlobalSearch.css`,
  `ProfileMenu.css`, `InstallPrompt.css`, `DetailHero.css`, `Calendar.css`.
- **How found:** text contrast was measured on every main page and settings
  section in all four themes, at phone and desktop sizes.
- **What happened:** "Continue" on the Continue Watching cards was dark violet
  on near-black; "Cache unknown", "See all" and section labels were faint;
  posters showed through the phone search bar, avatar and install card;
  "Approved" and neighbouring-month dates were dimmed too far.
- **Fix:** readable colours for those labels and solid surfaces for the three
  floating controls.
- **Verified:** remeasured and viewed; rating stars stay amber on dark art.

## 100. Small layout slips (fixed)

- The Continue Watching title was centred while the line under it was left
  aligned.
- Calendar entries cut titles mid-letter ("Sign Line:"); the title now has the
  full width with the episode code under it.
- In playback settings "Server Optimized" trailed the Device Original button
  as if it belonged to it; it now heads its own row. Link and button rows had
  different text sizes and their icons did not line up.
- Stretched buttons (the setup card on phones) had left-aligned labels, and the
  Quick setup checkbox text wrapped under its box.
- **Verified:** viewed at desktop and phone sizes.

## 101. White text on the main buttons was faint in some themes (fixed)

- **Where:** `.btn-prominent` and the Daylight colours in `web/src/theme/theme.css`.
- **What happened:** white on the button's colours measured 2.6:1 (Aurora) to
  3.9:1 (Daylight). 4.5:1 is the usual target for this text size.
- **Fix:** each theme's own text colour is used, dark on the bright themes and white
  on the others. The colours no longer let the page behind show through. Daylight's
  second and third button colours are deeper.
- **Verified:** a new test measures the text across the whole button in every theme.
  Looked at in every theme on a title page, a dialog and the Library.

## 102. Local profiles showed a broken picture in the header (fixed)

- **Where:** `web/src/components/ProfileMenu.tsx`.
- **What happened:** new local profiles use an emoji picture. The header menu
  used the emoji as an image address, so it showed a broken-image icon. The
  side menu, profile picker and Settings already handled this.
- **Fix:** the header uses the same check, and offers "Add photo" for them.
- **Verified:** viewed in Local Mode; a test fails on the old code.

## 103. Appearance > Nav surface did nothing on desktop (fixed)

- **Where:** `web/src/components/NavRail.css`, `web/src/theme/theme.css`.
- **What happened:** Airy, Balanced and Solid changed a value that no rule
  read (disconnected by the floating menu redesign, 9db6bb80). The side menu
  always used one faint tint, so in the light theme its labels were hard to
  read over the dark featured artwork, as was the "Featured" chip.
- **Fix:** the menu uses the chosen surface, with warm versions for Sunset and
  denser ones for the light theme.
- **Verified:** every Appearance option was chosen in turn and the Discover
  page compared; each one now changes it. (Auto and Labels match on a wide
  screen by design; Motion has no still-image difference.) A test fails if an
  appearance choice sets only values that nothing reads.

## 104. Accent colours were pale on the light theme (fixed)

- **Where:** `web/src/theme/themes.ts`, `useTheme.ts`,
  `AppearanceSettings.tsx`.
- **What happened:** the five accents are pastels made for dark themes. On the
  light theme they coloured text and links on white. In the picker, "Theme"
  showed whichever accent was in use, and the tick was white on pale.
- **Fix:** each accent has a deeper version for the light theme, the picker
  previews the real colours and the tick is visible.
- **Verified:** viewed with Amber and Rose; tests check every accent's contrast
  with its text in every theme.

## 105. Opening the Android app flashed white with a purple status bar (fixed)

- **Where:** `scripts/patch_tauri_android.mjs` (generated `themes.xml`).
- **What happened:** the app never set launch colours, so a cold start showed
  Android's default: a blank white window under a purple status bar, then
  plain white, until the page drew.
- **Fix:** the launch window and both system bars use the app's dark
  background. An unknown generated theme stops the patcher before it writes.
- **Verified:** cold starts recorded frame by frame on the Android 11 emulator
  before and after, in the dark and light themes.
- **Also seen, cause not proven:** one "isn't responding" message during the
  very first boot of a new emulator while this Mac's load was above 200. The
  app's main thread was idle in the report. It did not return in the next
  three cold starts or two in-place updates.

## 106. The TV drew a stray line down the side of every section (fixed)

- **Where:** `web/src/components/TVMode.css`.
- **What happened:** after a move to another section, focus rests on the page
  itself. The TV focus ring outranked the rule that hides a ring there, so a
  thick accent line ran down the left edge, and across the top on Library.
- **Fix:** the page never takes the ring. Every control still does. Left from
  the page now goes to its own section in the menu, not the collapse button.
- **Verified:** every section and settings category viewed on the TV emulator;
  a script focused every control on each and found a ring on all of them.

## 107. The TV remote could not get past Settings > Appearance > Glass blur (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** the sections below it (Layout and navigation, Subtitles,
  Extras) start closed. Their headings were not stops for the remote, and the
  controls inside a closed section keep a place in the layout but cannot take
  focus. Down kept choosing one of those, so nothing below could be reached.
- **Fix:** a closed section's heading is a stop, Select opens it, and hidden
  controls are never chosen.
- **Verified:** real Down presses walked all ten settings categories to the
  end, and Layout and navigation opened and was used with the remote. A second
  script followed every arrow from every control on each section, category,
  title page, source list, Browse, Filters and both menu dialogs: everything
  on screen was reachable. A test fails on the old code.

## 108. A focused slider in Settings looked like any other (fixed)

- **Where:** `web/src/screens/Settings.css`.
- **What happened:** the sliders' own rule removed the focus outline with
  nothing in its place, on every platform. With a remote or the keyboard there
  was no sign the slider had focus.
- **Fix:** sliders show the ring, as do the segmented choices and checkboxes
  at full TV size.
- **Verified:** Glass blur focused and moved from 14 to 18 px and back with the
  remote; the script from 106 covers the rest.

## 109. Moving onto a number field opened the TV's number pad (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** text fields keep the keyboard closed until Select. Number
  fields (invite uses, filter years, a profile's monthly cap) ignored that, so the next
  arrow presses typed into the pad instead of moving on.
- **Fix:** a number field is held read-only until Select.
- **Verified:** the remote walks past "Maximum uses"; Select opens the pad,
  typing 4 made it 14, and Back then Down moved on. A test fails without it.

## 110. A title picked from "More like this" opened at the bottom of its page (fixed)

- **Where:** `web/src/screens/Detail.tsx`.
- **What happened:** the page is reused for the new title and kept its scroll
  position, so it opened on its own "More like this" row, with keyboard focus
  lost. This affected phones, the web and the TV.
- **Fix:** a new title starts at the top with focus on the page.
- **Verified:** on the TV and at phone size; a test fails without it.

## 111. Text that could not be read in the light theme (fixed)

- **Where:** `TierOnboarding.css`, `EmbeddedPlayer.css`,
  `GenreCatalogGrid.css`, `ServerModeGate.css`.
- **What happened:** four places stay dark in every theme but used the light
  theme's near-black text: the setup welcome, the desktop player's settings
  menu, category names over artwork, and the code hint on the sign-in page.
- **Fix:** they keep light text.
- **Verified:** each viewed after the change (the player menu and sign-in in
  the desktop window; categories with stand-in artwork, since the test catalog
  has none). A test checks all of them.

## 112. Dialogs turned grey in the light theme (fixed)

- **Where:** Filters, Import and export, Keyboard shortcuts, Erase all data,
  the trailer, hash list and Trakt dialogs, and the TV's phone remote dialog.
- **What happened:** their glass let the dark backdrop through, so they were
  mid grey, some with a white strip along the bottom.
- **Fix:** solid surfaces in the light theme, like the command palette.
- **Verified:** the first four and the phone remote viewed before and after;
  the trailer, hash list and Trakt dialogs share the rule and have a test, but
  were not opened (they need outside accounts or the internet).

## 113. The desktop player did not show which options were chosen (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx` and its stylesheet.
- **What happened:** Streaming mode, Aspect ratio and HDR output drew the
  chosen button like the others, and the last two did not tell assistive
  technology either. "Audio passthrough" was larger than its neighbours.
- **Fix:** the chosen button is highlighted and announced, and the label
  matches.
- **Verified:** a test fails without either part.

## 114. More small layout slips (fixed)

- **TV:** icon buttons were narrow upright pills (watched ticks, calendar
  arrows, search filters); the reveal and copy buttons stuck out of key fields;
  returning to History could leave the focused card off screen.
- **Phones:** Import and export's third button ran off the edge with large
  text. It now wraps.
- **Large text:** the tick on the chosen accent covered its name.
- **Light theme:** Continue Watching's shadows were cut off, leaving a grey
  strip under the row.
- **Verified:** each viewed after the change.

## 115. The TV player's clock started from where you resumed (fixed)

- **Where:** the Android TV app's own player (`TitlePlayer.java`,
  `MainActivity.java`), `web/src/lib/androidTV.ts`, `web/src/components/VideoPlayer.tsx`.
- **What happened:** after resuming a server optimized stream at 0:19 of a 5:00
  title, the player said 00:32 / 04:41 while the picture was at 0:51. Rewind could
  not go back past the place where you resumed, so there was no way back to the
  beginning.
- **Cause:** the server only converts from that place on, and the TV app wasn't told
  where in the film that is.
- **Fix:** the page now tells it, with the owner's approval. The clock shows the
  film's own time. A jump outside the converted part shows "Going to 0:01" and gets
  that part ready. If it can't, the film carries on and says so.
- **Verified:** Java and page tests. On the TV emulator with the remote: resumed at
  3:49, rewound step by step and to the very start, jumped ahead with the time bar,
  and stopped the server during a jump. The clock matched the picture every time.

## 116. On a TV the close button covered a row heading on title pages (fixed)

- **Where:** `web/src/components/TVMode.css`.
- **What happened:** the round close button stays pinned at the top left while
  a title page scrolls. With "More like this" focused, the page came to rest
  with the button over the start of that heading.
- **Fix:** in TV mode the button scrolls away with the page. The remote's Back
  key closes the page from anywhere, and Up still returns to the button.
- **Verified:** viewed on the Android TV emulator going down to "More like
  this" and back up to the button; a style check fails without it.

## 117. Buttons were in Arial in desktop Chrome and Edge (fixed)

- **Where:** `web/src/theme/theme.css`.
- **What happened:** those browsers give form controls their own font, so
  nearly every button looked different from the text around it.
- **Fix:** one base rule makes controls use the app's font.
- **Verified:** a count of every control on every screen found almost all of
  them in Arial before and none after. Viewed at 1280, 390 and 320 pixels.

## 118. Guided setup named a settings section that doesn't exist (fixed)

- **What happened:** it sent people to "Settings → Keys". It is "API keys".

## 119. Episode names were cut to a few letters on phones (fixed)

- **Where:** `web/src/components/EpisodePicker.css`.
- **Fix:** names get two lines and the series line wraps. Viewed at 390 pixels.

## 120. Guided setup let the keyboard reach the app behind it (fixed)

- **Where:** `FirstRunWizard.tsx`, `TierOnboarding.tsx`, `App.tsx`.
- **What happened:** opened over the running app, Tab went to buttons hidden
  behind it, screen readers were not told it was a dialog, and neither Escape
  nor the browser's Back button did anything.
- **Fix:** it is a proper dialog. Escape and Back go one step back, then close
  it, and focus returns to the button that opened it.
- **Verified:** walked every step with the keyboard; tests cover each part.

## 121. Tab could leave the command palette and the welcome tour (fixed)

- **Fix:** both use the shared dialog behaviour. Verified with a Tab audit of
  every dialog.

## 122. Escape with the cast picker open closed the film (fixed)

- **Where:** both desktop players and `useModalA11y.ts`.
- **What happened:** one Escape was heard by every open window at once.
- **Fix:** only the top window gets the key. Tests fail without each part.

## 123. The trailer window didn't fit a phone held sideways (fixed)

- **What happened:** it was taller than the screen, with Close out of reach.
- **Verified:** viewed at three sizes.

## 124. The title page's Download button was unstyled (fixed)

- **What happened:** it looked unlike its neighbours, and "Download" and "Mark
  watched" were left out of the phone layout. "Watch trailer" stretched across
  the page.
- **Verified:** viewed on desktop and phone sizes.

## 125. The Debrid list was unusable on phones and tablets (fixed)

- **Where:** `web/src/screens/DebridLibrary.css`.
- **What happened:** names shrank to nothing, columns overlapped and Delete was
  off the screen.
- **Fix:** two lines per torrent below 900 pixels, with a full size Delete.
- **Verified:** viewed at 1280, 820, 390 and 320 pixels.

## 126. Deleting from the Debrid account happened without asking (fixed)

- **What happened:** one tap on the bin removed the torrent from the real
  account, with no way back.
- **Fix:** it asks first and names the torrent.
- **Verified:** viewed; a test checks that nothing is deleted before agreeing.

## 127. Importing a hash list said "1 failed" and nothing more (fixed)

- **Fix:** failed entries are listed with the reason.

## 128. The tablet side menu cut "Downloads" short (fixed)

- **Fix:** the menu is 12 pixels wider.

## 129. Settings search missed many settings (fixed)

- **Where:** `web/src/screens/settings/SettingsSearch.tsx`.
- **What happened:** Trakt, blur, cached only, quality and size limits,
  OpenSubtitles, the downloads folder, backups, erase and everything under
  Server could not be found. It also offered settings that the current app or
  account does not have.
- **Verified:** searched for each; tests cover who sees what.

## 130. The Trakt connect window was trapped inside its card (fixed)

- **What happened:** the window that shows the code opened inside the small
  settings card instead of over the page.
- **Verified:** viewed with a made-up code and account.

## 131. The Downloads page didn't show new downloads until a restart (fixed)

- **Where:** `web/src/storage/DexieStore.ts`.
- **What happened:** the page got one answer when it opened and never heard
  about later changes, so a new download and its progress did not appear.
- **Cause:** the watched query waited for the database to open first, and the
  database library then stops watching.
- **Fix:** only the read runs inside the watched query. The old test passed
  either way, so it was replaced.
- **Verified:** a download added from a title page appears and counts up to
  Completed, for a film and for a three episode season. The new test fails
  without the fix.

## 132. The download panel hid its own result (fixed)

- **What happened:** "Added to Downloads." was inside the panel that closes
  when you press the button, so nobody saw it. The panel's Close button was
  unstyled and the chosen format was not marked.
- **Verified:** viewed for films, series and optimized copies.

## 133. On the Mac app, five buttons did nothing at all (fixed)

- **Where:** Reissue invite, Deny request, Replace server data, Delete
  downloaded file, Stop a download.
- **What happened:** they asked through the browser's own confirm window. The
  Mac app's web view shows nothing for it and answers "no", so the button
  looked dead.
- **Fix:** YAWF asks in its own window (`web/src/components/useConfirm.tsx`).
- **Verified:** in a sandboxed copy of the real Mac app, Reissue did nothing
  before and asked and worked after. Deny and Replace server data were checked
  in the browser (Cancel kept both saved titles, Replace left only the one in
  the file, and importing the first export brought both back); the two
  download questions with a stand-in for the desktop app. A test stops the
  browser's windows from being used again.

## 134. The Mac and Android apps said a backup was saved when it wasn't (fixed)

- **Where:** Export diagnostics, Export local backup, Export current profile,
  the safety copy made before a restore, and Export for IMDb.
- **What happened:** those apps drop file downloads without a word. The Mac app
  said "Diagnostics saved." and no file existed. The same code is used for
  backups, so someone could erase their data believing they had one.
- **Fix:** with the owner's approval, both apps now really save the file, always in
  the Downloads folder and never over another file (`save_export.rs`,
  `YawfFileSaver.kt`, SEC-021). Before Android 10 the text is offered to copy.
- **Verified:** in an isolated copy of the Mac app and in the Android app on an
  Android 11 emulator, on its own and connected to a server. Every export was in
  Downloads. On Android the backup was also picked again and restored, and the safety
  copy came first.

## 135. Drop-downs were thin and out of line on the Mac app and Safari (fixed)

- **Fix:** all drop-downs are drawn the same way (`Select.css`).
- **Verified:** viewed in the Mac app copy, Chrome and on the TV emulator.

## 136. Delete was cut off on Downloads in the smallest window (fixed)

- **What happened:** at 960 pixels, the narrowest the desktop app allows, the
  bin was outside the table. Progress text was cut short at every width.
- **Verified:** viewed at 960 and 1280 pixels.

- **Also:** a stopped or paused download still showed its last speed and time
  left, and "Repackaged" was called "remux" in the list. Both fixed, with a test
  for the first.

## 137. The side menu couldn't scroll (fixed)

- **What happened:** in the smallest desktop window Settings, the last item,
  was cut in half, and with more items it would disappear.
- **Verified:** scrolled at 960 by 640 pixels. Phone and TV menus unchanged.

## 138. Small Settings slips (fixed)

- Info buttons sat under their labels instead of beside them.
- The two backup buttons touched.
- "Off until you opt in" stayed on screen after opting in.
- "Add source" had a tick on it.
- The invite form showed two numbers without saying what they were. They are
  now labelled "Uses" and "Days valid".
- The External player hint started with a stray dash.
- The volume slider ignored the theme colour, and the avatar panel was grey in
  the light theme.
- **Verified:** each viewed after the change.

## 139. After an update, the wrong button stood out (fixed)

- **What happened:** "App files could not load" highlighted Close or Go home.
  Reload app is what fixes it.

## 140. The cast picker was hard to read in the light theme (fixed)

- **What happened:** its label and Retry button used the light theme's colours
  on a dark panel, and a failed search showed raw system error text.
- **Verified:** viewed in the Mac app copy. No real cast device was used.

## 141. Copy buttons failed in the Android app (fixed)

- **Where:** every copy button: invite links, addresses, the backup text,
  Copy stream link, the setup guide.
- **What happened:** Android's web view refuses the modern way to copy
  ("Write permission denied"), so nothing was copied. A server opened over
  plain HTTP has the same limit.
- **Fix:** when that way is refused, YAWF copies the older way
  (`web/src/lib/copyText.ts`), and still says so if both fail.
- **Verified:** on the phone emulator the backup text pasted back whole
  (10,765 characters), and the TV address and invite link both copied.

## 142. Import screen slips (fixed)

- **Where:** Settings > Privacy, importing a file.
- **What happened:** the Merge and Replace cards touched the buttons above, the
  Import button and the update banner's button used a style that doesn't exist
  so they didn't stand out, "below" pointed the wrong way, and the export
  message counted things clumsily.
- **Verified:** each viewed after the change.

## 143. On the Server page, results and errors appeared out of sight (fixed)

- **Where:** Settings > Server.
- **What happened:** every result showed at the very top of a page many screens
  long. Mistype a new password near the bottom, or tap Copy on an invite, and
  nothing seemed to happen.
- **Fix:** the message stays at the top of the screen while you scroll and has
  a close button. Success messages clear after 8 seconds; errors stay
  (`web/src/screens/settings/StickyNotice.tsx`, with tests).
- **Verified:** wrong password and new invite viewed on desktop, new invite on
  the phone emulator. The page doesn't move when the message appears.

## 144. Settings search stopped at the page, not the setting (fixed)

- **What happened:** picking "Household accounts and invites" opened the top of
  the Server page and left you to find it. If you were already on that page,
  nothing happened.
- **Fix:** a result now scrolls to its setting, opens the group it is folded in
  and outlines it for a moment (`web/src/lib/revealSetting.ts`). A test fails
  if a result names words that no Settings page has.
- **Verified:** clicked every result: all 48 offered to a server owner and all
  47 in Local Mode landed on their setting. Also on the phone emulator. The
  three desktop-only results were not clicked.

## 145. Parts of Settings stayed blank on Android phones (fixed)

- **Where:** Settings, worst on the long Server page.
- **What happened:** whole areas never drew, even after a minute. Every card,
  chip and button had its own blur inside one very tall blurred panel, and
  Android's web view ran out of drawing memory. Its log said so 81 times.
- **Fix:** no second blur inside the panel, where it can't be seen anyway.
- **Verified:** on the Android 11 emulator, drawing layers fell from 90 to 40
  and the warnings stopped. Scrolled seven Settings pages and every main
  screen: no warnings, nothing blank. Desktop looks the same.

## 146. Small Server page slips (fixed)

- The audit log showed internal codes ("Stream_session Debrid Create"). It now
  says "Stream started", "Invite created" and so on. A test covers every action
  the server records.
- "Server owner and admins" ran straight into its explanation.
- The new-profile and shared-credential cards had no title.
- Invites without a name were listed as "member"; now "Member invite".
- "Start on" in Appearance had a stray colon.
- **Verified:** each viewed after the change.

## 147. Optimized downloads always failed on the Mac app (fixed)

- **Where:** Download > Optimized copy, both kinds
  (`web/src-tauri/src/downloads.rs`). The app installed on this Mac, 2.3.103,
  has the same fault.
- **What happened:** the download finished, then the conversion failed with a
  page of library errors. The app copied its FFmpeg to another folder before
  running it, and the copy can't find its libraries there. "Smaller file" had
  a second fault: it asked for an encoder the Mac build doesn't include.
- **Fix:** FFmpeg runs where it is, and "Smaller file" uses Apple's encoder
  when the usual one is missing. Errors are one short line.
- **Verified:** the app's real download code with the installed app's FFmpeg,
  driven from the Downloads screen. Before: both kinds failed. After: both
  finished. A 39 MB test film became 22 MB, kept only the French sound as
  asked, and looks the same side by side. Earlier rounds used a stand-in here,
  which is why this was missed.

## 148. Downloading a title twice could delete the first copy (data loss, fixed)

- **What happened:** both copies used the same file name. The second replaced
  the first, and stopping the second deleted the file while the list still
  said the first was "Completed".
- **Fix:** a second copy gets its own name, "Title (2026) (2).mkv", also when
  two are queued at the same moment. Tested.
- **Verified:** reproduced on the real screen with real files (the folder was
  empty after Stop), then repeated after the fix: the first file stayed.
- **Limit:** it knows the files in this profile's list, not ones another
  profile or program put in the folder.

## 149. A dropped connection showed the private link and wasn't retried (fixed)

- **What happened:** the error in the Downloads list, and in exported
  diagnostics, held the provider's direct link. The queue also didn't see it
  as a network problem, so it never tried again.
- **Fix:** only the server's name is shown, and the automatic retry works.
- **Verified:** started a download with the server off and turned it on; the
  download finished by itself.

## 150. "Host from this desktop" couldn't convert films (fixed)

- **What happened:** a server hosted by the desktop app had conversion off and
  couldn't find the FFmpeg packaged with the app. Films other devices can't
  play had no picture, and there was no choice of audio track.
- **Fix:** it gets the packaged FFmpeg, and conversion is on, as in the Docker
  and Debian setups. An owner's own setting still wins.
- **Verified:** the real server with the search path a Mac app gets. An H.265
  film was black before and plays after. The desktop app's own start of the
  server is covered by a test, not run.

## 151. A film could play as sound over a black screen (fixed)

- **What happened:** when a browser can't show a film's video format it may
  still play the sound. The clock ran, the screen stayed black, and nothing
  said why.
- **Fix:** after 3 seconds YAWF switches to a converted stream if the server
  can make one. Otherwise it says "This browser can play this file's sound but
  not its picture" and offers other players.
- **Verified:** viewed both outcomes with an H.265 film; two tests.

## 152. Small Downloads and player slips (fixed)

- A failed conversion showed "0 B / 100 B".
- A finished optimized copy showed the size of the original, not its own.
- Play, Pause, Resume and Show in folder turned red under the mouse, like
  Delete.
- The help under "Playback interrupted" talked about a "capability route".
- **Also:** the download code now loads only in the desktop app, so every
  browser starts with about 5 KB less to fetch.

## 153. Casting started the film from the beginning (fixed)

- **Where:** the desktop app's cast controls, `web/src/lib/cast.ts`.
- **What happened:** the TV started at 0:00 even when the film was at 1:41 on
  the Mac. Stop went back to the Mac's old place, and nothing watched on the TV
  was saved.
- **Fix:** the TV starts where you were. Stop carries on from where the TV was.
  Progress on the TV is saved, and a film that ends there counts as watched.
- **Verified:** with the app's own casting code against a software TV. It
  started at 1:41, and Stop at 3:11 returned to 3:13.

## 154. The player said "PAUSED" while the film was on the TV (fixed)

- **Where:** `EmbeddedPlayer.tsx`, `VideoPlayer.tsx`, `CastControls.tsx`.
- **What happened:** the Mac's pause screen and its controls stayed on top of
  the cast bar, so two sets of buttons were showing.
- **Fix:** the player now says "Showing on <TV>" with one set of controls.
- **Verified:** seen before and after at four window sizes.

## 155. Closing the player left the TV playing with no way to stop it (fixed)

- **Where:** `CastControls.tsx`, `App.tsx`.
- **What happened:** the cast controls lived only inside the player. Opening
  another film could not play it on the Mac either.
- **Fix:** a small bar stays in the app while something is on the TV. Another
  film plays on the Mac as usual, or can replace the one on the TV.
- **Verified:** seen in light and dark, on wide and narrow windows.

## 156. Cast sliders misled (fixed)

- **Where:** `CastControls.tsx`, `web/src-tauri/src/cast.rs`.
- **What happened:** dragging the position once sent the TV 12 jumps. The volume
  slider showed 50 when the TV was at 20.
- **Fix:** one jump, when you let go. The volume is read from the TV.
- **Verified:** counted in the software TV's log.

## 157. Casting errors showed raw text and home addresses (fixed)

- **Where:** `cast.rs`, `cast.ts`.
- **What happened:** a TV that was off or refused the film produced a technical
  message with its address on the network.
- **Fix:** plain messages, for example that the TV did not answer.
- **Verified:** with the software TV switched off, and set to refuse.

## 158. Casting never worked while signed in to a server (fixed)

- **Where:** `VideoPlayer.tsx`, `EmbeddedPlayer.tsx`.
- **What happened:** the TV was given an address that needs you to be signed in,
  so it got "401" and showed nothing.
- **Fix:** it now gets the same expiring link that VLC and IINA use.
- **Verified:** the software TV fetched and played the film.

## 159. "Host from this desktop" failed the first time on every computer (fixed)

- **Where:** `web/src-tauri/src/server_host.rs`, `Settings.tsx`.
- **What happened:** macOS checks a new program before its first run, which took
  about 7 seconds. The app gave up after 6 and showed an error, and its window
  was frozen meanwhile.
- **Fix:** it waits up to a minute, says why the first time is slow, and stays
  usable. It still stops at once if the server fails.
- **Verified:** on a brand-new copy of the app. Running after about 8 seconds,
  then under 2 seconds the next time.

## 160. Quitting the app left the hosted server running (fixed)

- **Where:** `server_host.rs`, `server/src/shutdown.ts`.
- **What happened:** the server stayed on with nothing on screen to stop it.
  The next start said the port was in use.
- **Fix:** the server stops when the app closes, even if the app crashes.
- **Verified:** the app was force-quit and the port closed.

## 161. The hosting panel kept offering the owner setup link (fixed)

- **Where:** `server_host.rs`, `Settings.tsx`.
- **What happened:** after the owner account existed, the panel, its QR code and
  Share still gave out the one-time setup link. It also said "Running" while it
  was still starting.
- **Fix:** once there is an owner it shows the normal link to share.
- **Verified:** a whole first evening of hosting: create the owner, add keys and
  sources, play a film, stop, start again, still signed in.

## 162. A new account copied the last person's settings (privacy, fixed)

- **Where:** `loadSettingsFromStore` in `web/src/data/settings.ts`.
- **What happened:** Ada signed out of a shared tablet and Ben made his own
  account on it. Ada's name, look, playback choices and the public scrapers she
  had turned on were saved to Ben's account. Keys and passwords were not copied.
- **Fix:** a new account on a server always starts clean.
- **Verified:** the same steps before and after. Ben's account now starts empty.

## 163. A second person on one computer had no name in the menu (fixed)

- **Where:** `web/src/store/AppStore.tsx`.
- **What happened:** after switching to "Ben", the menu at the top right showed
  the first person's name and picture, or a "Y" with an empty name.
- **Fix:** it shows the name and picture given when the person was added.
- **Verified:** seen before and after.

## 164. The profile menu stayed open over the next page (fixed)

- **Where:** `web/src/components/ProfileMenu.tsx`.
- **What happened:** choosing another page in the navigation left the menu open
  on top of it, on computers and phones.
- **Fix:** it closes when you press anything outside it.
- **Verified:** at 1280 and 390 wide.

## 165. Two release checks failed for reasons of their own (fixed)

- **Where:** `scripts/android_public_ota_runtime_check.py`,
  `scripts/android_tv_runtime_check.test.mjs`.
- **What happened:** the first could not find its own tests under Python 3.15.
  The second changed the wrong line once the TV app had gained an earlier
  use of the same key, so it proved nothing.
- **Fix:** both now look in the right place.
- **Verified:** 39 of 39 pass. The app itself was not affected.

## 166. An update could restart the app in the middle of a film (fixed)

- **Where:** `web/src/components/UpdateBanner.tsx`, `web/src/lib/updater.ts`.
- **What happened:** with "Install signed desktop updates automatically" on, a
  new version downloaded and restarted the app while a film was playing. It
  would also have cut off casting, downloads and anyone watching on this
  computer's server.
- **Fix:** an automatic update waits until nothing is playing, casting,
  downloading or being hosted. It asks again after the download, in case a film
  was started meanwhile. "Install now" skips the wait.
- **Verified:** before, the film ended at 13 seconds and the app restarted.
  After, it kept playing, and the update went in once the player was closed.
  The update itself was a stand-in, not a real download.

## 167. The update notice was hard to read (fixed)

- **Where:** `UpdateBanner.css`, `UpdateBanner.tsx`, `Settings.tsx`.
- **What happened:** its title was cut off, the text was squeezed, posters
  showed through it, and in a narrow window it covered the menu. A required
  update talked about a "native compatibility floor". In Settings, the update
  switches came after the credits.
- **Fix:** a solid notice above the menu, in plain words. The switches come
  first.
- **Verified:** seen at five window sizes, and in every state.

## 168. "Open in external player" ignored the player you chose (fixed)

- **Where:** `EmbeddedPlayer.tsx`, `VideoPlayer.tsx`.
- **What happened:** with VLC chosen in Settings, the button shown when a film
  won't play opened whichever player came first. With the built-in player off,
  the screen said "Opening in the bundled player" above "Opened in VLC". With no
  player installed it showed "No such file or directory (os error 2)".
- **Fix:** it opens the one you chose, says so, offers to open it again, and
  says what to install if there is none.
- **Verified:** seen before and after. The other player was a stand-in.

## 169. Numbers in the desktop player vanished on a bright picture (fixed)

- **Where:** `EmbeddedPlayer.css`, `VideoPlayer.css`.
- **What happened:** the time left was white on white. The message shown when a
  film won't start had nothing dark behind it, and error text was a dark red in
  the light theme.
- **Fix:** the numbers have a dark edge, the message has a dark background, and
  the red is lighter.
- **Verified:** seen before and after.

## 170. A child saw the adult's films after switching viewer (fixed)

- **Where:** `web/src/App.tsx`.
- **What happened:** in Server Mode, switching from an adult to a child viewer
  left the adult's rows on screen, R-rated films included, until the page was
  reloaded.
- **Fix:** every screen starts afresh when the viewer changes.
- **Verified:** seen before and after. The child now sees only their two
  allowed films, and the adult's come back when they switch back.

## 171. Closing a film could block the next one (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`,
  `web/src/lib/serverHlsRelease.ts`, `server/src/app.ts`,
  `server/src/transcodeSession.ts`.
- **What happened:** when a server converts films for the browser, closing one
  didn't stop its conversion. It ran on for two minutes. The server does two at
  once by default, so opening films one after another left the next on
  "Starting playback…" with "The transcoder is busy".
- **Fix:** closing the player, or moving to another film, stops the conversion.
  The same film can be reopened straight away.
- **Verified:** before, a third film didn't start in 40 seconds. After, eight
  films in a row all started and none was refused.
  On the real Android TV app, closing a film ended its conversion too.

## 172. Children were offered screens that only turned them away (fixed)

- **Where:** `NavRail.tsx`, `CommandPalette.tsx`, `App.tsx`, `Settings.tsx`,
  `Detail.tsx`.
- **What happened:** a child viewer saw Search, Calendar, the search bar, API
  keys, Providers and Sources, all of which the server refuses. A title above
  their age limit blamed a missing TMDB key.
- **Fix:** those are hidden for children, and the title page says why it
  can't be opened.
- **Verified:** seen before and after.

## 173. The monthly data warning never appeared (fixed)

- **Where:** `BandwidthWarningBanner.tsx` and `.css`,
  `HostAvailabilityBanner.tsx`.
- **What happened:** the warning was only for "members", but a cap can only be
  set on viewers who aren't. Once shown, it was dark text on dark brown in the
  light themes. So was "Server connection lost", which also said "Failed to
  fetch".
- **Fix:** whoever is near the cap sees it. Both notices are now light text
  on a dark strip, in plain words.
- **Verified:** seen before and after. The cap only warns; films still play.

## 174. Mistyping your password signed you out (fixed)

- **Where:** `server/src/app.ts`.
- **What happened:** a wrong current password, when changing it or turning off
  two-factor, sent you to the sign-in screen.
- **Fix:** it says the password is wrong and leaves you signed in.
- **Verified:** seen before and after.

## 175. "Sign out all devices" acted at once (fixed)

- **Where:** `web/src/screens/Settings.tsx`.
- **What happened:** one press signed out every phone, TV and browser, this one
  included.
- **Fix:** it asks first.
- **Verified:** on desktop, phone and landscape.

## 176. A failed subtitle translation looked like it had worked (fixed)

- **Where:** `SubtitleTranslator.ts`, `useSubtitleTracks.ts`,
  `CaptionsMenu.tsx`, `server/src/subtitles-runtime.js`.
- **What happened:** when the AI didn't answer, the English text was added as
  "French (AI)". Without an AI key the button did nothing. It also offered to
  translate English into English, and a translation back into its own source.
- **Fix:** it says what went wrong and adds nothing.
- **Verified:** seen before and after, with a stand-in AI.

## 177. The subtitles menu was hard to use on a small screen (fixed)

- **Where:** `VideoPlayer.css`, `CaptionsMenu.tsx`.
- **What happened:** on phones the results ran past the panel's edge. In
  landscape, results and error messages landed out of sight, and Close scrolled
  away. On computers the control bar's shadow dimmed the last rows.
- **Fix:** rows fit, new results and errors come into view, Close stays, and
  the menu sits above the control bar.
- **Verified:** seen before and after, and at five sizes after.

## 178. AI errors showed raw code (fixed)

- **Where:** `web/src/services/ai/`, `server/src/ai-runtime.js`.
- **What happened:** a refused key or a busy provider showed JSON, or "Internal
  server error." The same went for other server faults.
- **Fix:** a sentence that says what happened and who can fix it.
- **Verified:** seen before and after, signed in and in Local Mode.

## 179. "Open settings" opened the wrong page (fixed)

- **Where:** `web/src/lib/settingsNavigation.ts` and the screens that use it.
- **What happened:** buttons in the Assistant, Search, Debrid and Downloads
  screens and the tour went to Settings but not to the setting they named.
- **Fix:** they open the right section.
- **Verified:** each one pressed.

## 180. Managing viewers couldn't be scrolled on a phone (fixed)

- **Where:** `ProfilePicker.tsx` and `.css`.
- **What happened:** with a few viewers, the lower ones and their buttons were
  out of reach.
- **Fix:** the list scrolls, and buttons are big enough to tap.
- **Verified:** on phone and landscape.

## 181. Offline mode gave confusing messages (fixed)

- **Where:** `networkPolicy.ts`, `Search.tsx`, `StreamPicker.tsx`,
  `Settings.tsx`.
- **What happened:** Search said "Blocked metadata request in offline mode
  (TMDB)" and "No results". Title pages blamed the sources. In Server Mode the
  privacy choices promised things they don't do.
- **Fix:** each says that Offline is on and where to change it. The choices say
  what they do.
- **Verified:** in both modes, on desktop and phone.

## 182. The Direct P2P question was half off the screen (fixed)

- **Where:** `StreamPicker.tsx`, `useConfirm.tsx`.
- **What happened:** the warning about your IP address opened partly out of
  view and didn't take the keyboard. Escape closed the whole title.
- **Fix:** it is now a normal question in the middle of the screen.
- **Verified:** on desktop and phone. No peer-to-peer download was started.

## 183. Rating a film was fiddly (fixed)

- **Where:** `RatingControl.tsx` and `.css`, Settings.
- **What happened:** the 0-100 slider was tiny, the score faint, and Clear moved
  the stars as you reached for them. Server Mode offered a rating scale although
  nothing can be rated there.
- **Fix:** a wider slider, a clear score, Clear after the stars, and no scale in
  Server Mode.
- **Verified:** in all three scales, on desktop and phone.

## 184. Server settings hid older invites (fixed)

- **Where:** `ServerStatusPanels.tsx`, `Settings.tsx`.
- **What happened:** only the newest six invites were listed, so older ones
  couldn't be cancelled. The page was also about 12,000 pixels tall.
- **Fix:** every invite is listed. Long lists show a few rows and a "Show all"
  button, which makes the page about a third shorter.
- **Verified:** on desktop, phone and landscape.

## 185. Two-factor setup had no code to scan (fixed)

- **Where:** `ServerStatusPanels.tsx`.
- **What happened:** you had to type a 32-letter key into your phone.
- **Fix:** a QR code, with the key below it.
- **Verified:** set up, signed in with a code, and turned off again.

## 186. Being signed out from another device went unexplained (fixed)

- **Where:** `ServerModeGate.tsx`.
- **What happened:** the sign-in screen just appeared.
- **Fix:** it says you were signed out on this device.
- **Verified:** seen before and after.

## 187. The app update notice was full of jargon (fixed)

- **Where:** `BrowserUpdateBanner.tsx`.
- **Fix:** it says an update is ready, that you stay signed in, and that nothing
  saved is lost.
- **Verified:** a real new build was offered and installed while signed in.

## 188. Smaller faults found on the same round (fixed)

- The iPhone install card showed the wrong picture for Share.
- The command palette offered Calendar in Simple mode.
- The default volume slider stopped short of its end at 100%.
- The "Curating" spinner couldn't be seen in the light theme.
- "1 titles matched", and the same failed source named twice.
- IMDb and other scores were too dark, and cast without a photo got a robot.
- The Server Mode guide got the Assistant, ratings and data cap wrong.

## 189. A film paused for a few minutes on the TV couldn't carry on (fixed)

- **Where:** `web/src/lib/androidTvHlsLease.ts` (new),
  `web/src/components/VideoPlayer.tsx`.
- **What happened:** the Android TV app reads a converted film by itself. Once
  it had the whole list of parts it went quiet while paused, so the server
  threw the conversion away after two minutes. The next part then came back as
  "not found".
- **Fix:** the TV already reports its position every second, paused or not. The
  page now uses that to tell the server the film is still wanted.
- **Verified:** with a stand-in for the TV app, 170 seconds paused gave a 404
  before and the film after. On the real TV app in an emulator, a film paused
  for 210 seconds carried on from the same picture and played well past what
  it had stored.

## 190. The phone remote forgot the TV after one dropped connection (fixed)

- **Where:** `web/src/components/PhoneRemote.tsx`.
- **What happened:** a moment without Wi-Fi, or the phone waking up, showed
  "Failed to fetch" and unpaired the phone, so you needed a new code. If the TV
  had dropped the phone, it said "Remote session not found." with the used
  code still filled in. The buttons could also be pressed with nothing playing.
- **Fix:** it says "Reconnecting to the TV…" and keeps trying. Only the server
  can end the pairing, and then it asks for the new code. Buttons wait until
  something is playing.
- **Verified:** seen before and after, with the connection cut while a film
  played. Pause still worked after it came back.

## 191. The backup and recovery commands missed the database on Debian and Ubuntu (fixed)

- **Where:** `server/src/recovery.ts`, `docs/recovery.md`.
- **What happened:** the documented commands looked for the database in the
  folder you happened to be in. A server installed from the Debian package
  keeps it in `/var/lib/debridstreamer`, so backing up or resetting the owner
  said the database didn't exist. Restoring was worse: it made a new database
  in the wrong folder and reported success.
- **Fix:** with nothing else set, the commands use the package's database when
  it's there. The restore message names the file it wrote.
- **Verified:** the failure was reproduced first. On a copy of a test server,
  backup, restore and owner reset then worked, including the refusals while the
  server runs. Finding the package's folder is covered by a test only, because
  this Mac has no Debian install.

## 192. Website headlines ran their words together (fixed)

- **Where:** `website-app/src/components/SectionHeading.tsx` and nine page files.
- **What happened:** "Everything a streamer should be." showed as
  "Everythingastreamer shouldbe." The space sat inside each animated word,
  where browsers drop it.
- **Fix:** the space is now between the words.
- **Verified:** all eight pages looked at again on a desktop, a phone and a
  small phone.

## 193. Website titles broke in the middle of a word (fixed)

- **Where:** `website-app/src/components/CascadeChars.tsx` (new, replaces six
  copies), `website-app/src/pages/brand/BrandHero.tsx`.
- **What happened:** "Profiles for the" could split into "th" and "e", because
  every letter was its own box.
- **Fix:** letters are grouped by word.
- **Verified:** seen before and after at the same sizes.

## 194. "Make it yours." showed only "Make it" (fixed)

- **Where:** `website-app/src/pages/brand/brand.css`.
- **What happened:** the last word on the Brand page was see-through.
- **Verified:** the word shows in colour on a desktop and both phone sizes.

## 195. Every poster on the website's Household page was missing (fixed)

- **Where:** `website-app/src/pages/household/data.ts`.
- **What happened:** the pictures were asked for from the main domain instead
  of the folder the site lives in. All 18 failed.
- **Verified:** no page has a broken picture now.

## 196. The website's first screen was hard to read (fixed)

- **Where:** `website-app/src/components/RingGate.tsx`,
  `website-app/src/pages/home/Hero.tsx`.
- **What happened:** bright rings crossed the words. With Reduce Motion on, or
  no 3D support, the still picture had a hard edge down the left side and
  shone through the text.
- **Fix:** the rings are dimmed behind the words. The still picture fills the
  screen and is fainter.
- **Not changed:** that still picture carries a small "AI生成" (AI-generated)
  mark in its corner, and so does at least one Household poster. The mark was
  left in place.
- **Verified:** looked at with the 3D scene running and with Reduce Motion on.

## 197. The website forgot the Android phone app (fixed)

- **Where:** `website-app/src/pages/home`, `pages/devices`,
  `pages/download/StreamPicker.tsx`.
- **What happened:** the home and Devices pages offered phones only the web
  app, which needs a server. An Android phone opening Download was pointed at
  the web app too, although the real app is published.
- **Fix:** the Android app is listed, and Android phones are pointed to it.
- **Verified:** seen on both pages, and Download checked as an Android phone.

## 198. The website promised nine features and listed eight (fixed)

- **Where:** `website-app/src/pages/home/FeaturesBento.tsx`,
  `website-app/src/pages/features/Hero.tsx`.
- **What happened:** both pages said "nine", and the home page had an empty gap
  in the grid.
- **Fix:** they say "eight", and the Profiles card fills the gap.

## 199. The website's Brand page slid sideways on small phones (fixed)

- **Where:** `website-app/src/pages/brand/ThemePlayground.tsx`,
  `website-app/src/pages/brand/TokenTables.tsx`, `website-app/src/index.css`.
- **What happened:** at 320 wide the page was 55 px too wide. The header icons,
  footer links, theme dots, copy buttons and picture dots were also hard to tap.
- **Fix:** the page fits, and those controls take a finger-sized tap.
- **Not changed:** the demos on the Features and Household pages still have
  small buttons.
- **Verified:** no page is too wide at 1440, 390 or 320. The larger tap areas
  were not tapped one by one.

## 200. The Brand page never showed its colours (fixed)

- **Where:** `website-app/src/pages/brand/TokenTables.tsx`, `Swatch`.
- **What happened:** the colour table showed a thin bracket where each colour
  square should be, at every size.
- **Cause:** the square was an inline element, so its width and height were
  ignored.
- **Fix:** the squares and gradient bars are block elements now.
- **Verified:** all 15 rows measured and looked at, at 1440, 390 and 320 wide.

## 201. The website's menu button hung off the header on very small phones (fixed)

- **Where:** `website-app/src/components/Navbar.tsx`,
  `website-app/src/pages/brand/TokenTables.tsx`.
- **What happened:** at 320 wide the menu button stuck out of the header and was
  cut by the screen edge. The colour rows on the Brand page also stuck out past
  the right margin.
- **Fix:** the header uses less padding under 360 px. On phones the colour rows
  put the name above its description.
- **Verified:** at 320 the menu button ends 13 px inside the header, the menu
  opens and closes, and every colour row ends at the margin.

## 202. Poster names on the website didn't match the pictures (fixed)

- **Where:** `website-app/src/pages/household/data.ts`,
  `website-app/src/pages/features/data.ts` and the demos that name a poster.
- **What happened:** the poster reading "Biolumen" was called "Orbital", "Ember
  Road" was called "Sundown Parade", and others were swapped the same way. The
  Features page had its own, different set of wrong names.
- **Fix:** both pages take the names from one list,
  `website-app/src/lib/posterTitles.ts`. Descriptions and age ratings were
  rewritten to suit the pictures.
- **Verified:** all eight names read against the pictures at three sizes.

## 203. The request demo fell apart after Approve (fixed)

- **Where:** `website-app/src/pages/household/RequestFlow.tsx`.
- **What happened:** after Approve or Decline, the request card dropped out of
  its panel and covered the text below for a moment. The poster still said "not
  in library" beside "Now available". At 320 wide the inbox was 6 px too wide.
- **Cause:** the empty message was put in while the card was still leaving, and
  pushed it down.
- **Fix:** the card leaves before the message appears, the label changes to "in
  library", and the inbox fits.
- **Verified:** Approve, Decline and Reset pressed at two sizes. The card stayed
  inside its panel in every frame.

## 204. The Ubuntu installer accepted a Node version the server can't use (fixed)

- **Where:** `deploy/ubuntu/install.sh`.
- **What happened:** the installer let Node 22 through. The server needs Node 24,
  so the install finished and the server then failed to run.
- **Fix:** the installer stops with a clear message below Node 24.
- **Verified:** a new test in `scripts/ubuntu_install.test.mjs` fails on the old
  installer. A fresh install on a real Ubuntu 24.04 machine (offline test copy)
  works.

## 205. Running the Ubuntu installer again left the old server running (fixed)

- **Where:** `deploy/ubuntu/install.sh`.
- **What happened:** updating by running the installer again copied the new files
  but never restarted the server. The old version kept running until the next
  reboot.
- **Cause:** `systemctl enable --now` does nothing to a server that is already
  running.
- **Fix:** the installer enables the service, then restarts it.
- **Verified:** seen on the real Ubuntu test machine before the fix. After it,
  the new version answers straight away and the data is still there. A test
  covers it.

## 206. Install guides pointed at an old version (fixed)

- **Where:** `deploy/ubuntu/README.md`, `docs/DOCKER.md`.
- **What happened:** the download command and the pinned Docker example both
  named 2.3.8. The Ubuntu guide also didn't say that a secret key is created.
- **Fix:** both name 2.3.115, the current public release, and the Ubuntu guide
  mentions the key.
- **Verified:** the Ubuntu steps were typed as written on the test machine, using
  the public 2.3.115 package.

## 207. Choosing another port broke the Docker setup (fixed)

- **Where:** `deploy/compose/docker-compose.yml`,
  `deploy/compose/docker-compose.ghcr.yml`.
- **What happened:** with `PORT=8080` the server never answered.
- **Cause:** the same setting changed both the outside port and the port inside
  the container, but the two files only connect to 43110 inside.
- **Fix:** the inside port is always 43110. `PORT` only changes the outside one.
- **Verified:** with real Docker, the old file fails on 8080 and the new one
  answers. A new test in `scripts/compose_port.test.mjs` covers both files.

## 208. Recovery commands failed for people using the ready-made image (fixed)

- **Where:** `docs/recovery.md`.
- **What happened:** every recovery command stopped with "no configuration file
  provided".
- **Cause:** that setup uses `docker-compose.ghcr.yml`, which Docker doesn't
  look for on its own.
- **Fix:** the guide now says to run
  `export COMPOSE_FILE=docker-compose.ghcr.yml` first.
- **Verified:** backup, owner reset and restore all typed from the guide on the
  test machine.

## 209. Backups and restores left stray files behind (fixed)

- **Where:** `server/src/recovery.ts`.
- **What happened:** two working files (`-wal` and `-shm`) were left next to every
  new backup. A restore left two more in the data folder and two beside the file
  it restored from. Found on the Ubuntu test machine.
- **Fix:** both are removed when the command finishes, unless the first one still
  holds data or they were there before.
- **Verified:** the extended test in `server/test/recovery.test.ts` fails without
  the change. The built program's own backup and restore commands leave none
  behind on a copy of the test database. Not yet repeated on Ubuntu.

## 210. Reloading or closing the tab blocked the next film for up to two minutes (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`,
  `web/src/lib/serverHlsRelease.ts`, `web/public/sw.js`.
- **What happened:** the server kept converting a film nobody was watching. With
  two conversions allowed at once, reloading a few times made the next film wait
  13 to 47 seconds, and a fifth start didn't work within 150 seconds.
- **Cause:** the page only told the server to stop when the player was closed. A
  request sent while the page is going away was often dropped.
- **Fix:** when the tab is reloaded or closed, the page hands the message to its
  background helper, which sends it. A page the browser is only keeping for the
  Back button is left alone.
- **Verified:** five reloads in a row each started again in 3.3 to 3.9 seconds.
  Five new tests cover the player, the message and the helper.

## 211. Restoring a hand-copied database silently lost its newest changes (fixed)

- **Where:** `server/src/recovery.ts`, `docs/recovery.md`.
- **What happened:** the command said "Verified database restored", but the newest
  changes were missing.
- **Cause:** a running server keeps its newest changes in a second file ending in
  `-wal`. Restore checked both files but copied only the main one. Backups made
  with `recovery backup` were never affected.
- **Fix:** restore stops before changing anything and says how to turn the copy
  into a complete backup.
- **Verified:** reproduced with the built program, then run again after the fix.
  Following the message's advice brings the newest change back. A new test covers
  it.

## 212. In Safari's engine a film could take over 30 seconds to start (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`, `web/src/lib/playbackStall.ts`.
- **What happened:** the film loaded, the player said it was playing, and the
  picture stood still. After 30 seconds the app noticed and started over. On a
  busy Mac this happened in 15 of 24 tries, at iPhone and iPad sizes.
- **Cause:** a fault in the engine. Its clock sometimes doesn't start, although
  everything is loaded. The streaming library has a rescue for this, but only
  when the loaded film has a gap in it.
- **Fix:** if a loaded film stands still for 2 seconds, the player seeks to the
  same spot, twice at most. The 30-second rescue stays as it was.
- **Verified:** seeking to the same spot freed every stuck film. With the fix, 24
  more starts all moved without starting over. The longest was 14 seconds, and
  there the server was still converting. Five new tests cover when it does and
  doesn't nudge. Not yet seen on a real iPhone or iPad.

## 213. The Linux app could be installed on systems it can't run on (fixed)

- **Where:** `web/src-tauri/tauri.conf.json`, the `.deb` requirements.
- **What happened:** the package accepted an older version of the mpv library and
  didn't ask for a recent enough system. On Ubuntu 22.04 it would install and then
  not open.
- **Cause:** the app is built against the newer library and Ubuntu 24.04.
- **Fix:** the package now asks for `libmpv2` and `libc6` 2.39 or newer, so the
  installer says so up front.
- **Verified:** the rebuilt package lists both, and installs and runs on Ubuntu
  24.04.

## 214. A wrong server address left the desktop app on "Opening…" forever (fixed)

- **Where:** `web/src/components/FirstRunWizard.tsx`, "Connect to a server".
- **What happened:** with a typo, or the server switched off, the button said
  "Opening…" and nothing else ever happened. Found in the real Linux app. The Mac
  app works the same way.
- **Cause:** a browser shows its own error page. The app has none, so it stayed
  where it was and never said why.
- **Fix:** after 8 seconds it says the server didn't answer, keeps the address so
  it can be corrected, and doesn't open that server at the next start.
- **Verified:** a new test, and seen in the Linux app after 8 seconds.

## 215. Typing a home server's address without "http://" never worked (fixed)

- **Where:** `web/src/components/FirstRunWizard.tsx`.
- **What happened:** `192.168.1.5:43110` was opened as `https://`, which a home
  server doesn't answer.
- **Fix:** addresses and names that only work at home, such as `192.168…`, `nas`
  or `films.local`, now get `http://`. Everything else still gets `https://`.
- **Verified:** 13 addresses in a new test, and one typed in the Linux app.

## 216. The desktop app had no way back from a server (fixed)

- **Where:** `web/src/lib/serverMode.ts`, `web/src/screens/Settings.tsx`,
  `web/src/components/ServerModeGate.tsx`.
- **What happened:** after "Connect to a server", "Use Local Mode" in Settings was
  greyed out with a wrong reason. The sign-in page offered nothing. The app then
  opened that server at every start, so you were stuck unless it was switched off.
- **Fix:** the button works in the desktop app and is on the sign-in page too. The
  app remembers the choice. In a browser on the server's address there is no local
  copy to go back to, so nothing changes there.
- **Verified:** new tests, and used in the Linux app, which then opened in Local Mode
  the next time. The step it relies on also works in the Mac's web engine.

## 217. Opening a film in another player didn't pause it here (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** in the desktop app both players ran at the same time. The
  Mac's built-in mpv player already paused.
- **Fix:** the film here pauses once the other player has opened. If none opens, it
  keeps playing.
- **Verified:** a new test for both cases.

## 218. Linux: VLC and mpv from Flathub weren't found (fixed)

- **Where:** `web/src-tauri/src/lib.rs`, `web/src/components/VideoPlayer.tsx`,
  `web/src/components/EmbeddedPlayer.tsx`.
- **What happened:** with only Flatpak players installed, the app offered none, and
  opening one said "could not be opened. Try again." without a reason.
- **Fix:** the app also looks where Flatpak puts its players. When there really is
  none, it says to install VLC, IINA or mpv.
- **Verified:** a new test for the lookup and one for the message.

## 219. Two links on the website's Brand page led nowhere (fixed)

- **Where:** `website-app/src/pages/brand/ThemePlayground.tsx`, the two film rows in
  the theme preview.
- **What happened:** they opened `/streamer/streamer/download`, which doesn't exist.
- **Cause:** the site's folder was added to the address twice.
- **Fix:** both rows link to the Download page.
- **Verified:** every link on all eight pages checked in a browser. All 23 links to
  other sites answer, and the site's web fonts load.

## 220. Gradient headlines on the website lost the bottom of "y", "g" and "p" (fixed)

- **Where:** `website-app/src/index.css`, `website-app/src/pages/brand/brand.css`.
- **What happened:** the tail of the "y" was cut off in "yours." on Brand and
  "Every screen." on Self-host. It only shows with the site's real font, which
  earlier checks couldn't load.
- **Cause:** the colour is only painted inside the line's box, and headline lines
  are shorter than their letters.
- **Fix:** the coloured letters get room below, without moving anything.
- **Verified:** looked at all the gradient headlines on all eight pages.

## 221. On a server, the desktop app showed another computer's downloads folder (fixed)

- **Where:** `web/src/screens/Settings.tsx`, `web/src/components/SettingsSearch.tsx`.
- **What happened:** Settings > Playback showed a "Downloads folder", with a Mac's
  folder on a Linux computer. A server has no downloads, so it did nothing.
- **Fix:** the setting only shows in Local Mode, where downloads exist.
- **Verified:** two new tests.

## 222. "Open Settings" in the hosting step asked for keys instead (fixed)

- **Where:** `web/src/components/FirstRunWizard.tsx`, "Host for my family".
- **What happened:** on a new computer the button said "Open Settings" but opened
  "Connect your catalog". After the keys, Settings opened at Appearance, not at the
  hosting page the text had promised.
- **Fix:** the step says that this computer's own keys come first, and the button
  says "Continue". Settings then opens at Install & setup.
- **Verified:** three tests, and looked at in the Linux app.

## 223. Another player's window was titled with a long code (fixed)

- **Where:** `web/src-tauri/src/lib.rs`.
- **What happened:** mpv showed 40 random letters as its title. They are the
  stream's private address.
- **Cause:** with no name given, mpv and VLC use the end of the address.
- **Fix:** the desktop app starts mpv and VLC with the name "YAWF Stream". On a Mac
  that covers mpv only: IINA and VLC are opened by macOS, which takes no name.
- **Verified:** a new test, and looked at in the Linux app.

## 224. Another desktop player started the film from the beginning (fixed)

- **Where:** `web/src/lib/tauri.ts`, `web/src-tauri/src/lib.rs`.
- **What happened:** at 1:24, "Open in external player" opened mpv at 0:00.
- **Fix:** with the owner's approval, the page tells the desktop app the time, and
  mpv, VLC and IINA get it when they start. Infuse and QuickTime Player on a Mac
  have no such option and still start at the beginning.
- **Verified:** in the Linux app, mpv opened at 1:55 when the film was at 1:54, and
  VLC at 2:49 when it was at 2:48. On the Mac the exact start options were tested, but
  IINA and VLC themselves weren't opened.

## 225. The Linux app installed without the parts that play films (fixed)

- **Where:** `web/src-tauri/tauri.conf.json`, the Linux package's requirements.
- **What happened:** on a new Ubuntu, films didn't start in the app's window.
- **Cause:** the package never asked for `gstreamer1.0-libav` and
  `gstreamer1.0-plugins-bad`. Ubuntu only suggests them, so they stay out.
- **Fix:** the package requires both.
- **Verified:** installed on a clean Ubuntu 24.04. Films play in the window.

## 226. On Linux the built-in player covered its own buttons (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`, `web/src/screens/Detail.tsx`.
- **What happened:** mpv's picture filled the whole window, so Close, Pause and the
  settings couldn't be seen or clicked. Without a graphics driver mpv refused to
  start at all.
- **Cause:** on Linux mpv draws in a window of its own on top of the page.
- **Fix:** Linux plays films in the app's web player, which has every button.
- **Limits:** with no server, that player can't change the language or show the
  subtitles inside an MKV. "Open in external player" can.
- **Not checked:** the Windows app draws mpv the same way. There is no Windows
  computer here, and Windows releases are on hold.
- **Verified:** new tests, and a film watched in the Linux app.

## 227. A film could open paused and wait for Play (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** after choosing French once, the film opened on a still picture
  the next time and waited for Play. It could also happen without a language choice
  when a film was slow to start.
- **Cause:** the app sometimes swaps in another stream while opening, such as the
  French one. If the first stream hadn't started yet, it counted as paused, and the
  new one copied that.
- **Fix:** a stream that hasn't started and that nobody paused passes on "play".
  Pressing Pause is still kept.
- **Verified:** seven tests that had recorded the wrong behaviour now expect
  playing, and the film opens playing in French in the Linux app.

## 228. A film's own subtitles were called "en" (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`, the subtitle menu.
- **What happened:** when the file only names a language by its code, the menu
  showed "en" instead of "English". The language menu already did this right.
- **Fix:** the subtitle menu uses the same names.
- **Verified:** a new test.

## 229. On Linux, converted films started with a grey, broken picture (fixed)

- **Where:** `web/src/lib/linuxFirstFrame.ts`, `web/src/components/VideoPlayer.tsx`.
- **What happened:** after changing the language or quality, the picture was grey
  with coloured blocks for up to six seconds. The sound was fine.
- **Cause:** a converted stream starts with one full frame, and the next frames only
  hold what changed. That first frame has to be decoded just before time zero, and
  Linux's WebKit throws it away when the film starts a little further in.
- **Fix:** on Linux the whole stream is placed a tenth of a second later, so the
  first frame is kept.
- **Verified:** new tests. In the Linux app the picture is whole after changing the
  quality, after jumps and after opening the film again, with graphics
  acceleration on and off.

## 230. On Linux, a pause during a jump was undone (fixed)

- **Where:** `web/src/lib/pauseDuringSeek.ts`, `web/src/components/VideoPlayer.tsx`.
- **What happened:** pressing the right arrow and then Space right away left a
  converted film playing. Once, on a very busy computer, the film in the app also
  kept playing behind VLC after opening it there. That most likely has the same
  cause, but that moment itself was not recorded.
- **Cause:** Linux's WebKit starts the film again by itself when the pause arrives
  while a jump is still finishing. The app also makes a tiny jump of its own when a
  film stands still, so it can happen without touching anything.
- **Fix:** on Linux the player remembers that a pause was asked for and repeats it
  until the jump is over. Pressing Play still plays.
- **Other systems:** Apple's WebKit does not do this (70 tries on this Mac). A film
  played straight from the source on Linux was fine too.
- **Verified:** six new tests and one in the player. In the Linux app the pause was
  lost in most quick tries before (right away or within a third of a second), and in
  none of 12 after the fix.

## 231. On Linux, a crash in the video decoder left a dead grey window (fixed)

- **Where:** `web/src-tauri/src/page_recovery.rs`, `web/src-tauri/src/lib.rs`,
  `web/src-tauri/Cargo.toml`.
- **What happened:** now and then, choosing another quality or language made the
  whole window go empty and grey. Only closing the app helped. Seen three times in
  about 45 tries on Ubuntu 24.04.
- **Cause:** a fault in Ubuntu 24.04's video decoder (`gstreamer1.0-libav` 1.24.1).
  It is fixed in version 1.24.10, which Ubuntu 24.04 doesn't have. It takes down
  the part of WebKit that draws the page.
- **Fix:** the app notices and loads the page again. You stay signed in and on the
  same screen, and the film is under Continue Watching. After three crashes in a
  minute it stops trying.
- **Not fixed:** the crash itself. That needs a newer decoder from Ubuntu.
- **Seen again:** once in five walks on 2026-12-24, at the start of a film. The app
  came back by itself. No crash record was kept, so the cause is assumed, not proven.
- **Verified:** a new test. In the Linux app the page was killed four times. It came
  back within seconds the first three times.

## 232. On Linux without graphics acceleration, Pause could freeze the app for good (the app now recovers)

- **Where:** the freeze is in WebKit on Linux, not in our code. The recovery is in
  `web/src-tauri/src/page_recovery.rs`.
- **What happened:** when graphics acceleration is switched off, pressing Pause could
  freeze the window for good. Seen twice in about 90 pauses.
- **Who it affects:** people who set `WEBKIT_DISABLE_DMABUF_RENDERER=1`, a common
  tip for graphics driver problems. Films also play badly then, at about one
  picture a second in our test.
- **Cause:** the part that draws the film and the part that pauses it wait for each
  other. The recorded threads show it.
- **What the app does now:** after a click or a key press it asks the page for a sign
  of life. If none comes within 15 seconds, it loads the page again, at most three
  times a minute. You stay signed in and on the same screen, and the film is under
  Continue Watching.
- **Not fixed:** the freeze itself. That is up to WebKit. Leaving that setting off
  avoids it.
- **Verified:** in the Linux app the page was frozen by hand and then clicked, twice.
  It was back after 15.3 seconds and worked. A page that only took 11 seconds was left
  alone. The real freeze did not come back in 350 more pauses, so the app has not been
  seen recovering from that one.

## 233. On Linux, "Buffering…" stayed on a film that was playing (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** after a jump, "Buffering…" stayed in the middle of the picture
  for 40 seconds or more, although the film played on.
- **Cause:** Linux's WebKit says it is waiting for data and doesn't always say when
  that is over. The app waited for that message.
- **Fix:** when the film's clock moves on for a second and new pictures are shown,
  the label goes away.
- **Verified:** three new tests, and the same jump in the Linux app. In Chromium the
  label still comes up in a real stall and goes when the film runs again.

## 234. Jumping on a TV could close the film (fixed)

- **Where:** `web/src/lib/androidTV.ts`, `web/src/components/VideoPlayer.tsx`.
- **What happened:** when the TV got another part of the film, the player closed.
- **Cause:** the part it replaced reports that it closed, and the page took that for
  the film being closed. Found while fixing 115.
- **Fix:** a message from a part that has been replaced is ignored.
- **Verified:** a new test, and jumps on the TV emulator.

## 235. OK on the TV remote opened a menu instead of pausing (fixed)

- **Where:** the Android TV app (`MainActivity.java`).
- **What happened:** right after a film started, or while the buttons were fading out,
  OK opened the settings or the subtitle list.
- **Cause:** Play can't be pressed yet at the start, and it was the first button to
  fade away. The remote then rests on the next button.
- **Fix:** the remote goes to Play when the film is ready, and the buttons go away
  together.
- **Verified:** the button in use was read after every press on the TV emulator.

## 236. Jumping to the very end of a converted film did nothing (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** End, or the end of the time bar, left the film where it was after
  a wait. On a TV, "Next" went to the end of the converted part instead.
- **Cause:** the page asked the server for a stream that starts where the film ends.
- **Fix:** it asks for the last few seconds.
- **Verified:** new tests, in Chromium and on the TV emulator.

## 237. On iPhone and iPad the page zoomed in on every text box (fixed)

- **Where:** `web/src/theme/theme.css`.
- **What happened:** tapping a search or password box enlarged the page and cut off
  its left side. It stayed that way.
- **Cause:** Safari does this when the text in a box is smaller than 16 pixels.
- **Fix:** text boxes are at least that big on those devices.
- **Verified:** a new test, and on the iPhone and iPad simulators with every box.

## 238. Many buttons had tiny text on iPhone and iPad (fixed)

- **Where:** `web/src/theme/theme.css`.
- **What happened:** buttons without a size of their own were drawn at 11 pixels.
- **Fix:** they get the app's normal small size.
- **Verified:** a new test. No 11 pixel text is left on the iPhone's main
  screens and settings pages.

## 239. The iPhone install steps didn't match iOS 27 (fixed)

- **Where:** `web/src/components/InstallPrompt.tsx`.
- **What happened:** the card named buttons that Safari now hides in a menu.
- **Fix:** the steps follow Safari's menu.
- **Verified:** compared with Safari on the iPhone simulator.

## 240. A symbol stuck out from under the rating on posters without a picture (fixed)

- **Where:** `web/src/components/MediaCard.css`.
- **Fix:** the symbol sits in the other corner.
- **Verified:** looked at on phones, tablets and the desktop.

## 241. Grey strips around the light theme in Safari (fixed)

- **Where:** `web/src/App.css`.
- **What happened:** the strips behind the clock and behind Safari's toolbar were dark
  grey, and stayed that way after a film.
- **Fix:** Safari gets the page's own colour for them.
- **Verified:** a new test, and on the iPhone and iPad simulators before, during and
  after a film.

## 242. The subtitle menu closed by itself (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** choosing a film's own subtitles closed the menu, so size and
  colour had to be set after opening it again.
- **Cause:** the app gets another stream ready for them, and the new player started
  with its menus closed.
- **Fix:** an open subtitle menu stays open for the same film.
- **Verified:** a new test, and on the iPhone simulator.

## 243. On iPhone and iPad a film stopped right after it started (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** with a saved audio language, the film played for half a second
  and stopped. A quality change that took more than a few seconds did the same.
- **Cause:** Safari only lets a film start by itself in the player you tapped. The app
  replaced that player with a new one.
- **Fix:** the same player is kept and only given the other stream.
- **Verified:** new tests. On the iPhone simulator the film plays on in French and
  through slow quality changes.

## 244. The time showed 0:00 for a moment (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** when resuming, or when the app changed the stream, the clock and
  the time bar jumped to the start and back.
- **Fix:** they show the place the film will start from.
- **Verified:** a new test, and on the iPhone, iPad and Android phone.

## 245. The search box covered the first heading on tablets (fixed)

- **Where:** `web/src/screens/Discover.css`.
- **Fix:** Discover leaves room for the search box.
- **Verified:** measured at seven sizes and looked at on the iPad simulator.

## 246. The install card covered the menu on tablets (fixed)

- **Where:** `web/src/components/InstallPrompt.css`, `WelcomeGuide.css`.
- **What happened:** it lay over the sidebar, and its close button and the tour's Skip
  were too small for a finger.
- **Fix:** the card is centred next to the sidebar. Both buttons are 44 pixels.
- **Verified:** on the iPhone and iPad simulators.

## 247. In full screen on an iPad, Safari's buttons covered the film's name (fixed)

- **Where:** `web/src/components/VideoPlayer.css`.
- **Fix:** the name starts to the right of them.
- **Verified:** on the iPad simulator.

## 248. The iPhone Home Screen app didn't fit the screen (fixed)

- **Where:** `web/src/App.css`, `web/src/components/ProfileMenu.css`.
- **What happened:** on iOS 27 an empty strip was left under the menu, the strip
  behind the clock stayed light above a film, and the profile button touched the clock.
- **Fix:** the page uses the whole height, the strip is black during a film, and the
  button sits lower.
- **Verified:** new tests, and on the iPhone simulator.

## 249. In the iPad Home Screen app the menu lay under the clock (fixed)

- **Where:** `web/src/App.css`.
- **Fix:** the sidebar and the search row start below it.
- **Verified:** a new test, and on the iPad simulator upright and sideways.

## 250. Held sideways, an iPhone's camera covered text (fixed)

- **Where:** `LibraryScreens.css`, `Search.css`, `Assistant.css`, `theme.css`.
- **What happened:** Library, Watchlist, History, Calendar, Search and the Assistant
  started under the camera. Safari also enlarged some lines and not others.
- **Fix:** those pages keep clear of it, and text keeps its size.
- **Verified:** a new test, and on the iPhone simulator.

## 251. Library, Watchlist and History showed one poster per row on phones (fixed)

- **Where:** `web/src/components/MediaGrid.css`.
- **What happened:** two were just too wide to fit next to each other, so half of the
  screen stayed empty. Search and "See all" already showed two.
- **Fix:** two per row up to 479 pixels wide.
- **Later:** Daylight room and Warm Rose use large posters, so phones in those two
  styles still showed one per row. They now show two, each filling its half.
- **Verified:** a new test, and measured at six widths and all three poster sizes.

## 252. One profile picture was an empty box on Android 11 (fixed)

- **Where:** `web/src/data/profileAvatars.ts`.
- **Cause:** that emoji is newer than Android 11.
- **Fix:** an older one takes its place. Profiles that already use it keep it.
- **Verified:** found on the Android 11 emulator. All the others are older than
  Android 11.

## 253. Messages said "1 profile(s)" (fixed)

- **Where:** `web/src/screens/Settings.tsx`, `web/src/screens/DebridLibrary.tsx`.
- **Fix:** they say "1 profile" and "2 profiles".
- **Verified:** tests, and in the Mac app copy.

## 254. The Mac app's sign-in didn't say the password was missing (fixed)

- **Where:** `web/src/components/ServerModeGate.tsx`.
- **What happened:** it said "The request could not be completed. Review the form and
  try again." Browsers point at the empty box, but the Mac app doesn't.
- **Fix:** it says "Enter your password."
- **Verified:** a new test. Found in the Mac app copy.

## 255. VLC was listed as "vlc" on Linux and Windows (fixed)

- **Where:** `web/src/screens/Settings.tsx`, `web/src-tauri/src/lib.rs`.
- **Fix:** players are shown by their own names, also after opening one.
- **Verified:** in the Linux app: the list and the message both say VLC.

## 256. On iPhone and iPad a film could open paused (fixed)

- **Where:** `web/src/lib/tapPreparedVideo.ts`, `web/src/components/player/PlayerStage.tsx`,
  `web/src/components/VideoPlayer.tsx`.
- **What happened:** when the source needed about 10 seconds to answer, the film opened
  but waited for a tap on Play. The next episode did the same.
- **Cause:** Safari only lets a film start by itself in a player that was there at a
  tap. The app made its player when the source answered.
- **Fix:** on iPhone and iPad every tap prepares a few empty players, and the film gets
  one of those.
- **Verified:** new tests. On the iPhone simulator, with real touches: with a source
  that took 14 seconds the old version stayed paused and the new one played by itself.
  The next episode also started by itself, through a 12 second wait.
- **Limit:** without any tap, about six episodes in a row can start by themselves.

## 257. A double tap while the buttons were hidden paused the film (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** a double tap on the left or right should jump 10 seconds. With the
  buttons hidden, the first tap showed them and the second one paused.
- **Fix:** the tap that shows the buttons counts as the first half.
- **Verified:** new tests, and both directions on the iPhone simulator.

## 258. A far jump gave no sign and could not be changed (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** a jump past the prepared part took 1 to 8 seconds without a sign.
  A second tap was ignored. When it failed, the reason was only written in the closed
  settings.
- **Fix:** the player says "Jumping to 4:49…", the newest jump wins, and a failure is
  shown over the film.
- **Verified:** new tests, and on the iPhone simulator.
- **Later:** a jump that was lost once on the iPhone, although the server had answered,
  is explained by issue 270.

## 259. The "Up next" card lay under the player's buttons (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** on a phone, Back, Pause and Forward covered "Play now", "Dismiss"
  and the episode's name.
- **Fix:** the three buttons make way for the card.
- **Verified:** a new test, and on the iPhone simulator.

## 260. Between two episodes the app looked as if it had stopped (fixed)

- **Where:** `web/src/screens/Detail.tsx`, `web/src/components/StreamPicker.tsx`.
- **What happened:** the list of sources stood there without a word until the next
  episode opened. Someone who left the title in that time could still get the player.
  A season pack could start the wrong episode, and a failure was not explained.
- **Fix:** a black page says "Opening S1 E2…" with a Cancel button. After Cancel, or
  after leaving, nothing starts any more. The file is checked first, and a failure is
  shown above the list.
- **Verified:** five new tests, and the wait and Cancel on the iPhone simulator.

## 261. Safari stood still for 14 seconds when a film opened (fixed)

- **Where:** `web/src/lib/safariEdges.ts`, `web/src/App.css`, `web/src/main.tsx`.
- **What happened:** on the iPhone, nothing on the page reacted for about 14 seconds. It
  hit the second and third film of a visit, and the first one when the source was slow.
- **Cause:** Safari colours the strip behind the clock like the edge of the page. Over
  a film that edge is a gradient, so Safari photographs the page, and everything waits
  for the picture. A sample of Safari's page process shows exactly that.
- **Fix:** two faint strips give Safari a plain colour to read.
- **Verified:** the last committed version stood still in 7 of 9 openings. The new one
  did in none of 6. A new test. In the Home Screen app it never happened.
- **Limit:** measured on the iOS 27 simulator. How long a real iPhone waits is unknown.

## 262. After an episode the light theme stayed framed in black in Safari (fixed)

- **Where:** `web/src/App.css`.
- **What happened:** the strips behind the clock and Safari's toolbar kept the film's
  black on the list of sources and on the title page. Issue 241 had only fixed this for
  movies.
- **Fix:** the strips of issue 261 also carry the right colour.
- **Verified:** on the iPhone simulator after closing a film and after Cancel.

## 263. Play was not in the middle on phones (fixed)

- **Where:** `web/src/components/VideoPlayer.css`.
- **What happened:** "Forward 10" is wider than "Back 10" and pushed Play to the left.
- **Fix:** both sides are equally wide.
- **Verified:** measured on the iPhone simulator.

## 264. Screen readers said every "Loading" text twice (fixed)

- **Where:** `web/src/components/Spinner.tsx`.
- **Fix:** the text is there once.
- **Verified:** the test expects one now.

## 265. "Preparing browser-compatible playback…" was hidden behind the list (fixed)

- **Where:** `web/src/screens/Detail.tsx`, `web/src/screens/Detail.css`.
- **What happened:** for an episode, the page with this text lay under the list of
  sources, so nothing seemed to happen.
- **Fix:** it uses the same black page as issue 260, above the list.
- **Verified:** seen with issue 260, where the same mistake showed on the iPhone.

## 266. "Requires Infuse; filename compatibility hint only" (fixed)

- **Where:** `web/src/lib/browserExternalPlayers.ts`.
- **Fix:** it says "Requires Infuse for iPhone or iPad", and "for Mac" on a Mac.
- **Verified:** by reading the code.

## 267. Twelve pictures on the website carried the mark "AI生成" (fixed)

- **Where:** `website-app/public/`, `website-app/artwork/`.
- **What happened:** the eight film posters, the living room, the QR code, the rings and
  the server cube had it in a corner. The QR code was not a real one.
- **Fix:** new pictures, drawn in code. The QR code is real and opens the website.
- **Verified:** every page that shows them, at three sizes. Nothing is published.

## 268. The website cut names and hid notes on phones (fixed)

- **Where:** `website-app/src/pages/self-host/HubSection.tsx`,
  `website-app/src/pages/download/TrustPanel.tsx`, `website-app/src/components/StreamRow.tsx`.
- **What happened:** "Android phone & tab…" on the download page, and "brokered in one
  pla…" even on a big screen. The notes under the signing list only came up under a
  mouse, so phones showed empty space.
- **Fix:** the texts wrap, and touch screens always show the notes.
- **Verified:** all eight pages at three widths.

## 269. Known security holes in six third-party packages (fixed)

- **Where:** `web/src-tauri/Cargo.lock`, `server/package-lock.json`,
  `website-app/package-lock.json`.
- **What happened:** `cookie`, `serde_json` and `url` (desktop app), `cross-spawn` and
  `semver` (server) and `react-router` (website) had published security reports. They
  were like this before the clean-up. Nothing showed that anyone could use them against
  YAWF Stream, but the check on GitHub refuses the desktop app until they are updated.
- **Fix:** each one moved to a nearby version without the fault. Only
  `form_urlencoded`, a part of `url`, moved with them.
- **Verified:** the package checks find nothing more in what is shipped, and the tests of
  the desktop app, the server and the website pass.
- **Left alone:** `vite`, `parse5` and `semver` as build tools. Their faults need a
  development server that is open to the network, or hostile build files.

## 270. A jump in the first seconds of a film could be lost (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **How it was found:** issues 270 to 286 come from one long session with the finished
  version, used like a new owner would, with a picture of every step.
- **What happened:** someone with a remembered audio language who jumped right after the
  start stayed where they were. The player was still preparing that language and dropped
  the jump without a word.
- **Fix:** the jump wins, and the server prepares the new place in the remembered
  language at once. If that fails, the language is still brought back.
- **Verified:** two new tests, and by hand: the film went on at 1:20 in French.

## 271. A converted film stopped for a moment after six seconds (fixed)

- **Where:** new file `web/src/lib/growingPlaylist.ts`, `web/src/components/VideoPlayer.tsx`.
- **What happened:** "Buffering…" came up six seconds after every start and every far
  jump, when the server converts the film.
- **Cause:** the server prepares the film in pieces of six seconds. The player asked for
  the second piece only when the first one had run out.
- **Fix:** while little is prepared, the player asks after one second, and again until
  the next piece is there. With enough film ahead nothing changes.
- **Verified:** measured over 40 seconds on a fast computer: one stop of 0.1 seconds
  before, none in two runs after. Five new tests.
- **Limit:** iPhones and iPads that play with Apple's own player are not changed.

## 272. Android phone browsers got the desktop player (fixed)

- **Where:** `web/src/lib/platform.ts`, `web/src/components/VideoPlayer.tsx`.
- **What happened:** in Chrome on an Android phone the player showed no time and no
  speed. A double tap opened full screen instead of jumping ten seconds.
- **Fix:** Android phones and tablets get the touch player that iPhones, iPads and the
  Android app already had. A TV box, which also calls itself Android, does not.
- **Verified:** two tests, and with a finger at four sizes from 320 to 1180 points.
  Chrome pretended to be the phone. A real Android phone was not available.

## 273. After a click with the mouse, Space, F and M did nothing (fixed)

- **Where:** new file `web/src/lib/playerKeys.ts`, `web/src/components/VideoPlayer.tsx`,
  `web/src/components/EmbeddedPlayer.tsx`.
- **What happened:** the volume slider, the seek bar, the speed list or a button kept the
  keyboard after a click. Space then pressed that button again or did nothing.
- **Fix:** after a click the keys belong to the film again. Someone who moves with Tab
  still operates the control.
- **Verified:** new tests for both players, and by hand.

## 274. The seek bar did not say where a click would land (fixed)

- **Where:** `web/src/components/player/ScrubBar.tsx`, `web/src/components/VideoPlayer.css`.
- **What happened:** the time under the mouse only came with a small picture, and
  converted films often have none.
- **Fix:** the time always shows.
- **Verified:** a new test, and by hand.

## 275. A translated subtitle lost its delay (fixed)

- **Where:** `web/src/components/player/useSubtitleTracks.ts`.
- **What happened:** after moving a subtitle by a quarter of a second, its translation
  started at zero again. Choosing the same file twice also listed it twice.
- **Fix:** the translation keeps the delay, and a file that is there already is shown.
- **Verified:** two new tests.

## 276. "Remove" on the Watchlist could not be clicked with a mouse (fixed)

- **Where:** `web/src/screens/LibraryScreens.css`.
- **What happened:** the card grows under the mouse and lay over the button.
- **Fix:** the button lies on top.
- **Verified:** a new test, and by hand.

## 277. History showed a show once per episode (fixed)

- **Where:** `web/src/data/library.ts`, `web/src/data/watchStats.ts`,
  `web/src/components/WatchStatsCard.css`.
- **What happened:** "Recently opened" had the same card several times, and "Titles"
  counted episodes. On phones the four numbers were squeezed into one row.
- **Fix:** one card per show, titles are counted once, and phones show two by two.
- **Verified:** new tests, and by hand.

## 278. Invited people could not sign out (fixed)

- **Where:** `web/src/components/ProfileMenu.tsx`, `web/src/lib/serverApi.ts`.
- **What happened:** the only "Sign out" is on a settings page that Simple mode hides,
  and everyone who is invited starts in Simple mode.
- **Fix:** the menu behind the profile picture has "Sign out". Kids profiles do not.
- **Verified:** new tests, and by hand on the desktop and the phone.

## 279. "Trending now" on the search page was never trending (fixed)

- **Where:** `web/src/screens/Search.tsx`.
- **What happened:** it showed the same 17 built-in titles, also on a server with a full
  catalogue.
- **Fix:** it shows what is trending in that catalogue. The built-in titles are left for
  an app without one.
- **Verified:** a new test, and by hand.

## 280. "calen" and Enter searched for a film called "calen" (fixed)

- **Where:** `web/src/components/CommandPalette.tsx`.
- **Fix:** in the quick search, a screen whose name matches comes first.
- **Verified:** a new test.

## 281. Your own source address was never shown again (fixed)

- **Where:** `web/src/screens/Settings.tsx`.
- **What happened:** Settings, Sources only said "Current custom URL". After choosing
  "Custom URL", typing was added to the old address.
- **Fix:** the address is shown, and the field is ready to be typed over.
- **Verified:** new tests.

## 282. Keys that the server has looked as if they were missing (fixed)

- **Where:** `web/src/screens/Settings.tsx`.
- **Fix:** an empty field on the API keys page says "Shared by the server" or "Saved for
  this profile".
- **Verified:** a new test, and by hand.

## 283. "Skip setup" lay over the list of steps (fixed)

- **Where:** `web/src/components/FirstRunWizard.css`.
- **Fix:** it sits in the corner of the card.
- **Verified:** on a brand-new server at three sizes.

## 284. "Reset" of the menu did not go back to the start (fixed)

- **Where:** `web/src/screens/settings/AppearanceSettings.tsx`.
- **What happened:** it showed the Assistant, which a new profile hides.
- **Fix:** Reset gives the menu of a new profile.
- **Verified:** a new test.

## 285. The phone remote said "Connected" after disconnecting (fixed)

- **Where:** `web/src/components/PhoneRemote.tsx`, `web/src/components/TVRemote.css`.
- **What happened:** it also kept the used code, and the Go key of the phone's keyboard
  did not pair.
- **Fix:** it says that the phone is disconnected and empties the field. Go pairs.
- **Verified:** two new tests, and by hand with a TV window.

## 286. Small things on two settings pages (fixed)

- **Where:** `web/src/screens/Settings.tsx`, `web/src/screens/Settings.css`,
  `web/src/components/SettingsSearch.css`.
- **What happened:** a lone "Language" line stood over the page Language & region, and
  the settings search had a second, square frame.
- **Fix:** both are gone.
- **Verified:** by hand.

## 287. A dead video decoder left the picture frozen for half a minute (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`, `web/src/lib/playbackStall.ts`.
- **How it was found:** on the Android 11 test phone, whose video decoder sometimes
  gives up right after a jump. Play ran for a quarter of a second and stopped. A second
  press looked like playing, with a still picture and no message, until the player
  helped itself after 30 seconds.
- **Why:** the player waited for hls.js to report the fault. hls.js notices only when it
  next loads something, and enough film was already loaded.
- **Fix:** half a second after the fault the player fetches a fresh stream, at the same
  place, and plays on without a second press.
- **Verified:** six new tests. On the phone the film went on after about two seconds.

## 288. The buttons of the broken player lay over "Retry playback" (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`, `web/src/components/VideoPlayer.css`.
- **What happened:** on phones and tablets Back, Play and Forward covered "Retry
  playback" and "Try next source". The space bar still reached the broken player.
- **Fix:** the message covers the whole player, and nothing under it can be used.
- **Verified:** a new test, and on the phone. Retry went on from the same place.

## 289. The time bar jumped to 0:00 while a stream was replaced (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **Fix:** it stays at the film's place until the new stream runs.
- **Verified:** a new test, and on the phone.

## 290. Back had to be pressed several times after a film (fixed)

- **Where:** `web/src/store/AppStore.tsx`.
- **What happened:** every fresh stream, and every next episode, added one more step
  for Back. After five episodes, four presses of Back seemed to do nothing.
- **Fix:** they share the one step of the player.
- **Verified:** two new tests, and on the phone: Close, then Back once.

## 291. On the Mac, Replay often stood still at 0:00 (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx`.
- **What happened:** after the end of a film, Replay went to the start and stayed
  paused in two of three tries.
- **Why:** the Mac's player pauses at the end of a film. "Play" could arrive before the
  jump to the start, and was then undone.
- **Fix:** the player says "play" once more when the jump has arrived.
- **Verified:** two new tests, and in the Mac app: four of four.

## 292. On the TV, the tick on the keyboard did not connect (fixed)

- **Where:** `android-tv/app/src/main/java/com/yawf/stream/tv/MainActivity.java`.
- **What happened:** after typing the server's address, the keyboard's tick only moved
  to Connect, and the keyboard stayed over the loading page.
- **Fix:** the tick connects, and the keyboard closes.
- **Verified:** a new test, and on the TV emulator with the remote.

## 293. On the TV, a title opened with the remote nowhere (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** no button was marked. The first press went to the page's Back
  button, so OK closed the title again. After signing in, the remote started on
  whatever lay where the password field had been.
- **Fix:** a title starts on Play or Resume, also when it loads slowly. After signing in
  the remote starts on the menu.
- **Verified:** five new tests, and on the TV emulator.

## 294. On the TV, the next episode was never offered (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`, `MainActivity.java`.
- **What happened:** an episode stopped on its last picture. "Autoplay next episode" is
  among the TV's settings, but did nothing there.
- **Fix:** the "Up next" card appears, with the countdown if autoplay is on. The remote
  starts on "Play now"; Back closes the card. A paired phone now shows a finished film
  as paused.
- **Verified:** six new tests, and on the TV emulator with two episodes.

## 295. On the TV, "Reload app" was wider than its button (fixed)

- **Where:** `web/src/components/TVMode.css`, Settings > Help & updates.
- **What happened:** the TV sets a minimum width for buttons. That also lets a full row
  squeeze them, so the label ran over both ends of the button. "Get a free TMDB key" and
  its neighbours sat at the top of a tall focus frame.
- **Fix:** the large buttons keep the width of their label; the links are centred. In the
  Server settings "Use Local Mode" is now the same size as "Reconnect" beside it.
- **Verified:** a style test, and on the TV emulator.

## 296. On the TV, passing an address field opened the keyboard (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`, Settings > Sources.
- **What happened:** fields should wait for OK. The TV's browser ignores that wish for
  address, e-mail and phone fields, so the remote was caught in the keyboard.
- **Fix:** these fields are locked until OK, as number fields already were.
- **Verified:** three new tests, and on the TV emulator, including typing after OK.

## 297. On the TV, three buttons did nothing (fixed)

- **Where:** `WatchlistImportDialog.tsx`, `ProfileMenu.tsx`, `Settings.tsx`.
- **What happened:** "Upload CSV", "Choose profile data" and "Add photo" ask for a file,
  and the TV app has no way to choose one.
- **Fix:** they are not shown there. Settings says to use a phone or computer instead.
- **Verified:** three new tests, and on the TV emulator.

## 298. In guided setup, the provider menus had no arrow (fixed)

- **Where:** `web/src/components/FirstRunWizard.css`.
- **What happened:** "Real-Debrid" and "Anthropic" looked like fixed text, so nothing
  showed that other services could be chosen.
- **Fix:** the arrow is back.
- **Verified:** a test that checks every menu's style, and in the pages.

## 299. On the TV, a full calendar day could not be read to its end (fixed)

- **Where:** `web/src/screens/Calendar.tsx`.
- **What happened:** a day names two releases and then "+1 more". Its full list lies below
  the month, but Down always went on to the next week and month.
- **Fix:** OK (or Enter) on a day goes to that day's list. Up returns to the calendar.
- **Verified:** a new test, and on the TV emulator.

## 300. A child viewer was offered a search that is switched off (fixed)

- **Where:** `Discover.tsx`, `History.tsx`, `Library.tsx`, `Watchlist.tsx`.
- **What happened:** on empty screens "Search catalog" jumped to Discover instead, and
  "Import list" could not have found anything.
- **Fix:** both are gone for a child viewer.
- **Verified:** four new tests, and on the TV emulator.

## 301. The profile menu could open without anything to see (fixed)

- **Where:** `ProfileMenu.css`, `UpdateBanner.css`, `BrowserUpdateBanner.css`.
- **What happened:** the app stops animations while its window is not in front. The menu
  and the two update notices start invisible and fade in, so they stayed invisible.
- **Fix:** they appear at once there.
- **Verified:** seen in the Mac app and repeated in Safari's engine; a test now checks
  every such entrance.

## 302. On the TV, the keyboard hid what its tick had done (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** after a wrong password the keyboard stayed over "Incorrect password",
  and after a search it stayed over the results.
- **Fix:** the tick closes the keyboard; the remote stays on the field. In a search field
  the key now shows a magnifier. After the password it signs in instead of moving on to
  the authenticator code, which few accounts have; whoever needs one is asked for it.
- **Verified:** a new test, and on the TV emulator: search, wrong password, right password.

## 303. On the TV, the remote started or stopped in three odd places (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** after "Sign out" the first press skipped the name and went to the
  password. If signing in took over a second, the first press went to a film in the
  middle of the page. Up from the top row reached the hidden "Skip to content" link.
- **Fix:** the first press goes to the first field, or to the menu once signed in; the
  link is left out for the remote.
- **Verified:** three new tests (each fails without its change), and on the TV emulator.

## 304. "Up next" was hard to read over a bright scene (fixed)

- **Where:** `web/src/components/VideoPlayer.css`.
- **What happened:** the card was see-through, unlike the player's other panels. Over a
  white picture its text had a contrast of about 2.5 to 1 and the countdown even less;
  4.5 to 1 is the usual minimum. The small preview above the time bar had the same flaw.
- **Fix:** both have the dark ground of the other panels.
- **Verified:** a style test, and seen in the player over the test picture.

## 305. Player buttons were pale over a bright scene (fixed)

- **Where:** `web/src/components/VideoPlayer.css`, `web/src/components/EmbeddedPlayer.css`.
- **What happened:** on phones "Details", "Close", "More" and "Fullscreen" were
  see-through, while the buttons beside them are dark. In the desktop apps every round
  button was. Over white their labels and icons had a contrast of 2 or 3 to 1. For "More"
  and "Fullscreen" the dark ground was already written down, but another rule won.
- **Fix:** every button of both players has a dark ground of its own, also while it is
  switched on or pointed at, which the first try had missed.
- **Verified:** three style tests, on the phone emulator upright and sideways, and in the
  Mac app, over the test picture's bright bars.

## 306. The phone app called itself a browser (fixed)

- **Where:** `web/src/screens/Downloads.tsx`.
- **What happened:** without a server, the Downloads page of the Android app began with
  "Browser builds can stream but cannot write debrid files to disk". Settings, Install &
  setup, spoke of "the browser or desktop app you are using".
- **Fix:** it says that films can't be saved to this device, and Settings speaks of the
  device, in words that fit a phone and a browser alike.
- **Verified:** the page's test, and on the phone emulator.

## 307. "Save changes" could undo a change that was already stored (fixed)

- **Where:** `web/src/screens/Settings.tsx`.
- **What happened:** without a server, choosing "Advanced" is stored at once, but Settings
  still offered "Save changes". Pressing it put "Simple" back. The same happened to a name
  or picture changed under Settings, Profiles, and to a style chosen with Command K.
- **Fix:** Settings takes such changes over and only counts what was edited on its pages.
- **Verified:** two new tests (each fails without the change), in the browser and on the
  phone emulator.

## 308. Pause covered part of a subtitle on Android phones (fixed)

- **Where:** `web/src/lib/captionLayout.ts`, `web/src/components/VideoPlayer.tsx`.
- **What happened:** entry 56 lifts a subtitle above the center buttons. Chrome and
  Android's web engine do not know the setting it uses (`lineAlign`) and let the subtitle
  hang lower. On a sideways phone the Pause button hid part of the line. In Chrome on a
  computer, two lines hung a little lower than meant.
- **Fix:** in those engines the position now allows for the height of the subtitle.
- **Verified:** two tests with the sizes measured on the phone, on the phone emulator, and
  in Chrome with one and two lines.

## 309. The shading behind the player's controls ended in a hard line (fixed)

- **Where:** `web/src/components/VideoPlayer.css`.
- **What happened:** over a bright scene the dark shading at the top and bottom stopped
  abruptly on the left two thirds of the picture.
- **Fix:** it fades out on every side.
- **Verified:** seen in Chrome and on the phone emulator, over the test picture.

## 310. In the light style, a checkbox that was off could hardly be seen (fixed)

- **Where:** `web/src/screens/Settings.css`.
- **What happened:** "Data Saver" and others looked like a label without a box: a white
  square on a white panel with a very faint edge.
- **Fix:** the edge has the color of small text, in every style.
- **Verified:** a style test, and seen in the light, dark and rose styles.

## 311. On an old Android web engine, rows could start in the middle after turning (fixed)

- **Where:** `web/src/components/Rail.tsx`, `ContinueWatchingRail.tsx`, and the new
  `web/src/lib/useKeepRowStart.ts`.
- **What happened:** if the app was opened sideways and a row was short enough to fit, the
  row showed its second or third title first once the phone was upright. Chrome 145 keeps
  the first title; engine version 91 of Android 11 does not.
- **Fix:** a row that showed its first title still does after the window changes size. A
  row you moved yourself stays where you left it.
- **Verified:** two new tests, and on the phone emulator: turned both ways, with a row at
  its start and with one moved to its last title.

## 312. The phone app hid the way back from a server (fixed)

- **Where:** `web/src/lib/serverMode.ts`, `web/src/screens/Settings.tsx`,
  `web/src/components/ServerModeGate.tsx`.
- **What happened:** after "Connect to a server", "Use Local Mode" in Settings was grey and
  the sign-in page offered nothing. The choice only came up when Back reached the very
  first page. After an evening in the app and "Sign out", that took 24 presses.
- **Fix:** the button works in the phone app and is on its sign-in page, as in the desktop
  app since entry 216. The apps themselves did not change.
- **Verified:** two new tests, and on the phone emulator from both places.

## 313. Held sideways, a phone cut off the buttons of the welcome tour (fixed)

- **Where:** `web/src/components/WelcomeGuide.tsx`, `WelcomeGuide.css`.
- **What happened:** the card grew with its text and could not scroll. Sideways, "Next" was
  cut in half on two of the seven steps, and on a small iPhone it was out of reach. With
  text at twice the size the last step was also wider than the phone.
- **Fix:** the card never outgrows the window. Sideways it is wider and lower, so each step
  fits. If the text is still too long, it scrolls and the buttons stay.
- **Verified:** all steps at 830 x 393, 667 x 375 and 568 x 320, with double text at
  390 x 844 and 667 x 375, and on the phone emulator.

## 314. Held sideways, "Sign out" lay under the bottom bar (fixed)

- **Where:** `web/src/components/ProfileMenu.css`.
- **What happened:** the profile menu hung below the picture and ran behind the bottom bar.
  "Sign out" could not be tapped, on a small iPhone "Switch profile" neither, and the menu
  did not scroll.
- **Fix:** sideways the menu opens beside the picture. In every phone layout it ends above
  the bar and scrolls if it has to.
- **Verified:** every button of the menu can be tapped at 830 x 393, 667 x 375, 568 x 320,
  320 x 568 and 390 x 664, and on the phone emulator.

## 315. Held sideways, the app tour ran off the lower edge (fixed)

- **Where:** `web/src/components/SpotlightTour.tsx`, `SpotlightTour.css`.
- **What happened:** the card was placed as if it were always 184 pixels high. It is taller,
  so its lower edge was cut off sideways and with large text.
- **Fix:** it is placed by its real height and never outgrows the window.
- **Verified:** a new test, and seen at the same sizes as entry 313.

## 316. On a computer, Settings > Connect to server failed with a normal server (fixed)

- **Where:** `web/src/lib/connectServer.ts`, `web/src/screens/Settings.tsx`.
- **What happened:** "That server is running, but it does not let this app connect to it
  directly." A server only trusts its own pages, so this was the answer for nearly every
  server. The same choice in the first-run guide worked. The message was also below the
  edge of the window: after pressing "Connect" nothing seemed to happen.
- **Fix:** the desktop app opens the server itself, as the first-run guide does and the
  Android app since entry 97. A server that does trust the app is used as before. Messages
  appear right under the address. The server's rules are unchanged.
- **Verified:** a new test, and in the Mac and Linux apps with a wrong and a right address.

## 317. Some fields had no name for a screen reader (fixed)

- **Where:** `web/src/screens/Settings.tsx`, `settings/ServerStatusPanels.tsx`,
  `web/src/components/HashListDialog.tsx`.
- **What happened:** the server address, the password change, new members, invites, tokens
  and profiles only showed a hint inside the field. It is gone once you type.
- **Fix:** each has a name.
- **Verified:** a check of every field and button on all screens and settings pages.

## 318. The Linux app asked you to install it with your browser (fixed)

- **Where:** `web/src/screens/Settings.tsx`, `web/src/components/FirstRunWizard.tsx`.
- **What happened:** Settings > Install & setup in the Linux app said "Install this server.
  Use your browser's install app action". The Mac app spoke of pinning a server address in
  the browser. A failed token check in the first-run guide also blamed "your browser".
- **Fix:** a desktop app says that it is installed and offers "Open Help & updates", like
  the Android app. The token message says "this device".
- **Verified:** a new test for both kinds of computer, and seen in the Mac and Linux apps.

## 319. The page, or a playing film, faded in again at every return to the window (fixed)

- **Where:** `web/src/theme/theme.css`, `web/src/App.css`, `web/src/components/HeroSpotlight.css`,
  `ProfileMenu.css`, `UpdateBanner.css`, `BrowserUpdateBanner.css`.
- **What happened:** while the window or tab was not in front, the opening effects of the
  page, a title page, the player and the tour were switched off. Coming back switched them
  on again, so they played from the start: the film or page blinked, from invisible.
  In the Linux app the player was half see-through after VLC closed.
- **Fix:** away from the window an opening effect is finished at once, not removed. The slow
  zoom of a title picture stands still and goes on from there.
- **Verified:** a new test, and measured on the start page, Search, Library, Settings, a
  title page, a playing film and the tour, for a covered window and a hidden tab.

## 320. On an old phone the film could stop for good after a jump and a pause (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** the video decoder of the Android 11 test phone often dies when a paused
  film starts again. The player fetches a fresh stream by itself, but only once a minute.
  Jumping or pausing again within that minute could end in "Playback interrupted".
- **Fix:** each press of Play may be helped once more. Without a press it stays at once a
  minute, so the player can't go in circles.
- **Verified:** a new test. On the phone, eight rounds of jump, Play, Pause and Play: the
  decoder died five times and the film went on each time. With the old rule the message
  came in the third round.

## 321. On an Android phone, closing the app soon after signing in signed you out (fixed)

- **Where:** `scripts/patch_tauri_android.mjs` (the phone app's own start screen code).
- **What happened:** Android writes a sign-in to disk up to half a minute late. Whoever
  signed in to a server and swept the app away, or updated it, before then had to sign in
  again. The TV app already took care of this.
- **How it was found:** updating the published phone app 2.3.105 to this version.
- **Fix:** the phone app writes it down when you leave the app.
- **Verified:** a new test, and on the phone: signed in and stopped five seconds later, lost
  before, kept three times out of three now.

## 322. On a TV, nothing was highlighted while the welcome tour was open, or after it (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** if the tour was open when the TV app started, the highlight sat in
  the menu behind it, or nowhere. After the tour nothing was highlighted either.
- **Fix:** the tour starts on Next. After it, the menu has the highlight.
- **Verified:** three new tests, and with the remote on a TV emulator from a cold start.

## 323. On a TV, the last page of the welcome tour ran off the screen (fixed)

- **Where:** `web/src/components/WelcomeGuide.css`.
- **What happened:** "Get started" was partly cut off. A TV shows the page at 540 lines
  high, and the smaller layout started at 480.
- **Fix:** the smaller layout starts at 560 lines.
- **Verified:** on the TV, in a low browser window and on a phone, upright and sideways.

## 324. On a TV, some pages opened with nothing highlighted (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** after Play or Resume, on an episode's streams, on "Who's watching?"
  and in the phone remote window OK did nothing, and the first arrow press could land on
  a Back button.
- **Fix:** they start on the first stream, on the profile in use, and on Close.
- **Verified:** four new tests, and with the remote: Resume, OK, and the film plays.

## 325. On a TV, Left went to the wrong place (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** Left from the page went to the button that folds the menu. Left or
  Down from the × on a Watchlist poster skipped the poster itself.
- **Fix:** Left goes to the section you are in, and from the × back to its poster.
- **Verified:** new tests, and with the remote on the TV.

## 326. The × on a Watchlist poster stuck out over its corner (fixed)

- **Where:** `web/src/screens/LibraryScreens.css`.
- **Fix:** it sits a little further in.
- **Verified:** seen on the TV, on a desktop and at phone size, light and dark.

## 327. On a TV, the folded menu cut off its own highlight (fixed)

- **Where:** `web/src/components/TVMode.css`.
- **What happened:** the folded menu is 76 pixels wide. A TV's buttons are larger than
  what fits in it, so they stood off centre and the ring lost its right side.
- **Fix:** on a TV the folded menu is as wide as its buttons need, at every text size.
- **Verified:** a new test, and seen on the TV before and after.

## 328. In the light style, some green and amber text was hard to read (fixed)

- **Where:** `web/src/components/EpisodePicker.css`, `web/src/screens/Calendar.css`,
  `web/src/screens/Settings.css`.
- **What happened:** "Mark season unwatched", the calendar's "Movie" and a red button in
  Settings used the pale colours of the dark style on white.
- **Fix:** they use the light style's own colours.
- **Verified:** a new test, and the watched texts seen in both styles.

## 329. Clearing a search field lost your place (fixed)

- **Where:** `web/src/components/GlobalSearch.tsx`, `web/src/components/SettingsSearch.tsx`.
- **What happened:** after Clear you had to click in the field again before typing. On a
  TV the highlight was gone.
- **Fix:** Clear puts you back in the field.
- **Verified:** tests for both, and in the browser.

## 330. On Linux, "Buffering…" could stay on a paused film (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** pausing within a second of Play left "Buffering…" on the picture
  until the film ran again. Found in the pictures of the pause test for entry 232.
- **Cause:** see entry 233. The label only went away once the film had run for a second.
- **Fix:** a paused film with at least a second loaded ahead is not buffering.
- **Verified:** two new tests, and 21 quick pauses in the Linux app without graphics
  acceleration: no label on the paused picture.

## 331. Two small flaws on the Settings pages (fixed)

- **Where:** `web/src/screens/Settings.css`.
- **What happened:** the highlight around a fold-out row had square corners around a
  rounded row, and the text under Export touched the button.
- **Verified:** seen on the TV.

## 332. The TV didn't say where to open the phone remote (fixed)

- **Where:** `web/src/components/TVPairingDock.tsx`, `web/src/components/TVRemote.css`.
- **What happened:** the window with the code said "Open /remote on your phone". That is
  only the end of an address.
- **Fix:** it shows the whole address, for example `192.168.1.20:43110/remote`. On the
  server's own computer, whose address is no use to a phone, it says to put /remote after
  the server's address. The window is also lower, and scrolls if the text is very large.
- **Verified:** three new tests, and seen at a TV's size with every text size.

## 333. On the Mac, the top strip of a film was hidden (fixed)

- **Where:** `web/src-tauri/src/render_player/surface_macos.rs`,
  `web/src/components/EmbeddedPlayer.css`.
- **What happened:** a grey title bar covered the top 32 points of the picture whenever
  the page had been scrolled before pressing play, and the stream list is usually below
  the fold. Without scrolling, the picture showed through the bar, with the window's name
  written over it.
- **Cause:** the film is laid out over the whole window, title bar included. Recent macOS
  versions paint the title bar over a page that has been scrolled.
- **Fix:** the title bar is clear while a film plays, so the whole picture shows. The
  player's own buttons start below the strip, because clicks there belong to the window.
  Everything goes back when the film closes.
- **Verified:** new tests, and in the Mac app: film opened from a scrolled page, closed
  and opened again, to full screen and back, and closed from full screen.

## 334. On the Mac, a paused film turned black when the window changed size (fixed)

- **Where:** `web/src-tauri/src/render_player/surface_macos.rs`.
- **What happened:** pause a film and change the size of the window, and the picture is
  black until you press play. The same after leaving full screen, for a film that was
  opened in full screen. Found while trying entry 333 in full screen.
- **Cause:** after a change of size macOS can ask for the picture twice, the second time
  with an empty canvas. The app only painted when there was a new frame, and a paused
  film has none.
- **Fix:** it paints every time it is asked. Without a new frame that is the current one.
- **Verified:** in the Mac app, before and after: single and quick repeated changes of
  size, and every aspect ratio, all while paused.

## 335. The Mac player showed the aspect ratio as "1.333333" (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx`. Windows uses the same player.
  Linux and phones use the web player, which has no such row.
- **Fix:** the row says 4:3, like the button you press.
- **Verified:** test extended, and seen in the Mac app.

## 336. On phones, the details window covered part of Details and Close (fixed)

- **Where:** `web/src/components/player/PlayerInfoPopover.css`.
- **What happened:** open a film and tap Details. The window that opens is meant to
  start below the two buttons. On the Android phone it hid their lowest 10 points.
  On an iPhone with a notch it would hide them completely. Found in the phone app.
- **Cause:** the buttons move down for the status bar, the window didn't.
- **Fix:** the window moves down with them.
- **Verified:** a new test for seven status bar heights, and seen in the phone app
  and with an iPhone's notch and an iPad's status bar in the browser.

## 337. On Android phones, the menus in a film could come out half drawn (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`, `web/src/components/VideoPlayer.css`.
- **What happened:** turn the phone sideways and back during a film, then open its
  settings. Headings, a quality button and the whole lower part could be missing until
  the menu was closed. Found on the Android 11 test phone.
- **Cause:** the pages under the film kept their drawing memory although nobody can
  see them: about 420 MB together, more than Android gives the app. Android then says
  "tile memory limits exceeded, some content may not draw" and leaves parts out.
- **Fix:** once the film has faded in, the pages under it are no longer drawn. The
  Mac app always did this for its own player. About 150 MB is left in use.
- **Known cost:** on the test phone the page needs about 0.2 seconds longer to come
  back when the film closes. It comes back complete.
- **Verified:** a new test. On the phone, the same steps three times: every menu
  complete and no warning. With the change switched off, the fault was back.

## 338. On older Android, seven windows had no height limit (fixed)

- **Where:** `PlayerInfoPopover.css`, `PlayerPauseOverlay.css` (three times),
  `Settings.css`, `TVMode.css` (twice); new `--screen-height` in `theme.css`.
- **What happened:** these windows are meant to stay as tall as the screen allows and
  scroll. On older Android, like the test phone's Android 11, they had no limit. On a
  small phone with large text the end of the film's details lay below the screen.
  Found when a layout check looked at the same rule.
- **Cause:** the limit used a newer unit (dvh) next to one of our own values. An older
  Android drops the whole rule then, including the older one written above it.
- **Fix:** one shared screen height that uses the newer unit only where it's known.
- **Verified:** a new layout check that fails on the old rules. On the Android 11 test
  phone, set to a small screen and the largest text, the details window and the erase
  window end above the bottom edge and scroll to their last line. With the old rule the
  details window ran 45 points off the screen.

## 339. On the TV, the profile menu couldn't be used with the remote (fixed)

- **Where:** `web/src/components/ProfileMenu.tsx`, `web/src/components/ProfileMenu.css`.
- **What happened:** open the profile menu on the TV's Watchlist and press Down. The
  remote went to the Import button behind the menu instead of the menu's own buttons,
  and the menu stayed open over the page. The round remove buttons of the titles also
  lay on top of the menu. On tablets they did too. Phones were fine.
- **Fix:** on the TV the remote only moves through the menu while it's open, and Back
  closes it. Elsewhere it closes when the Tab key leaves it. The open menu lies above
  the titles.
- **Verified:** two new tests. On the TV emulator the remote reaches every button, up
  and down, and Back returns to the profile button. In the browser at tablet size
  nothing lies over the menu, and Tab walks through it.

## 340. In Safari, the film's details said it was waiting for media (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** open Player details during a converted film on an iPhone or iPad.
  The Source line said "Waiting for media" although the film was playing.
- **Cause:** YAWF Stream asked for the picture size once, when the film was announced.
  Safari learns the size a moment later and says so with its own signal.
- **Fix:** YAWF Stream listens to that signal too.
- **Verified:** a new test that fails without the fix. Seen in Safari's engine on this
  Mac at iPhone and iPad size.

## 341. In Safari, the moving background of the sign-in page stood still (fixed)

- **Where:** `server/src/app.ts`, `web/public/sw.js`.
- **What happened:** the sign-in page and the first setup pages have a slowly moving
  background. On iPhone, iPad and in Safari on a Mac it never moved.
- **Cause:** Safari only plays a video if the server can send it in parts. The server
  always sent the whole file. The app's offline helper also dropped the part of the
  request that asks for a piece.
- **Fix:** the server sends its videos in parts when asked, and the offline helper
  leaves videos alone. Films always worked, they are sent in another way.
- **Verified:** new tests for both. In Safari's engine on this Mac the background moves
  and repeats. Chrome and Firefox get it in parts too, also with the offline helper.
  Not seen in the real Safari, which has the helper; its engine here runs without it.

## 342. With the server off, the installed web app looked like a brand-new one (fixed)

- **Where:** `web/public/sw.js`, `web/src/components/ServerModeGate.tsx`.
- **What happened:** open the web app while the server is off or the device is offline.
  Instead of saying so, it showed "Welcome to YAWF Stream" and asked for keys, as if
  everything were gone. With a proxy in front of the server, only the proxy's bare
  error page appeared. Nothing was lost: with the server back, all was there again.
- **Cause:** a small file tells the page that it belongs to a server. The offline
  helper kept the page but not that file.
- **Fix:** it keeps the last copy of both and uses them when the server can't be
  reached or a proxy reports an error. The page that already existed for this now
  appears: "Server unavailable" or "Device offline", with Retry. It said "Failed to
  fetch" there; now it says that the server could not be reached.
- **Verified:** new tests. In Chrome at desktop and phone size: server off, a proxy
  error and no network; each said so, and Retry brought the signed-in app back. In
  Firefox without a network. In the Android app on the Android 11 test phone.

## 343. In a small window on a computer, the film showed no time and no speed (fixed)

- **Where:** `web/src/components/VideoPlayer.css`.
- **What happened:** make the browser window narrower than 561 points and play a film
  with the mouse. The time and the speed list were missing. Phones have their own
  buttons and always showed both.
- **Fix:** both stand beside the play buttons, where there is room.
- **Verified:** in Chrome from 320 to 561 points wide, for a film, an episode and a film
  of over two hours: nothing overlaps, and the speed can be changed.

## 344. In the Linux app, the welcome pages had no moving background (fixed)

- **Where:** `web/src/components/AmbientVideo.tsx`.
- **What happened:** the first welcome pages have a moving background like the sign-in
  page (341). In the Linux app they were plain dark.
- **Cause:** the app's built-in pages have an address of their own, and Linux's video
  part can't read a video from there.
- **Fix:** when a background can't be played from its address, the app loads the file
  itself and plays that, two seconds later so that a slow computer draws the page
  first. It tries once; without it, the page stays dark as before.
- **Verified:** a new test. In the Linux app the background moves on the welcome pages.

## 345. On Android, holding a button opened a Copy and Share menu (fixed)

- **Where:** `web/src/theme/theme.css`.
- **What happened:** press a button a little too long, or while the phone is slow. Its
  label was selected and Android's "Copy, Share, Select all" menu appeared over it.
- **Fix:** the text on buttons can't be selected any more. Other text still can.
- **Verified:** a new test. On the Android 11 test phone, holding "See all" and
  "Watchlist" selects nothing, and a normal tap still opens them.

## 346. On Android 11, some colours were missing and pages showed through (fixed)

- **Where:** eight stylesheets, seen first in `web/src/screens/Browse.css`.
- **What happened:** open a "See all" list on a phone whose browser part was never
  updated. The page behind it showed through, so the years and ratings were hard to
  read. The help bubbles, the bar under "Erase all data", the header picture and the
  red outlines of the Delete buttons lost their colour the same way.
- **Cause:** ten colours were mixed with a function that this older browser does not
  know, and it then drops the whole colour.
- **Fix:** plain colours that every supported browser knows. The list page is now
  solid instead of nearly solid. The other panels look the same as before.
- **Verified:** the test phone's own browser was asked about all 2,356 style rules in
  the app; what is left has a fallback or is decoration. A new test keeps the function
  out. Looked at on the phone, and in Chrome in three themes at desktop and phone size.

## 347. On Android 11, "Erase all data" did not sign out of the server (fixed)

- **Where:** `web/src/data/factoryReset.ts`.
- **What happened:** the reset first signs out of the connected server. On the same
  older browser this step failed without a word, and the server kept the sign-in. The
  data on the phone was erased as it should be.
- **Fix:** the time limit for that step is made in a way every supported browser knows.
- **Verified:** two new tests, one without the missing function and one with a server
  that never answers. Both fail with the old code.

## 348. On a TV with an older browser part, the arrow keys failed (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** each arrow key used a function that browsers from before July 2021
  do not have, so the step to the next button failed. Found by reading the built app,
  not by seeing it on a TV.
- **Fix:** the same step without that function. The built app has no other call to a
  function that the oldest supported browser lacks.
- **Verified:** on the test phone, whose browser is that old, the arrow keys move
  through the TV pages. Not seen on a real older TV.

## 349. On phones, the help bubbles had a thick empty strip (fixed)

- **Where:** `web/src/components/InfoTip.css`.
- **What happened:** the bubble behind an "i" button had empty space above and below its
  text, as tall as the phone's status and navigation bars.
- **Fix:** the bubble no longer adds the height of those bars.
- **Verified:** on the Android 11 test phone.

## 350. In Safari and the Mac app, pressing an "i" button did nothing (fixed)

- **Where:** `web/src/components/InfoTip.tsx`.
- **What happened:** the help bubble opened when the pointer rested on the "i" or the
  Tab key reached it. Safari does not move to a button that is pressed, so a press by a
  screen reader or another helper program opened nothing. On an iPhone or iPad the
  bubble could stay open after a tap elsewhere.
- **Fix:** a press opens the bubble and moves to the button, so leaving it closes the
  bubble.
- **Verified:** a new test. In the Mac app, pressing the button through the Mac's
  accessibility interface opens the bubble. The iPhone case follows from the same
  cause and was not seen on a device.

## 351. On a TV, a page opened from the menu showed no highlight (fixed)

- **Where:** `web/src/lib/tvSpatialNavigation.ts`.
- **What happened:** choose a page in the menu with the remote. The page opened, but
  nothing on the screen was highlighted until the next key.
- **Cause:** opening a page moves the keyboard to the page as a whole, which has no ring.
- **Fix:** on a TV the highlight stays on the menu entry that was used. Right enters the
  page.
- **Verified:** a new test, and every page in the TV app with the remote only.

## 352. On a TV, a "See all" list opened with nothing highlighted (fixed)

- **Where:** the same file.
- **What happened:** open a "See all" list. No title was highlighted, and the first
  press of Down went to the Back button above the list.
- **Fix:** the list starts on its first title. Back is one press up.
- **Verified:** a new test, and in the TV app: first title, open it, Back returns to the
  same title.

## 353. The ring around "See all" was cut off (fixed)

- **Where:** `web/src/components/Rail.css` and `TVMode.css`.
- **What happened:** the highlight around "See all" missed its right side, on a TV and
  with the Tab key on a computer.
- **Fix:** the ring is drawn inside the button's edge.
- **Verified:** looked at in the TV app and in Chrome.

## 354. Settings said "Saved" although nothing was saved (fixed)

- **Where:** `web/src/screens/Settings.tsx` and `web/src/store/AppStore.tsx`.
- **What happened:** the server is away and you choose another style. The style changed
  and Settings said "Saved". After a reload the old style was back. The Save button did
  tell you when it failed, but was then greyed out, so you could not try again. And a
  later save left the lost change out, so it never arrived.
- **Cause:** the styles did not wait for the answer. After a failed save, the app
  compared the next one with the screen instead of with what the server had.
- **Fix:** the styles wait for the answer as well. A failed save says so, also on a
  phone, where the reason was hidden. "Save again" stays possible, and every later save
  includes what was lost.
- **Verified:** two new tests. In Chrome with the server really gone: the message, then
  the server back, "Save again", and the style is still there after a reload.

## 355. When a page could not load, the menu did not work either (fixed)

- **Where:** `web/src/components/ErrorBoundary.css`.
- **What happened:** open a page for the first time while the server is away. "App files
  could not load" appeared. The menu beside it looked normal, but no button in it could
  be pressed.
- **Cause:** the invisible box around the message was as large as the window.
- **Fix:** only the message itself takes clicks.
- **Verified:** a new test, and in Chrome: after the message, the other pages open.

## 356. Losing the server was reported late, or in the wrong words (fixed)

- **Where:** a new `web/src/lib/serverFetch.ts`, `HostAvailabilityBanner.tsx`,
  `Library.tsx`.
- **What happened:** "Server connection lost" could take up to a minute to appear. Until
  then, pressing "In watchlist" simply did nothing. The Watchlist said "Failed to
  fetch". The Library said reading "from this device" had failed and asked to reopen the
  app.
- **Fix:** the first thing that can't reach the server brings the message up at once.
  Every page says "The server could not be reached". The Library names the server and has
  "Try again".
- **Verified:** new tests. In Chrome at desktop and phone size and in the TV app: the
  server was stopped while the app was open, then every page and the main actions tried.

## 357. With the server away, pages gave a wrong reason and stayed broken (fixed)

- **Where:** `Browse.tsx`, `Discover.tsx`, `Calendar.tsx`, `Detail.tsx`,
  `StreamPicker.tsx`.
- **What happened:** a genre list said it needed a TMDB key. Discover offered the
  metadata settings. A film offered "Set up streaming" although that was done. Lists and
  streams had no way to try again, and none of them recovered when the server was back.
- **Fix:** each gives the real reason and "Try again". When the server answers again,
  they load by themselves, within about ten seconds.
- **Verified:** new tests, and in Chrome: Library, Calendar, Discover and a film page
  all came back without a press.

## 358. A small window that could not load took the whole app down (fixed)

- **Where:** `web/src/App.tsx`.
- **What happened:** choose "Switch profile" for the first time while the server is away.
  The whole app was replaced by "App files could not load". The keyboard help, the
  welcome tour and the quick switcher could do the same, a running film included.
- **Fix:** only that window fails, and it has a Close button. The password lock is not
  part of this: if it can't load, the app stays closed.
- **Verified:** a new test, and "Switch profile" in Chrome.

## 359. "Server connection lost" lay over the buttons you needed (fixed)

- **Where:** `web/src/App.css`, `HostAvailabilityBanner.css` and `TVMode.css`.
- **What happened:** the message lay at the top. On a phone it was seven lines tall and
  covered Back, the close button of a film, the page title and the Save button. It also
  lay over the More menu, so Settings could not be pressed. On a tablet it covered
  "Save again", the very button you need then.
- **Fix:** it sits at the bottom on every screen, above the menu bar on a phone and over
  the "Install" card. It is under every menu and window, and shorter on a phone and a
  TV. While it shows, the end of every page can be scrolled clear of it, and the TV
  remote brings a button out from under it. The warning about the monthly cap shares
  this place.
- **Verified:** a new test, and looked at on every page in Chrome at desktop and phone
  size, in Safari's engine at iPhone and iPad size, in Firefox and in the TV app.

## 360. On a TV, "Retry" left no highlight behind (fixed)

- **Where:** `web/src/components/HostAvailabilityBanner.tsx`.
- **What happened:** press Retry in "Server connection lost". When the server answered,
  the message and its button went away, and nothing was highlighted.
- **Fix:** the page gets the highlight back.
- **Verified:** a new test, and in the TV app.

## 361. The public downloads and updates answered "not found" (fixed)

- **Where:** the public download page, and every installed app that looks for updates.
- **What happened:** checked on 2026-12-24 the way a visitor would. All fourteen links to
  GitHub on the download page answered 404: the Mac, Linux, Android phone, Android TV and
  server files. So did the update file for the desktop apps and the lists the phone app
  and the server updater read.
- **Cause:** the repository had been private since December 23, and GitHub hides the
  releases of a private repository.
- **Fix, by the owner's choice:** the repository is public again since December 25. Its whole
  history was scanned for secrets first, and the commits and texts of the private days for
  private details.
- **Verified:** as a visitor, all 48 files of the four current releases, both update files of
  the desktop apps, the lists of the phone app and the server, and the Docker image.

## 362. After a short hiccup a page stayed on "Couldn't load" (fixed)

- **Where:** `web/src/components/HostAvailabilityBanner.tsx`.
- **What happened:** the connection fails for a second while you open the Library, for
  example when the Wi-Fi changes. The server is fine again at once, so no message
  appears, but the Library stayed on "Couldn't load your library" until "Try again" was
  pressed. Found in Firefox.
- **Fix:** when a request failed and the server turns out to be there, the page loads
  again by itself. At most once a minute, in case only that one request keeps failing.
- **Verified:** a new test, and in Firefox at two sizes.

## 363. A change that was not saved could be lost without you noticing (fixed)

- **Where:** `web/src/store/AppStore.tsx`, `web/src/screens/Settings.tsx`.
- **What happened:** the server is away and you choose another style further down in
  Settings, or in the quick switcher. "Could not save" and "Save again" (354) are at the
  top of Settings, out of sight. Once the server was back, its message went away and
  nothing told you that the style was still not stored. Seen in a picture of the Linux
  app.
- **Fix:** when the server is back, the app stores what it missed by itself, also when
  you have left Settings. "Save again" stays for the time in between.
- **Verified:** two new tests, and in the phone and Linux apps: change the style without
  a server, open another page, server back, reload, the style is still there.

## 364. The Mac player said "ENG · subrip" for English subtitles (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx`, the player inside the Mac app.
- **What happened:** the menu for sound said "English", the one for subtitles "ENG ·
  subrip". Every other player says "English". The summary for people who listen to the
  screen said only "Subtitles ." when the track had no title of its own, and "Audio no"
  instead of "off".
- **Fix:** subtitles are named by language, without their format, and get a number only
  when two would have the same name. The spoken summary uses the same names.
- **Verified:** a new test, and in the Mac app.

## 365. The mark for "subtitles on" pushed the icon up in the Mac player (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.css`.
- **What happened:** with subtitles on, or at another speed, the button shows a short
  text ("CC", "1.5×"). It was meant to stand beside the icon but stood below it, in
  purple on grey, which is hard to read.
- **Fix:** beside the icon, in white.
- **Verified:** in the Mac app.

## 366. Some parts of a page stayed away after the server was back (fixed)

- **Where:** `web/src/lib/useRetryWhenServerReturns.ts` and the places that use it.
- **What happened:** parts that load without a message of their own did not come back by
  themselves: "Your watching" in History, the marks for watched titles and episodes, the
  Library button of a title and "Requested by your household". Search and its trending
  titles waited for "Try again", and the red line in the Watchlist stayed although
  everything had loaded. Seen in the Mac app.
- **Fix:** all of them load again when the server is back, like the pages themselves.
- **Verified:** seven new or extended tests, and in the Mac app.

## 367. The name of a new folder was lost when it could not be saved (fixed)

- **Where:** `web/src/screens/Library.tsx`, `web/src/screens/Watchlist.tsx`.
- **What happened:** you type a name for a folder and the server does not answer. The
  field closed and the name was gone. The same when renaming.
- **Fix:** the field stays open with what you typed, so you can save it again.
- **Verified:** two tests.

## 368. In the Mac player the time bar ran through the subtitle line (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx`.
- **What happened:** you pause to read a line, the controls appear, and the time bar runs
  through the text. The other players move the line above the controls. Also, a title
  without saved choices showed 90% for "Subtitle position" while the line stood at 100%.
- **Fix:** while the controls show, the line stands above the time bar and then goes back
  to the chosen place. While Playback settings is open it stands at the chosen place, so
  the slider shows what it does. The place is now always sent to the player at the start.
  The note under "Streaming mode" now says the same as in the other players, instead of
  "switches to webview HLS after the manifest is ready".
- **Verified:** a new test, and in the Mac app: playing, paused, with the settings open.

## 369. Choosing a smaller quality in the Mac app turned the subtitles off (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx`, `web/src/lib/firstSubtitle.ts`.
- **What happened:** you watch with English subtitles, open Playback settings and choose
  360p. The film goes on at the same place, but the subtitles are off. The way back to
  Device Original lost them too. And a film started on the Mac kept only the number of
  its subtitle, which no other device can use.
- **Fix:** the choice goes along in both directions. Smaller qualities carry only the
  first subtitle of a file, without its language, so both sides know that one by the
  same name. The Mac app now remembers the language instead of the number.
- **Verified:** eight new tests, and in the Mac app: subtitles on, 360p, the line is
  still there, Device Original, still there.

## 370. On iPhone, iPad and Mac "Reload app" did not help the first time (fixed)

- **Where:** `web/src/lib/browserAppRefresh.ts`, `web/src/components/ErrorBoundary.tsx`.
- **What happened:** you open a page for the first time while the connection is gone:
  "App files could not load". The connection returns, you press "Reload app", and the same
  card is back. Safari's engine remembers that the file failed and refuses it again
  without asking the server. In the Mac app a second press worked. In Safari's engine
  three more did not.
- **Fix:** before the reload the app fetches the missed files once, past that memory.
- **Verified:** two tests, in Safari's engine (one press is enough) and in the Mac app.

## 371. In the Mac player a menu opened on its first entry, not on the active one (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx`.
- **What happened:** with the keyboard, opening Subtitles stood on "Off" although
  English was on, and Speed on 0.25×. Pressing Enter or Space right away switched the
  subtitles off or slowed the film down. The code meant to start on the active entry.
- **Fix:** it does now.
- **Verified:** a corrected test, which had expected the first entry, and in the Mac app.

## 372. The Mac player took a broken connection for the end of the film (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx`.
- **What happened:** the server disappears while a film plays at 0:18, and you jump to a
  later part. After a few seconds the player said "Playback ended" at 5:00 and offered
  Replay. The playback engine skips a part it cannot load, stands at the very end by
  itself and reports the end. The film would also count as watched, and a series would
  go on to the next episode.
- **Fix:** a place at the very end that nobody asked for and nobody watched up to is not
  taken over. The player tries a fresh stream at the place you chose, and if that fails
  it says so and offers Retry. Jumping to the end yourself still ends the film.
- **Verified:** two tests, the engine's own reports recorded with a film in both forms,
  and in the Mac app: 4:30 is kept, and Retry goes on there once the server is back.

## 373. No sign of loading while the Mac player looked for a later part (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx`.
- **What happened:** after a jump to a part that is not loaded yet the picture stood
  still, for up to ten seconds, as if the app had frozen.
- **Fix:** the loading ring appears when a jump takes longer than half a second, also
  while the film is paused.
- **Verified:** a test, and in the Mac app.

## 374. The place in a film was lost when the server was away (fixed)

- **Where:** `web/src/store/progressWriteQueue.ts`, `web/src/store/AppStore.tsx`.
- **What happened:** a film goes on for a while from what is already loaded. The place it
  reached could not be stored, was dropped, and after the server was back the film
  opened at the older place. Same in every app and browser.
- **Fix:** the newest place of each title waits and is stored when the server is back.
  Continue Watching shows it right away. Changing the profile drops it, so it never
  lands with someone else.
- **Verified:** two tests, and in the Mac app: watched on to 1:31 without the server,
  closed, and 1:31 was stored by itself after it returned.

## 375. On Linux a film converted by the server never started at some places (fixed)

- **Where:** new `web/src/lib/emptyStart.ts`, `web/src/components/VideoPlayer.tsx`.
- **What happened:** in the Linux app, with another language or a smaller quality chosen,
  jumping back to the very start showed "Synchronizing playback…" and nothing else, every
  time. The same when a film was opened again at a place right on a full second, about
  one start in twenty. After 45 seconds the app gave up and played the original file, in
  its first language instead of the chosen one. The first picture of a converted film
  lies about a tenth of a second after its start, and the browser engine of Linux waits
  for that missing tenth forever. Safari's engine lets such a small gap pass.
- **Fix:** a jump that waits just before the first picture goes on to that picture.
- **Verified:** seven tests, and in the Linux app: before the fix 9 of 9 jumps to the
  start hung and 2 of 40 starts in the middle.

## 376. Text shone through the title of the player's settings (fixed)

- **Where:** `web/src/components/VideoPlayer.css`.
- **What happened:** on the phone held sideways, rows of "Playback settings" could be seen
  faintly behind the title while scrolling.
- **Fix:** the title has a solid background, like the one of the subtitle list.
- **Verified:** a test, and in the phone app.

## 377. Subtitles went off when a film changed to the server's version (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** in the Linux app you watch with English subtitles and choose French
  sound or a smaller quality. The film goes on, but the subtitles are off. Safari can
  show the subtitles of some files by itself and uses the same code, so it must have
  had this too (not tried). Going back with "Device Original" forgot the choice as well. The original file calls the track "English", the
  server's version of the film carries the same track without its language, and nothing
  told the player that they are one and the same. Like 369, which was the Mac app's own
  player.
- **Fix:** the player passes on that the chosen subtitle is the file's first one, and
  "Device Original" keeps the choice too.
- **Verified:** seven tests, and in the Linux app: English subtitles on, French chosen,
  the line is still there, also after closing the film and opening it again.

## 378. Subtitles chosen on one device were off on another (fixed)

- **Where:** `server/src/transcode.ts`, `transcodeSession.ts`, `transcodeHls.ts`, `app.ts`;
  the name in the menu in `web/src/components/VideoPlayer.tsx`.
- **What happened:** you watch a film on the Mac with English subtitles and go on with it
  on the phone. The phone plays the server's version of the film, and the subtitles are
  off. The choice is saved as "English", but the server never said which language its one
  subtitle track is in, so the phone could not find it.
- **Fix:** the server passes on the language that the file itself gives for that track.
  The menu then says "English" as well, instead of "Embedded subtitles".
- **Limit:** the server's version carries only the file's first subtitle track. When
  another one was chosen, subtitles stay off there.
- **Verified:** eight new server tests and one player test. In the phone app and in Safari's
  engine at iPhone and iPad size: a film last watched on the Mac with English subtitles
  now shows them by itself.

## 379. "Device Original" froze or moved a film on phones and in browsers (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`, `VideoPlayer.css`.
- **What happened:** a phone, tablet or browser usually cannot play an MKV file itself, so
  the film opens in the server's version. "Device Original" in the player's settings then
  went back to that first version, which starts converting again where the film was
  opened. Far into a film you saw a still picture from its beginning with
  "Synchronizing playback…", and on a slow server "Playback interrupted" after 40
  seconds. After jumping back to before that place, the film was thrown forward to it.
  The same wait came when another quality or language broke off by itself.
- **Fix:** "Device Original" cannot be chosen for such a film, looks like it, and the text
  below says why. When a quality or language breaks off, the player offers "Retry
  playback" at once, which continues at the right place.
- **Verified:** three tests and a style check. In the phone app with a test server that
  converts at twice the film's speed: before, frozen for 40 seconds and then the error.

## 380. Choosing a language on a phone gave no sign while the server worked (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** with a slow server another language takes about ten seconds. The film
  goes on, but the "Audio tracks" panel on phones and tablets kept the old language
  marked and said nothing, as if the tap had been missed. When it failed, it did not say
  so either: both messages were in a part of the panel that phones do not show.
- **Fix:** the panel says "Getting French ready…" right below the languages, and says when
  it did not work.
- **Verified:** two tests, and in the phone app with the slow test server.

## 381. The TV did not use the languages chosen for a film (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`, the TV app's `MainActivity.java`.
- **What happened:** a film watched on the phone with English subtitles started on the TV
  without them. The TV's own player was only told the general setting, never the choice
  remembered for the film.
- **Fix:** it gets the remembered subtitles, "Off" and sound language first. When the
  wanted subtitles are not in the stream, none are shown, instead of another language.
- **Limit:** what is chosen in the TV player's own menu is not remembered, and the server's
  version of a film has one sound track there.
- **Verified:** four tests, and on the TV emulator with the remote: before, no subtitles;
  after, the lines appear by themselves and the menu has "English" ticked.

## 382. The calendar did not say how to get episodes into it (fixed)

- **Where:** `web/src/screens/Calendar.tsx`, `Calendar.css`.
- **What happened:** the calendar lists episodes only of series saved to the Watchlist or
  Library. Without one, but with film releases, it showed "0 episodes" and an empty month,
  even with a series half watched, and gave no reason. Its texts spoke of "followed"
  shows, and no button in the app is called "Follow".
- **Fix:** while no series is saved, a line above the month says "Save a TV series to your
  Watchlist or Library to see its episodes here." The other texts use the same words.
- **Verified:** a test, and in the browser with a new household: the line is there, and is
  gone once a series is saved and its episodes appear.

## 383. The desktop player showed subtitles that were switched off (fixed)

- **Found by:** the separate Windows test of 2026-12-24 (its D7). The Mac app uses the same
  player; on Linux films play in the page, where "off" was kept.
- **Where:** `web/src/components/EmbeddedPlayer.tsx`.
- **What happened:** "Subtitles off", chosen for a film or as the default in Settings, was
  sent before the player existed. The player ignored it, and nothing sent it again. The
  film's own subtitles showed, and closing the film stored them as the new choice.
- **Fix:** "off" is sent after the film is loaded and before its first picture, so no line
  flashes up, and once more when the player is ready.
- **Verified:** new tests, which fail without the change, and in the Mac app.

## 384. "Reveal in folder" did nothing when the file was gone (fixed)

- **Found by:** the Windows test.
- **Where:** `web/src/screens/Downloads.tsx`, `web/src-tauri/src/lib.rs`.
- **What happened:** a downloaded film that was moved or deleted outside the app stayed in the
  list. The button did nothing and said nothing.
- **Fix:** the app looks for the file first. The row says "Could not show the file. The file is
  no longer in that folder."
- **Verified:** a new test, and in the Mac app.

## 385. A web page could start any program as the "player" (security, fixed)

- **Found by:** the review of the Windows fixes, by reading the code.
- **Where:** `web/src-tauri/src/lib.rs`, `open_in_external_player`.
- **What happened:** the page gives the name of the player and the address of the film. On
  Linux the name was started as a program, on a Mac it was given to `open -a`, and the
  address was not checked. The pages of a server the app is connected to may use this
  command as well, so a hostile server could have started a program on the computer.
- **Fix:** only the nine players the app offers are accepted, and only a web address or an
  existing film on this computer. A Mac without any player hands on web addresses only.
- **Verified:** new tests with other program names, options and addresses. Not tried as an
  attack.

## 386. Leaving Settings threw away what was not saved (fixed)

- **Found by:** the Windows test noted it. Seen again in Chrome.
- **Where:** `web/src/screens/Settings.tsx`, `Settings.css`, `settings/unsavedSettings.ts`.
- **What happened:** "Save changes" is at the top of the page. Further down it was out of
  sight, so a key could be typed, Settings left, and the key was gone without a word.
- **Fix:** as long as something is not saved, a bar with "Discard" and "Save changes" stays
  in sight at the bottom. Leaving Settings keeps what was typed until the app is closed, and a
  dot on Settings in the menu says so. On a phone the page no longer jumps at the first
  change. After saving with the remote the highlight goes back to the setting that was
  changed.
- **Verified:** new tests, and in Chrome at six sizes, with the "server can't be reached"
  message on screen, with the Tab key, and with the remote's arrow keys only.
- **Also:** coming back to Settings opens the page with the unsaved change, not Appearance.

## 387. A failed film catalog was explained in the browser's words (fixed)

- **Found by:** the Windows test.
- **Where:** `web/src/services/metadata/TMDBService.ts`, `web/src/screens/Discover.tsx`.
- **What happened:** without internet, Discover said "Failed to fetch Showing bundled sample
  titles instead."
- **Fix:** "TMDB could not be reached. Check your internet connection. Showing bundled sample
  titles instead."
- **Verified:** new tests.

## 388. No way to ask again after a source had failed (fixed)

- **Found by:** the Windows test.
- **Where:** `web/src/components/StreamPicker.tsx`.
- **What happened:** the stream list named the source that couldn't be reached, but the only
  way to search again was to leave the title and open it once more.
- **Fix:** a "Try again" button next to that message.
- **Verified:** a new test.

## 389. A deleted download left its empty folder behind (fixed)

- **Found by:** the Windows test.
- **Where:** `web/src-tauri/src/downloads.rs`.
- **Fix:** with the last file, the folders the app made for the film or the series go too. The
  folder the person chose, and folders with anything left in them, are never removed.
- **Verified:** a new test with films, a second copy, an episode and folders of the person's
  own.

## 390. Three small flaws (fixed)

- **Found by:** the Windows test, and while looking at 386.
- F11 did nothing in a film in the desktop apps. It switches full screen now, like F.
- Until a track was chosen, a screen reader read "Audio . Subtitles ." It says "not known
  yet" now.
- In the "More" list on phones the number on Calendar was cut off.
- **Noted, not changed:** the desktop app does not remember the size of its window.

## 391. Sources on this computer or the home network were refused in the apps (fixed)

- **Found by:** the Windows test (its D1), in the real app.
- **Where:** `web/src-tauri/src/own_addresses.rs`, `web/src/lib/http.ts`.
- **What happened:** without a server, the Mac, Windows, Linux and phone apps could only open
  addresses on the usual web ports, 80 and 443. Jackett (9117), Prowlarr (9696), Ollama
  (11434) and any own address with a port were always refused. The browser version with a
  server was not affected, because the server asks them.
- **Fix, by the owner's choice:** an address that was entered as a source or for Ollama is
  allowed, exactly as it is: one scheme, host and port, until the app closes. Everything else
  stays refused, and the pages of a server can't add any (SEC-022).
- **Verified:** native and page tests; a source and Ollama on their own ports in the Mac app.

## 392. A connected server could write and delete files on the computer (fixed)

- **Found while:** looking at 385, by reading the code.
- **Where:** `web/src-tauri/permissions/remote-desktop-commands.toml`.
- **What happened:** when the desktop app was connected to a server, that server's pages could
  use the app's download commands, which write and delete files at any place the person may.
  The pages hide Downloads in that mode, so they never needed them. With one's own server
  this was no danger, with somebody else's it was.
- **Fix, by the owner's choice:** these pages no longer have the download, conversion and delete
  commands. Saving an export into Downloads stays, because it names no folder and replaces
  nothing.
- **Verified:** native tests and the security check; asked for by hand from a server's page in
  the Mac app.

## 393. Opening a saved film in Offline mode crashed the app (fixed)

- **Found by:** using the phone app without a server: a film was saved to the Watchlist, then
  Settings > Privacy > Offline, then the film was opened. The original has it too.
- **Where:** `web/src/screens/Detail.tsx`.
- **What happened:** "Something went wrong" with a technical text, for every title that was
  not opened before while online. The page for that case returned before its last hook, and
  it had no way back either.
- **Fix:** the page says "... isn't saved on this device" and why, with "Go back".
- **Verified:** a new test, which fails with the old order, and seen at phone and desktop size.

## 394. Without an episode guide, every "+" opened the streams page (fixed)

- **Found by:** the same walk.
- **Where:** `web/src/components/EpisodePicker.tsx`, `Detail.tsx`.
- **What happened:** the plain chooser for season and episode left the page at each press, so
  season 3 episode 7 took eight round trips, and season 1 episode 1 could only be opened by
  pressing "-". An IMDb id that had already been found was also thrown away when the
  rest of the details failed, so there was nothing to search with.
- **Fix:** the numbers are stepped in place, and a "Find streams" button opens the streams.
  The buttons are 44 pixels on phones. The found id is kept.
- **Verified:** new tests; seen going from S1 E1 to the streams of S2 E3 with TMDB failing.

## 395. A title page blamed the key when the internet was away (fixed)

- **Where:** `web/src/screens/Detail.tsx`, `web/src/data/detail.ts`.
- **What happened:** without a server, a title that could not be loaded said "add a free TMDB
  key" and "Check the TMDB key in Settings", although a key was saved.
- **Fix:** it gives the reason and "Try again" in both places. A key that TMDB refuses is
  named as such, with the way to Settings. "Add a key" shows only when there is none.
- **Verified:** new tests; seen with the connection gone, with a refused key, and "Try again"
  bringing the film and its streams back.

## 396. Offline mode did not say it was a setting (fixed)

- **Where:** `web/src/data/discover.ts`, `Discover.tsx`, `StreamPicker.tsx`, `Detail.tsx`.
- **What happened:** Discover said "You are offline. Connect to browse new titles", and phones
  and browsers were pointed to downloaded films they cannot keep.
- **Fix:** it says Offline mode is on and offers "Privacy settings". Downloads are mentioned
  only in the desktop app.
- **Verified:** a new test; seen after a restart in Offline mode.

## 397. "Failed to fetch" and whole addresses in messages (fixed)

- **Where:** `web/src/lib/http.ts`, `web/src/services/metadata/types.ts`, `Settings.tsx`.
- **What happened:** starting a stream without internet said "Failed to fetch". The desktop
  and phone apps use the system's words instead, which contain the whole address of the
  request and with some services the key in it. TMDB errors showed the raw answer. A
  failed account test always blamed the token.
- **Fix:** one place turns this into "api.real-debrid.com could not be reached. Check your
  connection." An address the app may not open (see 391) is named as that.
- **Verified:** new tests, and seen.

## 398. Small flaws around failures (fixed)

- The calendar's failure card had its reason dressed as a button and its two buttons off
  centre. Notes in such cards are plain text now.
- "Try again" in a list that failed stood in the middle of the sentence.
- While typing in Settings on Android, the save bar floated above the keyboard with a strip
  of the page below it. It sits on the keyboard now.
- The page of History loads when it is needed, which makes the first start 1.5 KB lighter.

## 399. Real-Debrid users saw a warning on every title (fixed)

- **Found by:** using the app with a Real-Debrid account in the test household.
- **Where:** `web/src/components/StreamPicker.tsx`.
- **What happened:** Real-Debrid stopped telling which releases are ready at once, for
  everybody. The app showed a yellow box on every film and episode for it: "Your
  provider did not return cache status", with "Check provider", although nothing was wrong.
- **Fix:** one quiet line. "Check provider" now stands next to the message when a release could
  not be started.
- **Verified:** changed tests; seen on the phone.

## 400. On phones a page could slide under the clock (fixed)

- **Found by:** using the final phone app: opening Settings from a film page.
- **Where:** `web/src/App.css` (`.app` on phones).
- **What happened:** the gap that keeps the page below the status bar also pushed the whole page
  down by the same 24 points, because the frame around it was a plain block. The page became
  taller than the screen, and anything that scrolls to a place could slide it under the clock
  and leave it there.
- **Fix:** the frame keeps the gap inside itself, so the page is as tall as the screen.
- **Verified:** measured on the phone (854 points before, 830 of 830 after); the layout check
  refuses the old way.

## 401. After Back, a film opened again with old choices (fixed)

- **Found by:** using the final phone app: subtitles off, Back, the same film again.
- **Where:** `web/src/screens/Detail.tsx`.
- **What happened:** the film came back a few seconds earlier, and with the subtitles that had
  just been switched off. The app reads its list of started films when a film is closed. That
  read ran on a timer. With the phone's Back button on a slow phone it came before the player had
  handed in its last place and choices. The server had the right ones; the page used the old.
- **Fix:** the list is read after the player is gone.
- **Verified:** a new test, which fails with the timer; the same steps on the phone, where the
  film opened at 25 seconds with subtitles off (before: at 20 to 22 seconds, with subtitles).

## 402. With Real-Debrid the next episode never started by itself (fixed)

- **Found by:** playing an episode to its end on the phone.
- **Where:** `web/src/screens/Detail.tsx`, `web/src/components/StreamPicker.tsx`.
- **What happened:** "Auto-play next episode" only starts a release that is known to be ready.
  Real-Debrid no longer tells that (399), so after the countdown the list of releases opened, on
  every episode, without a reason. "Show cached streams only", which is on by default, hid
  every release from the automatic start as well; the list already ignored it in this case.
- **Fix:** if the next episode is in the release that was just playing (a season pack), that one
  starts, because it is in the account already. The check that the file is the right episode
  stays. Otherwise the list opens and says why.
- **Verified:** two new tests; seen on the phone.

## 403. The notice before Quick setup could not be read by a new user (fixed)

- **Found by:** going through the first start of the final Mac app.
- **Where:** `web/src/components/FirstRunWizard.tsx`, `FirstRunWizard.css`, `Settings.tsx`.
- **What happened:** the first page a new user has to agree with spoke of "build-supplied catalog
  credentials", "key-validation requests" and "ratings enrichment". The three notes and the tick
  stood against each other without a gap. Four other places said that Windows is "held until its
  signing gate passes".
- **Fix:** the same facts in plain words, with room between the notes and the tick. About
  Windows the app now says that there is no version yet.
- **Verified:** the tests of the notice; looked at in the Mac, Linux and phone apps.

## 404. Sources asked to turn on what was already on (fixed)

- **Found by:** the same walk, on Settings > Sources after Quick setup.
- **Where:** `web/src/screens/Settings.tsx`.
- **What happened:** with the built-in scrapers ticked, the page still said "Add a source or
  explicitly enable the public built-in scrapers".
- **Fix:** it says that they are on; the advice only shows while they are off.
- **Verified:** a test for both cases; looked at in the Mac app.

## 405. Two explanations still described Instant streams only (fixed)

- **Found by:** going through Settings and the tour on the TV with the final pages.
- **Where:** `web/src/screens/Settings.tsx`, `web/src/components/WelcomeGuide.tsx`,
  `TierOnboarding.tsx`.
- **What happened:** the tour told everybody to pick "a stream marked green Instant", and the
  help for "Auto-play next episode" said that only an instant stream starts by itself. With
  Real-Debrid that mark never shows (399), and since 402 a season pack goes on by itself too.
- **Fix:** both say what really happens, and "Show cached streams only" says when it has no
  effect.
- **Verified:** the tests of the tour and Settings; looked at in the browser.

## 406. An episode that has not aired yet was "Up next" and started by itself (fixed)

- **Found by:** playing the newest episode of a series to its end on the TV.
- **Where:** `web/src/screens/Detail.tsx`.
- **What happened:** after S2 E2 the card said "Up next S2 E3, playing in 9s", although E3 airs
  four days later. For a real series that ends in an empty list of releases, after every new
  episode of a show somebody follows week by week.
- **Fix:** an episode (or a new season) with a later date is not offered. The day is the
  viewer's own, as in the episode list; Continue Watching used the day in London before.
- **Verified:** two new tests that fail without the change; seen in the browser and on the TV.

## 407. Discover showed a series twice, and both cards opened the same episode (fixed)

- **Found by:** leaving two episodes of one series unfinished on the TV.
- **Where:** `web/src/screens/Discover.tsx`, `web/src/storage/models.ts`.
- **What happened:** Continue Watching had a card for S1 E2 and one for S2 E3. A card opens the
  title at the episode watched last, so the second one opened S1 E2 as well. History already
  showed one card per title.
- **Fix:** Discover and History use the same rule: one card per title, the newest episode.
- **Verified:** a new test that fails without the change; seen on the TV.

## 408. The subtitle panel opened on the other side of the screen (fixed)

- **Found by:** looking at the pictures of the last complete walk in the browser.
- **Where:** `web/src/components/VideoPlayer.css`.
- **What happened:** the CC button is at the bottom right, its panel opened at the bottom left.
  In a window of medium width both panels also covered half of Play.
- **Fix:** it opens above its button, where Playback settings opens too. Where Play has a row of
  its own, both end above that row.
- **Verified:** looked at in the browser at five widths.

## 409. Picture in picture left stray text behind the player's controls (fixed)

- **Found by:** looking at the pictures of the last complete walk in the browser.
- **Where:** `web/src/components/VideoPlayer.tsx`, `VideoPlayer.css`.
- **What happened:** with the film in its small window, Chrome's own line "Playing in
  picture-in-picture" stood across YAWF's title, and the subtitle lay on the seek bar.
- **Fix:** the big page shows an icon and "Playing in a small window". A click still pauses.
- **Verified:** the test of the button; looked at in the browser.

## 410. One button of a title page stood alone on a second line (fixed)

- **Found by:** the same pictures.
- **Where:** `web/src/components/DetailHero.css`.
- **What happened:** the row of buttons was as narrow as the text above it, so "Request" went to
  a line of its own, with half the page empty beside it.
- **Fix:** only the text keeps that width; the buttons use the room there is.
- **Verified:** looked at in the browser at three widths.

## 411. In the Mac and Linux player the subtitle panel said Off while a subtitle showed (fixed)

- **Found by:** opening "Search and translate subtitles" in the last Mac build.
- **Where:** `web/src/components/EmbeddedPlayer.tsx`.
- **What happened:** the panel knew downloaded subtitles only. With the film's own English line on
  the screen it had "Off" ticked, did not list English, and pressing Off changed nothing.
- **Fix:** it lists the film's own subtitles as the browser's player does, and Off turns them off.
- **Verified:** a new test; seen in the Mac app.

## 412. The app's own players ignored the chosen look of subtitles (fixed)

- **Found by:** pressing the buttons under "Appearance" in the subtitle panel of the Mac app.
- **Where:** `web/src/components/EmbeddedPlayer.tsx`, `web/src-tauri/src/render_player/core.rs`,
  `web/src/screens/settings/AppearanceSettings.tsx`.
- **What happened:** size, color and background from Settings and from the panel changed nothing in
  the Mac, Windows and Linux app's own player. Playback settings had a second size, which was
  forgotten after each film. The TV app's player follows the TV's own caption settings.
- **Fix:** the desktop player uses size, color and background, and there is one size, which is kept.
  The app had to allow its pages two more player settings for that, by the owner's choice. On a
  TV, Settings says that the TV's own caption settings apply.
- **Verified:** native and page tests; seen in the Mac app.

## 413. One of the native tests could fail by chance (fixed)

- **Found by:** the last run of the native tests.
- **Where:** the tests in `web/src-tauri/src/server_host.rs`.
- **What happened:** the test of a server that dies while starting took a free port and gave it
  back. Another test could get the same port and answer in the dead server's place.
- **Fix:** the server is already gone when the test looks for the first time.
- **Verified:** the native tests.

## 414. The Mac player listed every sound device twice (fixed)

- **Found by:** opening "Audio output device" in the Mac app's player.
- **Where:** `web/src/components/EmbeddedPlayer.tsx`.
- **What happened:** macOS has two sound systems and each brings its own list, so "MacBook Pro
  Speakers" and the others stood there twice. "Autoselect device" was "System default" again.
- **Fix:** each device once. Two different devices with the same name both stay.
- **Verified:** a new test; seen in the Mac app.

## 415. Opening a saved title asked every source twice (fixed)

- **Found by:** counting what a made-up Jackett was asked by the Mac app without a server.
- **Where:** `useStreams` in `web/src/data/streams.ts`.
- **What happened:** a title whose IMDb number is known was searched at once, and again from the
  start when its details had loaded. The list flickered, and each source had twice the work.
- **Fix:** the details count only while the number itself is missing.
- **Verified:** a new test, which fails without the change; counted again in the Mac app.

## 416. A page said nothing was searched, above the number of releases it had found (fixed)

- **Found by:** the same title in the Mac app, with a source and no debrid service.
- **Where:** `web/src/components/StreamPicker.tsx`.
- **What happened:** "Nothing was searched for playback yet" stood below "1 source total".
- **Fix:** the sentence is gone. The rest says what is missing and where to add it.
- **Verified:** looked at in the Mac app.

## 417. The assistant's settings stuck out of their card on a phone (fixed)

- **Found by:** choosing Ollama in the Android phone app without a server.
- **Where:** `web/src/screens/Settings.css`, the grid of the AI provider and model fields.
- **What happened:** the column could grow as wide as its longest text. "AI provider" and
  "Refresh" ended to the right of their card.
- **Fix:** the column keeps the width of the card, and a long model name ends with "…".
- **Verified:** seen on the phone, before and after. No other settings page there sticks out.

## 418. "Settings" lost its name in the list for arranging the menu (fixed)

- **Found by:** looking for anything that sticks out, on every page at 320, 393, 820 and 1280.
- **Where:** the menu rows in `web/src/screens/settings/AppearanceSettings.tsx`.
- **What happened:** its row held "Always shown" and three buttons that can never be pressed. On
  a phone there was "Settin…", "S…" or nothing left of the name.
- **Fix:** that row has no buttons.
- **Verified:** looked at in Chrome at 320, 360 and 393; the test of this row.

## 419. On a TV the picture behind "Sign in" ended before the edge (fixed)

- **Found by:** looking at the first screen of the Android TV app.
- **Where:** `web/src/components/ServerModeGate.css`.
- **What happened:** the lane of the scroll bar left a dark strip at the right edge.
- **Fix:** no scroll bar on that page on a TV. The remote scrolls it as before.
- **Also:** after signing out nothing had the focus ring until the first key press. "Username"
  has it at once now, and the keyboard still opens only with Select.
- **Verified:** seen in the Android TV app, before and after.

## 420. With a remote, the picture card of a title slid up and showed a bright strip (fixed)

- **Found by:** opening a series on the Android TV and looking at the lower edge.
- **Where:** `web/src/components/DetailHero.css`; the same construction in `HeroSpotlight.css`.
- **What happened:** the picture is zoomed a little and so larger than its card. When "Play" got
  the focus, the browser scrolled the inside of the card by about 20 pixels. Title, buttons and
  the dark fade sat too high, and the bare picture showed below them.
- **Fix:** the card cuts off without being scrollable, where the browser knows how (all since
  Chrome 90 and Safari 16; older ones stay as they were).
- **Verified:** seen on the Android TV, before and after.

## 421. In Settings, labels looked like buttons, and "Ready" looked like "No" (fixed)

- **Found by:** looking at the Server page on a phone.
- **Where:** `web/src/screens/Settings.css`.
- **What happened:** "Online", "Ready", "No", "Recent" and others had the edge of a button and
  changed color under the mouse. On phones "Ready" was as wide as the page. The good state was
  marked in the code but had no look of its own.
- **Fix:** labels have no edge, do not react and are as wide as their word. "Ready", "Online"
  and "Enabled" are green. "owner" is level with "Sign out", and on phones the details of an
  entry start under its title.
- **Verified:** looked at in Chrome at 1280 and 390.

The entries 422 to 436 were found on 2026-12-25 by three independent reviewers who read the
14 drafts and had not written them. Each fix has a test that fails without it, unless the entry
says otherwise.

## 422. A place saved late replaced a newer one, and undid "watched" (fixed)

- **Where:** `web/src/store/progressWriteQueue.ts`. Came with 374.
- **What happened:** a tablet lost its server at minute 20. The film was finished on the TV. When
  the tablet was back, it sent minute 20: no longer watched, and back in Continue Watching.
  "Mark watched" on the same tablet was undone the same way.
- **Fix:** a place carries the time it was reached. Before a late one is sent, the app asks for
  the stored one and lets the newer win. The late one is also dropped when the title was marked
  watched by hand, which keeps the old time, or was taken out of the history meanwhile.

## 423. The desktop player could take the real end of a film for a broken connection (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx`. Came with 372.
- **What happened:** the player waited to hear the exact place of a jump. At 2x or 3x that place
  is often never reported. At the end of the film it then went back to the old jump instead of
  finishing.
- **Fix:** one second after a jump, the reported place is where the film really is.

## 424. A film could start in the background on Android TV (fixed)

- **Where:** `android-tv/app/src/main/java/com/yawf/stream/tv/MainActivity.java`.
- **What happened:** jump outside the converted part, then press Home while "Going to ..." shows.
  The wait was not paused, so the film started, with sound, behind the home screen.
- **Fix:** leaving the app also pauses a film that waits for a jump.
- **Verified:** on the Android TV emulator with the remote. Before, the film ran on for as long as
  it was watched behind the home screen. Now it is silent and waits, paused, at the new place.

## 425. A queued next episode left Continue Watching while its length was unknown (fixed)

- **Where:** the history route in `server/src/app.ts`. 90 was only half fixed.
- **What happened:** without a length the comparison in the database is neither true nor false,
  and that counted as "past the first moments".
- **Fix:** an unknown length keeps the episode queued.

## 426. The question before Direct P2P opened behind the sources of a series (fixed)

- **Where:** `web/src/components/Confirm.css`.
- **What happened:** the sources of an episode are a page of their own that lies above
  everything. The question opened below it: nothing visible happened, and playback never started.
- **Fix:** questions lie above every page that can ask one.
- **Verified:** a check of the layers in `scripts/check_app_responsive_contract.mjs`.

## 427. After closing the sources, the highlight went to the wrong episode (fixed)

- **Where:** `web/src/components/useModalA11y.ts`.
- **What happened:** open episode 1, go back, open episode 5, go back: the highlight was on
  episode 1. The same for the command palette, the menu, the filters and the reset question.
- **Fix:** a dialog that was closed takes a new place to return to when it opens again. One that
  only waits under the player keeps its place, as before.

## 428. A subtitle chosen on the desktop could leave Android TV without subtitles (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** a subtitle without a language is remembered by its number. The TV looked for
  a language called "3" and showed nothing.
- **Fix:** a number means that subtitles are wanted, in your usual language.

## 429. Pressing "Start hosting" twice could break both starts (fixed)

- **Where:** `web/src-tauri/src/server_host.rs`.
- **What happened:** the first start copies a program for a while, and nothing shows that yet. A
  second press started another server, which ended the first one.
- **Fix:** the second press waits for the first start.
- **Verified:** in the Mac app, with the copying done again as on the first start: page left and
  opened again meanwhile. The button says "Starting" and is locked, and one server runs. The
  second press itself was only checked by reading.

## 430. "Back" could stop working in the Android TV app after leaving it with "Back" (fixed)

- **Where:** `MainActivity.java`, already so before this work.
- **What happened:** Android may keep an app alive after "Back". It had been switched off to
  leave, and nothing switched it on again.
- **Fix:** it is switched on again right after leaving.
- **Verified:** by a test of the source text. Android TV 16 itself closes the app completely, also
  when it was opened from the home screen, so the fault could not be brought about there. "Back"
  works before and after the change.

## 431. Unsaved settings were forgotten when another profile opened Settings (fixed)

- **Where:** `web/src/screens/settings/unsavedSettings.ts`.
- **What happened:** the app kept one set of unsaved changes for everybody. The other profile saw
  the mark at Settings, and opening Settings there threw the changes away.
- **Fix:** each profile keeps its own, and the mark shows only for the profile it belongs to. That
  also holds when the profile is switched while Settings is open. One rare gap stays: a change that
  happens to be the same as what the other profile has stored is not kept then.

## 432. After a failed save, reopening Settings said "Up to date" (fixed)

- **Where:** `web/src/screens/Settings.tsx`, `web/src/store/AppStore.tsx`.
- **What happened:** "Could not save" was remembered only as long as Settings stayed open. Opened
  again, there was no way to save, and the change was lost at the next start.
- **Fix:** Settings asks whether the last save arrived, and offers "Save again". It also notices a
  slow save that fails after Settings was opened again.

## 433. Search was empty when only the films or only the series did not load (fixed)

- **Where:** `web/src/screens/Search.tsx`.
- **What happened:** with "Movies" chosen there was no heading, no message and no "Try again".
- **Fix:** the message and "Try again" appear for the type that did not load.

## 434. The activity list called the monthly data cap a "Stream limit" (fixed)

- **Where:** `web/src/screens/settings/auditActionLabel.ts`.
- **Fix:** "Monthly data cap set" and "Monthly data cap removed".

## 435. "That didn't reach the TV" disappeared after a second (fixed)

- **Where:** `web/src/components/PhoneRemote.tsx`.
- **What happened:** the phone asks the TV every second how it is, and the answer replaced the
  message.
- **Fix:** it stays until the next press, or until the phone is disconnected.

## 436. Settings and the first setup treated a home address differently (fixed)

- **Where:** `web/src/screens/Settings.tsx`; the shared rule is in `web/src/lib/homeHost.ts`.
- **What happened:** `nas:43110` worked in the first setup. In Settings the app tried a secure
  connection, which a server at home does not have.
- **Fix:** both use the same rule.

## 437. On Windows, the server gave up deleting a stream's files at the first try (fixed)

- **Where:** `server/src/transcodeSession.ts`.
- **What happened:** Windows can hold a file for a moment after the converter has ended. The
  server then reported the old stream as not closed, or left its folder behind. Most likely the
  cause of a test that failed on one of two equal Windows runs on GitHub.
- **Fix:** it tries again for up to a second and a half.
- **Test:** none of its own; the existing ones for closing a stream pass.

## 438. On phones, the row of episodes on the website's Features page never appeared (fixed)

- **Where:** `website-app/src/pages/features/SeriesDemo.tsx`.
- **What happened:** the row waited until a third of it was in view. It is much wider than a phone,
  so only a fifth ever was, and an empty box stayed.
- **Fix:** it appears as soon as a small part is in view. All pages were scrolled from top to bottom
  at 320, 390 and 1440 pixels afterwards; nothing else stayed hidden except hints for the mouse.

## 439. On the website, 17 dark backgrounds were missing (fixed)

- **Where:** `website-app/tailwind.config.js`; seen on the Features, Household, Self-host and Brand
  pages.
- **What happened:** colours such as `bg-bg-1/95` ask for a slightly see-through background. The
  build left them out without a word. The panel for the parents' passcode let the pictures behind
  it show through, and small labels on pictures were hard to read.
- **Fix:** the colours can now be made see-through. All 17 places were looked at on a computer and
  a phone size.

## 440. "S01 E03 ends" on the website's Features page seemed to do nothing (fixed)

- **Where:** `website-app/src/pages/features/SeriesDemo.tsx`.
- **What happened:** the countdown ran on the fourth episode, which is outside the visible part of
  the row at every window size. With reduced motion the row could not be dragged either, so the
  last two episodes were out of reach.
- **Fix:** the row moves to the next episode by itself, and it can always be dragged.

## 441. "Copy commands" on the website also copied the example answers (fixed)

- **Where:** `website-app/src/components/TerminalBlock.tsx`, on the start and Self-host pages.
- **What happened:** lines such as "[+] Running 1/1 ✓ Container … Started" were copied too. Pasted
  into a terminal they only cause errors.
- **Fix:** only the commands are copied.

## 442. The website's copy buttons said nothing when copying was not allowed (fixed)

- **Where:** `website-app/src/lib/clipboard.ts` (new), used on the start, Self-host, Download,
  Devices and Brand pages.
- **What happened:** some browsers, for example inside other apps, refuse the usual way to copy.
  The buttons then did nothing. Only the Brand page tried a second way, and it said "Copied" even
  when that failed.
- **Fix:** all of them try the second way, and say "Couldn't copy" if that fails too.

## 443. In the desktop player, the list of speeds hid 2× and 3× (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.css`.
- **What happened:** the lists for speed, sound, subtitles and settings were at most 46% of the
  window high. In a normal window the speeds ended right after 1.75×, with nothing to show that
  more follow. The settings ended in the same way.
- **Fix:** the lists use the free height up to the buttons at the top. All nine speeds fit even
  into the smallest window. A longer list has a light lower edge while more follows.

## 444. The website's sliders had no name for screen readers (fixed)

- **Where:** `website-app/src/components/ui/slider.tsx`: subtitle size on the Features page; colour,
  corners and glow on the Brand page.
- **What happened:** the name sat on the frame around the slider, not on the handle that gets the
  focus. A screen reader only said "slider, 1". The strip that reacts to a finger was 16 pixels
  high.
- **Fix:** the handle has the name, and the subtitle size is read as S, M, L or XL. The strip is 44
  pixels high.

## 445. The timeline on the website's Features page could not be dragged (fixed)

- **Where:** `website-app/src/pages/features/PlayerDemo.tsx`.
- **What happened:** a tap or click worked, but dragging the dot did nothing, with the mouse or a
  finger. People expect to drag the timeline of a player.
- **Fix:** it follows the mouse and the finger and shows the small preview while dragging. If the
  swipe turns out to scroll the page, the dot goes back to where it was.

## 446. On phones, some labels and symbols on the website were squeezed (fixed)

- **Where:** Features, Household, Help, Download and Brand pages, at 320, 390 and 768 pixels.
- **What happened:** "S01 E03 ends", "1 waiting", "VLC" and "IINA" broke into two lines inside their
  round labels. Seven symbols next to long texts were pressed narrower, one to less than half. The
  dot at the end of the progress bars was squashed as well, at every window size.
- **Fix:** the labels stay on one line, symbols keep their shape, and the dots are round.

## 447. The website's Features page opened in the middle (fixed)

- **Where:** `website-app/src/App.tsx`, `src/pages/Features.tsx`, `src/pages/features/ChapterNav.tsx`.
  In the website since version 0.9.15.
- **What happened:** scroll down on the start page, then press "Features" in the menu. The page opened
  at the top and jumped to the middle about a second later. While the new page was being built, the
  old position was still there. The bar with the eight sections took it for a section, wrote that into
  the address, and the page followed the address. After "Back", the bar could name the wrong section.
- **Fix:** a page opened by a link starts at the top before it measures itself. "Back" and "Forward"
  leave the place to the browser. Only the address the visitor came with moves the page to a section.

## 448. On the website, "Back" could land in the wrong place, and pages jumped while loading (fixed)

- **Where:** `website-app/src/components/DeviceFrame.tsx` and the two pictures with the phone code.
- **What happened:** the page did not know the size of the app pictures until they were loaded. It
  grew by up to 1,730 pixels while someone was already reading. With reduced motion, "Back" to the
  start page ended 1,730 pixels too low.
- **Fix:** the pictures have their size from the start.

## 449. On phones, the first of the "Four ways in" on the website could not be reached (fixed)

- **Where:** `website-app/src/pages/self-host/DeployTabs.tsx`, `src/components/ui/tabs.tsx`.
- **What happened:** the row of tabs is wider than a phone and was centred. Its left end, "Docker
  (Ubuntu)", lay outside the screen, and a row cannot be scrolled further left than its start.
- **Fix:** the row starts at the left. "Full Local" on the Features page also stays on one line.

## 450. The website on tablets: too wide, text on text (fixed)

- **Where:** Self-host, start and Household pages, from 768 to 1,180 pixels wide.
- **What happened:** an invisible hint made the Self-host page 43 pixels too wide, and the hint would
  have been cut off. In the drawing of the security model, the labels ran into the boxes. On the start
  page, the text about profiles ran across the TV in the picture, and two cards had a gap beside them.
- **Fix:** the hint lines up with its box, the drawing is upright on tablets, the text keeps to its
  half, and the cards close the gaps. All pages were measured at nine widths from 320 to 1,920.

## 451. Without graphics acceleration, text showed through the website's menu (fixed)

- **Where:** `website-app/src/components/Navbar.tsx`, `src/pages/features/ChapterNav.tsx`.
- **What happened:** the menu relied on the browser blurring what is behind it. A browser without
  graphics acceleration (seen in Firefox) does not blur, so two texts lay on top of each other.
- **Fix:** the menu and the bar with the sections are almost solid.

## 452. On the website, the bar with the sections missed a section after a quick scroll (fixed)

- **Where:** `website-app/src/pages/features/ChapterNav.tsx`.
- **What happened:** the bar only noticed when a section began or ended. On a tablet, a quick scroll
  jumps over both. "Profiles" stayed marked, and in the address, while Playback, Player and Series
  were on the screen.
- **Fix:** the bar looks at the position after every scroll.

## 453. On tablets, app pictures on the website slid over the text (fixed)

- **Where:** `website-app/src/pages/home/Showcase.tsx`.
- **What happened:** in the third step on the start page, "Play", the phone picture came in from the
  left, over the text. On a tablet it stayed on the end of it, and the phone and the tablet picture
  hid most of the app behind them. Up to 1,440 pixels, the tablet picture was cut off on the right.
- **Fix:** the phone picture comes from below, both are smaller on small windows, and nothing is cut
  off. Measured at seven widths from 768 to 1,920.

## 454. Small text was too pale in many places (fixed)

- **Where:** `web/src/theme/theme.css`, and the styles of Settings, Library, Calendar, filters and
  categories.
- **What happened:** all 13,000 texts of the app were measured against the picture behind them, in
  three color styles, wide and on a phone. 346 were below the usual limit for readable text
  (4.5 to 1). In the dark styles: small notes and the green "Ready" and "Online" on the Server
  page, "Remove" in Library, chosen filters, the names of categories without a picture, and the
  white text of "Curate" (Search) and of the red "Delete" in Library. Red error messages in
  Midnight were just at the limit.
- **Fix:** lighter green, grey and red for text, dark text on bright buttons. Lists inside a panel
  are darker than the panel instead of lighter.
- **Verified:** measured again. What is left is text that slides under the menu at the bottom of
  a phone while scrolling.

## 455. In the light style, parts of the dark windows were hard to read (fixed)

- **Where:** `web/src/components/TierOnboarding.css`, `VideoPlayer.css`, `EmbeddedPlayer.css`,
  `ServerModeGate.css`.
- **What happened:** the first welcome window, the player and the sign-in page stay dark in the
  light style, but took a few of its colors. "Get started" and "Back" were dark on dark,
  "Search" for subtitles was white on pale violet, and the ring around the selected field was
  dark violet on nearly black. On a TV the ring is the only sign of where you are.
- **Fix:** these windows use the colors of the dark style.

## 456. "Transcoding matrix" on the Server page stuck together (fixed)

- **Where:** `web/src/screens/Settings.css`.
- **What happened:** heading, list and note had no space between them.
- **Fix:** the same spacing as the other blocks.

## 457. With text at double size, two windows did not fit (fixed)

- **Where:** `web/src/components/KeyboardShortcuts.css`, `WelcomeGuide.css`.
- **What happened:** in the list of shortcuts, "⌘K / Ctrl K" covered its explanation. In the
  tour, "7 / 7" broke into two lines and "Get started" went past the edge.
- **Fix:** the column of keys grows with the text, and the buttons of the tour move to a new line.

## 458. With large system text on Android, names in the phone menu were cut off (fixed)

- **Where:** `web/src/components/NavRail.css`, `web/src/lib/systemTextSize.ts`,
  `web/src/screens/LibraryScreens.css`, `web/src/components/VideoPlayer.css`.
- **What happened:** Android enlarges the text of an app by the size set for the whole phone. At
  double size, "Discover" and "Watchlist" in the menu at the bottom were cut off, "Import" on the
  Watchlist page went past the edge, and "Forward 10" in the player stuck out of its button. In a
  browser with a large text size the menu was cut off in the same way.
- **Fix:** the names in the menu stop growing where they would no longer fit. "Import" moves below
  the heading. The buttons in the player are as wide as their text, also at the normal size,
  where "Forward 10" used to break into two lines.
- **Verified:** in the Android app (emulator) at 1.3 times and at double size, all pages, the
  player with its lists, the profile menu and the filters.

## 459. The hint for "Simple" named a page a server profile does not have (fixed)

- **Where:** `web/src/screens/Settings.tsx`.
- **What happened:** "Simple hides Calendar, Assistant, and Debrid". Signed in to a server there
  is no Debrid page, with or without Simple.
- **Fix:** there the hint names Calendar and Assistant only.
- **Verified:** in the Android TV app (emulator) with the remote, and by a test.

## 460. The search field was hard to read on a bright picture (fixed)

- **Where:** `web/src/components/GlobalSearch.css`.
- **What happened:** on a wide window the field lies on the large picture of Discover and was
  see-through. Over snow or a bright sky, the pale words "Search movies & shows" nearly vanished.
  On phones and TVs it was solid already.
- **Fix:** solid everywhere, like the round profile picture next to it.
- **Verified:** seen on five pictures and in four color styles.

## 461. Dark text on a dark grey button in the large picture (fixed)

- **Where:** `web/src/components/HeroSpotlight.tsx`.
- **What happened:** "More info" or "Play" takes its color from the picture. For greyish pictures
  that was a dark grey, with dark text on it (3 to 1).
- **Fix:** the color is lightened until the text reads well on it (5.5 to 1), in every style.
- **Verified:** measured and seen on all five sample films.

## 462. Seven pictures of the sample catalog no longer existed (fixed)

- **Where:** `web/src/data/fixtures.ts`.
- **What happened:** the posters of "Twisters", "Conclave" and "The Walking Dead", and the large
  pictures of four titles, were gone at the source. The first series, "Breaking Bad", had
  none behind its title.
- **Fix:** pictures that exist. All 60 were viewed next to their titles.

## 463. On a small Windows screen, the bottom of the window was behind the taskbar (fixed)

- **Where:** `web/src-tauri/tauri.conf.json`.
- **What happened:** the window opened 860 high, also where the screen has less room, as on a
  laptop at 150% scale. "Settings" in the menu was cut off.
- **Fix:** the window opens in the middle and never larger than the free part of the screen.
- **Verified:** the installed Windows app on a screen of 1024x768 and one of 1920x1080, and the
  Linux app on 1024x768. The whole window is visible.

## 464. Once there is a Windows version, four texts are wrong (open)

- **Where:** `web/src/screens/Settings.tsx` (three), `web/src/components/FirstRunWizard.tsx`.
- **What happens:** they say "There is no Windows version yet", which is true today. The Windows app
  says so as well, but only testers have it.
- **To do:** take the sentence out when the Windows version is published.

## 465. The app named a Mac player on Windows and Linux (fixed)

- **Where:** `web/src/components/VideoPlayer.tsx`.
- **What happened:** below "Open in external player" it said "VLC, IINA, mpv, or your device
  player". IINA exists on Macs only.
- **Fix:** "VLC, mpv or another installed player".

## 466. On Windows, "Use Local Mode" ended in an empty window (fixed in draft #316)

- **Where:** `web/src/main.tsx`, the service worker of the app's own pages.
- **What happened:** after "Use Local Mode" on a server's sign-in page, the window was empty and
  see-through. The app's own pages had saved a service worker, and on Windows its requests miss the
  app and go to port 80 of the computer. The same cause can hit the second start of the app.
- **Fix:** not in these parts. Draft #316 (Windows) stops the app's own pages from saving a worker
  and removes a saved one.
- **Verified:** a Windows installer of all parts with the seven Windows drafts goes back to its own
  pages, and so do its second and third start.

## 467. The large titles cut off the tails of p and y (fixed)

- **Where:** `web/src/components/HeroSpotlight.css`, `web/src/components/player/PlayerPauseOverlay.css`.
- **What happened:** in the large picture on Discover the bottom of the "p" in "Inception" was
  missing: 5 pixels on Windows, 2 on a Mac and on Linux. Accents of capital letters lost their top.
  The same was true for the title of a paused film in a small window of the desktop app.
- **Cause:** the box hides what sticks out of it, and its lines are lower than the letters.
- **Fix:** a little room inside the box, and lines slightly further apart. The title stays where it was.
- **Verified:** measured in Chrome and Safari's engine with the letter heights of a Mac, Windows and
  Linux. Every other text of the app was measured the same way: 19,206 texts, wide and on a phone.

## 468. "Please enter a URL" on a server address that works (fixed)

- **Where:** `web/src/screens/Settings.tsx`, "Connect to a server".
- **What happened:** an address without `http://`, such as `192.168.1.5:43110`, connects. Still the
  browser showed "Please enter a URL" next to it, because the field was of the type for full web
  addresses. The Enter key did nothing there.
- **Fix:** a text field with the keyboard for addresses, as in the first setup. Enter connects.

## 469. "Stremio Addon" was cut off in the list of source types on Linux (fixed)

- **Where:** `web/src/screens/Settings.css`, Settings > Sources.
- **What happened:** the list had a fixed smallest width, too narrow for the wider font of Linux.
- **Fix:** the list is as wide as its longest name.

## 470. A long title in the large picture was cut although there was room (fixed)

- **Where:** `web/src/screens/Discover.css`.
- **What happened:** on a computer "The Lord of the Rings: The Fellowship of the Ring" ended after
  "The Lord of the Rings: The...". The title may be 760 pixels wide, but the room for the menu on
  the left was taken from that, so about 420 were left. The older versions have this too.
- **Fix:** the menu's room comes on top, and the limit grows with a wide window.
- **Verified:** seen at six widths from 768 to 2560, on all five sample pictures.

## 471. The year next to "Featured" was hard to read on a bright picture (fixed)

- **Where:** `web/src/components/HeroSpotlight.css`.
- **What happened:** the year had no dark background like the rating next to it. On the flames of "The
  Dark Knight" it almost disappeared. The shadow of the title ended in a visible hard edge.
- **Fix:** the year is white with a dark outline, and the title's shadow is no longer cut off.
- **Verified:** seen on flames, snow and skin tones, wide and on a phone.

## 472. Small buttons that could not be pressed looked like ones that could (fixed)

- **Where:** `web/src/theme/theme.css` and `web/src/screens/Settings.css`. Easiest to see in Settings >
  Install & setup > "Host from this desktop".
- **What happened:** before hosting starts, "Stop", "Open hosted app" and "Share" do nothing. They
  looked ready and lit up under the mouse. They also sat lower than "Start hosting" beside them.
- **Fix:** they fade like the large buttons, stay still under the mouse, and share one middle line.
- **Verified:** seen in the Mac app.

## 473. The remaining time could hardly be read on a bright film (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.css`, the player of the desktop apps.
- **What happened:** the two times beside the seek bar are white and had only a thin shadow. On a white
  part of the film, such as snow, "-4:45" almost disappeared.
- **Fix:** they sit on the same dark ground as the buttons.
- **Verified:** seen in the Mac app during a film. The browser's player was measured on a white
  picture in six shapes: every label is readable there.

## 474. The start page could slide sideways while it was loading (fixed)

- **Where:** `web/src/screens/Discover.css`.
- **What happened:** the row of grey placeholder cards is wider than the window. Until the real page
  came, the Linux app showed a scroll bar at the bottom, and on a phone the page could be pushed
  aside by 710 pixels.
- **Fix:** the row is cut off at the edge, as the real rows are.
- **Verified:** measured on every frame while six pages appear, at three window sizes.

## 475. Subtitles sat left of the middle on a sideways Android phone (fixed)

- **Where:** `web/src/lib/captionLayout.ts`.
- **What happened:** sideways, a film is usually narrower than the phone. Chrome and Android's web
  engine then move the subtitle to the left by a share of its own width: about 65 pixels on a
  screen of 844. Entry 308 corrected the same rule for the height only. A zoomed film had it too.
- **Fix:** in those engines the subtitle gets a box that ends up in the middle.
- **Verified:** the rule was measured with seven different boxes. The subtitle is exactly in the
  middle on two sideways phones, an upright phone and a tablet, with and without zoom. Five new
  tests fail without the fix.

## 476. Subtitles came back after "Off" while a downloaded file was still loading (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx`, `web/src/components/player/useSubtitleTracks.ts`.
- **What happened:** pick a subtitle from the search, then press "Off" before it is there. When the
  file arrived, it was shown all the same. The desktop player also shows any subtitle by itself
  the moment it is added.
- **Fix:** the last choice counts. The file is kept in the list and can be picked again.
- **Verified:** by two tests that fail without the fix. The older fault, "Off" not kept for the next
  start of the same film, was looked for as well: it is fixed and has two tests.

## 477. The round icon was missing without a network (fixed)

- **Where:** `web/public/sw.js`, new with the v6 icon.
- **What happened:** the installed web app did not store the new round version of its icon, and a
  missing picture was answered with the start page.
- **Fix:** every icon the app can ask for is stored, and a missing picture stays missing.
- **Verified:** by tests that read the app's own icon list.

## 478. The desktop showed through the player before the first picture (fixed)

- **Where:** `web/src/components/EmbeddedPlayer.tsx` and `.css`, the desktop app's own player.
- **What happened:** the page is see-through so that the film behind it can be seen. It already was
  before there was a film: on Windows the desktop and other windows showed through while the next
  episode was loading.
- **Fix:** the player stays black until each file really plays. Its first position and its size are
  both known up to a second before the picture, so they are not used for this.
- **Verified:** by two tests, and in the installed Windows app with a film that starts slowly.
