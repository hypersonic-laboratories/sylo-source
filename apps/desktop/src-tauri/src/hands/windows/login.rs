//! Opening at login on a PC: a value named after the app's identifier under the person's own `Run` key, which Windows reads as they sign in, holding the
//! command `"<the app>" --login`, so the app starts with its window hidden and only its tray icon shows (`window`). The value being there is the setting,
//! unless the person turned the app off in Task Manager's Startup apps (or Settings, Apps, Startup), which Windows keeps beside it under
//! `StartupApproved`: then it reads as off, and turning it on here clears that, as their own press there would. Nothing here starts anything.
//!
//! Offered only in a channel's build, as a Mac offers it in Sylo.app alone: a developer's would point Windows at a build folder. Turning it off, and
//! `--remove-local-data`, take both values away.

#![allow(unsafe_code)]

use std::fs;
use std::path::{Path, PathBuf};

use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_ROUTINE_FLAGS, REG_SZ, RRF_RT_REG_BINARY, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW,
};
use windows::core::HSTRING;

use super::super::login::AT_LOGIN;

/// The person's own `Run` key, under `HKEY_CURRENT_USER`.
const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// Where Task Manager keeps the person's own On and Off for each `Run` value. Not documented: as Windows writes it, a value's first byte is even while
/// the app may start (2 or 6) and odd once the person turned it off (3 or 7).
const APPROVED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

/// The values of the person's own hive this reads and writes: the registry in the app, a map in the tests, so no test writes a `Run` value.
pub trait Hive {
    /// A text value, or none where there is none of that kind.
    fn text(&self, key: &str, name: &str) -> Option<String>;
    /// A binary value, or none where there is none of that kind.
    fn bytes(&self, key: &str, name: &str) -> Option<Vec<u8>>;
    /// Writes a text value, making its key where there is none; false when it couldn't be kept.
    fn set_text(&self, key: &str, name: &str, text: &str) -> bool;
    /// Removes a value; true once it isn't there, as when it never was.
    fn remove(&self, key: &str, name: &str) -> bool;
}

/// The command the value holds for the program at `exe`: its path quoted, then `--login`. None for a path the value couldn't hold as it is: one that is
/// relative, on the network, or holds a quote or a control character.
pub fn command_line(exe: &Path) -> Option<String> {
    let text = exe.to_str()?;
    let plain = exe.is_absolute() && !text.starts_with(r"\\") && !text.chars().any(|char| char == '"' || char.is_control());
    plain.then(|| format!("\"{text}\" {AT_LOGIN}"))
}

/// Whether the person turned the app off in Task Manager.
fn turned_off(hive: &dyn Hive, name: &str) -> bool {
    hive.bytes(APPROVED, name).and_then(|bytes| bytes.first().copied()).is_some_and(|first| first & 1 == 1)
}

/// Whether the app `name` opens at login: its value is there, and the person didn't turn it off in Task Manager.
pub fn is_on(hive: &dyn Hive, name: &str) -> bool {
    hive.text(RUN, name).is_some() && !turned_off(hive, name)
}

/// Opens the program at `exe` at login from now on (`on`), or no longer; false when that couldn't be kept. Off takes both values away; on writes the
/// value as it should be, whatever was there, and clears an Off of Task Manager's.
pub fn set(hive: &dyn Hive, name: &str, exe: &Path, on: bool) -> bool {
    if !on {
        return forget_in(hive, name);
    }
    let Some(command) = command_line(exe) else {
        return false;
    };
    hive.set_text(RUN, name, &command) && (!turned_off(hive, name) || hive.remove(APPROVED, name))
}

/// Takes both values of the app `name` away; true once neither is there.
fn forget_in(hive: &dyn Hive, name: &str) -> bool {
    let run = hive.remove(RUN, name);
    hive.remove(APPROVED, name) && run
}

/// This program's own path, as a value names it: canonical, without the `\\?\` that canonicalizing adds.
pub fn this_program() -> Option<PathBuf> {
    std::env::current_exe().and_then(fs::canonicalize).ok().map(crate::hands::browser_manifest::plain_path)
}

/// For `--remove-local-data`: the values of the app `identifier` taken away, whichever build's they were. True once neither is there.
pub fn forget(identifier: &str) -> bool {
    !crate::local_data::is_identifier(identifier) || forget_in(&Registry, identifier)
}

/// The person's own hive, `HKEY_CURRENT_USER`, through the registry's own API.
pub struct Registry;

impl Registry {
    fn read(key: &str, name: &str, kind: REG_ROUTINE_FLAGS) -> Option<Vec<u8>> {
        let (key, name) = (HSTRING::from(key), HSTRING::from(name));
        let mut size = 0_u32;
        // SAFETY: a key and a value name that live through the call; with no buffer, this only asks how many bytes the value takes.
        if unsafe { RegGetValueW(HKEY_CURRENT_USER, &key, &name, kind, None, None, Some(&raw mut size)) } != ERROR_SUCCESS {
            return None;
        }
        let mut buffer = vec![0_u8; size as usize];
        // SAFETY: as above, with a buffer of the `size` bytes it asked for; the call writes no more and says how many it wrote.
        let read = unsafe { RegGetValueW(HKEY_CURRENT_USER, &key, &name, kind, None, Some(buffer.as_mut_ptr().cast()), Some(&raw mut size)) };
        if read != ERROR_SUCCESS {
            return None;
        }
        buffer.truncate(size as usize);
        Some(buffer)
    }
}

impl Hive for Registry {
    fn text(&self, key: &str, name: &str) -> Option<String> {
        let bytes = Self::read(key, name, RRF_RT_REG_SZ)?;
        let wide: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|unit| u16::from_le_bytes(*unit)).collect();
        // The size counts the text's end.
        let end = wide.iter().position(|unit| *unit == 0).unwrap_or(wide.len());
        String::from_utf16(&wide[..end]).ok()
    }

    fn bytes(&self, key: &str, name: &str) -> Option<Vec<u8>> {
        Self::read(key, name, RRF_RT_REG_BINARY)
    }

    fn set_text(&self, key: &str, name: &str, text: &str) -> bool {
        let value: Vec<u16> = text.encode_utf16().chain([0]).collect();
        let Ok(bytes) = u32::try_from(value.len() * 2) else {
            return false;
        };
        let (key, name) = (HSTRING::from(key), HSTRING::from(name));
        // SAFETY: a key, a value name and a value that end in 0 and live through the call; `bytes` is the value's size with its end, and the key is made
        // if it is not there.
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &key, &name, REG_SZ.0, Some(value.as_ptr().cast()), bytes) == ERROR_SUCCESS }
    }

    fn remove(&self, key: &str, name: &str) -> bool {
        let (key, name) = (HSTRING::from(key), HSTRING::from(name));
        // SAFETY: a key and a value name that live through the call; it removes that value alone.
        let removed = unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, &key, &name) };
        removed == ERROR_SUCCESS || removed == ERROR_FILE_NOT_FOUND
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;
    use std::collections::HashMap;
    use std::path::Path;

    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, REG_BINARY, RegDeleteKeyW, RegDeleteTreeW, RegSetKeyValueW};
    use windows::core::HSTRING;

    use super::{APPROVED, Hive, RUN, Registry, command_line, forget_in, is_on, set};

    const NAME: &str = "im.sylo.desktop.staging";
    const EXE: &str = r"C:\Users\ana\AppData\Local\Sylo Staging\sylo-desktop-staging.exe";

    /// A hive in memory: what a test reads and writes in place of the person's own.
    #[derive(Default)]
    struct Map {
        texts: RefCell<HashMap<(String, String), String>>,
        bytes: RefCell<HashMap<(String, String), Vec<u8>>>,
        refuses: bool,
    }

    impl Hive for Map {
        fn text(&self, key: &str, name: &str) -> Option<String> {
            self.texts.borrow().get(&(String::from(key), String::from(name))).cloned()
        }

        fn bytes(&self, key: &str, name: &str) -> Option<Vec<u8>> {
            self.bytes.borrow().get(&(String::from(key), String::from(name))).cloned()
        }

        fn set_text(&self, key: &str, name: &str, text: &str) -> bool {
            if self.refuses {
                return false;
            }
            self.texts.borrow_mut().insert((String::from(key), String::from(name)), String::from(text));
            true
        }

        fn remove(&self, key: &str, name: &str) -> bool {
            let at = (String::from(key), String::from(name));
            self.texts.borrow_mut().remove(&at);
            self.bytes.borrow_mut().remove(&at);
            !self.refuses
        }
    }

    impl Map {
        fn turned_off_in_task_manager(&self) {
            self.bytes.borrow_mut().insert((String::from(APPROVED), String::from(NAME)), vec![3, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
        }
    }

    #[test]
    fn the_value_runs_the_program_quoted_with_login() {
        assert_eq!(command_line(Path::new(EXE)).as_deref(), Some(r#""C:\Users\ana\AppData\Local\Sylo Staging\sylo-desktop-staging.exe" --login"#));
        assert_eq!(command_line(Path::new(r"C:\Users\Zoë\Sylo\sylo-desktop.exe")).as_deref(), Some(r#""C:\Users\Zoë\Sylo\sylo-desktop.exe" --login"#));
        for refused in [r"sylo-desktop.exe", r"Sylo\sylo-desktop.exe", r"\\server\share\sylo-desktop.exe", "C:\\a\"b\\sylo-desktop.exe", "C:\\a\nb\\sylo.exe"] {
            assert_eq!(command_line(Path::new(refused)), None, "{refused:?}");
        }
    }

    #[test]
    fn on_writes_the_value_and_off_takes_it_away() {
        let hive = Map::default();
        assert!(!is_on(&hive, NAME));
        assert!(set(&hive, NAME, Path::new(EXE), true));
        assert!(is_on(&hive, NAME));
        assert_eq!(hive.text(RUN, NAME), command_line(Path::new(EXE)));
        assert!(set(&hive, NAME, Path::new(EXE), false));
        assert!(!is_on(&hive, NAME) && hive.text(RUN, NAME).is_none());
        // Each channel's app has a value of its own.
        assert!(set(&hive, "im.sylo.desktop", Path::new(EXE), true));
        assert!(!is_on(&hive, NAME));
    }

    #[test]
    fn a_value_someone_else_changed_still_counts_and_on_writes_it_as_it_should_be() {
        let hive = Map::default();
        hive.texts.borrow_mut().insert((String::from(RUN), String::from(NAME)), String::from(r"C:\old\sylo-desktop.exe"));
        assert!(is_on(&hive, NAME));
        assert!(set(&hive, NAME, Path::new(EXE), true));
        assert_eq!(hive.text(RUN, NAME), command_line(Path::new(EXE)));
    }

    // Task Manager's Off is the person's: the value reads as off while it stands, and their press on here clears it.
    #[test]
    fn an_off_in_task_manager_reads_off_and_on_here_clears_it() {
        let hive = Map::default();
        assert!(set(&hive, NAME, Path::new(EXE), true));
        hive.turned_off_in_task_manager();
        assert!(!is_on(&hive, NAME));
        assert!(set(&hive, NAME, Path::new(EXE), true));
        assert!(is_on(&hive, NAME) && hive.bytes(APPROVED, NAME).is_none());
        // An On of Task Manager's stays as it is.
        hive.bytes.borrow_mut().insert((String::from(APPROVED), String::from(NAME)), vec![2, 0, 0, 0]);
        assert!(is_on(&hive, NAME));
        assert!(set(&hive, NAME, Path::new(EXE), true));
        assert_eq!(hive.bytes(APPROVED, NAME), Some(vec![2, 0, 0, 0]));
        // Off, or the app's data removed, takes both away.
        hive.turned_off_in_task_manager();
        assert!(forget_in(&hive, NAME));
        assert!(hive.text(RUN, NAME).is_none() && hive.bytes(APPROVED, NAME).is_none());
    }

    #[test]
    fn what_couldnt_be_kept_says_so() {
        let hive = Map { refuses: true, ..Map::default() };
        assert!(!set(&hive, NAME, Path::new(EXE), true));
        assert!(!set(&hive, NAME, Path::new(EXE), false));
        assert!(!set(&Map::default(), NAME, Path::new("relative.exe"), true), "no value for a program it couldn't name");
    }

    /// A key of a test's own under the person's hive, `Software\Sylo-test-hive-<process>`, removed whole when dropped, however the test ends.
    struct TestKey(String);

    impl Drop for TestKey {
        fn drop(&mut self) {
            let key = HSTRING::from(self.0.as_str());
            // SAFETY: this test's own key, by its name, removed with all it holds; a key already gone fails, which changes nothing.
            let _ = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, &key) };
            // SAFETY: the same key, in case the tree's removal left the key itself.
            let _ = unsafe { RegDeleteKeyW(HKEY_CURRENT_USER, &key) };
        }
    }

    // The registry's own API, on a key of this test's own (`TestKey`): never the `Run` key or Task Manager's.
    #[test]
    fn the_registry_reads_writes_and_removes_values_as_the_map_does() {
        let held = TestKey(format!(r"Software\Sylo-test-hive-{}", std::process::id()));
        let key = held.0.clone();
        let registry = Registry;
        assert_eq!(registry.text(&key, NAME), None);
        assert!(registry.remove(&key, NAME), "a value that isn't there is removed already");
        assert!(registry.set_text(&key, NAME, r#""C:\Zoë\sylo.exe" --login"#));
        assert_eq!(registry.text(&key, NAME).as_deref(), Some(r#""C:\Zoë\sylo.exe" --login"#));
        assert_eq!(registry.bytes(&key, NAME), None, "a text value is no binary one");
        let bytes = [3_u8, 0, 0, 0, 9];
        let (wide_key, wide_name) = (HSTRING::from(key.as_str()), HSTRING::from("approved"));
        // SAFETY: a key and a name that live through the call, and five bytes of data.
        let written = unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, &wide_key, &wide_name, REG_BINARY.0, Some(bytes.as_ptr().cast()), 5) };
        assert_eq!(written.0, 0);
        assert_eq!(registry.bytes(&key, "approved"), Some(bytes.to_vec()));
        assert!(registry.remove(&key, NAME));
        assert_eq!(registry.text(&key, NAME), None);
        drop(held);
        assert_eq!(registry.bytes(&key, "approved"), None, "the test's key is gone");
    }
}
