//! Notifications on Windows: a toast under the app's AppUserModelID, which is the build's identifier and which the Start menu shortcut the
//! setup makes carries, so Windows shows it as Sylo's (a build run without its shortcut shows none). The words reach the toast as text in
//! its XML, every character escaped (`super::toast_xml`). Each chat's newest replaces the one before (its tag), as the phone's other kinds do.
//!
//! A click reaches the app through its toast activator (`activator`), whether the app runs or quit: Windows calls the class this run
//! registered, or starts the app and then calls it, and the page is told once it listens. Where the activator couldn't be put in place, a
//! click while the app runs reaches the toast's `Activated` instead, which needs the toast object alive: the latest few are kept.

mod activator;

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, PoisonError};

use tauri::{AppHandle, Manager};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
use windows::core::{HSTRING, IInspectable};

use self::activator::Activator;
use super::{Shown, System, toast_xml};

/// How many toasts are kept alive for their clicks, where the activator isn't in place.
const KEPT: usize = 20;
/// The group every toast of the app is in.
const GROUP: &str = "sylo";
/// The longest tag Windows takes.
const MAX_TAG: usize = 64;

pub struct Toasts {
    handle: AppHandle,
    aumid: HSTRING,
    activator: Arc<Activator>,
    kept: Mutex<VecDeque<ToastNotification>>,
}

impl Toasts {
    /// The app's toasts, with their activator started.
    pub fn new(handle: &AppHandle) -> Self {
        let identifier = handle.config().identifier.clone();
        let opens = handle.clone();
        let activator = Arc::new(Activator::new(&identifier, move |kind| super::opened(&opens, kind)));
        activator::start(&activator);
        handle.manage(Arc::clone(&activator));
        Self { handle: handle.clone(), aumid: HSTRING::from(identifier.as_str()), activator, kept: Mutex::new(VecDeque::new()) }
    }

    fn toast(&self, shown: &Shown, clicked_here: bool) -> windows::core::Result<ToastNotification> {
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(toast_xml(shown)))?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        let tag: String = format!("{}.{}", shown.kind.name(), shown.chat).chars().take(MAX_TAG).collect();
        toast.SetTag(&HSTRING::from(tag))?;
        toast.SetGroup(&HSTRING::from(GROUP))?;
        if clicked_here {
            let (handle, kind) = (self.handle.clone(), shown.kind);
            // Windows calls this on a thread of its own when the person clicks the toast (not its close button) while the app runs.
            let clicked = TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, _| {
                super::opened(&handle, kind);
                Ok(())
            });
            toast.Activated(&clicked)?;
        }
        ToastNotificationManager::CreateToastNotifierWithId(&self.aumid)?.Show(&toast)?;
        Ok(toast)
    }
}

impl System for Toasts {
    fn show(&self, shown: &Shown, _: u64) -> bool {
        // With the activator in place Windows calls it for a click: an `Activated` as well could tell the page twice.
        let clicked_here = !self.activator.in_place();
        let Ok(toast) = self.toast(shown, clicked_here) else { return false };
        if clicked_here {
            let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
            kept.push_back(toast);
            while kept.len() > KEPT {
                kept.pop_front();
            }
        }
        true
    }
}

/// The page asked a notification command, which it first does as its listener for clicks comes up: a click held for it is told now.
pub fn page_asked(handle: &AppHandle) {
    if let Some(activator) = handle.try_state::<Arc<Activator>>() {
        activator.page_asked();
    }
}

/// For an uninstaller (an update keeps it): removes the toast activator's class of the build `identifier` when it names this program, as
/// the class would otherwise point at a program that is gone. True once no class of the build names this program, as when none did.
pub fn forget_activator(identifier: &str) -> bool {
    activator::forget(identifier)
}
