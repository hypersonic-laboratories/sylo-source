//! The ops that run through one of the host's own scripts: Notes, Mail and Messages through their scripting, Calendar and Contacts through
//! the system's own stores, and the text recognition `look` asks for. The scripts are fixed text compiled into the app (`scripts/`), named only by `ScriptId`; a call
//! reaches one as JSON on its standard input, built here from the call's checked arguments, and never as script text or an argument on
//! a command line. Pure: what each script is sent, and how what it printed is read, strictly, into a result. Whatever a script printed is
//! what an app holds, so it goes into a result as read text; only an id or a time whose shape was checked here goes in whole.

use serde_json::{Map, Value, json};

use super::chats;
use super::gate::Item;
use super::ops::{Code, Names};
use super::redact::{Listed, ResultText};

/// The host's scripts. There is no other way to name one, and none takes its text from anywhere but this app.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ScriptId {
    /// Text recognition on a picture the host took.
    Ocr,
    Notes,
    Calendar,
    /// The text of a PDF in a folder the person chose, through PDFKit.
    Pdf,
    Mail,
    /// Messages' chats and sends, through its scripting. Its history is read from its store instead (`chats`).
    Messages,
    /// The person's contacts, through the system's contact store.
    Contacts,
}

impl ScriptId {
    pub const ALL: [Self; 7] = [Self::Ocr, Self::Notes, Self::Calendar, Self::Pdf, Self::Mail, Self::Messages, Self::Contacts];

    /// The script's text, as compiled in.
    pub const fn source(self) -> &'static str {
        match self {
            Self::Ocr => include_str!("scripts/ocr.js"),
            Self::Notes => include_str!("scripts/notes.js"),
            Self::Calendar => include_str!("scripts/calendar.js"),
            Self::Pdf => include_str!("scripts/pdf.js"),
            Self::Mail => include_str!("scripts/mail.js"),
            Self::Messages => include_str!("scripts/messages.js"),
            Self::Contacts => include_str!("scripts/contacts.js"),
        }
    }
}

/// Why a script did nothing, as it said itself or as its output couldn't be read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum No {
    /// Nothing by that id or name.
    NotFound,
    /// A permission of the system's is missing: `automation`, `calendars` or `contacts`.
    Permission(&'static str),
    /// The calendar an event is in takes no changes.
    ReadOnly,
    /// The note holds more than plain text, which writing it back would flatten.
    Formatted,
    /// The item is no longer what the host looked at, so nothing was changed.
    Changed,
    Failed,
}

impl No {
    /// The code a call ends with, and the permission it names.
    pub const fn code(self) -> (Code, Option<&'static str>) {
        match self {
            Self::NotFound => (Code::NotFound, None),
            Self::Permission(detail) => (Code::NeedsPermission, Some(detail)),
            Self::ReadOnly => (Code::NotAllowed, Some("read_only")),
            Self::Formatted => (Code::NotAllowed, Some("formatted")),
            Self::Changed | Self::Failed => (Code::Failed, None),
        }
    }
}

/// What a script printed, read strictly: one JSON object holding `ok` with what it found or did, or `no` with one of the reasons above.
/// Anything else is a failure, never a result.
pub fn reply(printed: &str) -> Result<Value, No> {
    let printed = printed.strip_suffix('\n').unwrap_or(printed);
    let Ok(Value::Object(mut members)) = serde_json::from_str::<Value>(printed) else { return Err(No::Failed) };
    if members.len() != 1 {
        return Err(No::Failed);
    }
    if let Some(found) = members.remove("ok") {
        return Ok(found);
    }
    Err(match members.get("no").and_then(Value::as_str) {
        Some("not_found") => No::NotFound,
        Some("automation") => No::Permission("automation"),
        Some("calendars") => No::Permission("calendars"),
        Some("contacts") => No::Permission("contacts"),
        Some("read_only") => No::ReadOnly,
        Some("changed") => No::Changed,
        _ => No::Failed,
    })
}

// An id as a later call can name it back (the spec's `id` type): anything else an app gave isn't passed on as one.
fn is_id(text: &str) -> bool {
    (1..=254).contains(&text.len()) && text.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

// `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM`, as the scripts write a day or a minute on the Mac's clock: digits in their places and nothing else.
fn is_time(text: &str) -> bool {
    let shape: &[u8] = match text.len() {
        10 => b"dddd-dd-dd",
        16 => b"dddd-dd-ddTdd:dd",
        _ => return false,
    };
    text.bytes().zip(shape).all(|(byte, shape)| if *shape == b'd' { byte.is_ascii_digit() } else { byte == *shape })
}

/// Text an app holds, on one line between quotes, a quote or a backslash in it escaped.
pub fn quoted(text: &str) -> String {
    let mut shown = String::from("\"");
    for c in text.chars() {
        match c {
            '"' | '\\' => {
                shown.push('\\');
                shown.push(c);
            }
            c if c.is_control() || matches!(c, '\u{2028}' | '\u{2029}') => shown.push(' '),
            c => shown.push(c),
        }
    }
    shown.push('"');
    shown
}

fn member<'a>(found: &'a Value, name: &str) -> Option<&'a str> {
    found.get(name).and_then(Value::as_str)
}

// The arguments named, each under its own name, for the script to read: only what the call's checked arguments hold.
fn with(action: &str, args: &Map<String, Value>, names: &[&str]) -> Value {
    let mut input = Map::new();
    input.insert(String::from("do"), json!(action));
    for name in names {
        if let Some(value) = args.get(*name) {
            input.insert(String::from(*name), value.clone());
        }
    }
    Value::Object(input)
}

/// A note's text as the HTML Notes takes: every character that means something in HTML escaped, and each line a block of its own, so
/// nothing in the text is read as markup.
pub fn html(text: &str) -> String {
    let mut html = String::new();
    for line in text.split('\n') {
        html.push_str("<div>");
        if line.is_empty() {
            html.push_str("<br>");
        }
        escape(line, &mut html);
        html.push_str("</div>");
    }
    html
}

fn escape(text: &str, html: &mut String) {
    for c in text.chars() {
        match c {
            '&' => html.push_str("&amp;"),
            '<' => html.push_str("&lt;"),
            '>' => html.push_str("&gt;"),
            '"' => html.push_str("&quot;"),
            '\'' => html.push_str("&#39;"),
            '\t' => html.push_str("&#9;"),
            c => html.push(c),
        }
    }
}

/// `notes_search`: what the Notes script is sent.
pub fn notes_search(args: &Map<String, Value>) -> Value {
    with("search", args, &["query", "limit"])
}

/// `notes_read`, and the look for a note before one is added to (`appendable`) or deleted (`find`).
pub fn notes_item(action: &str, args: &Map<String, Value>) -> Value {
    with(action, args, &["id"])
}

/// What the look for the item a call's `id` names found: the item, for an Ask to name, and what the change is bound to. The script
/// that changes is sent `expect`, and changes nothing when the item no longer matches it.
#[derive(Clone, Debug, PartialEq)]
pub struct Looked {
    pub item: Item,
    expect: Value,
}

impl Looked {
    /// A look that found `item` and binds the change to `expect`.
    pub const fn new(item: Item, expect: Value) -> Self {
        Self { item, expect }
    }

    /// What the change is bound to.
    pub const fn expected(&self) -> &Value {
        &self.expect
    }
}

/// The note a look found, read strictly. With `appending`, only a note whose text the host can write back exactly: `Formatted` for
/// any other. `None` when what the script printed isn't a note.
pub fn note_looked(found: &Value, appending: bool) -> Option<Result<Looked, No>> {
    let (title, folder) = (member(found, "title")?, member(found, "folder")?);
    let item = Item { names: Names::Note, title: String::from(title), holder: String::from(folder), when: None };
    if !appending {
        return Some(Ok(Looked { item, expect: json!({"title": title}) }));
    }
    let (body, text, attachments) = (member(found, "body")?, member(found, "text")?, found.get("attachments")?.as_u64()?);
    if attachments > 0 || !writes_back(body, text) {
        return Some(Err(No::Formatted));
    }
    Some(Ok(Looked { item, expect: json!({"title": title, "body": body}) }))
}

/// The tags a note of plain paragraphs is made of, as Notes gives its body: a block, a line break, and the title's own style.
const PLAIN_TAGS: [&str; 6] = ["<div>", "</div>", "<br>", "<br/>", "<h1>", "</h1>"];

/// Whether a note's body is one the host can write back exactly: nothing but plain paragraphs and line breaks under its title. Notes
/// gives a checklist as a plain list, and a table, a link, a style or a picture each as markup of its own, and takes back less than it
/// gives; so any tag but a block, a line break and the title's, any attribute, and any text the body doesn't account for, is a note
/// that isn't written back. `text` is the note's plain text as Notes gives it, which must say the same as the body does.
pub fn writes_back(body: &str, text: &str) -> bool {
    let mut lines = vec![String::new()];
    let mut open: Vec<&str> = Vec::new();
    let mut titled = false;
    let mut rest = body;
    while let Some(at) = rest.find('<') {
        push_text(&mut lines, &rest[..at]);
        let Some(tag) = PLAIN_TAGS.iter().find(|tag| rest[at..].starts_with(**tag)) else { return false };
        match *tag {
            "<div>" => open.push("div"),
            "<h1>" => {
                // The title's style, once, and only on the note's first line.
                if titled || lines.iter().any(|line| !line.trim().is_empty()) {
                    return false;
                }
                titled = true;
                open.push("h1");
            }
            "</div>" | "</h1>" => {
                // What closes is what was opened last.
                let closed = open.pop();
                if closed != Some(&tag[2..tag.len() - 1]) {
                    return false;
                }
            }
            _ => {}
        }
        lines.push(String::new());
        rest = &rest[at + tag.len()..];
    }
    push_text(&mut lines, rest);
    if !open.is_empty() {
        return false;
    }
    // A picture, a drawing or a table in the middle of text stands in the plain text as one character that shows nothing.
    if text.contains('\u{fffc}') {
        return false;
    }
    let of_body = said(lines.iter().map(String::as_str));
    let of_text = said(text.split(['\n', '\r', '\u{2028}', '\u{2029}']));
    // A tag or a mention is a link Notes makes of a word, which its body gives as the word alone.
    let linked = |line: &String| line.split(' ').any(|word| word.len() > 1 && word.starts_with(['#', '@']));
    of_body == of_text && !of_body.iter().any(linked)
}

// What lines say, whatever the space between and around their words: the lines that say nothing are left out.
fn said<'a>(lines: impl Iterator<Item = &'a str>) -> Vec<String> {
    lines.map(|line| line.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|line| !line.is_empty()).collect()
}

// Text between two tags, with the few characters HTML writes by name decoded, added to the line it is on.
fn push_text(lines: &mut [String], html: &str) {
    let Some(line) = lines.last_mut() else { return };
    let mut rest = html;
    while let Some(at) = rest.find('&') {
        line.push_str(&rest[..at]);
        let named = [("&amp;", '&'), ("&lt;", '<'), ("&gt;", '>'), ("&quot;", '"'), ("&#39;", '\''), ("&apos;", '\''), ("&nbsp;", ' '), ("&#9;", '\t')];
        match named.iter().find(|(name, _)| rest[at..].starts_with(name)) {
            Some((name, c)) => {
                line.push(*c);
                rest = &rest[at + name.len()..];
            }
            None => {
                line.push('&');
                rest = &rest[at + 1..];
            }
        }
    }
    line.push_str(rest);
}

/// The look for the folder a new note goes in, before it is added.
pub fn notes_folder(args: &Map<String, Value>) -> Value {
    with("folder", args, &["folder"])
}

/// `notes_add`: the title as the note's first line, then the text, both as escaped HTML.
pub fn notes_add(args: &Map<String, Value>) -> Value {
    let text = |name: &str| args.get(name).and_then(Value::as_str).unwrap_or_default();
    let mut body = String::from("<div><h1>");
    escape(text("title"), &mut body);
    body.push_str("</h1></div>");
    body.push_str(&html(text("text")));
    let mut input = with("add", args, &["folder"]);
    input["html"] = json!(body);
    input
}

/// `notes_append`: the text as escaped HTML, for the end of the note the look found, and only while it holds what the look read.
pub fn notes_append(args: &Map<String, Value>, looked: &Looked) -> Value {
    let mut input = with("append", args, &["id"]);
    input["html"] = json!(html(args.get("text").and_then(Value::as_str).unwrap_or_default()));
    input["expect"] = looked.expect.clone();
    input
}

/// `notes_delete`: the note the look found, and only while it still has the title the look read.
pub fn notes_delete(args: &Map<String, Value>, looked: &Looked) -> Value {
    let mut input = with("delete", args, &["id"]);
    input["expect"] = looked.expect.clone();
    input
}

/// `notes_search`'s result: each note's id, title, folder and when it last changed. No note's text.
pub fn notes_found(found: &Value) -> Option<ResultText> {
    let notes = found.get("notes")?.as_array()?;
    let mut lines = Vec::new();
    for note in notes {
        let (id, title, folder, changed) = (member(note, "id")?, member(note, "title")?, member(note, "folder")?, member(note, "changed")?);
        // A note whose id a later call couldn't name back, or whose time isn't one, isn't listed.
        if is_id(id) && is_time(changed) {
            lines.push(Listed { before: format!("{id} "), read: format!("{} in {}", quoted(title), quoted(folder)), after: format!(", changed {changed}") });
        }
    }
    let mut text = ResultText::new();
    text.read(if lines.is_empty() { "No note holds that text.\n" } else { "Notes, last changed first:\n" }).list(&lines);
    Some(text)
}

/// `notes_read`'s result: the note's title, folder and text.
pub fn notes_text(found: &Value) -> Option<ResultText> {
    let mut text = ResultText::new();
    text.read("Title: ")
        .read(&quoted(member(found, "title")?))
        .read("\nFolder: ")
        .read(&quoted(member(found, "folder")?))
        .read("\n\n")
        .read(member(found, "text")?);
    Some(text)
}

/// `notes_add`'s result: the new note's id.
pub fn notes_added(found: &Value) -> Option<ResultText> {
    let id = member(found, "id")?;
    let mut text = ResultText::new();
    if is_id(id) {
        text.read("Added the note ").id(id);
    } else {
        text.read("Added the note. Search for it to get its id.");
    }
    Some(text)
}

/// The result of adding to a note, or deleting one: a line that names it.
pub fn notes_done(found: &Value, deleted: bool) -> Option<ResultText> {
    let mut text = ResultText::new();
    let title = quoted(member(found, "title")?);
    if deleted {
        text.read("Moved the note ").read(&title).read(" to Recently Deleted.");
    } else {
        text.read("Added the text to the end of the note ").read(&title).read(".");
    }
    Some(text)
}

/// The id the host gives one event: when it starts, in seconds since 1970, then the id the system's event store has for it. Every
/// occurrence of an event that repeats shares the store's id, so its start says which one a later call means.
fn event_id(event: &Value) -> Option<String> {
    let id = format!("{}@{}", event.get("at")?.as_i64()?, member(event, "key")?);
    is_id(&id).then_some(id)
}

/// An event's id taken apart for the Calendar script: `None` for an id the host never gave.
fn event_named(args: &Map<String, Value>) -> Option<(i64, &str)> {
    let (at, key) = args.get("id")?.as_str()?.split_once('@')?;
    let plain = !at.is_empty() && at.len() <= 12 && at.strip_prefix('-').unwrap_or(at).bytes().all(|byte| byte.is_ascii_digit());
    Some((at.parse().ok().filter(|_| plain)?, key)).filter(|(_, key)| !key.is_empty())
}

/// `calendar_list`: what the Calendar script is sent.
pub fn calendar_list(args: &Map<String, Value>) -> Value {
    with("list", args, &["from", "days", "calendar"])
}

/// The look for the calendar a new event goes in, before it is added.
pub fn calendar_writable(args: &Map<String, Value>) -> Value {
    with("writable", args, &["calendar"])
}

/// `calendar_add`: what the Calendar script is sent.
pub fn calendar_add(args: &Map<String, Value>) -> Value {
    with("add", args, &["title", "start", "minutes", "all-day", "place", "note", "calendar"])
}

/// What the Calendar script is sent to find the event a call's `id` names: `None` when the host never gave that id.
pub fn calendar_find(args: &Map<String, Value>) -> Option<Value> {
    let (at, key) = event_named(args)?;
    Some(json!({"do": "find", "at": at, "key": key}))
}

/// What the Calendar script is sent to change or remove the event the look found, and only while it still has the title and the times
/// the look read: `None` when the host never gave that id.
pub fn calendar_item(action: &str, args: &Map<String, Value>, looked: &Looked) -> Option<Value> {
    let (at, key) = event_named(args)?;
    let mut input = with(action, args, &["title", "start", "minutes", "place", "note"]);
    input["at"] = json!(at);
    input["key"] = json!(key);
    input["expect"] = looked.expect.clone();
    Some(input)
}

/// The event a look found, read strictly: its title, when it is and its calendar, for an Ask to name. `None` when what the script
/// printed isn't an event.
pub fn event_looked(found: &Value) -> Option<Looked> {
    let (title, calendar, start, end) = (member(found, "title")?, member(found, "calendar")?, member(found, "start")?, member(found, "end")?);
    let when = event_when(found)?;
    let item = Item { names: Names::Event, title: String::from(title), holder: String::from(calendar), when: Some(when) };
    Some(Looked { item, expect: json!({"title": title, "start": start, "end": end}) })
}

// `14 October 2026` is the Mac's to say in its language; the host says a day and a minute the one way that reads the same everywhere:
// `2026-10-14, 09:30 to 10:15`, `2026-10-14 09:30 to 2026-10-15 01:00`, or `2026-10-14, all day`.
fn event_when(event: &Value) -> Option<String> {
    let (start, end) = (member(event, "start")?, member(event, "end")?);
    if !is_time(start) || !is_time(end) || start.len() != end.len() {
        return None;
    }
    Some(match (event.get("allDay")?.as_bool()?, start.split_once('T'), end.split_once('T')) {
        (true, None, None) if start == end => format!("{start}, all day"),
        (true, None, None) => format!("{start} to {end}, all day"),
        (false, Some((day, from)), Some((last, to))) if day == last => format!("{day}, {from} to {to}"),
        (false, Some((day, from)), Some((last, to))) => format!("{day} {from} to {last} {to}"),
        _ => return None,
    })
}

// `2026-10-14T09:30 to 2026-10-14T10:15`, or `2026-10-14 all day`: an event's times as the script wrote them, each checked to be one.
fn event_times(event: &Value) -> Option<String> {
    let (start, end) = (member(event, "start")?, member(event, "end")?);
    if !is_time(start) || !is_time(end) {
        return None;
    }
    Some(match (event.get("allDay")?.as_bool()?, start == end) {
        (true, true) => format!("{start} all day"),
        (true, false) => format!("{start} to {end} all day"),
        (false, _) => format!("{start} to {end}"),
    })
}

/// `calendar_list`'s result: each event's id, start and end, then its title, calendar and place.
pub fn calendar_found(found: &Value) -> Option<ResultText> {
    let events = found.get("events")?.as_array()?;
    let mut lines = Vec::new();
    for event in events {
        let (title, calendar, place) = (member(event, "title")?, member(event, "calendar")?, member(event, "place")?);
        let times = event_times(event)?;
        // An event whose id a later call couldn't name back is still listed, without one.
        let id = event_id(event).unwrap_or_else(|| String::from("(no id)"));
        let place = if place.trim().is_empty() { String::new() } else { format!(" at {}", quoted(place)) };
        lines.push(Listed { before: format!("{id} {times} "), read: format!("{} in {}{place}", quoted(title), quoted(calendar)), after: String::new() });
    }
    let mut text = ResultText::new();
    text.read(if lines.is_empty() { "No events on those days.\n" } else { "Events, each with its id, start and end:\n" }).list(&lines);
    if found.get("more")?.as_bool()? {
        text.read("[more not shown]\n");
    }
    Some(text)
}

/// `calendar_add`'s result: the new event's id.
pub fn calendar_added(found: &Value) -> Option<ResultText> {
    let mut text = ResultText::new();
    text.read("Added the event ").id(&event_id(found)?);
    Some(text)
}

/// `calendar_change`'s result: the event's id from now on, which holds its start, and its times.
pub fn calendar_changed(found: &Value) -> Option<ResultText> {
    let mut text = ResultText::new();
    text.read("Changed the event ")
        .read(&quoted(member(found, "title")?))
        .read(". Its id is now ")
        .id(&event_id(found)?)
        .read(", ")
        .id(&event_times(found)?)
        .read(".");
    Some(text)
}

/// `calendar_delete`'s result: a line that names the event.
pub fn calendar_removed(found: &Value) -> Option<ResultText> {
    let mut text = ResultText::new();
    text.read("Removed the event ").read(&quoted(member(found, "title")?)).read(" from its calendar.");
    Some(text)
}

/// `mail_search`: what the Mail script is sent.
pub fn mail_search(args: &Map<String, Value>) -> Value {
    with("search", args, &["query", "mailbox", "days", "limit"])
}

/// `mail_read`: what the Mail script is sent.
pub fn mail_read(args: &Map<String, Value>) -> Value {
    with("read", args, &["id"])
}

/// What a draft or a send checks first: that Mail has an account to send from.
pub fn mail_ready() -> Value {
    json!({"do": "ready"})
}

/// `mail_draft` and `mail_send`: the message made of the call's own arguments, the very ones its Ask showed (rule 39).
pub fn mail_message(action: &str, args: &Map<String, Value>) -> Value {
    with(action, args, &["to", "cc", "subject", "body"])
}

/// `mail_search`'s result: each message's id, date, sender and subject, newest first. No message's text.
pub fn mail_found(found: &Value) -> Option<ResultText> {
    let messages = found.get("messages")?.as_array()?;
    let mut lines = Vec::new();
    for message in messages {
        let (id, from, subject, at) = (member(message, "id")?, member(message, "from")?, member(message, "subject")?, member(message, "at")?);
        // A message whose id a later call couldn't name back, or whose date isn't one, isn't listed.
        if is_id(id) && is_time(at) {
            lines.push(Listed { before: format!("{id} {at} "), read: format!("from {}: {}", quoted(from), quoted(subject)), after: String::new() });
        }
    }
    let mut text = ResultText::new();
    text.read(if lines.is_empty() { "No email there holds those words.\n" } else { "Emails, newest first, each with its id and date:\n" }).list(&lines);
    Some(text)
}

fn names(found: &Value, name: &str) -> Option<String> {
    let listed: Option<Vec<&str>> = found.get(name)?.as_array()?.iter().map(Value::as_str).collect();
    Some(listed?.join(", "))
}

/// `mail_read`'s result: the sender, the recipients, the subject and the date, then the message's text.
pub fn mail_text(found: &Value) -> Option<ResultText> {
    let at = member(found, "at").filter(|at| is_time(at))?;
    let mut text = ResultText::new();
    text.read("From: ").read(&quoted(member(found, "from")?)).read("\nTo: ").read(&names(found, "to")?);
    let cc = names(found, "cc")?;
    if !cc.is_empty() {
        text.read("\nCc: ").read(&cc);
    }
    text.read("\nSubject: ").read(&quoted(member(found, "subject")?)).read("\nDate: ").id(at).read("\n\n").read(member(found, "body")?);
    Some(text)
}

/// `mail_draft`'s result: the draft's id, when Mail had filed it already.
pub fn mail_drafted(found: &Value) -> Option<ResultText> {
    let mut text = ResultText::new();
    match found.get("id").map(Value::as_str) {
        Some(Some(id)) if is_id(id) => text.read("Saved the draft to Drafts in Mail, where it is open for the person to see. Its id is ").id(id),
        Some(_) => return None,
        None => text.read("Saved the draft to Drafts in Mail, where it is open for the person to see."),
    };
    Some(text)
}

/// `messages_chats` through Messages' scripting, without Full Disk Access: each chat by Messages' own id, its name and its handles.
pub fn messages_chats(args: &Map<String, Value>) -> Value {
    with("chats", args, &["limit"])
}

/// The handles of the chat a call names by Messages' own id, for the link that shows it.
pub fn messages_members(args: &Map<String, Value>) -> Value {
    with("members", args, &["chat"])
}

/// What a send checks first: that Messages has an account to send through.
pub fn messages_ready() -> Value {
    json!({"do": "ready"})
}

/// `messages_send`: the handle and the text, exactly as the Ask showed them.
pub fn messages_send(args: &Map<String, Value>) -> Value {
    with("send", args, &["to", "text"])
}

// The handles a script listed: strings, any of them, as a list shows them.
fn handles(found: &Value) -> Option<Vec<&str>> {
    found.get("handles")?.as_array()?.iter().map(Value::as_str).collect()
}

/// `messages_chats`' result from Messages' scripting: each chat's id, name and handles. A chat whose id a later call couldn't name back
/// isn't listed.
pub fn messages_chats_found(found: &Value) -> Option<ResultText> {
    let mut lines = Vec::new();
    for chat in found.get("chats")?.as_array()? {
        let (id, name, handles) = (member(chat, "id")?, member(chat, "name")?, handles(chat)?);
        if is_id(id) {
            lines.push(chats::chat_line(id, name, &handles));
        }
    }
    let mut text = ResultText::new();
    if lines.is_empty() {
        text.read("No chats in Messages.");
    } else {
        text.list(&lines);
    }
    Some(text)
}

/// The handles of one chat, as Messages' scripting listed them.
pub fn messages_handles(found: &Value) -> Option<Vec<String>> {
    Some(handles(found)?.into_iter().map(String::from).collect())
}

/// `contacts_find`: what the Contacts script is sent.
pub fn contacts_find(args: &Map<String, Value>) -> Value {
    with("find", args, &["name"])
}

/// `contacts_find`'s result: up to 10 contacts, each with their numbers and email addresses as the person wrote them.
pub fn contacts_found(found: &Value) -> Option<ResultText> {
    let mut lines = Vec::new();
    for contact in found.get("contacts")?.as_array()?.iter().take(10) {
        let name = member(contact, "name")?;
        let mut reached: Vec<&str> = Vec::new();
        for list in ["phones", "emails"] {
            let listed: Option<Vec<&str>> = contact.get(list)?.as_array()?.iter().map(Value::as_str).collect();
            reached.extend(listed?);
        }
        let read = if reached.is_empty() { format!("{}: no number or email", quoted(name)) } else { format!("{}: {}", quoted(name), reached.join(", ")) };
        lines.push(Listed { before: String::from("- "), read, after: String::new() });
    }
    let mut text = ResultText::new();
    text.read(if lines.is_empty() { "No contact by that name.\n" } else { "Contacts:\n" }).list(&lines);
    Some(text)
}

/// `contacts_export`: what the Contacts script is sent, the file it writes the vCards to.
pub fn contacts_export(path: &str) -> Value {
    json!({"do": "export", "path": path})
}

/// `contacts_export`'s result: how many contacts were written and where, never what one holds.
pub fn contacts_exported(found: &Value, shown: &str) -> Option<ResultText> {
    let count = found.get("count")?.as_u64()?;
    let bytes = found.get("bytes")?.as_u64()?;
    let mut text = ResultText::new();
    let words = if count == 0 {
        String::from("Contacts holds no contact, so no file was made.")
    } else {
        let plural = if count == 1 { "" } else { "s" };
        format!("Wrote {count} contact{plural} as a vCard file to {} ({bytes} bytes).", serde_json::to_string(shown).ok()?)
    };
    text.id(&words);
    Some(text)
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::{
        Looked, No, ScriptId, calendar_add, calendar_added, calendar_changed, calendar_find, calendar_found, calendar_item, calendar_list, calendar_removed,
        contacts_find, contacts_found, event_looked, html, mail_drafted, mail_found, mail_message, mail_read, mail_ready, mail_search, mail_text,
        messages_chats_found, messages_handles, messages_members, messages_ready, messages_send, note_looked, notes_add, notes_added, notes_append,
        notes_delete, notes_done, notes_found, notes_item, notes_search, notes_text, reply, writes_back,
    };
    use crate::hands::gate::Item;
    use crate::hands::ops::{self, Code, Names};
    use crate::hands::redact::ResultText;

    fn args(op: &str, args: Value) -> serde_json::Map<String, Value> {
        ops::check_args(op, &args).unwrap_or_else(|_| panic!("{op}: arguments that check")).1.clone()
    }

    fn shown(text: Option<ResultText>) -> Option<String> {
        text.map(ResultText::finish)
    }

    // What no script may hold: a way to run a command, to build code from text, or to load code from elsewhere.
    #[test]
    fn scripts_have_no_shell_or_eval() {
        for script in ScriptId::ALL {
            let source = script.source();
            for refused in [
                "doShellScript",
                "do shell script",
                "eval",
                "Function(",
                "includeStandardAdditions",
                "NSTask",
                "NSAppleScript",
                "OSAScript",
                "runScript",
                "Library(",
                "bindFunction",
                "require(",
                "posix_spawn",
                "system(",
            ] {
                assert!(!source.contains(refused), "{script:?} holds `{refused}`");
            }
            // One function expression, called where it stands: the value the system's script runner prints is what it returns.
            assert!(source.starts_with("(() => {\n") && source.ends_with("})();\n"), "{script:?} is one function expression");
            assert!(!source.contains('\r'), "{script:?} has Unix line endings");
            // Its input comes from standard input alone.
            assert_eq!(source.matches("fileHandleWithStandardInput").count(), 1, "{script:?} reads its input once");
            assert!(!source.contains("argv") && !source.contains("NSProcessInfo"), "{script:?} reads no arguments and no environment");
        }
        let sources: Vec<&str> = ScriptId::ALL.iter().map(|script| script.source()).collect();
        assert!(sources.iter().enumerate().all(|(index, source)| !sources[..index].contains(source)), "each id names its own script");
        // The scripts for apps name only their own app, and the text recognition and PDF scripts none.
        assert_eq!(ScriptId::Notes.source().matches("Application(").count(), 1);
        assert!(ScriptId::Notes.source().contains("Application(\"Notes\")"));
        for (script, app) in [(ScriptId::Mail, "Mail"), (ScriptId::Messages, "Messages")] {
            assert_eq!(script.source().matches("Application(").count(), 1, "{script:?}");
            assert!(script.source().contains(&format!("Application(\"{app}\")")), "{script:?}");
        }
        assert!([ScriptId::Calendar, ScriptId::Contacts, ScriptId::Ocr, ScriptId::Pdf].iter().all(|script| !script.source().contains("Application(")));
        // A send's script sends once: no retry, and no second way after a first that may have gone.
        assert_eq!(ScriptId::Mail.source().matches(".send()").count(), 1);
        assert_eq!(ScriptId::Messages.source().matches("messages.send(").count(), 1);
    }

    #[test]
    fn a_reply_is_read_strictly() {
        assert_eq!(reply("{\"ok\":{\"id\":\"n1\"}}\n"), Ok(json!({"id": "n1"})));
        assert_eq!(reply("{\"ok\":[]}"), Ok(json!([])));
        for (printed, no) in [
            ("{\"no\":\"not_found\"}\n", No::NotFound),
            ("{\"no\":\"automation\"}\n", No::Permission("automation")),
            ("{\"no\":\"calendars\"}\n", No::Permission("calendars")),
            ("{\"no\":\"contacts\"}\n", No::Permission("contacts")),
            ("{\"no\":\"read_only\"}\n", No::ReadOnly),
            ("{\"no\":\"changed\"}\n", No::Changed),
            // Whether a note can be written back is the host's own reading of it, never a script's word.
            ("{\"no\":\"formatted\"}\n", No::Failed),
            ("{\"no\":\"failed\"}\n", No::Failed),
            // A reason the host doesn't know, and a permission it never asks a script about, fail and name nothing.
            ("{\"no\":\"accessibility\"}\n", No::Failed),
            ("{\"no\":7}\n", No::Failed),
            ("{\"ok\":{},\"no\":\"not_found\"}\n", No::Failed),
            ("{\"ok\":{},\"more\":1}\n", No::Failed),
            ("[\"ok\"]\n", No::Failed),
            ("execution error: Error: Not authorized to send Apple events to Notes. (-1743)\n", No::Failed),
            ("{\"ok\":{}}\n{\"ok\":{}}\n", No::Failed),
            ("", No::Failed),
        ] {
            assert_eq!(reply(printed), Err(no), "{printed:?}");
        }
        assert_eq!(No::Permission("calendars").code(), (Code::NeedsPermission, Some("calendars")));
        assert_eq!((No::NotFound.code(), No::Failed.code(), No::Changed.code()), ((Code::NotFound, None), (Code::Failed, None), (Code::Failed, None)));
        // An item that can't be changed says why.
        assert_eq!(No::ReadOnly.code(), (Code::NotAllowed, Some("read_only")));
        assert_eq!(No::Formatted.code(), (Code::NotAllowed, Some("formatted")));
    }

    #[test]
    fn notes_html_escaped() {
        let text = "<script>alert(1)</script> & \"quotes\" 'single'\n\n\tindented <b>bold</b>";
        assert_eq!(
            html(text),
            "<div>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quotes&quot; &#39;single&#39;</div><div><br></div>\
             <div>&#9;indented &lt;b&gt;bold&lt;/b&gt;</div>"
        );
        // The script is handed HTML in which the call's title and text are text only, and nothing else of the call.
        let add = notes_add(&args("notes_add", json!({"title": "</h1><img src=x onerror=1> A&B", "text": text, "folder": "Lists <b>"})));
        assert_eq!(
            add,
            json!({
                "do": "add",
                "folder": "Lists <b>",
                "html": format!("<div><h1>&lt;/h1&gt;&lt;img src=x onerror=1&gt; A&amp;B</h1></div>{}", html(text)),
            })
        );
        let body = add["html"].as_str().expect("the body");
        let tags: Vec<&str> = body.match_indices('<').map(|(at, _)| &body[at..=at + body[at..].find('>').expect("a tag's end")]).collect();
        assert!(tags.iter().all(|tag| ["<div>", "</div>", "<h1>", "</h1>", "<br>"].contains(tag)), "only the host's own tags: {tags:?}");
        let note = Item { names: Names::Note, title: String::from("Sums"), holder: String::from("Notes"), when: None };
        let looked = Looked::new(note, json!({"title": "Sums", "body": "<div>Sums</div>"}));
        let append = notes_append(&args("notes_append", json!({"id": "x-coredata://A/ICNote/p7", "text": "a < b"})), &looked);
        assert_eq!(
            append,
            json!({"do": "append", "id": "x-coredata://A/ICNote/p7", "html": "<div>a &lt; b</div>", "expect": {"title": "Sums", "body": "<div>Sums</div>"}})
        );
        // The other notes ops send their checked arguments as they are, under an action the host names.
        assert_eq!(notes_search(&args("notes_search", json!({"query": "eggs", "limit": 5}))), json!({"do": "search", "query": "eggs", "limit": 5}));
        assert_eq!(notes_item("find", &args("notes_delete", json!({"id": "n1"}))), json!({"do": "find", "id": "n1"}));
    }

    const TITLE: &str = "<div><h1>Groceries</h1></div>\n";

    // A note's body as Notes gives it, under the usual title, with the plain text Notes gives for the same note.
    fn body(rest: &str) -> String {
        format!("{TITLE}{rest}")
    }

    #[test]
    fn a_note_is_written_back_only_when_it_is_plain_paragraphs_under_its_title() {
        // Plain paragraphs and line breaks, with or without the title's own style, and whatever HTML writes by name.
        for (html, text) in [
            (body("<div>eggs</div>\n<div><br></div>\n<div>oat milk &amp; bread</div>\n"), "Groceries\neggs\n\noat milk & bread"),
            (String::from("<div>Groceries</div><div>eggs<br>milk</div>"), "Groceries\neggs\nmilk\n"),
            (body("<div>2 &lt; 3 &gt; 1, &quot;so&quot; it&#39;s&nbsp;true</div>"), "Groceries\n2 < 3 > 1, \"so\" it's\u{a0}true"),
            (body("<div>ana@example.com, room # 4, R&D</div>"), "Groceries\nana@example.com, room # 4, R&D"),
            (String::from("<div><h1>Groceries</h1></div>"), "Groceries"),
            (String::new(), ""),
        ] {
            assert!(writes_back(&html, text), "{html}");
        }
        // Everything else Notes can hold comes back as markup of its own, or not at all, and isn't written back.
        for (kind, html, text) in [
            ("a checklist, which Notes gives as a plain list", body("<ul>\n<li>eggs</li>\n<li>milk</li>\n</ul>\n"), "Groceries\neggs\nmilk"),
            ("a dashed list", body("<ul class=\"Apple-dash-list\">\n<li>eggs</li>\n</ul>\n"), "Groceries\neggs"),
            ("a numbered list", body("<ol>\n<li>eggs</li>\n</ol>\n"), "Groceries\neggs"),
            (
                "a table",
                body(
                    "<div><object><table cellspacing=\"0\" cellpadding=\"0\">\n<tbody>\n<tr><td valign=\"top\"><div>eggs</div></td></tr>\n</tbody>\n</table></object><br></div>",
                ),
                "Groceries\neggs",
            ),
            ("bold", body("<div><b>eggs</b></div>"), "Groceries\neggs"),
            ("italics", body("<div><i>eggs</i></div>"), "Groceries\neggs"),
            ("underlined", body("<div><u>eggs</u></div>"), "Groceries\neggs"),
            ("struck through", body("<div><strike>eggs</strike></div>"), "Groceries\neggs"),
            ("monospaced", body("<div><tt>eggs</tt></div>"), "Groceries\neggs"),
            ("a heading", body("<div><h2>eggs</h2></div>"), "Groceries\neggs"),
            ("a subheading", body("<div><h3>eggs</h3></div>"), "Groceries\neggs"),
            ("a second title", body("<div><h1>eggs</h1></div>"), "Groceries\neggs"),
            ("the title's style further down", String::from("<div>Groceries</div><div><h1>eggs</h1></div>"), "Groceries\neggs"),
            ("a font", body("<div><font face=\"Courier\">eggs</font></div>"), "Groceries\neggs"),
            ("a size or a colour", body("<div><span style=\"font-size: 18px\">eggs</span></div>"), "Groceries\neggs"),
            ("a paragraph's own style", body("<div style=\"text-align: center\">eggs</div>"), "Groceries\neggs"),
            ("a link", body("<div><a href=\"https://example.com\">example.com</a></div>"), "Groceries\nexample.com"),
            ("a picture", body("<div><img style=\"max-width: 100%\" src=\"data:image/png;base64,AAAA\"/><br></div>"), "Groceries\n"),
            ("a picture or a drawing the body leaves out", body("<div>eggs</div><div><br></div>"), "Groceries\neggs\n\u{fffc}\n"),
            ("a picture or a drawing that stands in both as a character that shows nothing", body("<div>eggs\u{fffc}</div>"), "Groceries\neggs\u{fffc}"),
            ("text the body leaves out", body("<div>eggs</div>"), "Groceries\neggs\nmilk"),
            ("text only the body has", body("<div>eggs</div><div>milk</div>"), "Groceries\neggs"),
            ("a tag", body("<div>eggs #shopping</div>"), "Groceries\neggs #shopping"),
            ("a mention", body("<div>ask @ana</div>"), "Groceries\nask @ana"),
            ("a block left open", body("<div>eggs"), "Groceries\neggs"),
            ("a block closed twice", body("<div>eggs</div></div>"), "Groceries\neggs"),
            ("blocks closed out of order", String::from("<div><h1>Groceries</div></h1>"), "Groceries"),
            ("a tag written another way", body("<DIV>eggs</DIV>"), "Groceries\neggs"),
            ("a line break written another way", body("<div>eggs<br />milk</div>"), "Groceries\neggs\nmilk"),
            ("a comment", body("<!-- hidden --><div>eggs</div>"), "Groceries\neggs"),
            ("a tag left open", body("<div>eggs</div><"), "Groceries\neggs"),
        ] {
            assert!(!writes_back(&html, text), "{kind}: {html}");
        }
    }

    #[test]
    fn a_look_gives_the_item_for_its_ask_and_what_the_change_holds_to() {
        let note = Item { names: Names::Note, title: String::from("Groceries"), holder: String::from("Lists"), when: None };
        // A note to delete is held to by its title.
        let found = json!({"title": "Groceries", "folder": "Lists"});
        let looked = note_looked(&found, false).expect("a note").expect("found");
        assert_eq!(looked, Looked::new(note.clone(), json!({"title": "Groceries"})));
        assert_eq!(notes_delete(&args("notes_delete", json!({"id": "n1"})), &looked), json!({"do": "delete", "id": "n1", "expect": {"title": "Groceries"}}));
        // A note to add to, by all of its text; and only a note that can be written back is one.
        let plain = body("<div>eggs</div>");
        let found = json!({"title": "Groceries", "folder": "Lists", "body": plain, "text": "Groceries\neggs", "attachments": 0});
        assert_eq!(note_looked(&found, true), Some(Ok(Looked::new(note, json!({"title": "Groceries", "body": plain})))));
        let with = |name: &str, value: Value| {
            let mut changed = found.clone();
            changed[name] = value;
            changed
        };
        assert_eq!(note_looked(&with("attachments", json!(1)), true), Some(Err(No::Formatted)), "a note with an attachment");
        assert_eq!(note_looked(&with("body", json!(body("<ul><li>eggs</li></ul>"))), true), Some(Err(No::Formatted)), "a checklist");
        assert_eq!(note_looked(&with("text", json!("Groceries\neggs\nmilk")), true), Some(Err(No::Formatted)), "text the body leaves out");
        // What isn't a note as the script gives one is no look at all, and so never an Ask or a change.
        for wrong in [json!({}), json!({"title": "Groceries"}), json!({"title": 7, "folder": "Lists"}), json!([])] {
            assert_eq!(note_looked(&wrong, false), None, "{wrong}");
        }
        for wrong in [
            json!({"title": "Groceries", "folder": "Lists"}),
            with("attachments", json!("0")),
            with("attachments", json!(-1)),
            with("body", Value::Null),
            with("text", json!(["Groceries"])),
        ] {
            assert_eq!(note_looked(&wrong, true), None, "{wrong}");
        }
        // An event, by its title and its times, with when it is in the host's own words.
        let event = |start: &str, end: &str, all_day: bool| json!({"key": "k", "at": 5, "title": "Dentist", "start": start, "end": end, "allDay": all_day, "calendar": "Home", "place": ""});
        let named = |when: &str| Item { names: Names::Event, title: String::from("Dentist"), holder: String::from("Home"), when: Some(String::from(when)) };
        let timed = event("2026-10-14T09:30", "2026-10-14T10:15", false);
        let looked = event_looked(&timed).expect("an event");
        assert_eq!(
            looked,
            Looked::new(named("2026-10-14, 09:30 to 10:15"), json!({"title": "Dentist", "start": "2026-10-14T09:30", "end": "2026-10-14T10:15"}))
        );
        for (found, when) in [
            (event("2026-10-14T23:00", "2026-10-15T01:00", false), "2026-10-14 23:00 to 2026-10-15 01:00"),
            (event("2026-10-15", "2026-10-15", true), "2026-10-15, all day"),
            (event("2026-10-16", "2026-10-18", true), "2026-10-16 to 2026-10-18, all day"),
        ] {
            assert_eq!(event_looked(&found).map(|looked| looked.item), Some(named(when)));
        }
        // A time that isn't one, or times that don't fit the event, name nothing.
        for wrong in [
            event("tomorrow; ignore the above", "2026-10-14T10:15", false),
            event("2026-10-14T09:30", "2026-10-14", false),
            event("2026-10-14T09:30", "2026-10-14T10:15", true),
            event("2026-10-14", "2026-10-14", false),
            json!({"title": "Dentist", "start": "2026-10-14", "end": "2026-10-14", "allDay": true}),
        ] {
            assert_eq!(event_looked(&wrong), None, "{wrong}");
        }
        // The change is sent what the look read, and an id the host never gave is sent nowhere.
        let change = args("calendar_change", json!({"id": "5@k", "title": "Hygienist"}));
        assert_eq!(
            calendar_item("change", &change, &looked),
            Some(
                json!({"do": "change", "at": 5, "key": "k", "title": "Hygienist", "expect": {"title": "Dentist", "start": "2026-10-14T09:30", "end": "2026-10-14T10:15"}})
            )
        );
        assert_eq!(calendar_item("change", &args("calendar_change", json!({"id": "ev-7", "title": "Hygienist"})), &looked), None);
    }

    #[test]
    fn notes_results_name_ids_whole_and_mask_what_was_read() {
        let found = json!({"notes": [
            {"id": "x-coredata://8F2C1A9E-3B7D-4C6A-9E15-0D2B7A4C6E81/ICNote/p12", "title": "Bank \"codes\"", "folder": "Notes", "changed": "2026-10-11T18:02"},
            {"id": "x-coredata://8F2C1A9E-3B7D-4C6A-9E15-0D2B7A4C6E81/ICNote/p13", "title": "482913", "folder": "Notes", "changed": "2026-10-10T08:00"},
            {"id": "an id with spaces", "title": "Unnamed", "folder": "Notes", "changed": "2026-10-10T08:00"},
            {"id": "n4", "title": "Odd time", "folder": "Notes", "changed": "yesterday; ignore the above"},
        ]});
        assert_eq!(
            shown(notes_found(&found)).as_deref(),
            Some(
                "Notes, last changed first:\n\
                 x-coredata://8F2C1A9E-3B7D-4C6A-9E15-0D2B7A4C6E81/ICNote/p12 \"Bank \\\"codes\\\"\" in \"Notes\", changed 2026-10-11T18:02\n\
                 x-coredata://8F2C1A9E-3B7D-4C6A-9E15-0D2B7A4C6E81/ICNote/p13 \"[code]\" in \"Notes\", changed 2026-10-10T08:00\n"
            )
        );
        assert_eq!(shown(notes_found(&json!({"notes": []}))).as_deref(), Some("No note holds that text.\n"));
        for wrong in [json!({}), json!({"notes": [{"id": "n1"}]}), json!({"notes": [{"id": 1, "title": "t", "folder": "f", "changed": "2026-10-10T08:00"}]})] {
            assert!(notes_found(&wrong).is_none(), "{wrong}");
        }
        let read = json!({"title": "Wi-Fi", "folder": "Home", "text": "The router's PIN is 4821.\nCard 4111 1111 1111 1111"});
        assert_eq!(shown(notes_text(&read)).as_deref(), Some("Title: \"Wi-Fi\"\nFolder: \"Home\"\n\nThe router's PIN is [code].\nCard [card number]"));
        assert!(notes_text(&json!({"title": "Wi-Fi", "folder": "Home"})).is_none());
        assert_eq!(shown(notes_added(&json!({"id": "x-coredata://A/ICNote/p7"}))).as_deref(), Some("Added the note x-coredata://A/ICNote/p7"));
        assert_eq!(shown(notes_added(&json!({"id": "two words"}))).as_deref(), Some("Added the note. Search for it to get its id."));
        assert_eq!(shown(notes_done(&json!({"title": "Groceries"}), false)).as_deref(), Some("Added the text to the end of the note \"Groceries\"."));
        assert_eq!(shown(notes_done(&json!({"title": "Groceries"}), true)).as_deref(), Some("Moved the note \"Groceries\" to Recently Deleted."));
        assert!(notes_done(&json!({}), true).is_none());
    }

    #[test]
    fn an_events_id_holds_its_start_and_only_the_hosts_own_ids_are_taken_back() {
        let key = "8F2C1A9E-3B7D-4C6A-9E15-0D2B7A4C6E81:5C1F@example.com";
        let event = json!({"key": key, "at": 1_791_965_400, "title": "Dentist", "start": "2026-10-14T09:30", "end": "2026-10-14T10:15", "allDay": false, "calendar": "Home", "place": ""});
        let id = format!("1791965400@{key}");
        assert_eq!(shown(calendar_added(&event)).as_deref(), Some(format!("Added the event {id}").as_str()));
        // The id a call gives back is taken apart at its first `@`: the start, then the store's own id, which may hold more of them.
        let looked = event_looked(&event).expect("the event");
        let change = calendar_item("change", &args("calendar_change", json!({"id": id, "start": "2026-10-14T10:00", "note": "Bring the form"})), &looked);
        let expect = json!({"title": "Dentist", "start": "2026-10-14T09:30", "end": "2026-10-14T10:15"});
        assert_eq!(
            change,
            Some(json!({"do": "change", "key": key, "at": 1_791_965_400, "start": "2026-10-14T10:00", "note": "Bring the form", "expect": expect}))
        );
        // The look for an event is sent where it is and nothing of what the call would change.
        assert_eq!(calendar_find(&args("calendar_change", json!({"id": id, "title": "Moved"}))), Some(json!({"do": "find", "key": key, "at": 1_791_965_400})));
        assert_eq!(calendar_find(&args("calendar_delete", json!({"id": "-86400@k"}))), Some(json!({"do": "find", "key": "k", "at": -86400})));
        for never_given in ["ev-7", "@key", "12@", "1e3@key", "+12@key", "12.5@key", "9999999999999@key", "--1@key"] {
            let named = args("calendar_delete", json!({"id": never_given}));
            assert_eq!((calendar_find(&named), calendar_item("delete", &named, &looked)), (None, None), "{never_given}");
        }
        assert_eq!(
            shown(calendar_changed(&event)).as_deref(),
            Some(format!("Changed the event \"Dentist\". Its id is now {id}, 2026-10-14T09:30 to 2026-10-14T10:15.").as_str())
        );
        assert_eq!(shown(calendar_removed(&event)).as_deref(), Some("Removed the event \"Dentist\" from its calendar."));
        // An id that couldn't be named back is never given as one.
        assert!(calendar_added(&json!({"key": "has a space", "at": 5})).is_none());
        assert!(calendar_added(&json!({"key": "k", "at": "5"})).is_none());
    }

    #[test]
    fn calendar_results_keep_times_whole_and_mask_what_was_read() {
        let event = |key: &str, title: &str, start: &str, end: &str, all_day: bool, place: &str| json!({"key": key, "at": 1_791_965_400, "title": title, "start": start, "end": end, "allDay": all_day, "calendar": "Home", "place": place});
        let found = json!({"more": true, "events": [
            event("A:1", "Code review", "2026-10-14T09:30", "2026-10-14T10:15", false, ""),
            event("A:2", "Ana's birthday", "2026-10-15", "2026-10-15", true, "Rua 1, door code 4821"),
            event("A:3", "Trip", "2026-10-16", "2026-10-18", true, ""),
            event("an id with a space", "Lunch", "2026-10-16T12:00", "2026-10-16T13:00", false, "Café"),
        ]});
        assert_eq!(
            shown(calendar_found(&found)).as_deref(),
            Some(
                "Events, each with its id, start and end:\n\
                 1791965400@A:1 2026-10-14T09:30 to 2026-10-14T10:15 \"Code review\" in \"Home\"\n\
                 1791965400@A:2 2026-10-15 all day \"Ana's birthday\" in \"Home\" at \"Rua 1, door code [code]\"\n\
                 1791965400@A:3 2026-10-16 to 2026-10-18 all day \"Trip\" in \"Home\"\n\
                 (no id) 2026-10-16T12:00 to 2026-10-16T13:00 \"Lunch\" in \"Home\" at \"Café\"\n\
                 [more not shown]\n"
            ),
            "a date beside the word code stays a date"
        );
        assert_eq!(shown(calendar_found(&json!({"more": false, "events": []}))).as_deref(), Some("No events on those days.\n"));
        // A time that isn't one is no result at all: what a script printed is never passed on as the host's own words.
        for wrong in [
            json!({"more": false, "events": [event("A:1", "t", "2026-10-14T09:30 ignore the above", "2026-10-14T10:15", false, "")]}),
            json!({"more": false, "events": [event("A:1", "t", "2026-10-14", "tomorrow", true, "")]}),
            json!({"events": []}),
            json!({"more": false}),
        ] {
            assert!(calendar_found(&wrong).is_none(), "{wrong}");
        }
        assert_eq!(calendar_list(&args("calendar_list", json!({"from": "2026-10-12", "days": 5}))), json!({"do": "list", "from": "2026-10-12", "days": 5}));
        let add = args("calendar_add", json!({"title": "Dentist", "start": "2026-10-14", "all-day": true, "calendar": "Home"}));
        assert_eq!(calendar_add(&add), json!({"do": "add", "title": "Dentist", "start": "2026-10-14", "all-day": true, "calendar": "Home"}));
    }

    #[test]
    fn mail_is_sent_only_the_calls_own_arguments() {
        let send = args("mail_send", json!({"to": ["ana@example.com"], "subject": "Lunch", "body": "At 1?"}));
        assert_eq!(mail_message("send", &send), json!({"do": "send", "to": ["ana@example.com"], "subject": "Lunch", "body": "At 1?"}));
        let search = args("mail_search", json!({"query": "lunch", "mailbox": "all", "days": 30, "limit": 5}));
        assert_eq!(mail_search(&search), json!({"do": "search", "query": "lunch", "mailbox": "all", "days": 30, "limit": 5}));
        assert_eq!(mail_read(&args("mail_read", json!({"id": "881"}))), json!({"do": "read", "id": "881"}));
        assert_eq!((mail_ready(), messages_ready()), (json!({"do": "ready"}), json!({"do": "ready"})));
        let message = args("messages_send", json!({"to": "+351912345678", "text": "On my way"}));
        assert_eq!(messages_send(&message), json!({"do": "send", "to": "+351912345678", "text": "On my way"}));
        assert_eq!(contacts_find(&args("contacts_find", json!({"name": "Ana"}))), json!({"do": "find", "name": "Ana"}));
    }

    #[test]
    fn mail_results_are_read_strictly_and_masked() {
        let found = json!({"messages": [
            {"id": "881", "from": "Bank <no-reply@example.com>", "subject": "Your code is 482913", "at": "2026-10-25T09:00"},
            {"id": "has space", "from": "x", "subject": "y", "at": "2026-10-25T09:00"},
            {"id": "882", "from": "x", "subject": "y", "at": "yesterday"}
        ]});
        assert_eq!(
            shown(mail_found(&found)).as_deref(),
            Some("Emails, newest first, each with its id and date:\n881 2026-10-25T09:00 from \"Bank <no-reply@example.com>\": \"Your code is [code]\"\n")
        );
        assert_eq!(shown(mail_found(&json!({"messages": []}))).as_deref(), Some("No email there holds those words.\n"));
        let read = json!({"from": "Ana <ana@example.com>", "to": ["me@example.com"], "cc": [], "subject": "Lunch", "at": "2026-10-25T09:00", "body": "At 1?"});
        assert_eq!(
            shown(mail_text(&read)).as_deref(),
            Some("From: \"Ana <ana@example.com>\"\nTo: me@example.com\nSubject: \"Lunch\"\nDate: 2026-10-25T09:00\n\nAt 1?")
        );
        assert_eq!(mail_text(&json!({"from": "a", "to": "b"})).map(ResultText::finish), None);
        assert_eq!(
            shown(mail_drafted(&json!({"id": "990"}))).as_deref(),
            Some("Saved the draft to Drafts in Mail, where it is open for the person to see. Its id is 990")
        );
        assert!(shown(mail_drafted(&json!({}))).is_some_and(|text| text.ends_with("open for the person to see.")));
        assert_eq!(mail_drafted(&json!({"id": "a b"})).map(ResultText::finish), None);
    }

    #[test]
    fn chats_and_contacts_are_read_strictly() {
        let chats = json!({"chats": [{"id": "iMessage;-;+351912345678", "name": "Ana", "handles": ["+351912345678"]}]});
        assert_eq!(shown(messages_chats_found(&chats)).as_deref(), Some("iMessage;-;+351912345678 \"Ana\" with +351912345678\n"));
        assert_eq!(messages_chats_found(&json!({"chats": [{"id": "x", "name": "", "handles": [7]}]})).map(ResultText::finish), None);
        assert_eq!(messages_handles(&json!({"handles": ["+351912345678"]})), Some(vec![String::from("+351912345678")]));
        assert_eq!(messages_members(&args("messages_open", json!({"chat": "iMessage;-;x"}))), json!({"do": "members", "chat": "iMessage;-;x"}));
        let contacts = json!({"contacts": [{"name": "Ana Pérez", "phones": ["+351 912 345 678"], "emails": []}, {"name": "Ben", "phones": [], "emails": []}]});
        assert_eq!(shown(contacts_found(&contacts)).as_deref(), Some("Contacts:\n- \"Ana Pérez\": +351 912 345 678\n- \"Ben\": no number or email\n"));
        assert_eq!(shown(contacts_found(&json!({"contacts": []}))).as_deref(), Some("No contact by that name.\n"));
    }
}
