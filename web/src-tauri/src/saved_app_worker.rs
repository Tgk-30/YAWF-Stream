// Earlier Windows builds saved a service worker. Its requests miss the app's own
// pages and reach whatever answers on port 80 of this computer, and that page
// then has the app's access to native commands. The page that would remove the
// worker is the one it keeps from loading, so this runs before a window opens.

use std::{io, path::Path};

/// Deletes the web view's saved workers and the pages they cached. The app
/// registers no worker itself, and its settings and library are in other folders.
pub(crate) fn remove(app_data: &Path) -> io::Result<()> {
    match std::fs::remove_dir_all(app_data.join("EBWebView/Default/Service Worker")) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn removes_only_the_saved_worker() {
        let root = std::env::temp_dir().join(format!("yawf-worker-{}", std::process::id()));
        let profile = root.join("EBWebView/Default");
        let worker = profile.join("Service Worker/Database/000003.log");
        let settings = profile.join("IndexedDB/app/000003.log");
        for file in [&worker, &settings] {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "saved").unwrap();
        }

        super::remove(&root).unwrap();
        assert!(!profile.join("Service Worker").exists());
        assert!(settings.is_file());

        // Most starts find nothing to remove.
        super::remove(&root).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
}
