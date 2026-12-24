// Earlier Windows builds saved a service worker. Its requests miss the app's own
// pages and reach whatever answers on port 80 of this computer, and that page
// then has the app's access to native commands. The page that would remove the
// worker is the one it keeps from loading, so this runs before a window opens.

use std::{
    fs, io,
    path::Path,
    thread::sleep,
    time::{Duration, Instant},
};

/// Deletes the web view's saved workers and the pages they cached. The app's
/// settings and library are in other folders. This happens once, because later
/// workers belong to servers the user opened, which need them to work offline.
/// A web view that is still closing holds the files, so this tries for `patience`.
pub(crate) fn remove_once(app_data: &Path, patience: Duration) -> io::Result<()> {
    let done = app_data.join("saved-worker-removed");
    if done.exists() {
        return Ok(());
    }
    let started = Instant::now();
    loop {
        match fs::remove_dir_all(app_data.join("EBWebView/Default/Service Worker")) {
            Ok(()) => break,
            Err(error) if error.kind() == io::ErrorKind::NotFound => break,
            Err(error) if started.elapsed() >= patience => return Err(error),
            Err(_) => sleep(Duration::from_millis(100)),
        }
    }
    fs::create_dir_all(app_data)?;
    fs::write(done, "")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn save(file: &Path) {
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, "saved").unwrap();
    }

    #[test]
    fn removes_only_the_worker_and_only_once() {
        let root = std::env::temp_dir().join(format!("yawf-worker-{}", std::process::id()));
        let profile = root.join("EBWebView/Default");
        let worker = profile.join("Service Worker/Database/000003.log");
        let settings = profile.join("IndexedDB/app/000003.log");
        save(&worker);
        save(&settings);

        remove_once(&root, Duration::ZERO).unwrap();
        assert!(!worker.exists());
        assert!(settings.exists());

        // A server the user opens later keeps its worker.
        save(&worker);
        remove_once(&root, Duration::ZERO).unwrap();
        assert!(worker.exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn tries_again_when_the_files_are_in_use() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = std::env::temp_dir().join(format!("yawf-worker-busy-{}", std::process::id()));
        let worker = root.join("EBWebView/Default/Service Worker/Database/000003.log");
        save(&worker);
        let hold = || {
            fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(&worker)
        };

        let held = hold().unwrap();
        assert!(remove_once(&root, Duration::ZERO).is_err());
        drop(held);

        let held = hold().unwrap();
        let closing = std::thread::spawn(move || {
            sleep(Duration::from_millis(300));
            drop(held);
        });
        remove_once(&root, Duration::from_secs(10)).unwrap();
        assert!(!worker.exists());
        closing.join().unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
