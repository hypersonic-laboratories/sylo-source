//! What the host needs to run a program of the person's Mac as a child (device-host rule 51): who may be trusted to have written it, and
//! the short environment a child gets. Pure Rust, no unsafe code.

#[cfg(unix)]
use std::fs;
use std::path::Path;

/// The environment a child gets: a short list of names, each with a value from this process only when it is plain. Nothing else is inherited, so
/// no token or proxy setting of this app reaches a program it starts.
pub fn child_env(home: &str, program: &Path, inherited: &dyn Fn(&str) -> Option<String>) -> Vec<(String, String)> {
    let plain = |name: &str| inherited(name).filter(|value| !value.is_empty() && value.len() <= 256 && !value.chars().any(char::is_control));
    let user = plain("USER").unwrap_or_else(|| home.rsplit('/').next().unwrap_or_default().to_owned());
    let mut path: Vec<String> = Vec::new();
    if let Some(parent) = program.parent().and_then(Path::to_str) {
        path.push(parent.to_owned());
    }
    path.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].map(String::from));
    path.dedup();
    vec![
        (String::from("HOME"), home.to_owned()),
        (String::from("LOGNAME"), user.clone()),
        (String::from("USER"), user),
        (String::from("PATH"), path.join(":")),
        (String::from("SHELL"), plain("SHELL").unwrap_or_else(|| String::from("/bin/zsh"))),
        (String::from("TMPDIR"), plain("TMPDIR").unwrap_or_else(|| String::from("/tmp"))),
        (String::from("LANG"), plain("LANG").unwrap_or_else(|| String::from("en_US.UTF-8"))),
        (String::from("TERM"), String::from("dumb")),
        (String::from("NO_COLOR"), String::from("1")),
    ]
}

#[cfg(unix)]
pub fn owner_of(path: &Path) -> Option<u32> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).ok().map(|metadata| metadata.uid())
}

#[cfg(not(unix))]
pub fn owner_of(_: &Path) -> Option<u32> {
    None
}

// A regular executable that the person or the system owns and that no one else can write, in folders that the person or the system owns and
// that the world cannot write: the people who can swap it are the person, the system and the person's own administrators.
#[cfg(unix)]
pub fn trusted(path: &Path, person: u32) -> bool {
    use std::os::unix::fs::MetadataExt;
    let Ok(metadata) = fs::metadata(path) else { return false };
    let mode = metadata.mode();
    let file = metadata.is_file() && mode & 0o111 != 0 && mode & 0o022 == 0 && (metadata.uid() == person || metadata.uid() == 0);
    // A folder the world cannot write, and that no group can unless the group is the system's or the administrators'.
    let group_ok = |metadata: &fs::Metadata| metadata.mode() & 0o020 == 0 || metadata.gid() == 0 || metadata.gid() == 80;
    file && path.ancestors().skip(1).all(|folder| {
        fs::metadata(folder)
            .is_ok_and(|metadata| metadata.is_dir() && (metadata.uid() == person || metadata.uid() == 0) && metadata.mode() & 0o002 == 0 && group_ok(&metadata))
    })
}

#[cfg(not(unix))]
pub fn trusted(_: &Path, _: u32) -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nothing_inherited_reaches_the_child() {
        let inherited = |name: &str| {
            match name {
                "ANTHROPIC_API_KEY" | "HTTPS_PROXY" | "NPM_TOKEN" => Some("secret"),
                "USER" => Some("ana"),
                "SHELL" => Some("/bin/bash"),
                "TMPDIR" => Some("bad\nvalue"),
                _ => None,
            }
            .map(String::from)
        };
        let env = child_env("/Users/ana", Path::new("/opt/homebrew/bin/brew"), &inherited);
        let names: Vec<&str> = env.iter().map(|(name, _)| name.as_str()).collect();
        assert_eq!(names, ["HOME", "LOGNAME", "USER", "PATH", "SHELL", "TMPDIR", "LANG", "TERM", "NO_COLOR"]);
        let value = |wanted: &str| env.iter().find(|(name, _)| name == wanted).map(|(_, value)| value.as_str()).unwrap_or_default();
        assert_eq!(value("SHELL"), "/bin/bash");
        assert_eq!(value("TMPDIR"), "/tmp", "a value with a control character is not taken");
        assert!(value("PATH").starts_with("/opt/homebrew/bin:/usr/local/bin:/usr/bin"));
        assert!(env.iter().all(|(_, value)| value != "secret"));
    }

    #[cfg(unix)]
    #[test]
    fn a_program_anyone_can_write_is_not_trusted() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("trusted-{}", std::process::id()));
        fs::create_dir_all(&dir).expect("dir");
        let program = dir.join("tool");
        fs::write(&program, "#!/bin/sh\n").expect("write");
        let person = owner_of(&program).expect("owner");
        fs::set_permissions(&program, fs::Permissions::from_mode(0o777)).expect("mode");
        assert!(!trusted(&program, person));
        fs::set_permissions(&program, fs::Permissions::from_mode(0o644)).expect("mode");
        assert!(!trusted(&program, person), "not executable");
        let _ = fs::remove_dir_all(&dir);
    }
}
