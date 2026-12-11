//! The Obsidian ops' work (device-host spec, "Obsidian vaults"): a vault is a folder the person chose that holds an `.obsidian` folder. This
//! module only walks, searches and parses plain Markdown files with the standard library; which folders a call may touch is the policy's
//! (every path reaches here already resolved, inside a chosen folder, with no hidden segment), and what the result says is the executor's.
//!
//! What it never does, whatever it is asked: follow a symbolic link (a note or a folder), enter a hidden folder (`.obsidian`, `.trash`,
//! `.git`) or `node_modules`, read a file that is not Markdown, read past a size cap, or delete anything.

use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

use super::queue::Stop;

/// The most entries one walk looks at, notes and everything else, so a vault with a program's whole tree in it is cut, not crawled.
pub const MAX_ENTRIES: usize = 40_000;
/// The most notes one walk keeps.
pub const MAX_NOTES: usize = 5_000;
/// The deepest folder a walk enters.
pub const MAX_DEPTH: usize = 16;
/// The most of one note a search reads, and the most it reads of all of them.
pub const MAX_SEARCH_NOTE: u64 = 262_144;
const MAX_SEARCH_TOTAL: u64 = 96 * 1024 * 1024;
/// The most of a note `obsidian_read` hands over, as `files_read`.
pub const MAX_READ: u64 = 1_048_576;
/// The most hits a search lists, and the longest snippet of one, in characters.
pub const MAX_HITS: usize = 50;
const SNIPPET: usize = 140;
/// The most links and tags a read lists.
pub const MAX_LISTED: usize = 60;
/// The most lines of frontmatter a read shows.
pub const MAX_FRONTMATTER_LINES: usize = 40;

/// Whether `root` is an Obsidian vault: a folder that holds an `.obsidian` folder of its own (a link there is not one).
pub fn is_vault(root: &str) -> bool {
    fs::symlink_metadata(Path::new(root).join(".obsidian")).is_ok_and(|meta| meta.is_dir())
}

/// Whether `text` holds code a plugin in the person's Obsidian runs on its own, so a note with it is more than words: Templater runs every
/// `<% %>` command in a file just made, and Dataview runs a `dataviewjs` block (and the JavaScript of a `js-engine` block) and an inline
/// `$=` span when the note is shown, wherever it sits in the rendered note: a fenced block with any fence or info string, an indented block,
/// or a raw `<code>` or `<pre>` tag. Nothing of this says it is code to a reader of the text alone, and the notes Sylo writes are plain
/// Markdown, so the check is on the text with its HTML entities decoded and is by substring, with no Markdown parser to be got round
/// (rule 88): a text with any of it is refused, not changed.
pub fn runs_code(text: &str) -> bool {
    runs_code_with(text, &Words::default())
}

/// The words a vault's own settings add to what the guard refuses (see `vault_words`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Words {
    /// A custom inline JavaScript prefix or code block keyword of Dataview, lowercased: a text that holds one anywhere is refused.
    pub list: Vec<String>,
    /// A Dataview settings file is there and cannot be read (it is evicted from iCloud, is not a regular file, is past the cap or fails to
    /// read), so its words are not known: anything that looks like an inline JavaScript span or block, by any prefix, is refused.
    pub unknown: bool,
}

impl Words {
    fn add(&mut self, other: Self) {
        for word in other.list {
            if !self.list.contains(&word) {
                self.list.push(word);
            }
        }
        self.unknown |= other.unknown;
    }
}

/// Whether `decoded` (lowercase) could hold an inline JavaScript span or block under a prefix or keyword: any backtick, any tilde fence, and
/// any tab or run of four spaces wherever it is, since an indented code block can sit in a blockquote or a list item as well as at the start
/// of a line, and a lone carriage return ends a line too (what follows it is held by the same two).
fn could_be_inline_js(decoded: &str) -> bool {
    decoded.contains('`') || decoded.contains("~~~") || decoded.contains('\t') || decoded.contains("    ")
}

/// As `runs_code`, with the words a vault's own Dataview settings add. A word of the vault's runs only inside a code element (an inline prefix
/// at the start of a `<code>`, a keyword on a fence), and every code element Markdown makes is a backtick, a tilde fence or an indented
/// block (a raw `<code>` or `<pre>` is refused outright), so a text holding one of the words is refused when it could also hold such an
/// element: prose that happens to hold a one-character word passes. Datacore (`datacorejs`, `datacorejsx`, `datacorets`, `datacoretsx`
/// fences) runs the JavaScript of a block on render with no setting to turn on, so `datacore` is refused like `dataviewjs`.
pub fn runs_code_with(text: &str, words: &Words) -> bool {
    let decoded = decode(text).to_ascii_lowercase();
    if ["<%", "$=", "dataviewjs", "js-engine", "datacore", "<code", "<pre"].iter().any(|code| decoded.contains(code))
        || (could_be_inline_js(&decoded) && (words.unknown || words.list.iter().any(|word| decoded.contains(word.as_str()))))
    {
        return true;
    }
    // An inline query span of Dataview: the backticks, then `=`.
    let mut rest = decoded.as_str();
    while let Some(at) = rest.find('`') {
        if rest[at..].trim_start_matches('`').trim_start().starts_with('=') {
            return true;
        }
        rest = &rest[at + 1..];
    }
    false
}

/// As `runs_code_with`, for `text` added to the end of a note that holds `existing`. The code elements are looked for in the note as it
/// will be, since text added after an open fence or an unclosed span lands inside it (Dataview runs a block whose text starts with its
/// prefix); the vault's words are looked for in the added text, which is what is new.
pub fn runs_code_after(existing: &str, text: &str, words: &Words) -> bool {
    if runs_code_with(text, words) {
        return true;
    }
    let (decoded, whole) = (decode(text).to_ascii_lowercase(), decode(&format!("{existing}\n{text}")).to_ascii_lowercase());
    could_be_inline_js(&whole) && (words.unknown || words.list.iter().any(|word| decoded.contains(word.as_str())))
}

/// Whether the text of a file called `name` holds code a plugin would run. A canvas is JSON whose text cards are Markdown once decoded, so it is
/// read as JSON, every string in it checked, and one that is not JSON is held; any file is also checked as plain text, with its JSON escapes
/// decoded too.
pub fn note_runs_code(name: &str, text: &str, words: &Words) -> bool {
    if runs_code_with(text, words) {
        return true;
    }
    if !name.to_ascii_lowercase().ends_with(".canvas") {
        return false;
    }
    match serde_json::from_str::<serde_json::Value>(text) {
        Ok(value) => strings_run_code(&value, words),
        Err(_) => true,
    }
}

fn strings_run_code(value: &serde_json::Value, words: &Words) -> bool {
    match value {
        serde_json::Value::String(text) => runs_code_with(text, words),
        serde_json::Value::Array(items) => items.iter().any(|item| strings_run_code(item, words)),
        serde_json::Value::Object(map) => map.iter().any(|(key, item)| runs_code_with(key, words) || strings_run_code(item, words)),
        _ => false,
    }
}

/// The most of a plugin's settings file the guard reads.
pub const MAX_SETTINGS: u64 = 65_536;

/// The words one vault's own Dataview settings make run code: its inline JavaScript prefix and its code block keyword, lowercased (Dataview
/// matches case-sensitively, so this only refuses more), whatever their length but not empty. Read from `.obsidian/plugins/dataview/data.json`
/// by the guard alone, never shown, within a size cap, through a link to a regular file (a settings file kept by a dotfile manager). A file that
/// is not there, or is not UTF-8 or not JSON as the guard reads it, adds nothing (a file Obsidian's lenient reader would still load, with a
/// lone surrogate escape, a stray byte or nesting past 128 levels, has its words missed: left open); one that is there and cannot be read
/// (evicted from iCloud, not a regular file, past the cap, a read that fails) is `unknown`.
pub fn triggers(vault: &str) -> Words {
    let path = format!("{vault}/.obsidian/plugins/dataview/data.json");
    let unknown = Words { list: Vec::new(), unknown: true };
    match fs::symlink_metadata(&path) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Words::default(),
        Err(_) => return unknown,
    }
    // `stat` follows the link and fetches nothing; opening an evicted file would make the system download it.
    let Ok(meta) = fs::metadata(&path) else { return unknown };
    if !meta.is_file() || meta.len() > MAX_SETTINGS || dataless(&meta) {
        return unknown;
    }
    let Ok(mut file) = File::open(&path) else { return unknown };
    let mut bytes = Vec::new();
    if (&mut file).take(MAX_SETTINGS + 1).read_to_end(&mut bytes).is_err() || bytes.len() as u64 > MAX_SETTINGS {
        return unknown;
    }
    words_of_settings(&bytes)
}

/// The words a Dataview settings file's `bytes` hold, read past a leading byte-order mark as Obsidian does: bytes that are not UTF-8, or not a
/// JSON object as the guard reads it, add nothing. The size cap, and what a file that cannot be read means, are the reader's.
pub fn words_of_settings(bytes: &[u8]) -> Words {
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    // Obsidian reads the file leniently (a lossy UTF-8 read, a JSON parser with no depth limit), so a file the guard cannot parse may still be
    // loaded by Obsidian with its words in it: the words of such a file are missed. Left open and named in the spec's residual.
    let Some(text) = std::str::from_utf8(bytes).ok() else { return Words::default() };
    let Ok(serde_json::Value::Object(settings)) = serde_json::from_str::<serde_json::Value>(text) else { return Words::default() };
    let list = ["inlineJsQueryPrefix", "dataviewJsKeyword"]
        .iter()
        .filter_map(|key| settings.get(*key)?.as_str())
        .map(|word| word.trim().to_ascii_lowercase())
        .filter(|word| !word.is_empty())
        .collect();
    Words { list, unknown: false }
}

/// The words that hold for a path: those of every vault above it, from the nearest to the outermost, since Obsidian shows a nested folder's
/// notes in the vault around it as well. A vault is any folder with an `.obsidian` entry (see `in_any_vault`).
pub fn vault_words(path: &str) -> Words {
    let mut words = Words::default();
    let mut at = path;
    while let Some(slash) = at.rfind('/') {
        at = &at[..slash];
        if !at.is_empty() && fs::symlink_metadata(Path::new(at).join(".obsidian")).is_ok() {
            words.add(triggers(at));
        }
    }
    words
}

/// `text` with its JSON string escapes and its HTML character references decoded, layer after layer (up to four), so a `\u0024` or a
/// `&amp;#36;` is read as the `$` it ends up as.
fn decode(text: &str) -> String {
    let mut text = text.to_owned();
    for _ in 0..4 {
        let next = decode_entities(&json_unescape(&text));
        if next == text {
            break;
        }
        text = next;
    }
    text
}

/// `text` with its JSON escapes decoded: `\uXXXX` (a surrogate pair as one character), `\\`, `\"`, `\/`, and the control ones as a space.
/// Anything else after a backslash is left as it is.
fn json_unescape(text: &str) -> String {
    if !text.contains('\\') {
        return text.to_owned();
    }
    let chars: Vec<char> = text.chars().collect();
    let hex = |at: usize| -> Option<u32> {
        let digits: String = chars.get(at..at + 4)?.iter().collect();
        if digits.chars().all(|c| c.is_ascii_hexdigit()) { u32::from_str_radix(&digits, 16).ok() } else { None }
    };
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < chars.len() {
        if chars[at] != '\\' || at + 1 >= chars.len() {
            out.push(chars[at]);
            at += 1;
            continue;
        }
        match chars[at + 1] {
            'u' => {
                let Some(unit) = hex(at + 2) else {
                    out.push('\\');
                    at += 1;
                    continue;
                };
                let mut used = 6;
                let mut value = unit;
                let pair = (0xD800..0xDC00).contains(&unit) && chars.get(at + 6) == Some(&'\\') && chars.get(at + 7) == Some(&'u');
                if let Some(low) = hex(at + 8).filter(|low| pair && (0xDC00..0xE000).contains(low)) {
                    value = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00);
                    used = 12;
                }
                out.push(char::from_u32(value).unwrap_or('\u{FFFD}'));
                at += used;
            }
            c @ ('\\' | '"' | '/') => {
                out.push(c);
                at += 2;
            }
            'n' | 'r' | 't' | 'b' | 'f' => {
                out.push(' ');
                at += 2;
            }
            _ => {
                out.push('\\');
                at += 1;
            }
        }
    }
    out
}

/// `text` with its HTML character references decoded once. Numeric references, and the named ones that spell a character the guard looks for.
fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        if let Some((c, used)) = reference(rest) {
            out.push(c);
            rest = &rest[used..];
        } else {
            out.push('&');
            rest = &rest[1..];
        }
    }
    out.push_str(rest);
    out
}

/// The character the reference at the start of `at` (which starts with `&`) stands for, and how many bytes it takes. The closing `;` is
/// optional, as a browser reads it.
fn reference(at: &str) -> Option<(char, usize)> {
    let body = &at[1..];
    if let Some(number) = body.strip_prefix('#') {
        let (digits, radix, skip) = match number.strip_prefix(['x', 'X']) {
            Some(hex) => (hex, 16, 3),
            None => (number, 10, 2),
        };
        let len = digits.find(|c: char| !c.is_digit(radix)).unwrap_or(digits.len()).min(8);
        if len == 0 {
            return None;
        }
        let value = u32::from_str_radix(&digits[..len], radix).ok()?;
        let used = skip + len + usize::from(digits[len..].starts_with(';'));
        return Some((char::from_u32(value).unwrap_or('\u{FFFD}'), used));
    }
    const NAMED: [(&str, char); 14] = [
        ("dollar", '$'),
        ("equals", '='),
        ("lt", '<'),
        ("gt", '>'),
        ("percnt", '%'),
        ("amp", '&'),
        ("grave", '`'),
        ("lpar", '('),
        ("lowbar", '_'),
        ("hyphen", '-'),
        ("excl", '!'),
        ("ast", '*'),
        ("num", '#'),
        ("quot", '"'),
    ];
    NAMED.iter().find_map(|(name, c)| {
        let rest = body.strip_prefix(name)?;
        Some((*c, 1 + name.len() + usize::from(rest.starts_with(';'))))
    })
}

/// Whether the file at `path` is one that must not land as a note: a link, a file past the read cap, text that is not UTF-8 or text that
/// `runs_code`. A file that cannot be read is no proof of anything, so it is held too.
pub fn file_holds_code(path: &str, words: &Words) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else { return true };
    if !meta.is_file() || meta.len() > MAX_READ {
        return true;
    }
    let name = path.rsplit('/').next().unwrap_or_default();
    read_text(path, MAX_READ).is_none_or(|text| note_runs_code(name, &text, words))
}

/// Whether the file at `path`, going into a vault under a name that is no note's, holds text that `runs_code` or is a link. Binary and
/// oversized files are no text a plugin runs.
pub fn other_file_holds_code(path: &str, words: &Words) -> bool {
    let Ok(meta) = fs::symlink_metadata(path) else { return true };
    if meta.file_type().is_symlink() {
        return true;
    }
    meta.is_file() && read_text(path, MAX_READ).is_some_and(|text| runs_code_with(&text, words))
}

/// Whether a folder at `path` holds a Markdown or canvas file that `file_holds_code` holds, or more than a walk looks at, or any link at all: a
/// folder moved into a vault is all of its files made there at once.
pub fn folder_holds_code(path: &str, words: &Words) -> bool {
    let mut seen = 0usize;
    let mut open = vec![(path.to_owned(), 0usize)];
    while let Some((folder, depth)) = open.pop() {
        let Ok(entries) = fs::read_dir(&folder) else { return true };
        for entry in entries {
            seen += 1;
            let Ok(entry) = entry else { return true };
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else { return true };
            if seen > MAX_ENTRIES || depth >= MAX_DEPTH {
                return true;
            }
            let child = format!("{folder}/{name}");
            let Ok(meta) = fs::symlink_metadata(&child) else { return true };
            if meta.file_type().is_symlink() {
                return true;
            }
            if meta.is_dir() {
                open.push((child, depth + 1));
            } else if is_markup_name(&name) && file_holds_code(&child, words) {
                return true;
            }
        }
    }
    false
}

/// Whether `name` is a script file the plugins of a vault load: Templater user scripts, CustomJS, QuickAdd macros and Dataview's `dv.view`
/// read `.js` files (and `.mjs`, `.cjs`) from folders of a vault the person names, and Datacore's `dc.require` loads `.ts`, `.jsx` and `.tsx` too.
pub fn is_script_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".js", ".mjs", ".cjs", ".ts", ".jsx", ".tsx"].iter().any(|end| lower.ends_with(end))
}

/// Whether a folder at `path` holds an entry `hit` picks (given its name and whether it is a folder), or more than a walk looks at, or anything
/// it cannot look at: a folder moved into a vault brings every file of it at once. Hidden entries are walked, and links are not followed.
fn folder_holds(path: &str, hit: impl Fn(&str, bool) -> bool) -> bool {
    let mut seen = 0usize;
    let mut open = vec![(path.to_owned(), 0usize)];
    while let Some((folder, depth)) = open.pop() {
        let Ok(entries) = fs::read_dir(&folder) else { return true };
        for entry in entries {
            seen += 1;
            let Ok(entry) = entry else { return true };
            let Some(name) = entry.file_name().to_str().map(str::to_owned) else { return true };
            if seen > MAX_ENTRIES || depth >= MAX_DEPTH {
                return true;
            }
            let child = format!("{folder}/{name}");
            let Ok(meta) = fs::symlink_metadata(&child) else { return true };
            if hit(&name, meta.is_dir()) {
                return true;
            }
            if meta.is_dir() {
                open.push((child, depth + 1));
            }
        }
    }
    false
}

/// Whether a folder at `path` holds a script file, or more than a walk looks at, or anything it cannot look at.
pub fn folder_has_script(path: &str) -> bool {
    folder_holds(path, |name, folder| !folder && is_script_name(name))
}

/// Whether a folder at `path` holds an `.obsidian` entry at any depth (in any case), or more than a walk looks at, or anything it cannot look
/// at: moving it would bring a vault's settings and plugins with it, or make a vault where there was none.
pub fn folder_has_config(path: &str) -> bool {
    folder_holds(path, |name, _| name.eq_ignore_ascii_case(".obsidian"))
}

/// Whether `name` is a file Obsidian renders as Markdown: a note or a canvas (whose text cards are Markdown), hidden or not.
pub fn is_markup_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".canvas")
}

/// Whether a vault holds `path`: some folder above it holds an `.obsidian` entry, however far up and whether or not the person chose it. For
/// the guard any `.obsidian` counts, a folder or a link to one (which Obsidian follows) or anything else, looked at without following it:
/// a vault the guard does not see is a bypass, while one it sees too much of only refuses a note.
pub fn in_any_vault(path: &str) -> Option<&str> {
    let mut at = path;
    while let Some(slash) = at.rfind('/') {
        at = &at[..slash];
        if !at.is_empty() && fs::symlink_metadata(Path::new(at).join(".obsidian")).is_ok() {
            return Some(at);
        }
    }
    None
}

/// The links in the vaults of the chosen folders that lead out of them. Obsidian lists the notes of a folder a vault links to as notes of the
/// vault (its help allows links "to store files outside the vault"), so a path that a link leads to is in that vault too, though no `.obsidian`
/// is above its real path. Looked at once per call, within the walk's limits (each vault with its own), from each vault a chosen folder is or
/// is inside; a broad folder is not walked. The links under a vault's `.obsidian` (a plugin developer's build folder, a settings file a dotfile
/// manager keeps) are found too, and what they lead to is settings (`in_settings`): Obsidian loads a plugin's code from there. A link of a vault
/// the person did not choose, a second link in a row and a vault below a chosen folder are not found; when a vault is past the walk's limits,
/// every chosen folder counts as holding a vault, with the words of the vault that was cut short added, since a link in what the walk left out
/// is not known (a nested vault with other words in the part left out is not known either).
#[derive(Clone, Debug, Default)]
pub struct Links {
    /// The link's own path, then the canonical path it leads to.
    found: Vec<(String, String)>,
    /// The same for the links under a vault's `.obsidian`.
    settings: Vec<(String, String)>,
    /// The chosen folders the walk was made for.
    roots: Vec<String>,
    /// The vaults the walk was cut short in (past its limits).
    cut: Vec<String>,
}

impl Links {
    /// The links of the vaults around and at `roots` (chosen folders), `home` being the home folder.
    pub fn of_vaults(roots: &[String], home: &str, full_disk: bool) -> Self {
        Self::of_vaults_within(roots, home, full_disk, MAX_ENTRIES)
    }

    /// As `of_vaults`, with `cap` entries of each vault looked at.
    fn of_vaults_within(roots: &[String], home: &str, full_disk: bool, cap: usize) -> Self {
        let mut vaults: Vec<String> = Vec::new();
        for root in roots {
            let vault = if fs::symlink_metadata(Path::new(root).join(".obsidian")).is_ok() { Some(root.as_str()) } else { in_any_vault(root) };
            if let Some(vault) = vault
                && super::paths::broad(vault, home).is_none()
                && !vaults.iter().any(|held| held == vault)
            {
                vaults.push(vault.to_owned());
            }
        }
        let mut links = Self { roots: roots.to_vec(), ..Self::default() };
        for vault in vaults {
            links.walk_vault(&vault, home, full_disk, cap);
        }
        links
    }

    fn walk_vault(&mut self, vault: &str, home: &str, full_disk: bool, cap: usize) {
        // The settings folder is a dot segment, which the guard keeps off; for the vault's own `.obsidian` it is let through.
        let guard = |path: &str| {
            let shown = match path.strip_prefix(vault).and_then(|rest| rest.strip_prefix('/')) {
                Some(rest) => {
                    let (first, tail) = rest.split_once('/').unwrap_or((rest, ""));
                    if first.eq_ignore_ascii_case(".obsidian") { format!("{vault}/obsidian/{tail}").trim_end_matches('/').to_owned() } else { path.to_owned() }
                }
                None => path.to_owned(),
            };
            super::paths::unread_on_the_way(&shown, home, full_disk)
        };
        let mut looked = 0usize;
        // Each folder with its depth and whether it is in the vault's settings.
        let mut open = vec![(vault.to_owned(), 0usize, false)];
        while let Some((folder, depth, in_settings)) = open.pop() {
            let Ok(entries) = fs::read_dir(&folder) else { continue };
            for entry in entries.flatten() {
                looked += 1;
                if looked > cap {
                    self.cut_short(vault);
                    return;
                }
                let Some(name) = entry.file_name().to_str().map(str::to_owned) else { continue };
                let settings_root = depth == 0 && name.eq_ignore_ascii_case(".obsidian");
                // Obsidian lists no hidden entry, so a hidden link adds nothing to a vault, but for its own settings folder.
                if name.starts_with('.') && !settings_root {
                    continue;
                }
                let Ok(kind) = entry.file_type() else { continue };
                let child = format!("{folder}/{name}");
                let settings_now = in_settings || settings_root;
                if kind.is_symlink() {
                    let Ok(target) = super::paths::resolve_path_unless(Path::new(&child), &guard) else { continue };
                    if settings_now {
                        self.settings.push((child.clone(), target.clone()));
                    } else {
                        self.found.push((child.clone(), target.clone()));
                    }
                    // A settings folder that is itself a link is looked into, as Obsidian reads it.
                    if settings_root && fs::metadata(&target).is_ok_and(|meta| meta.is_dir()) {
                        open.push((child, depth + 1, true));
                    }
                } else if kind.is_dir() {
                    // An evicted iCloud folder is not listed: that would make the system fetch it.
                    if fs::symlink_metadata(&child).is_ok_and(|meta| dataless(&meta)) {
                        continue;
                    }
                    if depth < MAX_DEPTH {
                        open.push((child, depth + 1, settings_now));
                    } else {
                        self.cut_short(vault);
                    }
                }
            }
        }
    }

    /// Whether `path` is what a link under a vault's `.obsidian` leads to, or inside it: settings, whatever the chosen folders say.
    pub fn in_settings(&self, path: &str) -> bool {
        if self.settings.is_empty() {
            return false;
        }
        let real = on_disk(path);
        self.settings.iter().any(|(_, target)| super::paths::within(&real, target))
    }

    /// The paths a vault shows `path` as: through each link that leads to it or to a folder above it. Not `path` itself. `path` is taken where
    /// it is on disk first, so another case or Unicode form of a name (which a volume may fold) or a link in it is no way round.
    pub fn aliases(&self, path: &str) -> Vec<String> {
        if self.found.is_empty() {
            return Vec::new();
        }
        let real = on_disk(path);
        self.found.iter().filter(|(_, target)| super::paths::within(&real, target)).map(|(link, target)| format!("{link}{}", &real[target.len()..])).collect()
    }

    fn cut_short(&mut self, vault: &str) {
        if !self.cut.iter().any(|held| held == vault) {
            self.cut.push(vault.to_owned());
        }
    }

    /// Whether the walk was cut short and `path` is in a chosen folder: it may be in a vault the walk left out.
    fn maybe_in_a_vault(&self, path: &str) -> Option<&str> {
        if self.cut.is_empty() {
            return None;
        }
        let real = on_disk(path);
        self.roots.iter().find(|root| super::paths::within(&real, root)).map(String::as_str)
    }

    /// `path` first, then the paths a vault shows it as: each is judged by the vault above it.
    pub fn seen_as(&self, path: &str) -> Vec<String> {
        let mut all = vec![path.to_owned()];
        all.extend(self.aliases(path));
        all
    }

    /// The vaults that hold `path`, by its own path or through a link, without repeats.
    pub fn vaults(&self, path: &str) -> Vec<String> {
        let mut vaults: Vec<String> = Vec::new();
        for seen in self.seen_as(path) {
            if let Some(vault) = in_any_vault(&seen)
                && !vaults.iter().any(|held| held == vault)
            {
                vaults.push(vault.to_owned());
            }
        }
        if let Some(root) = self.maybe_in_a_vault(path)
            && !vaults.iter().any(|held| held == root)
        {
            vaults.push(root.to_owned());
        }
        vaults.sort();
        vaults
    }

    /// The words of every vault that holds `path`, by its own path or through a link.
    pub fn words(&self, path: &str) -> Words {
        let mut words = Words::default();
        for seen in self.seen_as(path) {
            words.add(vault_words(&seen));
        }
        // The settings of a vault that was cut short are read like any other's: it is the part of the walk that is left out, not the words.
        if self.maybe_in_a_vault(path).is_some() {
            for vault in &self.cut {
                words.add(vault_words(&format!("{vault}/n")));
            }
        }
        words
    }
}

/// `path` where it is on disk: its deepest part that exists, with every link in it followed and each name as the disk has it (a volume
/// may fold case and Unicode forms, so `~/Sylo/EXT` and `~/Sylo/Ext` are one folder), then the rest as it was written. The path as it was
/// when the disk cannot say.
fn on_disk(path: &str) -> String {
    let mut at = Path::new(path);
    let mut rest = Vec::new();
    while fs::symlink_metadata(at).is_err() {
        match (at.parent(), at.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name);
                at = parent;
            }
            _ => return path.to_owned(),
        }
    }
    let Ok(mut real) = fs::canonicalize(at) else { return path.to_owned() };
    real.extend(rest.iter().rev());
    real.to_str().map_or_else(|| path.to_owned(), str::to_owned)
}

/// A note found in a vault.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Note {
    /// The canonical path of the note.
    pub path: String,
    /// Its path from the vault's root, with `/` between folders.
    pub rel: String,
    pub size: u64,
    /// When it changed, in seconds since 1970.
    pub changed: u64,
}

/// What a walk found.
#[derive(Debug, Default)]
pub struct Walk {
    pub notes: Vec<Note>,
    /// More was there than the walk looks at: only the first part is here.
    pub cut: bool,
    /// Notes iCloud keeps off this Mac for now (a `.Name.md.icloud` stub, or a file with no content here): not listed, not opened.
    pub waiting: usize,
    /// Folders iCloud keeps off this Mac for now: not entered, since listing one would make the system fetch it.
    pub waiting_folders: usize,
}

/// The flag macOS keeps on a file whose content is in iCloud and not on this Mac (`SF_DATALESS`). Opening such a file makes the system fetch it.
const DATALESS: u32 = 0x4000_0000;

/// Whether file flags (`st_flags`) mark a file with no content on this Mac.
pub const fn dataless_flags(flags: u32) -> bool {
    flags & DATALESS != 0
}

#[cfg(target_os = "macos")]
fn dataless(meta: &fs::Metadata) -> bool {
    use std::os::macos::fs::MetadataExt;
    dataless_flags(meta.st_flags())
}

#[cfg(not(target_os = "macos"))]
fn dataless(_: &fs::Metadata) -> bool {
    false
}

/// The note a stub stands for: iCloud leaves `.Name.md.icloud` where an evicted `Name.md` was.
pub fn stub_of(name: &str) -> Option<&str> {
    name.strip_prefix('.')?.strip_suffix(".icloud").filter(|note| is_note_name(note))
}

/// Whether the note at `path` is one iCloud keeps off this Mac for now: its file has no content here, or it is only a stub beside where
/// it would be. Looking is by `lstat` and a name in the folder, which fetch nothing.
pub fn waiting(path: &str) -> bool {
    match fs::symlink_metadata(path) {
        Ok(meta) => meta.is_file() && dataless(&meta),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let at = Path::new(path);
            at.file_name()
                .and_then(|name| name.to_str())
                .zip(at.parent())
                .is_some_and(|(name, folder)| fs::symlink_metadata(folder.join(format!(".{name}.icloud"))).is_ok_and(|meta| meta.is_file()))
        }
        Err(_) => false,
    }
}

/// A name a walk skips: anything hidden, and `node_modules`, which a vault that holds a program's tree is full of.
fn skipped(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules"
}

/// Whether `name` is a note this module reads and writes: Markdown, not hidden, not a conflict copy a sync tool left.
pub fn is_note_name(name: &str) -> bool {
    !name.starts_with('.') && name.len() > 3 && name.to_ascii_lowercase().ends_with(".md")
}

/// Every note under `root` (a canonical path), in no order. Symbolic links are neither entered nor listed. `keep` says whether a path found
/// below the root may be shown at all (the executor's: not protected, not in a place the host may not read, and in a folder the person
/// lets Sylo see), and a folder it refuses is not entered. `stopped` is asked between folders.
pub fn walk(root: &str, keep: &dyn Fn(&str) -> bool, stopped: &dyn Fn() -> Option<Stop>) -> Result<Walk, Stop> {
    let mut found = Walk::default();
    let mut looked = 0usize;
    let mut folders: Vec<(String, String, usize)> = vec![(String::from(root), String::new(), 0)];
    while let Some((folder, rel, depth)) = folders.pop() {
        if let Some(stop) = stopped() {
            return Err(stop);
        }
        let Ok(entries) = fs::read_dir(&folder) else { continue };
        for entry in entries.flatten() {
            looked += 1;
            if looked > MAX_ENTRIES {
                found.cut = true;
                return Ok(found);
            }
            let Ok(name) = entry.file_name().into_string() else { continue };
            if stub_of(&name).is_some() {
                found.waiting += 1;
                continue;
            }
            if skipped(&name) {
                continue;
            }
            let at = format!("{folder}/{name}");
            if !keep(&at) {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(&at) else { continue };
            let below = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if meta.is_dir() {
                if dataless(&meta) {
                    found.waiting_folders += 1;
                } else if depth < MAX_DEPTH {
                    folders.push((format!("{folder}/{name}"), below, depth + 1));
                } else {
                    found.cut = true;
                }
            } else if meta.is_file() && is_note_name(&name) {
                if dataless(&meta) {
                    found.waiting += 1;
                    continue;
                }
                if found.notes.len() >= MAX_NOTES {
                    found.cut = true;
                    return Ok(found);
                }
                let changed = meta.modified().ok().and_then(|at| at.duration_since(UNIX_EPOCH).ok()).map_or(0, |since| since.as_secs());
                found.notes.push(Note { path: format!("{folder}/{name}"), rel: below, size: meta.len(), changed });
            }
        }
    }
    Ok(found)
}

/// What a note holds, read for a search or a read: its text up to `most` bytes, only when the path is a regular file (not a link) that is
/// still the file that was looked at.
pub fn read_text(path: &str, most: u64) -> Option<String> {
    let looked = fs::symlink_metadata(path).ok()?;
    if !looked.is_file() || dataless(&looked) {
        return None;
    }
    let mut file = File::open(path).ok()?;
    let opened = file.metadata().ok()?;
    if !opened.is_file() || !same_file(&looked, &opened) {
        return None;
    }
    let mut bytes = Vec::new();
    (&mut file).take(most + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > most {
        return None;
    }
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    if bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes.to_vec()).ok()
}

#[cfg(unix)]
fn same_file(a: &fs::Metadata, b: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

// Off Unix nothing here can tell the file opened is the one looked at, so `read_text` reads nothing there: a PC reads a note through its
// own handles, which also keep out what a path check alone lets through (hidden and system files, a junction mid-path, a file kept online).
#[cfg(not(unix))]
fn same_file(_: &fs::Metadata, _: &fs::Metadata) -> bool {
    false
}

/// What a note's text says about itself.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Parsed {
    /// The lines between the opening and closing `---` of the first lines, as written.
    pub frontmatter: Vec<String>,
    /// Where the text after the frontmatter starts.
    pub body: usize,
    /// Tags, without `#`, in the order met, each once: the frontmatter's `tags` and the `#tags` of the text.
    pub tags: Vec<String>,
    /// The notes it links to, `[[Target|alias#heading]]` as `Target`, embeds included, each once.
    pub links: Vec<String>,
}

fn lines_with_ends(text: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut at = 0;
    text.split_inclusive('\n').map(move |line| {
        let start = at;
        at += line.len();
        (start, line)
    })
}

/// Splits frontmatter off a note and finds its tags and links. Frontmatter is read as lines, not as YAML: a note with broken YAML still reads.
pub fn parse(text: &str) -> Parsed {
    let mut parsed = Parsed::default();
    let mut lines = lines_with_ends(text).peekable();
    if lines.peek().is_some_and(|(_, line)| line.trim_end() == "---") {
        lines.next();
        let mut inside = Vec::new();
        let mut closed = None;
        for (start, line) in lines.by_ref() {
            let trimmed = line.trim_end();
            if trimmed == "---" || trimmed == "..." {
                closed = Some(start + line.len());
                break;
            }
            inside.push(String::from(trimmed));
        }
        match closed {
            Some(end) => {
                parsed.body = end;
                frontmatter_tags(&inside, &mut parsed.tags);
                parsed.frontmatter = inside;
            }
            // No closing line: it was a rule at the top, not frontmatter.
            None => parsed.body = 0,
        }
    }
    let body = &text[parsed.body..];
    let mut fenced = false;
    for line in body.lines() {
        if line.trim_start().starts_with("```") || line.trim_start().starts_with("~~~") {
            fenced = !fenced;
            continue;
        }
        if fenced {
            continue;
        }
        let prose = without_code_spans(line);
        inline_tags(&prose, &mut parsed.tags);
        links(&prose, &mut parsed.links);
    }
    parsed
}

fn push_once(into: &mut Vec<String>, item: &str) {
    if !item.is_empty() && !into.iter().any(|have| have.eq_ignore_ascii_case(item)) {
        into.push(String::from(item));
    }
}

// `tags: a, b`, `tags: [a, b]`, `tags: #a`, and the list form (`tags:` then `- a` lines); `tag:` is the same key in older notes.
fn frontmatter_tags(lines: &[String], into: &mut Vec<String>) {
    let mut listing = false;
    for line in lines {
        if listing {
            if let Some(item) = line.trim_start().strip_prefix("- ") {
                push_once(into, tag_word(item));
                continue;
            }
            if line.starts_with(char::is_whitespace) || line.trim().is_empty() {
                continue;
            }
            listing = false;
        }
        let Some((key, value)) = line.split_once(':') else { continue };
        if !matches!(key.trim().to_ascii_lowercase().as_str(), "tags" | "tag") {
            continue;
        }
        let value = value.trim().trim_start_matches('[').trim_end_matches(']');
        if value.is_empty() {
            listing = true;
            continue;
        }
        for item in value.split([',', ' ']) {
            push_once(into, tag_word(item));
        }
    }
}

fn tag_word(item: &str) -> &str {
    item.trim().trim_matches(['"', '\'']).trim_start_matches('#')
}

fn tag_char(c: char) -> bool {
    c.is_alphanumeric() || matches!(c, '_' | '-' | '/')
}

// `#tag` and `#nested/tag`: after the start of a line or a space, with a letter in it (`#1` is a number), never in a heading (`# `, which a
// space follows) or a link's address.
fn inline_tags(line: &str, into: &mut Vec<String>) {
    let mut previous = ' ';
    for (at, c) in line.char_indices() {
        if c == '#' && previous.is_whitespace() {
            let rest = &line[at + 1..];
            let word: String = rest.chars().take_while(|c| tag_char(*c)).collect();
            if word.chars().any(char::is_alphabetic) {
                push_once(into, word.trim_end_matches('/'));
            }
        }
        previous = c;
    }
}

// A line with its `inline code` taken out, so a `#` or `[[` in code is not a tag or a link.
fn without_code_spans(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut in_code = false;
    for c in line.chars() {
        if c == '`' {
            in_code = !in_code;
            out.push(' ');
        } else if in_code {
            out.push(' ');
        } else {
            out.push(c);
        }
    }
    out
}

// `[[Target]]`, `[[Target|alias]]`, `[[Target#Heading]]`, `![[Target]]`: the target, without its heading, block or alias.
fn links(line: &str, into: &mut Vec<String>) {
    let mut rest = line;
    while let Some(open) = rest.find("[[") {
        let after = &rest[open + 2..];
        let Some(close) = after.find("]]") else { break };
        let inner = &after[..close];
        let target = inner.split(['|', '#', '^']).next().unwrap_or_default().trim();
        if !target.is_empty() && !inner.contains("[[") {
            push_once(into, target);
        }
        rest = &after[close + 2..];
    }
}

/// Whether a note with `tags` has the tag `wanted` (without `#`), by name ignoring case; `a` also finds a note tagged `a/b`.
pub fn has_tag(tags: &[String], wanted: &str) -> bool {
    let wanted = wanted.trim_start_matches('#').to_lowercase();
    !wanted.is_empty()
        && tags.iter().any(|tag| {
            let tag = tag.to_lowercase();
            tag == wanted || tag.strip_prefix(&wanted).is_some_and(|rest| rest.starts_with('/'))
        })
}

/// What a search asks: words that all have to be in a note's name or text, and tags (written `#tag`) that all have to be on it.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Query {
    pub words: Vec<String>,
    pub tags: Vec<String>,
}

impl Query {
    /// Reads a line the way Obsidian's own search does for tags: a word that starts with `#` is a tag, any other is a word.
    pub fn of(line: &str) -> Self {
        let mut query = Self::default();
        for word in line.split_whitespace() {
            match word.strip_prefix('#') {
                Some(tag) if !tag.is_empty() => query.tags.push(String::from(tag)),
                _ => query.words.push(word.to_lowercase()),
            }
        }
        query
    }

    pub fn is_empty(&self) -> bool {
        self.words.is_empty() && self.tags.is_empty()
    }
}

/// One note a search found.
#[derive(Debug, PartialEq, Eq)]
pub struct Hit {
    pub note: Note,
    /// What the note calls itself: its first heading, or its file name.
    pub title: String,
    pub snippet: Option<String>,
    score: u64,
}

/// What a search found.
#[derive(Debug, Default)]
pub struct Found {
    pub hits: Vec<Hit>,
    /// How many notes matched, past the hits listed.
    pub more: usize,
    /// The walk or the reading was cut short: some notes were not looked at.
    pub cut: bool,
    /// Notes iCloud keeps off this Mac for now, which were not searched.
    pub waiting: usize,
    /// Folders iCloud keeps off this Mac for now, which were not entered.
    pub waiting_folders: usize,
}

/// Searches the notes under `root` for the words of `query` (all of them, in the file name or the text, ignoring case) and its tags. Name matches come first, then more matches, then the newest.
pub fn search(root: &str, keep: &dyn Fn(&str) -> bool, query: &Query, limit: usize, stopped: &dyn Fn() -> Option<Stop>) -> Result<Found, Stop> {
    search_in(walk(root, keep, stopped)?, &|path| read_text(path, MAX_SEARCH_NOTE), query, limit, stopped)
}

/// As `search`, over what a walk found, with `read` giving a note's text by its path (at most `MAX_SEARCH_NOTE` bytes, `None` when it cannot be
/// read). The hits listed are read again for their titles, so no note's text is held past its own turn in the ranking.
pub fn search_in(walked: Walk, read: &dyn Fn(&str) -> Option<String>, query: &Query, limit: usize, stopped: &dyn Fn() -> Option<Stop>) -> Result<Found, Stop> {
    let words = &query.words;
    let mut found = Found { cut: walked.cut, waiting: walked.waiting, waiting_folders: walked.waiting_folders, ..Found::default() };
    let mut read_total = 0u64;
    let mut hits: Vec<Hit> = Vec::new();
    for note in walked.notes {
        if let Some(stop) = stopped() {
            return Err(stop);
        }
        let name = note.rel.to_lowercase();
        let named = !words.is_empty() && words.iter().all(|word| name.contains(word.as_str()));
        let needs_text = !words.is_empty() && !named || !query.tags.is_empty();
        let mut text = None;
        if needs_text || !words.is_empty() {
            if note.size > MAX_SEARCH_NOTE || read_total + note.size > MAX_SEARCH_TOTAL {
                found.cut |= note.size > MAX_SEARCH_NOTE || read_total + note.size > MAX_SEARCH_TOTAL;
                if !named {
                    continue;
                }
            } else {
                read_total += note.size;
                text = read(&note.path);
            }
        }
        if !query.tags.is_empty() {
            let Some(body) = text.as_deref() else { continue };
            let tags = parse(body).tags;
            if !query.tags.iter().all(|wanted| has_tag(&tags, wanted)) {
                continue;
            }
        }
        let mut score = 0u64;
        let mut snippet = None;
        if !words.is_empty() {
            let lower = text.as_deref().map(str::to_lowercase);
            let in_text = lower.as_deref().is_some_and(|lower| words.iter().all(|word| lower.contains(word.as_str())));
            if !named && !in_text {
                continue;
            }
            if named {
                score += 1_000;
            }
            if let (Some(body), Some(lower), true) = (text.as_deref(), lower.as_deref(), in_text) {
                score += words.iter().map(|word| lower.matches(word.as_str()).count().min(50) as u64).sum::<u64>();
                snippet = snippet_of(body, words);
            }
        }
        hits.push(Hit { note, title: String::new(), snippet, score });
    }
    hits.sort_by(|a, b| b.score.cmp(&a.score).then(b.note.changed.cmp(&a.note.changed)).then(a.note.rel.cmp(&b.note.rel)));
    found.more = hits.len().saturating_sub(limit);
    hits.truncate(limit);
    for hit in &mut hits {
        let text = read(&hit.note.path).unwrap_or_default();
        hit.title = title_of(&hit.note.rel, &text);
    }
    found.hits = hits;
    Ok(found)
}

// The first line of the text, past the frontmatter, that holds one of the words, trimmed to a short stretch around it.
fn snippet_of(text: &str, words: &[String]) -> Option<String> {
    let body = &text[parse_body_start(text)..];
    for line in body.lines() {
        let lower = line.to_lowercase();
        if let Some(at) = words.iter().filter_map(|word| lower.find(word.as_str())).min() {
            // `to_lowercase` can change a line's length, so cut by characters of the line itself and not by the lowercase byte offset.
            let before = lower[..at].chars().count();
            let start = before.saturating_sub(40);
            let cut: String = line.trim().chars().skip(start.saturating_sub(line.len() - line.trim_start().len())).take(SNIPPET).collect();
            let cut = cut.trim();
            if !cut.is_empty() {
                return Some(String::from(cut));
            }
        }
    }
    None
}

fn parse_body_start(text: &str) -> usize {
    parse(text).body
}

/// The note's first heading, or else its file name without `.md`: what a person calls it.
pub fn title_of(rel: &str, text: &str) -> String {
    let body = &text[parse_body_start(text)..];
    if let Some(heading) = body.lines().find_map(|line| line.strip_prefix("# ")) {
        let heading = heading.trim();
        if !heading.is_empty() {
            return String::from(heading);
        }
    }
    let name = rel.rsplit('/').next().unwrap_or(rel);
    String::from(&name[..name.len().saturating_sub(3)])
}

// The parts a PC shares, over bytes and texts given: these run on every system.
#[cfg(test)]
mod portable_tests {
    use std::cell::{Cell, RefCell};
    use std::collections::BTreeMap;

    use super::{Found, MAX_SEARCH_NOTE, MAX_SEARCH_TOTAL, Note, Query, Walk, Words, search_in, words_of_settings};
    use crate::hands::queue::Stop;

    fn never() -> Option<Stop> {
        None
    }

    fn words(list: &[&str]) -> Words {
        Words { list: list.iter().map(|word| String::from(*word)).collect(), unknown: false }
    }

    #[test]
    fn the_settings_words_are_read_past_a_byte_order_mark() {
        assert_eq!(words_of_settings(b"\xEF\xBB\xBF{\"dataviewJsKeyword\":\"RunJS\"}"), words(&["runjs"]));
        assert_eq!(words_of_settings(b"{\"dataviewJsKeyword\":\"RunJS\"}"), words(&["runjs"]));
        assert_eq!(words_of_settings(b"\xEF\xBB\xBF\xEF\xBB\xBF{\"dataviewJsKeyword\":\"RunJS\"}"), Words::default(), "one mark, not two");
    }

    #[test]
    fn settings_that_are_not_utf8_or_not_a_json_object_add_nothing() {
        for bytes in [
            &b"{\"dataviewJsKeyword\":\"run\xFFjs\"}"[..],
            b"\xFF\xFE{\0\"\0}\0",
            b"not json",
            b"{\"dataviewJsKeyword\":\"runjs\",}",
            b"[{\"dataviewJsKeyword\":\"runjs\"}]",
            b"\"runjs\"",
            b"",
        ] {
            assert_eq!(words_of_settings(bytes), Words::default(), "{}", String::from_utf8_lossy(bytes));
        }
    }

    #[test]
    fn the_settings_words_are_trimmed_lowercased_and_kept_only_when_not_empty() {
        assert_eq!(words_of_settings(b"{\"inlineJsQueryPrefix\":\"  JS: \",\"dataviewJsKeyword\":\"\\t\"}"), words(&["js:"]));
        assert_eq!(words_of_settings(b"{\"inlineJsQueryPrefix\":\"\",\"dataviewJsKeyword\":\" RunJS\"}"), words(&["runjs"]));
        assert_eq!(words_of_settings(b"{\"inlineJsQueryPrefix\":\" \",\"dataviewJsKeyword\":\"\"}"), Words::default());
        // A key in another case, or a value that is no string, is no word of Dataview's.
        assert_eq!(words_of_settings(b"{\"DataviewJsKeyword\":\"runjs\",\"inlineJsQueryPrefix\":5}"), Words::default());
    }

    #[test]
    fn both_settings_words_are_kept_and_no_other_key() {
        let both = b"{\"inlineQueryPrefix\":\"q:\",\"dataviewJsKeyword\":\"RunJS\",\"inlineJsQueryPrefix\":\"$JS\",\"enableDataviewJs\":true}";
        assert_eq!(words_of_settings(both), words(&["$js", "runjs"]), "the prefix, then the keyword, whatever their order in the file");
    }

    // The notes a walk found, and the text `read` gives for each by its path.
    #[derive(Default)]
    struct Vault {
        walk: Walk,
        texts: BTreeMap<String, String>,
    }

    impl Vault {
        fn with(self, rel: &str, text: &str, changed: u64) -> Self {
            let size = text.len() as u64;
            self.sized(rel, text, size, changed)
        }

        // A note whose size the walk gave as `size`, whatever its text here.
        fn sized(mut self, rel: &str, text: &str, size: u64, changed: u64) -> Self {
            self.texts.insert(path(rel), String::from(text));
            self.unread(rel, size, changed)
        }

        // A note the walk found and `read` gives nothing for.
        fn unread(mut self, rel: &str, size: u64, changed: u64) -> Self {
            self.walk.notes.push(Note { path: path(rel), rel: String::from(rel), size, changed });
            self
        }

        fn search(self, line: &str, limit: usize) -> (Found, Vec<String>) {
            let Self { walk, texts } = self;
            let reads = RefCell::new(Vec::new());
            let read = |at: &str| {
                reads.borrow_mut().push(String::from(at.strip_prefix(&path("")).unwrap_or(at)));
                texts.get(at).cloned()
            };
            let found = search_in(walk, &read, &Query::of(line), limit, &never).expect("a search");
            (found, reads.into_inner())
        }
    }

    fn path(rel: &str) -> String {
        format!("/Users/ana/Notes/{rel}")
    }

    fn rels(found: &Found) -> Vec<&str> {
        found.hits.iter().map(|hit| hit.note.rel.as_str()).collect()
    }

    #[test]
    fn a_search_ranks_names_first_then_more_matches_then_the_newest() {
        let (found, _) = Vault::default()
            .with("Daily/Monday.md", "Fixed the shed door.", 2)
            .with("Garden.md", "shed, shed, shed and a shed", 3)
            .with("Shed plans.md", "Nothing about it in here.", 1)
            .with("Daily/Wednesday.md", "The shed again.", 5)
            .with("Daily/Tuesday.md", "Watered the tomatoes.", 4)
            .search("SHED", 10);
        assert_eq!(rels(&found), ["Shed plans.md", "Garden.md", "Daily/Wednesday.md", "Daily/Monday.md"]);
        assert_eq!(found.hits[0].snippet, None, "a name match with no word in its text has no snippet");
        assert_eq!(found.hits[2].snippet.as_deref(), Some("The shed again."));
        assert!(!found.cut && found.more == 0);
        let (every, _) = Vault::default().with("Shed plans.md", "plans", 1).with("Shed.md", "plans", 2).search("shed plans", 10);
        assert_eq!(rels(&every), ["Shed plans.md"], "every word in the name, or every word in the text, never some in each");
    }

    #[test]
    fn a_search_by_tag_finds_nested_tags_from_the_frontmatter_and_the_text() {
        let vault = || {
            Vault::default()
                .with("Roadmap.md", "---\ntags:\n  - project\n---\n# Roadmap\nShip it. #planning/q4\n", 1)
                .with("Plain.md", "#planningish and #plan\n", 2)
                .with("Code.md", "```\n#planning\n```\n`#planning`\n", 3)
        };
        let tagged = |line: &str| {
            let (found, _) = vault().search(line, 10);
            rels(&found).into_iter().map(String::from).collect::<Vec<_>>()
        };
        assert_eq!(tagged("#planning"), ["Roadmap.md"], "a parent finds its nested tag, and a tag in code is none");
        assert_eq!(tagged("#Planning/Q4"), ["Roadmap.md"]);
        assert_eq!(tagged("#plan"), ["Plain.md"], "a tag is matched whole, not by its start");
        assert_eq!(tagged("#project"), ["Roadmap.md"], "a frontmatter list");
        assert_eq!(tagged("#project ship"), ["Roadmap.md"]);
        assert!(tagged("#project tomatoes").is_empty(), "every word and every tag");
    }

    #[test]
    fn a_note_past_the_cap_is_not_read_and_the_search_is_cut() {
        let (found, reads) = Vault::default()
            .sized("Big.md", "tomatoes", MAX_SEARCH_NOTE + 1, 1)
            .sized("Edge.md", "tomatoes", MAX_SEARCH_NOTE, 2)
            .sized("Tomatoes.md", "tomatoes", MAX_SEARCH_NOTE + 1, 3)
            .search("tomatoes", 10);
        assert_eq!(rels(&found), ["Tomatoes.md", "Edge.md"], "a name match past the cap is still listed, by its name alone");
        assert_eq!(found.hits[0].snippet, None);
        assert!(found.cut);
        assert_eq!(reads, ["Edge.md", "Tomatoes.md", "Edge.md"], "nothing past the cap is read for a match, and the hits only for their titles");
        let (whole, _) = Vault::default().sized("Edge.md", "tomatoes", MAX_SEARCH_NOTE, 2).search("tomatoes", 10);
        assert!(!whole.cut && rels(&whole) == ["Edge.md"], "a note of the cap exactly is read whole");
    }

    #[test]
    fn a_search_reads_no_more_than_its_total() {
        let full = MAX_SEARCH_TOTAL / MAX_SEARCH_NOTE;
        let vault = || (0..full).fold(Vault::default(), |vault, index| vault.sized(&format!("n{index:03}.md"), "seeds", MAX_SEARCH_NOTE, 1));
        let (found, reads) = vault().search("seeds", 10);
        assert!(!found.cut, "the total exactly is read");
        assert_eq!((found.hits.len() + found.more, reads.len() as u64), (full as usize, full + 10));
        let (found, reads) = vault().sized("Last.md", "seeds", 1, 2).search("seeds", 10);
        assert!(found.cut, "one byte past the total is not read");
        assert!(!reads.contains(&String::from("Last.md")) && found.hits.len() + found.more == full as usize);
    }

    #[test]
    fn a_note_that_reads_as_nothing_matches_only_by_its_name() {
        let (found, reads) = Vault::default().unread("Gone.md", 10, 3).unread("Seeds gone.md", 10, 2).with("Kept.md", "Seeds #garden", 1).search("seeds", 10);
        assert_eq!(rels(&found), ["Seeds gone.md", "Kept.md"]);
        assert_eq!((found.hits[0].title.as_str(), found.hits[0].snippet.as_deref()), ("Seeds gone", None), "its title is its name");
        assert!(reads.contains(&String::from("Gone.md")) && !found.cut);
        let (tagged, _) = Vault::default().unread("Garden.md", 10, 2).with("Kept.md", "Seeds #garden", 1).search("#garden", 10);
        assert_eq!(rels(&tagged), ["Kept.md"], "a tag needs the text");
    }

    #[test]
    fn a_search_carries_the_walks_counts() {
        let walk = Walk { notes: Vec::new(), cut: true, waiting: 2, waiting_folders: 1 };
        let found = search_in(walk, &|_| None, &Query::of("seeds"), 10, &never).expect("a search");
        assert!(found.hits.is_empty() && found.cut && found.waiting == 2 && found.waiting_folders == 1);
    }

    #[test]
    fn a_search_stops_between_notes_and_reads_nothing_after() {
        let notes = || Vault::default().with("A.md", "seeds", 3).with("B.md", "seeds", 2).with("C.md", "seeds", 1);
        let Vault { walk, texts } = notes();
        let (asked, reads) = (Cell::new(0), Cell::new(0));
        let stopped = || {
            asked.set(asked.get() + 1);
            (asked.get() > 2).then_some(Stop::Paused)
        };
        let read = |at: &str| {
            reads.set(reads.get() + 1);
            texts.get(at).cloned()
        };
        assert!(matches!(search_in(walk, &read, &Query::of("seeds"), 10, &stopped), Err(Stop::Paused)));
        assert_eq!((asked.get(), reads.get()), (3, 2), "asked before each note, and the third is never read");
        let Vault { walk, texts } = notes();
        let read = |at: &str| texts.get(at).cloned();
        assert!(matches!(search_in(walk, &read, &Query::of("seeds"), 10, &|| Some(Stop::Cancelled)), Err(Stop::Cancelled)));
    }

    #[test]
    fn the_hits_listed_are_read_again_for_their_titles() {
        let walk = Vault::default().unread("A.md", 20, 4).unread("B.md", 20, 3).unread("C.md", 20, 2).unread("D.md", 20, 1).walk;
        let reads = RefCell::new(Vec::<String>::new());
        let read = |at: &str| {
            let mut reads = reads.borrow_mut();
            reads.push(String::from(at));
            let take = reads.iter().filter(|read| *read == at).count();
            // `C.md` is gone by the time its title is read.
            (take == 1 || !at.ends_with("/C.md")).then(|| format!("# Take {take}\nseeds\n"))
        };
        let found = search_in(walk, &read, &Query::of("seeds"), 3, &never).expect("a search");
        let titles: Vec<&str> = found.hits.iter().map(|hit| hit.title.as_str()).collect();
        assert_eq!((titles, found.more), (vec!["Take 2", "Take 2", "C"], 1), "the title is from the second read, or the name when that reads nothing");
        assert_eq!(found.hits[0].snippet.as_deref(), Some("seeds"), "the snippet is from the first");
        let read = reads.into_inner().into_iter().map(|at| at.replace(&path(""), "")).collect::<Vec<_>>();
        assert_eq!(read, ["A.md", "B.md", "C.md", "D.md", "A.md", "B.md", "C.md"], "a hit not listed is not read again");
    }

    // Off Unix `read_text` cannot tell the file it opened from the one it looked at, so it reads nothing: a PC reads through its own handles.
    #[cfg(windows)]
    #[test]
    fn a_pc_reads_no_note_through_the_standard_library() {
        use super::read_text;
        use crate::hands::testing::TempDir;
        let dir = TempDir::new("obs-pc-read");
        let note = dir.path().join("Seeds.md");
        std::fs::write(&note, "# Seeds\nWater them.\n").expect("a note");
        let note = note.to_str().expect("a Unicode path");
        assert_eq!(std::fs::read_to_string(note).expect("the note"), "# Seeds\nWater them.\n", "the note is there to read");
        assert_eq!(read_text(note, MAX_SEARCH_NOTE), None);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::symlink;

    use super::{
        Query, Words, dataless_flags, file_holds_code, folder_holds_code, has_tag, in_any_vault, is_note_name, is_vault, other_file_holds_code, parse,
        read_text, runs_code, runs_code_with, search, stub_of, title_of, triggers, waiting, walk,
    };
    use crate::hands::queue::Stop;
    use crate::hands::testing::TempDir;

    fn never() -> Option<Stop> {
        None
    }

    fn all(_: &str) -> bool {
        true
    }

    fn put(dir: &TempDir, rel: &str, text: &str) {
        let path = dir.path().join(rel);
        std::fs::create_dir_all(path.parent().expect("a parent")).expect("a folder");
        std::fs::write(path, text).expect("a file");
    }

    // Where iCloud leaves a note it has evicted: `.Name.md.icloud` in the note's folder.
    fn put_stub(root: &str, rel: &str) {
        let (folder, name) = rel.rsplit_once('/').unwrap_or(("", rel));
        let at = if folder.is_empty() { root.to_owned() } else { format!("{root}/{folder}") };
        std::fs::create_dir_all(&at).expect("a folder");
        std::fs::write(format!("{at}/.{name}.icloud"), "<?xml version=\"1.0\"?><plist/>").expect("a stub");
    }

    // A small vault with the things a real one holds: nested folders, an attachment, config, a trash, and links out and in a loop.
    fn vault(name: &str) -> (TempDir, String) {
        let dir = TempDir::new(name);
        put(&dir, "vault/.obsidian/app.json", "{\"apiKey\":\"FAKE-KEY-0000\"}");
        put(&dir, "vault/.obsidian/plugins/rest/data.json", "{\"apiKey\":\"FAKE-KEY-0000\"}");
        put(&dir, "vault/.trash/Gone.md", "# Gone\nTRASH-MARKER\n");
        put(&dir, "vault/Home.md", "---\ntags: [index, home]\nstatus: active\n---\n# Home\nSee [[Projects/Roadmap|the plan]] and ![[diagram.png]]. #welcome\n");
        put(
            &dir,
            "vault/Projects/Roadmap.md",
            "---\ntags:\n  - project\n  - sylo\n---\n# Sylo roadmap\nShip the vault connector. #planning/q4\n```\n#not-a-tag [[not-a-link]]\n```\n",
        );
        put(&dir, "vault/Daily/2026-10-27.md", "Slept badly. Called Carla about the shed. #daily #diy\n");
        put(&dir, "vault/Daily/notes.txt", "not markdown shed\n");
        put(&dir, "vault/node_modules/pkg/README.md", "# pkg\nshed\n");
        put(&dir, "vault/_attachments/diagram.png", "png");
        put(&dir, "outside/secret.md", "OUTSIDE-SECRET shed\n");
        let root = format!("{}/vault", dir.canonical());
        symlink(format!("{}/outside/secret.md", dir.canonical()), format!("{root}/Link out.md")).expect("a link to a file outside");
        symlink(format!("{}/outside", dir.canonical()), format!("{root}/Folder out")).expect("a link to a folder outside");
        symlink(".", format!("{root}/loop")).expect("a loop");
        (dir, root)
    }

    fn rels(root: &str) -> Vec<String> {
        let mut rels: Vec<String> = walk(root, &all, &never).expect("a walk").notes.into_iter().map(|note| note.rel).collect();
        rels.sort();
        rels
    }

    #[test]
    fn a_vault_is_a_folder_with_an_obsidian_folder() {
        let (dir, root) = vault("obs-is-vault");
        assert!(is_vault(&root));
        assert!(!is_vault(&format!("{}/outside", dir.canonical())));
    }

    #[test]
    fn the_walk_lists_markdown_and_never_config_trash_links_or_node_modules() {
        let (_dir, root) = vault("obs-walk");
        assert_eq!(rels(&root), ["Daily/2026-10-27.md", "Home.md", "Projects/Roadmap.md"]);
    }

    #[test]
    fn a_search_never_finds_what_is_outside_the_vault_or_in_its_config() {
        let (_dir, root) = vault("obs-escape");
        for query in ["OUTSIDE-SECRET", "FAKE-KEY", "TRASH-MARKER"] {
            let found = search(&root, &all, &Query::of(query), 10, &never).expect("a search");
            assert!(found.hits.is_empty(), "{query} must not be found");
        }
        // The link that points out is not read directly either.
        assert_eq!(read_text(&format!("{root}/Link out.md"), 1000), None);
    }

    #[test]
    fn a_search_by_words_finds_names_first_then_text() {
        let (_dir, root) = vault("obs-words");
        let found = search(&root, &all, &Query::of("shed"), 10, &never).expect("a search");
        assert_eq!(found.hits.len(), 1, "only the daily note holds the word, not node_modules, the .txt or the link");
        assert_eq!(found.hits[0].note.rel, "Daily/2026-10-27.md");
        assert!(found.hits[0].snippet.as_deref().is_some_and(|snippet| snippet.contains("shed")));
        let named = search(&root, &all, &Query::of("roadmap"), 10, &never).expect("a search");
        assert_eq!(named.hits[0].note.rel, "Projects/Roadmap.md");
        let both = search(&root, &all, &Query::of("vault connector"), 10, &never).expect("a search");
        assert_eq!(both.hits.len(), 1, "every word has to be in the note");
    }

    #[test]
    fn a_search_by_tag_reads_frontmatter_lists_and_inline_tags() {
        let (_dir, root) = vault("obs-tags");
        let tagged = |tag: &str| -> Vec<String> {
            let mut rels: Vec<String> = search(&root, &all, &Query::of(&format!("#{}", tag.trim_start_matches('#'))), 10, &never)
                .expect("a search")
                .hits
                .into_iter()
                .map(|hit| hit.note.rel)
                .collect();
            rels.sort();
            rels
        };
        assert_eq!(tagged("index"), ["Home.md"], "a frontmatter array");
        assert_eq!(tagged("#project"), ["Projects/Roadmap.md"], "a frontmatter list, and a leading #");
        assert_eq!(tagged("planning"), ["Projects/Roadmap.md"], "a parent finds a nested tag");
        assert_eq!(tagged("DIY"), ["Daily/2026-10-27.md"], "an inline tag, ignoring case");
        assert!(tagged("not-a-tag").is_empty(), "a tag in a code block is no tag");
    }

    #[test]
    fn a_note_reads_with_its_frontmatter_tags_and_outgoing_links() {
        let parsed = parse(
            "---\ntags: [index, home]\nstatus: active\n---\n# Home\nSee [[Projects/Roadmap|the plan]], ![[diagram.png]] and [[Home#Top]]. #welcome and `#code` and [[a]] [[a]]\n",
        );
        assert_eq!(parsed.frontmatter, ["tags: [index, home]", "status: active"]);
        assert_eq!(parsed.tags, ["index", "home", "welcome"]);
        assert_eq!(parsed.links, ["Projects/Roadmap", "diagram.png", "Home", "a"]);
        assert_eq!(title_of("Home.md", "---\na: b\n---\n# The home\n"), "The home");
        assert_eq!(title_of("Daily/2026-10-27.md", "no heading"), "2026-10-27");
        // A rule at the top with no closing line is not frontmatter.
        assert_eq!(parse("---\nnot closed\n").frontmatter, Vec::<String>::new());
    }

    #[test]
    fn broken_frontmatter_and_odd_text_still_parse() {
        assert_eq!(parse("---\ntags: [unclosed\nfoo: : :\n---\nbody #x").tags, ["unclosed", "x"]);
        assert!(has_tag(&["Project/Sylo".into()], "project"));
        assert!(has_tag(&["Project/Sylo".into()], "#PROJECT/sylo"));
        assert!(!has_tag(&["projects".into()], "project"));
        assert!(!has_tag(&["a".into()], ""));
        assert!(parse("# Heading\n#1 and # spaced and a#b").tags.is_empty());
    }

    #[test]
    fn only_plain_markdown_names_are_notes() {
        assert!(is_note_name("Résumé & Café ☕.md"));
        assert!(is_note_name("Upper.MD"));
        assert!(!is_note_name(".hidden.md"));
        assert!(!is_note_name("a.md.txt"));
        assert!(!is_note_name("notes.canvas"));
        assert!(!is_note_name(".md"));
    }

    #[test]
    fn several_vaults_are_searched_apart() {
        let (dir, root) = vault("obs-multi");
        put(&dir, "second/.obsidian/app.json", "{}");
        put(&dir, "second/Work.md", "Shed budget #diy\n");
        let second = format!("{}/second", dir.canonical());
        assert!(is_vault(&second));
        let in_second = search(&second, &all, &Query::of("shed"), 10, &never).expect("a search");
        assert_eq!(in_second.hits.iter().map(|hit| hit.note.rel.as_str()).collect::<Vec<_>>(), ["Work.md"]);
        let in_first = search(&root, &all, &Query::of("shed"), 10, &never).expect("a search");
        assert_eq!(in_first.hits.iter().map(|hit| hit.note.rel.as_str()).collect::<Vec<_>>(), ["Daily/2026-10-27.md"]);
    }

    #[test]
    fn a_walk_is_cut_not_crawled_and_can_be_stopped() {
        let (dir, root) = vault("obs-stop");
        assert!(matches!(walk(&root, &all, &|| Some(Stop::Cancelled)), Err(Stop::Cancelled)));
        for index in 0..30 {
            put(&dir, &format!("vault/many/n{index}.md"), "x\n");
        }
        assert!(!walk(&root, &all, &never).expect("a walk").cut);
        assert_eq!(rels(&root).len(), 33);
    }

    #[test]
    fn an_icloud_stub_is_counted_not_listed_not_searched_and_never_opened() {
        let (_dir, root) = vault("obs-icloud-stub");
        let before = rels(&root);
        put_stub(&root, "Evicted.md");
        put_stub(&root, "Daily/Also evicted.MD");
        // Stubs of what is no note, and a hidden note's, are not notes waiting.
        put_stub(&root, "picture.png");
        let walked = walk(&root, &all, &never).expect("a walk");
        assert_eq!(walked.waiting, 2);
        assert_eq!(rels(&root), before, "a stub is no note, and its content is not there to list");
        let query = Query::of("evicted");
        let found = search(&root, &all, &query, 10, &never).expect("a search");
        assert!(found.hits.is_empty(), "{:?}", found.hits);
        assert_eq!(found.waiting, 2);
        // The note itself is not there to read; the stub beside it says why, and the stub is never read as a note.
        let evicted = format!("{root}/Evicted.md");
        assert!(waiting(&evicted) && waiting(&format!("{root}/Daily/Also evicted.MD")));
        assert!(!waiting(&format!("{root}/Home.md")) && !waiting(&format!("{root}/Nowhere.md")));
        assert_eq!(read_text(&evicted, 1000), None);
    }

    #[test]
    fn a_stub_is_only_the_name_icloud_gives_an_evicted_note() {
        assert_eq!(stub_of(".Evicted.md.icloud"), Some("Evicted.md"));
        assert_eq!(stub_of(".A note.MD.icloud"), Some("A note.MD"));
        for name in [".Evicted.pdf.icloud", "Evicted.md.icloud", ".Evicted.md", ".icloud", "..md.icloud", ".md.icloud", ".Evicted.md.icloud.bak"] {
            assert_eq!(stub_of(name), None, "{name}");
        }
    }

    #[test]
    fn a_file_with_no_content_here_is_told_by_the_flag_macos_sets() {
        assert!(dataless_flags(0x4000_0000) && dataless_flags(0x4000_0020));
        assert!(!dataless_flags(0) && !dataless_flags(0x20) && !dataless_flags(0x8000_0000));
        // A file on this disk is whole.
        let (_dir, root) = vault("obs-whole");
        assert!(!waiting(&format!("{root}/Home.md")));
    }

    #[test]
    fn text_a_plugin_would_run_is_told_from_plain_markdown() {
        for code in [
            "<% tp.date.now() %>",
            "a <%* x %> b",
            "```dataviewjs\ndv.x()\n```",
            "  ````DataviewJS",
            "~~~dataviewjs",
            ">```js-engine",
            "1. ```dataviewjs",
            "`$= 1+1`",
            "`= this.file.name`",
            "x ``  = y`` z",
            "a ` $=1`",
            // The review's probes: the inline form in a tilde fence, in a fence with an info string, in an indented block, in raw HTML, with
            // the dollar written as an entity, and the block's name written as one.
            "~~~\n$= dv.pages().length\n~~~",
            "```js\n$= dv.pages().length\n```",
            "    $= dv.pages().length",
            "Size: <code>$= dv.pages().length</code>",
            "Size: <code>&#36;= dv.pages().length</code>",
            "```&#100;ataviewjs\n1\n```",
            "<PRE>x</PRE>",
            "x &#x24;&#x3D; y",
            "x &dollar;&equals; y",
            "&lt;&percnt; tp.x &percnt;>",
            "&amp;#36;= 1",
            "&#36= 1",
            "```\ndataviewjs\n```",
            "a js-engine block",
            // Datacore runs the JavaScript of its fences on render, with no setting to turn on: all four languages, and any other it adds.
            "```datacorejs\nreturn dc.markdown('x');\n```",
            "```datacorejsx\nreturn <p>x</p>;\n```",
            "```datacorets\nx\n```",
            "~~~DataCoreTSX\nx\n~~~",
            "```&#100;atacorejs\nx\n```",
            // JSON escapes, as a canvas card holds them
            "\\u0024= 1",
            "\\u0060\\u0060\\u0060\\u0064ataviewjs",
            "\\ud83d\\ude00 \\u003c% x %>",
            "\\\\u0024= 1",
        ] {
            assert!(runs_code(code), "{code}");
        }
        for plain in [
            "",
            "Ship it. 50% done, a < b, 1 <3 2",
            "`npm test` and ```js\nlet a = 1 + 1;\n```",
            "```dataview\nTABLE file.name\n```",
            "a=b and c = d, $5",
            "#tag ## heading\n- [ ] todo",
            "It cost $5, then $10 and 3 &amp; 4 &copy; &#169; &#x1F600;.",
            "Inline math $x$ and $$\\int_0^1 x^2 dx$$, or $a^2 + b^2 = c^2$.",
            "```python\nprint('hi')\n```\n~~~sh\nls -l\n~~~",
            "    indented code\n    more",
            "Use <b>bold</b>, <br> and a [[link]].",
        ] {
            assert!(!runs_code(plain), "{plain}");
        }
    }

    #[test]
    fn a_canvas_is_read_as_json_and_a_vaults_own_dataview_words_are_added() {
        use super::note_runs_code;
        let canvas = |card: &str| format!("{{\"nodes\":[{{\"id\":\"a\",\"type\":\"text\",\"text\":\"{card}\"}}],\"edges\":[]}}");
        for card in ["\\u0060\\u0060\\u0060dataviewjs\\nx\\n\\u0060\\u0060\\u0060", "`\\u0024= 1`", "\\u003cpre>x", "a \\\\u0024= 1", "\\ud835\\udc00 <% x %>"]
        {
            assert!(note_runs_code("Board.canvas", &canvas(card), &Words::default()), "{card}");
        }
        assert!(note_runs_code("Board.canvas", "{\"nodes\": [", &Words::default()), "a canvas that is no JSON is held");
        assert!(note_runs_code("B.CANVAS", "not json", &Words::default()));
        assert!(!note_runs_code("Board.canvas", &canvas("Buy seeds \\n- [ ] water"), &Words::default()));
        assert!(!note_runs_code("Notes.md", "{ not json, but plain", &Words::default()), "only a canvas has to be JSON");
        // A vault's own words.
        let (dir, root) = vault("obs-triggers");
        assert_eq!(triggers(&root), Words::default());
        put(
            &dir,
            "vault/.obsidian/plugins/dataview/data.json",
            "{\"inlineJsQueryPrefix\":\"JS:\",\"dataviewJsKeyword\":\"runjs\",\"inlineQueryPrefix\":\"q:\"}",
        );
        let words = triggers(&root);
        assert_eq!(words.list, ["js:", "runjs"]);
        assert!(runs_code_with("```runjs\nx\n```", &words) && runs_code_with("`js: 1`", &words));
        assert!(!runs_code("```runjs\nx\n```"), "the default words alone do not hold it");
        put(&dir, "vault/.obsidian/plugins/dataview/data.json", "not json");
        assert_eq!(triggers(&root), Words::default(), "not JSON as the guard reads it adds nothing (left open)");
        put(&dir, "vault/.obsidian/plugins/dataview/data.json", &format!("{{\"dataviewJsKeyword\":\"{}\"}}", "x".repeat(70_000)));
        assert!(triggers(&root).unknown, "past the cap it is not read, and its words are not known");
    }

    #[test]
    fn a_file_or_folder_is_read_the_same_way_for_what_a_plugin_would_run() {
        use std::fs;
        let dir = TempDir::new("obs-holds-code");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        let put = |rel: &str, text: &str| {
            put(&dir, rel, text);
            path(rel)
        };
        assert!(file_holds_code(&put("code.md", "<% x %>"), &Words::default()));
        assert!(!file_holds_code(&put("plain.md", "# Plain\n"), &Words::default()));
        assert!(file_holds_code(&path("missing.md"), &Words::default()), "a file that cannot be read is held");
        fs::write(path("binary.md"), [0u8, 159, 146, 150]).expect("a file");
        assert!(file_holds_code(&path("binary.md"), &Words::default()), "bytes that are no text are held under a note's name");
        assert!(!other_file_holds_code(&path("binary.md"), &Words::default()), "but are no text to a plugin under another name");
        assert!(other_file_holds_code(&put("script.txt", "$= 1"), &Words::default()));
        assert!(!other_file_holds_code(&put("list.txt", "eggs"), &Words::default()));
        put("ok/a.md", "fine");
        put("ok/deep/b.canvas", "{}");
        put("ok/c.txt", "<% not looked at, no note %>");
        assert!(!folder_holds_code(&path("ok"), &Words::default()));
        put("bad/deep/er/d.canvas", "{\"text\":\"<code>$= 1</code>\"}");
        put("bad/e.md", "fine");
        assert!(folder_holds_code(&path("bad"), &Words::default()));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(path("plain.md"), path("ok/link.md")).expect("a link");
            assert!(folder_holds_code(&path("ok"), &Words::default()), "a link in a folder is held");
            assert!(other_file_holds_code(&path("ok/link.md"), &Words::default()));
        }
        // The nearest vault above a path, near or far.
        fs::create_dir_all(path("vault/.obsidian")).expect("a vault");
        let inner = put("vault/a/b/n.md", "x");
        assert_eq!(in_any_vault(&inner), Some(path("vault").as_str()));
        assert_eq!(in_any_vault(&path("ok/a.md")), None);
        // A link named `.obsidian` makes a vault for the guard, to a folder that is there or not, though it is none to the picker.
        #[cfg(unix)]
        {
            fs::create_dir_all(path("cfg")).expect("a folder");
            fs::create_dir_all(path("linked/sub")).expect("a folder");
            std::os::unix::fs::symlink(path("cfg"), path("linked/.obsidian")).expect("a link");
            assert_eq!(in_any_vault(&path("linked/sub/n.md")), Some(path("linked").as_str()));
            assert!(!is_vault(&path("linked")));
            fs::create_dir_all(path("dangling")).expect("a folder");
            std::os::unix::fs::symlink(path("nowhere"), path("dangling/.obsidian")).expect("a link");
            assert_eq!(in_any_vault(&path("dangling/n.md")), Some(path("dangling").as_str()));
            put("folder/sub/x.txt", "plain");
            std::os::unix::fs::symlink(path("folder/sub/x.txt"), path("folder/odd")).expect("a link");
            assert!(folder_holds_code(&path("folder"), &Words::default()), "a link in a folder is held, whatever its name");
        }
    }

    #[test]
    fn the_walk_enters_and_lists_only_what_it_is_let_to() {
        let (dir, root) = vault("obs-keep");
        put(&dir, "vault/Private/Secret.md", "private shed\n");
        put(&dir, "vault/Shared/Seen.md", "shared shed\n");
        let before = rels(&root);
        assert!(before.contains(&String::from("Private/Secret.md")));
        let keep = |path: &str| !path.contains("/Private");
        let mut rels: Vec<String> = walk(&root, &keep, &never).expect("a walk").notes.into_iter().map(|note| note.rel).collect();
        rels.sort();
        assert!(rels.contains(&String::from("Shared/Seen.md")) && !rels.iter().any(|rel| rel.contains("Private")), "{rels:?}");
        let found = search(&root, &keep, &Query::of("shed"), 10, &never).expect("a search");
        assert!(found.hits.iter().all(|hit| !hit.note.rel.contains("Private")) && found.hits.iter().any(|hit| hit.note.rel == "Shared/Seen.md"));
    }

    // Review 5: cases the round-4 fixes hold, beyond the PR's own.
    #[test]
    fn review5_held_forms() {
        use super::note_runs_code;
        let none = Words::default();
        let canvas = |card: &str| format!("{{\"nodes\":[{{\"id\":\"a\",\"type\":\"text\",\"text\":\"{card}\"}}],\"edges\":[]}}");
        // An entity hidden behind a JSON escape, and a JSON escape behind an entity: layer after layer.
        for card in ["`\\u0026#36;= 1`", "`&#92;u0024= 1`", "\\u0026lt;% x %>", "```\\u0064\\u0061taviewjs\\nx\\n```"] {
            assert!(note_runs_code("B.canvas", &canvas(card), &none), "{card}");
        }
        // Code in an edge label, in a key, in a deeply nested value, and in a duplicated key whose last value wins.
        assert!(note_runs_code("B.canvas", "{\"nodes\":[],\"edges\":[{\"id\":\"e\",\"label\":\"<% x %>\"}]}", &none));
        assert!(note_runs_code("B.canvas", "{\"nodes\":[{\"text\":\"ok\",\"text\":\"`$= 1`\"}]}", &none));
        assert!(note_runs_code("B.canvas", "{\"a\":{\"b\":[[[{\"c\":\"\\u003ccode>x\"}]]]}}", &none));
        // Not JSON as Obsidian reads it: a lone surrogate, too deep, a byte-order mark, a trailing comma.
        assert!(note_runs_code("B.canvas", "{\"nodes\":[{\"text\":\"\\ud800\"}]}", &none));
        assert!(note_runs_code("B.canvas", &format!("{}{}", "[".repeat(200), "]".repeat(200)), &none));
        assert!(note_runs_code("B.canvas", "\u{feff}{\"nodes\":[]}", &none));
        assert!(note_runs_code("B.canvas", "{\"nodes\":[],}", &none));
        // A plain canvas with ordinary escapes passes.
        assert!(!note_runs_code("B.canvas", &canvas("Line one\\nLine \\\"two\\\" \\u00e9t\\u00e9 \\ud83c\\udf45"), &none));

        // `.obsidian` as a plain file still marks a vault for the guard.
        let dir = TempDir::new("obs-r5");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        put(&dir, "filev/.obsidian", "");
        put(&dir, "filev/n.md", "x");
        assert_eq!(in_any_vault(&path("filev/n.md")), Some(path("filev").as_str()));
        // The innermost vault is the one named.
        put(&dir, "outer/.obsidian/app.json", "{}");
        put(&dir, "outer/inner/.obsidian/app.json", "{}");
        assert_eq!(in_any_vault(&path("outer/inner/a/n.md")), Some(path("outer/inner").as_str()));

        // A vault whose `.obsidian` is a link: its Dataview words are read through the link.
        put(&dir, "cfg/plugins/dataview/data.json", "{\"dataviewJsKeyword\":\"runjs\"}");
        std::fs::create_dir_all(path("linked")).expect("a folder");
        symlink(path("cfg"), path("linked/.obsidian")).expect("a link");
        assert_eq!(triggers(&path("linked")).list, ["runjs"]);
        // A byte-order mark before the settings is read past, as Obsidian does.
        put(&dir, "bom/.obsidian/plugins/dataview/data.json", "\u{feff}{\"dataviewJsKeyword\":\"RunJS\"}");
        assert_eq!(triggers(&path("bom")).list, ["runjs"]);
        // Words of a custom prefix written as escapes or entities are found.
        let words = Words { list: vec![String::from("js:")], unknown: false };
        assert!(runs_code_with("`js&#58; 1`", &words));
        assert!(note_runs_code("B.canvas", &canvas("`js\\u003a 1`"), &words));
    }

    // S2: Dataview takes any prefix or keyword that is not empty, a single character too.
    #[test]
    fn a_one_character_dataview_word_is_kept() {
        let dir = TempDir::new("obs-one");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        put(&dir, "one/.obsidian/plugins/dataview/data.json", "{\"inlineJsQueryPrefix\":\"!\",\"dataviewJsKeyword\":\" \"}");
        let words = triggers(&path("one"));
        assert_eq!(words.list, ["!"], "an empty word is dropped, a one-character one is not");
        assert!(runs_code_with("Size: `! dv.pages().length`", &words));
        assert!(!runs_code_with("Size: nothing here", &words));
    }

    // S3: a settings file that is there and cannot be read: through a link it is read, and otherwise anything that looks like inline
    // JavaScript is refused.
    #[test]
    fn a_dataview_settings_file_that_cannot_be_read_refuses_what_looks_like_inline_javascript() {
        let dir = TempDir::new("obs-unreadable");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        // A link to a regular file (a dotfile manager) is read through.
        put(&dir, "dots/dataview.json", "{\"dataviewJsKeyword\":\"runjs\"}");
        std::fs::create_dir_all(path("v/.obsidian/plugins/dataview")).expect("a folder");
        symlink(path("dots/dataview.json"), path("v/.obsidian/plugins/dataview/data.json")).expect("a link");
        let words = triggers(&path("v"));
        assert_eq!(words, Words { list: vec![String::from("runjs")], unknown: false });
        assert!(runs_code_with("```runjs\nx\n```", &words));
        // A link to nothing, to a folder, and a folder where the file belongs: there, and unreadable.
        std::fs::create_dir_all(path("w/.obsidian/plugins/dataview")).expect("a folder");
        symlink(path("nowhere"), path("w/.obsidian/plugins/dataview/data.json")).expect("a link");
        std::fs::create_dir_all(path("x/.obsidian/plugins/dataview/data.json")).expect("a folder");
        for vault in ["w", "x"] {
            let unknown = triggers(&path(vault));
            assert!(unknown.unknown && unknown.list.is_empty(), "{vault}: {unknown:?}");
        }
        // Not there at all adds nothing.
        std::fs::create_dir_all(path("y/.obsidian")).expect("a folder");
        assert_eq!(triggers(&path("y")), Words::default());
        // With the words unknown, anything that looks like inline JavaScript under any prefix is refused, and plain prose is not.
        let unknown = Words { list: Vec::new(), unknown: true };
        for text in [
            "Size: `! dv.pages().length`",
            "```anything\nx\n```",
            "~~~\nx\n~~~",
            "    indented\n",
            "\ttabbed",
            // Indented code that is not at the start of a line: in a blockquote, in list items, after a lone carriage return.
            "> intro\n>\n>     ! dv.el('p', 'x')\n",
            "-     ! dv.el('p', 'x')\n",
            "1.     ! dv.el('p', 'x')\n",
            "intro\r\r    ! dv.el('p', 'x')\n",
            ">\t! dv.el('p', 'x')",
            "intro\r\r\t! dv.el('p', 'x')",
        ] {
            assert!(runs_code_with(text, &unknown), "{text}");
        }
        for text in ["# Seeds\n\nPlain prose, $5, 50% done.\n- [ ] water", ""] {
            assert!(!runs_code_with(text, &unknown), "{text}");
        }
    }

    // S6: a word of the vault's runs only in a code element, so prose holding it passes, and anything that could be a code element does not.
    #[test]
    fn a_word_of_the_vaults_is_refused_only_where_it_could_be_in_code() {
        let bang = Words { list: vec![String::from("!")], unknown: false };
        for text in ["Great news!\n\n![[photo.png]]\n", "Hi! See ![alt](a.png) and [[Plan]]", "---\ntags: [a]\n---\n# Seeds\n\n- [ ] Buy tomato seeds!\n"] {
            assert!(!runs_code_with(text, &bang), "{text}");
        }
        for text in [
            "Size: `! dv.pages().length`",
            "```!\nx\n```",
            "~~~\n! x\n~~~",
            "    ! dv.el('p', 'x')",
            "> intro\n>\n>     ! dv.el('p', 'x')",
            "-\t! x",
            "<code>! x</code>",
            "&#96;! x&#96;",
        ] {
            assert!(runs_code_with(text, &bang), "{text}");
        }
        let keyword = Words { list: vec![String::from("runjs")], unknown: false };
        assert!(!runs_code_with("the runjs plugin is handy", &keyword));
        assert!(runs_code_with("```runjs\nx\n```", &keyword) && runs_code_with("~~~RunJS\nx\n~~~", &keyword));
    }

    // The links a vault holds that lead out of it, and the paths a vault shows through them.
    #[test]
    fn a_vault_shows_the_folders_it_links_to() {
        use super::Links;
        let dir = TempDir::new("obs-links");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        put(&dir, "home/Field/.obsidian/plugins/dataview/data.json", "{\"inlineJsQueryPrefix\":\"zz\"}");
        put(&dir, "home/Field/Plan.md", "x");
        put(&dir, "home/Sylo/Ext/e.md", "x");
        put(&dir, "home/Sylo/Other/o.md", "x");
        put(&dir, "home/Field/.hidden/skip.md", "x");
        symlink(path("home/Sylo/Ext"), path("home/Field/Ext")).expect("a link");
        symlink(path("home/Sylo/Other"), path("home/Field/.hidden/Other")).expect("a link");
        // `canonical`: the temp folder may itself be reached through a link (`/var` on a Mac).
        let canonical = |rel: &str| std::fs::canonicalize(path(rel)).expect("a path").to_string_lossy().into_owned();
        let links = Links::of_vaults(&[canonical("home/Sylo"), canonical("home/Field")], &canonical("home"), true);
        let ext = canonical("home/Sylo/Ext");
        assert_eq!(links.aliases(&format!("{ext}/e.md")), [format!("{}/Ext/e.md", canonical("home/Field"))]);
        assert_eq!(links.vaults(&format!("{ext}/e.md")), [canonical("home/Field")], "judged by the vault the link is in");
        assert_eq!(links.words(&format!("{ext}/e.md")).list, ["zz"], "and by its words");
        assert!(links.aliases(&canonical("home/Sylo/Other/o.md")).is_empty(), "a hidden folder lists nothing in Obsidian");
        assert!(links.vaults(&canonical("home/Sylo/Other/o.md")).is_empty());
        assert!(links.vaults(&canonical("home/Sylo")).is_empty() && !links.vaults(&canonical("home/Field/Plan.md")).is_empty());
        // A link to a file counts for that file, and none is found from a chosen folder that is no vault or is a broad one.
        symlink(path("home/Sylo/Other/o.md"), path("home/Field/o.md")).expect("a link");
        let links = Links::of_vaults(&[canonical("home/Field")], &canonical("home"), true);
        assert_eq!(links.vaults(&canonical("home/Sylo/Other/o.md")), [canonical("home/Field")]);
        assert!(Links::of_vaults(&[canonical("home/Sylo")], &canonical("home"), true).vaults(&ext).is_empty());
        assert!(Links::of_vaults(&[canonical("home")], &canonical("home"), true).vaults(&ext).is_empty(), "the home folder is not walked");
    }

    // A path is judged by where it is on disk, whichever way it was spelled: through a link to the folder, or in another case or
    // Unicode form on a volume that folds them.
    #[test]
    fn a_path_is_judged_where_it_is_on_disk() {
        use super::Links;
        let dir = TempDir::new("obs-spelling");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        put(&dir, "home/Field/.obsidian/app.json", "{}");
        put(&dir, "home/Sylo/Ext/e.md", "x");
        put(&dir, "home/Sylo/Caf\u{e9}/c.md", "x");
        symlink(path("home/Sylo/Ext"), path("home/Field/Ext")).expect("a link");
        symlink(path("home/Sylo/Caf\u{e9}"), path("home/Field/Cafe")).expect("a link");
        symlink(path("home/Sylo/Ext"), path("home/Sylo/via")).expect("a link");
        let canonical = |rel: &str| std::fs::canonicalize(path(rel)).expect("a path").to_string_lossy().into_owned();
        let links = Links::of_vaults(&[canonical("home/Field")], &canonical("home"), true);
        let field = canonical("home/Field");
        let sylo = canonical("home/Sylo");
        // Through a link to the folder (a part that is a link is followed, and a part that is not there yet is kept).
        assert_eq!(links.aliases(&format!("{sylo}/via/new.md")), [format!("{field}/Ext/new.md")]);
        assert_eq!(links.vaults(&format!("{sylo}/via/new.md")), std::slice::from_ref(&field));
        // In another case, where the volume folds it.
        if std::fs::symlink_metadata(path("home/Sylo/EXT")).is_ok() {
            assert_eq!(links.aliases(&format!("{sylo}/EXT/new.md")), [format!("{field}/Ext/new.md")]);
            assert_eq!(links.aliases(&format!("{sylo}/ext/e.md")), [format!("{field}/Ext/e.md")]);
        }
        // In the other Unicode form, where the volume folds it.
        if std::fs::symlink_metadata(path("home/Sylo/Cafe\u{301}")).is_ok() {
            assert_eq!(links.aliases(&format!("{sylo}/Cafe\u{301}/n.md")), [format!("{field}/Cafe/n.md")]);
        }
    }

    // A link under `.obsidian` (a plugin's folder, the list of plugins) is found as settings, and what it leads to is settings.
    #[test]
    fn a_link_in_the_settings_of_a_vault_makes_its_target_settings() {
        use super::Links;
        let dir = TempDir::new("obs-config-links");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        put(&dir, "home/Field/.obsidian/plugins/other/main.js", "x");
        put(&dir, "home/Sylo/devplug/manifest.json", "{}");
        put(&dir, "home/Sylo/cp.json", "[]");
        put(&dir, "home/Sylo/Ext/e.md", "x");
        symlink(path("home/Sylo/devplug"), path("home/Field/.obsidian/plugins/devplug")).expect("a link");
        symlink(path("home/Sylo/cp.json"), path("home/Field/.obsidian/community-plugins.json")).expect("a link");
        symlink(path("home/Sylo/Ext"), path("home/Field/Ext")).expect("a link");
        let canonical = |rel: &str| std::fs::canonicalize(path(rel)).expect("a path").to_string_lossy().into_owned();
        let links = Links::of_vaults(&[canonical("home/Field")], &canonical("home"), true);
        assert!(links.in_settings(&canonical("home/Sylo/devplug/manifest.json")) && links.in_settings(&format!("{}/main.js", canonical("home/Sylo/devplug"))));
        assert!(links.in_settings(&canonical("home/Sylo/cp.json")));
        assert!(!links.in_settings(&canonical("home/Sylo/Ext/e.md")) && !links.in_settings(&canonical("home/Sylo")), "a note's link is no settings");
        assert!(!links.in_settings(&canonical("home/Field/.obsidian/plugins/other/main.js")), "the settings' own files are held by their path");
        // The settings' links are not notes of the vault.
        assert!(links.vaults(&canonical("home/Sylo/devplug/manifest.json")).is_empty());
    }

    // A vault has its walk's limit to itself, and a vault past it makes every chosen folder count as holding one (the walk left
    // things out), with the words of the vault that was cut, so the walk fails closed for a link in what it left out and ordinary text still passes.
    #[test]
    fn a_big_vault_does_not_hide_anothers_links_and_a_cut_walk_fails_closed() {
        use super::Links;
        let dir = TempDir::new("obs-cap");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        put(&dir, "home/Big/.obsidian/app.json", "{}");
        put(&dir, "home/Big/.obsidian/plugins/dataview/data.json", "{\"inlineJsQueryPrefix\":\"zz\"}");
        put(&dir, "home/Small/.obsidian/app.json", "{}");
        put(&dir, "home/Sylo/Ext/e.md", "x");
        put(&dir, "home/Sylo/n.md", "x");
        for file in 0..30 {
            put(&dir, &format!("home/Big/n{file}.md"), "");
        }
        symlink(path("home/Sylo/Ext"), path("home/Small/Ext")).expect("a link");
        let canonical = |rel: &str| std::fs::canonicalize(path(rel)).expect("a path").to_string_lossy().into_owned();
        let (home, ext) = (canonical("home"), canonical("home/Sylo/Ext"));
        let roots = [canonical("home/Big"), canonical("home/Small"), canonical("home/Sylo")];
        let links = Links::of_vaults_within(&roots, &home, true, 20);
        assert_eq!(links.vaults(&ext), [canonical("home/Small"), canonical("home/Sylo")], "the small vault's link is found, though the big one was cut");
        let note = canonical("home/Sylo/n.md");
        assert_eq!(links.vaults(&note), [canonical("home/Sylo")], "a chosen folder counts as holding a vault once a walk was cut");
        let words = links.words(&note);
        assert!(!words.unknown && words.list == ["zz"], "with the cut vault's own words, not words that are not known: {words:?}");
        assert!(!super::runs_code_with("- seeds\n\t- tomato\n\nRun `make` first.", &words), "so a tab or a backtick alone is no code");
        assert!(super::runs_code_with("`zz dv.x()`", &words) && super::runs_code_with("<% tp.x() %>", &words), "and the vault's word still is");
        assert!(links.vaults(&path("elsewhere/n.md")).is_empty() && links.words(&path("elsewhere/n.md")).list.is_empty(), "and only a chosen folder does");
        // Without a cut walk a chosen folder that is no vault holds nothing.
        let links = Links::of_vaults_within(&roots, &home, true, 40_000);
        assert!(links.vaults(&note).is_empty() && links.words(&note).list.is_empty());
    }

    // A link is followed with the guard that keeps resolving off the places the host may not read (the home folder's Library).
    #[test]
    fn a_link_into_a_place_the_host_may_not_read_is_not_followed() {
        use super::Links;
        let dir = TempDir::new("obs-guarded-link");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        put(&dir, "home/Field/.obsidian/app.json", "{}");
        put(&dir, "home/Library/Stuff/a.md", "x");
        put(&dir, "home/Sylo/Ext/e.md", "x");
        symlink(path("home/Library/Stuff"), path("home/Field/Lib")).expect("a link");
        symlink(path("home/Sylo/Ext"), path("home/Field/Ext")).expect("a link");
        let canonical = |rel: &str| std::fs::canonicalize(path(rel)).expect("a path").to_string_lossy().into_owned();
        let links = Links::of_vaults(&[canonical("home/Field")], &canonical("home"), true);
        assert!(links.vaults(&canonical("home/Library/Stuff/a.md")).is_empty(), "the Library is not looked into");
        assert_eq!(links.vaults(&canonical("home/Sylo/Ext/e.md")), [canonical("home/Field")], "an ordinary link is");
    }

    // S4: the words of every vault above a path, the nearest first.
    #[test]
    fn the_words_of_every_vault_above_a_path_hold() {
        use super::vault_words;
        let dir = TempDir::new("obs-nested");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        put(&dir, "outer/.obsidian/plugins/dataview/data.json", "{\"dataviewJsKeyword\":\"runjs\"}");
        put(&dir, "outer/inner/.obsidian/plugins/dataview/data.json", "{\"inlineJsQueryPrefix\":\"js:\"}");
        put(&dir, "outer/empty/.obsidian", "");
        assert_eq!(vault_words(&path("outer/inner/a/n.md")).list, ["js:", "runjs"]);
        assert_eq!(vault_words(&path("outer/empty/n.md")).list, ["runjs"], "a nested vault with no settings still has the outer one's words");
        assert_eq!(vault_words(&path("outer/n.md")).list, ["runjs"]);
        assert_eq!(vault_words(&path("elsewhere/n.md")), Words::default());
    }

    #[test]
    fn script_names_and_folders_with_scripts() {
        use super::{folder_has_script, is_script_name};
        for name in ["a.js", "A.JS", "b.mjs", "c.cjs", "x.min.js", "a.ts", "A.TS", "b.jsx", "c.tsx", "x.d.ts"] {
            assert!(is_script_name(name), "{name}");
        }
        for name in ["a.json", "a.jsonl", "js", "a.md", "ts", "notes.js.txt", "a.tsv"] {
            assert!(!is_script_name(name), "{name}");
        }
        let dir = TempDir::new("obs-scripts");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        put(&dir, "plain/a.md", "x");
        put(&dir, "plain/deep/b.json", "{}");
        put(&dir, "with/deep/er/boot.mjs", "x");
        assert!(!folder_has_script(&path("plain")));
        assert!(folder_has_script(&path("with")));
        assert!(folder_has_script(&path("missing")), "a folder that cannot be looked at counts");
        put(&dir, "ts/src/x.tsx", "x");
        assert!(folder_has_script(&path("ts")), "a TypeScript file in a folder counts");
    }

    // S5: a folder holding an `.obsidian` entry, at any depth and in any case, is told from one that does not.
    #[test]
    fn a_folder_holding_a_vaults_settings_is_told() {
        use super::folder_has_config;
        let dir = TempDir::new("obs-config");
        let path = |rel: &str| dir.path().join(rel).to_string_lossy().into_owned();
        put(&dir, "plain/a.md", "x");
        put(&dir, "plain/deep/b.json", "{}");
        put(&dir, "kit/.obsidian/plugins/dataview/data.json", "{}");
        put(&dir, "deep/a/b/.Obsidian", "");
        assert!(!folder_has_config(&path("plain")));
        assert!(folder_has_config(&path("kit")));
        assert!(!folder_has_config(&path("kit/.obsidian")), "only an entry of that name counts, not what is inside it");
        assert!(folder_has_config(&path("deep")), "any depth, any case");
        assert!(folder_has_config(&path("missing")), "a folder that cannot be looked at counts");
    }
}
