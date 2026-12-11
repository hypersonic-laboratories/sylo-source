//! The home's native confirmation on Windows, as `hands::native_confirm` is on a Mac: a task dialog owned by the window, which takes the window's input while
//! it is up and doesn't hold up the app, on a worker thread of its own. Its words come from native code, never from the page. Its default is the refusing
//! choice, which Return answers. Its yes starts greyed and takes a click only once the dialog has been up for a second (`ARMS_AFTER`), so a click or a key on
//! its way when the page raised it can't answer it. Only the yes button, after that second, is a yes: the refusing one is a No, and anything else, Esc and
//! the title bar's close among them, is neither, so it doesn't count towards the three Noes.
//!
//! Tab can still reach the yes button, where a Mac's never holds the keyboard's focus: a person with no mouse has no other way to answer here, and no key
//! the page can send is a key this dialog gets.
//!
//! Every call below is the `windows` crate's binding of the Win32 function of that name, with the arguments its declaration takes.

#![allow(unsafe_code)]

use std::ffi::c_void;
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{HWND, LPARAM, S_OK, WPARAM};
use windows::Win32::UI::Controls::{
    TASKDIALOG_BUTTON, TASKDIALOG_NOTIFICATIONS, TASKDIALOGCONFIG, TDF_ALLOW_DIALOG_CANCELLATION, TDF_CALLBACK_TIMER, TDF_POSITION_RELATIVE_TO_WINDOW,
    TDM_ENABLE_BUTTON, TDN_DIALOG_CONSTRUCTED, TDN_TIMER, TaskDialogIndirect,
};
use windows::Win32::UI::WindowsAndMessaging::SendMessageW;
use windows::core::{HRESULT, HSTRING, PCWSTR, w};

use crate::hands::commands::Confirmation;
use crate::hands::gate::YES_DELAY_MS;
use crate::hands::limits::Answer;

/// How long the dialog is up before its yes takes a click, the Mac's second.
const ARMS_AFTER: Duration = Duration::from_millis(YES_DELAY_MS);
/// The buttons' ids: the task dialog's own start at 1, and these are neither.
const NO: i32 = 100;
const YES: i32 = 101;

/// What the dialog's callback keeps while it is up, on the thread that asked.
#[derive(Debug, Default)]
struct Shown {
    since: Option<Instant>,
    armed: bool,
    /// What a test hears of it, as it has no person to look.
    #[cfg(test)]
    heard: Option<std::sync::mpsc::Sender<tests::Heard>>,
}

impl Shown {
    /// Whether the yes is to be armed at `now`, once.
    fn arms_at(&mut self, now: Instant) -> bool {
        let due = !self.armed && self.since.is_some_and(|since| now.duration_since(since) >= ARMS_AFTER);
        self.armed |= due;
        due
    }
}

fn enable_yes(window: HWND, enabled: bool) {
    // SAFETY: the dialog the system just called about, on its own thread, with a button id and a flag; the message keeps neither.
    unsafe { SendMessageW(window, TDM_ENABLE_BUTTON.0.cast_unsigned(), Some(WPARAM(YES as usize)), Some(LPARAM(isize::from(enabled)))) };
}

/// The dialog's callback: greys the yes as the dialog is made, before it shows, then arms it from the timer's ticks, about five a second.
unsafe extern "system" fn dialog_said(window: HWND, what: TASKDIALOG_NOTIFICATIONS, _: WPARAM, _: LPARAM, shown: isize) -> HRESULT {
    // SAFETY: the address `until_answered` passed, of a value alive until TaskDialogIndirect returns, and it runs only on this thread, inside that call.
    let shown = unsafe { &mut *(shown as *mut Shown) };
    match what {
        TDN_DIALOG_CONSTRUCTED => {
            shown.since = Some(Instant::now());
            enable_yes(window, false);
            #[cfg(test)]
            shown.tell(tests::Heard::Up(window.0 as usize));
        }
        TDN_TIMER if shown.arms_at(Instant::now()) => {
            enable_yes(window, true);
            #[cfg(test)]
            shown.tell(tests::Heard::Armed);
        }
        _ => {}
    }
    S_OK
}

/// Shows `words` owned by the window `owner` and waits for the person's answer. `None` owns it by nothing, as only a test does.
pub fn ask(owner: Option<usize>, words: &Confirmation) -> Answer {
    until_answered(owner, words, &mut Shown::default())
}

fn until_answered(owner: Option<usize>, words: &Confirmation, shown: &mut Shown) -> Answer {
    let (title, content, allow, dont) =
        (HSTRING::from(&words.title), HSTRING::from(words.lines.join("\n")), HSTRING::from(&words.allow), HSTRING::from(&words.dont));
    // The system's order for a question: what it does first, then the way out, which is the default.
    let buttons = [
        TASKDIALOG_BUTTON { nButtonID: YES, pszButtonText: PCWSTR(allow.as_ptr()) },
        TASKDIALOG_BUTTON { nButtonID: NO, pszButtonText: PCWSTR(dont.as_ptr()) },
    ];
    let config = TASKDIALOGCONFIG {
        cbSize: size_of::<TASKDIALOGCONFIG>() as u32,
        hwndParent: owner.map_or_else(HWND::default, |owner| HWND(owner as *mut c_void)),
        dwFlags: TDF_ALLOW_DIALOG_CANCELLATION | TDF_CALLBACK_TIMER | TDF_POSITION_RELATIVE_TO_WINDOW,
        pszWindowTitle: w!("Sylo"),
        pszMainInstruction: PCWSTR(title.as_ptr()),
        pszContent: PCWSTR(content.as_ptr()),
        cButtons: buttons.len() as u32,
        pButtons: buttons.as_ptr(),
        nDefaultButton: NO,
        pfCallback: Some(dialog_said),
        lpCallbackData: std::ptr::from_mut(shown) as isize,
        ..TASKDIALOGCONFIG::default()
    };
    let mut pressed = 0_i32;
    // SAFETY: a config of the size it says, whose strings, buttons and `shown` all outlive the call, which keeps none of them, and a place for the answer.
    let asked = unsafe { TaskDialogIndirect(&raw const config, Some(&raw mut pressed), None, None) };
    if asked.is_err() {
        return Answer::Closed;
    }
    answer(pressed, shown.since.map(|since| since.elapsed()))
}

/// Only the yes button, once the dialog was up for `ARMS_AFTER`, is a yes; the refusing one is a No at once; anything else is neither.
fn answer(pressed: i32, shown_for: Option<Duration>) -> Answer {
    match (pressed, shown_for) {
        (YES, Some(shown_for)) if shown_for >= ARMS_AFTER => Answer::Yes,
        (NO, _) => Answer::No,
        _ => Answer::Closed,
    }
}

#[cfg(test)]
pub(super) mod tests {
    use std::ffi::c_void;
    use std::sync::mpsc::{self, Receiver};
    use std::sync::{Mutex, MutexGuard, PoisonError};
    use std::time::{Duration, Instant};

    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::System::StationsAndDesktops::{
        CloseDesktop, CreateDesktopW, DESKTOP_CONTROL_FLAGS, DESKTOP_CREATEMENU, DESKTOP_CREATEWINDOW, DESKTOP_READOBJECTS, DESKTOP_WRITEOBJECTS, HDESK,
        SetThreadDesktop,
    };
    use windows::Win32::UI::Controls::TDM_CLICK_BUTTON;
    use windows::Win32::UI::Input::KeyboardAndMouse::VK_RETURN;
    use windows::Win32::UI::WindowsAndMessaging::{IsWindow, PostMessageW, WM_CLOSE, WM_KEYDOWN};
    use windows::core::HSTRING;

    use super::{ARMS_AFTER, Answer, Confirmation, NO, Shown, YES, answer, until_answered};

    /// What the dialog's callback tells a test.
    #[derive(Debug)]
    pub(super) enum Heard {
        Up(usize),
        Armed,
    }

    impl Shown {
        pub(super) fn tell(&self, what: Heard) {
            if let Some(heard) = &self.heard {
                let _ = heard.send(what);
            }
        }
    }

    #[test]
    fn only_the_yes_button_is_a_yes_and_only_once_the_dialog_was_up_a_second() {
        let minute = Some(Duration::from_secs(60));
        assert_eq!(answer(YES, minute), Answer::Yes);
        assert_eq!(answer(NO, minute), Answer::No);
        for other in [0, 1, 2, 3, 6, 7, 8, -1] {
            assert_eq!(answer(other, minute), Answer::Closed, "{other}: Esc and the close button among them");
        }
        assert_eq!(ARMS_AFTER, Duration::from_secs(1));
        for early in [Duration::ZERO, Duration::from_millis(200), ARMS_AFTER - Duration::from_millis(1)] {
            assert_eq!(answer(YES, Some(early)), Answer::Closed, "{early:?}: not a yes, and not a No either");
            assert_eq!(answer(NO, Some(early)), Answer::No, "{early:?}: a No counts at once");
        }
        assert_eq!(answer(YES, Some(ARMS_AFTER)), Answer::Yes);
        assert_eq!(answer(YES, None), Answer::Closed, "a dialog that never said it was up");
    }

    #[test]
    fn its_yes_is_armed_once_and_not_before_the_dialog_was_up_a_second() {
        let since = Instant::now();
        let mut shown = Shown::default();
        assert!(!shown.arms_at(since), "not up yet");
        shown.since = Some(since);
        assert!(!shown.arms_at(since + ARMS_AFTER - Duration::from_millis(1)));
        assert!(shown.arms_at(since + ARMS_AFTER));
        assert!(!shown.arms_at(since + ARMS_AFTER + ARMS_AFTER), "once");
    }

    /// Real dialogs one at a time: with two up at once in one process, on desktops of their own or not, the system fails one of them now and then.
    static ONE_DIALOG: Mutex<()> = Mutex::new(());

    /// A desktop nobody sees: no window on it shows on the person's screen, takes their focus or makes a sound, as nothing ever switches to it.
    pub(in crate::home::commands) struct Hidden {
        desktop: HDESK,
        _one: MutexGuard<'static, ()>,
    }

    impl Hidden {
        pub(in crate::home::commands) fn new() -> Option<Self> {
            let one = ONE_DIALOG.lock().unwrap_or_else(PoisonError::into_inner);
            let name = HSTRING::from(format!("example-home-dialog-{}", std::process::id()));
            let access = DESKTOP_CREATEWINDOW.0 | DESKTOP_CREATEMENU.0 | DESKTOP_READOBJECTS.0 | DESKTOP_WRITEOBJECTS.0;
            // SAFETY: a name alive for the call, and no device, mode or attributes; the handle is closed by the drop.
            unsafe { CreateDesktopW(&name, None, None, DESKTOP_CONTROL_FLAGS(0), access, None) }.ok().map(|desktop| Self { desktop, _one: one })
        }

        /// The desktop's handle, for the threads that join it.
        pub(in crate::home::commands) fn raw(&self) -> usize {
            self.desktop.0 as usize
        }

        /// This thread on the desktop, so it can reach what is on it: a window's messages come only from its own desktop.
        pub(in crate::home::commands) fn join(raw: usize) {
            // SAFETY: the handle of the open desktop, which outlives the threads this is called on, none of which has a window yet.
            unsafe { SetThreadDesktop(HDESK(raw as *mut c_void)) }.expect("on the hidden desktop");
        }
    }

    impl Drop for Hidden {
        fn drop(&mut self) {
            // SAFETY: the desktop `new` made, closed once, with every thread on it gone.
            let _ = unsafe { CloseDesktop(self.desktop) };
        }
    }

    fn words() -> Confirmation {
        Confirmation { title: String::from("Keep this?"), lines: vec![String::from("A line.")], allow: String::from("Keep"), dont: String::from("Not Now") }
    }

    /// How long anything here is given. Much longer than any of it takes, so a busy machine fails nothing.
    const WAIT: Duration = Duration::from_secs(60);

    /// Runs the real dialog on the desktop, with `press` acting on it once it says it is up, as a person would, and gives what it answered.
    fn answered_on(hidden: &Hidden, press: impl FnOnce(HWND, &Receiver<Heard>) + Send) -> Answer {
        let desktop = hidden.raw();
        let (tell, heard) = mpsc::channel();
        std::thread::scope(|scope| {
            let asked = scope.spawn(move || {
                // A panic here shows nothing: it comes before the dialog does.
                Hidden::join(desktop);
                until_answered(None, &words(), &mut Shown { heard: Some(tell), ..Shown::default() })
            });
            scope.spawn(move || {
                Hidden::join(desktop);
                let Heard::Up(dialog) = heard.recv_timeout(WAIT).expect("the dialog came") else { panic!("it armed before it was up") };
                press(HWND(dialog as *mut c_void), &heard);
            });
            asked.join().expect("asked")
        })
    }

    fn click(dialog: HWND, button: i32) {
        // SAFETY: the dialog, at worst gone by now, which fails the call, and plain values.
        let _ = unsafe { PostMessageW(Some(dialog), TDM_CLICK_BUTTON.0.cast_unsigned(), WPARAM(button as usize), LPARAM(0)) };
    }

    /// The real task dialog, on a desktop nobody sees, so nothing reaches the person's screen: what no fake can say of the system's own.
    #[test]
    fn the_real_dialog_defaults_to_no_and_takes_no_yes_before_its_second() {
        let Some(hidden) = Hidden::new() else {
            eprintln!("this session makes no desktop: the real dialog's test didn't run");
            return;
        };
        assert_eq!(answered_on(&hidden, |dialog, _| click(dialog, NO)), Answer::No, "the refusing button");
        let returned = answered_on(&hidden, |dialog, _| {
            // SAFETY: the dialog, and a key's plain values, posted as the keyboard's are, which its own loop takes for the default button's.
            let _ = unsafe { PostMessageW(Some(dialog), WM_KEYDOWN, WPARAM(usize::from(VK_RETURN.0)), LPARAM(0)) };
            let until = Instant::now() + WAIT;
            // SAFETY: a window handle, at worst naming nothing now.
            while unsafe { IsWindow(Some(dialog)) }.as_bool() {
                assert!(Instant::now() < until, "Return answers it by itself");
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        assert_eq!(returned, Answer::No, "Return is the refusing choice");
        let closed = answered_on(&hidden, |dialog, _| {
            // SAFETY: the dialog, with a message of no arguments.
            let _ = unsafe { PostMessageW(Some(dialog), WM_CLOSE, WPARAM(0), LPARAM(0)) };
        });
        assert_eq!(closed, Answer::Closed, "its close button is no answer");
        // Clicked the moment it is up, by a message, as a click can't reach it greyed: it still counts for nothing.
        assert_eq!(answered_on(&hidden, |dialog, _| click(dialog, YES)), Answer::Closed, "no yes before its second");
        let began = Instant::now();
        let late = answered_on(&hidden, |dialog, heard| {
            assert!(matches!(heard.recv_timeout(WAIT), Ok(Heard::Armed)), "the system's timer arms it");
            click(dialog, YES);
        });
        assert_eq!(late, Answer::Yes);
        assert!(began.elapsed() >= ARMS_AFTER, "and not before its second");
    }
}
