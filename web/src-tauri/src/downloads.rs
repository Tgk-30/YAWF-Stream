use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs;
use std::io::SeekFrom;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Component, Path, PathBuf};
use std::process::{Command as StdCommand, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use futures_util::future::{AbortHandle, Abortable};
use futures_util::StreamExt;
use reqwest::header::{
    HeaderMap, HeaderName, HeaderValue, ACCEPT_ENCODING, CONTENT_LENGTH, CONTENT_RANGE, RANGE,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader, BufWriter};
use tokio::process::Command;

const PROGRESS_INTERVAL: Duration = Duration::from_millis(500);
const PROGRESS_BYTES: u64 = 1024 * 1024;
const DOWNLOAD_BUFFER_CAPACITY: usize = 1024 * 1024;
const DOWNLOAD_FREE_SPACE_RESERVE_BYTES: u64 = 128 * 1024 * 1024;
const DELETE_RETRY_INTERVAL: Duration = Duration::from_millis(50);
const DELETE_RETRIES: usize = 20;

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadStartArgs {
    job_id: String,
    url: String,
    #[serde(default)]
    headers: HashMap<String, String>,
    dest_path: String,
    #[serde(default)]
    resume_from_existing: bool,
    #[serde(default)]
    reserve_output_copy: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum TranscodeProfile {
    Remux,
    H265,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscodeStartArgs {
    job_id: String,
    input_path: String,
    output_path: String,
    keep_audio_langs: Vec<String>,
    keep_sub_langs: Vec<String>,
    profile: TranscodeProfile,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DownloadProgress {
    job_id: String,
    phase: &'static str,
    bytes_done: u64,
    bytes_total: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    percent: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    speed_bps: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    output_path: Option<String>,
}

#[derive(Clone)]
enum JobSpec {
    Download(DownloadStartArgs),
    Transcode {
        input_path: String,
        output_path: String,
    },
}

struct JobHandle {
    generation: u64,
    abort: Option<AbortHandle>,
    spec: JobSpec,
    last_done: Arc<AtomicU64>,
}

#[derive(Default)]
pub struct DownloadsState {
    jobs: Mutex<HashMap<String, JobHandle>>,
    next_generation: AtomicU64,
}

impl DownloadsState {
    fn generation(&self) -> u64 {
        self.next_generation.fetch_add(1, Ordering::Relaxed) + 1
    }
}

fn progress(
    job_id: &str,
    phase: &'static str,
    bytes_done: u64,
    bytes_total: Option<u64>,
) -> DownloadProgress {
    DownloadProgress {
        job_id: job_id.to_string(),
        phase,
        bytes_done,
        bytes_total,
        percent: None,
        speed_bps: None,
        error: None,
        output_path: None,
    }
}

/// Transcode progress. ffmpeg reports a position in time, not bytes, and the
/// output size is unknown until it finishes - so the transcode reports a
/// percentage on its own field and leaves the byte counters alone. They keep
/// the download phase's real values.
fn transcode_progress(job_id: &str, phase: &'static str, percent: u8) -> DownloadProgress {
    DownloadProgress {
        job_id: job_id.to_string(),
        phase,
        bytes_done: 0,
        bytes_total: None,
        speed_bps: None,
        error: None,
        output_path: None,
        percent: Some(percent),
    }
}

fn should_emit_download_progress(elapsed: Duration, bytes_since_emit: u64) -> bool {
    elapsed >= PROGRESS_INTERVAL || bytes_since_emit >= PROGRESS_BYTES
}

fn emit_progress_if_current<R: Runtime>(
    app: &AppHandle<R>,
    generation: u64,
    payload: DownloadProgress,
) {
    let current = app
        .state::<DownloadsState>()
        .jobs
        .lock()
        .map(|jobs| {
            jobs.get(&payload.job_id)
                .map(|job| job.generation == generation)
                .unwrap_or(false)
        })
        .unwrap_or(false);
    if current {
        let _ = app.emit("download-progress", payload);
    }
}

fn finish_if_current<R: Runtime>(app: &AppHandle<R>, generation: u64, payload: DownloadProgress) {
    let should_emit = app
        .state::<DownloadsState>()
        .jobs
        .lock()
        .map(|mut jobs| {
            let current = jobs
                .get(&payload.job_id)
                .map(|job| job.generation == generation)
                .unwrap_or(false);
            if current {
                jobs.remove(&payload.job_id);
            }
            current
        })
        .unwrap_or(false);
    if should_emit {
        let _ = app.emit("download-progress", payload);
    }
}

/// Reject a filesystem target that is not absolute or that escapes its
/// directory through a `..` component. Paths arrive over the IPC boundary, so
/// this keeps a hostile `destPath`/`outputPath` from writing outside the
/// downloads folder even though the caller supplies the base directory.
fn validate_confined_path(path: &str, label: &str) -> Result<(), String> {
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err(format!("{label} must be absolute."));
    }
    if path
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err(format!(
            "{label} must not contain parent-directory (..) segments."
        ));
    }
    Ok(())
}

fn validate_download_args(args: &DownloadStartArgs) -> Result<(), String> {
    if args.job_id.trim().is_empty() {
        return Err("jobId must not be empty.".to_string());
    }
    if args.url.trim().is_empty() {
        return Err("url must not be empty.".to_string());
    }
    validate_confined_path(&args.dest_path, "destPath")?;
    Ok(())
}

fn spawn_download_worker<R: Runtime>(
    app: AppHandle<R>,
    args: DownloadStartArgs,
    generation: u64,
    offset: u64,
    last_done: Arc<AtomicU64>,
    registration: futures_util::future::AbortRegistration,
) {
    tauri::async_runtime::spawn(async move {
        let worker = async {
            let result =
                transfer_download(&app, &args, generation, offset, Arc::clone(&last_done)).await;
            match result {
                Ok((bytes_done, bytes_total)) => {
                    let mut terminal = progress(&args.job_id, "completed", bytes_done, bytes_total);
                    terminal.output_path = Some(args.dest_path.clone());
                    finish_if_current(&app, generation, terminal);
                }
                Err(error) => {
                    let mut terminal = progress(
                        &args.job_id,
                        "failed",
                        last_done.load(Ordering::Relaxed),
                        None,
                    );
                    terminal.error = Some(error);
                    finish_if_current(&app, generation, terminal);
                }
            }
        };
        let _ = Abortable::new(worker, registration).await;
    });
}

fn insert_download_job<R: Runtime>(
    app: AppHandle<R>,
    state: &DownloadsState,
    args: DownloadStartArgs,
    offset: u64,
    last_done: Arc<AtomicU64>,
) -> Result<(), String> {
    let generation = state.generation();
    let (abort, registration) = AbortHandle::new_pair();
    {
        let mut jobs = state.jobs.lock().map_err(|e| e.to_string())?;
        if jobs.contains_key(&args.job_id) {
            return Err(format!("A job with id {} already exists.", args.job_id));
        }
        jobs.insert(
            args.job_id.clone(),
            JobHandle {
                generation,
                abort: Some(abort),
                spec: JobSpec::Download(args.clone()),
                last_done: Arc::clone(&last_done),
            },
        );
    }
    spawn_download_worker(app, args, generation, offset, last_done, registration);
    Ok(())
}

#[tauri::command]
pub fn download_start<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DownloadsState>,
    args: DownloadStartArgs,
) -> Result<(), String> {
    validate_download_args(&args)?;
    // A recovered durable queue can explicitly resume an existing partial file
    // after an app restart. Fresh jobs still start from zero, so a stale file is
    // never appended to by accident.
    let offset = if args.resume_from_existing {
        fs::metadata(&args.dest_path)
            .map(|metadata| metadata.len())
            .unwrap_or(0)
    } else {
        0
    };
    let last_done = Arc::new(AtomicU64::new(offset));
    insert_download_job(app, &state, args, offset, last_done)
}

#[tauri::command]
pub fn download_pause(state: State<'_, DownloadsState>, job_id: String) -> Result<(), String> {
    let abort = {
        let mut jobs = state.jobs.lock().map_err(|e| e.to_string())?;
        let Some(job) = jobs.get_mut(&job_id) else {
            return Ok(());
        };
        if !matches!(&job.spec, JobSpec::Download(_)) {
            return Err(format!("Job {job_id} is not a download."));
        }
        if job.abort.is_none() {
            return Ok(());
        }
        job.generation = state.generation();
        job.abort.take()
    };
    if let Some(abort) = abort {
        abort.abort();
    }
    Ok(())
}

#[tauri::command]
pub fn download_resume<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DownloadsState>,
    job_id: String,
) -> Result<(), String> {
    let (args, last_done, generation, registration) = {
        let mut jobs = state.jobs.lock().map_err(|e| e.to_string())?;
        let job = jobs
            .get_mut(&job_id)
            .ok_or_else(|| format!("Download job {job_id} was not found."))?;
        let JobSpec::Download(args) = &job.spec else {
            return Err(format!("Job {job_id} is not a download."));
        };
        if job.abort.is_some() {
            return Err(format!("Download job {job_id} is already running."));
        }
        let args = args.clone();
        let last_done = Arc::clone(&job.last_done);
        let generation = state.generation();
        let (abort, registration) = AbortHandle::new_pair();
        job.generation = generation;
        job.abort = Some(abort);
        (args, last_done, generation, registration)
    };

    let offset = fs::metadata(&args.dest_path).map(|m| m.len()).unwrap_or(0);
    last_done.store(offset, Ordering::Relaxed);
    spawn_download_worker(app, args, generation, offset, last_done, registration);
    Ok(())
}

#[tauri::command]
pub async fn download_cancel<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DownloadsState>,
    job_id: String,
) -> Result<(), String> {
    let job = {
        let mut jobs = state.jobs.lock().map_err(|e| e.to_string())?;
        let Some(job) = jobs.get(&job_id) else {
            return Ok(());
        };
        let is_download = matches!(&job.spec, JobSpec::Download(_));
        if !is_download {
            return Err(format!("Job {job_id} is not a download."));
        }
        jobs.remove(&job_id).expect("download job checked above")
    };

    if let Some(abort) = job.abort {
        abort.abort();
    }
    let JobSpec::Download(args) = job.spec else {
        unreachable!("download job checked above");
    };
    let bytes_done = fs::metadata(&args.dest_path)
        .map(|metadata| metadata.len())
        .unwrap_or_else(|_| job.last_done.load(Ordering::Relaxed));
    if let Err(error) = remove_partial_file(Path::new(&args.dest_path)).await {
        let message = format!("Failed to remove partial download: {error}");
        let mut terminal = progress(&job_id, "failed", bytes_done, None);
        terminal.error = Some(message.clone());
        let _ = app.emit("download-progress", terminal);
        return Err(message);
    }
    let _ = app.emit(
        "download-progress",
        progress(&job_id, "canceled", bytes_done, None),
    );
    Ok(())
}

async fn remove_partial_file(path: &Path) -> Result<(), std::io::Error> {
    for attempt in 0..DELETE_RETRIES {
        match tokio::fs::remove_file(path).await {
            Ok(()) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(error)
                if error.kind() == std::io::ErrorKind::PermissionDenied
                    && attempt + 1 < DELETE_RETRIES =>
            {
                tokio::time::sleep(DELETE_RETRY_INTERVAL).await;
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

/// Describe a failed request by server name only. A resolved debrid link is
/// private from its path on, not just in its query, and this text reaches the
/// Downloads list and exported diagnostics. reqwest's own `Display` appends the
/// full URL, so the error is never formatted directly; its transport cause does
/// not carry the URL.
fn redact_reqwest_error(context: &str, error: &reqwest::Error) -> String {
    let host = error
        .url()
        .and_then(|url| url.host_str())
        .unwrap_or("the download server");
    // The queue retries by itself when it reads "connection" or "timed out".
    if error.is_timeout() {
        return format!("{context}. The connection to {host} timed out.");
    }
    if error.is_connect() {
        return format!("{context}. No connection to {host}.");
    }
    let mut message = format!("{context} from {host}");
    if let Some(source) = std::error::Error::source(error) {
        message.push_str(&format!(": {source}"));
    }
    message
}

async fn transfer_download<R: Runtime>(
    app: &AppHandle<R>,
    args: &DownloadStartArgs,
    generation: u64,
    requested_offset: u64,
    last_done: Arc<AtomicU64>,
) -> Result<(u64, Option<u64>), String> {
    let dest = Path::new(&args.dest_path);
    if let Some(parent) = dest.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Failed to create download directory: {e}"))?;
    }

    let mut headers = HeaderMap::new();
    for (name, value) in &args.headers {
        let name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|e| format!("Invalid request header name: {e}"))?;
        let value = HeaderValue::from_str(value)
            .map_err(|e| format!("Invalid request header value: {e}"))?;
        headers.insert(name, value);
    }
    headers.insert(ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    if requested_offset > 0 {
        headers.insert(
            RANGE,
            HeaderValue::from_str(&format!("bytes={requested_offset}-"))
                .map_err(|e| e.to_string())?,
        );
    }

    let response = reqwest::Client::new()
        .get(&args.url)
        .headers(headers)
        .send()
        .await
        .map_err(|e| redact_reqwest_error("Download request failed", &e))?;
    let status = response.status();
    if status == reqwest::StatusCode::RANGE_NOT_SATISFIABLE {
        let total = response
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
            .and_then(parse_unsatisfied_total);
        if total == Some(requested_offset) {
            return Ok((requested_offset, total));
        }
    }
    if !status.is_success() {
        return Err(format!("Download server returned HTTP {status}."));
    }

    let append = requested_offset > 0 && status == reqwest::StatusCode::PARTIAL_CONTENT;
    if append {
        let response_offset = response
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
            .and_then(parse_content_range_start);
        if response_offset != Some(requested_offset) {
            return Err("Download server returned an invalid Content-Range.".to_string());
        }
    }
    let offset = if append { requested_offset } else { 0 };
    let bytes_total = response
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .map(|length| offset.saturating_add(length));
    if let Some(content_length) = response
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
    {
        let working_space = if args.reserve_output_copy {
            offset.saturating_add(content_length)
        } else {
            DOWNLOAD_FREE_SPACE_RESERVE_BYTES
        };
        let required = content_length.saturating_add(working_space);
        let probe = dest.parent().unwrap_or(dest);
        if let Ok(available) = fs2::available_space(probe) {
            if available < required {
                return Err(format!(
                    "Not enough free disk space to finish this download. At least {} bytes are required, including working space.",
                    required
                ));
            }
        }
    }

    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(offset == 0)
        .open(dest)
        .await
        .map_err(|e| download_io_error("Failed to open download destination", &e))?;
    // Positioned writes (seek to the resume offset) rather than O_APPEND: if a
    // just-paused worker races one final chunk past cooperative abort while a
    // resumed worker is running, both write the same bytes at the same offsets,
    // so the file can never be corrupted by interleaved appends.
    if offset > 0 {
        file.seek(SeekFrom::Start(offset))
            .await
            .map_err(|e| format!("Failed to seek download destination: {e}"))?;
    }
    let mut file = BufWriter::with_capacity(DOWNLOAD_BUFFER_CAPACITY, file);
    let mut stream = response.bytes_stream();
    let mut bytes_done = offset;
    last_done.store(bytes_done, Ordering::Relaxed);
    let mut last_emit = Instant::now();
    let mut last_emit_bytes = bytes_done;

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| redact_reqwest_error("Download stream failed", &e))?;
        file.write_all(&chunk)
            .await
            .map_err(|e| download_io_error("Failed to write download", &e))?;
        bytes_done = bytes_done.saturating_add(chunk.len() as u64);
        last_done.store(bytes_done, Ordering::Relaxed);

        let elapsed = last_emit.elapsed();
        let delta = bytes_done.saturating_sub(last_emit_bytes);
        if should_emit_download_progress(elapsed, delta) {
            file.flush()
                .await
                .map_err(|e| download_io_error("Failed to flush download", &e))?;
            let mut payload = progress(&args.job_id, "downloading", bytes_done, bytes_total);
            if elapsed.as_secs_f64() > 0.0 {
                payload.speed_bps = Some((delta as f64 / elapsed.as_secs_f64()) as u64);
            }
            emit_progress_if_current(app, generation, payload);
            last_emit = Instant::now();
            last_emit_bytes = bytes_done;
        }
    }
    file.flush()
        .await
        .map_err(|e| download_io_error("Failed to flush download", &e))?;
    Ok((bytes_done, bytes_total))
}

fn download_io_error(context: &str, error: &std::io::Error) -> String {
    if matches!(error.raw_os_error(), Some(28 | 112)) {
        return "Not enough free disk space to finish this download. Free space or choose another downloads folder, then retry.".to_string();
    }
    format!("{context}: {error}")
}

fn parse_unsatisfied_total(value: &str) -> Option<u64> {
    value.strip_prefix("bytes */")?.parse().ok()
}

fn parse_content_range_start(value: &str) -> Option<u64> {
    value
        .strip_prefix("bytes ")?
        .split('-')
        .next()?
        .parse()
        .ok()
}

fn ffmpeg_layout() -> Option<(&'static str, &'static str, &'static str)> {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => Some(("darwin-arm64", "ffmpeg", "ffprobe")),
        ("macos", "x86_64") => Some(("darwin-x64", "ffmpeg", "ffprobe")),
        ("linux", "aarch64") => Some(("linux-arm64", "ffmpeg", "ffprobe")),
        ("linux", "x86_64") => Some(("linux-x64", "ffmpeg", "ffprobe")),
        ("windows", "aarch64") => Some(("win-arm64", "ffmpeg.exe", "ffprobe.exe")),
        ("windows", "x86_64") => Some(("win-x64", "ffmpeg.exe", "ffprobe.exe")),
        _ => None,
    }
}

fn ffmpeg_resource_dirs<R: Runtime>(app: &AppHandle<R>) -> Vec<PathBuf> {
    app.path()
        .resource_dir()
        .map(|resource_dir| {
            vec![
                resource_dir.join("ffmpeg"),
                resource_dir.join("resources").join("ffmpeg"),
            ]
        })
        .unwrap_or_default()
}

fn bundled_tool_path<R: Runtime>(app: &AppHandle<R>, tool: &str) -> Option<PathBuf> {
    let (platform, ffmpeg_name, ffprobe_name) = ffmpeg_layout()?;
    let file_name = match tool {
        "ffmpeg" => ffmpeg_name,
        "ffprobe" => ffprobe_name,
        _ => return None,
    };
    for root in ffmpeg_resource_dirs(app) {
        let candidate = root.join(platform).join(file_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn materialized_tool_path<R: Runtime>(
    app: &AppHandle<R>,
    tool: &str,
    bundled: &Path,
) -> Result<PathBuf, String> {
    let (platform, ffmpeg_name, ffprobe_name) =
        ffmpeg_layout().ok_or_else(|| "Unsupported ffmpeg platform.".to_string())?;
    let file_name = if tool == "ffmpeg" {
        ffmpeg_name
    } else {
        ffprobe_name
    };
    let dest_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("downloads")
        .join("ffmpeg")
        .join(platform);
    let dest = dest_dir.join(file_name);
    let should_copy = match (fs::metadata(bundled), fs::metadata(&dest)) {
        (Ok(source), Ok(existing)) => source.len() != existing.len(),
        (Ok(_), Err(_)) => true,
        (Err(error), _) => return Err(format!("Failed to inspect bundled {tool}: {error}")),
    };
    if should_copy {
        fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
        fs::copy(bundled, &dest)
            .map_err(|e| format!("Failed to materialize bundled {tool}: {e}"))?;
    }
    #[cfg(unix)]
    {
        let mut permissions = fs::metadata(&dest)
            .map_err(|e| e.to_string())?
            .permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&dest, permissions).map_err(|e| e.to_string())?;
    }
    Ok(dest)
}

/// The macOS tools load their libraries from a folder relative to themselves
/// (`Contents/Frameworks`), so a copy anywhere else cannot start. Only copy a
/// tool out when the package dropped its permission to run.
fn runs_in_place(tool: &Path) -> bool {
    #[cfg(unix)]
    {
        fs::metadata(tool)
            .map(|metadata| metadata.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
    }
    #[cfg(not(unix))]
    {
        tool.is_file()
    }
}

fn executable_path<R: Runtime>(app: &AppHandle<R>, tool: &str) -> Result<PathBuf, String> {
    if let Some(bundled) = bundled_tool_path(app, tool) {
        if runs_in_place(&bundled) {
            return Ok(bundled);
        }
        materialized_tool_path(app, tool, &bundled)
    } else {
        Ok(PathBuf::from(tool))
    }
}

/// The folder with the packaged ffmpeg and ffprobe, for the server this app can
/// host. None when the package has no pair for this computer.
pub(crate) fn bundled_tools_dir<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    bundled_tool_path(app, "ffmpeg")?;
    bundled_tool_path(app, "ffprobe")?;
    executable_path(app, "ffprobe").ok()?;
    let ffmpeg = executable_path(app, "ffmpeg").ok()?;
    ffmpeg.parent().map(Path::to_path_buf)
}

/// An FFmpeg tool that opens no terminal window on Windows.
fn tool_command(tool: &Path) -> Command {
    let mut command = Command::new(tool);
    crate::without_console_window(command.as_std_mut());
    command
}

fn executable_on_path(tool: &str) -> bool {
    crate::without_console_window(&mut StdCommand::new(tool))
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

#[tauri::command]
pub async fn downloads_ffmpeg_available<R: Runtime>(app: AppHandle<R>) -> bool {
    tokio::task::spawn_blocking(move || {
        bundled_tool_path(&app, "ffmpeg").is_some() || executable_on_path("ffmpeg")
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
pub async fn downloads_default_dir() -> Result<String, String> {
    let base = dirs::video_dir()
        .or_else(dirs::download_dir)
        .or_else(dirs::home_dir)
        .ok_or_else(|| "Could not resolve a user downloads directory.".to_string())?;
    let path = base.join("YAWF Stream");
    tokio::fs::create_dir_all(&path)
        .await
        .map_err(|e| format!("Failed to create downloads directory: {e}"))?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn downloads_available_space(path: String) -> Result<u64, String> {
    validate_confined_path(&path, "path")?;
    let requested = PathBuf::from(path);
    let mut probe = if requested.is_dir() {
        requested
    } else {
        requested
            .parent()
            .map(Path::to_path_buf)
            .ok_or_else(|| "Could not resolve the download destination directory.".to_string())?
    };
    while !probe.exists() {
        probe = probe.parent().map(Path::to_path_buf).ok_or_else(|| {
            "Could not find an existing parent for the downloads folder.".to_string()
        })?;
    }
    tokio::task::spawn_blocking(move || {
        fs2::available_space(&probe)
            .map_err(|error| format!("Failed to inspect free disk space: {error}"))
    })
    .await
    .map_err(|error| format!("Free-space check failed: {error}"))?
}

#[tauri::command]
pub async fn download_delete_file(path: String) -> Result<(), String> {
    validate_confined_path(&path, "path")?;
    let path = Path::new(&path);
    remove_partial_file(path)
        .await
        .map_err(|error| format!("Failed to delete downloaded file: {error}"))?;
    remove_empty_title_folders(path);
    Ok(())
}

/// A film gets a folder of its own, a series one with a folder for each season.
/// They are of no use once their last file is gone. Only folders with the names
/// this app gives are removed, never the one the person chose, and `remove_dir`
/// refuses a folder that still holds something.
fn remove_empty_title_folders(file: &Path) {
    let name = |path: &Path| {
        path.file_name()
            .and_then(|name| name.to_str())
            .map(str::to_owned)
    };
    let Some(title) = file.file_stem().and_then(|stem| stem.to_str()) else {
        return;
    };
    let is_title = |folder: &Path| name(folder).is_some_and(|name| title.starts_with(&name));
    let Some(mut folder) = file.parent() else {
        return;
    };
    let is_season = name(folder).is_some_and(|name| {
        name.strip_prefix("Season ")
            .is_some_and(|number| number.len() >= 2 && number.bytes().all(|b| b.is_ascii_digit()))
    });
    if is_season {
        match folder.parent() {
            Some(series) if is_title(series) && fs::remove_dir(folder).is_ok() => folder = series,
            _ => return,
        }
    }
    if is_title(folder) {
        let _ = fs::remove_dir(folder);
    }
}

#[derive(Deserialize)]
struct ProbeOutput {
    #[serde(default)]
    streams: Vec<ProbeStream>,
    format: Option<ProbeFormat>,
}

#[derive(Deserialize)]
struct ProbeStream {
    codec_type: Option<String>,
    tags: Option<ProbeTags>,
}

#[derive(Deserialize)]
struct ProbeTags {
    language: Option<String>,
}

#[derive(Deserialize)]
struct ProbeFormat {
    duration: Option<String>,
    bit_rate: Option<String>,
}

/// One line for the Downloads list. A tool that cannot start prints a page of
/// loader details, which helps nobody there.
fn tool_failure(tool: &str, detail: &str) -> String {
    let line = detail
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("no reason given");
    let short: String = line.chars().take(200).collect();
    format!("{tool} failed: {short}")
}

async fn probe_input(ffprobe: &Path, input: &str) -> Result<ProbeOutput, String> {
    let output = tool_command(ffprobe)
        .arg("-v")
        .arg("error")
        .arg("-show_entries")
        .arg("stream=index,codec_type:stream_tags=language:format=duration,bit_rate")
        .arg("-of")
        .arg("json")
        .arg(input)
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|e| format!("Failed to run ffprobe: {e}"))?;
    if !output.status.success() {
        let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if detail.is_empty() {
            format!("ffprobe exited with {}.", output.status)
        } else {
            tool_failure("ffprobe", &detail)
        });
    }
    serde_json::from_slice(&output.stdout).map_err(|e| format!("Invalid ffprobe output: {e}"))
}

fn matching_languages(
    streams: &[ProbeStream],
    codec_type: &str,
    requested: &[String],
) -> Vec<String> {
    let mut seen = HashSet::new();
    requested
        .iter()
        .filter_map(|language| {
            streams.iter().find_map(|stream| {
                if stream.codec_type.as_deref() != Some(codec_type) {
                    return None;
                }
                let actual = stream.tags.as_ref()?.language.as_deref()?;
                language_equivalent(actual, language).then(|| actual.to_string())
            })
        })
        .filter(|language| seen.insert(language.to_ascii_lowercase()))
        .collect()
}

fn language_equivalent(left: &str, right: &str) -> bool {
    let left = left.to_ascii_lowercase();
    let right = right.to_ascii_lowercase();
    if left == right {
        return true;
    }
    let aliases: &[&[&str]] = &[
        &["en", "eng"],
        &["es", "spa"],
        &["fr", "fra", "fre"],
        &["de", "deu", "ger"],
        &["it", "ita"],
        &["pt", "por"],
        &["ja", "jpn"],
        &["ko", "kor"],
        &["zh", "zho", "chi"],
        &["ar", "ara"],
        &["hi", "hin"],
        &["ru", "rus"],
    ];
    aliases
        .iter()
        .any(|group| group.contains(&left.as_str()) && group.contains(&right.as_str()))
}

/// Video settings for the H.265 profile, from the encoders this FFmpeg has. The
/// macOS build ships Apple's encoder instead of libx265. Apple's works to a
/// bitrate, so it gets a little over half of the source's.
fn h265_video_args(encoders: &str, probe: &ProbeOutput) -> Result<Vec<OsString>, String> {
    let has = |name: &str| {
        encoders
            .lines()
            .any(|line| line.split_whitespace().nth(1) == Some(name))
    };
    let args: Vec<String> = if has("libx265") {
        ["-c:v", "libx265", "-crf", "23", "-preset", "medium"]
            .map(String::from)
            .to_vec()
    } else if has("hevc_videotoolbox") {
        let source = probe
            .format
            .as_ref()
            .and_then(|format| format.bit_rate.as_deref())
            .and_then(|rate| rate.parse::<u64>().ok())
            .filter(|rate| *rate > 0)
            .unwrap_or(8_000_000);
        let target = (source / 100 * 55).to_string();
        [
            "-c:v",
            "hevc_videotoolbox",
            "-allow_sw",
            "1",
            "-b:v",
            &target,
            "-tag:v",
            "hvc1",
        ]
        .map(String::from)
        .to_vec()
    } else {
        return Err(
            "This computer's FFmpeg cannot make H.265 files. Choose Repackaged instead."
                .to_string(),
        );
    };
    Ok(args.into_iter().map(OsString::from).collect())
}

async fn list_encoders(ffmpeg: &Path) -> Result<String, String> {
    let output = tool_command(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .kill_on_drop(true)
        .output()
        .await
        .map_err(|e| format!("Failed to run ffmpeg: {e}"))?;
    if !output.status.success() {
        return Err(tool_failure(
            "ffmpeg",
            &String::from_utf8_lossy(&output.stderr),
        ));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn ffmpeg_args(
    args: &TranscodeStartArgs,
    probe: &ProbeOutput,
    h265_video: Vec<OsString>,
) -> Vec<OsString> {
    let mut result: Vec<OsString> = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-i"]
        .into_iter()
        .map(OsString::from)
        .collect();
    result.push(OsString::from(&args.input_path));
    result.extend(["-map", "0:v:0"].into_iter().map(OsString::from));

    if args.keep_audio_langs.is_empty() {
        result.extend(["-map", "0:a?"].into_iter().map(OsString::from));
    } else {
        let matches = matching_languages(&probe.streams, "audio", &args.keep_audio_langs);
        if matches.is_empty() {
            result.extend(["-map", "0:a?"].into_iter().map(OsString::from));
        } else {
            for language in matches {
                result.push(OsString::from("-map"));
                result.push(OsString::from(format!("0:a:m:language:{language}")));
            }
        }
    }

    if args.keep_sub_langs.is_empty() {
        result.extend(["-map", "0:s?"].into_iter().map(OsString::from));
    } else {
        for language in matching_languages(&probe.streams, "subtitle", &args.keep_sub_langs) {
            result.push(OsString::from("-map"));
            result.push(OsString::from(format!("0:s:m:language:{language}")));
        }
    }

    match args.profile {
        TranscodeProfile::Remux => {
            result.extend(["-c", "copy"].into_iter().map(OsString::from));
        }
        TranscodeProfile::H265 => {
            result.extend(h265_video);
            result.extend(
                ["-c:a", "copy", "-c:s", "copy"]
                    .into_iter()
                    .map(OsString::from),
            );
        }
    }
    if Path::new(&args.output_path)
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case("mp4"))
        .unwrap_or(false)
    {
        result.extend(["-movflags", "+faststart"].into_iter().map(OsString::from));
    }
    result.extend(
        ["-progress", "pipe:1", "-nostats"]
            .into_iter()
            .map(OsString::from),
    );
    result.push(OsString::from(&args.output_path));
    result
}

fn spawn_transcode_worker<R: Runtime>(
    app: AppHandle<R>,
    args: TranscodeStartArgs,
    generation: u64,
    last_done: Arc<AtomicU64>,
    registration: futures_util::future::AbortRegistration,
) {
    tauri::async_runtime::spawn(async move {
        let worker = async {
            let result = run_transcode(&app, &args, generation, Arc::clone(&last_done)).await;
            match result {
                Ok(()) => {
                    if Path::new(&args.input_path) != Path::new(&args.output_path) {
                        if let Err(error) = remove_partial_file(Path::new(&args.input_path)).await {
                            let mut terminal = transcode_progress(&args.job_id, "failed", 100);
                            terminal.error = Some(format!(
                                "Optimization finished, but the temporary source file could not be removed: {error}"
                            ));
                            finish_if_current(&app, generation, terminal);
                            return;
                        }
                    }
                    last_done.store(100, Ordering::Relaxed);
                    // Real bytes now: the size of the file that was made.
                    let size = fs::metadata(&args.output_path)
                        .map(|metadata| metadata.len())
                        .ok();
                    let mut terminal = match size {
                        Some(size) => progress(&args.job_id, "completed", size, Some(size)),
                        None => transcode_progress(&args.job_id, "completed", 100),
                    };
                    terminal.output_path = Some(args.output_path.clone());
                    finish_if_current(&app, generation, terminal);
                }
                Err(error) => {
                    let mut terminal = transcode_progress(
                        &args.job_id,
                        "failed",
                        last_done.load(Ordering::Relaxed).min(100) as u8,
                    );
                    terminal.error = Some(error);
                    finish_if_current(&app, generation, terminal);
                }
            }
        };
        let _ = Abortable::new(worker, registration).await;
    });
}

#[tauri::command]
pub fn transcode_start<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DownloadsState>,
    args: TranscodeStartArgs,
) -> Result<(), String> {
    if args.job_id.trim().is_empty() {
        return Err("jobId must not be empty.".to_string());
    }
    validate_confined_path(&args.input_path, "inputPath")?;
    validate_confined_path(&args.output_path, "outputPath")?;
    let generation = state.generation();
    let (abort, registration) = AbortHandle::new_pair();
    let last_done = Arc::new(AtomicU64::new(0));
    {
        let mut jobs = state.jobs.lock().map_err(|e| e.to_string())?;
        if jobs.contains_key(&args.job_id) {
            return Err(format!("A job with id {} already exists.", args.job_id));
        }
        jobs.insert(
            args.job_id.clone(),
            JobHandle {
                generation,
                abort: Some(abort),
                spec: JobSpec::Transcode {
                    input_path: args.input_path.clone(),
                    output_path: args.output_path.clone(),
                },
                last_done: Arc::clone(&last_done),
            },
        );
    }
    spawn_transcode_worker(app, args, generation, last_done, registration);
    Ok(())
}

#[tauri::command]
pub async fn transcode_cancel<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DownloadsState>,
    job_id: String,
) -> Result<(), String> {
    let job = {
        let mut jobs = state.jobs.lock().map_err(|e| e.to_string())?;
        let Some(job) = jobs.get(&job_id) else {
            return Ok(());
        };
        let is_transcode = matches!(&job.spec, JobSpec::Transcode { .. });
        if !is_transcode {
            return Err(format!("Job {job_id} is not a transcode."));
        }
        jobs.remove(&job_id).expect("transcode job checked above")
    };
    if let Some(abort) = job.abort {
        abort.abort();
    }
    let JobSpec::Transcode { output_path, .. } = job.spec else {
        unreachable!("transcode job checked above");
    };
    let percent = job.last_done.load(Ordering::Relaxed).min(100) as u8;
    if let Err(error) = remove_partial_file(Path::new(&output_path)).await {
        let message = format!("Failed to remove partial transcode: {error}");
        let mut terminal = transcode_progress(&job_id, "failed", percent);
        terminal.error = Some(message.clone());
        let _ = app.emit("download-progress", terminal);
        return Err(message);
    }
    let _ = app.emit(
        "download-progress",
        transcode_progress(&job_id, "canceled", percent),
    );
    Ok(())
}

/// Abort whichever native executor currently owns `job_id`. Unlike the typed
/// cancel commands, this is deliberately idempotent so a stale frontend record
/// can always be forced into a terminal state even when the native worker has
/// already finished and removed itself from the registry.
#[tauri::command]
pub async fn download_force_stop<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, DownloadsState>,
    job_id: String,
) -> Result<(), String> {
    let job = {
        let mut jobs = state.jobs.lock().map_err(|e| e.to_string())?;
        jobs.remove(&job_id)
    };
    let Some(job) = job else {
        return Ok(());
    };

    if let Some(abort) = job.abort {
        abort.abort();
    }

    let bytes_done = job.last_done.load(Ordering::Relaxed);
    // The spec is the honest discriminator: a transcode reports a percentage on
    // its own field, a download reports real bytes. Do not infer the phase from
    // the byte fields.
    let (partial_paths, is_transcode, failure_context) = match job.spec {
        JobSpec::Download(args) => (
            vec![PathBuf::from(args.dest_path)],
            false,
            "partial download",
        ),
        JobSpec::Transcode {
            input_path,
            output_path,
        } => (
            vec![PathBuf::from(output_path), PathBuf::from(input_path)],
            true,
            "partial transcode and temporary source",
        ),
    };
    for partial_path in partial_paths {
        if let Err(error) = remove_partial_file(&partial_path).await {
            let message = format!("Failed to remove {failure_context}: {error}");
            let mut terminal = if is_transcode {
                transcode_progress(&job_id, "failed", bytes_done.min(100) as u8)
            } else {
                progress(&job_id, "failed", bytes_done, None)
            };
            terminal.error = Some(message.clone());
            let _ = app.emit("download-progress", terminal);
            return Err(message);
        }
    }
    let _ = app.emit(
        "download-progress",
        if is_transcode {
            transcode_progress(&job_id, "canceled", bytes_done.min(100) as u8)
        } else {
            progress(&job_id, "canceled", bytes_done, None)
        },
    );
    Ok(())
}

async fn run_transcode<R: Runtime>(
    app: &AppHandle<R>,
    args: &TranscodeStartArgs,
    generation: u64,
    last_done: Arc<AtomicU64>,
) -> Result<(), String> {
    if let Some(parent) = Path::new(&args.output_path).parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("Failed to create transcode directory: {e}"))?;
    }
    let ffmpeg = executable_path(app, "ffmpeg")?;
    let ffprobe = executable_path(app, "ffprobe")?;
    let probe = probe_input(&ffprobe, &args.input_path).await?;
    let duration_seconds = probe
        .format
        .as_ref()
        .and_then(|format| format.duration.as_deref())
        .and_then(|duration| duration.parse::<f64>().ok())
        .filter(|duration| *duration > 0.0);

    let h265_video = match args.profile {
        TranscodeProfile::Remux => Vec::new(),
        TranscodeProfile::H265 => h265_video_args(&list_encoders(&ffmpeg).await?, &probe)?,
    };

    emit_progress_if_current(
        app,
        generation,
        transcode_progress(&args.job_id, "optimizing", 0),
    );
    let mut child = tool_command(&ffmpeg)
        .args(ffmpeg_args(args, &probe, h265_video))
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed to start ffmpeg: {e}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture ffmpeg progress.".to_string())?;
    let mut stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Failed to capture ffmpeg errors.".to_string())?;
    let stderr_task = tokio::spawn(async move {
        let mut detail = String::new();
        let _ = stderr.read_to_string(&mut detail).await;
        detail
    });
    let mut lines = BufReader::new(stdout).lines();
    let mut monotonic = 0_u64;
    while let Some(line) = lines
        .next_line()
        .await
        .map_err(|e| format!("Failed to read ffmpeg progress: {e}"))?
    {
        let Some(value) = line.strip_prefix("out_time_ms=") else {
            continue;
        };
        let Some(duration) = duration_seconds else {
            continue;
        };
        let Ok(out_time_microseconds) = value.parse::<f64>() else {
            continue;
        };
        let percent = ((out_time_microseconds / 1_000_000.0) / duration * 100.0)
            .floor()
            .clamp(0.0, 99.0) as u64;
        if percent > monotonic {
            monotonic = percent;
            last_done.store(percent, Ordering::Relaxed);
            emit_progress_if_current(
                app,
                generation,
                transcode_progress(&args.job_id, "optimizing", percent.min(100) as u8),
            );
        }
    }
    let status = child
        .wait()
        .await
        .map_err(|e| format!("Failed to wait for ffmpeg: {e}"))?;
    let detail = stderr_task.await.unwrap_or_default().trim().to_string();
    if !status.success() {
        return Err(if detail.is_empty() {
            format!("ffmpeg exited with {status}.")
        } else {
            tool_failure("ffmpeg", &detail)
        });
    }
    if !Path::new(&args.output_path).is_file() {
        return Err("ffmpeg exited successfully but did not create the output file.".to_string());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::Future;
    use std::task::{Context, Poll};

    #[test]
    fn deleting_the_last_file_removes_the_folders_made_for_it() {
        let root = std::env::temp_dir().join(format!("yawf-folders-{}", std::process::id()));
        let films = root.join("Dune");
        let film = films.join("Dune (2021)/Dune (2021).mkv");
        let second = films.join("Dune (2021)/Dune (2021) (2).mkv");
        let episode = films.join("Orbit/Season 01/Orbit S01E02.mkv");
        let own = films.join("Family/Dune (1984).mkv");
        for file in [&film, &second, &episode, &own] {
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, "").unwrap();
        }
        let delete = |file: &Path| {
            fs::remove_file(file).unwrap();
            remove_empty_title_folders(file);
        };

        // The other copy keeps its folder.
        delete(&film);
        assert!(second.exists());
        delete(&second);
        assert!(!films.join("Dune (2021)").exists());
        delete(&episode);
        assert!(!films.join("Orbit").exists());
        // A folder with another name is not this app's to remove, and neither is
        // the one the person chose, also when it is called like the film.
        delete(&own);
        assert!(films.join("Family").exists());
        fs::remove_dir(films.join("Family")).unwrap();
        remove_empty_title_folders(&film);
        assert!(films.exists());
        fs::remove_dir_all(root).unwrap();
    }

    fn probe_with_bit_rate(rate: &str) -> ProbeOutput {
        serde_json::from_value(serde_json::json!({ "format": { "bit_rate": rate } })).unwrap()
    }

    #[test]
    fn h265_uses_an_encoder_this_ffmpeg_has() {
        let probe = probe_with_bit_rate("8000000");
        let words = |encoders: &str| {
            h265_video_args(encoders, &probe).map(|args| {
                args.iter()
                    .map(|arg| arg.to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
                    .join(" ")
            })
        };
        // What the packaged macOS FFmpeg lists: no libx265.
        let mac = " V....D libx264      libx264 H.264\n V....D hevc_videotoolbox VideoToolbox H.265 Encoder (codec hevc)";
        assert_eq!(
            words(mac).unwrap(),
            "-c:v hevc_videotoolbox -allow_sw 1 -b:v 4400000 -tag:v hvc1"
        );
        assert!(words(" V....D libx265 libx265 H.265 / HEVC (codec hevc)")
            .unwrap()
            .starts_with("-c:v libx265 -crf 23"));
        assert!(words(" V....D libx264 libx264 H.264")
            .unwrap_err()
            .contains("Repackaged"));
    }

    #[cfg(unix)]
    #[test]
    fn a_bundled_tool_runs_where_it_is_unless_it_lost_its_permission() {
        let dir = std::env::temp_dir().join(format!("yawf-tool-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let tool = dir.join("ffmpeg");
        fs::write(&tool, b"x").unwrap();
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(!runs_in_place(&tool));
        fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(runs_in_place(&tool));
        fs::remove_dir_all(&dir).unwrap();
        assert!(!runs_in_place(&tool));
    }

    #[test]
    fn a_failed_request_names_the_server_and_never_the_private_link() {
        let error = tauri::async_runtime::block_on(async {
            reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .get("http://user:pw@127.0.0.1:1/d/PRIVATELINK/movie.mkv?token=secret")
                .send()
                .await
                .unwrap_err()
        });
        assert_eq!(
            redact_reqwest_error("Download request failed", &error),
            "Download request failed. No connection to 127.0.0.1."
        );
    }

    #[test]
    fn a_tool_failure_is_one_short_line() {
        let loader = format!(
            "\ndyld[1]: Library not loaded: {}\n  Referenced from: x",
            "y".repeat(400)
        );
        let shown = tool_failure("ffprobe", &loader);
        assert!(shown.starts_with("ffprobe failed: dyld[1]: Library not loaded"));
        assert!(!shown.contains("Referenced") && shown.len() < 230);
    }

    #[test]
    fn download_progress_fires_at_the_time_or_byte_threshold() {
        assert!(should_emit_download_progress(
            PROGRESS_INTERVAL,
            PROGRESS_BYTES - 1,
        ));
        assert!(should_emit_download_progress(
            PROGRESS_INTERVAL - Duration::from_millis(1),
            PROGRESS_BYTES,
        ));
        assert!(!should_emit_download_progress(
            PROGRESS_INTERVAL - Duration::from_millis(1),
            PROGRESS_BYTES - 1,
        ));
    }

    #[test]
    fn abort_handle_stops_the_native_worker_future() {
        let (abort, registration) = AbortHandle::new_pair();
        let mut worker = std::pin::pin!(Abortable::new(
            futures_util::future::pending::<()>(),
            registration,
        ));
        let waker = futures_util::task::noop_waker();
        let mut context = Context::from_waker(&waker);
        assert!(matches!(worker.as_mut().poll(&mut context), Poll::Pending));

        abort.abort();
        assert!(matches!(
            worker.as_mut().poll(&mut context),
            Poll::Ready(Err(_))
        ));
    }

    #[test]
    fn disk_full_errors_are_actionable_and_other_io_errors_keep_context() {
        let disk_full = std::io::Error::from_raw_os_error(28);
        assert!(download_io_error("write", &disk_full).contains("Not enough free disk space"));

        let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
        assert!(download_io_error("write", &denied).starts_with("write:"));
    }

    #[test]
    fn native_file_commands_reject_relative_and_parent_paths() {
        // Only a path with a drive or a share is absolute on Windows.
        let root = if cfg!(windows) { "C:/tmp" } else { "/tmp" };
        assert!(validate_confined_path("relative/movie.mkv", "path").is_err());
        assert!(validate_confined_path(&format!("{root}/../movie.mkv"), "path").is_err());
        assert!(validate_confined_path(&format!("{root}/movie.mkv"), "path").is_ok());
    }
}
