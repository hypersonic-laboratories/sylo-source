//! Importing logins from another password manager's export (crypto objects spec, rules 190 to 194): the CSV the common managers and browsers
//! write, read in the core so no password sits in the app's memory, each row made into a login, and an authenticator's key into a seed
//! beside it, with the never-fill list and the vault's own logins left out and only counts said of the rest.

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::ops::Range;

use zeroize::Zeroizing;

use crate::cbor::{Map, Value};
use crate::check::{Lines, is_host_text, is_origin_text};
use crate::error::{Code, Result};
use crate::otp;
use crate::vault_items::ServedLogin;

/// The largest export a device reads, in bytes (rule 190).
pub const LIMIT: usize = 5 * 1024 * 1024;
/// The most records after its header (rule 190).
pub const ROWS: usize = 10_000;

/// Where a login's members come from in one format (rule 191): the names its header must hold, then the columns of the address, username,
/// password, title, note and key, and the trailing column that repeats, if the format has one.
struct Format {
    needs: &'static [&'static str],
    /// The name of the header's last column when a row may carry more fields than the header has, all of them that column's (rule 192, step 1):
    /// `RoboForm`'s `rffieldsv2`, which writes one field for each form field a login saves. Each is only looked at, to place it: a copy is made of
    /// a key's and of the one password taken, and of nothing else.
    repeats: Option<&'static str>,
    address: &'static str,
    username: &'static str,
    password: &'static str,
    title: Option<&'static str>,
    note: Option<&'static str>,
    key: Option<&'static str>,
    /// `RoboForm`: an empty address falls back to the `matchurl` column, and a row with neither a `login` nor a password isn't a login.
    roboform: bool,
}

const BITWARDEN: usize = 0;
const LASTPASS: usize = 1;
const FORMATS: [Format; 7] = [
    Format {
        needs: &["login_uri", "login_username", "login_password"],
        repeats: None,
        address: "login_uri",
        username: "login_username",
        password: "login_password",
        title: Some("name"),
        note: Some("notes"),
        key: Some("login_totp"),
        roboform: false,
    },
    Format {
        needs: &["url", "username", "password", "extra", "grouping"],
        repeats: None,
        address: "url",
        username: "username",
        password: "password",
        title: Some("name"),
        note: Some("extra"),
        key: Some("totp"),
        roboform: false,
    },
    Format {
        needs: &["url", "username", "password", "httprealm"],
        repeats: None,
        address: "url",
        username: "username",
        password: "password",
        title: None,
        note: None,
        key: None,
        roboform: false,
    },
    Format {
        needs: &["title", "url", "username", "password"],
        repeats: None,
        address: "url",
        username: "username",
        password: "password",
        title: Some("title"),
        note: Some("notes"),
        key: Some("otpauth"),
        roboform: false,
    },
    Format {
        needs: &["name", "url", "username", "password"],
        repeats: None,
        address: "url",
        username: "username",
        password: "password",
        title: Some("name"),
        note: Some("note"),
        key: None,
        roboform: false,
    },
    Format {
        needs: &["name", "url", "login", "pwd"],
        repeats: Some("rffieldsv2"),
        address: "url",
        username: "login",
        password: "pwd",
        title: Some("name"),
        note: Some("note"),
        key: None,
        roboform: true,
    },
    Format {
        needs: &["name", "url", "login", "password"],
        repeats: Some("rffieldsv2"),
        address: "url",
        username: "login",
        password: "password",
        title: Some("name"),
        note: Some("note"),
        key: None,
        roboform: true,
    },
];

/// The names of the general reading (rule 191), for a header none of [`FORMATS`] fits: for each of a login's members, the names a column may
/// have, in the order they are tried. No name is in two lists.
const ADDRESS_NAMES: [&str; 8] = ["url", "uri", "website", "web site", "web address", "login url", "login uri", "address"];
const USERNAME_NAMES: [&str; 8] = ["username", "user name", "login", "login name", "userid", "user id", "email", "e-mail"];
const PASSWORD_NAMES: [&str; 4] = ["password", "pwd", "passwd", "pass"];
const TITLE_NAMES: [&str; 3] = ["name", "title", "label"];
const NOTE_NAMES: [&str; 4] = ["notes", "note", "comments", "comment"];
const KEY_NAMES: [&str; 4] = ["totp", "otpauth", "otp", "one-time password"];
/// The columns that only organise a login and hold no credential (rule 191): a row's text in them is not said to be left out. Any other column
/// that a login's members and keys don't come from is a login's content, and text in it that goes nowhere is counted `fields`.
const LABEL_NAMES: [&str; 17] = [
    "folder",
    "grouping",
    "fav",
    "favorite",
    "type",
    "reprompt",
    "archived",
    "tags",
    "matchurl",
    "httprealm",
    "formactionorigin",
    "guid",
    "timecreated",
    "timelastused",
    "timepasswordchanged",
    "timesused",
    "kind",
];

/// The words of a column's or a form field's name (rule 191): its ASCII letters and digits cut at every other character, between a digit and a
/// letter, where a lowercase letter meets a capital, and before the last capital of a run of capitals that a lowercase letter follows
/// (`OTPSecret` is `OTP` and `Secret`). Nothing is copied: each is a slice of `name`.
fn words(name: &str) -> Vec<&str> {
    #[derive(PartialEq, Clone, Copy)]
    enum Class {
        Lower,
        Upper,
        Digit,
        Other,
    }
    let class = |byte: u8| match byte {
        b'a'..=b'z' => Class::Lower,
        b'A'..=b'Z' => Class::Upper,
        b'0'..=b'9' => Class::Digit,
        _ => Class::Other,
    };
    let bytes = name.as_bytes();
    let class_at = |at: usize| bytes.get(at).map_or(Class::Other, |byte| class(*byte));
    let mut found = Vec::new();
    let mut start: Option<usize> = None;
    for at in 0..=bytes.len() {
        let here = class_at(at);
        if let Some(from) = start {
            let before = class_at(at.saturating_sub(1));
            let cut = here == Class::Other
                || (before == Class::Digit) != (here == Class::Digit)
                || (before == Class::Lower && here == Class::Upper)
                || (before == Class::Upper && here == Class::Upper && class_at(at.saturating_add(1)) == Class::Lower);
            if cut {
                found.extend(name.get(from..at));
                start = None;
            }
        }
        if start.is_none() && here != Class::Other {
            start = Some(at);
        }
    }
    found
}

/// Whether a column's or a form field's name says it holds an authenticator's key (rule 191): one of its words (`words`), in ASCII lowercase, is
/// `otp`, `totp`, `hotp`, `otpauth`, `mfa`, `authenticator`, `onetime` or `twofactor`, or two in a row are `2` and `fa`, `one` and `time`, or `two`
/// and `factor`. `Root Password`, `BootPwd` and `Hotspot` hold none of these.
pub(crate) fn names_a_key(name: &str) -> bool {
    let words = words(name);
    let single = ["otp", "totp", "hotp", "otpauth", "mfa", "authenticator", "onetime", "twofactor"];
    let pairs = [("2", "fa"), ("one", "time"), ("two", "factor")];
    words.iter().any(|word| single.iter().any(|each| word.eq_ignore_ascii_case(each)))
        || words.windows(2).any(|pair| match pair {
            [first, second] => pairs.iter().any(|(a, b)| first.eq_ignore_ascii_case(a) && second.eq_ignore_ascii_case(b)),
            _ => false,
        })
}

/// Whether a value that is no key URI is written as a key is (rule 191): base32 letters, `A` to `Z` in either case and `2` to `7`, in one run, or
/// in groups of one length of 4 to 8 with spaces between them and a last group no longer, as authenticators print a key, and `=` after the last.
/// Text with any other character, as a password with a digit or a symbol has, is not.
fn written_as_key(value: &str) -> bool {
    let body = value.trim_end_matches('=');
    if value.len().saturating_sub(body.len()) > 6 || body.is_empty() {
        return false;
    }
    let groups: Vec<&str> = body.split(' ').collect();
    let letters = |group: &&str| !group.is_empty() && group.bytes().all(|byte| byte.is_ascii_alphabetic() || (b'2'..=b'7').contains(&byte));
    let width = groups.first().map_or(0, |group| group.len());
    groups.iter().all(letters)
        && (groups.len() == 1
            || ((4..=8).contains(&width)
                && groups.iter().enumerate().all(|(at, group)| if at.saturating_add(1) == groups.len() { group.len() <= width } else { group.len() == width })))
}

/// Whether a value in a column or a form field that names a key is one (rule 191): a key URI, or written as a key is. Else it is some other text
/// that the name only suggests is a key, and goes nowhere, counted `fields`, never read as a key.
fn reads_as_key(value: &str) -> bool {
    is_key_uri(value) || written_as_key(value)
}

/// Whether a value is a key URI (rule 175): it starts with `otpauth://`, in any case.
fn is_key_uri(value: &str) -> bool {
    value.get(..10).is_some_and(|head| head.eq_ignore_ascii_case("otpauth://"))
}

/// The columns a header gives a login's members (rule 191), by their index in the header.
struct Columns {
    address: usize,
    username: Option<usize>,
    password: Option<usize>,
    title: Option<usize>,
    note: Option<usize>,
    /// The columns that hold a key by the format's own account (rule 191): its key column, whatever it holds.
    keys: Vec<usize>,
    /// The other columns whose name says they hold a key, in the header's order: one holds a key only where its text is written as one (rule 191).
    named: Vec<usize>,
    /// The columns that hold a login's content a login has no place for (rule 191), counted `fields` when a kept login's row holds text in one.
    content: Vec<usize>,
    /// Bitwarden's `type` column, when the header has it: a row of any type but `login` isn't a login.
    kind: Option<usize>,
    /// `LastPass`: a row whose address is `http://sn` is a secure note.
    secure_notes: bool,
    /// What joins several addresses in one address field: Bitwarden's `,`, as `login_uri` holds every URI of the login (its exporter writes
    /// the list so, its importer splits it so), and the first part that is a website's address gives the origin (rule 192, step 3). No other
    /// format joins any.
    joined: Option<char>,
    /// `RoboForm`: an empty address falls back to the `matchurl` column, and a row with neither a username nor a password isn't a login.
    roboform: bool,
    /// `RoboForm`'s `matchurl` column, when the header has it.
    match_url: Option<usize>,
    /// `RoboForm` with `rffieldsv2` anywhere but last: the column, which holds one form field and repeats nothing (rule 191).
    form_field: Option<usize>,
    /// The format's repeating last column is the header's last (rule 191): a row may hold more fields than the header, all of them that column's,
    /// and their contents are never read. Only a known format has one; the general reading gets none, so a longer row stays `unreadable`.
    repeating: bool,
}

/// The first column of the header named `name`.
fn column(header: &[String], name: &str) -> Option<usize> {
    header.iter().position(|column| column == name)
}

/// The column of the first of `names` the header holds.
fn aliased(header: &[String], names: &[&str]) -> Option<usize> {
    names.iter().find_map(|name| column(header, name))
}

/// Rule 191: the first of the known formats whose names the header holds all of; else, for a header with an address and a password under
/// the names of the general reading, those columns and the username's, title's, note's and key's when it names them; else none.
fn columns(header: &[String]) -> Option<Columns> {
    for (index, spec) in FORMATS.iter().enumerate() {
        if spec.needs.iter().all(|name| column(header, name).is_some()) {
            let named = |name: Option<&str>| name.and_then(|name| column(header, name));
            return Some(classified(
                header,
                Columns {
                    address: column(header, spec.address)?,
                    username: column(header, spec.username),
                    password: column(header, spec.password),
                    title: named(spec.title),
                    note: named(spec.note),
                    keys: named(spec.key).into_iter().collect(),
                    named: Vec::new(),
                    content: Vec::new(),
                    kind: if index == BITWARDEN { column(header, "type") } else { None },
                    secure_notes: index == LASTPASS,
                    joined: (index == BITWARDEN).then_some(','),
                    roboform: spec.roboform,
                    match_url: if spec.roboform { column(header, "matchurl") } else { None },
                    form_field: spec.repeats.filter(|_| !repeats(spec, header)).and_then(|name| column(header, name)),
                    repeating: repeats(spec, header),
                },
            ));
        }
    }
    let password = aliased(header, &PASSWORD_NAMES)?;
    Some(classified(
        header,
        Columns {
            address: aliased(header, &ADDRESS_NAMES)?,
            username: aliased(header, &USERNAME_NAMES),
            password: Some(password),
            title: aliased(header, &TITLE_NAMES),
            note: aliased(header, &NOTE_NAMES),
            keys: aliased(header, &KEY_NAMES).into_iter().collect(),
            named: Vec::new(),
            content: Vec::new(),
            kind: None,
            secure_notes: false,
            joined: None,
            roboform: false,
            match_url: None,
            form_field: None,
            repeating: false,
        },
    ))
}

/// Rule 191's last step, for every format: each column the members and the format's key don't come from is a named key's, when its name says it
/// holds one, else a label's when it only organises, else a login's content. The repeating column is none of these: its fields are the row's own.
fn classified(header: &[String], mut columns: Columns) -> Columns {
    let placed = [Some(columns.address), columns.username, columns.password, columns.title, columns.note, columns.match_url, columns.kind];
    let repeating = columns.repeating.then(|| header.len().saturating_sub(1));
    for (at, name) in header.iter().enumerate() {
        if placed.contains(&Some(at)) || columns.keys.contains(&at) || repeating == Some(at) {
            continue;
        }
        if names_a_key(name) {
            columns.named.push(at);
        } else if !LABEL_NAMES.contains(&name.as_str()) {
            columns.content.push(at);
        }
    }
    columns
}

/// What the vault holds of a login, as the row is compared with it by value (rule 192, step 6): its password, note and title, each `None` where
/// the login has none. `Debug` shows which it has, never what they say.
#[derive(Clone, Copy, Default)]
pub struct Stored<'a> {
    /// Its password.
    pub password: Option<&'a str>,
    /// Its note.
    pub note: Option<&'a str>,
    /// Its title.
    pub title: Option<&'a str>,
}

impl core::fmt::Debug for Stored<'_> {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Stored").field("password", &self.password.is_some()).field("note", &self.note.is_some()).field("title", &self.title.is_some()).finish()
    }
}

/// A login the vault holds already (rule 192, step 6): its origin and its username, empty for none, whether it holds a password (a login's labels
/// say so as a boolean, rule 142), its record as the backend served it and, once that is opened, what it holds. Where it holds no password, its
/// record is what a password the file gives it is written to.
#[derive(Debug, Clone, Copy)]
pub struct Held<'a> {
    /// One of its origins.
    pub origin: &'a str,
    /// Its username, or empty.
    pub username: &'a str,
    /// Whether it holds a password.
    pub has_password: bool,
    /// Its record, which a login with no password must bring and one with a password may.
    pub record: Option<ServedLogin<'a>>,
    /// What its record holds, opened by the caller: `None` where the vault's content is not known, and a row is then never taken to be in it.
    pub stored: Option<Stored<'a>>,
}

impl Held<'_> {
    /// Whether it is a login an import can compare rows with: an origin, and a record where it holds no password.
    pub fn is_valid(&self) -> bool {
        is_origin_text(self.origin) && (self.has_password || self.record.is_some())
    }
}

/// How many rows and keys an import kept and left out, and why (rule 193).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Counts {
    /// Logins kept.
    pub logins: u64,
    /// Seeds kept.
    pub codes: u64,
    /// Rows that aren't a login: a note, a card, an identity.
    pub other: u64,
    /// Rows whose address isn't a website's.
    pub not_website: u64,
    /// Rows that can't be a login.
    pub unreadable: u64,
    /// Rows for a site the person never fills.
    pub never_fill: u64,
    /// Rows whose every password and note a login the vault holds already has, by value: the Vault had it before the import began.
    pub duplicate: u64,
    /// Keys that didn't read, their logins kept.
    pub codes_unreadable: u64,
    /// Rows whose password goes to a login the vault holds with none.
    pub restored: u64,
    /// Of the logins kept, those with no password: the file gave none for them.
    pub no_password: u64,
    /// Of the `restored` and `duplicate` rows, those that also gave a key, which is not added: the login is one the vault held, and a key of its
    /// own may be held.
    pub codes_skipped: u64,
    /// Of the logins kept, those that came with a password that differs from another's for the same site and username, which the vault or an
    /// earlier row holds: kept as a login of its own, never dropped.
    pub second_password: u64,
    /// Of the logins kept, the other ones that were kept as a login of their own though the vault or an earlier row holds a login for the same
    /// site and username: one with the same password and another note, or with no password and another note. Nothing is dropped, and a person is
    /// told a second login was made, as `second_password` tells it of a second password.
    pub second_note: u64,
    /// Fields of the logins kept that held text which went nowhere: a login's content it has no place for, a form field that isn't its
    /// username, password or key, a title or a note that isn't a vault item's.
    pub fields: u64,
    /// Logins the vault holds that a device's import (rule 194) could not open, or whose record is not what its entry says. Each is left out of
    /// the comparison, as a login whose content is not known is, and never written to; the rest of the import goes on. [`import_logins`] gives 0
    /// of these: a device's import counts them.
    pub held_unreadable: u64,
    /// Rows that added what they hold (a password, a note, a title) to a login an earlier row of this file made, which holds it now: the row is in
    /// that login, not a login of its own and not a duplicate.
    pub merged: u64,
    /// Rows that repeat a login an earlier row of this file made, holding every password and note it has and adding nothing to it: the row is
    /// that login again. Not `duplicate`, which is the Vault's own (a first import into an empty Vault has none of those).
    pub repeated: u64,
    /// Rows of the file, after its header and not counting a blank line: each is counted once in `logins`, `restored`, `duplicate`, `repeated`,
    /// `merged`, `other`, `not_website`, `unreadable` or `never_fill`, so those nine add up to this.
    pub rows: u64,
}

impl Counts {
    /// Each count by its name in the spec.
    pub fn named(&self) -> [(&'static str, u64); 18] {
        [
            ("logins", self.logins),
            ("codes", self.codes),
            ("other", self.other),
            ("not_website", self.not_website),
            ("unreadable", self.unreadable),
            ("never_fill", self.never_fill),
            ("duplicate", self.duplicate),
            ("codes_unreadable", self.codes_unreadable),
            ("restored", self.restored),
            ("no_password", self.no_password),
            ("codes_skipped", self.codes_skipped),
            ("second_password", self.second_password),
            ("second_note", self.second_note),
            ("fields", self.fields),
            ("held_unreadable", self.held_unreadable),
            ("merged", self.merged),
            ("repeated", self.repeated),
            ("rows", self.rows),
        ]
    }
}

/// A seed an import found (rule 192): its members as a vault item's contents, but `login`, and the index of the login it goes with.
pub struct ImportedSeed {
    /// `origins`, `secret`, `algorithm`, `digits`, `period`, and `issuer`, `username` and `title` where it has them.
    pub contents: Map,
    /// Its login, an index into [`Imported::logins`].
    pub login: usize,
}

/// A password the file gives a login the vault holds with none (rule 192, step 6), to write as that login's next version. `Debug` shows
/// which login, never the password.
pub struct ImportedPassword {
    /// The login, an index into the `held` the import was given.
    pub held: usize,
    /// The password, wiped when it drops.
    pub password: Zeroizing<String>,
    /// A note the login has none of, which the row gives it too, wiped when it drops.
    pub note: Option<Zeroizing<String>>,
}

/// What an import gives (rule 193): the logins' contents as vault items' (`origins`, `password`, and `username`, `title` and `note` where
/// they have them), the seeds, the passwords for held logins, and the counts. Every text and byte is wiped when it drops. `Debug` shows how
/// many of each and the counts, none of the logins, seeds or passwords.
pub struct Imported {
    /// The logins, in the file's order.
    pub logins: Vec<Map>,
    /// The passwords the file gives held logins that have none, in the file's order.
    pub passwords: Vec<ImportedPassword>,
    /// The seeds, in the file's order.
    pub seeds: Vec<ImportedSeed>,
    /// What was kept and left out.
    pub counts: Counts,
}

impl core::fmt::Debug for ImportedSeed {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("ImportedSeed").field("login", &self.login).finish_non_exhaustive()
    }
}

impl core::fmt::Debug for ImportedPassword {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("ImportedPassword").field("held", &self.held).finish_non_exhaustive()
    }
}

impl core::fmt::Debug for Imported {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Imported")
            .field("logins", &self.logins.len())
            .field("passwords", &self.passwords.len())
            .field("seeds", &self.seeds.len())
            .field("counts", &self.counts)
            .finish()
    }
}

pub(crate) type Record = Vec<Zeroizing<String>>;

fn ends_record(rest: &[u8]) -> bool {
    rest.first() == Some(&b'\n') || rest.starts_with(b"\r\n")
}

/// Where one field's text sits in the file, before any of it is copied: `start..end` is the text between a quoted field's quotes, or all of
/// an unquoted one, and `escaped` is whether a quoted one holds a `""`.
struct Span {
    start: usize,
    end: usize,
    escaped: bool,
}

/// The field that starts at `at` (rule 190, step 3) and where its text ends: at a `,`, a record's end or the file's end.
fn field_span(text: &str, at: usize) -> Result<(Span, usize)> {
    let bytes = text.as_bytes();
    // Every delimiter is ASCII, which no byte of a multi-byte UTF-8 sequence is, so each slice of the text starts and ends on a character.
    if bytes.get(at) == Some(&b'"') {
        let start = at.saturating_add(1);
        let mut from = start;
        let mut escaped = false;
        let end = loop {
            let rest = bytes.get(from..).unwrap_or_default();
            let quote = from.saturating_add(rest.iter().position(|byte| *byte == b'"').ok_or(Code::InvalidObject)?);
            if bytes.get(quote.saturating_add(1)) == Some(&b'"') {
                escaped = true;
                from = quote.saturating_add(2);
            } else {
                break quote;
            }
        };
        let next = end.saturating_add(1);
        let rest = bytes.get(next..).unwrap_or_default();
        if !(rest.is_empty() || rest.first() == Some(&b',') || ends_record(rest)) {
            return Err(Code::InvalidObject);
        }
        Ok((Span { start, end, escaped }, next))
    } else {
        let mut end = at;
        while end < bytes.len() && bytes.get(end) != Some(&b',') && !ends_record(bytes.get(end..).unwrap_or_default()) {
            end = end.saturating_add(1);
        }
        Ok((Span { start: at, end, escaped: false }, end))
    }
}

/// Text with each `""` of a quoted field taken as `"`, in memory that is wiped when it drops and never grown, so no earlier copy is left behind.
/// A quoted field's every `"` comes in a pair, so the second of each is dropped.
fn unescape(raw: &str) -> Zeroizing<String> {
    let mut text = Zeroizing::new(String::with_capacity(raw.len()));
    let mut chars = raw.chars();
    while let Some(next) = chars.next() {
        text.push(next);
        if next == '"' {
            chars.next();
        }
    }
    text
}

/// A field's text, as written but for a quoted field's `""`.
fn field_text(text: &str, span: &Span) -> Result<Zeroizing<String>> {
    let raw = text.get(span.start..span.end).ok_or(Code::Internal)?;
    if span.escaped {
        return Ok(unescape(raw));
    }
    let mut field = Zeroizing::new(String::with_capacity(raw.len()));
    field.push_str(raw);
    Ok(field)
}

/// A `RoboForm` form field (`name$,label,,type,value`, rule 191) as it sits in the text: where its name, its type and its value are. Nothing is
/// copied: a quote is doubled in a quoted field and a comma never is, so the field splits at its first four commas as written, and a `""` in
/// the type can't make it `pwd`.
struct FormField<'a> {
    name: &'a str,
    kind: &'a str,
    value: Range<usize>,
}

fn form_field<'a>(text: &'a str, span: &Span) -> Result<Option<FormField<'a>>> {
    let raw = text.get(span.start..span.end).ok_or(Code::Internal)?;
    let mut commas = raw.bytes().enumerate().filter(|(_, byte)| *byte == b',').map(|(at, _)| at);
    let (Some(first), Some(_), Some(before), Some(after)) = (commas.next(), commas.next(), commas.next(), commas.next()) else {
        return Ok(None);
    };
    let name = raw.get(..first).ok_or(Code::Internal)?;
    let kind = raw.get(before.saturating_add(1)..after).ok_or(Code::Internal)?;
    Ok(Some(FormField { name, kind, value: span.start.saturating_add(after).saturating_add(1)..span.end }))
}

/// Whether the text `raw` of a quoted field, with each `""` taken as `"`, is `other`: compared as read, with no copy made.
fn same_unescaped(raw: &str, other: &str) -> bool {
    let mut chars = raw.chars();
    let mut expected = other.chars();
    while let Some(next) = chars.next() {
        if next == '"' {
            chars.next();
        }
        if expected.next() != Some(next) {
            return false;
        }
    }
    expected.next().is_none()
}

/// How a record is read: how many fields to keep, which is up to a repeating column or else the header's width, and for a `RoboForm` row, the
/// columns of the `login` and the password, since a form field gives the password only when the `login` holds text and the password column
/// is empty, as written (rule 192, step 1).
#[derive(Clone, Copy)]
pub(crate) struct Shape {
    pub(crate) width: usize,
    pub(crate) search: Option<(usize, usize)>,
}

/// One record as read (rule 190): its kept fields, then of the rest only how many there were, whether any held text and, for a repeating
/// column, the one password they hold. The rest are skipped as they are read: none is copied, and the password is copied once, when no other
/// form field of the row says otherwise.
pub(crate) struct Cells {
    pub(crate) fields: Record,
    pub(crate) extra: usize,
    extra_text: bool,
    pub(crate) form_password: Option<Zeroizing<String>>,
    /// Whether the row held `pwd` form fields that gave no password because two differ: a password it did not take, which no copy of is kept.
    pub(crate) withheld: bool,
    /// The keys the row's form fields hold, copied: a field whose name says it holds one, or whose value is a key URI (rule 191).
    pub(crate) form_keys: Vec<Zeroizing<String>>,
    /// How many of the row's form fields held a value that is not the login's: not its username or its password, and not a key. They go
    /// nowhere, and a login that kept the row says so (`fields`, rule 193).
    pub(crate) unplaced: usize,
    /// How many fields' text were copied to read this record: the kept ones, the password and the keys, nothing more.
    pub(crate) copies: usize,
}

impl Cells {
    /// How many fields the record has, kept or skipped.
    fn len(&self) -> usize {
        self.fields.len().saturating_add(self.extra)
    }

    /// Whether every field of the record, kept or skipped, is empty.
    fn is_empty(&self) -> bool {
        !self.extra_text && self.fields.iter().all(|field| field.is_empty())
    }
}

/// The record that starts at `at`, which is before the file's end, and where the next starts.
pub(crate) fn record(text: &str, mut at: usize, shape: Shape) -> Result<(Cells, usize)> {
    let bytes = text.as_bytes();
    let mut cells =
        Cells { fields: Vec::new(), extra: 0, extra_text: false, form_password: None, withheld: false, form_keys: Vec::new(), unplaced: 0, copies: 0 };
    // The `pwd` form fields: the one value that may be the password (rule 192, step 1), and each, to place it.
    let mut pwds = Pwds::default();
    let after = loop {
        let (span, next) = field_span(text, at)?;
        if cells.fields.len() < shape.width {
            cells.fields.push(field_text(text, &span)?);
            cells.copies = cells.copies.saturating_add(1);
        } else {
            cells.extra = cells.extra.saturating_add(1);
            cells.extra_text |= span.start < span.end;
            if span.start < span.end {
                form_field_of(text, &span, shape, &mut cells, &mut pwds)?;
            }
        }
        match bytes.get(next) {
            None => break next,
            Some(b',') => at = next.saturating_add(1),
            Some(byte) => break next.saturating_add(if *byte == b'\r' { 2 } else { 1 }),
        }
    };
    cells.withheld = pwds.differ;
    if let Some(value) = pwds.taken.filter(|_| !pwds.differ) {
        cells.form_password = Some(unescape(text.get(value).ok_or(Code::Internal)?));
        cells.copies = cells.copies.saturating_add(1);
    }
    // A `pwd` field is the login's password when it is the password column's, or else the one taken; any other is a password gone nowhere.
    let column = shape.search.and_then(|(_, column)| cells.fields.get(column)).filter(|field| !field.is_empty());
    let given = column.map(|field| field.as_str()).or(cells.form_password.as_ref().map(|field| field.as_str()));
    for (value, escaped) in pwds.all {
        let placed = given.is_some_and(|given| text.get(value).is_some_and(|raw| if escaped { same_unescaped(raw, given) } else { raw == given }));
        cells.unplaced = cells.unplaced.saturating_add(usize::from(!placed));
    }
    Ok((cells, after))
}

/// The `pwd` form fields a row holds: the one value it may give as its password, as written, whether two differ (which gives none), and every
/// value with whether its field is quoted with a `""`.
#[derive(Default)]
struct Pwds {
    taken: Option<Range<usize>>,
    differ: bool,
    all: Vec<(Range<usize>, bool)>,
}

/// One form field of a repeating column, which holds text (rule 191): a key is copied, a `pwd` value is noted, and a value that is the login's
/// username is placed already. Else the field goes nowhere and is counted.
fn form_field_of(text: &str, span: &Span, shape: Shape, cells: &mut Cells, pwds: &mut Pwds) -> Result<()> {
    let Some(field) = form_field(text, span)? else {
        cells.unplaced = cells.unplaced.saturating_add(1);
        return Ok(());
    };
    let value = text.get(field.value.clone()).ok_or(Code::Internal)?;
    if value.is_empty() {
        return Ok(());
    }
    let (is_pwd, shown) = (trimmed(field.kind).eq_ignore_ascii_case("pwd"), trimmed(value));
    // A form field is a key (rule 191) when its value is a key URI, or its name says it holds one and its value is written as one. A `pwd` field
    // is a password that a person typed into a password input, whatever its name says, and is a key only as a key URI: a name and base32 letters
    // are no proof, for a password may be made of both, and one made a seed unseen is lost.
    let is_key = is_key_uri(shown) || (!is_pwd && names_a_key(field.name) && reads_as_key(shown));
    if is_key {
        cells.form_keys.push(unescape(shown));
        cells.copies = cells.copies.saturating_add(1);
    } else if is_pwd {
        // A form field gives the password only when the `login` holds text and the password column is empty, as written (rule 192, step 1).
        let wanted = shape.search.is_some_and(|(login, column)| {
            !pwds.differ && cells.fields.get(login).is_some_and(|field| !field.is_empty()) && cells.fields.get(column).is_some_and(|field| field.is_empty())
        });
        if wanted {
            match &pwds.taken {
                Some(first) => pwds.differ |= text.get(first.clone()) != Some(value),
                None => pwds.taken = Some(field.value.clone()),
            }
        }
        pwds.all.push((field.value, span.escaped));
    } else {
        let username = shape.search.and_then(|(login, _)| cells.fields.get(login)).map(|field| trimmed(field));
        let placed = username.is_some_and(|username| {
            let raw = trimmed(value);
            !username.is_empty() && if span.escaped { same_unescaped(raw, username) } else { raw == username }
        });
        cells.unplaced = cells.unplaced.saturating_add(usize::from(!placed));
    }
    Ok(())
}

fn trimmed(text: &str) -> &str {
    text.trim_matches([' ', '\t'])
}

/// Text of 1 to `high` code points with no control character, but U+000A where `lines` (rule 122).
fn vault_text(text: &str, high: usize, lines: Lines) -> bool {
    let count = text.chars().count();
    (1..=high).contains(&count) && !text.chars().any(|c| matches!(c, '\u{0}'..='\u{1f}' | '\u{7f}'..='\u{9f}') && !(lines == Lines::Allowed && c == '\n'))
}

/// Rule 192, step 3: an `https` or `http` address's origin, as `https`, when it is a website's.
fn website(address: &str) -> Option<String> {
    let address = trimmed(address);
    let (rest, default) = [("https://", 443u32), ("http://", 80)].into_iter().find_map(|(scheme, default)| {
        let head = address.get(..scheme.len())?;
        head.eq_ignore_ascii_case(scheme).then(|| (address.get(scheme.len()..).unwrap_or_default(), default))
    })?;
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if authority.contains('@') {
        return None;
    }
    let (host, port) = authority.split_once(':').map_or((authority, None), |(host, port)| (host, Some(port)));
    let mut origin = String::from("https://");
    origin.push_str(&host.to_ascii_lowercase());
    if let Some(port) = port {
        let digits = (1..=5).contains(&port.len()) && port.bytes().all(|byte| byte.is_ascii_digit());
        let number = port.parse::<u32>().ok().filter(|number| digits && (1..=65_535).contains(number))?;
        if number != 443 && number != default {
            origin.push(':');
            origin.push_str(&number.to_string());
        }
    }
    is_origin_text(&origin).then_some(origin)
}

/// What one row is (rule 192), with the header's column of each name, before it is kept.
enum Row {
    LeftOut(fn(&mut Counts) -> &mut u64),
    Login {
        origin: String,
        username: Zeroizing<String>,
        password: Zeroizing<String>,
        title: Option<String>,
        note: Option<Zeroizing<String>>,
        /// Every key the row holds, each once (rule 192).
        keys: Vec<Zeroizing<String>>,
        /// How many of the row's fields hold text that goes nowhere (rule 193, `fields`).
        left: u64,
    },
}

/// Adds `key` to a row's keys unless it is empty or the row has it already.
fn add_key(keys: &mut Vec<Zeroizing<String>>, key: &str) {
    if !key.is_empty() && !keys.iter().any(|each| each.as_str() == key) {
        keys.push(Zeroizing::new(String::from(key)));
    }
}

/// The keys in `note`: each of its words, split at spaces and line feeds (a note holds no other white space, rule 122), that is a key URI.
fn note_keys(note: &str) -> impl Iterator<Item = &str> {
    note.split([' ', '\n']).filter(|word| is_key_uri(word))
}

/// Whether a row's fields beyond the header's are a repeating column's in this format and header (rule 191).
fn repeats(spec: &Format, header: &[String]) -> bool {
    spec.repeats.is_some_and(|name| header.last().is_some_and(|last| last == name))
}

fn read_row(cells: &Cells, header_len: usize, columns: &Columns, never_fill: &[&str]) -> Row {
    // A row has a field for each column; only a format with a repeating last column (rule 191) lets it have more, and those are that column's.
    if cells.len() < header_len || (cells.len() > header_len && !columns.repeating) {
        return Row::LeftOut(|counts| &mut counts.unreadable);
    }
    let member = |at: Option<usize>| -> &str { at.and_then(|at| cells.fields.get(at)).map_or("", |field| field.as_str()) };
    let address = member(Some(columns.address));
    // RoboForm writes a site it matches loosely with an empty `Url`, and a bookmark, a note or an identity with no `Login` and no password.
    let address = if columns.roboform && trimmed(address).is_empty() { member(columns.match_url) } else { address };
    // A RoboForm login that keeps its password only in a form field has an empty `Pwd`: the first form field of type `pwd` gives it.
    let password =
        Some(member(columns.password)).filter(|column| !column.is_empty()).or(cells.form_password.as_ref().map(|field| field.as_str())).unwrap_or_default();
    let not_login = columns.roboform && member(columns.username).is_empty() && password.is_empty();
    let kind_other = columns.kind.is_some_and(|kind| !trimmed(member(Some(kind))).eq_ignore_ascii_case("login"));
    if kind_other || not_login || (columns.secure_notes && trimmed(address).eq_ignore_ascii_case("http://sn")) {
        return Row::LeftOut(|counts| &mut counts.other);
    }
    let found = match columns.joined {
        Some(joined) => address.split(joined).find_map(website),
        None => website(address),
    };
    let Some(origin) = found else {
        return Row::LeftOut(|counts| &mut counts.not_website);
    };
    let username = member(columns.username);
    // A row holds a username, a password or both (rule 122): a site with no password is a login too, but only when the file holds none for
    // it. A row whose file holds a `pwd` form field it didn't take (two that differ, or one in a column that isn't the repeating one) is
    // `unreadable`, never a login that has lost its password.
    let withheld = password.is_empty() && !username.is_empty() && (cells.withheld || columns.form_field.is_some_and(|column| !member(Some(column)).is_empty()));
    let readable = (password.is_empty() || vault_text(password, 1024, Lines::Refused)) && (username.is_empty() || vault_text(username, 1024, Lines::Refused));
    if !readable || withheld || (password.is_empty() && username.is_empty()) {
        return Row::LeftOut(|counts| &mut counts.unreadable);
    }
    let host = origin.strip_prefix("https://").and_then(|rest| rest.split(':').next()).unwrap_or_default();
    if never_fill.iter().any(|listed| host == *listed || host.strip_suffix(listed).is_some_and(|before| before.ends_with('.'))) {
        return Row::LeftOut(|counts| &mut counts.never_fill);
    }
    let given_title = member(columns.title);
    let title = Some(given_title).filter(|title| vault_text(title, 200, Lines::Refused)).map(String::from);
    let note = Zeroizing::new(member(columns.note).replace("\r\n", "\n"));
    let note = vault_text(&note, 10_000, Lines::Allowed).then_some(note);
    // Every key the row holds, each once: the key columns', the form fields' and a key URI written in the note.
    let mut keys: Vec<Zeroizing<String>> = Vec::new();
    for at in &columns.keys {
        add_key(&mut keys, trimmed(member(Some(*at))));
    }
    // A column named like a key's holds one only where its text is written as one; else the text goes nowhere, and is counted (rule 191).
    let mut named_left = 0usize;
    for at in &columns.named {
        let value = trimmed(member(Some(*at)));
        if reads_as_key(value) {
            add_key(&mut keys, value);
        } else {
            named_left = named_left.saturating_add(usize::from(!value.is_empty()));
        }
    }
    for word in note.iter().flat_map(|note| note_keys(note)) {
        add_key(&mut keys, word);
    }
    for key in &cells.form_keys {
        add_key(&mut keys, key);
    }
    // The text that goes nowhere (rule 193, `fields`): a column of a login's content the login has no place for, a form field that is neither
    // the username, the password nor a key, and a title or a note that is not a vault item's.
    let mut left =
        columns.content.iter().filter(|at| !trimmed(member(Some(**at))).is_empty()).count().saturating_add(cells.unplaced).saturating_add(named_left);
    left = left.saturating_add(usize::from(!trimmed(given_title).is_empty() && title.is_none()));
    left = left.saturating_add(usize::from(!trimmed(member(columns.note)).is_empty() && note.is_none()));
    let left = u64::try_from(left).unwrap_or(u64::MAX);
    Row::Login { origin, username: Zeroizing::new(String::from(username)), password: Zeroizing::new(String::from(password)), title, note, keys, left }
}

/// The records from `at` to the file's end, and how many there are: rule 190's errors apply to all of them, but only one past [`ROWS`] is kept,
/// which is enough to say there are too many, so a file of empty lines holds no more than that.
pub(crate) fn read_rows(text: &str, mut at: usize, shape: Shape) -> Result<(Vec<Cells>, usize)> {
    let (mut rows, mut count) = (Vec::new(), 0usize);
    while at < text.len() {
        let (cells, next) = record(text, at, shape)?;
        count = count.saturating_add(1);
        if count <= ROWS.saturating_add(1) {
            rows.push(cells);
        }
        at = next;
    }
    Ok((rows, count))
}

/// A login's contents as a vault item's (rule 122) from a row: its one origin, and its password, username, title and note where it has them.
fn login_item(origin: &str, username: &str, password: &str, title: Option<&str>, note: Option<&str>) -> Result<Map> {
    let mut login = Map::new().with("origins", Value::Array(alloc::vec![Value::text(origin)]))?;
    if !password.is_empty() {
        login.insert("password", Value::text(password))?;
    }
    if !username.is_empty() {
        login.insert("username", Value::text(username))?;
    }
    if let Some(title) = title {
        login.insert("title", Value::text(title))?;
    }
    if let Some(note) = note {
        login.insert("note", Value::text(note))?;
    }
    Ok(login)
}

/// A seed's contents (rule 174) from a row's key: the login's origin, the secret, hash, length and step, the issuer and account the key names
/// (the login's username when it names none) and the login's title.
fn seed_item(origin: &str, username: &str, title: Option<&str>, read: &otp::KeyUri) -> Result<Map> {
    let mut found = Map::new()
        .with("origins", Value::Array(alloc::vec![Value::text(origin)]))?
        .with("secret", Value::bytes(&read.secret))?
        .with("algorithm", Value::text(read.hash.name()))?
        .with("digits", Value::Int(i64::from(read.digits)))?
        .with("period", Value::Int(i64::from(read.period)))?;
    if let Some(issuer) = &read.issuer {
        found.insert("issuer", Value::text(issuer))?;
    }
    match (&read.username, username.is_empty()) {
        (Some(account), _) => found.insert("username", Value::text(account))?,
        (None, false) => found.insert("username", Value::text(username))?,
        (None, true) => {}
    }
    if let Some(title) = title {
        found.insert("title", Value::text(title))?;
    }
    Ok(found)
}

/// The stored logins of one account (an origin and a username): the vault's, as indexes into `held`, and those the file has given so far, as
/// indexes into `Imported::logins`.
#[derive(Default)]
struct Account {
    held: Vec<usize>,
    made: Vec<usize>,
}

/// What a row can add to a login that holds `have` already, by value (rule 192, step 6): `Clash` where its password or its note is another
/// than the login's, so it can't be the same login; `Same` where it adds nothing; else `Adds`. A password or note the row lacks adds nothing.
#[derive(PartialEq, Eq)]
enum Fit {
    Clash,
    Same,
    Adds,
}

fn fit(have: Stored<'_>, password: &str, note: Option<&str>) -> Fit {
    let mut adds = false;
    if !password.is_empty() {
        match have.password {
            Some(held) if held == password => {}
            Some(_) => return Fit::Clash,
            None => adds = true,
        }
    }
    if let Some(note) = note {
        match have.note {
            Some(held) if held == note => {}
            Some(_) => return Fit::Clash,
            None => adds = true,
        }
    }
    if adds { Fit::Adds } else { Fit::Same }
}

/// A member of a login an import made, as text.
fn text_of<'a>(login: &'a Map, name: &str) -> Option<&'a str> {
    login.get(name).and_then(Value::as_text)
}

/// What the vault's held login `at` holds now: what its record held, with the password (and note) the file has given it so far.
fn held_now<'a>(held: &'a [Held<'_>], passwords: &'a [ImportedPassword], given: &BTreeMap<&str, usize>, at: usize) -> Option<Stored<'a>> {
    let login = held.get(at)?;
    let stored = login.stored?;
    match login.record.and_then(|record| given.get(record.id)).and_then(|index| passwords.get(*index)) {
        Some(each) => {
            Some(Stored { password: Some(each.password.as_str()), note: each.note.as_deref().map(String::as_str).or(stored.note), title: stored.title })
        }
        None => Some(stored),
    }
}

/// How a row stands against the stored logins of its account (rule 192, step 6).
enum Choice {
    /// It adds nothing to the vault's login `held`.
    HeldHas(usize),
    /// It adds nothing to the file's login `made`, but perhaps its keys.
    MadeHas(usize),
    /// It adds a password, a note or a title to the file's login `made`.
    Merge(usize),
    /// It gives the vault's login `held`, which has none, a password.
    Restore(usize),
}

/// Gives the file's login `login` each of `keys` it has not got, as seeds: how many did not read.
fn attach_keys(
    imported: &mut Imported,
    have: &mut [Vec<Zeroizing<String>>],
    login: usize,
    origin: &str,
    username: &str,
    keys: &[Zeroizing<String>],
) -> Result<()> {
    for key in keys {
        let Some(kept) = have.get_mut(login) else { return Err(Code::Internal) };
        if kept.iter().any(|each| each.as_str() == key.as_str()) {
            continue;
        }
        kept.push(Zeroizing::new(String::from(key.as_str())));
        let Ok(read) = otp::from_uri(key) else {
            imported.counts.codes_unreadable = imported.counts.codes_unreadable.saturating_add(1);
            continue;
        };
        let title = imported.logins.get(login).and_then(|made| text_of(made, "title")).map(String::from);
        let found = seed_item(origin, username, title.as_deref(), &read)?;
        imported.seeds.push(ImportedSeed { contents: found, login });
        imported.counts.codes = imported.counts.codes.saturating_add(1);
    }
    Ok(())
}

/// What the vault holds and the file has given so far, which a row is compared with.
struct Candidates<'a, 'b> {
    held: &'a [Held<'b>],
    imported: &'a Imported,
    given: &'a BTreeMap<&'a str, usize>,
}

/// Which stored login a row goes to, and whether a stored login of the account has another password than the row's, and whether one has it.
struct Chosen {
    choice: Option<Choice>,
    differs: bool,
    agrees: bool,
    /// Whether the account has a stored login the row was compared with.
    shared: bool,
}

/// Picks the first stored login of the account that holds everything the row carries, or takes what it adds: the vault's, then the file's.
fn choose(account: &Account, seen: &Candidates<'_, '_>, password: &str, note_text: Option<&str>, title_text: Option<&str>) -> Chosen {
    let Candidates { held, imported, given } = *seen;
    let mut choice = None;
    // Whether a stored login has another password than the row's, and whether one has the row's.
    let (mut differs, mut agrees, mut shared) = (false, false, false);
    // A login the vault holds that has it all comes before one a password could be given to, whichever the vault lists first.
    let mut restore = None;
    for &at in &account.held {
        let Some(now) = held_now(held, &imported.passwords, given, at) else { continue };
        shared = true;
        differs |= !password.is_empty() && now.password.is_some_and(|stored| stored != password);
        agrees |= !password.is_empty() && now.password == Some(password);
        match fit(now, password, note_text) {
            Fit::Clash => {}
            Fit::Same => {
                choice = Some(Choice::HeldHas(at));
                break;
            }
            Fit::Adds => {
                let restorable = !password.is_empty()
                    && held.get(at).is_some_and(|login| !login.has_password && login.record.is_some_and(|record| !given.contains_key(record.id)));
                if restorable && restore.is_none() {
                    restore = Some(at);
                }
            }
        }
    }
    if choice.is_none() {
        choice = restore.map(Choice::Restore);
    }
    if choice.is_none() {
        for &at in &account.made {
            let Some(login) = imported.logins.get(at) else { continue };
            let now = Stored { password: text_of(login, "password"), note: text_of(login, "note"), title: text_of(login, "title") };
            let titled = title_text.is_some() && now.title.is_none();
            shared = true;
            differs |= !password.is_empty() && now.password.is_some_and(|stored| stored != password);
            agrees |= !password.is_empty() && now.password == Some(password);
            match fit(now, password, note_text) {
                Fit::Clash => {}
                Fit::Same if !titled => {
                    choice = Some(Choice::MadeHas(at));
                    break;
                }
                Fit::Same | Fit::Adds => {
                    choice = Some(Choice::Merge(at));
                    break;
                }
            }
        }
    }
    Chosen { choice, differs, agrees, shared }
}

/// Reads an export file (operation `import_logins`, rules 190 to 193): `never_fill` the hosts the person never fills, `held` the logins the
/// vault holds.
///
/// # Errors
/// [`Code::InvalidObject`] for `never_fill` holding anything but hosts or `held` an origin that isn't one, or a login with no password and no
/// record; then, in this order, a file over [`LIMIT`], `too_large`; not UTF-8, or a quoted field that never closes or is followed by more,
/// `invalid_object`; a header of no format, `invalid_object`; more than [`ROWS`] records after it, `too_large`.
pub fn import_logins(data: &[u8], never_fill: &[&str], held: &[Held<'_>]) -> Result<Imported> {
    if !never_fill.iter().all(|host| is_host_text(host)) || !held.iter().all(Held::is_valid) {
        return Err(Code::InvalidObject);
    }
    if data.len() > LIMIT {
        return Err(Code::TooLarge);
    }
    let text = core::str::from_utf8(data).map_err(|_| Code::InvalidObject)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    // The header is read whole, and decides how wide a row is and whether its last column repeats, so the rows are read as they are kept.
    let (names, at) =
        if text.is_empty() { (Vec::new(), 0) } else { record(text, 0, Shape { width: usize::MAX, search: None }).map(|(cells, at)| (cells.fields, at))? };
    let header: Vec<String> = names.iter().map(|name| trimmed(name).to_ascii_lowercase()).collect();
    let layout = columns(&header).ok_or(Code::InvalidObject)?;
    // Where a row's form fields are looked at for a password: only in a format with a repeating column, and only when it names a username and
    // a password column.
    let search = if layout.repeating { layout.username.zip(layout.password) } else { None };
    let shape = Shape { width: if layout.repeating { header.len().saturating_sub(1) } else { header.len() }, search };
    let (rows, count) = read_rows(text, at, shape)?;
    if count > ROWS {
        return Err(Code::TooLarge);
    }
    // Each account the vault holds, and the file has given so far: a row is compared with them by value (rule 192, step 6).
    let mut accounts: BTreeMap<(String, String), Account> = BTreeMap::new();
    for (at, login) in held.iter().enumerate() {
        accounts.entry((String::from(login.origin), String::from(login.username))).or_default().held.push(at);
    }
    // The held logins the file has given a password, by record, with the index of the password in `Imported::passwords`.
    let mut given: BTreeMap<&str, usize> = BTreeMap::new();
    // The keys each login the file gave has had so far.
    let mut have: Vec<Vec<Zeroizing<String>>> = Vec::new();
    let mut imported = Imported { logins: Vec::new(), passwords: Vec::new(), seeds: Vec::new(), counts: Counts::default() };
    for row in rows.iter().filter(|row| !row.is_empty()) {
        imported.counts.rows = imported.counts.rows.saturating_add(1);
        let (origin, username, password, title, note, keys, left) = match read_row(row, header.len(), &layout, never_fill) {
            Row::LeftOut(count) => {
                let counted = count(&mut imported.counts);
                *counted = counted.saturating_add(1);
                continue;
            }
            Row::Login { origin, username, password, title, note, keys, left } => (origin, username, password, title, note, keys, left),
        };
        let (note_text, title_text) = (note.as_deref().map(String::as_str), title.as_deref());
        let account = accounts.entry((origin.clone(), String::from(username.as_str()))).or_default();
        let Chosen { choice, differs, agrees, shared } =
            choose(account, &Candidates { held, imported: &imported, given: &given }, password.as_str(), note_text, title_text);
        // A title that is not the login's is text that goes nowhere (counted below); a title the file's login lacks is given it.
        let mut left = left;
        match choice {
            Some(Choice::HeldHas(at)) => {
                let now = held_now(held, &imported.passwords, &given, at);
                left = left.saturating_add(u64::from(title_text.is_some() && now.and_then(|now| now.title) != title_text));
                // The login holds all the row has: from the vault as it was, or only since an earlier row of this file gave it a password.
                let given_already = held.get(at).and_then(|login| login.record).is_some_and(|record| given.contains_key(record.id));
                let count = if given_already { &mut imported.counts.repeated } else { &mut imported.counts.duplicate };
                *count = count.saturating_add(1);
                imported.counts.codes_skipped = imported.counts.codes_skipped.saturating_add(u64::from(!keys.is_empty()));
            }
            Some(Choice::Restore(at)) => {
                let now = held_now(held, &imported.passwords, &given, at);
                left = left.saturating_add(u64::from(title_text.is_some() && now.and_then(|now| now.title) != title_text));
                let record = held.get(at).and_then(|login| login.record).ok_or(Code::Internal)?;
                let note = note_text.filter(|_| now.is_some_and(|now| now.note.is_none())).map(|note| Zeroizing::new(String::from(note)));
                given.insert(record.id, imported.passwords.len());
                imported.passwords.push(ImportedPassword { held: at, password: Zeroizing::new(String::from(password.as_str())), note });
                imported.counts.restored = imported.counts.restored.saturating_add(1);
                imported.counts.codes_skipped = imported.counts.codes_skipped.saturating_add(u64::from(!keys.is_empty()));
            }
            Some(Choice::MadeHas(at) | Choice::Merge(at)) => {
                let merged = matches!(choice, Some(Choice::Merge(_)));
                if merged {
                    imported.counts.merged = imported.counts.merged.saturating_add(1);
                    let login = imported.logins.get_mut(at).ok_or(Code::Internal)?;
                    if text_of(login, "password").is_none() && !password.is_empty() {
                        login.insert("password", Value::text(&password))?;
                    }
                    if let (None, Some(note)) = (text_of(login, "note"), note_text) {
                        login.insert("note", Value::text(note))?;
                    }
                    if let (None, Some(title)) = (text_of(login, "title"), title_text) {
                        login.insert("title", Value::text(title))?;
                    }
                } else {
                    imported.counts.repeated = imported.counts.repeated.saturating_add(1);
                }
                let kept = imported.logins.get(at).and_then(|login| text_of(login, "title"));
                left = left.saturating_add(u64::from(title_text.is_some() && kept != title_text));
                attach_keys(&mut imported, &mut have, at, &origin, &username, &keys)?;
            }
            None => {
                let login = login_item(&origin, &username, &password, title_text, note_text)?;
                imported.logins.push(login);
                have.push(Vec::new());
                let at = imported.logins.len().saturating_sub(1);
                account.made.push(at);
                imported.counts.logins = imported.counts.logins.saturating_add(1);
                // A login of its own for an account that has others: another password is a second password, and else another note.
                let second_password = differs && !agrees;
                imported.counts.second_password = imported.counts.second_password.saturating_add(u64::from(second_password));
                imported.counts.second_note = imported.counts.second_note.saturating_add(u64::from(shared && !second_password));
                attach_keys(&mut imported, &mut have, at, &origin, &username, &keys)?;
            }
        }
        imported.counts.fields = imported.counts.fields.saturating_add(left);
    }
    imported.counts.no_password = u64::try_from(imported.logins.iter().filter(|login| text_of(login, "password").is_none()).count()).unwrap_or(u64::MAX);
    Ok(imported)
}
