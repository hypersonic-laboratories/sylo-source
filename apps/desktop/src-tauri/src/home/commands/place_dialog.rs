//! Asking where a person's Sylo lives, on Windows: a task dialog owned by the window, as the take-in's confirmation is, then the system's folder picker
//! (`device::chooser`), and what's said of a folder that can't hold a Sylo or of a drive that's away. Its words come from native code, never from the page.
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::UI::Controls::{
    TASKDIALOG_BUTTON, TASKDIALOG_NOTIFICATIONS, TASKDIALOGCONFIG, TDCBF_CANCEL_BUTTON, TDCBF_OK_BUTTON, TDF_ALLOW_DIALOG_CANCELLATION,
    TDF_POSITION_RELATIVE_TO_WINDOW, TDF_USE_COMMAND_LINKS, TaskDialogIndirect,
};
use windows::core::{HRESULT, HSTRING, PCWSTR, w};

use crate::device::chooser::{self, Chosen, Wanted};
use crate::hands::log;
use crate::home::Places;
use crate::home::place::{Disks as _, Refused, System};

/// The buttons' ids: the task dialog's own start at 1, and these are neither.
const USUAL: i32 = 100;
const FOLDER: i32 = 101;
/// How often the window looks for a chosen drive. One file read and one look at a folder, so it can be often enough to say so soon after a drive goes.
const AWAY_LOOK_EVERY: Duration = Duration::from_secs(30);

/// The dialog's callback, which only a test has, to hear the dialog is up.
type Said = unsafe extern "system" fn(HWND, TASKDIALOG_NOTIFICATIONS, WPARAM, LPARAM, isize) -> HRESULT;

/// What the person answered the first question.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asked {
    Usual,
    Folder,
    /// Not Now, the title bar's close or Escape.
    NotNow,
}

/// The usual place's button: which drive it's on and what's free there, as far as the system says.
fn usual_words(drive: Option<&str>, free: Option<u64>) -> String {
    match (drive, free) {
        (Some(drive), Some(free)) => format!("The usual place\nOn {drive}, {} GB free", free >> 30),
        (Some(drive), None) => format!("The usual place\nOn {drive}"),
        _ => String::from("The usual place"),
    }
}

fn usual_of(data: &Path) -> String {
    let drive = match data.components().next() {
        Some(Component::Prefix(prefix)) => prefix.as_os_str().to_str().map(str::to_owned),
        _ => None,
    };
    usual_words(drive.as_deref(), System.volume(data).map(|volume| volume.free))
}

/// Asks where the Sylo of the app whose data folder is `data` lives, owned by the window `owner`.
pub fn ask(owner: Option<usize>, data: &Path) -> Asked {
    asked(owner, &usual_of(data), None, 0)
}

fn asked(owner: Option<usize>, usual: &str, said: Option<Said>, data: isize) -> Asked {
    let usual = HSTRING::from(usual);
    let elsewhere = HSTRING::from("Choose a folder\nOn any drive in or plugged into this PC");
    // The usual place first: the way a person who doesn't care goes, and what Return answers.
    let buttons = [
        TASKDIALOG_BUTTON { nButtonID: USUAL, pszButtonText: PCWSTR(usual.as_ptr()) },
        TASKDIALOG_BUTTON { nButtonID: FOLDER, pszButtonText: PCWSTR(elsewhere.as_ptr()) },
    ];
    let config = TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: owner.map_or_else(HWND::default, |owner| HWND(owner as *mut c_void)),
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW | TDF_USE_COMMAND_LINKS,
        dwCommonButtons: TDCBF_CANCEL_BUTTON,
        pszWindowTitle: w!("Sylo"),
        pszMainInstruction: w!("Where should your Sylo live?"),
        pszContent: w!("Everything your Sylo keeps stays in this folder, sealed. For now the folder can't be changed later."),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: USUAL,
        pfCallback: said,
        lpCallbackData: data,
        ..TASKDIALOGCONFIG::default()
    };
    let mut pressed = 0_i32;
    // SAFETY: a config of the size it says, whose strings and buttons all outlive the call, which keeps none of them, and a place for the answer.
    let shown = unsafe { TaskDialogIndirect(&raw const config, Some(&raw mut pressed), None, None) };
    match (shown, pressed) {
        (Ok(()), USUAL) => Asked::Usual,
        (Ok(()), FOLDER) => Asked::Folder,
        _ => Asked::NotNow,
    }
}

/// The folder the person picks in the system's own picker, `None` if they close it or it gives no path of the file system.
pub fn pick(owner: Option<usize>) -> Option<PathBuf> {
    match chooser::choose(owner, Wanted::Folder, "Choose where your Sylo lives") {
        Chosen::Path(path) => Some(path),
        Chosen::Nothing | Chosen::Unreadable => None,
    }
}

/// A dialog that says one thing, with `OK`.
fn tell(owner: Option<usize>, title: &str, content: &str) {
    let (title, content) = (HSTRING::from(title), HSTRING::from(content));
    let config = TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: owner.map_or_else(HWND::default, |owner| HWND(owner as *mut c_void)),
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_POSITION_RELATIVE_TO_WINDOW,
        dwCommonButtons: TDCBF_OK_BUTTON,
        pszWindowTitle: w!("Sylo"),
        pszMainInstruction: PCWSTR(title.as_ptr()),
        pszContent: PCWSTR(content.as_ptr()),
        ..TASKDIALOGCONFIG::default()
    };
    // SAFETY: a config of the size it says, whose strings outlive the call, which keeps none of them, and no answer asked for.
    let _ = unsafe { TaskDialogIndirect(&raw const config, None, None, None) };
}

/// What a person is told of a folder that can't hold a Sylo, and what they can do instead.
const fn refusal_words(refused: Refused) -> &'static str {
    match refused {
        Refused::NotLocal => "That folder isn't on a drive in or plugged into this PC, such as a network drive or a disc. Choose one that is.",
        Refused::NoPermissions => "That drive's format can't keep your Sylo's files private. Choose a drive formatted as NTFS or ReFS.",
        Refused::Synced => "That folder is copied by a sync service, which can damage your Sylo's files. Choose one outside OneDrive, Dropbox and the like.",
        Refused::Link => "That folder is a link to somewhere else. Choose the real folder.",
        Refused::Odd => "That folder's path is too long, or holds an = sign. Choose one with a shorter, plainer path.",
        Refused::Taken => "That folder already holds a Sylo's files. Choose another one.",
        Refused::NoRoom => "That drive has less than 1 GB free. Choose one with more room.",
        Refused::Unwritable => "Your Sylo can't make its folder there. Choose another one.",
    }
}

/// Says why `refused`, owned by the window `owner`.
pub fn say_refused(owner: Option<usize>, refused: Refused) {
    log::event("home.take_in.place_refused", &[("code", refused.number())]);
    tell(owner, "Your Sylo can't live there", refusal_words(refused));
}

fn away_words(root: &Path) -> String {
    format!("Your Sylo lives in {}. Connect that drive and it comes back by itself, within about a minute. Your messages wait until then.", root.display())
}

/// Looks for the drive of a chosen folder for as long as this window runs, and says so, once each time it goes. Unowned, so the question never holds up
/// the chat, which stays open and says it's waiting. The agent looks for itself at each start.
pub fn watch_away(identifier: String) {
    std::thread::spawn(move || {
        let mut told = false;
        loop {
            match Places::of(&identifier).filter(Places::away) {
                Some(places) if !told => {
                    told = true;
                    log::event("home.place.away", &[]);
                    tell(None, "Your Sylo's drive isn't connected", &away_words(places.root()));
                }
                Some(_) => {}
                None => told = false,
            }
            std::thread::sleep(AWAY_LOOK_EVERY);
        }
    });
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::sync::mpsc::{self, Receiver, Sender};
    use std::time::Duration;

    use windows::Win32::Foundation::{HWND, LPARAM, S_OK, WPARAM};
    use windows::Win32::UI::Controls::{TASKDIALOG_NOTIFICATIONS, TDM_CLICK_BUTTON, TDN_DIALOG_CONSTRUCTED};
    use windows::Win32::UI::WindowsAndMessaging::{IDCANCEL, PostMessageW};
    use windows::core::HRESULT;

    use super::super::dialog::tests::Hidden;
    use super::{Asked, FOLDER, Refused, USUAL, asked, away_words, refusal_words, usual_of, usual_words};

    #[test]
    fn the_usual_place_says_where_it_is_and_whats_free() {
        assert_eq!(usual_words(Some("C:"), Some(98 << 30)), "The usual place\nOn C:, 98 GB free");
        assert_eq!(usual_words(Some("C:"), None), "The usual place\nOn C:");
        assert_eq!(usual_words(None, Some(98 << 30)), "The usual place");
        assert_eq!(usual_of(Path::new("relative")), "The usual place", "no drive to name");
    }

    /// Nobody reads a code, so each refusal has words of its own.
    #[test]
    fn each_refusal_says_what_to_do() {
        let all =
            [Refused::NotLocal, Refused::NoPermissions, Refused::Synced, Refused::Link, Refused::Odd, Refused::Taken, Refused::NoRoom, Refused::Unwritable];
        let mut said: Vec<&str> = all.iter().map(|refused| refusal_words(*refused)).collect();
        said.sort_unstable();
        said.dedup();
        assert_eq!(said.len(), all.len());
        assert!(away_words(Path::new(r"D:\Sylo\home")).contains(r"D:\Sylo\home"));
    }

    unsafe extern "system" fn said(window: HWND, what: TASKDIALOG_NOTIFICATIONS, _: WPARAM, _: LPARAM, up: isize) -> HRESULT {
        if what == TDN_DIALOG_CONSTRUCTED {
            // SAFETY: the sender `shown` lends for as long as the dialog is up, which is as long as this can be called.
            let _ = unsafe { &*(up as *const Sender<isize>) }.send(window.0 as isize);
        }
        S_OK
    }

    /// How long anything here is given. Much longer than any of it takes, so a busy machine fails nothing.
    const WAIT: Duration = Duration::from_secs(60);

    /// The real dialog on a desktop nobody sees, with `button` clicked as soon as it's up.
    fn shown(hidden: &Hidden, button: i32) -> Asked {
        let desktop = hidden.raw();
        let (tell, up): (Sender<isize>, Receiver<isize>) = mpsc::channel();
        std::thread::scope(|scope| {
            let answered = scope.spawn(move || {
                Hidden::join(desktop);
                asked(None, "The usual place", Some(said), std::ptr::from_ref(&tell) as isize)
            });
            scope.spawn(move || {
                Hidden::join(desktop);
                let window = up.recv_timeout(WAIT).expect("the dialog came");
                // SAFETY: the dialog, and plain values.
                let _ = unsafe {
                    PostMessageW(Some(HWND(window as *mut std::ffi::c_void)), TDM_CLICK_BUTTON.0.cast_unsigned(), WPARAM(button as usize), LPARAM(0))
                };
            });
            answered.join().expect("asked")
        })
    }

    #[test]
    fn the_real_dialog_answers_each_way() {
        let Some(hidden) = Hidden::new() else {
            eprintln!("this session makes no desktop: the real dialog's test didn't run");
            return;
        };
        assert_eq!(shown(&hidden, USUAL), Asked::Usual);
        assert_eq!(shown(&hidden, FOLDER), Asked::Folder);
        assert_eq!(shown(&hidden, IDCANCEL.0), Asked::NotNow);
    }
}
