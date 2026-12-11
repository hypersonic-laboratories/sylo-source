//! Messages' own store, read for `messages_read` and, with Full Disk Access, for the chats (`hands::chats` holds the queries and reads what
//! they print). The system's SQLite shell runs one fixed query on the store, opened read-only through a `mode=ro` URI with `-readonly` and the
//! shell's safe mode; what the call adds, numbers alone, goes in on the shell's standard input with the query, never on its command line. It
//! runs with an empty environment, its output is read up to a limit, and the call's own wait ends it when the call is stopped. No chat opens
//! on screen, so nothing shows as read.

use std::process::{Child, Command, ExitStatus};

use super::super::chats::{self, Query};
use super::super::commands::Unread;
use super::super::queue::Stop;
use super::osascript;

/// The command that runs a query on the store under `home`: the shell, its fixed options and the store's URI, and no word of any call.
pub fn command(home: &str) -> Option<Command> {
    let uri = chats::store_uri(home)?;
    let mut command = osascript::prepared(chats::SQLITE);
    command.args(chats::OPTIONS).arg(uri);
    Some(command)
}

/// Runs `query` on the store under `home` and gives what the shell printed.
pub fn read(home: &str, query: Query, wait: &dyn Fn(&mut Child) -> Result<ExitStatus, Stop>) -> Result<String, Unread> {
    let command = command(home).ok_or(Unread::Failed)?;
    osascript::run(command, query.input().into_bytes(), wait)
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::process::{Child, ExitStatus};

    use super::{command, read};
    use crate::hands::chats::{ChatId, Query, chats_found, messages_found};
    use crate::hands::commands::Unread;
    use crate::hands::queue::Stop;
    use crate::hands::testing::TempDir;

    fn waits(child: &mut Child) -> Result<ExitStatus, Stop> {
        child.wait().map_err(|_| Stop::Cancelled)
    }

    #[test]
    fn the_shell_opens_the_store_read_only_with_nothing_of_the_call_on_its_command_line() {
        let built = command("/Users/ana").expect("a command");
        assert_eq!(built.get_program(), "/usr/bin/sqlite3");
        let args: Vec<_> = built.get_args().filter_map(|arg| arg.to_str()).collect();
        assert_eq!(args, ["-readonly", "-safe", "-bail", "-batch", "-json", "file:/Users/ana/Library/Messages/chat.db?mode=ro"]);
        assert!(built.get_envs().all(|(name, value)| name == "PATH" && value.is_some_and(|value| value == "/usr/bin:/bin")));
        assert!(command("relative").is_none());
    }

    // A store of the test's own, with the tables and columns Messages' has, read through the system's shell as the host reads the real one.
    fn store() -> TempDir {
        let home = TempDir::new("chatdb");
        let folder = home.path().join("Library/Messages");
        fs::create_dir_all(&folder).expect("the folder");
        let made = std::process::Command::new("/usr/bin/sqlite3")
            .arg(folder.join("chat.db"))
            .arg(concat!(
                "CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, display_name TEXT);",
                "CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);",
                "CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);",
                "CREATE TABLE message (ROWID INTEGER PRIMARY KEY, handle_id INTEGER, is_from_me INTEGER, date INTEGER, text TEXT, attributedBody BLOB,",
                " cache_has_attachments INTEGER, item_type INTEGER, associated_message_type INTEGER);",
                "CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);",
                "INSERT INTO chat VALUES (3, 'Book club'), (4, NULL);",
                "INSERT INTO handle VALUES (1, '+15555550100'), (2, 'ana@example.com');",
                "INSERT INTO chat_handle_join VALUES (3, 1), (3, 2), (4, 2);",
                "INSERT INTO message VALUES (10, 1, 0, 783000000000000000, 'First', NULL, 0, 0, 0);",
                "INSERT INTO message VALUES (11, 0, 1, 783000060000000000, NULL, NULL, 1, 0, 0);",
                "INSERT INTO message VALUES (12, 1, 0, 783000120000000000, 'Loved First', NULL, 0, 0, 2000);",
                "INSERT INTO message VALUES (13, 2, 0, 783000180000000000, 'Last', NULL, 0, 0, 0);",
                "INSERT INTO chat_message_join VALUES (3, 10), (3, 11), (3, 12), (3, 13);",
            ))
            .status()
            .expect("sqlite3");
        assert!(made.success());
        home
    }

    #[test]
    fn the_store_is_read_with_the_fixed_queries_and_left_as_it_was() {
        let home = store();
        let root = home.path().to_str().expect("a path").to_owned();
        let before = fs::read(home.path().join("Library/Messages/chat.db")).expect("the store");
        let chats = read(&root, Query::Chats { limit: 10 }, &waits).expect("the chats");
        assert_eq!(chats_found(&chats).expect("chats").finish(), "3 \"Book club\" with +15555550100, ana@example.com\n4 with ana@example.com\n");
        let chat = ChatId::parse("3").expect("an id");
        let printed = read(&root, Query::Messages { chat, limit: 2 }, &waits).expect("the messages");
        let text = messages_found(&printed).expect("messages").finish();
        // The two latest, oldest first, without the reaction; times on the Mac's own clock.
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 3, "{text}");
        assert_eq!(lines[0], "In \"Book club\":");
        assert!(lines[1].ends_with(" the person: [attachment]") && lines[2].ends_with(" ana@example.com: Last"), "{text}");
        let none = read(&root, Query::Messages { chat: ChatId::parse("99").expect("an id"), limit: 5 }, &waits).expect("nothing");
        assert!(messages_found(&none).is_err());
        assert_eq!(fs::read(home.path().join("Library/Messages/chat.db")).expect("the store"), before, "nothing written");
        // No store, nothing read.
        let empty = TempDir::new("chatdb-none");
        assert_eq!(read(empty.path().to_str().expect("a path"), Query::Chats { limit: 1 }, &waits), Err(Unread::Failed));
    }
}
