//! What the window's own updates leave behind on Windows. The updater writes each setup it runs into a folder of its own in the person's temporary folder,
//! `<product name>-<version>-updater-<six letters and digits>` (tauri-plugin-updater's `make_temp_dir`), about 30 MB each, and never removes it, as the setup
//! runs after the app has gone. At each launch the app removes those of its own product: folders named exactly so, never through a link, and none a setup
//! still runs from, which Windows won't let go of until it ends.

use std::fs;
use std::os::windows::fs::MetadataExt as _;
use std::path::Path;

use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

/// The most letters and digits the updater's folder ends with: tempfile's six, and room to spare.
const MAX_RANDOM: usize = 16;

/// Whether a folder named `name` is one the updater made for `product`'s setup.
fn is_leftover(name: &str, product: &str) -> bool {
    let Some(rest) = name.strip_prefix(product).and_then(|rest| rest.strip_prefix('-')) else { return false };
    let Some((version, random)) = rest.split_once("-updater-") else { return false };
    let random_ok = !random.is_empty() && random.len() <= MAX_RANDOM && random.bytes().all(|byte| byte.is_ascii_alphanumeric());
    random_ok && crate::home::update::version::Version::parse(version).is_some()
}

/// Removes `product`'s setups' folders the updater left in `temp`, and says how many went.
pub fn clear(temp: &Path, product: &str) -> usize {
    let Ok(entries) = fs::read_dir(temp) else { return 0 };
    let mut removed = 0;
    for entry in entries.flatten() {
        if !entry.file_name().to_str().is_some_and(|name| is_leftover(name, product)) {
            continue;
        }
        let path = entry.path();
        let folder = fs::symlink_metadata(&path).is_ok_and(|found| found.is_dir() && found.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0);
        if folder && fs::remove_dir_all(&path).is_ok() {
            removed += 1;
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;
    use std::process::{Command, Stdio};

    use super::{clear, is_leftover};
    use crate::hands::testing::TempDir;

    #[test]
    fn only_the_updaters_own_folders_for_this_product_are_leftovers() {
        assert!(is_leftover("Sylo Staging-0.0.0-staging.2381-updater-a1B2c3", "Sylo Staging"));
        assert!(is_leftover("Sylo-1.4.0-updater-zzzzzz", "Sylo"));
        for other in [
            "Sylo Staging-0.0.0-staging.2381-updater-a1B2c3",
            "Sylo-1.4.0-updater-",
            "Sylo-1.4.0-updater-a1b2c3/..",
            "Sylo-1.4.0-updater-a1.b2",
            "Sylo-1.4-updater-a1b2c3",
            "Sylo-v1.4.0-updater-a1b2c3",
            "Sylo-1.4.0-installer.exe",
            "Sylo-1.4.0-updater-a1b2c3d4e5f6g7h8i9",
            "Something Else-1.4.0-updater-a1b2c3",
            "Sylo",
        ] {
            assert!(!is_leftover(other, "Sylo"), "{other}");
        }
    }

    /// A junction at `link` to `target`, which needs no privilege, as `mklink /J` makes it.
    fn junction(link: &Path, target: &Path) -> bool {
        Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(link)
            .arg(target)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|status| status.success())
    }

    #[test]
    fn a_launch_removes_the_setups_the_updater_left_and_nothing_else() {
        let dir = TempDir::new("update-leftovers");
        let temp = dir.path();
        for (folder, setup) in [
            ("Sylo Staging-0.0.0-staging.2380-updater-Ab12Cd", "Sylo Staging-0.0.0-staging.2380-installer.exe"),
            ("Sylo Staging-0.0.0-staging.2381-updater-Ef34Gh", "Sylo Staging-0.0.0-staging.2381-installer.exe"),
        ] {
            fs::create_dir(temp.join(folder)).expect("a leftover");
            fs::write(temp.join(folder).join(setup), b"MZ a setup").expect("its setup");
        }
        fs::create_dir(temp.join("Sylo-1.4.0-updater-Ij56Kl")).expect("production's");
        fs::create_dir(temp.join("Another App-1.0.0-updater-Mn78Op")).expect("another app's");
        fs::write(temp.join("Sylo Staging-0.0.0-staging.2379-updater-Qr90St"), b"a file, not a folder").expect("a file");
        let elsewhere = dir.path().join("elsewhere");
        fs::create_dir(&elsewhere).expect("a folder");
        fs::write(elsewhere.join("theirs.txt"), b"theirs").expect("a file");
        let linked = junction(&temp.join("Sylo Staging-0.0.0-staging.2378-updater-Uv12Wx"), &elsewhere);
        assert_eq!(clear(temp, "Sylo Staging"), 2);
        assert!(!temp.join("Sylo Staging-0.0.0-staging.2380-updater-Ab12Cd").exists());
        assert!(!temp.join("Sylo Staging-0.0.0-staging.2381-updater-Ef34Gh").exists());
        assert!(temp.join("Sylo-1.4.0-updater-Ij56Kl").exists(), "another channel's are its own app's to remove");
        assert!(temp.join("Another App-1.0.0-updater-Mn78Op").exists());
        assert!(temp.join("Sylo Staging-0.0.0-staging.2379-updater-Qr90St").is_file());
        if linked {
            assert!(elsewhere.join("theirs.txt").exists(), "nothing through a link");
        }
        assert_eq!(clear(&temp.join("missing"), "Sylo Staging"), 0);
    }

    #[test]
    fn a_setup_that_still_runs_keeps_its_folder_until_a_later_launch() {
        let dir = TempDir::new("update-leftovers-running");
        let folder = dir.path().join("Sylo Staging-0.0.0-staging.2381-updater-Ab12Cd");
        fs::create_dir(&folder).expect("a leftover");
        let setup = folder.join("Sylo Staging-0.0.0-staging.2381-installer.exe");
        fs::copy(std::env::current_exe().expect("this test program"), &setup).expect("a program");
        let mut running = Command::new(&setup)
            .args(["--exact", "updates::leftovers::tests::waits_as_a_setup", "--nocapture", "-q"])
            .env("SYLO_TEST_LEFTOVER_WAIT", "1")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("started");
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert_eq!(clear(dir.path(), "Sylo Staging"), 0, "a setup still running");
        assert!(setup.exists());
        let _ = running.kill();
        let _ = running.wait();
        assert_eq!(clear(dir.path(), "Sylo Staging"), 1, "gone once it ended");
    }

    /// Every launch clears them, whatever its channel says of updates, before anything else of the updates starts.
    #[test]
    fn every_launch_clears_them_first() {
        let source = include_str!("mod.rs");
        let begin = source.find("pub fn begin(handle: &AppHandle) {").expect("the updates' start");
        let cleared = source[begin..].find("clear_leftovers(handle.package_info().name.clone());").expect("clears them");
        let channel = source[begin..].find("channel::of_this_build(").expect("the channel's check");
        assert!(cleared < channel);
        assert!(source.contains("leftovers::clear(&std::env::temp_dir(), &product)"), "in the updater's own temporary folder");
    }

    /// A copy of this test program run as a setup that hasn't ended. Run as an ordinary test, it does nothing.
    #[test]
    fn waits_as_a_setup() {
        if std::env::var_os("SYLO_TEST_LEFTOVER_WAIT").is_some() {
            std::thread::sleep(std::time::Duration::from_secs(60));
        }
    }
}
