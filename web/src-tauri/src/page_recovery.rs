//! Linux: bring the page back when the process that draws it dies.
//!
//! WebKit shows an empty grey window after such a crash and waits for the app to
//! reload. Ubuntu 24.04's video decoder can cause one while a film opens.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

const MOST_RELOADS: usize = 3;
const WINDOW: Duration = Duration::from_secs(60);

/// Stops a page that crashes right away from reloading for ever.
#[derive(Default)]
struct ReloadBudget(VecDeque<Instant>);

impl ReloadBudget {
    fn allows(&mut self, now: Instant) -> bool {
        self.0
            .retain(|earlier| now.saturating_duration_since(*earlier) < WINDOW);
        if self.0.len() >= MOST_RELOADS {
            return false;
        }
        self.0.push_back(now);
        true
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn reload_after_crash(app: &tauri::AppHandle) {
    use tauri::Manager;
    use webkit2gtk::{WebProcessTerminationReason, WebViewExt};
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let attached = window.with_webview(|platform| {
        let budget = std::cell::RefCell::new(ReloadBudget::default());
        platform
            .inner()
            .connect_web_process_terminated(move |view, reason| {
                if reason != WebProcessTerminationReason::TerminatedByApi
                    && budget.borrow_mut().allows(Instant::now())
                {
                    eprintln!("The page's process ended ({reason:?}). Loading it again.");
                    view.reload();
                }
            });
    });
    if let Err(error) = attached {
        eprintln!("The page won't reload by itself after a crash: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_that_keeps_crashing_stops_reloading_for_a_minute() {
        let mut budget = ReloadBudget::default();
        let start = Instant::now();
        for second in 0..3 {
            assert!(budget.allows(start + Duration::from_secs(second)));
        }
        assert!(!budget.allows(start + Duration::from_secs(4)));
        assert!(!budget.allows(start + Duration::from_secs(59)));
        assert!(budget.allows(start + Duration::from_secs(60)));
        assert!(!budget.allows(start + Duration::from_secs(60)));
    }
}
