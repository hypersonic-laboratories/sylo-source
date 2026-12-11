//! The runner for the host's own scripts. It takes a `ScriptId` and nothing else that could name a script: the text it hands the
//! system's script runner is the one compiled into this app. What a call asks for goes in as JSON on the script's standard input, never
//! on its command line, where any process of the same account could read it. The script runs with an empty environment, its output is
//! read up to a limit, and the call's own wait ends it when the call is stopped or out of time.

use std::io::{self, Read, Write};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::thread;

use super::super::commands::Unread;
use super::super::queue::Stop;
use super::super::scripted::ScriptId;

const OSASCRIPT: &str = "/usr/bin/osascript";
/// The most a script may print.
const MAX_OUTPUT: usize = 1024 * 1024;

/// A tool as the host starts one: nothing of this app's environment, a fixed place to look for nothing else, and pipes of its own.
pub fn prepared(program: &str) -> Command {
    let mut command = Command::new(program);
    command.env_clear().env("PATH", "/usr/bin:/bin").current_dir("/");
    command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    command
}

/// The command that runs `script`: its text as compiled in, and no word of any call.
pub fn command(script: ScriptId) -> Command {
    let mut command = prepared(OSASCRIPT);
    command.args(["-l", "JavaScript", "-e", script.source()]);
    command
}

/// Runs `command` with `input` on its standard input and gives what it printed. `wait` is the call's own wait, which ends the process
/// when the call is stopped. Output past the limit, a failure to start, a status that isn't success and text that isn't UTF-8 all fail.
pub fn run(mut command: Command, input: Vec<u8>, wait: &dyn Fn(&mut Child) -> Result<ExitStatus, Stop>) -> Result<String, Unread> {
    let mut child = command.spawn().map_err(|_| Unread::Failed)?;
    // Written and read beside the wait, so a script that never reads, or prints without end, can't hold the call past its time.
    let writer = child.stdin.take().map(|mut stdin| thread::spawn(move || stdin.write_all(&input)));
    let reader = child.stdout.take().map(|mut stdout| {
        thread::spawn(move || {
            let mut printed = Vec::new();
            let read = (&mut stdout).take(MAX_OUTPUT as u64 + 1).read_to_end(&mut printed);
            // Past the limit nothing more is kept, and the rest is drained so the script can end.
            let _ = io::copy(&mut stdout, &mut io::sink());
            read.map(|_| printed)
        })
    });
    let ended = wait(&mut child);
    let written = writer.and_then(|writer| writer.join().ok()).is_some_and(|written| written.is_ok());
    let printed = reader.and_then(|reader| reader.join().ok()).and_then(Result::ok);
    let status = ended.map_err(Unread::Stopped)?;
    match printed {
        Some(printed) if status.success() && written && printed.len() <= MAX_OUTPUT => String::from_utf8(printed).map_err(|_| Unread::Failed),
        _ => Err(Unread::Failed),
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;
    use std::process::{Child, Command, ExitStatus};
    use std::thread;
    use std::time::{Duration, Instant};

    use serde_json::{Value, json};

    use super::{MAX_OUTPUT, OSASCRIPT, command, prepared, run};
    use crate::hands::commands::Unread;
    use crate::hands::queue::Stop;
    use crate::hands::scripted::ScriptId;
    use crate::hands::testing::TempDir;

    fn waits(child: &mut Child) -> Result<ExitStatus, Stop> {
        child.wait().map_err(|_| Stop::Cancelled)
    }

    // The call's own wait, as the single entry gives it: the process is ended when the time is up.
    fn waits_for(limit: Duration) -> impl Fn(&mut Child) -> Result<ExitStatus, Stop> {
        move |child| {
            let started = Instant::now();
            loop {
                if let Ok(Some(status)) = child.try_wait() {
                    return Ok(status);
                }
                if started.elapsed() >= limit {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(Stop::Budget);
                }
                thread::sleep(Duration::from_millis(10));
            }
        }
    }

    #[test]
    fn runner_takes_only_registered_scripts() {
        // A script is named by its id alone, and each id runs the text compiled in for it, as JavaScript, with nothing after it.
        for script in ScriptId::ALL {
            let command = command(script);
            assert_eq!(command.get_program(), OSASCRIPT);
            let args: Vec<_> = command.get_args().collect();
            assert_eq!(args.len(), 4);
            assert_eq!(args[..3], ["-l", "JavaScript", "-e"]);
            assert_eq!(args[3].to_str(), Some(script.source()));
            assert_eq!(command.get_current_dir(), Some(Path::new("/")));
        }
        // Nothing of this app's environment reaches a tool.
        let environment = run(prepared("/usr/bin/env"), Vec::new(), &waits).expect("the environment");
        assert_eq!(environment, "PATH=/usr/bin:/bin\n");
    }

    #[test]
    fn payload_never_in_argv() {
        // What a call asks for can't be on the command line: the command is built before any input is known, from the id alone.
        let payload = "{\"do\":\"add\",\"html\":\"<div>a private note</div>\"}";
        for script in ScriptId::ALL {
            let command = command(script);
            assert!(command.get_args().all(|arg| !arg.to_string_lossy().contains("a private note")));
            assert!(command.get_envs().all(|(name, value)| name == "PATH" && value.is_some_and(|value| value == "/usr/bin:/bin")));
        }
        // It goes in on standard input, whole: a tool that prints what it reads gives it back.
        assert_eq!(run(prepared("/bin/cat"), payload.as_bytes().to_vec(), &waits).as_deref(), Ok(payload));
    }

    #[test]
    fn timeout_kills_child() {
        // A tool that neither reads nor ends: the call's wait ends it, and the megabyte it never read holds nothing up.
        let mut sleeps = prepared("/bin/sleep");
        sleeps.arg("30");
        let started = Instant::now();
        let ended = run(sleeps, vec![b'x'; MAX_OUTPUT], &waits_for(Duration::from_millis(200)));
        assert_eq!(ended, Err(Unread::Stopped(Stop::Budget)));
        assert!(started.elapsed() < Duration::from_secs(10), "the wait ended with the process");
        // One that prints without end is ended the same way, and gives nothing.
        let ended = run(prepared("/usr/bin/yes"), Vec::new(), &waits_for(Duration::from_millis(200)));
        assert_eq!(ended, Err(Unread::Stopped(Stop::Budget)));
    }

    #[test]
    fn output_is_read_up_to_its_limit_and_strictly() {
        assert_eq!(run(prepared("/bin/cat"), vec![b'a'; MAX_OUTPUT], &waits).map(|printed| printed.len()), Ok(MAX_OUTPUT));
        assert_eq!(run(prepared("/bin/cat"), vec![b'a'; MAX_OUTPUT + 1], &waits), Err(Unread::Failed), "more than a script may print");
        assert_eq!(run(prepared("/bin/cat"), vec![0xff, 0xfe], &waits), Err(Unread::Failed), "not text");
        assert_eq!(run(prepared("/usr/bin/false"), Vec::new(), &waits), Err(Unread::Failed), "a tool that failed");
        assert_eq!(run(prepared("/nonexistent/tool"), Vec::new(), &waits), Err(Unread::Failed), "a tool that isn't there");
    }

    // Stand-ins for everything a script reaches outside itself: the bridge to the system (`$`, `ObjC`) and the app it scripts
    // (`Application`). The script's own text runs between them as it ships, with those three names bound to the stand-ins, so no app
    // and no store of the person's is asked anything. What the test sets up comes in on standard input as `world` and `asked`; what
    // the script answered and what it changed in the stand-ins goes out.
    const STAND_INS: &str = r#"
ObjC.import("Foundation");
const given = JSON.parse($.NSString.alloc.initWithDataEncoding($.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile, 4).js);
const world = given.world;
const did = { written: [], deleted: [], made: [], saved: [], removed: [] };
const nil = { isNil: () => true, isKindOfClass: () => false, js: undefined };
const classes = { NSString: {}, NSDictionary: {} };
const text = (value) => (value === undefined || value === null ? nil : { isNil: () => false, isKindOfClass: (kind) => kind === classes.NSString, js: value });
const list = (items) => ({ isNil: () => false, count: String(items.length), objectAtIndex: (at) => items[at] });
const table = (object) => ({
  isNil: () => false,
  isKindOfClass: (kind) => kind === classes.NSDictionary,
  allKeys: list(Object.keys(object)),
  objectForKey: (key) => (typeof object[key] === "object" ? table(object[key]) : text(object[key])),
});
const date = (seconds) => ({
  isNil: () => false,
  timeIntervalSince1970: seconds,
  dateByAddingTimeInterval: (more) => date(seconds + more),
  timeIntervalSinceDate: (other) => seconds - other.timeIntervalSince1970,
});
const formatter = () => {
  const made = { setLocale: () => {}, setDateFormat: (format) => { made.format = format; } };
  made.stringFromDate = (day) => text(`${made.format.length > 10 ? "minute" : "day"} ${day.timeIntervalSince1970}`);
  return made;
};
const event = (held) => ({
  eventIdentifier: text(held.key),
  get startDate() { return date(held.start); },
  get endDate() { return date(held.end); },
  get isAllDay() { return held.allDay === true; },
  get title() { return text(held.title); },
  get location() { return text(held.place); },
  calendar: { title: text(held.calendar), allowsContentModifications: held.readOnly !== true },
  setTitle: (title) => { held.title = title; },
  setLocation: (place) => { held.place = place; },
  setNotes: (note) => { held.note = note; },
  setAllDay: (allDay) => { held.allDay = allDay; },
  setStartDate: (start) => { held.start = start.timeIntervalSince1970; },
  setEndDate: (end) => { held.end = end.timeIntervalSince1970; },
  held: held,
});
const store = {
  predicateForEventsWithStartDateEndDateCalendars: (from, until) => ({ from: from.timeIntervalSince1970, until: until.timeIntervalSince1970 }),
  eventsMatchingPredicate: (around) => list(world.events.filter((held) => held.start <= around.until && held.end >= around.from).map(event)),
  saveEventSpanCommitError: (saved, span, commit) => { did.saved.push({ event: saved.held, span: span, commit: commit }); return true; },
  removeEventSpanCommitError: (removed, span, commit) => { did.removed.push({ event: removed.held, span: span, commit: commit }); return true; },
};
const bridge = Object.assign(() => nil, {
  NSString: Object.assign(classes.NSString, { alloc: { initWithDataEncoding: () => text(JSON.stringify(given.asked)) } }),
  NSDictionary: Object.assign(classes.NSDictionary, { dictionaryWithContentsOfFile: () => (world.words === undefined ? nil : table(world.words)) }),
  NSFileHandle: { fileHandleWithStandardInput: { readDataToEndOfFile: {} } },
  NSDateFormatter: { alloc: { get init() { return formatter(); } } },
  NSLocale: { localeWithLocaleIdentifier: () => ({}) },
  NSDate: { dateWithTimeIntervalSince1970: date },
  EKEventStore: { authorizationStatusForEntityType: () => String(world.access), alloc: { init: store } },
});
const note = (id) => {
  const held = () => world.notes.find((each) => each.id === id);
  const made = {
    id: () => id,
    exists: () => held() !== undefined,
    passwordProtected: () => held().locked === true,
    container: () => ({ name: () => held().folder }),
    name: () => held().title,
    plaintext: () => held().text,
    attachments: { get length() { return held().attachments || 0; } },
  };
  Object.defineProperty(made, "body", { get: () => () => held().body, set: (body) => { did.written.push({ id: id, body: body }); held().body = body; } });
  return made;
};
const several = (notes) => ({
  length: notes.length,
  id: () => notes.map((each) => each.id),
  modificationDate: () => notes.map((each) => new Date(each.changed)),
  passwordProtected: () => notes.map((each) => each.locked === true),
});
const folder = (name) => ({ id: () => name, name: () => name });
const app = (name) => {
  if (name !== "Notes") {
    throw new Error("a script named another app");
  }
  return {
    notes: {
      byId: note,
      whose: (asked) => {
        const query = asked._or[0].name._contains;
        return several(world.notes.filter((each) => each.title.includes(query) || each.text.includes(query)));
      },
    },
    folders: { byId: folder, whose: (asked) => world.folders.filter((each) => each === asked.name).map(folder) },
    defaultAccount: { defaultFolder: folder("Notes") },
    make: (asked) => { did.made.push({ into: asked.at.name(), body: asked.withProperties.body }); return { id: () => "made" }; },
    delete: (gone) => { did.deleted.push(gone.id()); },
  };
};
"#;

    // Runs a script's own text between the stand-ins, and gives what it answered and what it did to them.
    fn among_stand_ins(script: ScriptId, world: &Value, asked: &Value) -> (Value, Value) {
        let source = script.source().strip_suffix(";\n").expect("one expression, called where it stands");
        let harness = format!(
            "{STAND_INS}const answered = ((Application, $, ObjC) => {source})(app, bridge, {{ import: () => {{}} }});\nJSON.stringify({{ answered: JSON.parse(answered), did: did }});"
        );
        let mut command = prepared(OSASCRIPT);
        command.args(["-l", "JavaScript", "-e", &harness]);
        let printed = run(command, json!({"world": world, "asked": asked}).to_string().into_bytes(), &waits).expect("the script ran among its stand-ins");
        let printed: Value = serde_json::from_str(&printed).expect("what the stand-ins saw");
        (printed["answered"].clone(), printed["did"].clone())
    }

    fn nothing_done() -> Value {
        json!({"written": [], "deleted": [], "made": [], "saved": [], "removed": []})
    }

    // The Notes script changes a note only while it still is what the host looked at, and never one that is locked or put away.
    #[test]
    fn the_notes_script_changes_only_the_note_that_was_looked_at() {
        let words = json!({"en": {"Recently Deleted": "Recently Deleted", "Other": "x"}, "de": {"Recently Deleted": "Zuletzt gelöscht"}, "LocProvenance": "x"});
        let plain = "<div><h1>Groceries</h1></div>\n<div>eggs</div>";
        let world = json!({
            "words": words,
            "folders": ["Notes", "Lists", "Lists", "Zuletzt gelöscht"],
            "notes": [
                {"id": "n1", "title": "Groceries", "folder": "Lists", "body": plain, "text": "Groceries\neggs", "changed": "2026-10-10T08:00:00Z"},
                {"id": "n2", "title": "Diary", "folder": "Notes", "body": "<div>Diary</div>", "text": "Diary eggs", "locked": true, "changed": "2026-10-12T08:00:00Z"},
                {"id": "n3", "title": "Old eggs", "folder": "ZULETZT GELÖSCHT", "body": "<div>Old eggs</div>", "text": "Old eggs", "changed": "2026-10-11T08:00:00Z"},
                {"id": "n4", "title": "Eggs to buy", "folder": "Notes", "body": "<div>Eggs to buy</div>", "text": "Eggs to buy: eggs", "attachments": 2, "changed": "2026-10-11T09:00:00Z"},
            ],
        });
        let asks = |asked: Value| among_stand_ins(ScriptId::Notes, &world, &asked);
        let no = |why: &str| (json!({"no": why}), nothing_done());
        // The looks: a note as it is named, and for one that is added to, all of what it holds.
        assert_eq!(asks(json!({"do": "find", "id": "n1"})), (json!({"ok": {"title": "Groceries", "folder": "Lists"}}), nothing_done()));
        assert_eq!(
            asks(json!({"do": "appendable", "id": "n4"})).0,
            json!({"ok": {"title": "Eggs to buy", "folder": "Notes", "body": "<div>Eggs to buy</div>", "text": "Eggs to buy: eggs", "attachments": 2}})
        );
        // Deleted only while it has the title the host read; with another, or with none given, it stays.
        let (answered, did) = asks(json!({"do": "delete", "id": "n1", "expect": {"title": "Groceries"}}));
        assert_eq!((answered, &did["deleted"], &did["written"]), (json!({"ok": {"title": "Groceries"}}), &json!(["n1"]), &json!([])));
        for expect in [json!({"title": "Shopping"}), json!({"title": "groceries"}), json!({}), json!({"title": 7}), Value::Null] {
            let mut asked = json!({"do": "delete", "id": "n1"});
            if !expect.is_null() {
                asked["expect"] = expect;
            }
            assert_eq!(asks(asked.clone()), no("changed"), "{asked}");
        }
        // Added to only while it holds exactly the text the host read, and then written as that text with the new text after it.
        let append = |expect: Value| asks(json!({"do": "append", "id": "n1", "html": "<div>bread</div>", "expect": expect}));
        let (answered, did) = append(json!({"title": "Groceries", "body": plain}));
        assert_eq!(answered, json!({"ok": {"title": "Groceries"}}));
        assert_eq!((&did["written"], &did["deleted"]), (&json!([{"id": "n1", "body": format!("{plain}<div>bread</div>")}]), &json!([])));
        assert_eq!(append(json!({"title": "Groceries", "body": format!("{plain}<div>milk</div>")})), no("changed"), "the note gained a line");
        assert_eq!(append(json!({"title": "Shopping", "body": plain})), no("changed"), "the note was renamed");
        assert_eq!(append(json!({"title": "Groceries"})), no("changed"), "nothing to hold the text to");
        let with_attachment =
            json!({"do": "append", "id": "n4", "html": "<div>bread</div>", "expect": {"title": "Eggs to buy", "body": "<div>Eggs to buy</div>"}});
        assert_eq!(asks(with_attachment), no("changed"), "a note with attachments is never written back");
        // A locked note, one in Recently Deleted under any of its names, and one that isn't there, are no note for any action.
        for id in ["n2", "n3", "n9"] {
            for action in ["find", "appendable", "read", "delete", "append"] {
                let asked = json!({"do": action, "id": id, "html": "<div>x</div>", "expect": {"title": "Old eggs", "body": "<div>Old eggs</div>"}});
                assert_eq!(asks(asked), no("not_found"), "{action} {id}");
            }
        }
        // A search lists neither, latest change first, and no more than asked for.
        let found = asks(json!({"do": "search", "query": "ggs", "limit": 5})).0;
        let ids: Vec<&str> = found["ok"]["notes"].as_array().expect("notes").iter().filter_map(|note| note["id"].as_str()).collect();
        assert_eq!(ids, ["n4", "n1"]);
        assert_eq!(asks(json!({"do": "search", "query": "ggs", "limit": 1})).0["ok"]["notes"].as_array().map(Vec::len), Some(1));
        // A new note goes into the one folder by that name: not into one of two, and never into Recently Deleted.
        let add = |folder: Value| {
            let mut asked = json!({"do": "add", "html": "<div>New</div>"});
            if !folder.is_null() {
                asked["folder"] = folder;
            }
            asks(asked)
        };
        assert_eq!(add(json!("Notes")).1["made"], json!([{"into": "Notes", "body": "<div>New</div>"}]));
        assert_eq!(add(Value::Null).1["made"], json!([{"into": "Notes", "body": "<div>New</div>"}]));
        for folder in ["Lists", "Nowhere", "Zuletzt gelöscht", "recently deleted"] {
            assert_eq!(add(json!(folder)), no("not_found"), "{folder}");
            assert_eq!(asks(json!({"do": "folder", "folder": folder})), no("not_found"), "{folder}");
        }
        // An action the script doesn't have, an inherited name among them, does nothing.
        for action in ["rename", "toString", "constructor", "__proto__"] {
            assert_eq!(asks(json!({"do": action, "id": "n1"})), no("failed"), "{action}");
        }
        // Without the names Recently Deleted goes by, a note that was put away can't be told from the others: nothing is read or done.
        let mut unnamed = world.clone();
        unnamed.as_object_mut().expect("the world").remove("words");
        for action in ["find", "appendable", "read", "delete", "append", "search", "add", "folder"] {
            let asked = json!({"do": action, "id": "n1", "query": "eggs", "limit": 5, "html": "<div>x</div>", "expect": {"title": "Groceries", "body": plain}});
            assert_eq!(among_stand_ins(ScriptId::Notes, &unnamed, &asked), no("failed"), "{action}");
        }
        let no_such_words = json!({"words": {"en": {"Other": "x"}}, "folders": [], "notes": world["notes"]});
        assert_eq!(among_stand_ins(ScriptId::Notes, &no_such_words, &json!({"do": "read", "id": "n1"})), no("failed"));
    }

    // The Calendar script changes or removes one occurrence, only while it still is what the host looked at, and only with full access.
    #[test]
    fn the_calendar_script_changes_only_the_one_event_that_was_looked_at() {
        let weekly = |start: i64, title: &str| json!({"key": "K:weekly", "start": start, "end": start + 2700, "title": title, "calendar": "Home"});
        let world = json!({
            "access": 3,
            "events": [
                weekly(1_000_000, "Dentist"),
                weekly(1_604_800, "Dentist"),
                {"key": "K:shared", "start": 2_000_000, "end": 2_003_600, "title": "Standup", "calendar": "Team", "readOnly": true},
                weekly(3_000_000, "Dentist"),
                weekly(3_000_000, "Dentist, moved here"),
            ],
        });
        let asks = |asked: Value| among_stand_ins(ScriptId::Calendar, &world, &asked);
        let no = |why: &str| (json!({"no": why}), nothing_done());
        let expect = json!({"title": "Dentist", "start": "minute 1000000", "end": "minute 1002700"});
        // The look gives the occurrence that starts at that second, of the event with that id.
        let (found, did) = asks(json!({"do": "find", "key": "K:weekly", "at": 1_000_000}));
        assert_eq!(did, nothing_done());
        assert_eq!(
            (&found["ok"]["title"], &found["ok"]["start"], &found["ok"]["end"], &found["ok"]["at"]),
            (&json!("Dentist"), &expect["start"], &expect["end"], &json!(1_000_000))
        );
        // Removed, or changed, as this event only (span 0), and committed: one occurrence, never the series.
        let (answered, did) = asks(json!({"do": "delete", "key": "K:weekly", "at": 1_000_000, "expect": expect}));
        assert_eq!(answered["ok"]["title"], json!("Dentist"));
        assert_eq!(did["removed"], json!([{"event": weekly(1_000_000, "Dentist"), "span": 0, "commit": true}]));
        assert_eq!(did["saved"], json!([]));
        let (answered, did) = asks(json!({"do": "change", "key": "K:weekly", "at": 1_000_000, "title": "Hygienist", "expect": expect}));
        assert_eq!(answered["ok"]["title"], json!("Hygienist"));
        assert_eq!(did["saved"], json!([{"event": weekly(1_000_000, "Hygienist"), "span": 0, "commit": true}]));
        assert_eq!(did["removed"], json!([]));
        // An event that is no longer what the host looked at (another title, or other times) is left alone; so is one with none given.
        for action in ["change", "delete"] {
            for changed in [
                json!({"title": "Lunch", "start": "minute 1000000", "end": "minute 1002700"}),
                json!({"title": "Dentist", "start": "minute 1000060", "end": "minute 1002700"}),
                json!({"title": "Dentist", "start": "minute 1000000", "end": "minute 1009999"}),
                json!({"title": "Dentist"}),
                json!({}),
            ] {
                let asked = json!({"do": action, "key": "K:weekly", "at": 1_000_000, "title": "Hygienist", "expect": changed});
                assert_eq!(asks(asked.clone()), no("changed"), "{asked}");
            }
            assert_eq!(asks(json!({"do": action, "key": "K:weekly", "at": 1_000_000, "title": "Hygienist"})), no("changed"), "{action} held to nothing");
            // Another occurrence's time with this one's id, an id nothing has, and two occurrences that can't be told apart: none.
            for (key, at) in [("K:weekly", 1_000_900), ("K:gone", 1_000_000), ("K:weekly", 3_000_000)] {
                assert_eq!(asks(json!({"do": action, "key": key, "at": at, "expect": expect})), no("not_found"), "{action} {key} {at}");
            }
            // An event in a calendar that takes no changes.
            assert_eq!(asks(json!({"do": action, "key": "K:shared", "at": 2_000_000, "expect": expect})), no("read_only"), "{action}");
        }
        assert_eq!(asks(json!({"do": "find", "key": "K:shared", "at": 2_000_000})), no("read_only"));
        assert_eq!(asks(json!({"do": "find", "key": "K:weekly", "at": 3_000_000})), no("not_found"));
        // Anything but full access, write-only among it, and the script touches no event.
        for access in [0, 1, 2, 4] {
            let mut closed = world.clone();
            closed["access"] = json!(access);
            for action in ["find", "delete", "change", "list"] {
                let asked = json!({"do": action, "key": "K:weekly", "at": 1_000_000, "expect": expect, "from": "2026-10-12", "days": 1});
                assert_eq!(among_stand_ins(ScriptId::Calendar, &closed, &asked), no("calendars"), "{action} with access {access}");
            }
        }
        for action in ["rename", "toString", "constructor"] {
            assert_eq!(asks(json!({"do": action, "key": "K:weekly", "at": 1_000_000})), no("failed"), "{action}");
        }
    }

    // Each script is JavaScript the system's own compiler takes. Nothing is run: no app is asked anything.
    #[test]
    fn every_script_compiles() {
        let out = TempDir::new("scripts");
        for (script, file) in [(ScriptId::Ocr, "ocr.js"), (ScriptId::Notes, "notes.js"), (ScriptId::Calendar, "calendar.js")] {
            let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/hands/scripts").join(file);
            assert_eq!(std::fs::read_to_string(&source).ok().as_deref(), Some(script.source()), "{file} is the text compiled in");
            let compiled = Command::new("/usr/bin/osacompile")
                .args(["-l", "JavaScript", "-o"])
                .arg(out.path().join(file).with_extension("scpt"))
                .arg(&source)
                .status()
                .expect("the system's script compiler");
            assert!(compiled.success(), "{file} doesn't compile");
        }
    }
}
