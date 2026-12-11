//! The person's own Claude settings, as far as a held peer message is concerned (remote-like-cli, Allow): `crossSessionInbound` says whether the program accepts messages from
//! another session or holds them for the person. Reading it names the cause of a held message; `accept` writes `"accept"` and nothing else, atomically, and only when the
//! caller was told by the person's passkey-confirmed device to (the op's `allow`, which your Sylo sets from that confirmation alone).

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Map, Value};

const FILE: &str = "settings.json";
const MEMBER: &str = "crossSessionInbound";
const MAX_BYTES: u64 = 1 << 20;

/// What the program's settings say of messages from other sessions.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Inbound {
    Accept,
    /// Held for the person: the setting says `hold`, or says nothing (Claude's default).
    Hold,
    /// The settings file cannot be read as the one thing it should be, so nothing is said of it and nothing is written to it.
    Unknown,
}

fn read(path: &Path) -> Result<Option<Map<String, Value>>, ()> {
    match fs::metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(()),
        Ok(meta) if !meta.is_file() || meta.len() > MAX_BYTES => return Err(()),
        Ok(_) => {}
    }
    match serde_json::from_slice::<Value>(&fs::read(path).map_err(|_| ())?) {
        Ok(Value::Object(members)) => Ok(Some(members)),
        _ => Err(()),
    }
}

/// What `config` (the program's folder, `CLAUDE_CONFIG_DIR` or `~/.claude`) says of messages from other sessions.
pub fn inbound(config: &Path) -> Inbound {
    match read(&config.join(FILE)) {
        Ok(None) => Inbound::Hold,
        Ok(Some(members)) => match members.get(MEMBER).and_then(Value::as_str) {
            Some("accept") => Inbound::Accept,
            _ => Inbound::Hold,
        },
        Err(()) => Inbound::Unknown,
    }
}

/// The text of one JSON object with `crossSessionInbound` set to `"accept"`: its value replaced where it stands, or a member added after the last one in the
/// layout the file already uses. Nothing else is touched. `None` when the text is not the object a prior parse said it was.
fn edit(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let skip_ws = |mut at: usize| {
        while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
            at += 1;
        }
        at
    };
    // The end (exclusive) of the string that opens at `at`.
    let string_end = |at: usize| {
        let mut i = at + 1;
        while let Some(&b) = bytes.get(i) {
            match b {
                b'\\' => i += 2,
                b'"' => return Some(i + 1),
                _ => i += 1,
            }
        }
        None
    };
    // The end (exclusive) of the value that starts at `at`.
    let value_end = |at: usize| -> Option<usize> {
        match *bytes.get(at)? {
            b'"' => string_end(at),
            b'{' | b'[' => {
                let mut depth = 0usize;
                let mut i = at;
                while let Some(&b) = bytes.get(i) {
                    match b {
                        b'"' => i = string_end(i)?,
                        b'{' | b'[' => {
                            depth += 1;
                            i += 1;
                        }
                        b'}' | b']' => {
                            depth -= 1;
                            i += 1;
                            if depth == 0 {
                                return Some(i);
                            }
                        }
                        _ => i += 1,
                    }
                }
                None
            }
            _ => Some(at + bytes[at..].iter().position(|b| matches!(b, b',' | b'}' | b']') || b.is_ascii_whitespace()).unwrap_or(bytes.len() - at)),
        }
    };
    let open = skip_ws(0);
    if bytes.get(open) != Some(&b'{') {
        return None;
    }
    let mut at = skip_ws(open + 1);
    // (start, end) of the value of the member to replace, and the end of the last member, and where the first member's key sits.
    let (mut found, mut last_end, first_key) = (None, None, at);
    while bytes.get(at) == Some(&b'"') {
        let key_end = string_end(at)?;
        let colon = skip_ws(key_end);
        if bytes.get(colon) != Some(&b':') {
            return None;
        }
        let start = skip_ws(colon + 1);
        let end = value_end(start)?;
        if serde_json::from_str::<String>(&text[at..key_end]).ok().as_deref() == Some(MEMBER) {
            found = Some((start, end));
        }
        last_end = Some(end);
        at = skip_ws(end);
        if bytes.get(at) == Some(&b',') {
            at = skip_ws(at + 1);
        }
    }
    if bytes.get(at) != Some(&b'}') {
        return None;
    }
    let new = format!("\"{MEMBER}\": \"accept\"");
    if let Some((start, end)) = found {
        return Some(format!("{}\"accept\"{}", &text[..start], &text[end..]));
    }
    let Some(last) = last_end else {
        return Some(format!("{}{{{new}}}{}", &text[..open], &text[at + 1..]));
    };
    // A file with its members on lines of their own gets the new one on a line of its own, indented as the first is; a one-line file gets it on the same line.
    let line_start = text[..first_key].rfind('\n').filter(|&n| n >= open && text[n..first_key].trim().is_empty());
    let separator = match line_start {
        Some(n) => format!(",{}", &text[n..first_key]),
        None => String::from(", "),
    };
    Some(format!("{}{separator}{new}{}", &text[..last], &text[last..]))
}

/// Sets `crossSessionInbound` to `"accept"` in `config`'s settings file and changes nothing else in it: the file is written whole beside itself and renamed over, and a
/// file that is not one JSON object is refused and left as it was. A link is followed, so the file it names is the one replaced.
pub fn accept(config: &Path) -> io::Result<()> {
    let path = config.join(FILE);
    let target = match fs::canonicalize(&path) {
        Ok(real) => real,
        Err(error) if error.kind() == io::ErrorKind::NotFound => path,
        Err(error) => return Err(error),
    };
    let members = read(&target).map_err(|()| io::Error::other("settings are not readable as an object"))?;
    if members.as_ref().and_then(|members| members.get(MEMBER)).and_then(Value::as_str) == Some("accept") {
        return Ok(());
    }
    let text = match members {
        // `read` proved the file is one object, so the edit finds its braces; every other byte stays where it was.
        Some(_) => edit(&fs::read_to_string(&target)?).ok_or_else(|| io::Error::other("settings could not be edited in place"))?.into_bytes(),
        None => format!("{{\n  \"{MEMBER}\": \"accept\"\n}}\n").into_bytes(),
    };
    let unique = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |since| since.as_nanos());
    let temporary = target.with_extension(format!("sylo-tmp-{}-{unique:x}", std::process::id()));
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        options.mode(fs::metadata(&target).map_or(0o600, |meta| meta.permissions().mode() & 0o777));
    }
    let mut file = options.open(&temporary)?;
    let written = file.write_all(&text).and_then(|()| file.sync_all());
    drop(file);
    match written.and_then(|()| fs::rename(&temporary, &target)) {
        Ok(()) => Ok(()),
        Err(error) => {
            drop(fs::remove_file(&temporary));
            Err(error)
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::{Inbound, accept, inbound};
    use crate::testing::TempDir;
    use std::fs;

    #[test]
    fn accept_writes_one_member_atomically_and_reads_back() {
        let dir = TempDir::new("allow");
        assert_eq!(inbound(dir.path()), Inbound::Hold, "no file is the default: held");
        dir.write("settings.json", r#"{"theme":"dark","permissions":{"allow":["Bash(ls)"]},"crossSessionInbound":"hold"}"#);
        assert_eq!(inbound(dir.path()), Inbound::Hold);
        accept(dir.path()).expect("written");
        assert_eq!(inbound(dir.path()), Inbound::Accept);
        let after: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(dir.path().join("settings.json")).expect("file")).expect("json");
        assert_eq!(after["theme"], "dark");
        assert_eq!(after["permissions"]["allow"][0], "Bash(ls)", "nothing else changed");
        accept(dir.path()).expect("again is nothing");
    }

    #[test]
    fn a_file_that_is_no_object_is_left_alone_and_a_missing_one_is_made() {
        let dir = TempDir::new("allow");
        dir.write("settings.json", "not json");
        assert_eq!(inbound(dir.path()), Inbound::Unknown);
        assert!(accept(dir.path()).is_err());
        assert_eq!(std::fs::read_to_string(dir.path().join("settings.json")).expect("file"), "not json");
        let fresh = TempDir::new("allow");
        accept(fresh.path()).expect("made");
        assert_eq!(inbound(fresh.path()), Inbound::Accept);
    }

    #[test]
    fn the_rest_of_the_file_keeps_its_order_and_layout() {
        let cases = [
            // custom key order, odd spacing, nested values with the member's name in them, unicode and escapes, a trailing newline
            (
                "{\n\t\"z\"  :  1,\n\t\"a\":{\"crossSessionInbound\":\"hold\",\"q\":[1,  2]},\n\t\"m\" : \"x\\\"}\u{e9}\"\n}\n",
                "{\n\t\"z\"  :  1,\n\t\"a\":{\"crossSessionInbound\":\"hold\",\"q\":[1,  2]},\n\t\"m\" : \"x\\\"}\u{e9}\",\n\t\"crossSessionInbound\": \"accept\"\n}\n",
            ),
            // a member already there is replaced in place
            ("{ \"b\": 1,   \"crossSessionInbound\" :  \"hold\" , \"a\": 2 }", "{ \"b\": 1,   \"crossSessionInbound\" :  \"accept\" , \"a\": 2 }"),
            ("{\"b\":1}", "{\"b\":1, \"crossSessionInbound\": \"accept\"}"),
            ("{}", "{\"crossSessionInbound\": \"accept\"}"),
        ];
        for (before, after) in cases {
            let dir = crate::testing::TempDir::new("allow");
            dir.write("settings.json", before);
            accept(dir.path()).expect("written");
            assert_eq!(fs::read_to_string(dir.path().join("settings.json")).expect("file"), after);
            assert_eq!(inbound(dir.path()), Inbound::Accept);
            let names: Vec<_> = fs::read_dir(dir.path()).expect("dir").map(|e| e.expect("e").file_name()).collect();
            assert_eq!(names.len(), 1, "no temporary file is left: {names:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_settings_file_stays_a_link() {
        let dir = TempDir::new("allow");
        dir.write("real.json", r#"{"a":1}"#);
        std::os::unix::fs::symlink(dir.path().join("real.json"), dir.path().join("settings.json")).expect("link");
        accept(dir.path()).expect("written");
        assert!(std::fs::symlink_metadata(dir.path().join("settings.json")).expect("meta").file_type().is_symlink());
        assert_eq!(inbound(dir.path()), Inbound::Accept);
    }
}
