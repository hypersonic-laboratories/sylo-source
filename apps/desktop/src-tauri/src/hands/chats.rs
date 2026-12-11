//! Messages' own store (`~/Library/Messages/chat.db`), read for `messages_read`, and for `messages_chats` and `messages_open` once the host has
//! Full Disk Access, which the store sits behind (device-host rules 12 and 54). Pure: the fixed queries, what the system's `sqlite3` is sent
//! on its standard input to run one, and how what it printed is read, strictly, into a result. The Mac's side runs it (`macos::chatdb`).
//!
//! - **Read-only.** The store is opened through a `mode=ro` URI with `-readonly` and the shell's safe mode, so neither a query nor a dot
//!   command can write, attach another file, run a program or load an extension.
//! - **Fixed queries.** Each query is one constant here. What a call adds is numbers alone, set as parameters (`.parameter set`) from values
//!   this module checked as numbers: a chat's id is its row in the store, digits and nothing else, so a call can't add a word of SQL.
//! - **Nothing shows as read.** The store is read, and no chat opens on screen.
//! - **What the model reads** is what the store holds, masked as every result is (rule 13), with the store's ids and the times the query
//!   wrote put in whole: a one-time code a bank sent by text comes out as `[code]`.

use serde_json::{Map, Value};

use super::attributed_body;
use super::ops::is_recipient;
use super::redact::{Listed, ResultText};
use super::scripted::quoted;

/// Where the store is, under the person's home folder.
pub const STORE: &str = "Library/Messages/chat.db";
/// The system's own SQLite shell, which the host starts with these options and the store's URI, and nothing a call said.
pub const SQLITE: &str = "/usr/bin/sqlite3";
pub const OPTIONS: [&str; 5] = ["-readonly", "-safe", "-bail", "-batch", "-json"];

/// Apple's epoch, 2001-01-01, in Unix seconds; the store counts in nanoseconds since it, or in seconds in stores from before macOS 10.13.
/// `datetime` writes the time on the Mac's own clock.
const WHEN: &str = "datetime(CASE WHEN m.date > 100000000000 THEN m.date / 1000000000 ELSE m.date END + 978307200, 'unixepoch', 'localtime')";

/// The chats, latest first: each one's row, its name when it has one, and the handles in it. No message's text.
const CHATS: &str = "SELECT c.ROWID AS id, COALESCE(c.display_name, '') AS name, \
    COALESCE((SELECT group_concat(h.id, char(10)) FROM chat_handle_join AS x JOIN handle AS h ON h.ROWID = x.handle_id WHERE x.chat_id = c.ROWID), '') AS handles \
    FROM chat AS c \
    ORDER BY (SELECT MAX(m.date) FROM chat_message_join AS j JOIN message AS m ON m.ROWID = j.message_id WHERE j.chat_id = c.ROWID) DESC, c.ROWID DESC \
    LIMIT @limit;";

/// One chat's row first, so a chat with no messages is told from one that isn't there, then its latest messages: who sent each, when, its
/// text, its archived text, and whether it carries an attachment. A reaction and a change to the chat itself (a name, a member) aren't
/// messages anyone wrote, so they are left out.
const MESSAGES: &str = "SELECT 'chat' AS kind, c.ROWID AS id, 0 AS mine, COALESCE(c.display_name, '') AS who, '' AS at, NULL AS text, NULL AS body, 0 AS files \
    FROM chat AS c WHERE c.ROWID = @chat \
    UNION ALL SELECT * FROM (SELECT 'message', m.ROWID, m.is_from_me, COALESCE(h.id, ''), WHEN_WRITTEN, m.text, hex(m.attributedBody), m.cache_has_attachments \
    FROM chat_message_join AS j JOIN message AS m ON m.ROWID = j.message_id LEFT JOIN handle AS h ON h.ROWID = m.handle_id \
    WHERE j.chat_id = @chat AND m.item_type = 0 AND m.associated_message_type = 0 \
    ORDER BY m.date DESC, m.ROWID DESC LIMIT @limit);";

/// The handles in one chat, for the link that opens it.
const HANDLES: &str =
    "SELECT h.id AS handle FROM chat_handle_join AS x JOIN handle AS h ON h.ROWID = x.handle_id WHERE x.chat_id = @chat ORDER BY h.id LIMIT 32;";

/// The most handles a link names: a chat with more opens none.
const MOST_HANDLES: usize = 32;
/// Messages' app on the Mac, which takes the `sms:` links.
pub const MESSAGES_APP: &str = "com.apple.MobileSMS";

/// A link that shows a chat in the app it belongs to. Made only here and in `whatsapp`, of handles and numbers checked to be ones, so the
/// system is never handed a link a call wrote.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Link {
    app: &'static str,
    url: String,
}

impl Link {
    pub(super) const fn new(app: &'static str, url: String) -> Self {
        Self { app, url }
    }

    /// The bundle id of the app the link is for, which must be the one the system opens it in.
    pub const fn app(&self) -> &'static str {
        self.app
    }

    pub fn url(&self) -> &str {
        &self.url
    }
}

/// A chat as the store numbers it: its row, a positive whole number written in digits alone. Anything else names no chat in the store
/// (`messages_chats` without Full Disk Access gives Messages' own ids, which only Messages' scripting takes).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ChatId(i64);

impl ChatId {
    pub fn parse(id: &str) -> Option<Self> {
        let digits = (1..=19).contains(&id.len()) && !id.starts_with('0') && id.bytes().all(|byte| byte.is_ascii_digit());
        digits.then(|| id.parse::<i64>().ok()).flatten().filter(|row| *row > 0).map(Self)
    }
}

/// One of the fixed queries, with the numbers it is run with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Query {
    Chats { limit: u8 },
    Messages { chat: ChatId, limit: u8 },
    Handles { chat: ChatId },
}

impl Query {
    /// What the shell reads on its standard input: the parameters, each a number this module checked, then the query, as it stands above.
    pub fn input(self) -> String {
        let (sql, chat, limit) = match self {
            Self::Chats { limit } => (CHATS.to_owned(), None, Some(limit)),
            Self::Messages { chat, limit } => (MESSAGES.replace("WHEN_WRITTEN", WHEN), Some(chat), Some(limit)),
            Self::Handles { chat } => (HANDLES.to_owned(), Some(chat), None),
        };
        let mut input = String::from(".parameter init\n");
        if let Some(ChatId(row)) = chat {
            input.push_str(&format!(".parameter set @chat {row}\n"));
        }
        if let Some(limit) = limit {
            input.push_str(&format!(".parameter set @limit {limit}\n"));
        }
        input.push_str(&sql);
        input.push('\n');
        input
    }
}

/// The store's URI under `home`, read-only: the path with every byte but a letter, a digit, `/`, `-`, `.` and `_` written as `%HH`, so no
/// `?` or `#` in a folder's name reads as part of the URI.
pub fn store_uri(home: &str) -> Option<String> {
    if !home.starts_with('/') || home.contains('\0') {
        return None;
    }
    let path = format!("{}/{STORE}", home.trim_end_matches('/'));
    let mut uri = String::from("file:");
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"/-._".contains(&byte) {
            uri.push(char::from(byte));
        } else {
            uri.push_str(&format!("%{byte:02X}"));
        }
    }
    uri.push_str("?mode=ro");
    Some(uri)
}

/// Why a read of the store gave nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unfound {
    /// No chat by that id in the store.
    NoChat,
    /// What the shell printed isn't what the query gives.
    Unreadable,
}

// What the shell printed: one array of rows, or nothing at all for a query that found none.
fn rows(printed: &str) -> Result<Vec<Map<String, Value>>, Unfound> {
    let printed = printed.trim_end();
    if printed.is_empty() {
        return Ok(Vec::new());
    }
    let Ok(Value::Array(rows)) = serde_json::from_str::<Value>(printed) else { return Err(Unfound::Unreadable) };
    rows.into_iter().map(|row| if let Value::Object(row) = row { Ok(row) } else { Err(Unfound::Unreadable) }).collect()
}

fn number(row: &Map<String, Value>, name: &str) -> Option<i64> {
    row.get(name)?.as_i64()
}

fn string<'a>(row: &'a Map<String, Value>, name: &str) -> Option<&'a str> {
    row.get(name)?.as_str()
}

/// One chat as a list shows it: its id, which a later call names back, then its name when it has one and the handles in it.
pub fn chat_line(id: &str, name: &str, handles: &[&str]) -> Listed {
    let mut read = String::new();
    if !name.trim().is_empty() {
        read.push_str(&quoted(name));
        read.push(' ');
    }
    if handles.is_empty() {
        read.push_str("with nobody listed");
    } else {
        read.push_str("with ");
        read.push_str(&handles.join(", "));
    }
    Listed { before: format!("{id} "), read, after: String::new() }
}

/// `messages_chats` from the store: up to `limit` chats, latest first, by id, name and handles. No message's text.
pub fn chats_found(printed: &str) -> Result<ResultText, Unfound> {
    let mut lines = Vec::new();
    for row in rows(printed)? {
        let (Some(id), Some(name), Some(handles)) = (number(&row, "id"), string(&row, "name"), string(&row, "handles")) else {
            return Err(Unfound::Unreadable);
        };
        let handles: Vec<&str> = handles.split('\n').filter(|handle| !handle.is_empty()).collect();
        lines.push(chat_line(&id.to_string(), name, &handles));
    }
    let mut text = ResultText::new();
    if lines.is_empty() {
        text.read("No chats in Messages.");
    } else {
        text.list(&lines);
    }
    Ok(text)
}

/// A minute on the Mac's clock as `datetime` writes one, `YYYY-MM-DD HH:MM:SS`, cut to the minute; `None` for anything else.
fn minute(at: &str) -> Option<&str> {
    let shape = b"dddd-dd-dd dd:dd:dd";
    let fits = at.len() == shape.len() && at.bytes().zip(shape).all(|(byte, shape)| if *shape == b'd' { byte.is_ascii_digit() } else { byte == *shape });
    fits.then(|| &at[..16])
}

// A message's words: the store's text when it holds any, else what its archived text says; an attachment's place says so.
fn words(row: &Map<String, Value>) -> String {
    let plain = string(row, "text").filter(|text| !text.is_empty()).map(String::from);
    let archived = || string(row, "body").and_then(unhex).and_then(|blob| attributed_body::text(&blob));
    let found = plain.or_else(archived).unwrap_or_default().replace('\u{fffc}', "[attachment]");
    let found = found.trim();
    match (found.is_empty(), number(row, "files").unwrap_or(0) > 0) {
        (false, _) => found.to_owned(),
        (true, true) => String::from("[attachment]"),
        (true, false) => String::from("[no text it can read]"),
    }
}

fn unhex(hex: &str) -> Option<Vec<u8>> {
    if !hex.len().is_multiple_of(2) || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    (0..hex.len()).step_by(2).map(|at| u8::from_str_radix(&hex[at..at + 2], 16).ok()).collect()
}

/// `messages_read`: the chat's latest messages, oldest first, each with when it came, who sent it (the person, or the handle) and its
/// words. A chat that isn't in the store is `NoChat`.
pub fn messages_found(printed: &str) -> Result<ResultText, Unfound> {
    let rows = rows(printed)?;
    let mut chat = None;
    let mut lines = Vec::new();
    for row in &rows {
        match string(row, "kind") {
            Some("chat") if chat.is_none() => chat = Some(string(row, "who").ok_or(Unfound::Unreadable)?),
            Some("message") => {
                let at = string(row, "at").and_then(minute).ok_or(Unfound::Unreadable)?;
                let who = if number(row, "mine") == Some(1) { "the person" } else { string(row, "who").filter(|who| !who.is_empty()).unwrap_or("someone") };
                lines.push(Listed { before: format!("{at} "), read: format!("{who}: {}", words(row)), after: String::new() });
            }
            _ => return Err(Unfound::Unreadable),
        }
    }
    let Some(name) = chat else { return Err(Unfound::NoChat) };
    // The query gives the latest first, so as many as were asked for are the latest; they are read in the order they came.
    lines.reverse();
    let mut text = ResultText::new();
    if !name.trim().is_empty() {
        text.read(&format!("In {}:\n", quoted(name)));
    }
    if lines.is_empty() {
        text.read("No messages in this chat.");
    } else {
        text.list(&lines);
    }
    Ok(text)
}

/// The handles of one chat, for its link. A chat that isn't in the store, or has nobody in it, is `NoChat`.
pub fn handles_found(printed: &str) -> Result<Vec<String>, Unfound> {
    let mut handles = Vec::new();
    for row in rows(printed)? {
        handles.push(string(&row, "handle").ok_or(Unfound::Unreadable)?.to_owned());
    }
    if handles.is_empty() { Err(Unfound::NoChat) } else { Ok(handles) }
}

/// The link that shows a chat in Messages with these handles, or `None` when one of them isn't a phone number or an email address (a
/// business chat's, say), or there are none or too many. Each handle is written with every byte but a letter, a digit, `@`, `.`, `-` and
/// `_` as `%HH`, so a `+` stays a `+` and nothing in one reads as part of the link.
pub fn link(handles: &[String]) -> Option<Link> {
    if handles.is_empty() || handles.len() > MOST_HANDLES || !handles.iter().all(|handle| is_recipient(handle)) {
        return None;
    }
    let written: Vec<String> = handles.iter().map(|handle| encoded(handle)).collect();
    let url = match written.as_slice() {
        [one] => format!("sms:{one}"),
        many => format!("sms:/open?addresses={}", many.join(",")),
    };
    Some(Link::new(MESSAGES_APP, url))
}

fn encoded(text: &str) -> String {
    let mut written = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"@.-_".contains(&byte) {
            written.push(char::from(byte));
        } else {
            written.push_str(&format!("%{byte:02X}"));
        }
    }
    written
}

#[cfg(test)]
mod tests {
    use super::{CHATS, ChatId, HANDLES, MESSAGES, MESSAGES_APP, Query, Unfound, chats_found, handles_found, link, messages_found, store_uri};

    #[test]
    fn a_chat_id_is_a_row_in_digits_and_nothing_else() {
        assert_eq!(ChatId::parse("42"), Some(ChatId(42)));
        assert_eq!(ChatId::parse("9223372036854775807"), Some(ChatId(i64::MAX)));
        for refused in [
            "",
            "0",
            "042",
            "-1",
            "+1",
            "4 2",
            "42;",
            "1e3",
            "0x10",
            "9223372036854775808",
            "iMessage;-;+351912345678",
            "42 OR 1=1",
            "\u{0664}\u{0662}",
            "12345678901234567890",
        ] {
            assert_eq!(ChatId::parse(refused), None, "{refused:?}");
        }
    }

    #[test]
    fn the_queries_are_fixed_and_only_numbers_are_added() {
        let chat = ChatId::parse("7").expect("an id");
        let input = Query::Messages { chat, limit: 20 }.input();
        assert_eq!(input.lines().take(3).collect::<Vec<_>>(), [".parameter init", ".parameter set @chat 7", ".parameter set @limit 20"]);
        // After the parameters, the query exactly as it is written here, and nothing else.
        let sql: Vec<&str> = input.lines().skip(3).collect();
        assert_eq!(sql.len(), 1);
        assert!(sql[0].starts_with("SELECT 'chat' AS kind") && sql[0].ends_with("LIMIT @limit);") && !sql[0].contains("WHEN_WRITTEN"));
        assert_eq!(Query::Chats { limit: 5 }.input(), format!(".parameter init\n.parameter set @limit 5\n{CHATS}\n"));
        assert_eq!(Query::Handles { chat }.input(), format!(".parameter init\n.parameter set @chat 7\n{HANDLES}\n"));
        // Every query reads and none writes, attaches, loads or reaches anything but the store's own tables.
        for sql in [CHATS, MESSAGES, HANDLES] {
            let upper = sql.to_uppercase();
            assert!(upper.starts_with("SELECT "));
            let words: Vec<&str> = upper.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').collect();
            for refused in ["INSERT", "UPDATE", "DELETE", "DROP", "ATTACH", "PRAGMA", "LOAD_EXTENSION", "WRITEFILE", "READFILE", "CREATE", "REPLACE", "VACUUM"]
            {
                assert!(!words.contains(&refused), "{refused}");
            }
            // One statement, ended once; no dot command and no line of its own that the shell would read as one.
            assert_eq!(sql.matches(';').count(), 1);
            assert!(!sql.contains('\n'));
        }
    }

    #[test]
    fn the_store_opens_read_only_wherever_the_home_folder_is() {
        assert_eq!(store_uri("/Users/ana").as_deref(), Some("file:/Users/ana/Library/Messages/chat.db?mode=ro"));
        assert_eq!(store_uri("/Users/Ana Pérez?#").as_deref(), Some("file:/Users/Ana%20P%C3%A9rez%3F%23/Library/Messages/chat.db?mode=ro"));
        assert_eq!(store_uri("relative"), None);
        assert_eq!(store_uri("/Users/a\0b"), None);
    }

    #[test]
    fn chats_list_ids_names_and_handles_and_no_text() {
        let printed =
            "[{\"id\":42,\"name\":\"Family\",\"handles\":\"+351912345678\\nana@example.com\"},\n{\"id\":7,\"name\":\"\",\"handles\":\"+15555550100\"}]\n";
        let text = chats_found(printed).expect("chats").finish();
        assert_eq!(text, "42 \"Family\" with +351912345678, ana@example.com\n7 with +15555550100\n");
        assert_eq!(chats_found("").expect("none").finish(), "No chats in Messages.");
        for unreadable in ["[{\"id\":\"42\",\"name\":\"\",\"handles\":\"\"}]", "{}", "[1]", "not json", "[{\"id\":1}]"] {
            assert_eq!(chats_found(unreadable).err(), Some(Unfound::Unreadable), "{unreadable}");
        }
    }

    fn row(id: i64, mine: u8, who: &str, at: &str, text: Option<&str>, body: Option<&str>, files: u8) -> String {
        let text = text.map_or_else(|| String::from("null"), |text| serde_json::to_string(text).expect("json"));
        let body = body.map_or_else(|| String::from("null"), |body| format!("\"{body}\""));
        format!("{{\"kind\":\"message\",\"id\":{id},\"mine\":{mine},\"who\":\"{who}\",\"at\":\"{at}\",\"text\":{text},\"body\":{body},\"files\":{files}}}")
    }

    // "Hi there" in an attributed string, as the store keeps a message whose text column is empty.
    const ARCHIVED: &str = "040B73747265616D747970656481E803840140848484124E5341747472696275746564537472696E67008484084E534F626A65637400859284\
                            8484084E53537472696E67019484012B084869207468657265868402694901088692";

    #[test]
    fn messages_come_oldest_first_with_who_and_when_and_are_masked() {
        let chat = "{\"kind\":\"chat\",\"id\":42,\"mine\":0,\"who\":\"Family\",\"at\":\"\",\"text\":null,\"body\":null,\"files\":0}";
        let rows = [
            chat.to_owned(),
            row(903, 0, "+351912345678", "2026-10-25 14:05:09", Some("Your code is 482913"), None, 0),
            row(902, 1, "", "2026-10-25 14:03:00", None, Some(ARCHIVED.replace(' ', "").as_str()), 0),
            row(901, 0, "+351912345678", "2026-10-25 14:01:30", Some("\u{fffc}look"), None, 1),
            row(900, 0, "+351912345678", "2026-10-25 14:00:00", None, None, 1),
        ];
        let printed = format!("[{}]\n", rows.join(",\n"));
        let text = messages_found(&printed).expect("messages").finish();
        assert_eq!(
            text,
            "In \"Family\":\n\
             2026-10-25 14:00 +351912345678: [attachment]\n\
             2026-10-25 14:01 +351912345678: [attachment]look\n\
             2026-10-25 14:03 the person: Hi there\n\
             2026-10-25 14:05 +351912345678: Your code is [code]\n"
        );
    }

    #[test]
    fn a_chat_that_is_not_there_and_one_with_no_messages_are_told_apart() {
        assert_eq!(messages_found("").err(), Some(Unfound::NoChat));
        let empty = "[{\"kind\":\"chat\",\"id\":5,\"mine\":0,\"who\":\"\",\"at\":\"\",\"text\":null,\"body\":null,\"files\":0}]";
        assert_eq!(messages_found(empty).expect("a chat").finish(), "No messages in this chat.");
        // A message with no time the query writes, or a row of a kind it doesn't give, is no result.
        let bad_time = format!("[{}]", row(1, 0, "+351912345678", "yesterday", Some("hi"), None, 0));
        assert_eq!(messages_found(&bad_time).err(), Some(Unfound::Unreadable));
        assert_eq!(messages_found("[{\"kind\":\"other\"}]").err(), Some(Unfound::Unreadable));
        // Archived text that can't be read says so, and never shows its bytes.
        let unreadable =
            format!("[{empty_row},{}]", row(2, 0, "a@example.com", "2026-10-25 09:00:00", None, Some("00FF"), 0), empty_row = &empty[1..empty.len() - 1]);
        assert!(messages_found(&unreadable).expect("a chat").finish().ends_with("a@example.com: [no text it can read]\n"));
    }

    #[test]
    fn a_chat_opens_by_a_link_naming_only_its_handles() {
        let handles = |list: &[&str]| list.iter().map(|handle| (*handle).to_owned()).collect::<Vec<_>>();
        let url = |list: &[&str]| link(&handles(list)).map(|link| (link.app(), link.url().to_owned()));
        assert_eq!(url(&["+351912345678"]), Some((MESSAGES_APP, String::from("sms:%2B351912345678"))));
        assert_eq!(url(&["ana@example.com", "+15555550100"]), Some((MESSAGES_APP, String::from("sms:/open?addresses=ana@example.com,%2B15555550100"))));
        assert_eq!(handles_found("[{\"handle\":\"+351912345678\"}]"), Ok(handles(&["+351912345678"])));
        assert_eq!(handles_found(""), Err(Unfound::NoChat));
        for refused in [
            handles(&[]),
            handles(&["urn:biz:1234"]),
            handles(&["12345"]),
            handles(&["+351912345678", "a@b"]),
            handles(&["ana@example.com&body=hi"]),
            (0..33).map(|n| format!("+1555555{n:04}")).collect(),
        ] {
            assert_eq!(link(&refused), None, "{refused:?}");
        }
    }
}
