//! The store's boundary in this crate (the chats spec, rules 34 and 54.2): the window's scheme and the app's start are the only code that names it.
//! No part of the device host (`hands`), your Sylo's runtime on this computer (`home`), the notifications (`notify`), the error reports
//! (`diagnostics`) or anything else reaches the module or its routes, so none of them can be made to hand what it keeps to a Sylo. The twin of the
//! page's chats-boundary.test.ts.

use std::fs;
use std::path::{Path, PathBuf};

/// What names the store: the module by its path, or a route of the scheme's to it.
const NAMES: [&str; 4] = ["crate::chats", "sylo_desktop::chats", "chats::shelf", "\"shelf/"];

fn sources(folder: &Path, found: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(folder).expect("a folder of the crate's").map(|entry| entry.expect("an entry")) {
        let path = entry.path();
        if path.is_dir() {
            sources(&path, found);
        } else if path.extension().is_some_and(|extension| extension == "rs") {
            found.push(path);
        }
    }
}

fn names_the_store(text: &str) -> bool {
    NAMES.iter().any(|name| text.contains(name))
}

#[test]
fn only_the_scheme_and_the_apps_start_reach_the_store() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut all = Vec::new();
    sources(&src, &mut all);
    assert!(all.len() > 100, "the crate's sources are seen");
    let mut reaching: Vec<String> = all
        .iter()
        .filter(|path| !path.starts_with(src.join("chats")))
        .filter(|path| names_the_store(&fs::read_to_string(path).expect("a source")))
        .map(|path| path.strip_prefix(&src).expect("in src").to_string_lossy().replace('\\', "/"))
        .collect();
    reaching.sort();
    assert_eq!(reaching, ["main.rs", "native.rs", "native/tests.rs"]);
    for fenced in ["hands", "home", "notify", "diagnostics.rs", "terminal", "browser.rs", "local_model"] {
        assert!(src.join(fenced).exists(), "{fenced} is where it was");
    }
}

#[test]
fn a_mention_would_be_seen() {
    assert!(names_the_store("use crate::chats::shelf::Shelf;"));
    assert!(names_the_store("let shelf = sylo_desktop::chats::shelf::Shelf::new(dir);"));
    assert!(names_the_store("door(\"shelf/get/sylo-chats/owner\")"));
    assert!(!names_the_store("op(\"messages_chats\", C::See)"));
    assert!(!names_the_store("own_config::chats_stores(home)"));
}
