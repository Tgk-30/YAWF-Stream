//! Puts a backup or diagnostics file the page made into Downloads. The Mac's
//! web view drops page downloads without a word, so the page asks for this.
//! The page picks neither the folder nor the kind of file, and nothing that is
//! already there is replaced.

use std::io::{ErrorKind, Write};
use std::path::Path;

const MAX_BYTES: usize = 64 * 1024 * 1024;

/// The file name split at its ending, or `None` for anything the app's own
/// exports are not called.
fn export_name(name: &str) -> Option<(&str, &str)> {
    let (stem, ending) = name.rsplit_once('.')?;
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.');
    (matches!(ending, "json" | "csv")
        && name.len() <= 120
        && stem.starts_with(|c: char| c.is_ascii_alphanumeric())
        && stem.chars().all(plain))
    .then_some((stem, ending))
}

fn write_new(folder: &Path, name: &str, text: &str) -> Result<String, String> {
    let (stem, ending) = export_name(name).ok_or("That file name can't be used.")?;
    if text.len() > MAX_BYTES {
        return Err("That file is too large to save.".into());
    }
    for copy in 0..100 {
        let name = match copy {
            0 => name.to_string(),
            _ => format!("{stem} ({copy}).{ending}"),
        };
        let path = folder.join(&name);
        let mut file = match std::fs::File::create_new(&path) {
            Ok(file) => file,
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("The file could not be saved: {error}")),
        };
        if let Err(error) = file
            .write_all(text.as_bytes())
            .and_then(|()| file.sync_all())
        {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(format!("The file could not be saved: {error}"));
        }
        return Ok(name);
    }
    Err("Downloads already has many files with that name.".into())
}

/// Returns the name the file was saved under.
#[tauri::command]
pub async fn save_to_downloads(name: String, text: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let folder = dirs::download_dir().ok_or("There is no Downloads folder.")?;
        write_new(&folder, &name, &text)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::{export_name, write_new, MAX_BYTES};

    #[test]
    fn saves_a_file_and_never_replaces_one() {
        let folder = std::env::temp_dir().join(format!("yawf-save-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let read = |name: &str| std::fs::read_to_string(folder.join(name)).unwrap();

        assert_eq!(write_new(&folder, "a-b.json", "one").unwrap(), "a-b.json");
        assert_eq!(
            write_new(&folder, "a-b.json", "two").unwrap(),
            "a-b (1).json"
        );
        assert_eq!(
            (read("a-b.json"), read("a-b (1).json")),
            ("one".into(), "two".into())
        );
        #[cfg(unix)]
        {
            // A link left under that name is not followed either.
            std::os::unix::fs::symlink(folder.join("elsewhere"), folder.join("c.csv")).unwrap();
            assert_eq!(write_new(&folder, "c.csv", "three").unwrap(), "c (1).csv");
            assert!(!folder.join("elsewhere").exists());
        }
        assert!(write_new(&folder.join("missing"), "a.json", "x").is_err());
        assert!(write_new(&folder, "big.json", &"x".repeat(MAX_BYTES + 1)).is_err());
        assert!(!folder.join("big.json").exists());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn takes_only_the_names_the_app_gives_its_exports() {
        for name in [
            "yawf-stream-watchlist.csv",
            "yawf-stream-diagnostics-2026-12-23T01-02-03-004Z.json",
        ] {
            assert!(export_name(name).is_some(), "{name}");
        }
        let long = format!("{}.json", "a".repeat(120));
        for name in [
            "",
            "json",
            ".json",
            "../a.json",
            "a/b.json",
            "a\\b.json",
            "/etc/a.json",
            "C:a.json",
            "a.command",
            "a.json.app",
            "a.JSON",
            "a\n.json",
            "~a.json",
            long.as_str(),
        ] {
            assert!(export_name(name).is_none(), "{name:?}");
        }
    }
}
