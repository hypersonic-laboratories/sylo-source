//! The account this Mac works for, kept in the host's own folder apart from the link: a link is forgotten when the page unlinks the Mac (and
//! the page may), this is not. A Mac links with no question only to the account kept here, or when none is kept (`commands::first_link`).
//! A page can make a vault and an account of its own and name them, so without this a page could unlink the Mac and link it to that account.
//!
//! One line for each environment, `<env> <account in base64url>`, so a build for another environment never takes another's away. Only a
//! missing file or no line for the environment is "none kept": a file that can't be read, or a line that isn't one, asks the person.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use super::b64u;

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

/// What the file says of an environment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Record {
    /// Nothing is kept for it: no file, or no line for the environment.
    Missing,
    Account([u8; 32]),
    /// The file can't be read or doesn't read as one: no account is taken as the Mac's own, and the person is asked.
    Unreadable,
}

/// The lines of the file, as `(environment, account)`, or none when any is not one.
fn lines(text: &str) -> Option<Vec<(&str, [u8; 32])>> {
    text.lines()
        .filter(|line| !line.is_empty())
        .map(|line| {
            let (env, account) = line.split_once(' ')?;
            let account = <[u8; 32]>::try_from(b64u::decode(account).ok()?).ok()?;
            (!env.is_empty() && env.bytes().all(|byte| byte.is_ascii_lowercase())).then_some((env, account))
        })
        .collect()
}

/// What `path` keeps for `env`.
pub fn read(path: &Path, env: &str) -> Record {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Record::Missing,
        Err(_) => return Record::Unreadable,
    };
    match lines(&text) {
        None => Record::Unreadable,
        Some(held) => held.iter().find(|(kept, _)| *kept == env).map_or(Record::Missing, |(_, account)| Record::Account(*account)),
    }
}

/// Keeps `account` for `env` in `path`, leaving the other environments' lines as they are (a file that doesn't read is replaced: the person
/// said yes to this account), through a file of its own renamed over it, mode 0600.
///
/// # Errors
/// What the file system says.
pub fn keep(path: &Path, env: &str, account: &[u8; 32]) -> io::Result<()> {
    let mut held: Vec<(String, [u8; 32])> = fs::read_to_string(path)
        .ok()
        .and_then(|text| lines(&text).map(|held| held.into_iter().map(|(env, account)| (String::from(env), account)).collect()))
        .unwrap_or_default();
    held.retain(|(kept, _)| kept != env);
    held.push((String::from(env), *account));
    let text: String = held.iter().map(|(env, account)| format!("{env} {}\n", b64u::encode(account))).collect();
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file's path"));
    };
    let temp = dir.join(format!(".{}.{}.{}.tmp", name.to_string_lossy(), std::process::id(), NEXT_TEMP.fetch_add(1, Ordering::Relaxed)));
    let written = (|| {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&temp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        fs::rename(&temp, path)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&temp);
    }
    written
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::{Record, keep, read};
    use crate::hands::testing::TempDir;

    #[test]
    fn keeps_one_account_for_each_environment_and_fails_closed() {
        let dir = TempDir::new("account-record");
        let path = dir.path().join("linked-account");
        assert_eq!(read(&path, "staging"), Record::Missing, "no file is none kept");
        keep(&path, "production", &[1; 32]).expect("kept");
        assert_eq!(read(&path, "production"), Record::Account([1; 32]));
        assert_eq!(read(&path, "staging"), Record::Missing, "another environment has none of its own yet");
        // A build for another environment keeps its own line and takes nothing of the first's away.
        keep(&path, "staging", &[2; 32]).expect("kept");
        assert_eq!((read(&path, "production"), read(&path, "staging")), (Record::Account([1; 32]), Record::Account([2; 32])));
        keep(&path, "staging", &[3; 32]).expect("replaced");
        assert_eq!((read(&path, "production"), read(&path, "staging")), (Record::Account([1; 32]), Record::Account([3; 32])));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).expect("the file").permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(fs::read_dir(dir.path()).expect("the folder").count(), 1, "no temporary file is left");
        // Anything that isn't one line for each environment asks, however much of it reads.
        for broken in ["", "garbage", "production AAAA\n", "production\n", "Production AA\n", "staging not-base64!\n"] {
            fs::write(&path, broken).expect("written");
            let expected = if broken.is_empty() { Record::Missing } else { Record::Unreadable };
            assert_eq!(read(&path, "production"), expected, "{broken:?}");
        }
        let good = format!("production {}\nstaging garbage\n", crate::hands::b64u::encode(&[1; 32]));
        fs::write(&path, good).expect("written");
        assert_eq!(read(&path, "production"), Record::Unreadable, "one bad line spoils the file");
        // A yes to an account replaces a file that doesn't read.
        keep(&path, "production", &[4; 32]).expect("replaced");
        assert_eq!(read(&path, "production"), Record::Account([4; 32]));
        // A folder where the file should be can't be read as one.
        let blocked = dir.path().join("blocked");
        fs::create_dir(&blocked).expect("a folder");
        assert_eq!(read(&blocked, "production"), Record::Unreadable);
    }
}
