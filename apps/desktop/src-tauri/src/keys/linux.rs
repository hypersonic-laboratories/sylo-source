//! Linux's keys: software keys in files, and the check of the person for them (`soft`): the password of the person's own Linux account, typed into a dialog the app
//! draws with GTK over its window and checked by PAM, the system's own way to check a password, for the account the app runs as, with the
//! `login` service every desktop distribution configures. PAM is reached by hand through `libpam.so.0`, loaded when a check first runs, so
//! the app links nothing more and starts where PAM is missing (it then refuses every presence key's signature: no check, no signature).
//!
//! The password is held only for the check: in the dialog's entry until it closes (cleared then), in one buffer of the app's that is wiped
//! once PAM answered, and in the copy PAM is handed, which PAM frees itself. Three wrong passwords end the check. Nothing is logged.
//!
//! The key files are sealed at rest under a wrap key the person's login keyring keeps (`secret_service`, the Secret Service through libsecret,
//! loaded by hand like PAM). The one claim that earns: a copy of this computer's key folder made after the files were sealed, from a backup or a
//! disk, is not the device without the person's login keyring (a copy from before the first sealing still holds plain keys). Nothing more: the keyring is open to every program the person runs while they are logged in, the keys stay
//! software and the check stays the app's own dialog, so the device stays `soft` and its checks stay `passcode` (crypto objects spec, rule 244),
//! and saved logins keep coming from the phone, the Mac or the web key page. With no keyring (a headless session, SSH, a minimal desktop) the
//! files stay plain, as before, until a session has one. A sealed folder with its keyring locked or gone answers `unavailable` and never "no key",
//! so nothing makes new keys over it. If the keyring is reset (a forgotten password) its wrap key and the sealed keys are lost: the person removes
//! this computer and adds it again (`--remove-local-data` clears the folder).
//!
//! PAM's declarations below are as Linux-PAM's `security/pam_appl.h` and `_pam_types.h` give them.

#![allow(unsafe_code)]

use std::ffi::{CStr, CString, c_char, c_int, c_void};
use std::path::PathBuf;
use std::ptr;
use std::sync::mpsc;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use tauri::{AppHandle, Manager};
use zeroize::Zeroizing;

use super::Refusal;
use super::soft::{Presence, SoftKeys};

mod secret_service;
use crate::hands::copy;

/// How many passwords one check takes before it gives up.
const TRIES: usize = 3;
/// How long a check waits for the person before giving up on them.
const CHECK_WAIT: Duration = Duration::from_secs(300);

// `_pam_types.h`: return codes, flags and conversation styles.
const PAM_SUCCESS: c_int = 0;
const PAM_BUF_ERR: c_int = 5;
const PAM_AUTH_ERR: c_int = 7;
const PAM_MAXTRIES: c_int = 11;
const PAM_CONV_ERR: c_int = 19;
const PAM_SILENT: c_int = 0x8000;
const PAM_DISALLOW_NULL_AUTHTOK: c_int = 0x0001;
const PAM_PROMPT_ECHO_OFF: c_int = 1;
const PAM_PROMPT_ECHO_ON: c_int = 2;
const PAM_ERROR_MSG: c_int = 3;
const PAM_TEXT_INFO: c_int = 4;

/// `struct pam_message`.
#[repr(C)]
pub struct PamMessage {
    msg_style: c_int,
    // PAM's text for the prompt, never read: the dialog shows the page's words and Sylo's own, never a module's.
    _msg: *const c_char,
}

/// `struct pam_response`: PAM frees `resp` and the array itself with `free`, so both come from `malloc`.
#[repr(C)]
pub struct PamResponse {
    resp: *mut c_char,
    // Unused by Linux-PAM, which wants it zero, as calloc leaves it.
    _resp_retcode: c_int,
}

/// `struct pam_conv`.
#[repr(C)]
struct PamConv {
    conv: extern "C" fn(c_int, *mut *const PamMessage, *mut *mut PamResponse, *mut c_void) -> c_int,
    appdata_ptr: *mut c_void,
}

type PamStart = unsafe extern "C" fn(*const c_char, *const c_char, *const PamConv, *mut *mut c_void) -> c_int;
type PamCall = unsafe extern "C" fn(*mut c_void, c_int) -> c_int;

/// The PAM functions this check calls, loaded once.
struct Pam {
    start: PamStart,
    authenticate: PamCall,
    account: PamCall,
    end: PamCall,
}

fn pam() -> Option<&'static Pam> {
    static PAM: OnceLock<Option<Pam>> = OnceLock::new();
    PAM.get_or_init(|| {
        // SAFETY: dlopen takes a NUL-terminated name and flags; the library stays loaded for the process's life (it is never closed).
        let library = unsafe { libc::dlopen(c"libpam.so.0".as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL) };
        if library.is_null() {
            return None;
        }
        let symbol = |name: &CStr| {
            // SAFETY: dlsym takes the handle dlopen gave and a NUL-terminated name, and gives the symbol's address or null.
            let found = unsafe { libc::dlsym(library, name.as_ptr()) };
            (!found.is_null()).then_some(found)
        };
        let (start, authenticate, account, end) = (symbol(c"pam_start")?, symbol(c"pam_authenticate")?, symbol(c"pam_acct_mgmt")?, symbol(c"pam_end")?);
        // SAFETY: each address is the libpam function of that name, whose C declaration (pam_appl.h) the type above matches.
        unsafe {
            Some(Pam {
                start: std::mem::transmute::<*mut c_void, PamStart>(start),
                authenticate: std::mem::transmute::<*mut c_void, PamCall>(authenticate),
                account: std::mem::transmute::<*mut c_void, PamCall>(account),
                end: std::mem::transmute::<*mut c_void, PamCall>(end),
            })
        }
    })
    .as_ref()
}

/// What the conversation answers with: the password, given once.
struct Answer {
    password: Zeroizing<Vec<u8>>,
    given: bool,
}

/// A copy of `bytes` with a NUL after it, in memory from `malloc`, for PAM to free; null when there is no memory.
fn malloc_copy(bytes: &[u8]) -> *mut c_char {
    // SAFETY: malloc gives `len + 1` bytes or null.
    let copy = unsafe { libc::malloc(bytes.len() + 1) }.cast::<u8>();
    if !copy.is_null() {
        // SAFETY: `copy` holds `len + 1` bytes; the password is copied in and a NUL put after it.
        unsafe {
            ptr::copy_nonoverlapping(bytes.as_ptr(), copy, bytes.len());
            *copy.add(bytes.len()) = 0;
        }
    }
    copy.cast()
}

/// The conversation PAM calls (`pam_conv`): a hidden prompt gets the password, once; information and errors get no answer; anything else,
/// a visible prompt (a user name) among it, is refused, so a module that asks for more than the password fails the check.
extern "C" fn conversation(count: c_int, messages: *mut *const PamMessage, responses: *mut *mut PamResponse, data: *mut c_void) -> c_int {
    let Ok(count) = usize::try_from(count) else {
        return PAM_CONV_ERR;
    };
    if count == 0 || count > 32 || messages.is_null() || responses.is_null() || data.is_null() {
        return PAM_CONV_ERR;
    }
    // SAFETY: `data` is the `Answer` the check gave pam_start, alive for the whole of pam_authenticate, which calls this on its thread.
    let answer = unsafe { &mut *data.cast::<Answer>() };
    // SAFETY: calloc gives `count` zeroed responses or null; PAM frees the array with free.
    let replies = unsafe { libc::calloc(count, std::mem::size_of::<PamResponse>()) }.cast::<PamResponse>();
    if replies.is_null() {
        return PAM_BUF_ERR;
    }
    for index in 0..count {
        // SAFETY: Linux-PAM passes an array of `count` message pointers.
        let message = unsafe { *messages.add(index) };
        if message.is_null() {
            free_replies(replies, count);
            return PAM_CONV_ERR;
        }
        // SAFETY: a message PAM gave, valid for this call.
        let style = unsafe { (*message).msg_style };
        let reply = match style {
            PAM_PROMPT_ECHO_OFF if !answer.given => {
                answer.given = true;
                let copy = malloc_copy(&answer.password);
                if copy.is_null() {
                    free_replies(replies, count);
                    return PAM_BUF_ERR;
                }
                copy
            }
            PAM_ERROR_MSG | PAM_TEXT_INFO => ptr::null_mut(),
            // A visible prompt asks for a name, which the check never gives; a second hidden one, or a style this doesn't know, fails too.
            PAM_PROMPT_ECHO_ON => {
                free_replies(replies, count);
                return PAM_CONV_ERR;
            }
            _ => {
                free_replies(replies, count);
                return PAM_CONV_ERR;
            }
        };
        // SAFETY: `replies` holds `count` responses, and `index` is below it.
        unsafe { (*replies.add(index)).resp = reply };
    }
    // SAFETY: `responses` is PAM's place for the array, which PAM now owns.
    unsafe { *responses = replies };
    PAM_SUCCESS
}

/// Frees what a conversation that failed half-way made: each answer, wiped, and the array.
fn free_replies(replies: *mut PamResponse, count: usize) {
    for index in 0..count {
        // SAFETY: `replies` holds `count` responses, each null or a `malloc_copy`, NUL-terminated.
        unsafe {
            let reply = (*replies.add(index)).resp;
            if !reply.is_null() {
                let length = libc::strlen(reply);
                ptr::write_bytes(reply, 0, length);
                libc::free(reply.cast());
            }
        }
    }
    // SAFETY: the array calloc gave, freed once.
    unsafe { libc::free(replies.cast()) };
}

/// Why PAM didn't pass a password.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failed {
    /// The password isn't the account's.
    Wrong,
    /// PAM isn't there, or couldn't check (no account name, a module that asked for more, an error of its own).
    Unchecked(c_int),
}

/// Checks `password` for `user` with the `service` stack, as a login would: authenticated, then the account allowed now.
pub fn authenticate(service: &str, user: &str, password: &[u8]) -> Result<(), Failed> {
    let pam = pam().ok_or(Failed::Unchecked(-1))?;
    let (Ok(service), Ok(user)) = (CString::new(service), CString::new(user)) else {
        return Err(Failed::Unchecked(-2));
    };
    let mut answer = Answer { password: Zeroizing::new(password.to_vec()), given: false };
    let conv = PamConv { conv: conversation, appdata_ptr: ptr::from_mut(&mut answer).cast() };
    let mut handle: *mut c_void = ptr::null_mut();
    // SAFETY: NUL-terminated service and user names, a conversation that lives until pam_end below, and a place for the handle.
    let started = unsafe { (pam.start)(service.as_ptr(), user.as_ptr(), &conv, &mut handle) };
    if started != PAM_SUCCESS || handle.is_null() {
        return Err(Failed::Unchecked(started));
    }
    // SAFETY: the handle pam_start gave, used before pam_end and never after.
    let status = unsafe {
        let mut status = (pam.authenticate)(handle, PAM_SILENT | PAM_DISALLOW_NULL_AUTHTOK);
        if status == PAM_SUCCESS {
            status = (pam.account)(handle, PAM_SILENT);
        }
        (pam.end)(handle, status);
        status
    };
    match status {
        PAM_SUCCESS => Ok(()),
        PAM_AUTH_ERR | PAM_MAXTRIES => Err(Failed::Wrong),
        other => Err(Failed::Unchecked(other)),
    }
}

/// The account the app runs as, by name, as PAM checks it.
fn account() -> Option<String> {
    // SAFETY: getuid can't fail; getpwuid_r fills `entry` from `buffer`, which outlive the call, and gives 0 with `found` set when it found one.
    unsafe {
        let mut entry: libc::passwd = std::mem::zeroed();
        let mut buffer = vec![0 as c_char; 4096];
        let mut found: *mut libc::passwd = ptr::null_mut();
        let status = libc::getpwuid_r(libc::getuid(), &mut entry, buffer.as_mut_ptr(), buffer.len(), &mut found);
        if status != 0 || found.is_null() || entry.pw_name.is_null() {
            return None;
        }
        CStr::from_ptr(entry.pw_name).to_str().ok().map(str::to_owned)
    }
}

/// Asks the person for their password in the app's own dialog: `Some` with what they typed, or `None` when they cancelled.
pub type Ask = Arc<dyn Fn(&str, bool) -> Option<Zeroizing<String>> + Send + Sync>;

/// The check: the dialog, then PAM, up to three times.
pub struct PasswordCheck {
    ask: Ask,
}

impl Presence for PasswordCheck {
    fn check(&self, prompt: &str) -> Result<(), Refusal> {
        let user = account().ok_or(Refusal::Unavailable)?;
        if pam().is_none() {
            return Err(Refusal::Unavailable);
        }
        for attempt in 0..TRIES {
            let Some(password) = (self.ask)(prompt, attempt > 0) else {
                return Err(Refusal::Cancelled);
            };
            match authenticate("login", &user, password.as_bytes()) {
                Ok(()) => return Ok(()),
                Err(Failed::Wrong) => {}
                Err(Failed::Unchecked(status)) => return Err(Refusal::failed(format!("pam:{status}"))),
            }
        }
        Err(Refusal::failed("password"))
    }
}

/// The password dialog, drawn on the main thread over the window `main`: the page's prompt, a hidden entry, Cancel and Confirm; after a
/// wrong password, a line saying so. Blocks the calling thread (never the main one) until the person answers.
pub fn asker(app: AppHandle) -> Ask {
    Arc::new(move |prompt: &str, again: bool| {
        let (sender, receiver) = mpsc::channel::<Option<Zeroizing<String>>>();
        let prompt = prompt.to_owned();
        let shown = app.clone();
        let ran = app.run_on_main_thread(move || {
            use gtk::prelude::*;
            let parent = shown.get_webview_window("main").and_then(|window| window.gtk_window().ok());
            let dialog = gtk::Dialog::with_buttons(
                Some(copy::template("keys.linux.title")),
                parent.as_ref(),
                gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
                &[(copy::template("keys.linux.cancel"), gtk::ResponseType::Cancel), (copy::template("keys.linux.confirm"), gtk::ResponseType::Accept)],
            );
            dialog.set_default_response(gtk::ResponseType::Accept);
            dialog.set_keep_above(true);
            let content = dialog.content_area();
            content.set_spacing(8);
            content.set_border_width(16);
            let said = gtk::Label::new(Some(prompt.as_str()));
            said.set_line_wrap(true);
            said.set_xalign(0.0);
            content.pack_start(&said, false, false, 0);
            let hint = gtk::Label::new(Some(copy::template(if again { "keys.linux.wrong" } else { "keys.linux.password" })));
            hint.set_xalign(0.0);
            content.pack_start(&hint, false, false, 0);
            let entry = gtk::Entry::new();
            entry.set_visibility(false);
            entry.set_input_purpose(gtk::InputPurpose::Password);
            entry.set_activates_default(true);
            content.pack_start(&entry, false, false, 0);
            let sender = std::cell::RefCell::new(Some(sender));
            dialog.connect_response(move |dialog, response| {
                let typed = (response == gtk::ResponseType::Accept).then(|| Zeroizing::new(entry.text().to_string()));
                entry.set_text("");
                if let Some(sender) = sender.borrow_mut().take() {
                    let _ = sender.send(typed.filter(|typed| !typed.is_empty()));
                }
                dialog.hide();
                // SAFETY: the dialog is this closure's alone (made here, held by no other code), and GTK lets a widget be destroyed from
                // its own signal's handler.
                unsafe { dialog.destroy() };
            });
            dialog.show_all();
            dialog.present();
        });
        if ran.is_err() {
            return None;
        }
        receiver.recv_timeout(CHECK_WAIT).ok().flatten()
    })
}

/// Linux's keys: software keys in `dir`, sealed at rest under the login keyring's wrap key where there is one, checked with the account's
/// password. Never a development build's fallback: the device is marked `soft`, which production takes.
pub fn open(dir: PathBuf, ask: Ask) -> SoftKeys {
    let seal = secret_service::seal_for(&dir);
    SoftKeys::sealed(dir, Arc::new(PasswordCheck { ask }), seal)
}

#[cfg(test)]
mod tests {
    use std::ffi::{CStr, c_void};
    use std::ptr;

    use std::sync::Arc;

    use zeroize::Zeroizing;

    use super::secret_service::KeyringSeal;
    use super::secret_service::fake::Fake;
    use super::{
        Answer, PAM_CONV_ERR, PAM_ERROR_MSG, PAM_PROMPT_ECHO_OFF, PAM_PROMPT_ECHO_ON, PAM_SUCCESS, PAM_TEXT_INFO, PamMessage, PamResponse, conversation,
        free_replies,
    };
    use super::{PasswordCheck, SoftKeys};
    use crate::keys::soft::Readiness;
    use crate::keys::{Biometrics, Level, Purpose, Refusal, Store as _};

    fn converse(styles: &[i32], answer: &mut Answer) -> (i32, Vec<Option<String>>) {
        let texts: Vec<PamMessage> = styles.iter().map(|style| PamMessage { msg_style: *style, _msg: c"Password:".as_ptr() }).collect();
        let mut pointers: Vec<*const PamMessage> = texts.iter().map(std::ptr::from_ref).collect();
        let mut replies: *mut PamResponse = ptr::null_mut();
        let count = i32::try_from(styles.len()).unwrap();
        let status = conversation(count, pointers.as_mut_ptr(), &mut replies, std::ptr::from_mut(answer).cast::<c_void>());
        if status != PAM_SUCCESS {
            assert!(replies.is_null());
            return (status, Vec::new());
        }
        let read = (0..styles.len())
            .map(|index| {
                // SAFETY: the array the conversation made, `count` long; each answer null or NUL-terminated.
                let reply = unsafe { (*replies.add(index)).resp };
                if reply.is_null() {
                    return None;
                }
                // SAFETY: a non-null answer is a `malloc_copy`, NUL-terminated, alive until `free_replies` below.
                let text = unsafe { CStr::from_ptr(reply) };
                Some(text.to_string_lossy().into_owned())
            })
            .collect();
        free_replies(replies, styles.len());
        (status, read)
    }

    fn answer(password: &str) -> Answer {
        Answer { password: Zeroizing::new(password.as_bytes().to_vec()), given: false }
    }

    #[test]
    fn a_hidden_prompt_gets_the_password_once_and_notes_get_nothing() {
        let mut given = answer("correct horse");
        let (status, replies) = converse(&[PAM_TEXT_INFO, PAM_PROMPT_ECHO_OFF, PAM_ERROR_MSG], &mut given);
        assert_eq!(status, PAM_SUCCESS);
        assert_eq!(replies, [None, Some(String::from("correct horse")), None]);
        assert_eq!(converse(&[PAM_PROMPT_ECHO_OFF], &mut given).0, PAM_CONV_ERR, "the password is given once");
    }

    #[test]
    fn a_visible_prompt_or_anything_else_fails_the_conversation() {
        assert_eq!(converse(&[PAM_PROMPT_ECHO_ON], &mut answer("x")).0, PAM_CONV_ERR);
        assert_eq!(converse(&[PAM_PROMPT_ECHO_OFF, 99], &mut answer("x")).0, PAM_CONV_ERR);
        assert_eq!(converse(&[], &mut answer("x")).0, PAM_CONV_ERR);
    }

    /// PAM itself on a real Linux desktop, with the account's password typed into `SYLO_TEST_PASSWORD`; run by hand as the PR's manual list
    /// says: `SYLO_TEST_PASSWORD=… cargo test keys::linux::tests::on_device -- --ignored`.
    #[test]
    #[ignore = "needs a Linux desktop with PAM and the account's own password"]
    fn on_device_pam_takes_the_accounts_password_and_refuses_another() {
        let user = super::account().expect("an account");
        let password = std::env::var("SYLO_TEST_PASSWORD").expect("SYLO_TEST_PASSWORD");
        assert_eq!(super::authenticate("login", &user, password.as_bytes()), Ok(()));
        assert_eq!(super::authenticate("login", &user, b"not the password"), Err(super::Failed::Wrong));
    }

    /// The Linux store over a keyring double, in a folder of its own.
    fn linux_keys(name: &str, ready: Readiness) -> (SoftKeys, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("sylo-linux-keys-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let ask: super::Ask = Arc::new(|_: &str, _: bool| None);
        let seal = Arc::new(KeyringSeal::new(Fake::new(ready)));
        (SoftKeys::sealed(dir.join("keys"), Arc::new(PasswordCheck { ask }), seal), dir)
    }

    /// The claim is the at-rest one and no more: with a keyring ready, the files are sealed and the device is still software, with passcode
    /// checks and no biometric. (`user_verified` is the trait's default `false` here: nothing in this file overrides it, which a reviewer checks.)
    #[test]
    fn secret_service_present_stays_soft() {
        let (keys, dir) = linux_keys("present", Readiness::Ready);
        let made = keys.generate("sylo.tag.passcode", Purpose::Passcode).unwrap();
        assert_eq!(made.level, Level::Software);
        assert!(matches!(keys.biometrics(), Biometrics::Unavailable));
        assert!(!keys.software_fallback(), "the device is soft, not dev");
        assert_eq!(keys.generate("sylo.tag.biometric", Purpose::Biometric), Err(Refusal::Unavailable));
        assert!(std::fs::read(dir.join("keys/sylo.tag.passcode.key")).unwrap().starts_with(b"sylokey2"), "and the file is sealed");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn absent_stays_soft() {
        let (keys, dir) = linux_keys("absent", Readiness::Absent);
        let made = keys.generate("sylo.tag.passcode", Purpose::Passcode).unwrap();
        assert_eq!(made.level, Level::Software);
        assert!(matches!(keys.biometrics(), Biometrics::Unavailable));
        assert!(std::fs::read(dir.join("keys/sylo.tag.passcode.key")).unwrap().starts_with(b"sylokey1"), "plain, as before");
        let _ = std::fs::remove_dir_all(dir);
    }
}
