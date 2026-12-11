//! The picture a transcript's picture note names (`[Image: source: /private/tmp/claude-501/.../1.png]`): the program saves a pasted picture in its own temporary
//! folder and writes that note beside it. The block of such a note carries no data; it is a reference the device asks for, and the Mac answers from the file
//! here, never from any path a record names outside the program's own folder.
//!
//! What is read: a regular file (not a link) under `/tmp/claude-<uid>/` (`/private/tmp/...` on a Mac), at most [`MAX_BYTES`], whose first bytes say it is a
//! PNG, JPEG, GIF or WebP. The extension names nothing that is served, so a text file or an SVG named `x.png` is refused.

use std::fs;
use std::io::Read;

/// The most bytes of a noted picture the Mac reads and sends.
pub const MAX_BYTES: u64 = 32 << 20;

/// Whether `path` is an absolute path inside the program's own temporary folder (`/tmp/claude-<digits>/` or under `/private`), with no `.` or `..` part.
pub fn in_root(path: &str) -> bool {
    let rest = path.strip_prefix("/private").unwrap_or(path);
    let Some(rest) = rest.strip_prefix("/tmp/claude-") else { return false };
    let Some((uid, below)) = rest.split_once('/') else { return false };
    !uid.is_empty()
        && uid.bytes().all(|b| b.is_ascii_digit())
        && !below.is_empty()
        && !path.contains('\0')
        && below.split('/').all(|part| !part.is_empty() && part != "." && part != "..")
}

/// The media type the picture's own first bytes say, for the four kinds a view draws.
fn picture_type(head: &[u8]) -> Option<&'static str> {
    match head {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xff, 0xd8, 0xff, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', b'8', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => Some("image/webp"),
        _ => None,
    }
}

/// This host's user id; the one folder a note may name is `/tmp/claude-<this>`, so another person's folder is never read.
#[cfg(unix)]
pub(super) fn own_uid() -> u32 {
    // SAFETY: geteuid has no arguments and cannot fail.
    #[allow(unsafe_code)]
    unsafe {
        libc::geteuid()
    }
}

/// The file a note names, opened like the plane opens a program's own file (no link on the way or at the end, one name, ours, never blocking) and
/// held to the limit: the handle and its length, or the code the blob answer uses.
#[cfg(unix)]
fn open(path: &str) -> Result<(fs::File, u64), &'static str> {
    if !in_root(path) {
        return Err("outside_folders");
    }
    let uid = own_uid();
    let rest = path.strip_prefix("/private").unwrap_or(path);
    let base = format!("{}/tmp/claude-{uid}", &path[..path.len() - rest.len()]);
    if !path.starts_with(&format!("{base}/")) {
        return Err("outside_folders");
    }
    let file = crate::code::sessions::open_private(std::path::Path::new(&base), std::path::Path::new(path), Some(uid)).map_err(|_| "not_found")?;
    let len = file.metadata().map_err(|_| "not_found")?.len();
    if len == 0 {
        return Err("not_found");
    }
    if len > MAX_BYTES {
        return Err("too_large");
    }
    Ok((file, len))
}

#[cfg(not(unix))]
fn open(_path: &str) -> Result<(fs::File, u64), &'static str> {
    Err("outside_folders")
}

/// The size of the file a note names when the Mac could serve it, else `None`.
pub fn size_of(path: &str) -> Option<u64> {
    open(path).ok().map(|(_, len)| len)
}

/// The picture a note names, and its media type from its bytes. Errors are the codes the blob answer uses.
pub fn read(path: &str) -> Result<(Vec<u8>, String), &'static str> {
    let (file, _) = open(path)?;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|_| "failed")?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("too_large");
    }
    let media = picture_type(&bytes).ok_or("unsupported")?;
    Ok((bytes, media.to_owned()))
}

/// The file a picture note's body names: an absolute `<path>.<ext>`, alone or followed by the program's words on a picture it made smaller
/// (`<path>.jpg, original 2145x1062, displayed at 2000x990. Multiply coordinates by 1.07 ...`). Nothing else is a note that names a file.
pub fn named_path(body: &str) -> Option<&str> {
    let path = match body.split_once(", original ") {
        Some((path, resized)) if resized.starts_with(|c: char| c.is_ascii_digit()) => path,
        _ => body,
    };
    let named =
        path.starts_with('/') && path.rsplit_once('.').is_some_and(|(_, ext)| (2..=5).contains(&ext.len()) && ext.bytes().all(|b| b.is_ascii_alphanumeric()));
    named.then(|| path.trim())
}

/// The text parts of one user record, in order: a string content is one.
fn user_texts(line: &[u8]) -> Vec<String> {
    let Ok(record) = serde_json::from_slice::<serde_json::Value>(line) else { return Vec::new() };
    if record.get("type").and_then(|t| t.as_str()) != Some("user") {
        return Vec::new();
    }
    match record.pointer("/message/content") {
        Some(serde_json::Value::String(text)) => vec![text.clone()],
        Some(serde_json::Value::Array(parts)) => parts
            .iter()
            .filter(|part| part.get("type").and_then(|t| t.as_str()) == Some("text"))
            .filter_map(|part| part.get("text").and_then(|t| t.as_str()).map(str::to_owned))
            .collect(),
        _ => Vec::new(),
    }
}

/// The text files the notes of one user record list (`attach::note_files`), in the order of the record's file chips.
pub fn kept_files_of(line: &[u8]) -> Vec<String> {
    user_texts(line).iter().flat_map(|text| super::super::attach::note_files(text)).collect()
}

/// The keeper's file a note names, opened: the file must be where the keeper writes (`attach::kept_shape`) for `session`, inside one of the session's own `folders`, a regular
/// file of this person's with one name reached through no link, the keeper's folder and the session's included. The path is the one the transcript's own note gave; nothing the device sends is read as a path.
#[cfg(unix)]
fn open_kept(folders: &[String], session: &str, path: &str) -> Result<fs::File, &'static str> {
    let (folder, owner, _) = super::super::attach::kept_shape(path).ok_or("outside_folders")?;
    let folder = if folder.is_empty() { "/" } else { folder };
    if owner != session || !folders.iter().any(|held| held == folder) {
        return Err("outside_folders");
    }
    let hidden = format!("{}/.sylo-attachments", folder.trim_end_matches('/'));
    // open_private's walk stops below `hidden`, so the keeper's folder and the session's are checked here: no link, a folder of this person's.
    {
        use std::os::unix::fs::MetadataExt;
        let session_dir = format!("{hidden}/{session}");
        for dir in [hidden.as_str(), session_dir.as_str()] {
            let found = fs::symlink_metadata(dir).map_err(|_| "not_found")?;
            if found.file_type().is_symlink() || !found.is_dir() || found.uid() != own_uid() {
                return Err("not_found");
            }
        }
    }
    crate::code::sessions::open_private(std::path::Path::new(&hidden), std::path::Path::new(path), Some(own_uid())).map_err(|_| "not_found")
}

/// The text a kept file holds, for the file chip of a note: at most the keeper's text limit, and valid text.
#[cfg(unix)]
pub fn read_kept(folders: &[String], session: &str, path: &str) -> Result<(Vec<u8>, String), &'static str> {
    let file = open_kept(folders, session, path)?;
    let limit = super::super::attach::Kind::Text.max_bytes() as u64;
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).map_err(|_| "failed")?;
    if bytes.is_empty() {
        return Err("not_found");
    }
    if bytes.len() as u64 > limit {
        return Err("too_large");
    }
    if bytes.contains(&0) || std::str::from_utf8(&bytes).is_err() {
        return Err("unsupported");
    }
    Ok((bytes, String::from("text/plain")))
}

/// The picture a kept file holds, for the thumbnail of a note's picture line: as [`read_kept`], and its bytes must say it is a picture.
#[cfg(unix)]
fn read_kept_picture(folders: &[String], session: &str, path: &str) -> Result<(Vec<u8>, String), &'static str> {
    let file = open_kept(folders, session, path)?;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|_| "failed")?;
    if bytes.is_empty() {
        return Err("not_found");
    }
    if bytes.len() as u64 > MAX_BYTES {
        return Err("too_large");
    }
    let media = picture_type(&bytes).ok_or("unsupported")?;
    Ok((bytes, media.to_owned()))
}

#[cfg(not(unix))]
pub fn read_kept(_: &[String], _: &str, _: &str) -> Result<(Vec<u8>, String), &'static str> {
    Err("outside_folders")
}

/// The picture a note names, from where it lies: the program's own folder (`[Image: ...]`), or the keeper's (the host's note of the files a send carried).
pub fn read_noted(folders: &[String], session: &str, path: &str) -> Result<(Vec<u8>, String), &'static str> {
    #[cfg(unix)]
    if super::super::attach::kept_shape(path).is_some() {
        return read_kept_picture(folders, session, path);
    }
    let _ = (folders, session);
    read(path)
}

/// The files the picture notes of one transcript record name, in order (the order of the record's picture chips): a note is `[Image: source: <absolute path>.<ext>]`
/// inside a user message's text, whether the content is one string or a list of text parts, and then the pictures the host's own note of a send lists (`attach::words`).
pub fn paths_of(line: &[u8]) -> Vec<String> {
    let texts = user_texts(line);
    const OPEN: &str = "[Image: source: ";
    let mut paths = Vec::new();
    for text in &texts {
        let mut from = 0;
        while let Some(found) = text[from..].find(OPEN) {
            let body = from + found + OPEN.len();
            from = body;
            let Some(end) = text[body..].find([']', '\n']).filter(|at| text[body + at..].starts_with(']')) else { continue };
            if let Some(path) = named_path(&text[body..body + end]) {
                paths.push(path.to_owned());
                from = body + end + 1;
            }
        }
        paths.extend(super::super::attach::note_pictures(text));
    }
    paths
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_folder_is_the_programs_own() {
        assert!(in_root("/private/tmp/claude-501/p/s/images/1.png"));
        assert!(in_root("/tmp/claude-0/x.png"));
        for no in [
            "/tmp/other/x.png",
            "/private/tmp/claude-/x.png",
            "/private/tmp/claude-5a/x.png",
            "/private/tmp/claude-501/../x.png",
            "/private/tmp/claude-501/",
            "/etc/passwd",
            "private/tmp/claude-1/x.png",
        ] {
            assert!(!in_root(no), "{no}");
        }
    }

    #[test]
    fn a_record_names_its_files_in_order() {
        let line = br#"{"type":"user","message":{"content":[{"type":"text","text":"[Image: source: /private/tmp/claude-501/a/1.png]"},{"type":"text","text":"hi [Image: source: /private/tmp/claude-501/a/2.webp] and [Image: source: nothing] [Image: source: /x/3.jpg]"}]}}"#;
        assert_eq!(paths_of(line), ["/private/tmp/claude-501/a/1.png", "/private/tmp/claude-501/a/2.webp", "/x/3.jpg"]);
        let plain = br#"{"type":"user","message":{"content":"[Image: source: /tmp/claude-1/a.gif]"}}"#;
        assert_eq!(paths_of(plain), ["/tmp/claude-1/a.gif"]);
        assert!(paths_of(br#"{"type":"assistant","message":{"content":"[Image: source: /tmp/claude-1/a.gif]"}}"#).is_empty());
    }

    #[test]
    fn a_note_on_a_picture_the_program_made_smaller_names_its_file_too() {
        let note = "/private/tmp/claude-501/a/1.jpg, original 2145x1062, displayed at 2000x990. Multiply coordinates by 1.07 to map to original image.";
        assert_eq!(named_path(note), Some("/private/tmp/claude-501/a/1.jpg"));
        assert_eq!(named_path("/tmp/claude-1/a.png"), Some("/tmp/claude-1/a.png"));
        assert_eq!(named_path("/tmp/claude-1/a.png, original words"), None);
        assert_eq!(named_path("nothing"), None);
        let line = serde_json::json!({"type": "user", "message": {"content": [{"type": "text", "text": format!("[Image: source: {note}]")}]}});
        assert_eq!(paths_of(line.to_string().as_bytes()), ["/private/tmp/claude-501/a/1.jpg"]);
    }

    #[cfg(unix)]
    mod kept {
        use super::super::{own_uid, read_kept, read_noted};
        use crate::testing::TempDir;
        use std::os::unix::fs::symlink;

        const SESSION: &str = "0a1b2c3d-0000-4000-8000-000000000001";

        fn made(dir: &TempDir) -> (String, String) {
            let folder = dir.path().canonicalize().unwrap().to_string_lossy().into_owned();
            let place = format!("{folder}/.sylo-attachments/{SESSION}");
            std::fs::create_dir_all(&place).unwrap();
            let path = format!("{place}/0123456789abcdef-note.txt");
            std::fs::write(&path, "hello").unwrap();
            (folder, path)
        }

        #[test]
        fn a_kept_text_file_is_read_only_where_the_keeper_writes_it_for_this_session() {
            let dir = TempDir::new("kept-text");
            let (folder, path) = made(&dir);
            let _ = own_uid();
            let folders = [folder.clone()];
            assert_eq!(read_kept(&folders, SESSION, &path).unwrap(), (b"hello".to_vec(), String::from("text/plain")));
            // another session, a folder the session does not work in, and no folders at all
            assert_eq!(read_kept(&folders, "0a1b2c3d-0000-4000-8000-000000000002", &path), Err("outside_folders"));
            assert_eq!(read_kept(&[String::from("/elsewhere")], SESSION, &path), Err("outside_folders"));
            assert_eq!(read_kept(&[], SESSION, &path), Err("outside_folders"));
            // a path of any other shape, however it is dressed
            assert_eq!(read_kept(&folders, SESSION, "/etc/passwd"), Err("outside_folders"));
            assert_eq!(
                read_kept(&folders, SESSION, &format!("{folder}/.sylo-attachments/{SESSION}/../{SESSION}/0123456789abcdef-note.txt")),
                Err("outside_folders")
            );
        }

        #[test]
        fn a_link_is_never_followed_and_a_binary_or_big_file_is_refused() {
            let dir = TempDir::new("kept-link");
            let (folder, path) = made(&dir);
            let folders = [folder.clone()];
            let place = format!("{folder}/.sylo-attachments/{SESSION}");
            // the file is a link to a secret
            std::fs::write(format!("{folder}/secret.txt"), "secret").unwrap();
            let link = format!("{place}/0123456789abcdee-link.txt");
            symlink(format!("{folder}/secret.txt"), &link).unwrap();
            assert_eq!(read_kept(&folders, SESSION, &link), Err("not_found"));
            // the session's folder is a link to another place
            let other = TempDir::new("kept-other");
            let real = other.path().canonicalize().unwrap();
            std::fs::write(real.join("0123456789abcdef-x.txt"), "x").unwrap();
            let linked = format!("{folder}/.sylo-attachments/{}", "0a1b2c3d-0000-4000-8000-000000000003");
            symlink(&real, &linked).unwrap();
            let via = format!("{linked}/0123456789abcdef-x.txt");
            assert_eq!(read_kept(&folders, "0a1b2c3d-0000-4000-8000-000000000003", &via), Err("not_found"));
            // the keeper's folder is a link to another place holding a correctly named file
            let aside = TempDir::new("kept-aside");
            let aside_real = aside.path().canonicalize().unwrap();
            let other_session = "0a1b2c3d-0000-4000-8000-000000000004";
            std::fs::create_dir_all(aside_real.join(other_session)).unwrap();
            std::fs::write(aside_real.join(other_session).join("0123456789abcdef-y.txt"), "y").unwrap();
            let again = TempDir::new("kept-hidden");
            let again_folder = again.path().canonicalize().unwrap().to_string_lossy().into_owned();
            symlink(&aside_real, format!("{again_folder}/.sylo-attachments")).unwrap();
            let seen = format!("{again_folder}/.sylo-attachments/{other_session}/0123456789abcdef-y.txt");
            assert_eq!(read_kept(&[again_folder], other_session, &seen), Err("not_found"));
            // binary and too big
            std::fs::write(&path, [0_u8, 1, 2]).unwrap();
            assert_eq!(read_kept(&folders, SESSION, &path), Err("unsupported"));
            std::fs::write(&path, vec![b'a'; 1024 * 1024 + 1]).unwrap();
            assert_eq!(read_kept(&folders, SESSION, &path), Err("too_large"));
            std::fs::write(&path, "").unwrap();
            assert_eq!(read_kept(&folders, SESSION, &path), Err("not_found"));
        }

        #[test]
        fn a_kept_picture_goes_through_the_same_link_checks() {
            let dir = TempDir::new("kept-picture");
            let (folder, _) = made(&dir);
            let folders = [folder.clone()];
            let png = [0x89_u8, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0];
            let place = format!("{folder}/.sylo-attachments/{SESSION}");
            let pic = format!("{place}/0123456789abcdef-pic.png");
            std::fs::write(&pic, png).unwrap();
            assert_eq!(read_noted(&folders, SESSION, &pic).unwrap().1, "image/png");
            // the file is a link
            let link = format!("{place}/0123456789abcdee-link.png");
            symlink(&pic, &link).unwrap();
            assert_eq!(read_noted(&folders, SESSION, &link), Err("not_found"));
            // the session's folder is a link to another place
            let other = TempDir::new("kept-picture-other");
            let real = other.path().canonicalize().unwrap();
            std::fs::write(real.join("0123456789abcdef-x.png"), png).unwrap();
            let other_session = "0a1b2c3d-0000-4000-8000-000000000003";
            let linked = format!("{folder}/.sylo-attachments/{other_session}");
            symlink(&real, &linked).unwrap();
            assert_eq!(read_noted(&folders, other_session, &format!("{linked}/0123456789abcdef-x.png")), Err("not_found"));
            // the keeper's folder is a link to another place
            let aside = TempDir::new("kept-picture-aside");
            let aside_real = aside.path().canonicalize().unwrap();
            let third = "0a1b2c3d-0000-4000-8000-000000000004";
            std::fs::create_dir_all(aside_real.join(third)).unwrap();
            std::fs::write(aside_real.join(third).join("0123456789abcdef-y.png"), png).unwrap();
            let again = TempDir::new("kept-picture-hidden");
            let again_folder = again.path().canonicalize().unwrap().to_string_lossy().into_owned();
            symlink(&aside_real, format!("{again_folder}/.sylo-attachments")).unwrap();
            let seen = format!("{again_folder}/.sylo-attachments/{third}/0123456789abcdef-y.png");
            assert_eq!(read_noted(&[again_folder], third, &seen), Err("not_found"));
        }
    }
}
