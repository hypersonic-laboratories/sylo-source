//! The folders a new coding session can start in (`code_folders`; device-host spec 1.46, rule 117), for the person's phone to choose from.
//!
//! Two kinds, both inside what `code_sessions` already reaches (the folders the person chose with Coding sessions on and their See setting at
//! Allow, rule 62), and nothing outside it:
//!
//! - **A session folder**: a folder the person's coding program has a session in, from the sessions `Watcher::list_in` lists, with the time of
//!   the newest of them.
//! - **A project folder**: a chosen folder itself, and a folder directly inside one that holds a `.git`, a `CLAUDE.md` or an `AGENTS.md`.
//!   Only whether one of the three is there is looked at, never what is in it, and a link is never followed: a link to a folder is not one,
//!   and a marker that is a link still shows a project (the name is all that is asked).
//!
//! Bounded: one level only, no hidden folder, at most [`MOST`] folders in all, at most [`ROOTS`] chosen folders, [`READ`] entries read of each,
//! [`SCAN`] project folders found before the list is cut, and [`BUDGET`] of time for the whole look. What is found is a path, never a file's
//! content; the answer masks every name as a read (`ResultText`).

use std::collections::HashMap;
use std::fs;
use std::time::{Duration, Instant};

use super::sessions::{Exclude, Scope, SessionInfo, Watcher};
use crate::paths;

/// The most folders an answer holds, the sessions' first.
pub const MOST: usize = 80;
/// The most chosen folders looked into for projects.
pub const ROOTS: usize = 24;
/// The most entries read of one chosen folder.
pub const READ: usize = 2_000;
/// The most project folders found before the list is cut to what an answer holds.
pub const SCAN: usize = 400;
/// How long the whole look may take.
pub const BUDGET: Duration = Duration::from_secs(3);
/// The bounds of one look at the project folders: the chosen folders looked into, the entries read of each, and the project folders found.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub roots: usize,
    pub read: usize,
    pub scan: usize,
}

/// The bounds a look has in the host; a test of a bound takes smaller ones.
pub const LIMITS: Limits = Limits { roots: ROOTS, read: READ, scan: SCAN };
/// The most sessions looked through for their folders.
const SESSIONS: usize = 500;
/// The longest path an answer holds, in bytes: a longer one is no folder a phone could send back.
const LONGEST: usize = 1_000;
/// What shows a project: a name in the folder.
const MARKERS: [&str; 3] = [".git", "CLAUDE.md", "AGENTS.md"];

/// The folders found: those with a session, newest first, each with the time of its newest session, and the projects, by name.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Listing {
    pub sessions: Vec<(String, u64)>,
    pub projects: Vec<String>,
}

/// The folders of `listed` sessions, each once with its newest session's time, newest first and then by path, at most [`MOST`].
pub fn session_folders(listed: &[SessionInfo]) -> Vec<(String, u64)> {
    let mut newest: HashMap<&str, u64> = HashMap::new();
    for info in listed.iter().filter(|info| shows(&info.folder)) {
        let at = newest.entry(info.folder.as_str()).or_insert(0);
        *at = (*at).max(info.last_ms);
    }
    let mut folders: Vec<(String, u64)> = newest.into_iter().map(|(folder, at)| (folder.to_owned(), at)).collect();
    folders.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    folders.truncate(MOST);
    folders
}

// Whether a canonical folder is one an answer can hold as a line: within a length a phone can send back, and with no control character in it.
fn shows(folder: &str) -> bool {
    folder.len() <= LONGEST && !folder.chars().any(char::is_control)
}

fn last_segment(folder: &str) -> &str {
    folder.rsplit('/').next().unwrap_or_default()
}

/// The project folders in `roots`: each chosen folder `scope` reaches, and the folders directly inside it that hold a marker. By name, then
/// path, each once, most recently changed first. Stops looking when `budget` is spent, with what it found.
pub fn project_folders(roots: &[String], scope: Scope<'_>, budget: Duration) -> Vec<String> {
    project_folders_within(roots, scope, budget, LIMITS)
}

fn project_folders_within(roots: &[String], scope: Scope<'_>, budget: Duration, limits: Limits) -> Vec<String> {
    let began = Instant::now();
    let mut found: Vec<String> = Vec::new();
    'roots: for root in roots.iter().take(limits.roots) {
        let Some(real) = reached(root, scope) else {
            continue;
        };
        if shows(&real) && !found.contains(&real) {
            found.push(real.clone());
        }
        let Ok(entries) = fs::read_dir(&real) else {
            continue;
        };
        let mut names: Vec<String> = entries
            .take(limits.read)
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| !name.starts_with('.') && !name.contains('/'))
            .collect();
        names.sort();
        for name in names {
            if found.len() >= limits.scan || began.elapsed() >= budget {
                break 'roots;
            }
            let child = format!("{real}/{name}");
            if shows(&child)
                && !(scope.unread)(&child)
                && (scope.holds)(&child)
                && MARKERS.iter().any(|marker| fs::symlink_metadata(format!("{child}/{marker}")).is_ok())
                && !found.contains(&child)
            {
                found.push(child);
            }
        }
    }
    let changed = |folder: &String| fs::metadata(folder).and_then(|meta| meta.modified()).ok();
    let mut found: Vec<(Option<std::time::SystemTime>, String)> = found.into_iter().map(|folder| (changed(&folder), folder)).collect();
    found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| last_segment(&a.1).cmp(last_segment(&b.1))).then_with(|| a.1.cmp(&b.1)));
    found.into_iter().map(|(_, folder)| folder).collect()
}

// The canonical folder of a chosen `root` when the scope reaches it.
fn reached(root: &str, scope: Scope<'_>) -> Option<String> {
    if !paths::is_canonical(root) || (scope.unread)(root) {
        return None;
    }
    let real = fs::canonicalize(root).ok()?.to_str()?.to_owned();
    (!(scope.unread)(&real) && (scope.holds)(&real)).then_some(real)
}

/// Every folder an answer holds: the folders with a session, then the projects not among them, [`MOST`] in all.
pub fn list(watcher: &Watcher, roots: &[String], scope: Scope<'_>, exclude: &Exclude, now_ms: u64, budget: Duration) -> Listing {
    // A session goes on when its folder has been removed, but nothing new starts there.
    let mut listed = watcher.list_in(scope, exclude, now_ms, SESSIONS);
    listed.retain(|info| fs::metadata(&info.folder).is_ok_and(|meta| meta.is_dir()));
    let sessions = session_folders(&listed);
    merge(sessions, project_folders(roots, scope, budget), |folder| watcher.last_written_in(folder, scope.others))
}

// The folders with a session and the projects as one answer: a project that has a session is the session's, and the two are [`MOST`] at the most.
// A project the program has an older transcript for (`written`, past the week the sessions are listed for) is a session folder too, at that time, so the
// recency order reaches it and every client reads it the same way; the sessions are then newest first again.
fn merge(mut sessions: Vec<(String, u64)>, mut projects: Vec<String>, written: impl Fn(&str) -> Option<u64>) -> Listing {
    projects.retain(|project| !sessions.iter().any(|(folder, _)| folder == project));
    let mut rest = Vec::new();
    for project in projects {
        match written(&project) {
            Some(at) => sessions.push((project, at)),
            None => rest.push(project),
        }
    }
    sessions.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    sessions.truncate(MOST);
    projects = rest;
    projects.truncate(MOST.saturating_sub(sessions.len()));
    Listing { sessions, projects }
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::symlink;
    use std::time::Duration;

    use super::{LONGEST, Limits, MOST, Scope, SessionInfo, merge, project_folders, project_folders_within, session_folders};
    use crate::code::RunState;
    use crate::testing::TempDir;

    fn info(folder: &str, last_ms: u64) -> SessionInfo {
        SessionInfo {
            session: String::from("00000000-0000-4000-8000-000000000001"),
            pid: 1,
            folder: folder.to_owned(),
            name: String::new(),
            state: RunState::Ended,
            steerable: false,
            started_ms: 0,
            last_ms,
        }
    }

    const EVERYWHERE: Scope<'static> = Scope { unread: &|_| false, holds: &|_| true, others: false };

    #[test]
    fn a_folder_with_sessions_shows_once_with_its_newest_and_newest_folder_first() {
        let listed = [info("/h/a", 20), info("/h/b", 30), info("/h/a", 10), info("/h/c", 30)];
        assert_eq!(session_folders(&listed), vec![(String::from("/h/b"), 30), (String::from("/h/c"), 30), (String::from("/h/a"), 20)]);
    }

    #[test]
    fn session_folders_are_bounded_and_a_folder_that_is_no_line_is_left_out() {
        let many: Vec<SessionInfo> = (0..MOST + 20).map(|n| info(&format!("/h/f{n:03}"), n as u64)).collect();
        let shown = session_folders(&many);
        assert_eq!(shown.len(), MOST);
        assert_eq!(shown[0].0, format!("/h/f{:03}", MOST + 19), "the newest first");
        let odd = [info("/h/new\nline", 1), info(&format!("/h/{}", "x".repeat(LONGEST)), 2), info("/h/fine", 3)];
        assert_eq!(session_folders(&odd), vec![(String::from("/h/fine"), 3)], "no line break and no path too long to send back");
    }

    #[test]
    fn projects_are_the_chosen_folder_and_the_marked_folders_directly_inside_it() {
        let dir = TempDir::new("pf");
        let root = dir.canonical();
        dir.make_dir("zeta/.git");
        dir.make_dir("alpha");
        dir.write("alpha/CLAUDE.md", "x");
        dir.make_dir("beta");
        dir.write("beta/AGENTS.md", "x");
        dir.make_dir("plain");
        dir.write("plain/notes.txt", "x");
        dir.make_dir(".hidden/.git");
        dir.make_dir("deep/inner/.git");
        dir.write("a-file.md", "x");
        let found = project_folders(std::slice::from_ref(&root), EVERYWHERE, Duration::from_secs(5));
        let want: Vec<String> = [root.clone(), format!("{root}/alpha"), format!("{root}/beta"), format!("{root}/zeta")].into();
        assert_eq!(found.len(), 4, "{found:?}");
        assert!(want.iter().all(|path| found.contains(path)), "{found:?}");
        assert!(!found.iter().any(|path| path.contains("hidden") || path.contains("plain") || path.contains("deep") || path.contains("a-file")), "{found:?}");
    }

    // Sets a folder's modification time to `secs` after the epoch.
    fn changed_at(folder: &str, secs: u64) {
        let at = std::time::UNIX_EPOCH + Duration::from_secs(secs);
        std::fs::File::open(folder).expect("a folder").set_modified(at).expect("a time");
    }

    #[test]
    fn projects_are_listed_most_recently_changed_first_then_by_name() {
        let dir = TempDir::new("pm");
        let root = dir.canonical();
        for name in ["alpha", "beta", "gamma", "delta"] {
            dir.make_dir(&format!("{name}/.git"));
        }
        changed_at(&format!("{root}/alpha"), 1_000);
        changed_at(&format!("{root}/beta"), 3_000);
        changed_at(&format!("{root}/gamma"), 2_000);
        changed_at(&format!("{root}/delta"), 1_000);
        changed_at(&root, 10);
        let found = project_folders(std::slice::from_ref(&root), EVERYWHERE, Duration::from_secs(5));
        let want: Vec<String> = [format!("{root}/beta"), format!("{root}/gamma"), format!("{root}/alpha"), format!("{root}/delta"), root.clone()].into();
        assert_eq!(found, want, "newest change first, equal times by name, not alphabetical");
    }

    #[test]
    fn a_folder_chosen_twice_or_inside_another_chosen_one_shows_once_and_equal_names_go_by_path() {
        let dir = TempDir::new("pd");
        let root = dir.canonical();
        dir.make_dir("one/app/.git");
        dir.make_dir("two/app/.git");
        let (one, two) = (format!("{root}/one"), format!("{root}/two"));
        for folder in [&one, &two, &format!("{one}/app"), &format!("{two}/app")] {
            changed_at(folder, 1_000);
        }
        let inner = format!("{one}/app");
        let found = project_folders(&[two.clone(), inner.clone(), one.clone(), two.clone()], EVERYWHERE, Duration::from_secs(5));
        assert_eq!(found, vec![inner, format!("{two}/app"), one, two], "each once; the two `app` folders by path, then `one` and `two`");
    }

    #[test]
    fn a_marker_that_is_a_dangling_link_still_shows_the_project() {
        let dir = TempDir::new("pm");
        let root = dir.canonical();
        dir.make_dir("proj");
        symlink(format!("{root}/nowhere"), format!("{root}/proj/CLAUDE.md")).unwrap();
        let found = project_folders(std::slice::from_ref(&root), EVERYWHERE, Duration::from_secs(5));
        assert!(found.contains(&format!("{root}/proj")), "{found:?}");
    }

    #[test]
    fn a_link_is_no_folder_and_a_scope_that_does_not_hold_a_folder_drops_it() {
        let dir = TempDir::new("pl");
        let root = dir.canonical();
        dir.make_dir("real/.git");
        dir.make_dir("held/.git");
        dir.make_dir("target/.git");
        symlink(format!("{root}/target"), format!("{root}/linked")).expect("a link");
        let holds = |folder: &str| !folder.ends_with("/held");
        let scope = Scope { unread: &|_| false, holds: &holds, others: false };
        let found = project_folders(std::slice::from_ref(&root), scope, Duration::from_secs(5));
        assert!(found.contains(&format!("{root}/real")) && found.contains(&format!("{root}/target")), "{found:?}");
        assert!(!found.iter().any(|path| path.ends_with("/linked") || path.ends_with("/held")), "{found:?}");
        let unread = |folder: &str| folder.ends_with("/real");
        let guarded = Scope { unread: &unread, holds: &|_| true, others: false };
        let found = project_folders(std::slice::from_ref(&root), guarded, Duration::from_secs(5));
        assert!(!found.iter().any(|path| path.ends_with("/real")), "a place that is never read is never looked into: {found:?}");
        let none = Scope { unread: &|_| false, holds: &|_| false, others: false };
        assert!(project_folders(&[root], none, Duration::from_secs(5)).is_empty(), "a folder the scope does not hold is not looked into");
    }

    #[test]
    fn a_root_that_is_not_canonical_or_not_there_is_left_out_and_the_time_spent_ends_the_look() {
        let dir = TempDir::new("pb");
        let root = dir.canonical();
        dir.make_dir("one/.git");
        let missing = format!("{root}/missing");
        let relative = String::from("relative/folder");
        assert!(project_folders(&[missing, relative], EVERYWHERE, Duration::from_secs(5)).is_empty());
        // With no time left, the chosen folder shows and none inside it is looked at.
        let found = project_folders(std::slice::from_ref(&root), EVERYWHERE, Duration::ZERO);
        assert_eq!(found, vec![root], "the look ends at its budget");
    }

    #[test]
    fn the_look_reads_at_most_so_many_entries_finds_so_many_folders_and_looks_into_so_many_chosen_ones() {
        let dir = TempDir::new("pm");
        let root = dir.canonical();
        for n in 0..10 {
            dir.make_dir(&format!("p{n}/.git"));
        }
        let all = |limits| project_folders_within(std::slice::from_ref(&root), EVERYWHERE, Duration::from_secs(30), limits);
        let found = all(Limits { roots: 1, read: 100, scan: 100 });
        assert_eq!(found.len(), 11, "the chosen folder and ten projects: {found:?}");
        // At most `read` entries are read of a folder, so at most that many can be projects.
        let found = all(Limits { roots: 1, read: 3, scan: 100 });
        assert_eq!(found.len(), 4, "the chosen folder and three of the entries read: {found:?}");
        // At most `scan` folders are found, the chosen folder among them.
        let found = all(Limits { roots: 1, read: 100, scan: 5 });
        assert_eq!(found.len(), 5, "{found:?}");
        let roots: Vec<String> = (0..5)
            .map(|n| {
                dir.make_dir(&format!("r{n}"));
                format!("{root}/r{n}")
            })
            .collect();
        let each = |limits| project_folders_within(&roots, EVERYWHERE, Duration::from_secs(30), limits);
        assert_eq!(each(Limits { roots: 5, read: 100, scan: 100 }).len(), 5);
        assert_eq!(each(Limits { roots: 2, read: 100, scan: 100 }).len(), 2, "only so many chosen folders are looked into");
    }

    #[test]
    fn the_limits_the_host_looks_with_are_these() {
        assert_eq!((super::LIMITS.roots, super::LIMITS.read, super::LIMITS.scan), (24, 2_000, 400));
        assert_eq!((super::MOST, super::BUDGET), (80, Duration::from_secs(3)));
    }

    #[test]
    fn a_name_with_a_line_break_is_no_project_and_a_root_written_by_a_link_or_a_dot_is_not_looked_into() {
        let dir = TempDir::new("pn");
        let root = dir.canonical();
        dir.make_dir("fine/.git");
        dir.make_dir("bad\nname/.git");
        dir.make_dir("sub");
        symlink(&root, format!("{root}/sub/up")).expect("a link");
        let found = project_folders(std::slice::from_ref(&root), EVERYWHERE, Duration::from_secs(5));
        assert!(found.contains(&format!("{root}/fine")) && !found.iter().any(|path| path.contains('\n')), "{found:?}");
        // A chosen folder whose own name has a line break is no line, and nothing inside it is: every path of it holds the break.
        dir.make_dir("odd\nroot/inner/.git");
        let odd = format!("{root}/odd\nroot");
        assert!(project_folders(&[odd], EVERYWHERE, Duration::from_secs(5)).is_empty());
        // A chosen folder written with a dot segment is not canonical: it is not looked into, however it resolves.
        let dotted = format!("{root}/sub/../fine");
        assert!(project_folders(&[dotted], EVERYWHERE, Duration::from_secs(5)).is_empty());
        // A place that is never read, as written, is not followed to where it leads.
        let link = format!("{root}/sub/up");
        let guarded = |path: &str| path == link;
        let scope = Scope { unread: &guarded, holds: &|_| true, others: false };
        assert!(project_folders(std::slice::from_ref(&link), scope, Duration::from_secs(5)).is_empty());
    }

    #[test]
    fn a_project_that_has_a_session_is_the_session_s_and_all_folders_are_at_most_the_most() {
        let sessions: Vec<(String, u64)> = (0..30).map(|n| (format!("/h/s{n}"), 100 - n)).collect();
        let projects: Vec<String> = ["/h/s3", "/h/s7"].into_iter().map(String::from).chain((0..100).map(|n| format!("/h/p{n:03}"))).collect();
        let merged = merge(sessions.clone(), projects, |_| None);
        assert_eq!(merged.sessions, sessions);
        assert!(!merged.projects.iter().any(|project| project == "/h/s3" || project == "/h/s7"));
        assert_eq!(merged.sessions.len() + merged.projects.len(), MOST, "30 sessions and 50 projects");
        assert_eq!(merged.projects.first().map(String::as_str), Some("/h/p000"), "the projects are kept in the order they came");
        let full: Vec<(String, u64)> = (0..MOST).map(|n| (format!("/h/s{n}"), 1)).collect();
        assert!(merge(full, vec![String::from("/h/p")], |_| None).projects.is_empty(), "no room is left for a project");
    }

    #[test]
    fn a_project_with_an_older_transcript_is_a_session_folder_at_its_time_and_the_newest_come_first() {
        let sessions = vec![(String::from("/h/week"), 5_000), (String::from("/h/today"), 9_000)];
        let projects: Vec<String> = ["/h/old", "/h/older", "/h/never", "/h/today"].into_iter().map(String::from).collect();
        let times = |folder: &str| match folder {
            "/h/old" => Some(7_000),
            "/h/older" => Some(1_000),
            _ => None,
        };
        let merged = merge(sessions, projects, times);
        let order: Vec<&str> = merged.sessions.iter().map(|(folder, _)| folder.as_str()).collect();
        assert_eq!(order, ["/h/today", "/h/old", "/h/week", "/h/older"], "by the last transcript, whatever kind of folder it was found as");
        assert_eq!(merged.projects, ["/h/never"], "only a folder the program never wrote for stays a project");
    }

    #[test]
    fn the_last_transcript_of_a_folder_is_the_newest_the_program_wrote_for_it_of_any_age() {
        use std::os::unix::fs::MetadataExt;
        let dir = TempDir::new("last-written");
        let claude = dir.canonical();
        dir.make_dir("projects/-h-app");
        let uid = std::fs::metadata(&claude).map(|metadata| metadata.uid()).ok();
        let watcher = crate::code::sessions::Watcher::new(std::path::PathBuf::from(&claude), Vec::new(), uid);
        assert_eq!(watcher.last_written_in("/h/app", false), None, "no transcript, no time");
        for (name, secs) in [("00000000-0000-4000-8000-000000000001", 1_000), ("00000000-0000-4000-8000-000000000002", 3_000)] {
            let file = format!("{claude}/projects/-h-app/{name}.jsonl");
            std::fs::write(&file, "{}\n").expect("a transcript");
            std::fs::File::options().write(true).open(&file).expect("open").set_modified(std::time::UNIX_EPOCH + Duration::from_secs(secs)).expect("a time");
        }
        assert_eq!(watcher.last_written_in("/h/app", false), Some(3_000_000));
        assert_eq!(watcher.last_written_in("/h/other", false), None);
    }

    #[test]
    fn the_whole_listing_puts_the_folder_used_last_first_whether_it_has_a_week_old_session_an_older_transcript_or_none() {
        use std::os::unix::fs::MetadataExt;
        let dir = TempDir::new("whole-list");
        let root = dir.canonical();
        for name in ["recent", "older", "oldest", "never"] {
            dir.make_dir(&format!("work/{name}/.git"));
        }
        let work = format!("{root}/work");
        // the folder's own change time says the opposite of its transcripts: `never` changed last, `oldest` first
        for (name, secs) in [("never", 9_000), ("older", 5_000), ("recent", 3_000), ("oldest", 1_000)] {
            changed_at(&format!("{work}/{name}"), secs);
        }
        let claude = format!("{root}/claude");
        let uid = std::fs::metadata(&root).map(|metadata| metadata.uid()).ok();
        let watcher = crate::code::sessions::Watcher::new(std::path::PathBuf::from(&claude), Vec::new(), uid);
        for (name, secs) in [("older", 400_000), ("oldest", 100_000), ("recent", 800_000)] {
            let slug: String = format!("{work}/{name}").chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
            dir.make_dir(&format!("claude/projects/{slug}"));
            let file = format!("{claude}/projects/{slug}/00000000-0000-4000-8000-000000000001.jsonl");
            std::fs::write(&file, "{}\n").expect("a transcript");
            std::fs::File::options().write(true).open(&file).expect("open").set_modified(std::time::UNIX_EPOCH + Duration::from_secs(secs)).expect("a time");
        }
        let projects = project_folders(std::slice::from_ref(&work), EVERYWHERE, Duration::from_secs(5));
        let merged = merge(Vec::new(), projects, |folder| watcher.last_written_in(folder, false));
        let shown: Vec<&str> = merged.sessions.iter().map(|(folder, _)| folder.rsplit('/').next().unwrap_or_default()).collect();
        assert_eq!(shown, ["recent", "older", "oldest"], "by the last transcript, not the folder's own change time");
        assert!(merged.projects.contains(&format!("{work}/never")), "a folder with no transcript stays a project, after every used one");
    }
}
