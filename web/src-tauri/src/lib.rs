// YAWF Stream desktop player commands.
//
// Two playback backends cover browser-native and desktop-native formats:
//   1. In-webview playback (hls.js / native <video>) for HLS/MP4 - the browser path.
//   2. Desktop hand-off to a native player (VLC/mpv) for MKV/HEVC the webview can't decode.
// This command is the desktop direct-play seam: hand a Real-Debrid direct link to a
// native player. On macOS we try VLC, then mpv/IINA as fallbacks.

use std::path::Path;
#[cfg(desktop)]
use std::process::{Command, Output, Stdio};
#[cfg(desktop)]
use std::time::{Duration, Instant};

use serde::Serialize;

#[cfg(any(target_os = "linux", test))]
mod page_recovery;

#[cfg(any(windows, test))]
mod saved_app_worker;

// Both exist for the desktop external-player handoff: a revocable loopback
// capability that lets VLC/mpv/IINA fetch a stream without handing them server
// credentials. Mobile exposes no such command, so neither is reachable there.
#[cfg(desktop)]
mod playback_auth;
#[cfg(desktop)]
mod playback_proxy;

// Bundled-mpv player (Phase 3 P1): spawns the mpv sidecar and drives it over
// JSON IPC. See player.rs for the `--wid` in-window-embedding caveat (macOS).
// Desktop-only: there is no mpv sidecar to spawn on mobile.
#[cfg(desktop)]
mod player;

// In-window mpv render-API player (v0.5): drives mpv's render API into our own
// NSOpenGLView composited behind the transparent webview. The real "beyond IINA"
// in-window path is implemented in render_player.rs on macOS.
mod render_player;

#[cfg(any(target_os = "android", test))]
mod android_exit_policy;

#[cfg(target_os = "android")]
mod mobile_android_update;

// Android ACTION_VIEW chooser for cookie-free HTTP(S) stream capabilities.
// The command is registered only by the Android handler and receives its grant
// from a separate Android-only local capability.
#[cfg(any(target_os = "android", test))]
mod mobile_external_player;

// OS-keychain SecretStore backend (keychain_get / keychain_set / keychain_delete).
// Desktop-only: `keyring` is target-gated to the three desktop OSes in
// Cargo.toml and ships no Android backend, so the JS SecretStore falls back to
// its Dexie store on mobile exactly as it does in a plain browser.
#[cfg(desktop)]
mod keychain;

// Desktop Host Mode: supervises the bundled/self-built Server Mode process so a
// desktop app can host the PWA/API for other devices. Desktop-only: it spawns a
// bundled Node runtime, which mobile does not ship.
#[cfg(desktop)]
mod server_host;

// Native downloads and optional ffmpeg optimization pipeline. Desktop-only: the
// transcode path shells out to an ffmpeg binary that mobile does not ship.
#[cfg(desktop)]
mod downloads;

// Backup and diagnostics files, saved to the Downloads folder.
#[cfg(desktop)]
mod save_export;

// DLNA/UPnP discovery and transport control for LAN MediaRenderers.
mod cast;

// Sources and AI services of one's own on a port of their own.
mod own_addresses;

// The external players we can detect + hand a stream to, in default-preference
// order. macOS entries are .app names (opened via LaunchServices); "mpv" is also
// probed on PATH for a CLI/Homebrew install with no .app.
#[cfg(target_os = "macos")]
const MACOS_PLAYERS: &[&str] = &["IINA", "VLC", "mpv", "QuickTime Player", "Infuse"];

#[cfg(target_os = "macos")]
fn macos_app_installed(app: &str) -> bool {
    // `open -Ra <app>` exits 0 iff the app is registered with LaunchServices.
    Command::new("open")
        .args(["-Ra", app])
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// Windows opens a terminal window for each console program (Node, FFmpeg,
/// cloudflared) this app starts, because the app has no console to share. The
/// window covers the app and takes the keyboard, so run them without one.
#[cfg(desktop)]
pub(crate) fn without_console_window(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

#[cfg(all(desktop, not(windows)))]
fn cli_on_path(bin: &str) -> bool {
    without_console_window(&mut Command::new(bin))
        .arg("--version")
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

/// The launcher Flatpak makes for a player, which is not on the PATH.
#[cfg(any(target_os = "linux", test))]
fn flatpak_player_in(roots: &[std::path::PathBuf], bin: &str) -> Option<std::path::PathBuf> {
    let app = match bin {
        "mpv" => "io.mpv.Mpv",
        "vlc" => "org.videolan.VLC",
        _ => return None,
    };
    roots
        .iter()
        .map(|root| root.join("exports/bin").join(app))
        .find(|launcher| launcher.is_file())
}

#[cfg(target_os = "linux")]
fn flatpak_player(bin: &str) -> Option<std::path::PathBuf> {
    use std::path::PathBuf;
    let user_data = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")));
    let roots: Vec<PathBuf> = user_data
        .map(|path| path.join("flatpak"))
        .into_iter()
        .chain([PathBuf::from("/var/lib/flatpak")])
        .collect();
    flatpak_player_in(&roots, bin)
}

#[cfg(target_os = "linux")]
fn player_installed(bin: &str) -> bool {
    cli_on_path(bin) || flatpak_player(bin).is_some()
}

#[cfg(target_os = "linux")]
fn player_launchers(bin: &str) -> Vec<std::path::PathBuf> {
    std::iter::once(bin.into())
        .chain(flatpak_player(bin))
        .collect()
}

/// A player's program file on Windows, from the PATH or from the folder its
/// installer uses, which is not on the PATH. This only looks for the file:
/// `vlc --version` opens a window and does not end until someone presses a key.
#[cfg(any(windows, test))]
fn windows_player_in(
    path: &[std::path::PathBuf],
    program_files: &[std::path::PathBuf],
    bin: &str,
) -> Option<std::path::PathBuf> {
    let folders: &[&str] = match bin {
        "mpv" => &[],
        "vlc" => &["VideoLAN/VLC"],
        "mpc-hc64" => &["MPC-HC", "K-Lite Codec Pack/MPC-HC64"],
        "mpc-hc" => &["MPC-HC", "K-Lite Codec Pack/MPC-HC"],
        "PotPlayerMini64" => &["DAUM/PotPlayer"],
        _ => return None,
    };
    let installed = program_files
        .iter()
        .flat_map(|root| folders.iter().map(move |folder| root.join(folder)));
    path.iter()
        .cloned()
        .chain(installed)
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join(format!("{bin}.exe")))
        .find(|program| program.is_file())
}

#[cfg(windows)]
fn windows_player(bin: &str) -> Option<std::path::PathBuf> {
    let path: Vec<_> = std::env::var_os("PATH")
        .map(|path| std::env::split_paths(&path).collect())
        .unwrap_or_default();
    let program_files: Vec<_> = ["ProgramFiles", "ProgramFiles(x86)"]
        .into_iter()
        .filter_map(std::env::var_os)
        .map(Into::into)
        .collect();
    windows_player_in(&path, &program_files, bin)
}

#[cfg(windows)]
fn player_installed(bin: &str) -> bool {
    windows_player(bin).is_some()
}

#[cfg(windows)]
fn player_launchers(bin: &str) -> Vec<std::path::PathBuf> {
    windows_player(bin).into_iter().collect()
}

/// The players looked for outside macOS, best first.
#[cfg(any(all(desktop, not(target_os = "macos")), test))]
const OTHER_PLAYERS: [&str; 5] = ["mpv", "vlc", "mpc-hc64", "mpc-hc", "PotPlayerMini64"];

/// The chosen player, then every other one the app can list, so a computer with
/// only one of them can play without a choice in Settings.
#[cfg(any(all(desktop, not(target_os = "macos")), test))]
fn other_player_order(preferred: Option<String>) -> Vec<String> {
    let mut order: Vec<String> = preferred.into_iter().filter(|p| !p.is_empty()).collect();
    for bin in OTHER_PLAYERS {
        if !order.iter().any(|chosen| chosen == bin) {
            order.push(bin.to_string());
        }
    }
    order
}

#[cfg(desktop)]
/// The external media players actually installed on this machine, so the UI can
/// offer only real choices (and pick a sensible default).
fn list_external_players_blocking() -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        let mut found: Vec<String> = MACOS_PLAYERS
            .iter()
            .filter(|app| **app == "mpv" || macos_app_installed(app))
            .map(|s| s.to_string())
            .collect();
        // mpv is often a CLI-only Homebrew install (no .app) - keep it only if
        // actually present.
        found.retain(|p| p != "mpv" || cli_on_path("mpv"));
        found
    }
    #[cfg(not(target_os = "macos"))]
    {
        OTHER_PLAYERS
            .iter()
            .filter(|b| player_installed(b))
            .map(|s| s.to_string())
            .collect()
    }
}

#[cfg(desktop)]
#[tauri::command]
async fn list_external_players() -> Vec<String> {
    tokio::task::spawn_blocking(list_external_players_blocking)
        .await
        .unwrap_or_default()
}

#[cfg(desktop)]
/// The locally-installed tunnel clients. Detection is deliberately advisory:
/// authentication and tunnel creation remain interactive user-controlled flows.
#[derive(Clone, Debug, Serialize)]
struct ToolInfo {
    installed: bool,
    version: Option<String>,
    detail: Option<String>,
}

#[cfg(desktop)]
impl ToolInfo {
    fn absent() -> Self {
        Self {
            installed: false,
            version: None,
            detail: None,
        }
    }
}

#[cfg(desktop)]
#[derive(Clone, Debug, Serialize)]
struct TunnelTools {
    cloudflared: ToolInfo,
    tailscale: ToolInfo,
}

/// Installation details used only to give the desktop Settings screen accurate
/// uninstall guidance. These helpers inspect paths only and never modify them.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AppInstallInfo {
    os: &'static str,
    format: &'static str,
    app_bundle_path: Option<String>,
    appimage_path: Option<String>,
}

fn nearest_app_bundle_ancestor(executable: &Path) -> Option<String> {
    executable
        .ancestors()
        .find(|ancestor| {
            ancestor
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with(".app"))
        })
        .map(|ancestor| ancestor.to_string_lossy().into_owned())
}

fn classify_install_format(
    os: &str,
    executable: Option<&Path>,
    appimage_path: Option<&str>,
    app_bundle_path: Option<&str>,
) -> &'static str {
    match os {
        "macos" if app_bundle_path.is_some() => "macos-app",
        "windows" => "windows",
        "linux" if appimage_path.is_some_and(|path| !path.is_empty()) => "linux-appimage",
        "linux" if executable.is_some_and(|path| path.starts_with("/usr/")) => "linux-deb",
        _ => "unknown",
    }
}

fn current_os() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "linux")]
    {
        "linux"
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        "linux"
    }
}

fn detect_app_install_info(
    os: &'static str,
    executable: Option<&Path>,
    appimage_path: Option<String>,
) -> AppInstallInfo {
    let app_bundle_path = if os == "macos" {
        executable.and_then(nearest_app_bundle_ancestor)
    } else {
        None
    };
    let format = classify_install_format(
        os,
        executable,
        appimage_path.as_deref(),
        app_bundle_path.as_deref(),
    );
    AppInstallInfo {
        os,
        format,
        app_bundle_path,
        appimage_path: if os == "linux" { appimage_path } else { None },
    }
}

#[tauri::command]
fn app_install_info() -> AppInstallInfo {
    let executable = std::env::current_exe().ok();
    let appimage_path = std::env::var("APPIMAGE").ok();
    detect_app_install_info(current_os(), executable.as_deref(), appimage_path)
}

/// Physical-pixel insets around the Android webview. Android's edge-to-edge
/// WebView does not populate CSS env(safe-area-inset-*), so the frontend asks
/// the native view for the same WindowInsets instead.
#[cfg(mobile)]
#[derive(Clone, Copy, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct MobileSafeAreaInsets {
    top: i32,
    right: i32,
    bottom: i32,
    left: i32,
}

#[cfg(target_os = "android")]
fn read_android_safe_area_insets(
    env: &mut jni::JNIEnv<'_>,
    webview: &jni::objects::JObject<'_>,
) -> jni::errors::Result<MobileSafeAreaInsets> {
    use jni::objects::JObject;

    let window_insets = env
        .call_method(
            webview,
            "getRootWindowInsets",
            "()Landroid/view/WindowInsets;",
            &[],
        )?
        .l()?;
    if env.is_same_object(&window_insets, JObject::null())? {
        return Ok(MobileSafeAreaInsets::default());
    }

    let mut insets = MobileSafeAreaInsets {
        top: env
            .call_method(&window_insets, "getSystemWindowInsetTop", "()I", &[])?
            .i()?,
        right: env
            .call_method(&window_insets, "getSystemWindowInsetRight", "()I", &[])?
            .i()?,
        bottom: env
            .call_method(&window_insets, "getSystemWindowInsetBottom", "()I", &[])?
            .i()?,
        left: env
            .call_method(&window_insets, "getSystemWindowInsetLeft", "()I", &[])?
            .i()?,
    };

    let sdk = env
        .get_static_field("android/os/Build$VERSION", "SDK_INT", "I")?
        .i()?;
    if sdk >= 28 {
        let cutout = env
            .call_method(
                &window_insets,
                "getDisplayCutout",
                "()Landroid/view/DisplayCutout;",
                &[],
            )?
            .l()?;
        if !env.is_same_object(&cutout, JObject::null())? {
            insets.top = insets.top.max(
                env.call_method(&cutout, "getSafeInsetTop", "()I", &[])?
                    .i()?,
            );
            insets.right = insets.right.max(
                env.call_method(&cutout, "getSafeInsetRight", "()I", &[])?
                    .i()?,
            );
            insets.bottom = insets.bottom.max(
                env.call_method(&cutout, "getSafeInsetBottom", "()I", &[])?
                    .i()?,
            );
            insets.left = insets.left.max(
                env.call_method(&cutout, "getSafeInsetLeft", "()I", &[])?
                    .i()?,
            );
        }
    }

    Ok(insets)
}

#[cfg(mobile)]
#[tauri::command]
async fn mobile_safe_area_insets(webview: tauri::Webview) -> MobileSafeAreaInsets {
    #[cfg(target_os = "android")]
    {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        if webview
            .with_webview(move |platform_webview| {
                platform_webview
                    .jni_handle()
                    .exec(move |env, _activity, native_webview| {
                        let insets =
                            read_android_safe_area_insets(env, native_webview).unwrap_or_default();
                        let _ = sender.send(insets);
                    });
            })
            .is_err()
        {
            return MobileSafeAreaInsets::default();
        }
        return receiver.await.unwrap_or_default();
    }

    #[cfg(not(target_os = "android"))]
    MobileSafeAreaInsets::default()
}

#[cfg(desktop)]
const TUNNEL_PROBE_TIMEOUT: Duration = Duration::from_secs(3);

#[cfg(desktop)]
/// Run a small local CLI probe without allowing an unhealthy executable to
/// stall the Tauri command indefinitely. A missing executable is normal.
fn probe_command(command: &str, args: &[&str]) -> Option<Output> {
    let mut child = without_console_window(&mut Command::new(command))
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + TUNNEL_PROBE_TIMEOUT;

    loop {
        match child.try_wait() {
            Ok(Some(_)) => return child.wait_with_output().ok(),
            Ok(None) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            Ok(None) | Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(desktop)]
fn first_version_line(output: &Output) -> Option<String> {
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    first_non_empty_line(&stdout, &stderr)
}

#[cfg(desktop)]
fn first_non_empty_line(stdout: &str, stderr: &str) -> Option<String> {
    stdout
        .lines()
        .chain(stderr.lines())
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(ToOwned::to_owned)
}

#[cfg(desktop)]
/// `Some(None)` means the executable ran successfully but did not print a
/// parseable version line, which is still an installed tool.
fn probe_version(command: &str, args: &[&str]) -> Option<Option<String>> {
    let output = probe_command(command, args)?;
    if output.status.success() {
        Some(first_version_line(&output))
    } else {
        None
    }
}

#[cfg(desktop)]
fn tailscale_detail_from_status_json(output: &Output) -> Option<String> {
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    tailscale_detail_from_status_json_text(&stdout)
}

#[cfg(desktop)]
fn tailscale_detail_from_status_json_text(status_json: &str) -> Option<String> {
    let status: serde_json::Value = serde_json::from_str(status_json).ok()?;
    let state = status.get("BackendState")?.as_str()?;
    Some(tailscale_detail_from_backend_state(state))
}

#[cfg(desktop)]
fn tailscale_detail_from_backend_state(state: &str) -> String {
    if state.eq_ignore_ascii_case("running") {
        "connected".to_string()
    } else {
        "installed, not logged in".to_string()
    }
}

#[cfg(desktop)]
fn tailscale_detail(command: &str) -> String {
    if let Some(output) = probe_command(command, &["status", "--json"]) {
        if let Some(detail) = tailscale_detail_from_status_json(&output) {
            return detail;
        }
    }
    if let Some(output) = probe_command(command, &["ip", "-4"]) {
        if output.status.success()
            && String::from_utf8_lossy(&output.stdout)
                .lines()
                .any(|line| !line.trim().is_empty())
        {
            return "connected".to_string();
        }
    }
    "installed, not logged in".to_string()
}

#[cfg(desktop)]
fn detect_tunnel_tools_blocking() -> TunnelTools {
    let cloudflared = match probe_version("cloudflared", &["--version"]) {
        Some(version) => ToolInfo {
            installed: true,
            version,
            detail: None,
        },
        None => ToolInfo::absent(),
    };

    let tailscale_probe = if let Some(version) = probe_version("tailscale", &["version"]) {
        Some(("tailscale", version))
    } else {
        #[cfg(target_os = "macos")]
        {
            let app_cli = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
            probe_version(app_cli, &["version"]).map(|version| (app_cli, version))
        }
        #[cfg(not(target_os = "macos"))]
        {
            None
        }
    };
    let tailscale = match tailscale_probe {
        Some((command, version)) => ToolInfo {
            installed: true,
            version,
            detail: Some(tailscale_detail(command)),
        },
        None => ToolInfo::absent(),
    };

    TunnelTools {
        cloudflared,
        tailscale,
    }
}

#[cfg(desktop)]
/// Detect the locally-installed tunnel clients. This detects and guides only;
/// `cloudflared tunnel login` and `tailscale up` intentionally stay interactive.
#[tauri::command]
async fn detect_tunnel_tools() -> TunnelTools {
    match tokio::task::spawn_blocking(detect_tunnel_tools_blocking).await {
        Ok(tools) => tools,
        Err(_) => TunnelTools {
            cloudflared: ToolInfo::absent(),
            tailscale: ToolInfo::absent(),
        },
    }
}

#[cfg(desktop)]
/// What to start a player with. Without a name mpv and VLC title their window
/// with the end of the address, which is the stream's private code. `start` is
/// where to begin, in seconds.
fn player_args(player: &str, url: &str, start: Option<u32>) -> Vec<String> {
    let (name, start_option) = match player {
        "mpv" => ("--force-media-title=YAWF Stream", "--start"),
        "vlc" => ("--meta-title=YAWF Stream", "--start-time"),
        _ => return vec![url.to_string()],
    };
    std::iter::once(name.to_string())
        .chain(start.map(|seconds| format!("{start_option}={seconds}")))
        .chain([url.to_string()])
        .collect()
}

/// What to give `open` for a Mac app. Only VLC and IINA can be told where to
/// begin. VLC reads that when it starts, so it gets a window of its own.
#[cfg(any(target_os = "macos", test))]
fn macos_open_args(app: &str, url: &str, start: Option<u32>) -> Vec<String> {
    let args = |list: &[&str]| list.iter().map(|arg| arg.to_string()).collect::<Vec<_>>();
    match (app, start) {
        ("VLC", Some(_)) => [
            args(&["-n", "-a", app, "--args"]),
            player_args("vlc", url, start),
        ]
        .concat(),
        ("IINA", Some(seconds)) => {
            let mut link = tauri::Url::parse("iina://open").expect("a fixed address");
            link.query_pairs_mut()
                .append_pair("url", url)
                .append_pair("mpv_start", &seconds.to_string());
            args(&["-a", app, link.as_str()])
        }
        _ => args(&["-a", app, url]),
    }
}

/// The page's position as whole seconds. Anything unusable starts at the top.
#[cfg(desktop)]
fn player_start_seconds(raw: Option<f64>) -> Option<u32> {
    raw.filter(|seconds| (1.0..=f64::from(u32::MAX)).contains(seconds))
        .map(|seconds| seconds as u32)
}

/// Every player this app can offer. The name comes from the page and is started
/// as a program, so no other one is accepted.
#[cfg(desktop)]
const KNOWN_PLAYERS: [&str; 9] = [
    "IINA",
    "VLC",
    "mpv",
    "QuickTime Player",
    "Infuse",
    "vlc",
    "mpc-hc64",
    "mpc-hc",
    "PotPlayerMini64",
];

#[cfg(desktop)]
fn known_player(preferred: Option<String>) -> Option<String> {
    preferred.filter(|name| KNOWN_PLAYERS.contains(&name.as_str()))
}

#[cfg(desktop)]
fn is_web_address(url: &str) -> bool {
    tauri::Url::parse(url).is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
}

/// A web address, or a film on this computer. A player takes text that starts
/// with a dash as an option, and some other kinds of address as a command.
#[cfg(desktop)]
fn check_player_address(url: &str) -> Result<(), String> {
    let file = Path::new(url);
    if is_web_address(url) || (file.is_absolute() && file.is_file()) {
        return Ok(());
    }
    Err("This film can't be opened in another player.".into())
}

#[cfg(desktop)]
/// Hand `url` to an external player. `preferred` (a value from
/// `list_external_players`) is tried first; otherwise the default order is used.
fn open_in_external_player_blocking(
    url: String,
    preferred: Option<String>,
    start: Option<u32>,
) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        // Preferred first (when still installed), then the default order.
        let mut order: Vec<String> = Vec::new();
        if let Some(p) = preferred.as_deref() {
            if !p.is_empty() {
                order.push(p.to_string());
            }
        }
        for app in MACOS_PLAYERS {
            if !order.iter().any(|o| o == app) {
                order.push(app.to_string());
            }
        }
        for app in &order {
            let opened = if app == "mpv" {
                // CLI mpv: spawn directly (no .app).
                Command::new("mpv")
                    .args(player_args("mpv", &url, start))
                    .spawn()
                    .is_ok()
            } else {
                Command::new("open")
                    .args(macos_open_args(app, &url, start))
                    .status()
                    .map(|s| s.success())
                    .unwrap_or(false)
            };
            if opened {
                return Ok(format!("Opened in {app}"));
            }
        }
        // The system would start a file that is a program, so this is for the web.
        if !is_web_address(&url) {
            return Err("No external player found".into());
        }
        Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok("Opened with the system default handler".into())
    }

    #[cfg(not(target_os = "macos"))]
    {
        for bin in &other_player_order(preferred) {
            let args = player_args(bin, &url, start);
            let opened = player_launchers(bin)
                .into_iter()
                .any(|launcher| Command::new(launcher).args(&args).spawn().is_ok());
            if opened {
                let name = match bin.as_str() {
                    "vlc" => "VLC",
                    "mpc-hc64" | "mpc-hc" => "MPC-HC",
                    "PotPlayerMini64" => "PotPlayer",
                    other => other,
                };
                return Ok(format!("Opened in {name}"));
            }
        }
        Err("No external player (mpv/vlc) found".into())
    }
}

#[cfg(desktop)]
#[tauri::command]
async fn open_in_external_player(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, playback_proxy::ExternalPlaybackState>,
    url: String,
    preferred: Option<String>,
    stream_authorization: Option<String>,
    start_seconds: Option<f64>,
) -> Result<String, String> {
    check_player_address(&url)?;
    let preferred = known_player(preferred);
    let lease = playback_auth::authenticated_playback_for_window(
        &window,
        &url,
        stream_authorization.as_deref(),
    )?
    .map(playback_proxy::start)
    .transpose()?;
    let handoff_url = lease
        .as_ref()
        .map(|lease| lease.url().to_string())
        .unwrap_or(url);
    let status = tokio::task::spawn_blocking(move || {
        open_in_external_player_blocking(
            handoff_url,
            preferred,
            player_start_seconds(start_seconds),
        )
    })
    .await
    .map_err(|error| error.to_string())??;
    state.set(lease);
    Ok(status)
}

/// Explorer reads its own command line and wants quotes around the path alone.
/// The usual quoting goes around the whole argument when the path has a space,
/// and Explorer then opens Documents instead. It does the same for a path with
/// forward slashes. No Windows path contains a quote.
#[cfg(any(windows, test))]
fn explorer_select_argument(path: &str) -> Result<String, String> {
    if path.contains('"') {
        return Err("The file path is not valid.".into());
    }
    Ok(format!("/select,\"{}\"", path.replace('/', "\\")))
}

#[cfg(desktop)]
/// Reveal a completed download without opening the media file. Every platform
/// command receives the path as one argument, never through a shell, and any
/// failure the system reports is returned to the webview as a normal Tauri error.
fn reveal_in_file_manager_blocking(path: String) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let status = Command::new("open")
            .args(["-R", path.as_str()])
            .status()
            .map_err(|error| error.to_string())?;
        if status.success() {
            return Ok(());
        }
        Err(format!("open -R exited with {status}"))
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        // Explorer answers 1 when it has done what was asked, and opens another
        // folder when the file is gone, so that has to be checked here.
        if !Path::new(&path).exists() {
            return Err("The file is no longer in that folder.".into());
        }
        return Command::new("explorer")
            .raw_arg(explorer_select_argument(&path)?)
            .spawn()
            .map(drop)
            .map_err(|error| error.to_string());
    }

    #[cfg(target_os = "linux")]
    {
        let directory = Path::new(&path)
            .parent()
            .filter(|directory| !directory.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        let status = Command::new("xdg-open")
            .arg(directory)
            .status()
            .map_err(|error| error.to_string())?;
        if status.success() {
            return Ok(());
        }
        return Err(format!("xdg-open exited with {status}"));
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = path;
        Err("Revealing files is not supported on this platform".to_string())
    }
}

#[cfg(desktop)]
#[tauri::command]
async fn reveal_in_file_manager(path: String) -> Result<(), String> {
    let file = Path::new(&path);
    if !file.is_absolute() || !file.exists() {
        return Err("The file is no longer in that folder.".into());
    }
    tokio::task::spawn_blocking(move || reveal_in_file_manager_blocking(path))
        .await
        .map_err(|error| error.to_string())?
}

/// macOS: the window is created `transparent: true` so the in-window player can
/// reveal a native video layer through the webview. Give the NSWindow an opaque
/// app-color background permanently. The video view lives above this background
/// and below the webview. The webview itself is made opaque separately at startup
/// and becomes transparent only for the render player's lifetime.
#[cfg(target_os = "macos")]
fn opaque_window_background<R: tauri::Runtime>(app: &tauri::AppHandle<R>) {
    use objc2_app_kit::{NSColor, NSWindow};
    use tauri::Manager;
    let Some(win) = app.webview_windows().into_values().next() else {
        return;
    };
    let Ok(ns) = win.ns_window() else { return };
    // Setup runs on the main thread; NSWindow properties must be set there.
    let ns_window: &NSWindow = unsafe { &*(ns as *const NSWindow) };
    // The default Midnight --bg-1, shared with the WKWebView fallback.
    let (red, green, blue) = render_player::APP_BASE_BACKGROUND_RGB;
    let color =
        NSColor::colorWithSRGBRed_green_blue_alpha(red / 255.0, green / 255.0, blue / 255.0, 1.0);
    ns_window.setBackgroundColor(Some(&color));
    ns_window.setOpaque(true);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // `mut` is only needed on desktop, where the cfg(desktop) block below
    // reassigns it to add the updater plugin and the desktop-only state.
    #[cfg_attr(mobile, allow(unused_mut))]
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        // Native HTTP client used by the webview (`@tauri-apps/plugin-http`) to
        // reach indexer/debrid/addon hosts without the browser CORS policy.
        .plugin(tauri_plugin_http::init())
        // Shell plugin: used from Rust to spawn the bundled mpv sidecar (P1).
        .plugin(tauri_plugin_shell::init())
        // Process plugin: lets the webview `relaunch()` the app after the
        // auto-updater downloads + installs a new version (see updater.ts).
        .plugin(tauri_plugin_process::init())
        // At-most-one in-window render-API player (v0.5). On mobile this resolves
        // to the libmpv-free stub in render_player/stub.rs.
        .manage(render_player::PlayerState::default())
        .manage(own_addresses::OwnAddresses::default());

    // State owned by the desktop-only modules above.
    #[cfg(desktop)]
    {
        builder = builder
            // Authenticated external-player handoffs use one revocable loopback
            // capability at a time, without exporting server credentials.
            .manage(playback_proxy::ExternalPlaybackState::default())
            // At-most-one mpv instance, shared across the mpv_* commands.
            .manage(player::MpvState::default())
            // At-most-one local YAWF Stream server process.
            .manage(server_host::ServerState::default())
            // All active and paused download/transcode jobs, keyed by frontend UUID.
            .manage(downloads::DownloadsState::default());
    }

    // Auto-updater is desktop-only. The JS side (web/src/lib/updater.ts) calls
    // the plugin's `check()` once on launch; releases are signed with the
    // updater keypair and published as `latest.json` on GitHub Releases.
    #[cfg(desktop)]
    {
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }

    // Android and iOS do not register the desktop player commands. Mark the
    // webview during Tauri's synchronous invoke initialization so frontend
    // routing never has to infer the target from a user agent.
    #[cfg(mobile)]
    let builder = builder.append_invoke_initialization_script(
        ";Object.defineProperty(window, '__YAWF_TAURI_MOBILE__', { value: true });",
    );

    // The user agent can look like desktop Chrome on some Android WebViews.
    // Keep this marker Android-only so iOS retains its copy-link fallback.
    #[cfg(target_os = "android")]
    let builder = builder.append_invoke_initialization_script(
        ";Object.defineProperty(window, '__YAWF_TAURI_ANDROID__', { value: true });",
    );

    let builder = builder.setup(|app| {
        #[cfg(target_os = "macos")]
        opaque_window_background(app.handle());
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
        render_player::set_initial_webview_opaque(app.handle()).map_err(std::io::Error::other)?;
        #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
        render_player::debug_log_startup();
        #[cfg(target_os = "linux")]
        page_recovery::reload_dead_page(app.handle());
        // Dev-only player smoke: DS_PLAYER_SMOKE=<url> auto-loads a stream in
        // the in-window player a few seconds after launch, so the surface can
        // be exercised without configuring indexers/debrid.
        #[cfg(all(
            debug_assertions,
            any(target_os = "macos", target_os = "windows", target_os = "linux")
        ))]
        if let Ok(url) = std::env::var("DS_PLAYER_SMOKE") {
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(4));
                if let Err(e) = render_player::create_player(
                    handle.clone(),
                    std::collections::HashMap::new(),
                    Vec::new(),
                ) {
                    eprintln!("DS_PLAYER_SMOKE create failed: {e}");
                    return;
                }
                use tauri::Manager;
                let state = handle.state::<render_player::PlayerState>();
                let guard = state.0.lock().ok();
                if let Some(p) = guard.as_ref().and_then(|g| g.as_ref()) {
                    if let Err(e) = render_player::run_mpv_command(&p.mpv, "loadfile", &[&url]) {
                        eprintln!("DS_PLAYER_SMOKE loadfile failed: {e}");
                    }
                }
                // NOTE: the video renders BEHIND the webview; unless the page
                // adds `mpv-active` on <html> (EmbeddedPlayer does), the page
                // hides it. This smoke exercises the native surface + decode
                // path; visibility is verified through the real player UI.
            });
        }
        let _ = &app;
        Ok(())
    });

    // generate_handler! cannot cfg individual entries, which is why there are
    // target-specific lists at all. scripts/check_security_decisions.mjs
    // matches each list to the cfg attribute above it, but a
    // command added here without a matching entry in permissions/*.toml fails
    // that check rather than turning into a runtime ACL denial on a device.
    #[cfg(desktop)]
    let builder = builder.invoke_handler(tauri::generate_handler![
        open_in_external_player,
        list_external_players,
        detect_tunnel_tools,
        reveal_in_file_manager,
        app_install_info,
        player::mpv_play,
        player::mpv_pause,
        player::mpv_resume,
        player::mpv_seek,
        player::mpv_get_position,
        player::mpv_stop,
        render_player::player_init,
        render_player::player_load,
        render_player::player_command,
        render_player::player_set_property,
        render_player::player_get_property,
        render_player::player_add_subtitle,
        render_player::player_set_audio_passthrough,
        render_player::player_set_hdr_policy,
        render_player::player_set_video_margin,
        render_player::player_set_rect,
        render_player::player_destroy,
        keychain::keychain_get,
        keychain::keychain_set,
        keychain::keychain_delete,
        server_host::desktop_server_status,
        server_host::desktop_server_start,
        server_host::desktop_server_stop,
        downloads::download_start,
        downloads::download_pause,
        downloads::download_resume,
        downloads::download_cancel,
        downloads::download_force_stop,
        downloads::transcode_start,
        downloads::transcode_cancel,
        downloads::downloads_ffmpeg_available,
        downloads::downloads_default_dir,
        downloads::downloads_available_space,
        downloads::download_delete_file,
        save_export::save_to_downloads,
        cast::cast_discover,
        cast::cast_load,
        cast::cast_control,
        cast::cast_status,
        cast::cast_set_volume,
        own_addresses::allow_own_address,
    ]);

    // Android: the desktop-only modules are not compiled in there at all.
    #[cfg(target_os = "android")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        app_install_info,
        mobile_safe_area_insets,
        mobile_external_player::mobile_open_external_player,
        mobile_android_update::mobile_check_android_updates,
        render_player::player_init,
        render_player::player_load,
        render_player::player_command,
        render_player::player_set_property,
        render_player::player_get_property,
        render_player::player_add_subtitle,
        render_player::player_set_audio_passthrough,
        render_player::player_set_hdr_policy,
        render_player::player_set_video_margin,
        render_player::player_set_rect,
        render_player::player_destroy,
        cast::cast_discover,
        cast::cast_load,
        cast::cast_control,
        cast::cast_status,
        cast::cast_set_volume,
        own_addresses::allow_own_address,
    ]);

    // iOS uses the shared mobile commands but does not register Android's
    // ACTION_VIEW chooser. Its Android-only capability therefore has no iOS
    // grant and no dormant iOS handler.
    #[cfg(target_os = "ios")]
    let builder = builder.invoke_handler(tauri::generate_handler![
        app_install_info,
        mobile_safe_area_insets,
        render_player::player_init,
        render_player::player_load,
        render_player::player_command,
        render_player::player_set_property,
        render_player::player_get_property,
        render_player::player_add_subtitle,
        render_player::player_set_audio_passthrough,
        render_player::player_set_hdr_policy,
        render_player::player_set_video_margin,
        render_player::player_set_rect,
        render_player::player_destroy,
        cast::cast_discover,
        cast::cast_load,
        cast::cast_control,
        cast::cast_status,
        cast::cast_set_volume,
        own_addresses::allow_own_address,
    ]);

    #[cfg(target_os = "android")]
    {
        let app = builder
            .build(tauri::generate_context!())
            .expect("error while running tauri application");
        let mut exit_policy = android_exit_policy::NormalExitPolicy::default();
        app.run(move |app, event| match event {
            tauri::RunEvent::ExitRequested { code, .. } => {
                // No product handler currently prevents exit. Future calls to
                // api.prevent_exit() MUST also call exit_policy.exit_prevented();
                // Tauri exposes no observed prevention flag for this callback.
                exit_policy.exit_requested(code);
                #[cfg(feature = "android-lifecycle-probe")]
                match code {
                    None => android_exit_policy::lifecycle_probe(
                        c"request_none pid=%d status=%d",
                        libc::EXIT_SUCCESS,
                    ),
                    Some(code) => {
                        android_exit_policy::lifecycle_probe(c"request_some pid=%d code=%d", code)
                    }
                }
            }
            tauri::RunEvent::Exit => {
                #[cfg(feature = "android-lifecycle-probe")]
                android_exit_policy::lifecycle_probe(c"exit_event pid=%d reserved=%d", 0);
                if exit_policy.take_normal_exit() {
                    // Tauri invokes this callback before its own cleanup. Consume
                    // eligibility first, then perform the same public cleanup once.
                    #[cfg(feature = "android-lifecycle-probe")]
                    android_exit_policy::lifecycle_probe(
                        c"before_cleanup pid=%d status=%d",
                        libc::EXIT_SUCCESS,
                    );
                    app.cleanup_before_exit();
                    #[cfg(feature = "android-lifecycle-probe")]
                    {
                        android_exit_policy::lifecycle_probe(
                            c"after_cleanup pid=%d status=%d",
                            libc::EXIT_SUCCESS,
                        );
                        android_exit_policy::lifecycle_probe(
                            c"termination_next pid=%d status=%d",
                            libc::EXIT_SUCCESS,
                        );
                    }
                    // Android request codes finish the Activity, not select the
                    // process status. Skip atexit destructors only for accepted
                    // final exits, with no further Tauri API use. Restarts stay
                    // framework-owned and never enter this path.
                    unsafe { libc::_exit(libc::EXIT_SUCCESS) }
                }
            }
            _ => {}
        });
    }

    #[cfg(not(target_os = "android"))]
    {
        let app = builder
            .build(tauri::generate_context!())
            .expect("error while running tauri application");
        // Windows open in `run`, so this comes first. If it fails, the app still
        // opens and the next start tries again.
        #[cfg(windows)]
        if let Ok(app_data) = tauri::Manager::path(&app).app_local_data_dir() {
            let version = app.package_info().version.to_string();
            let _ = saved_app_worker::remove_once(&app_data, &version, Duration::from_secs(5));
        }
        app.run(|_, _| {});
    }
}

#[cfg(test)]
mod tests {
    use super::{
        check_player_address, classify_install_format, detect_app_install_info,
        explorer_select_argument, flatpak_player_in, known_player, macos_open_args,
        nearest_app_bundle_ancestor, other_player_order, player_args, player_start_seconds,
        windows_player_in, KNOWN_PLAYERS, OTHER_PLAYERS,
    };
    use std::path::Path;

    #[test]
    fn explorer_gets_quotes_around_the_path_only() {
        assert_eq!(
            explorer_select_argument(r"C:\Users\me\Videos\YAWF Stream\A Film.mkv").unwrap(),
            r#"/select,"C:\Users\me\Videos\YAWF Stream\A Film.mkv""#
        );
        assert_eq!(
            explorer_select_argument("D:/Films/A Film.mkv").unwrap(),
            r#"/select,"D:\Films\A Film.mkv""#
        );
        assert!(explorer_select_argument(r#"C:\a" /root,"C:\b"#).is_err());
    }

    #[test]
    fn other_players_show_a_name_instead_of_the_stream_code() {
        let url = "http://127.0.0.1:1/api/external-stream/code";
        assert_eq!(
            player_args("mpv", url, None),
            ["--force-media-title=YAWF Stream", url]
        );
        assert_eq!(
            player_args("vlc", url, None),
            ["--meta-title=YAWF Stream", url]
        );
        assert_eq!(player_args("mpc-hc64", url, Some(84)), [url]);
    }

    #[test]
    fn other_players_start_where_the_film_was() {
        let url = "http://127.0.0.1:1/api/external-stream/code?a=1&b=2";
        assert_eq!(player_args("mpv", url, Some(84))[1..], ["--start=84", url]);
        assert_eq!(
            player_args("vlc", url, Some(84))[1..],
            ["--start-time=84", url]
        );
        assert_eq!(
            macos_open_args("VLC", url, Some(84)),
            [
                "-n",
                "-a",
                "VLC",
                "--args",
                "--meta-title=YAWF Stream",
                "--start-time=84",
                url
            ]
        );
        assert_eq!(
            macos_open_args("IINA", url, Some(84)),
            [
                "-a",
                "IINA",
                "iina://open?url=http%3A%2F%2F127.0.0.1%3A1%2Fapi%2Fexternal-stream%2Fcode%3Fa%3D1%26b%3D2&mpv_start=84"
            ]
        );
        for (app, start) in [("VLC", None), ("IINA", None), ("Infuse", Some(84))] {
            assert_eq!(macos_open_args(app, url, start), ["-a", app, url]);
        }
    }

    #[test]
    fn an_unusable_start_time_is_left_out() {
        assert_eq!(player_start_seconds(Some(84.9)), Some(84));
        for raw in [
            None,
            Some(0.4),
            Some(-3.0),
            Some(f64::NAN),
            Some(f64::INFINITY),
        ] {
            assert_eq!(player_start_seconds(raw), None);
        }
    }

    #[test]
    fn finds_players_installed_with_flatpak() {
        let root = std::env::temp_dir().join(format!("yawf-flatpak-{}", std::process::id()));
        let (user, system) = (root.join("user"), root.join("system"));
        for (place, app) in [
            (&user, "org.videolan.VLC"),
            (&system, "org.videolan.VLC"),
            (&system, "io.mpv.Mpv"),
        ] {
            std::fs::create_dir_all(place.join("exports/bin")).unwrap();
            std::fs::write(place.join("exports/bin").join(app), "").unwrap();
        }
        let roots = [user.clone(), system.clone()];
        assert_eq!(
            flatpak_player_in(&roots, "vlc"),
            Some(user.join("exports/bin/org.videolan.VLC"))
        );
        assert_eq!(
            flatpak_player_in(&roots, "mpv"),
            Some(system.join("exports/bin/io.mpv.Mpv"))
        );
        assert_eq!(flatpak_player_in(&roots, "mpc-hc"), None);
        assert_eq!(flatpak_player_in(&[user], "mpv"), None);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_page_can_only_start_a_player_this_app_offers() {
        for name in KNOWN_PLAYERS {
            assert_eq!(known_player(Some(name.into())), Some(name.into()));
        }
        for name in ["sh", "Terminal", "/tmp/film", "../mpv", "mpv ", ""] {
            assert_eq!(known_player(Some(name.into())), None, "{name}");
        }
        assert_eq!(known_player(None), None);
    }

    #[test]
    fn a_player_gets_a_web_address_or_a_film_on_this_computer() {
        let film = std::env::temp_dir().join(format!("yawf-film-{}.mkv", std::process::id()));
        std::fs::write(&film, "").unwrap();
        for url in [
            "https://example.test/film.mkv",
            "http://127.0.0.1:1/api/external-stream/code",
            film.to_str().unwrap(),
        ] {
            assert_eq!(check_player_address(url), Ok(()), "{url}");
        }
        std::fs::remove_file(&film).unwrap();
        for url in [
            "--script=/tmp/film.lua",
            "-",
            "",
            "film.mkv",
            "file:///tmp/film.command",
            "javascript:alert(1)",
            film.to_str().unwrap(),
        ] {
            assert!(check_player_address(url).is_err(), "{url}");
        }
    }

    #[test]
    fn tries_every_listed_player_after_the_chosen_one() {
        assert_eq!(other_player_order(None), OTHER_PLAYERS);
        assert_eq!(other_player_order(Some(String::new())), OTHER_PLAYERS);
        assert_eq!(
            other_player_order(Some("mpc-hc64".into())),
            ["mpc-hc64", "mpv", "vlc", "mpc-hc", "PotPlayerMini64"]
        );
    }

    #[test]
    fn finds_windows_players_without_running_them() {
        let root = std::env::temp_dir().join(format!("yawf-players-{}", std::process::id()));
        let (on_path, programs) = (root.join("path"), root.join("programs"));
        let add = |folder: &Path, file: &str| {
            std::fs::create_dir_all(folder).unwrap();
            std::fs::write(folder.join(file), "").unwrap();
        };
        add(&programs.join("VideoLAN/VLC"), "vlc.exe");
        add(&programs.join("Other"), "other.exe");
        add(&on_path, "mpv.exe");
        let path = [on_path.clone()];
        let program_files = [programs.clone()];
        let find = |bin: &str| windows_player_in(&path, &program_files, bin);

        assert_eq!(find("mpv"), Some(on_path.join("mpv.exe")));
        assert_eq!(find("vlc"), Some(programs.join("VideoLAN/VLC/vlc.exe")));
        assert_eq!(find("mpc-hc64"), None);
        assert_eq!(find("PotPlayerMini64"), None);

        // The PATH comes first, and only a known player is ever started.
        add(&on_path, "vlc.exe");
        assert_eq!(find("vlc"), Some(on_path.join("vlc.exe")));
        let other = programs.join("Other/other");
        assert_eq!(find(other.to_str().unwrap()), None);

        // A relative folder depends on where the app was started.
        assert_eq!(windows_player_in(&["".into()], &[], "vlc"), None);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn finds_the_nearest_macos_app_bundle_ancestor() {
        let executable = Path::new("/Applications/YAWF Stream.app/Contents/MacOS/debridstreamer");
        assert_eq!(
            nearest_app_bundle_ancestor(executable).as_deref(),
            Some("/Applications/YAWF Stream.app")
        );
        assert_eq!(
            nearest_app_bundle_ancestor(Path::new("/usr/local/bin/debridstreamer")),
            None
        );
    }

    #[test]
    fn classifies_install_formats_from_paths_and_appimage() {
        assert_eq!(
            classify_install_format(
                "macos",
                Some(Path::new(
                    "/Applications/YAWF Stream.app/Contents/MacOS/debridstreamer"
                )),
                None,
                Some("/Applications/YAWF Stream.app"),
            ),
            "macos-app"
        );
        assert_eq!(
            classify_install_format("windows", None, None, None),
            "windows"
        );
        assert_eq!(
            classify_install_format(
                "linux",
                Some(Path::new("/tmp/YAWF.Stream")),
                Some("/tmp/YAWF.Stream_amd64.AppImage"),
                None
            ),
            "linux-appimage"
        );
        assert_eq!(
            classify_install_format(
                "linux",
                Some(Path::new("/usr/bin/debridstreamer")),
                None,
                None
            ),
            "linux-deb"
        );
        assert_eq!(
            classify_install_format("linux", Some(Path::new("/opt/debridstreamer")), None, None),
            "unknown"
        );
    }

    #[test]
    fn reports_only_platform_relevant_paths() {
        let info = detect_app_install_info(
            "linux",
            Some(Path::new("/usr/bin/debridstreamer")),
            Some("/tmp/YAWF.Stream_amd64.AppImage".to_string()),
        );
        assert_eq!(info.format, "linux-appimage");
        assert_eq!(info.app_bundle_path, None);
        assert_eq!(
            info.appimage_path.as_deref(),
            Some("/tmp/YAWF.Stream_amd64.AppImage")
        );
    }
}

#[cfg(test)]
mod tunnel_tool_tests {
    use super::{
        first_non_empty_line, tailscale_detail_from_backend_state,
        tailscale_detail_from_status_json_text,
    };

    #[test]
    fn version_line_prefers_stdout_and_trims_whitespace() {
        assert_eq!(
            first_non_empty_line("\n cloudflared version 2026.1.0 \n", "fallback"),
            Some("cloudflared version 2026.1.0".to_string())
        );
    }

    #[test]
    fn version_line_uses_stderr_when_stdout_is_empty() {
        assert_eq!(
            first_non_empty_line("", "\n1.82.0\n"),
            Some("1.82.0".to_string())
        );
    }

    #[test]
    fn tailscale_backend_state_is_human_readable() {
        assert_eq!(tailscale_detail_from_backend_state("Running"), "connected");
        assert_eq!(
            tailscale_detail_from_backend_state("NeedsLogin"),
            "installed, not logged in"
        );
    }

    #[test]
    fn tailscale_status_json_is_interpreted_without_panicking() {
        assert_eq!(
            tailscale_detail_from_status_json_text(r#"{"BackendState":"Running"}"#),
            Some("connected".to_string())
        );
        assert_eq!(tailscale_detail_from_status_json_text("not json"), None);
    }
}
