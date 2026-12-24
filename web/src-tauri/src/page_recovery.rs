//! Linux: bring the page back when the process that draws it dies or freezes.
//!
//! WebKit shows an empty grey window after a crash and waits for the app to
//! reload. Ubuntu 24.04's video decoder can cause one while a film opens. With
//! graphics acceleration off, WebKit can also stop answering for good on Pause.

use std::collections::VecDeque;
use std::time::{Duration, Instant};

const MOST_RELOADS: usize = 3;
const WINDOW: Duration = Duration::from_secs(60);
/// How long a page may take to answer after a click or a key press. A busy page
/// on a slow computer needs a few seconds at most.
#[cfg(target_os = "linux")]
const FROZEN_AFTER: Duration = Duration::from_secs(15);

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
pub(crate) fn reload_dead_page(app: &tauri::AppHandle) {
    use std::{cell::RefCell, rc::Rc};
    use tauri::Manager;
    use webkit2gtk::glib::{ObjectExt, ToValue};
    use webkit2gtk::{WebProcessTerminationReason, WebViewExt};
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let attached = window.with_webview(|platform| {
        let view = platform.inner();
        let budget = Rc::new(RefCell::new(ReloadBudget::default()));
        let crashes = budget.clone();
        view.connect_web_process_terminated(move |view, reason| {
            if reason != WebProcessTerminationReason::TerminatedByApi
                && crashes.borrow_mut().allows(Instant::now())
            {
                eprintln!("The page's process ended ({reason:?}). Loading it again.");
                view.reload();
            }
        });
        // WebKit has a check of its own, but a mouse movement the page didn't
        // answer keeps every later click from starting it.
        let timer = Rc::new(RefCell::new(None));
        for press in ["button-press-event", "key-press-event"] {
            let (page, timer, budget) = (view.downgrade(), timer.clone(), budget.clone());
            view.connect_local(press, false, move |_| {
                if let Some(view) = page.upgrade() {
                    expect_an_answer(&view, &timer, &budget);
                }
                Some(false.to_value())
            });
        }
    });
    if let Err(error) = attached {
        eprintln!("The page won't reload by itself after a crash: {error}");
    }
}

/// Asks the page for a sign of life, and loads it again if none comes.
#[cfg(target_os = "linux")]
// The newer call needs WebKitGTK 2.40. wry uses this one as well.
#[allow(deprecated)]
fn expect_an_answer(
    view: &webkit2gtk::WebView,
    timer: &std::rc::Rc<std::cell::RefCell<Option<webkit2gtk::glib::SourceId>>>,
    budget: &std::rc::Rc<std::cell::RefCell<ReloadBudget>>,
) {
    use webkit2gtk::glib::{self, ObjectExt};
    use webkit2gtk::{gio, WebViewExt};
    if timer.borrow().is_some() {
        return;
    }
    let (page, late, budget) = (view.downgrade(), timer.clone(), budget.clone());
    let id = glib::timeout_add_local_once(FROZEN_AFTER, move || {
        late.take();
        let Some(view) = page.upgrade() else { return };
        if budget.borrow_mut().allows(Instant::now()) {
            eprintln!("The page stopped answering. Loading it again.");
            view.terminate_web_process();
            view.reload();
        }
    });
    timer.replace(Some(id));
    let answered = timer.clone();
    view.run_javascript("0", gio::Cancellable::NONE, move |_| {
        if let Some(id) = answered.take() {
            id.remove();
        }
    });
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
