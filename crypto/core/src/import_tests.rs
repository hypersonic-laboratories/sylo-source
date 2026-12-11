//! An import as a device runs it: another manager's export read and sealed in one step, each login and seed a vault record of its own that
//! opens as one, the seed naming its login, and nothing but records and counts coming back.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::Write;

use crate::cbor::{Map, Value};
use crate::chain::{Chain, Verifier};
use crate::dev::{DevDevice, EpochPlan};
use crate::error::Code;
use crate::import::{Counts, Held, ImportedPassword, Stored, import_logins};
use crate::otp;
use crate::test_support::{Counter, T0, plans};
use crate::vault_items::{Record, ServedLogin};

const NOW: u64 = T0 + 1_000;

/// `counts` with `rows` filled in as the eight counts that say what became of a row add up (the tests name those, not the total).
fn with_rows(counts: Counts) -> Counts {
    Counts { rows: accounted(&counts), ..counts }
}

/// A login the vault holds with a password, as an import is told what it holds (rule 192, step 6).
fn held_with<'a>(origin: &'a str, username: &'a str, password: &'a str) -> Held<'a> {
    Held { origin, username, has_password: true, record: None, stored: Some(Stored { password: Some(password), note: None, title: None }) }
}

/// A login the vault holds with no password and nothing else, with its record.
fn held_without<'a>(origin: &'a str, username: &'a str, record: ServedLogin<'a>) -> Held<'a> {
    Held { origin, username, has_password: false, record: Some(record), stored: Some(Stored::default()) }
}
const BITWARDEN: &str = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
    ,,login,Example,,,0,https://login.example.com/signin,ana@example.com,correct horse,JBSWY3DPEHPK3PXP\n\
    ,,login,Forum,,,0,http://forum.example.com,ana,battery staple,\n\
    ,,login,Bank,,,0,https://www.bank.example.com,ana,staple,\n\
    ,,login,Again,,,0,https://login.example.com,bob,again,\n\
    ,,note,A note,The note's text,,0,,,,\n";

#[test]
fn an_export_is_sealed_as_records_and_only_counts_come_back() {
    let random = &mut Counter(7300);
    let device = DevDevice::generate(random).unwrap();
    let mut epochs = plans();
    epochs.push(EpochPlan { scope: String::from("vault"), epoch: 1, from: T0 });
    epochs.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    let chain = Chain::verify(&[&device.genesis(T0, &epochs, random).unwrap()], Verifier::Development, None).unwrap();
    let root = device.root();
    // The vault holds bob's login at this site, with the password the file gives, as a sealed record the core opens to compare.
    let bobs = Map::new()
        .with("origins", Value::Array(alloc::vec![Value::text("https://login.example.com")]))
        .unwrap()
        .with("username", Value::text("bob"))
        .unwrap()
        .with("password", Value::text("again"))
        .unwrap();
    let bobs_id = crate::vault_items::new_id(random).unwrap();
    let bobs_envelope = root.seal_vault(&chain, &Record { kind: "login", id: &bobs_id, version: 1 }, &bobs, NOW - 5, random).unwrap();
    let served = ServedLogin { id: &bobs_id, version: 1, seen: Some(1), envelope: &bobs_envelope };
    let held = [Held { origin: "https://login.example.com", username: "bob", has_password: true, record: Some(served), stored: None }];
    let (records, counts) = root.import_logins(&chain, BITWARDEN.as_bytes(), &["bank.example.com"], &held, NOW, random).unwrap();
    assert_eq!(counts, with_rows(Counts { logins: 2, codes: 1, other: 1, never_fill: 1, duplicate: 1, fields: 1, ..Counts::default() }));
    // (`fields`: the duplicate row's title, which the login the vault holds doesn't have, goes nowhere and is counted.)
    let kinds: Vec<&str> = records.iter().map(|record| record.kind).collect();
    assert_eq!(kinds, ["login", "login", otp::KIND]);

    let open = |index: usize| {
        let record = &records[index];
        root.open_vault(&chain, &Record { kind: record.kind, id: &record.id, version: 1 }, None, &record.envelope).unwrap()
    };
    let first = open(0);
    assert_eq!(first.get("password").and_then(Value::as_text), Some("correct horse"));
    assert_eq!(first.get("at").and_then(Value::as_int), Some(i64::try_from(NOW).unwrap()));
    let forum = open(1);
    let origins: Vec<&str> = forum.get("origins").and_then(Value::as_array).unwrap().iter().filter_map(Value::as_text).collect();
    assert_eq!(origins, ["https://forum.example.com"]);
    let seed = open(2);
    assert_eq!(seed.get("login").and_then(Value::as_text), Some(records.first().unwrap().id.as_str()));
    assert_eq!(seed.get("username").and_then(Value::as_text), Some("ana@example.com"));
    assert_eq!(seed.get("secret").and_then(Value::as_bytes), Some(b"Hello!\xde\xad\xbe\xef".as_slice()));

    // Before the vault is added there is nothing to seal to, and a file the rules refuse seals nothing.
    let older = Chain::verify(&[&device.genesis(T0, &plans(), random).unwrap()], Verifier::Development, None).unwrap();
    assert_eq!(root.import_logins(&older, BITWARDEN.as_bytes(), &[], &[], NOW, random).err(), Some(Code::Internal));
    assert_eq!(root.import_logins(&chain, b"site,user\n", &[], &[], NOW, random).err(), Some(Code::InvalidObject));
}

#[test]
fn a_row_with_a_username_and_no_password_is_kept_and_a_row_with_neither_is_not() {
    let random = &mut Counter(7400);
    let device = DevDevice::generate(random).unwrap();
    let mut epochs = plans();
    epochs.push(EpochPlan { scope: String::from("vault"), epoch: 1, from: T0 });
    epochs.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    let chain = Chain::verify(&[&device.genesis(T0, &epochs, random).unwrap()], Verifier::Development, None).unwrap();
    let root = device.root();
    let file = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
        ,,login,Passwordless,,,0,https://login.example.com,ana@example.com,,\n\
        ,,login,Empty,,,0,https://empty.example.com,,,\n";
    let (records, counts) = root.import_logins(&chain, file.as_bytes(), &[], &[], NOW, random).unwrap();
    assert_eq!(counts, with_rows(Counts { logins: 1, unreadable: 1, no_password: 1, ..Counts::default() }));
    let record = &records[0];
    let item = root.open_vault(&chain, &Record { kind: record.kind, id: &record.id, version: 1 }, None, &record.envelope).unwrap();
    assert_eq!(item.get("username").and_then(Value::as_text), Some("ana@example.com"));
    assert!(item.get("password").is_none(), "a login of a site with no password holds none");
}

#[test]
fn the_general_reading_takes_each_member_from_the_first_name_it_tries_and_needs_an_address_and_a_password_name() {
    // `Url` before `Uri`, `Username` before `Login`, `Password` before `Pwd`: the first name of each list the header holds.
    let file = "Uri,Url,Login,Username,Pwd,Password\nhttps://wrong.example.com,https://right.example.com,wrong,right,wrong,right\n";
    let imported = import_logins(file.as_bytes(), &[], &[]).unwrap();
    let origins: Vec<&str> = imported.logins[0].get("origins").and_then(Value::as_array).unwrap().iter().filter_map(Value::as_text).collect();
    assert_eq!(origins, ["https://right.example.com"]);
    assert_eq!(imported.logins[0].get("username").and_then(Value::as_text), Some("right"));
    assert_eq!(imported.logins[0].get("password").and_then(Value::as_text), Some("right"));
    // An address alone, an account alone, or an address and an account with no password name (a list of contacts) is no login's header.
    for header in ["Url,Name\n", "Login,Pwd\n", "Name,Notes,Folder\n", "Url,Notes\n", "Website,Email\n"] {
        assert_eq!(import_logins(header.as_bytes(), &[], &[]).err(), Some(Code::InvalidObject), "{header}");
    }
    // An address and a password alone is one.
    assert_eq!(import_logins(b"Website,Pass\nhttps://a.example.com,secret\n", &[], &[]).unwrap().counts.logins, 1);
}

#[test]
fn a_row_with_a_password_takes_the_place_of_an_earlier_row_of_the_file_for_the_same_account_that_had_none() {
    let file = "name,url,username,password,note\n\
                Forum,https://forum.example.com,ana,,\n\
                Forum again,https://forum.example.com,ana,,\n\
                Forum,https://forum.example.com,ana,secret,kept\n\
                Forum,https://forum.example.com,ana,other,\n\
                Shop,https://shop.example.com,bob,,\n";
    let imported = import_logins(file.as_bytes(), &[], &[]).unwrap();
    // The second row is the first again but for a title: nothing is lost but the title, which is counted. The row with another password is a
    // login of its own, and said so.
    assert_eq!(imported.counts, with_rows(Counts { logins: 3, repeated: 1, merged: 1, no_password: 1, second_password: 1, fields: 1, ..Counts::default() }));
    let text = |login: usize, name: &str| imported.logins[login].get(name).and_then(Value::as_text).map(String::from);
    assert_eq!(text(0, "username").as_deref(), Some("ana"));
    assert_eq!(text(0, "password").as_deref(), Some("secret"), "the row with the password took the first row's place");
    assert_eq!(text(0, "note").as_deref(), Some("kept"));
    assert_eq!(text(1, "password").as_deref(), Some("other"));
    assert_eq!(text(2, "username").as_deref(), Some("bob"));
    // Against a login the vault holds with that password it is a duplicate.
    let held = [held_with("https://forum.example.com", "ana", "secret")];
    let again = import_logins(b"name,url,username,password,note\nForum,https://forum.example.com,ana,secret,\n", &[], &held).unwrap();
    assert_eq!(again.counts, with_rows(Counts { duplicate: 1, fields: 1, ..Counts::default() }), "its title is the one thing the vault's login lacks");
    assert!(again.passwords.is_empty());
}

#[test]
fn a_row_with_a_password_for_a_held_login_that_has_none_gives_it_the_password_once() {
    let record = |id| ServedLogin { id, version: 3, seen: None, envelope: &[] };
    let held = [
        held_without("https://forum.example.com", "ana", record("forum")),
        held_without("https://forum.example.org", "ana", record("forum")),
        held_without("https://shop.example.com", "bob", record("shop")),
        held_with("https://bank.example.com", "cy", "more"),
    ];
    let file = "name,url,username,password,note\n\
                Forum,https://forum.example.com,ana,secret,\n\
                Forum again,https://forum.example.com,ana,other,\n\
                Forum org,https://forum.example.org,ana,third,\n\
                Shop,https://shop.example.com,bob,,\n\
                Bank,https://bank.example.com,cy,more,\n";
    let imported = import_logins(file.as_bytes(), &[], &held).unwrap();
    // The first row gives the held login its password. The second, and the one at its other origin, have another password: each is a login of
    // its own, never lost and never written over the first. A row with no password for a login with none is a duplicate, and so is one whose
    // password the vault's login at that site holds.
    assert_eq!(imported.counts, with_rows(Counts { logins: 2, restored: 1, duplicate: 2, second_password: 2, fields: 3, ..Counts::default() }));
    let [given] = imported.passwords.as_slice() else { panic!("one password") };
    let ImportedPassword { held: at, password, note } = given;
    assert_eq!((*at, password.as_str(), note.is_none()), (0, "secret", true));
    let kept: Vec<_> = imported.logins.iter().map(|login| login.get("password").and_then(Value::as_text).unwrap()).collect();
    assert_eq!(kept, ["other", "third"]);
}

const ROBOFORM: &str = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
    Example,https://login.example.com/signin,https://login.example.com/,ana@example.com,correct horse,,Work,\n\
    Shop,,https://shop.example.com/,ana,battery staple,gift list,,\n\
    A bookmark,https://docs.example.com/,https://docs.example.com/,,,,Links,\n\
    A note,,,,,The note's text,,\n\
    No password,https://nopass.example.com,,ana,,,,\n\
    Bare host,shop.example.org,,ana,staple,,,\n";

#[test]
fn a_password_for_a_held_login_with_none_is_written_as_its_next_version_with_every_other_member_kept() {
    let random = &mut Counter(7500);
    let device = DevDevice::generate(random).unwrap();
    let mut epochs = plans();
    epochs.push(EpochPlan { scope: String::from("vault"), epoch: 1, from: T0 });
    epochs.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    let chain = Chain::verify(&[&device.genesis(T0, &epochs, random).unwrap()], Verifier::Development, None).unwrap();
    let root = device.root();
    // A login the vault holds with no password, at version 4, with a title, a note and a method.
    let contents = Map::new()
        .with("origins", Value::Array(alloc::vec![Value::text("https://forum.example.com")]))
        .unwrap()
        .with("username", Value::text("ana"))
        .unwrap()
        .with("title", Value::text("Forum"))
        .unwrap()
        .with("note", Value::text("kept"))
        .unwrap()
        .with("method", Value::text("social"))
        .unwrap()
        .with("provider", Value::text("Google"))
        .unwrap();
    let id = crate::vault_items::new_id(random).unwrap();
    let place = Record { kind: "login", id: &id, version: 4 };
    let envelope = root.seal_vault(&chain, &place, &contents, NOW - 5, random).unwrap();
    let served = ServedLogin { id: &id, version: 4, seen: Some(4), envelope: &envelope };
    let held = [Held { origin: "https://forum.example.com", username: "ana", has_password: false, record: Some(served), stored: None }];
    let file = "name,url,username,password,note\nForum,https://forum.example.com,ana,secret,\n";
    let (records, counts) = root.import_logins(&chain, file.as_bytes(), &[], &held, NOW, random).unwrap();
    assert_eq!(counts, with_rows(Counts { restored: 1, ..Counts::default() }));
    let [record] = records.as_slice() else { panic!("one record") };
    assert_eq!((record.kind, record.id.as_str(), record.version), ("login", id.as_str(), 5));
    let item = root.open_vault(&chain, &Record { kind: "login", id: &id, version: 5 }, Some(4), &record.envelope).unwrap();
    assert_eq!(item.get("password").and_then(Value::as_text), Some("secret"));
    for (name, value) in [("username", "ana"), ("title", "Forum"), ("note", "kept"), ("method", "social"), ("provider", "Google")] {
        assert_eq!(item.get(name).and_then(Value::as_text), Some(value), "{name}");
    }
    assert_eq!(item.get("at").and_then(Value::as_int), Some(i64::try_from(NOW).unwrap()));
    // The same record already holding a password now is not written over.
    let with_password = contents.clone().with("password", Value::text("first")).unwrap();
    let envelope = root.seal_vault(&chain, &place, &with_password, NOW - 5, random).unwrap();
    let held = [Held {
        origin: "https://forum.example.com",
        username: "ana",
        has_password: false,
        record: Some(ServedLogin { envelope: &envelope, ..served }),
        stored: None,
    }];
    // Its entry says it holds none: the record is not what the entry says, so it is left out and counted, never written over, and the file's
    // login is kept as one of its own.
    let (records, counts) = root.import_logins(&chain, file.as_bytes(), &[], &held, NOW, random).unwrap();
    assert_eq!((counts.held_unreadable, counts.restored, counts.logins), (1, 0, 1));
    assert!(records.iter().all(|record| record.id != served.id));
}

/// A device, its chain with a vault epoch, and a sealed login with no password at `origins` for `username`, at
/// version 2: its id and envelope.
fn held_bare(seed: u64, origins: &[&str], username: &str) -> (DevDevice, Chain, String, Vec<u8>) {
    let random = &mut Counter(seed);
    let device = DevDevice::generate(random).unwrap();
    let mut epochs = plans();
    epochs.push(EpochPlan { scope: String::from("vault"), epoch: 1, from: T0 });
    epochs.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    let chain = Chain::verify(&[&device.genesis(T0, &epochs, random).unwrap()], Verifier::Development, None).unwrap();
    let mut contents = Map::new().with("origins", Value::Array(origins.iter().map(|origin| Value::text(origin)).collect())).unwrap();
    // A login with no password holds a username (rule 122).
    contents.insert("username", Value::text(username)).unwrap();
    let id = crate::vault_items::new_id(random).unwrap();
    let envelope = device.root().seal_vault(&chain, &Record { kind: "login", id: &id, version: 2 }, &contents, NOW - 9, random).unwrap();
    (device, chain, id, envelope)
}

#[test]
fn a_password_is_only_given_to_the_record_whose_own_origin_and_username_are_the_rows_whatever_the_caller_says() {
    let (device, chain, id, envelope) = held_bare(7600, &["https://forum.example.com", "https://forum.example.org"], "ana");
    let root = device.root();
    let random = &mut Counter(7700);
    let served = ServedLogin { id: &id, version: 2, seen: Some(2), envelope: &envelope };
    let file = |origin: &str, username: &str| alloc::format!("name,url,username,password,note\nRow,{origin},{username},fake-pw,\n");
    let run = |origin: &'static str, username: &'static str, row: (&str, &str), random: &mut Counter| {
        let held = [Held { origin, username, has_password: false, record: Some(served), stored: None }];
        root.import_logins(&chain, file(row.0, row.1).as_bytes(), &[], &held, NOW, random)
    };
    // The caller pairs the record of the forum login with another site's origin: the row matches the claim, the record is not that account. It
    // is left out, counted `held_unreadable`, and nothing is written to it: the row is a login of its own, and the import goes on.
    let skipped = |got: Result<(Vec<crate::root::SealedRecord>, Counts), Code>, why: &str| {
        let (records, counts) = got.unwrap();
        assert_eq!((counts.held_unreadable, counts.restored, counts.logins, records.len()), (1, 0, 1, 1), "{why}");
        assert!(records.iter().all(|record| record.id != id), "{why}");
    };
    skipped(run("https://bank.example.com", "ana", ("https://bank.example.com", "ana"), random), "another site");
    // Or with another account at the forum.
    skipped(run("https://forum.example.com", "bob", ("https://forum.example.com", "bob"), random), "another account");
    // Or with no username where the record names one, and the reverse.
    skipped(run("https://forum.example.com", "", ("https://forum.example.com", ""), random), "no username");
    // A username that differs only by case, or by a trailing space, is another account.
    for (seed, stored) in [(7800, "Ana"), (7900, "ana ")] {
        let (other, other_chain, other_id, other_envelope) = held_bare(seed, &["https://forum.example.com"], stored);
        let other_served = ServedLogin { id: &other_id, version: 2, seen: Some(2), envelope: &other_envelope };
        let held = [Held { origin: "https://forum.example.com", username: "ana", has_password: false, record: Some(other_served), stored: None }];
        let rows = file("https://forum.example.com", "ana");
        let (records, counts) = other.root().import_logins(&other_chain, rows.as_bytes(), &[], &held, NOW, random).unwrap();
        assert_eq!((counts.held_unreadable, counts.restored, records.len()), (1, 0, 1), "{stored:?}");
        assert!(records.iter().all(|record| record.id != other_id), "{stored:?}");
    }
    // The account itself, by either of its origins, is given the password.
    for origin in ["https://forum.example.com", "https://forum.example.org"] {
        let (records, counts) = run(origin, "ana", (origin, "ana"), random).unwrap();
        assert_eq!((counts.restored, counts.duplicate, records.len()), (1, 0, 1), "{origin}");
        let [record] = records.as_slice() else { panic!("one record") };
        let item = root.open_vault(&chain, &Record { kind: "login", id: &id, version: 3 }, Some(2), &record.envelope).unwrap();
        assert_eq!(item.get("password").and_then(Value::as_text), Some("fake-pw"));
    }
}

#[test]
fn a_roboform_export_gives_its_logins_and_counts_its_bookmarks_as_other() {
    let imported = import_logins(ROBOFORM.as_bytes(), &[], &[]).unwrap();
    assert_eq!(imported.counts, with_rows(Counts { logins: 3, other: 2, not_website: 1, no_password: 1, ..Counts::default() }));
    let text = |at: usize, name: &str| imported.logins[at].get(name).and_then(Value::as_text).map(String::from);
    assert_eq!(text(0, "username").as_deref(), Some("ana@example.com"));
    assert_eq!(text(0, "password").as_deref(), Some("correct horse"));
    assert_eq!(text(0, "title").as_deref(), Some("Example"));
    // An empty address falls back to the match address.
    let origins: Vec<&str> = imported.logins[1].get("origins").and_then(Value::as_array).unwrap().iter().filter_map(Value::as_text).collect();
    assert_eq!(origins, ["https://shop.example.com"]);
    assert_eq!(text(1, "note").as_deref(), Some("gift list"));
}

#[test]
fn a_bitwarden_row_with_several_uris_takes_the_first_that_is_a_websites_and_no_other_format_splits_its_address() {
    let file = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
        ,,login,a,,,0,\"https://login.example.com,https://www.example.com\",u1,p1,\n\
        ,,login,b,,,0,\"https://shop.example.com/,https://example.com/\",u2,p2,\n\
        ,,login,c,,,0,\"http://mail.example.com:80/, https://webmail.example.com\",u3,p3,\n\
        ,,login,d,,,0,\"androidapp://com.example.app,https://app.example.com\",u4,p4,\n\
        ,,login,e,,,0,\"https://search.example.com/?q=a,b\",u5,p5,\n\
        ,,login,f,,,0,\"androidapp://com.example.app,ftp://files.example.com\",u6,p6,\n";
    let imported = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(imported.counts, with_rows(Counts { logins: 5, not_website: 1, ..Counts::default() }));
    let origins: Vec<&str> = imported.logins.iter().map(|login| login.get("origins").and_then(Value::as_array).unwrap()[0].as_text().unwrap()).collect();
    assert_eq!(
        origins,
        ["https://login.example.com", "https://shop.example.com", "https://mail.example.com", "https://app.example.com", "https://search.example.com"]
    );
    // Another format's address is one address: a comma in it is no list.
    let chrome = "name,url,username,password,note\na,\"https://login.example.com,https://www.example.com\",u,p,\n";
    let imported = import_logins(chrome.as_bytes(), &[], &[]).unwrap();
    assert_eq!(imported.counts, with_rows(Counts { not_website: 1, ..Counts::default() }));
}

#[test]
fn a_roboform_export_may_name_its_password_column_password() {
    let export = "Name,Url,MatchUrl,Login,Password,Note,Folder,RfFieldsV2\nExample,https://login.example.com,,ana,correct horse,,,\n";
    let imported = import_logins(export.as_bytes(), &[], &[]).unwrap();
    assert_eq!(imported.counts, with_rows(Counts { logins: 1, ..Counts::default() }));
    // A header with a login column but no password column is no format.
    assert_eq!(import_logins(b"Name,Url,Login\nExample,https://login.example.com,ana\n", &[], &[]).err(), Some(Code::InvalidObject));
}

/// A made-up `RfFieldsV2` field as `RoboForm` writes one: quoted, `name$,label,,type,value`, one for each form field the login saves.
fn form_field(at: usize) -> String {
    alloc::format!("\"field{at}$,Label {at},,TXT,formvalue-{at}-only-here\"")
}

/// A `RoboForm` row with `fields` form fields after its `Folder`, so `7 + fields` fields in all (the header has 8).
fn roboform_row(name: &str, login: &str, password: &str, fields: usize) -> String {
    let mut row = alloc::format!("{name},https://{name}.example.com/signin,,{login},{password},,Work");
    for at in 0..fields {
        row.push(',');
        row.push_str(&form_field(at));
    }
    row.push('\n');
    row
}

#[test]
fn a_roboform_row_with_any_number_of_form_fields_gives_its_login() {
    let mut export = String::from("\u{feff}Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n");
    // 0 form fields leaves the column empty (8 fields), then 1, 2, 5 and 12 form fields (8, 9, 12 and 19 fields).
    export.push_str("none,https://none.example.com,,ana0,pw-none,,Work,\n");
    for (at, fields) in [1usize, 2, 5, 12].into_iter().enumerate() {
        export.push_str(&roboform_row(&alloc::format!("site{at}"), &alloc::format!("ana{at}"), &alloc::format!("pw-{at}-made-up"), fields));
    }
    let imported = import_logins(export.as_bytes(), &[], &[]).unwrap();
    // Each of the 1, 2, 5 and 12 form fields holds a value that is not the login's, so each is said to be left out (rule 193): 20 in all.
    assert_eq!(imported.counts, with_rows(Counts { logins: 5, fields: 20, ..Counts::default() }));
    let text = |at: usize, name: &str| imported.logins[at].get(name).and_then(Value::as_text).map(String::from);
    assert_eq!(text(0, "username").as_deref(), Some("ana0"));
    for at in 0..4 {
        assert_eq!(text(at + 1, "username"), Some(alloc::format!("ana{at}")));
        assert_eq!(text(at + 1, "password"), Some(alloc::format!("pw-{at}-made-up")));
        assert_eq!(text(at + 1, "title"), Some(alloc::format!("site{at}")));
        let origins: Vec<&str> = imported.logins[at + 1].get("origins").and_then(Value::as_array).unwrap().iter().filter_map(Value::as_text).collect();
        assert_eq!(origins, [alloc::format!("https://site{at}.example.com")]);
    }
    // No form field's text reaches a login, a seed or a count.
    let everything = alloc::format!("{:?}{:?}{:?}", imported.logins, imported.seeds, imported.counts);
    assert!(!everything.contains("formvalue") && !everything.contains("Label") && !everything.contains("TXT"), "{everything}");
}

#[test]
fn a_roboform_row_keeps_its_own_columns_when_form_fields_follow() {
    // Only the columns before `RfFieldsV2` are read: a field after it that looks like a password or an address is not one.
    let export = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        Example,https://login.example.com,,ana,real-pw,,,\"a$,u,,TXT,https://trap.example.com\",\"b$,p,,PWD,trap-pw\"\n";
    let imported = import_logins(export.as_bytes(), &[], &[]).unwrap();
    // The address and the password-looking field are neither the login's nor a key, so both are counted as left out.
    assert_eq!(imported.counts, with_rows(Counts { logins: 1, fields: 2, ..Counts::default() }));
    assert_eq!(imported.logins[0].get("password").and_then(Value::as_text), Some("real-pw"));
    assert!(!alloc::format!("{:?}", imported.logins).contains("trap"));
}

#[test]
fn a_roboform_row_shorter_than_its_header_is_unreadable() {
    let mut export = String::from("Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n");
    export.push_str("short,https://short.example.com,,ana,pw\n");
    export.push_str("one short,https://one.example.com,,ana,pw,,Work\n");
    export.push_str(&roboform_row("whole", "ana", "pw-whole", 3));
    let imported = import_logins(export.as_bytes(), &[], &[]).unwrap();
    // `whole`'s three form fields go nowhere.
    assert_eq!(imported.counts, with_rows(Counts { logins: 1, unreadable: 2, fields: 3, ..Counts::default() }));
}

#[test]
fn a_row_longer_than_its_header_is_unreadable_where_no_column_repeats() {
    for export in [
        "name,url,username,password,note\nExample,https://login.example.com,ana,pw,,spill\n",
        "name,url,username,password,note,rffieldsv2,tail\nExample,https://login.example.com,ana,pw,,x,y,z\n",
        // RoboForm's column repeats only as the header's last.
        "Name,Url,MatchUrl,Login,Pwd,Note,RfFieldsV2,Folder\nExample,https://login.example.com,,ana,pw,,,Work,spill\n",
    ] {
        let imported = import_logins(export.as_bytes(), &[], &[]).unwrap();
        assert_eq!(imported.counts, with_rows(Counts { unreadable: 1, ..Counts::default() }), "{export}");
    }
    // The same row, the right length, is a login.
    let imported = import_logins(b"name,url,username,password,note\nExample,https://login.example.com,ana,pw,\n", &[], &[]).unwrap();
    assert_eq!(imported.counts, with_rows(Counts { logins: 1, ..Counts::default() }));
}

const ROBOFORM_HEAD: &str = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n";

/// The password of each login an import gave, in order.
fn passwords(imported: &crate::import::Imported) -> Vec<String> {
    imported.logins.iter().map(|login| login.get("password").and_then(Value::as_text).map(String::from).unwrap_or_default()).collect()
}

#[test]
fn a_roboform_login_with_no_pwd_takes_its_password_from_a_form_field_of_type_pwd() {
    let export = alloc::format!(
        "{ROBOFORM_HEAD}\
         only,https://only.example.com,,ana,,,,\"u$,User,,txt,ana\",\"p$,Pass,,pwd,form-pw-one\"\n\
         upper,https://upper.example.com,,ana,,,,\"p$,Pass,,PWD,form-pw-two\"\n\
         comma,https://comma.example.com,,ana,,,,\"p$,Pass,,pwd,form,pw,three\"\n\
         quote,https://quote.example.com,,ana,,,,\"p$,Pass,,pwd,form \"\"pw\"\" four\"\n\
         confirmed,https://confirmed.example.com,,ana,,,,\"p$,Pass,,pwd,form-pw-five\",\"q$,Confirm,,pwd,form-pw-five\",\"r$,Hint,,txt,form-hint\"\n\
         empty,https://empty.example.com,,ana,,,,\"p$,Pass,,pwd,\",\"q$,Pass,,pwd,form-pw-six\"\n\
         both,https://both.example.com,,ana,column-pw,,,\"p$,Pass,,pwd,form-pw-seven\"\n\
         text,https://text.example.com,,ana,,,,\"p$,Pass,,txt,not-a-password\"\n\
         bare,https://bare.example.com,,ana,,,,\n\
         short,https://short.example.com,,ana,,,,\"p$,Pass,,pwd\"\n\
         pin,https://pin.example.com,,ana,,,,\"p$,PIN,,pwd,form-pin\",\"q$,Pass,,pwd,form-pw-eight\"\n\
         nameless,https://nameless.example.com,,,,,,\"p$,Pass,,pwd,form-pw-nine\"\n"
    );
    let imported = import_logins(export.as_bytes(), &[], &[]).unwrap();
    // `text`, `bare` and `short` have no `pwd` value anywhere, so each is a login with its username and no password (rule 192, step 4: a row
    // holds a username, a password or both). `pin` holds two that differ, a password the file has and the core did not take, so it is
    // `unreadable`, never a login that has lost it. `nameless` has no login, so it stays a bookmark.
    // Four form fields go nowhere: `text`'s txt field, `confirmed`'s hint, `both`'s pwd field (the column's password is the login's) and
    // `short`'s field of too few parts; `only`'s username is placed.
    assert_eq!(imported.counts, with_rows(Counts { logins: 10, other: 1, unreadable: 1, no_password: 3, fields: 4, ..Counts::default() }));
    assert_eq!(
        passwords(&imported),
        ["form-pw-one", "form-pw-two", "form,pw,three", "form \"pw\" four", "form-pw-five", "form-pw-six", "column-pw", "", "", ""]
    );
    // No form field's text but the passwords is kept, and no password is in a count or a seed.
    let everything = alloc::format!("{:?}{:?}", imported.seeds, imported.counts);
    assert!(!everything.contains("form") && !everything.contains("not-a-password"), "{everything}");
    let logins = alloc::format!("{:?}", imported.logins);
    for left_out in ["form-pw-seven", "form-pw-eight", "form-pw-nine", "form-pin", "form-hint", "not-a-password", "Pass", "User", "Confirm"] {
        assert!(!logins.contains(left_out), "{left_out}");
    }
}

#[test]
fn a_row_copies_the_fields_it_keeps_and_the_one_password_it_takes_and_no_other_form_field() {
    use crate::import::{Shape, record};
    // Header `Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2`: 7 fields before the repeating column, which has `Login` at 3 and `Pwd` at 4.
    let shape = Shape { width: 7, search: Some((3, 4)) };
    let copies = |row: &str| {
        let (cells, next) = record(row, 0, shape).unwrap();
        assert_eq!(next, row.len());
        (cells.fields.len(), cells.extra, cells.form_password.is_some(), cells.copies)
    };
    // A password taken: 7 kept fields and 1 copy of the value, whatever the other fields hold, quotes doubled in them included.
    let escaped = "\"p$,P,,txt,sec\"\"ret\"\"\"";
    let taken = alloc::format!("n,https://a.example.com,,ana,,,Work,{escaped},\"x$,P,,pwd,form-pw\",{escaped}");
    assert_eq!(copies(&taken), (7, 3, true, 8));
    // `Pwd` filled: the form fields are not looked into, even a pwd one with quotes.
    let filled = alloc::format!("n,https://a.example.com,,ana,column,,Work,{escaped},\"x$,P,,pwd,form\"\"pw\"\"\"");
    assert_eq!(copies(&filled), (7, 2, false, 7));
    // No login: not looked into either. Two pwd values that differ: none copied.
    let nameless = "n,https://a.example.com,,,,,Work,\"x$,P,,pwd,form\"\"pw\"\"\"";
    assert_eq!(copies(nameless), (7, 1, false, 7));
    let differ = "n,https://a.example.com,,ana,,,Work,\"x$,P,,pwd,one\"\"1\",\"y$,P,,pwd,two\"\"2\"";
    assert_eq!(copies(differ), (7, 2, false, 7));
    // Equal values (a password and its confirmation) are one copy.
    let same = "n,https://a.example.com,,ana,,,Work,\"x$,P,,pwd,same\"\"1\",\"y$,P,,pwd,same\"\"1\"";
    assert_eq!(copies(same), (7, 2, true, 8));
}

#[test]
fn a_file_of_too_many_rows_keeps_none_past_the_cap_and_still_says_what_comes_first() {
    // Of 30,000 empty lines, one past the cap is kept: without the cap every one of them would be.
    let shape = crate::import::Shape { width: 3, search: None };
    let (rows, count) = crate::import::read_rows(&"\n".repeat(30_000), 0, shape).unwrap();
    assert_eq!((rows.len(), count), (crate::import::ROWS + 1, 30_000));
    let mut export = alloc::format!("{ROBOFORM_HEAD}{}", "\n".repeat(10_000));
    assert_eq!(import_logins(export.as_bytes(), &[], &[]).map(|imported| imported.counts), Ok(Counts::default()));
    export.push('\n');
    assert_eq!(import_logins(export.as_bytes(), &[], &[]).err(), Some(Code::TooLarge));
    // A quoted field that never closes, after the cap, is the first error that applies (rule 190).
    export.push_str("\"never closes");
    assert_eq!(import_logins(export.as_bytes(), &[], &[]).err(), Some(Code::InvalidObject));
}

#[test]
fn a_roboform_form_field_password_is_only_taken_where_the_column_repeats_and_pwd_is_empty() {
    // Chrome's format has no repeating column, so a longer row is unreadable and no field is looked at.
    let chrome = "name,url,username,password,note\nExample,https://login.example.com,ana,,,\"p$,Pass,,pwd,form-pw\"\n";
    assert_eq!(import_logins(chrome.as_bytes(), &[], &[]).unwrap().counts, with_rows(Counts { unreadable: 1, ..Counts::default() }));
    // RfFieldsV2 anywhere but last is no repeating column either: its field is a column's and is not read for a password, but any text there may
    // be one the login lost, so the row is `unreadable`; with the column empty, it is a login with its username and no password.
    let inside = "Name,Url,MatchUrl,Login,Pwd,RfFieldsV2,Folder\nExample,https://login.example.com,,ana,,\"p$,Pass,,pwd,form-pw\",Work\n";
    assert_eq!(import_logins(inside.as_bytes(), &[], &[]).unwrap().counts, with_rows(Counts { unreadable: 1, ..Counts::default() }));
    let text = "Name,Url,MatchUrl,Login,Pwd,RfFieldsV2,Folder\nExample,https://login.example.com,,ana,,,Work\n";
    let text = import_logins(text.as_bytes(), &[], &[]).unwrap();
    assert_eq!(text.counts, with_rows(Counts { logins: 1, no_password: 1, ..Counts::default() }));
    assert_eq!(passwords(&text), [""]);
    // A field in the header's own column is a column's, not a form field.
    let own = alloc::format!("{ROBOFORM_HEAD}Example,https://login.example.com,,ana,,,,\"p$,Pass,,pwd,form-pw\"\n");
    assert_eq!(passwords(&import_logins(own.as_bytes(), &[], &[]).unwrap()), ["form-pw"]);
    // With no form field to take one from, the login has its username and no password.
    let column = alloc::format!("{ROBOFORM_HEAD}Example,https://login.example.com,,ana,,,,\n");
    let bare = import_logins(column.as_bytes(), &[], &[]).unwrap();
    assert_eq!(bare.counts, with_rows(Counts { logins: 1, no_password: 1, ..Counts::default() }));
    assert_eq!(passwords(&bare), [""]);
}

#[test]
fn a_roboform_row_of_a_million_empty_form_fields_is_read_without_keeping_any() {
    let mut export = alloc::format!("{ROBOFORM_HEAD}Example,https://login.example.com,,ana,pw,,Work");
    export.push_str(&",".repeat(1_000_000));
    export.push_str(",\"p$,Pass,,pwd,last\"\n");
    let imported = import_logins(export.as_bytes(), &[], &[]).unwrap();
    assert_eq!(imported.counts, with_rows(Counts { logins: 1, fields: 1, ..Counts::default() }));
    assert_eq!(passwords(&imported), ["pw"]);
}

#[test]
fn only_a_quoted_fields_double_quotes_are_taken_as_one() {
    // An unquoted field is as written, a `""` in it included; a quoted one has each `""` as a `"`.
    let export = "name,url,username,password\nplain,https://plain.example.com,ana,p\"\"w\nquoted,https://quoted.example.com,ana,\"p\"\"w\"\n";
    assert_eq!(passwords(&import_logins(export.as_bytes(), &[], &[]).unwrap()), ["p\"\"w", "p\"w"]);
}

#[test]
fn nothing_an_import_holds_prints_a_password_or_a_key_through_debug() {
    let record = ServedLogin { id: "forum-id-0000000000000", version: 1, seen: None, envelope: &[] };
    let held = [held_without("https://forum.example.com", "ana", record)];
    let file = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
        ,,login,Forum,,,0,https://forum.example.com,ana,fake-pw-held,JBSWY3DPEHPK3PXP\n\
        ,,login,Shop,,,0,https://shop.example.com,bob,fake-pw-new,GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ\n";
    let imported = import_logins(file.as_bytes(), &[], &held).unwrap();
    assert_eq!((imported.passwords.len(), imported.logins.len(), imported.seeds.len()), (1, 1, 1));
    // What a held login holds, opened, prints as which members it has, never what they say.
    let opened = Held {
        stored: Some(Stored { password: Some("fake-held-pw"), note: Some("fake-held-note"), title: Some("fake-held-title") }),
        ..held_with("https://a.example.com", "ana", "fake-held-pw")
    };
    let shown = alloc::format!("{opened:?} {opened:#?} {:?}", opened.stored);
    for secret in ["fake-held-pw", "fake-held-note", "fake-held-title"] {
        assert!(!shown.contains(secret), "Debug printed {secret}: {shown}");
    }
    for printed in [
        alloc::format!("{imported:?}"),
        alloc::format!("{:?}", imported.passwords),
        alloc::format!("{:?}", imported.seeds),
        alloc::format!("{:#?}", imported.passwords.first().unwrap()),
    ] {
        for secret in ["fake-pw-held", "fake-pw-new", "JBSWY3DPEHPK3PXP", "shop.example.com", "bob"] {
            assert!(!printed.contains(secret), "Debug printed {secret}: {printed}");
        }
    }
    // What an import shows of itself is which login and how many.
    assert!(alloc::format!("{:?}", imported.passwords).contains("held: 0"));
}

#[test]
fn an_opened_envelopes_plaintext_is_not_in_its_debug_text() {
    let opened = crate::envelope::Opened { plaintext: zeroize::Zeroizing::new(b"fake-plaintext-secret".to_vec()), authenticated: true };
    let printed = alloc::format!("{opened:?}");
    assert!(!printed.contains("fake-plaintext-secret") && !printed.contains("102, 97, 107"), "{printed}");
}

#[test]
fn a_restored_rows_key_is_counted_and_not_added() {
    let record = ServedLogin { id: "forum-id-0000000000000", version: 1, seen: None, envelope: &[] };
    let held = [held_without("https://login.example.com", "ana", record)];
    let file = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
        ,,login,Example,,,0,https://login.example.com,ana,fake-pw,JBSWY3DPEHPK3PXP\n\
        ,,login,Elsewhere,,,0,https://other.example.com,bob,fake-pw-2,\n";
    let got = import_logins(file.as_bytes(), &[], &held).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, restored: 1, codes_skipped: 1, fields: 1, ..Counts::default() }));
    assert!(got.seeds.is_empty(), "the key of a held login's row is not added to it");
    // A restored row with no key counts none.
    let file = "name,url,username,password,note\nExample,https://login.example.com,ana,fake-pw,\n";
    assert_eq!(import_logins(file.as_bytes(), &[], &held).unwrap().counts, with_rows(Counts { restored: 1, fields: 1, ..Counts::default() }));
}

#[test]
fn a_held_login_with_a_password_wins_over_a_held_login_with_none_for_the_same_account_whichever_the_vault_lists_first() {
    let bare = ServedLogin { id: "bare-id-0000000000000000", version: 1, seen: None, envelope: &[] };
    let file = "name,url,username,password,note\nForum,https://forum.example.com,ana,fake-pw,\n";
    for with_password_first in [true, false] {
        let with_password = held_with("https://forum.example.com", "ana", "fake-pw");
        let without = held_without("https://forum.example.com", "ana", bare);
        let held = if with_password_first { [with_password, without] } else { [without, with_password] };
        let got = import_logins(file.as_bytes(), &[], &held).unwrap();
        assert_eq!(got.counts, with_rows(Counts { duplicate: 1, fields: 1, ..Counts::default() }), "{with_password_first}");
        assert!(got.passwords.is_empty(), "a password is never given to a login of an account that has one: {with_password_first}");
    }
}

/// A `RoboForm` row of made-up form fields after `Folder`.
fn roboform_with(fields: &str) -> String {
    alloc::format!("{ROBOFORM_HEAD}Example,https://login.example.com,,ana,fake-pw,,Work,{fields}\n")
}

#[test]
fn a_roboform_totp_key_in_a_form_field_is_the_logins_authenticator() {
    // RoboForm keeps a login's authenticator key as a form field named `TOTP Key$`, a txt field whose value is the key; its case varies.
    for name in ["TOTP Key$", "TOTP KEY$", "totp key$"] {
        let export = roboform_with(&alloc::format!("\"User ID$,,,txt,ana\",\"Password$,,,pwd,fake-pw\",\"{name},,,txt,JBSWY3DPEHPK3PXP\""));
        let got = import_logins(export.as_bytes(), &[], &[]).unwrap();
        assert_eq!(got.counts, with_rows(Counts { logins: 1, codes: 1, ..Counts::default() }), "{name}");
        let [seed] = got.seeds.as_slice() else { panic!("one seed for {name}") };
        assert_eq!(seed.login, 0);
        assert_eq!(seed.contents.get("secret").and_then(Value::as_bytes), Some(b"Hello!\xde\xad\xbe\xef".as_slice()));
        assert_eq!(seed.contents.get("username").and_then(Value::as_text), Some("ana"));
        assert!(!alloc::format!("{:?}{:?}", got.counts, got.seeds).contains("JBSWY"), "{name}");
    }
    // A key written as a URI is read as one, whatever the field is called, and a field named like a key's is one: two keys, two seeds.
    let uri = "otpauth://totp/Example:ana?secret=JBSWY3DPEHPK3PXP&issuer=Example";
    let export = roboform_with(&alloc::format!("\"Extra$,,,txt,{uri}\",\"2FA$,,,txt,JBSWY3DPEHPK3PXP\""));
    let got = import_logins(export.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, codes: 2, ..Counts::default() }));
    // Text in a field named like a key that isn't written as one is no key: the login is kept and the text is counted as a field that went
    // nowhere, never converted.
    let export = roboform_with("\"TOTP Key$,,,txt,not a key!\"");
    let got = import_logins(export.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, fields: 1, ..Counts::default() }));
    // An empty key field gives nothing and loses nothing.
    let export = roboform_with("\"TOTP Key$,,,txt,\"");
    assert_eq!(import_logins(export.as_bytes(), &[], &[]).unwrap().counts, with_rows(Counts { logins: 1, ..Counts::default() }));
}

#[test]
fn a_form_field_that_is_not_the_logins_username_password_or_key_is_counted_as_left_out() {
    // The username and password are placed, so a row that holds only them leaves nothing out; a security answer and a script are left out.
    let placed = roboform_with("\"User ID$,,,txt,ana\",\"Password$,,,pwd,fake-pw\"");
    assert_eq!(import_logins(placed.as_bytes(), &[], &[]).unwrap().counts, with_rows(Counts { logins: 1, ..Counts::default() }));
    let left = roboform_with("\"User ID$,,,txt,ana\",\"Answer$,Pet,,txt,fake-answer\",\"Script$,,,txt,fake-script\"");
    let got = import_logins(left.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, fields: 2, ..Counts::default() }));
    assert!(!alloc::format!("{:?}{:?}", got.logins, got.counts).contains("fake-answer"));
    // A quoted value is compared with its doubled quotes read as one.
    let quoted = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\nExample,https://login.example.com,,\"ana \"\"x\"\"\",pw,,,\"U$,,,txt,ana \"\"x\"\"\"\n";
    assert_eq!(import_logins(quoted.as_bytes(), &[], &[]).unwrap().counts, with_rows(Counts { logins: 1, ..Counts::default() }));
}

#[test]
fn a_column_of_content_a_login_has_no_place_for_is_counted_and_a_column_that_only_organises_is_not() {
    // Bitwarden's `fields` column holds a login's custom fields; its folder, favorite and reprompt only organise.
    let file = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n\
        Work,1,login,Example,,pin: fake-9999,0,https://login.example.com,ana,fake-pw,\n\
        Work,1,login,Plain,,,0,https://plain.example.com,ana,fake-pw,\n";
    assert_eq!(import_logins(file.as_bytes(), &[], &[]).unwrap().counts, with_rows(Counts { logins: 2, fields: 1, ..Counts::default() }));
    // Under the general reading any column no member comes from is content, and a column named like an authenticator's holds a key.
    let file = "Website,Login,Pass,Recovery code,Authenticator secret\n\
        https://a.example.com,ana,fake-pw,fake-recovery,JBSWY3DPEHPK3PXP\n\
        https://b.example.com,ana,fake-pw,,\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 2, codes: 1, fields: 1, ..Counts::default() }));
    // A title or a note that isn't a vault item's is left out of its login, and said to be.
    let file = alloc::format!("name,url,username,password,note\n{},https://a.example.com,ana,fake-pw,\n", "t".repeat(201));
    assert_eq!(import_logins(file.as_bytes(), &[], &[]).unwrap().counts, with_rows(Counts { logins: 1, fields: 1, ..Counts::default() }));
}

#[test]
fn a_key_in_another_column_or_in_a_note_is_the_logins_authenticator() {
    // Chrome's format has no key column, but a column named like one holds a key, and a key URI in a note is the login's key too.
    let file = "name,url,username,password,note,2FA\n\
        A,https://a.example.com,ana,fake-pw,,JBSWY3DPEHPK3PXP\n\
        B,https://b.example.com,ana,fake-pw,\"Recover at the desk. otpauth://totp/B:ana?secret=JBSWY3DPEHPK3PXP\",\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 2, codes: 2, ..Counts::default() }));
    assert_eq!(got.seeds.iter().map(|seed| seed.login).collect::<Vec<_>>(), [0, 1]);
    // The same key written in a key column and in the note is one seed.
    let file = "title,url,username,password,notes,otpauth\n\
        A,https://a.example.com,ana,fake-pw,otpauth://totp/A:ana?secret=JBSWY3DPEHPK3PXP,otpauth://totp/A:ana?secret=JBSWY3DPEHPK3PXP\n";
    assert_eq!(import_logins(file.as_bytes(), &[], &[]).unwrap().counts, with_rows(Counts { logins: 1, codes: 1, ..Counts::default() }));
}

#[test]
fn a_duplicate_rows_key_is_counted_and_not_added() {
    let held = [held_with("https://login.example.com", "ana", "fake-pw")];
    let file = "name,url,username,password,totp\n\
        Example,https://login.example.com,ana,fake-pw,JBSWY3DPEHPK3PXP\n\
        Example,https://other.example.com,bob,fake-pw,\n";
    let got = import_logins(file.as_bytes(), &[], &held).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, duplicate: 1, codes_skipped: 1, fields: 1, ..Counts::default() }));
    assert!(got.seeds.is_empty());
}

fn text_at(imported: &crate::import::Imported, login: usize, name: &str) -> Option<String> {
    imported.logins.get(login).and_then(|each| each.get(name)).and_then(Value::as_text).map(String::from)
}

/// Whether a device would offer to delete the export file (rule 194): nothing was left out, and every count that says text is only in the file is 0.
fn nothing_left_out(counts: &Counts) -> bool {
    [counts.other, counts.not_website, counts.unreadable, counts.never_fill, counts.codes_unreadable, counts.codes_skipped, counts.fields]
        .iter()
        .all(|count| *count == 0)
}

#[test]
fn two_rows_for_one_account_with_other_passwords_are_two_logins_and_nothing_is_dropped() {
    // An old entry and a new one for one site and username: the new one's password and note are not the old one's.
    let file = "name,url,username,password,note\n\
        A,https://a.example.com,ana,old-pw,\n\
        A,https://a.example.com,ana,new-pw,fake recovery words\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 2, second_password: 1, ..Counts::default() }));
    assert_eq!((text_at(&got, 0, "password").as_deref(), text_at(&got, 0, "note")), (Some("old-pw"), None));
    assert_eq!((text_at(&got, 1, "password").as_deref(), text_at(&got, 1, "note").as_deref()), (Some("new-pw"), Some("fake recovery words")));
    assert!(nothing_left_out(&got.counts), "every password and note is stored, so the file may be deleted");
    // A third entry with a password already kept repeats it (the file's own, not the vault's: `duplicate` stays 0), in whichever order the file lists them.
    let again = alloc::format!("{file}A,https://a.example.com,ana,old-pw,\nA,https://a.example.com,ana,new-pw,fake recovery words\n");
    let got = import_logins(again.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 2, repeated: 2, second_password: 1, ..Counts::default() }));
}

#[test]
fn a_row_that_is_the_vaults_login_by_value_is_a_duplicate_and_one_that_differs_is_kept() {
    let mut stored = held_with("https://a.example.com", "ana", "vault-pw");
    stored.stored = Some(Stored { password: Some("vault-pw"), note: Some("vault note"), title: Some("A") });
    let held = [stored];
    let file = "name,url,username,password,note\n\
        A,https://a.example.com,ana,vault-pw,vault note\n\
        A,https://a.example.com,ana,vault-pw,\n\
        A,https://a.example.com,ana,changed-pw,\n\
        A,https://a.example.com,ana,vault-pw,another note\n";
    let got = import_logins(file.as_bytes(), &[], &held).unwrap();
    // The first two hold nothing the vault lacks. The third has another password and the fourth another note: each is a login of its own.
    assert_eq!(got.counts, with_rows(Counts { logins: 2, duplicate: 2, second_password: 1, second_note: 1, ..Counts::default() }));
    assert_eq!(text_at(&got, 0, "password").as_deref(), Some("changed-pw"));
    assert_eq!(text_at(&got, 1, "note").as_deref(), Some("another note"));
    assert!(nothing_left_out(&got.counts));
    // A login whose content the vault could not give is never taken to be held.
    let unknown = [Held { stored: None, ..held[0] }];
    let got = import_logins(file.as_bytes(), &[], &unknown).unwrap();
    assert_eq!(
        (got.counts.logins, got.counts.repeated, got.counts.duplicate),
        (3, 1, 0),
        "only the second row is the first's by value, and it is the file's, not the vault's"
    );
}

#[test]
fn a_title_a_stored_login_does_not_have_is_counted_and_never_dropped_in_silence() {
    let held = [held_with("https://a.example.com", "ana", "pw")];
    let file = "name,url,username,password,note\nAnother name,https://a.example.com,ana,pw,\n";
    let got = import_logins(file.as_bytes(), &[], &held).unwrap();
    assert_eq!(got.counts, with_rows(Counts { duplicate: 1, fields: 1, ..Counts::default() }));
    assert!(!nothing_left_out(&got.counts));
}

#[test]
fn a_passwordless_row_is_filled_by_a_later_row_of_the_account_and_keeps_its_note_and_title() {
    let file = "name,url,username,password,note\n\
        A,https://a.example.com,ana,,fake security answer\n\
        A,https://a.example.com,ana,pw,\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, merged: 1, ..Counts::default() }));
    assert_eq!((text_at(&got, 0, "password").as_deref(), text_at(&got, 0, "note").as_deref()), (Some("pw"), Some("fake security answer")));
    // Another note on the row with the password is a login of its own: neither note is lost.
    let file = "name,url,username,password,note\n\
        A,https://a.example.com,ana,,first note\n\
        A,https://a.example.com,ana,pw,second note\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 2, no_password: 1, second_note: 1, ..Counts::default() }));
    assert_eq!((text_at(&got, 0, "note").as_deref(), text_at(&got, 1, "note").as_deref()), (Some("first note"), Some("second note")));
}

#[test]
fn a_password_given_a_held_login_with_none_brings_the_rows_note_where_it_has_none_and_a_row_with_another_note_is_its_own_login() {
    let record = ServedLogin { id: "forum-id-0000000000000", version: 1, seen: None, envelope: &[] };
    let mut held = [held_without("https://login.example.com", "ana", record)];
    held[0].stored = Some(Stored { password: None, note: None, title: Some("Example") });
    let file = "name,url,username,password,note,extra\nExample,https://login.example.com,ana,fake-pw,fake note,fake extra\n";
    let got = import_logins(file.as_bytes(), &[], &held).unwrap();
    let [given] = got.passwords.as_slice() else { panic!("one password") };
    assert_eq!(given.note.as_ref().map(|note| note.as_str()), Some("fake note"));
    // The extra content column has no place in a login: it is counted, so the file is kept.
    assert_eq!(got.counts, with_rows(Counts { restored: 1, fields: 1, ..Counts::default() }));
    assert!(!nothing_left_out(&got.counts));
    // A login that has a note of its own is not written another.
    let mut noted = held[0];
    noted.stored = Some(Stored { password: None, note: Some("its own note"), title: None });
    let got = import_logins(file.as_bytes(), &[], &[noted]).unwrap();
    assert_eq!(got.counts.restored, 0);
    assert_eq!((got.counts.logins, text_at(&got, 0, "note").as_deref()), (1, Some("fake note")));
}

#[test]
fn a_key_a_row_adds_to_a_login_the_file_made_is_added_once() {
    let file = "name,url,username,password,totp\n\
        A,https://a.example.com,ana,pw,\n\
        A,https://a.example.com,ana,pw,JBSWY3DPEHPK3PXP\n\
        A,https://a.example.com,ana,pw,JBSWY3DPEHPK3PXP\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, codes: 1, repeated: 2, ..Counts::default() }));
    assert_eq!(got.seeds.iter().map(|seed| seed.login).collect::<Vec<_>>(), [0]);
}

#[test]
fn a_column_or_a_form_field_is_a_key_by_its_words_and_not_by_letters_run_together() {
    use crate::import::names_a_key;
    for name in [
        "TOTP",
        "totp",
        "OTP",
        "otp_secret",
        "OTPSecret",
        "otpAuth",
        "login_totp",
        "TOTP Key$",
        "HOTP",
        "2FA",
        "2fa code",
        "Enable2FA",
        "MFA",
        "mfa-seed",
        "Authenticator",
        "authenticatorKey",
        "One-Time Password",
        "one time",
        "OneTimePassword",
        "onetime",
        "two factor",
        "TwoFactor",
        "Two_Factor_Key",
    ] {
        assert!(names_a_key(name), "{name}");
    }
    for name in [
        "Root Password",
        "BootPwd$",
        "Boot Password",
        "Robot PIN",
        "IoT password",
        "Hotspot password",
        "Depot pin",
        "Footprint",
        "Phone time",
        "Pass",
        "Notes",
        "Email",
        "Photo",
        "",
        "$$",
        "mfaz",
        "authenticators",
        "2",
        "fa",
        "one",
        "factor",
        "Mot de passe",
        "otpx",
    ] {
        assert!(!names_a_key(name), "{name}");
    }
}

#[test]
fn a_password_column_named_like_a_key_is_content_and_a_pwd_field_named_like_one_is_the_password() {
    // `Root Password` is no key's name; its text goes nowhere and is counted, not stored as a seed.
    let file = "name,url,username,password,Root Password\nA,https://a.example.com,ana,pw,Purple Monkey Dishwasher 42\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!((got.seeds.len(), got.counts), (0, with_rows(Counts { logins: 1, fields: 1, ..Counts::default() })));
    // A RoboForm `pwd` field named `BootPwd$` is the login's password, as before keys were looked for by name.
    let file = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        A,https://a.example.com,,ana,,,Work,\"BootPwd$,,,pwd,Purple Monkey Dishwasher 42\"\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, ..Counts::default() }));
    assert_eq!(text_at(&got, 0, "password").as_deref(), Some("Purple Monkey Dishwasher 42"));
}

#[test]
fn text_in_a_key_column_that_is_not_written_as_a_key_is_counted_and_never_read_as_one() {
    // A column named `2FA` that holds words, a form field named `OTP$` that does, and a `pwd` field named like a key whose value is no key.
    let file = "name,url,username,password,2FA\nA,https://a.example.com,ana,pw,my phone number is gone\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!((got.seeds.len(), got.counts), (0, with_rows(Counts { logins: 1, fields: 1, ..Counts::default() })));
    let file = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        A,https://a.example.com,,ana,pw,,Work,\"OTP$,,,txt,Purple Monkey Dishwasher 42\"\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!((got.seeds.len(), got.counts), (0, with_rows(Counts { logins: 1, fields: 1, ..Counts::default() })));
    let file = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        A,https://a.example.com,,ana,,,Work,\"TOTP Key$,,,pwd,Purple Monkey Dishwasher 42\"\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!((got.seeds.len(), text_at(&got, 0, "password").as_deref()), (0, Some("Purple Monkey Dishwasher 42")));
    // A key as an authenticator prints it, in groups, in a column or a form field named like one, is one. A `pwd` field is the password, whatever
    // its name says and whatever its value is written like (a password of letters and 2 to 7 is no key), unless its value is a key URI.
    let file = "name,url,username,password,OTP\nA,https://a.example.com,ana,pw,JBSW Y3DP EHPK 3PXP\n";
    assert_eq!(import_logins(file.as_bytes(), &[], &[]).unwrap().counts, with_rows(Counts { logins: 1, codes: 1, ..Counts::default() }));
    let file = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        A,https://a.example.com,,ana,,,Work,\"TOTP Key$,,,pwd,JBSWY3DPEHPK3PXP\"\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!((got.counts, text_at(&got, 0, "password").as_deref()), (with_rows(Counts { logins: 1, ..Counts::default() }), Some("JBSWY3DPEHPK3PXP")));
    let file = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        A,https://a.example.com,,ana,,,Work,\"TOTP Key$,,,pwd,otpauth://totp/A:ana?secret=JBSWY3DPEHPK3PXP\"\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!((got.counts, text_at(&got, 0, "password")), (with_rows(Counts { logins: 1, codes: 1, no_password: 1, ..Counts::default() }), None));
    let file = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        A,https://a.example.com,,ana,,,Work,\"Secret$,,,pwd,JBSWY3DPEHPK3PXP\"\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!((got.seeds.len(), text_at(&got, 0, "password").as_deref()), (0, Some("JBSWY3DPEHPK3PXP")));
}

#[test]
fn every_key_column_is_read_and_a_key_is_trimmed_wherever_it_sits() {
    // Bitwarden's own key column and another column named like one: two keys, two seeds.
    let file = "folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp,2FA\n\
        ,,login,A,,,0,https://a.example.com,ana,pw,JBSWY3DPEHPK3PXP,GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, codes: 2, ..Counts::default() }));
    assert_eq!(got.seeds.len(), 2);
    // Spaces around a key in a form field, and around a key written as groups.
    let file = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        A,https://a.example.com,,ana,pw,,Work,\"TOTP Key$,,,txt,  otpauth://totp/A:ana?secret=JBSWY3DPEHPK3PXP  \"\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, codes: 1, ..Counts::default() }));
    let file = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        A,https://a.example.com,,ana,pw,,Work,\"TOTP Key$,,,txt,  JBSWY3DPEHPK3PXP  \"\n";
    assert_eq!(import_logins(file.as_bytes(), &[], &[]).unwrap().counts, with_rows(Counts { logins: 1, codes: 1, ..Counts::default() }));
}

// Review round 2 for PR 1930 (synthetic data only), adopted with the fixes.

fn map_text<'a>(map: &'a Map, name: &str) -> Option<&'a str> {
    map.get(name).and_then(Value::as_text)
}

/// A login as it stands afterwards: its username, password, note and title.
type Afterwards = (String, Option<String>, Option<String>, Option<String>);

struct Lcg(u64);
impl Lcg {
    fn next(&mut self, n: usize) -> usize {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        usize::try_from(self.0 >> 33).unwrap_or(0).checked_rem(n).unwrap_or(0)
    }
}

const PWS: [&str; 4] = ["", "pw-one", "pw-two", "pw-three"];
const NOTES: [&str; 3] = ["", "note-one", "note-two"];
const TITLES: [&str; 3] = ["", "Title A", "Title B"];
const USERS: [&str; 2] = ["ana", "bob"];
const ORIGIN: &str = "https://a.example.com";
const IDS: [&str; 3] = ["id-0", "id-1", "id-2"];

/// Every row's password and note must sit together in one login of its account afterwards (the file's, or a held one as the import leaves
/// it), and its title too unless `fields` says something was left out. Nothing may be lost, merged across passwords, or dropped silently.
#[test]
fn review_r2_randomized_no_row_loses_its_password_or_note() {
    let mut rng = Lcg(0x1930);
    for case in 0..20_000 {
        let mut csv = String::from("name,url,username,password,note\n");
        let mut rows: Vec<(&str, &str, &str, &str)> = Vec::new();
        for _ in 0..=rng.next(6) {
            let (title, user, pw, note) = (TITLES[rng.next(3)], USERS[rng.next(2)], PWS[rng.next(4)], NOTES[rng.next(3)]);
            if pw.is_empty() && user.is_empty() {
                continue;
            }
            writeln!(csv, "{title},{ORIGIN},{user},{pw},{note}").unwrap();
            rows.push((title, user, pw, note));
        }
        let mut held: Vec<Held<'_>> = Vec::new();
        for id in IDS.iter().take(rng.next(3)) {
            let pw = PWS[rng.next(4)];
            let note = NOTES[rng.next(3)];
            let title = TITLES[rng.next(3)];
            let stored = Stored {
                password: Some(pw).filter(|p| !p.is_empty()),
                note: Some(note).filter(|p| !p.is_empty()),
                title: Some(title).filter(|p| !p.is_empty()),
            };
            let record = Some(ServedLogin { id, version: 1, seen: Some(1), envelope: &[] });
            // A held login with a password sometimes comes without its content known.
            let known = pw.is_empty() || rng.next(4) != 0;
            held.push(Held {
                origin: ORIGIN,
                username: USERS[rng.next(2)],
                has_password: !pw.is_empty(),
                record,
                stored: if known { Some(stored) } else { None },
            });
        }
        let out = import_logins(csv.as_bytes(), &[], &held).unwrap();
        // Logins as they stand afterwards: (username, password, note, title).
        let mut after: Vec<Afterwards> = Vec::new();
        for login in &out.logins {
            after.push((
                String::from(map_text(login, "username").unwrap_or("")),
                map_text(login, "password").map(String::from),
                map_text(login, "note").map(String::from),
                map_text(login, "title").map(String::from),
            ));
        }
        for (at, login) in held.iter().enumerate() {
            let Some(stored) = login.stored else { continue };
            let given = out.passwords.iter().find(|each| each.held == at || held[each.held].record.map(|r| r.id) == login.record.map(|r| r.id));
            after.push((
                String::from(login.username),
                given.map(|g| String::from(g.password.as_str())).or(stored.password.map(String::from)),
                given.and_then(|g| g.note.as_ref().map(|n| String::from(n.as_str()))).or(stored.note.map(String::from)),
                stored.title.map(String::from),
            ));
        }
        // A held login whose content is unknown still holds what it holds; a row equal to it may become a login of its own, never lost.
        for (title, user, pw, note) in &rows {
            let home =
                after.iter().any(|(u, p, n, _)| u == user && (pw.is_empty() || p.as_deref() == Some(*pw)) && (note.is_empty() || n.as_deref() == Some(*note)));
            assert!(home, "case {case}: a row's password and note are not together in any login\n{csv}\nheld={held:?}\ncounts={:?}", out.counts);
            let titled = title.is_empty()
                || after.iter().any(|(u, p, n, t)| {
                    u == user
                        && (pw.is_empty() || p.as_deref() == Some(*pw))
                        && (note.is_empty() || n.as_deref() == Some(*note))
                        && t.as_deref() == Some(*title)
                });
            assert!(titled || out.counts.fields > 0, "case {case}: a title was dropped silently\n{csv}\ncounts={:?}", out.counts);
        }
        // Each restored password goes to a held login with none, once per record.
        let mut ids: Vec<&str> = out.passwords.iter().map(|g| held[g.held].record.unwrap().id).collect();
        let n = ids.len();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), n, "case {case}: a held login was given two passwords");
        for given in &out.passwords {
            assert!(!held[given.held].has_password, "case {case}: a password was written over one the vault holds");
        }
    }
}

#[test]
fn review_r2_r1_second_password_and_note_kept() {
    let csv = "name,url,username,password,note\n\
        A,https://a.example.com,ana,old-pw,\n\
        A,https://a.example.com,ana,new-pw,recovery words: fake fake fake\n";
    let out = import_logins(csv.as_bytes(), &[], &[]).unwrap();
    assert_eq!(out.logins.len(), 2);
    assert_eq!(map_text(&out.logins[1], "password"), Some("new-pw"));
    assert_eq!(map_text(&out.logins[1], "note"), Some("recovery words: fake fake fake"));
    assert_eq!(out.counts.second_password, 1);
}

#[test]
fn review_r2_r2_held_changed_password_is_a_second_login() {
    let csv = "name,url,username,password\nA,https://a.example.com,ana,changed-pw\n";
    let held = [Held {
        origin: "https://a.example.com",
        username: "ana",
        has_password: true,
        record: None,
        stored: Some(Stored { password: Some("old-pw"), note: None, title: Some("A") }),
    }];
    let out = import_logins(csv.as_bytes(), &[], &held).unwrap();
    assert_eq!(out.logins.len(), 1);
    assert_eq!(map_text(&out.logins[0], "password"), Some("changed-pw"));
    assert_eq!(out.counts.second_password, 1);
    assert_eq!(out.counts.duplicate, 0);
}

#[test]
fn review_r2_r3_bare_row_note_survives_fill() {
    let csv = "name,url,username,password,note\n\
        A,https://a.example.com,ana,,fake security answer\n\
        A,https://a.example.com,ana,pw,\n";
    let out = import_logins(csv.as_bytes(), &[], &[]).unwrap();
    assert_eq!(out.logins.len(), 1);
    assert_eq!(map_text(&out.logins[0], "note"), Some("fake security answer"));
    assert_eq!(map_text(&out.logins[0], "password"), Some("pw"));
    assert_eq!(out.counts.no_password, 0);
}

#[test]
fn review_r2_r6_restored_row_note_and_content_not_lost() {
    let csv = "name,url,username,password,note,extra\nA,https://a.example.com,ana,pw,fake note,fake extra\n";
    let held = [Held {
        origin: "https://a.example.com",
        username: "ana",
        has_password: false,
        record: Some(ServedLogin { id: "id-0", version: 1, seen: Some(1), envelope: &[] }),
        stored: Some(Stored { password: None, note: None, title: Some("A") }),
    }];
    let out = import_logins(csv.as_bytes(), &[], &held).unwrap();
    assert_eq!(out.counts.restored, 1);
    assert_eq!(out.passwords[0].note.as_deref().map(String::as_str), Some("fake note"));
    assert!(out.counts.fields >= 1, "the extra column must be counted");
    assert!(!nothing_left_out(&out.counts));
}

#[test]
fn review_r2_r4_r5_password_never_a_seed_by_name() {
    for name in ["Root Password", "Boot Password", "Robot PIN", "IoT password", "Hotspot password", "Depot pin", "Footprint", "Phone time"] {
        let csv = alloc::format!("name,url,username,password,{name}\nA,https://a.example.com,ana,pw,PURPLEMONKEYDISHWASHERAB\n");
        let out = import_logins(csv.as_bytes(), &[], &[]).unwrap();
        assert_eq!(out.seeds.len(), 0, "{name}");
        assert_eq!(out.counts.fields, 1, "{name}");
    }
    let csv = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        A,https://a.example.com,,ana,,,Work,\"BootPwd$,,,pwd,PURPLEMONKEYDISHWASHERAB\"\n";
    let out = import_logins(csv.as_bytes(), &[], &[]).unwrap();
    assert_eq!(out.seeds.len(), 0);
    assert_eq!(map_text(&out.logins[0], "password"), Some("PURPLEMONKEYDISHWASHERAB"));
}

/// 1000 synthetic `RoboForm` rows with no keys, many sharing an account: no seed made, every password kept, nothing merged across passwords.
#[test]
fn review_r2_roboform_thousand_rows_no_totp() {
    let mut csv = String::from("Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n");
    let mut want: Vec<(String, String)> = Vec::new();
    for at in 0..1000_usize {
        let site = at % 300;
        let user = if at % 7 == 0 { "" } else { "ana" };
        let pw = alloc::format!("Fake-Pw-{}", at % 450);
        writeln!(csv, "Site {site},https://s{site}.example.com,,{user},{pw},,Work,\"User ID$,,,txt,{user}\",\"Password$,,,pwd,{pw}\"").unwrap();
        want.push((alloc::format!("https://s{site}.example.com"), pw));
    }
    let out = import_logins(csv.as_bytes(), &[], &[]).unwrap();
    assert_eq!(out.seeds.len(), 0);
    assert_eq!(out.counts.codes, 0);
    let mut have: Vec<String> = out.logins.iter().map(|l| alloc::format!("{:?}|{}", l.get("origins"), map_text(l, "password").unwrap_or(""))).collect();
    have.sort_unstable();
    for (origin, pw) in &want {
        let _ = origin;
        assert!(out.logins.iter().any(|l| map_text(l, "password") == Some(pw.as_str())), "password {pw} lost");
    }
}

/// Gap check (N11): the restored row's note must reach the sealed record, not only `ImportedPassword::note`.
#[test]
fn review_r2_root_restore_seals_the_rows_note() {
    let now = NOW;
    let random = &mut Counter(19302);
    let device = DevDevice::generate(random).unwrap();
    let mut epochs = plans();
    epochs.push(EpochPlan { scope: String::from("vault"), epoch: 1, from: T0 });
    epochs.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    let chain = Chain::verify(&[&device.genesis(T0, &epochs, random).unwrap()], Verifier::Development, None).unwrap();
    let root = device.root();
    let contents =
        Map::new().with("origins", Value::Array(alloc::vec![Value::text("https://forum.example.com")])).unwrap().with("username", Value::text("ana")).unwrap();
    let id = crate::vault_items::new_id(random).unwrap();
    let envelope = root.seal_vault(&chain, &Record { kind: "login", id: &id, version: 2 }, &contents, now - 5, random).unwrap();
    let served = ServedLogin { id: &id, version: 2, seen: Some(2), envelope: &envelope };
    let held = [Held { origin: "https://forum.example.com", username: "ana", has_password: false, record: Some(served), stored: None }];
    let file = "url,username,password,note\nhttps://forum.example.com,ana,fake-secret,fake recovery note\n";
    let (records, counts) = root.import_logins(&chain, file.as_bytes(), &[], &held, now, random).unwrap();
    assert_eq!(counts.restored, 1);
    let [record] = records.as_slice() else { panic!("one record") };
    let item = root.open_vault(&chain, &Record { kind: "login", id: &id, version: 3 }, Some(2), &record.envelope).unwrap();
    assert_eq!(item.get("password").and_then(Value::as_text), Some("fake-secret"));
    assert_eq!(item.get("note").and_then(Value::as_text), Some("fake recovery note"));
}

/// Gap check (N27): a held login's opened content never prints through Debug.
#[test]
fn review_r2_held_stored_debug_prints_no_secret() {
    let held = Held {
        origin: "https://a.example.com",
        username: "ana",
        has_password: true,
        record: None,
        stored: Some(Stored { password: Some("fake-held-pw"), note: Some("fake-held-note"), title: Some("fake-held-title") }),
    };
    let printed = alloc::format!("{held:?} {held:#?}");
    for secret in ["fake-held-pw", "fake-held-note", "fake-held-title"] {
        assert!(!printed.contains(secret), "{secret}");
    }
}

/// Gap checks (N3b, N29): a `pwd` field named like a key whose value is letters but not a key stays the password; a column named like a key
/// whose text has digits 0, 1, 8 or 9 is never a key.
#[test]
fn review_r2_pwd_named_key_unparsable_stays_password_and_digits_are_not_key_text() {
    let csv = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2\n\
        A,https://a.example.com,,ana,,,Work,\"OTP Password$,,,pwd,ABCDEFGH\"\n";
    let out = import_logins(csv.as_bytes(), &[], &[]).unwrap();
    assert_eq!(map_text(&out.logins[0], "password"), Some("ABCDEFGH"));
    assert_eq!(out.counts.codes_unreadable, 0);
    let csv = "name,url,username,password,MFA\nA,https://a.example.com,ana,pw,Hunter2018Spring1\n";
    let out = import_logins(csv.as_bytes(), &[], &[]).unwrap();
    assert_eq!((out.seeds.len(), out.counts.codes_unreadable, out.counts.fields), (0, 0, 1));
}

#[test]
fn a_row_that_repeats_a_logins_password_with_a_note_added_is_a_login_of_its_own_and_is_counted_second_note() {
    // The vault holds `ana`/`P` with no note; the row gives the same password and a note.
    let file = "name,url,username,password,note\nA,https://a.example.com,ana,fake-pw,added note\n";
    let got = import_logins(file.as_bytes(), &[], &[held_with("https://a.example.com", "ana", "fake-pw")]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, second_note: 1, ..Counts::default() }));
    assert_eq!((text_at(&got, 0, "password").as_deref(), text_at(&got, 0, "note").as_deref()), (Some("fake-pw"), Some("added note")));
    // Two rows of the file: the same password, then the same password with a note.
    let file = "name,url,username,password,note\nA,https://a.example.com,ana,fake-pw,\nA,https://a.example.com,ana,fake-pw,first\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts.logins, 1);
    // A note on a login that has another note is a second login, and with no password too.
    let file = "name,url,username,password,note\nA,https://a.example.com,ana,fake-pw,first\nA,https://a.example.com,ana,,second\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 2, no_password: 1, second_note: 1, ..Counts::default() }));
    // Another password is counted as that, and only so.
    let file = "name,url,username,password,note\nA,https://a.example.com,ana,other-pw,\n";
    let got = import_logins(file.as_bytes(), &[], &[held_with("https://a.example.com", "ana", "fake-pw")]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, second_password: 1, ..Counts::default() }));
    // A login for an account the vault does not hold is no second login.
    let file = "name,url,username,password,note\nA,https://b.example.com,ana,fake-pw,added note\n";
    let got = import_logins(file.as_bytes(), &[], &[held_with("https://a.example.com", "ana", "fake-pw")]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, ..Counts::default() }));
}

#[test]
fn one_held_login_that_does_not_open_is_counted_and_left_out_and_the_rest_of_the_import_goes_on() {
    let (device, chain, id, envelope) = held_bare(8100, &["https://forum.example.com"], "ana");
    let root = device.root();
    let random = &mut Counter(8200);
    let good = ServedLogin { id: &id, version: 2, seen: Some(2), envelope: &envelope };
    // A record that is not an envelope, one that is another version's, and a login whose entry says it has a password and does not.
    let garbage = ServedLogin { id: "garbage-id-000000000000", version: 1, seen: None, envelope: &[1, 2, 3] };
    let held = [
        Held { origin: "https://shop.example.com", username: "bob", has_password: true, record: Some(garbage), stored: None },
        held_without("https://forum.example.com", "ana", good),
        Held {
            origin: "https://bank.example.com",
            username: "cy",
            has_password: true,
            record: Some(ServedLogin { envelope: &envelope, ..good }),
            stored: None,
        },
    ];
    let file = "url,username,password\nhttps://forum.example.com,ana,fake-forum\nhttps://shop.example.com,bob,fake-shop\n";
    let (records, counts) = root.import_logins(&chain, file.as_bytes(), &[], &held, NOW, random).unwrap();
    // The forum login got its password as its next version; the shop's row is a login of its own; two held logins were left out.
    assert_eq!((counts.held_unreadable, counts.restored, counts.logins), (2, 1, 1));
    assert_eq!(records.len(), 2);
    assert!(records.iter().any(|record| record.id == id && record.version == 3));
    // Nothing leaves unsaid: the count is one of the file's, and it is no reason to keep the export.
    assert!(nothing_left_out(&counts));
}

/// Every row of a file lands in exactly one count: the nine that say what became of a row add up to `rows`.
fn accounted(counts: &Counts) -> u64 {
    [counts.logins, counts.restored, counts.duplicate, counts.repeated, counts.merged, counts.other, counts.not_website, counts.unreadable, counts.never_fill]
        .iter()
        .fold(0_u64, |total, count| total.saturating_add(*count))
}

#[test]
fn every_row_of_a_file_is_counted_once_in_the_count_that_says_what_became_of_it() {
    let head = "name,url,username,password,note\n";
    let held_a = held_with("https://a.example.com", "ana", "fake-pw");
    // (file's rows, rows in it, what the vault holds, hosts never filled): each odd mix a real export holds.
    let cases: [(&str, u64, Vec<Held<'_>>, &[&str]); 12] = [
        // A plain row, the same row twice (repeated), and the same password with a note added after the plain one (merged into it).
        ("A,https://a.example.com,ana,pw,\nA,https://a.example.com,ana,pw,\nA,https://a.example.com,ana,pw,added\n", 3, Vec::new(), &[]),
        // The noted row first, then the plain one: the plain one repeats it.
        ("A,https://a.example.com,ana,pw,added\nA,https://a.example.com,ana,pw,\n", 2, Vec::new(), &[]),
        // Two passwords for one account: a second login of its own, and a third row repeating the first.
        ("A,https://a.example.com,ana,one,\nA,https://a.example.com,ana,two,\nA,https://a.example.com,ana,one,\n", 3, Vec::new(), &[]),
        // A row with no password, then the same account with a password (merged), then a note row, a card, a file path, a never-filled site.
        (
            "A,https://a.example.com,ana,,\nA,https://a.example.com,ana,pw,\nN,,,,only a note\nF,file:///etc/hosts,x,y,\nB,https://bank.example.com,ana,pw,\n",
            5,
            Vec::new(),
            &["bank.example.com"],
        ),
        // Rows the vault holds already, one with another password and one with a note added.
        ("A,https://a.example.com,ana,fake-pw,\nA,https://a.example.com,ana,fake-pw,added\nA,https://a.example.com,ana,other,\n", 3, alloc::vec![held_a], &[]),
        // A blank line inside the file is no row.
        ("A,https://a.example.com,ana,pw,\n\n\nB,https://b.example.com,bob,pw,\n", 2, Vec::new(), &[]),
        // Unicode, a quoted field with a newline and a comma, and a row with the wrong number of fields.
        ("日本語,https://a.example.com,ana,pw,\"two\nlines, and a comma\"\nX,https://x.example.com\n", 2, Vec::new(), &[]),
        // A password with a control character is unreadable, never half a login.
        ("A,https://a.example.com,ana,p\u{0}w,\nB,https://b.example.com,bob,pw,\n", 2, Vec::new(), &[]),
        // Subdomains of a never-filled host.
        ("A,https://m.bank.example.com,ana,pw,\nB,https://bank.example.com.evil.example,ana,pw,\n", 2, Vec::new(), &["bank.example.com"]),
        // No password anywhere, a note only: a login with a note, and the same again.
        ("A,https://a.example.com,ana,,first\nA,https://a.example.com,ana,,first\nA,https://a.example.com,ana,,second\n", 3, Vec::new(), &[]),
        // The same site with different usernames and the same username with different sites.
        ("A,https://a.example.com,ana,pw,\nA,https://a.example.com,bob,pw,\nA,https://b.example.com,ana,pw,\n", 3, Vec::new(), &[]),
        // Only a header: no rows.
        ("", 0, Vec::new(), &[]),
    ];
    for (rows, count, held, never_fill) in cases {
        let file = alloc::format!("{head}{rows}");
        let got = import_logins(file.as_bytes(), never_fill, &held).unwrap();
        assert_eq!(got.counts.rows, count, "rows of {rows:?}");
        assert_eq!(accounted(&got.counts), got.counts.rows, "the counts of {rows:?} add up to its rows: {:?}", got.counts);
    }
}

#[test]
fn a_row_that_adds_to_a_login_the_file_made_is_counted_merged() {
    let file = "name,url,username,password,note\nA,https://a.example.com,ana,pw,\nA,https://a.example.com,ana,pw,added\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, Counts { logins: 1, merged: 1, rows: 2, ..Counts::default() });
    // The merged row's note is in the login.
    assert_eq!(text_at(&got, 0, "note").as_deref(), Some("added"));
}

#[test]
fn the_vaults_logins_held_a_few_at_a_time_give_the_import_of_all_of_them_at_once() {
    use crate::root::{HeldLogins, Holder};
    let (device, chain, id, envelope) = held_bare(8300, &["https://forum.example.com", "https://forum.example.org"], "ana");
    let root = device.root();
    let good = ServedLogin { id: &id, version: 2, seen: Some(2), envelope: &envelope };
    // A record that is no envelope, and one of two origins whose entries come in different calls: left out, and counted once whichever way they come.
    let garbage = ServedLogin { id: "garbage-id-000000000000", version: 1, seen: None, envelope: &[1, 2, 3] };
    let bad_twice = [
        Held { origin: "https://shop.example.com", username: "bob", has_password: true, record: Some(garbage), stored: None },
        Held { origin: "https://shop.example.org", username: "bob", has_password: true, record: Some(garbage), stored: None },
    ];
    // And a login that holds a password, sealed with it, so a row repeating it is the vault's by value.
    let plain_id = crate::vault_items::new_id(&mut Counter(8350)).unwrap();
    let plain = Map::new()
        .with("origins", Value::Array(alloc::vec![Value::text("https://plain.example.com")]))
        .unwrap()
        .with("username", Value::text("cy"))
        .unwrap()
        .with("password", Value::text("fake-plain"))
        .unwrap();
    let plain_envelope = root.seal_vault(&chain, &Record { kind: "login", id: &plain_id, version: 1 }, &plain, NOW - 9, &mut Counter(8360)).unwrap();
    let plain_served = ServedLogin { id: &plain_id, version: 1, seen: Some(1), envelope: &plain_envelope };
    let held = [
        bad_twice[0],
        held_without("https://forum.example.com", "ana", good),
        bad_twice[1],
        held_without("https://forum.example.org", "ana", good),
        Held { origin: "https://plain.example.com", username: "cy", has_password: true, record: Some(plain_served), stored: None },
    ];
    let file =
        "url,username,password\nhttps://forum.example.com,ana,fake-forum\nhttps://shop.example.com,bob,fake-shop\nhttps://plain.example.com,cy,fake-plain\n";
    let (whole_records, whole) = root.import_logins(&chain, file.as_bytes(), &[], &held, NOW, &mut Counter(8400)).unwrap();
    for size in [1, 2, 3, 5] {
        let mut stage = HeldLogins::begin(Holder { device: 7, chain: &chain }, NOW);
        for chunk in held.chunks(size) {
            root.hold_logins(Holder { device: 7, chain: &chain }, NOW, chunk, &mut stage).unwrap();
        }
        assert_eq!((stage.len(), stage.unreadable()), (3, 1), "chunks of {size}: a record of two entries is counted once");
        // The import consumes the stage (it is moved in and gone, whatever the import gives).
        let (records, counts) = root.import_held(Holder { device: 7, chain: &chain }, stage, file.as_bytes(), &[], NOW, &mut Counter(8400)).unwrap();
        assert_eq!(counts, whole, "chunks of {size}");
        assert_eq!(records.len(), whole_records.len(), "chunks of {size}");
        let restored = records.iter().find(|record| record.id == id).expect("the forum login is given its password");
        assert_eq!(restored.version, 3);
        let item = root.open_vault(&chain, &Record { kind: "login", id: &id, version: 3 }, Some(2), &restored.envelope).unwrap();
        assert_eq!(item.get("password").and_then(Value::as_text), Some("fake-forum"));
    }
    // The login that is the vault's by value is the vault's duplicate, never the file's repeat.
    assert_eq!((whole.duplicate, whole.repeated, whole.restored, whole.logins, whole.held_unreadable), (1, 0, 1, 1, 1));
}

#[test]
fn a_first_import_into_an_empty_vault_has_no_duplicate_of_the_vaults_only_the_files_repeats() {
    // The noted row first, then the plain one, which holds nothing the first has; and a row repeating the first row exactly.
    let file = "name,url,username,password,note\n\
        A,https://a.example.com,ana,pw,added\n\
        A,https://a.example.com,ana,pw,\n\
        A,https://a.example.com,ana,pw,added\n";
    let got = import_logins(file.as_bytes(), &[], &[]).unwrap();
    assert_eq!(got.counts, with_rows(Counts { logins: 1, repeated: 2, ..Counts::default() }));
    assert_eq!(got.counts.duplicate, 0, "the vault was empty: nothing in it was already there");
    // A row a held login has been given a password by, then repeated: the file's repeat, not the vault's own.
    let (device, chain, id, envelope) = held_bare(8500, &["https://forum.example.com"], "ana");
    let held = [held_without("https://forum.example.com", "ana", ServedLogin { id: &id, version: 2, seen: Some(2), envelope: &envelope })];
    let file = "url,username,password\nhttps://forum.example.com,ana,fake-forum\nhttps://forum.example.com,ana,fake-forum\n";
    let (_, counts) = device.root().import_logins(&chain, file.as_bytes(), &[], &held, NOW, &mut Counter(8600)).unwrap();
    assert_eq!((counts.restored, counts.repeated, counts.duplicate, counts.rows), (1, 1, 0, 2));
}

/// A held vault of logins for the tests below: a device, its chain and a login that holds no password, a record the stage opens.
fn stage_fixture(seed: u64) -> (DevDevice, Chain, String, Vec<u8>) {
    held_bare(seed, &["https://forum.example.com"], "ana")
}

const FILE: &str = "url,username,password\nhttps://forum.example.com,ana,fake-forum\n";

#[test]
fn a_stage_is_the_device_and_account_that_began_it_and_no_other_may_import_from_it_or_add_to_it() {
    use crate::root::{HeldLogins, Holder};
    let (device, chain, id, envelope) = stage_fixture(9100);
    let root = device.root();
    let served = ServedLogin { id: &id, version: 2, seen: Some(2), envelope: &envelope };
    let entry = [held_without("https://forum.example.com", "ana", served)];
    let begun = || {
        let mut stage = HeldLogins::begin(Holder { device: 7, chain: &chain }, NOW);
        root.hold_logins(Holder { device: 7, chain: &chain }, NOW, &entry, &mut stage).unwrap();
        stage
    };
    // Another device (its handle), imports from it: refused, and the stage is gone with the call.
    assert_eq!(root.import_held(Holder { device: 8, chain: &chain }, begun(), FILE.as_bytes(), &[], NOW, &mut Counter(9200)).unwrap_err(), Code::WrongContext);
    // Another device adds to it.
    let mut stage = begun();
    assert_eq!(root.hold_logins(Holder { device: 8, chain: &chain }, NOW, &entry, &mut stage).unwrap_err(), Code::WrongContext);
    // Another account's chain imports from it, or adds to it.
    let (_other, other_chain, _, _) = stage_fixture(9300);
    assert_ne!(chain.account(), other_chain.account());
    assert_eq!(
        root.import_held(Holder { device: 7, chain: &other_chain }, begun(), FILE.as_bytes(), &[], NOW, &mut Counter(9200)).unwrap_err(),
        Code::WrongAccount
    );
    let mut stage = begun();
    assert_eq!(root.hold_logins(Holder { device: 7, chain: &other_chain }, NOW, &entry, &mut stage).unwrap_err(), Code::WrongAccount);
    // The one that began it may.
    let (_, counts) = root.import_held(Holder { device: 7, chain: &chain }, begun(), FILE.as_bytes(), &[], NOW, &mut Counter(9200)).unwrap();
    assert_eq!((counts.restored, counts.duplicate), (1, 0));
}

#[test]
fn a_stage_older_than_its_age_is_refused_and_one_within_it_is_not() {
    use crate::held::MAX_AGE_MS;
    use crate::root::{HeldLogins, Holder};
    let (device, chain, id, envelope) = stage_fixture(9400);
    let root = device.root();
    let served = ServedLogin { id: &id, version: 2, seen: Some(2), envelope: &envelope };
    let entry = [held_without("https://forum.example.com", "ana", served)];
    let mut stage = HeldLogins::begin(Holder { device: 7, chain: &chain }, NOW);
    root.hold_logins(Holder { device: 7, chain: &chain }, NOW, &entry, &mut stage).unwrap();
    assert!(!stage.expired(NOW + MAX_AGE_MS) && stage.expired(NOW + MAX_AGE_MS + 1));
    // Adding past its age is refused, and so is importing from it.
    assert_eq!(root.hold_logins(Holder { device: 7, chain: &chain }, NOW + MAX_AGE_MS + 1, &entry, &mut stage).unwrap_err(), Code::Expired);
    assert_eq!(
        root.import_held(Holder { device: 7, chain: &chain }, stage, FILE.as_bytes(), &[], NOW + MAX_AGE_MS + 1, &mut Counter(9500)).unwrap_err(),
        Code::Expired
    );
    let mut stage = HeldLogins::begin(Holder { device: 7, chain: &chain }, NOW);
    root.hold_logins(Holder { device: 7, chain: &chain }, NOW, &entry, &mut stage).unwrap();
    assert!(root.import_held(Holder { device: 7, chain: &chain }, stage, FILE.as_bytes(), &[], NOW + MAX_AGE_MS, &mut Counter(9500)).is_ok());
}

#[test]
fn a_stage_debug_shows_counts_only() {
    use crate::root::{HeldLogins, Holder};
    let (device, chain, id, envelope) = stage_fixture(9700);
    let served = ServedLogin { id: &id, version: 2, seen: Some(2), envelope: &envelope };
    let mut stage = HeldLogins::begin(Holder { device: 7, chain: &chain }, NOW);
    device.root().hold_logins(Holder { device: 7, chain: &chain }, NOW, &[held_without("https://forum.example.com", "ana", served)], &mut stage).unwrap();
    let shown = alloc::format!("{stage:?}");
    assert!(shown.contains("held: 1") && !shown.contains("forum") && !shown.contains("ana"), "{shown}");
}

#[test]
fn a_vault_over_the_call_cap_in_logins_is_held_in_chunks_and_every_held_login_is_compared_by_value() {
    use crate::root::{HeldLogins, Holder};
    // Many logins, each with a password and its own note, held a few at a time; a file row equal to the last one by value is its one duplicate.
    let random = &mut Counter(9800);
    let device = DevDevice::generate(random).unwrap();
    let mut epochs = plans();
    epochs.push(EpochPlan { scope: String::from("vault"), epoch: 1, from: T0 });
    epochs.sort_by(|a, b| a.scope.as_bytes().cmp(b.scope.as_bytes()));
    let chain = Chain::verify(&[&device.genesis(T0, &epochs, random).unwrap()], Verifier::Development, None).unwrap();
    let root = device.root();
    let count = 40_usize;
    let mut made = Vec::new();
    for index in 0..count {
        let origin = alloc::format!("https://site{index}.example.com");
        let contents = Map::new()
            .with("origins", Value::Array(alloc::vec![Value::text(&origin)]))
            .unwrap()
            .with("username", Value::text("ana"))
            .unwrap()
            .with("password", Value::text(&alloc::format!("pw-{index}")))
            .unwrap()
            .with("note", Value::text(&"n".repeat(800)))
            .unwrap();
        let id = crate::vault_items::new_id(random).unwrap();
        let envelope = root.seal_vault(&chain, &Record { kind: "login", id: &id, version: 1 }, &contents, NOW - 9, random).unwrap();
        made.push((origin, id, envelope));
    }
    let held: Vec<Held<'_>> = made
        .iter()
        .map(|(origin, id, envelope)| Held {
            origin,
            username: "ana",
            has_password: true,
            record: Some(ServedLogin { id, version: 1, seen: Some(1), envelope }),
            stored: None,
        })
        .collect();
    let mut stage = HeldLogins::begin(Holder { device: 7, chain: &chain }, NOW);
    for chunk in held.chunks(3) {
        root.hold_logins(Holder { device: 7, chain: &chain }, NOW, chunk, &mut stage).unwrap();
    }
    assert_eq!(stage.len(), count);
    // A row equal by value to the very last held login (its note too), and a row whose note differs from the first's.
    let last = alloc::format!("https://site{}.example.com,ana,pw-{},{}", count - 1, count - 1, "n".repeat(800));
    let first = alloc::format!("https://site0.example.com,ana,pw-0,{}", "m".repeat(800));
    let file = alloc::format!("url,username,password,note\n{last}\n{first}\n");
    let (_, counts) = root.import_held(Holder { device: 7, chain: &chain }, stage, file.as_bytes(), &[], NOW, &mut Counter(9900)).unwrap();
    assert_eq!((counts.duplicate, counts.logins, counts.second_note, counts.rows), (1, 1, 1, 2), "{counts:?}");
}

#[test]
fn records_left_out_as_unreadable_count_against_a_stage_s_limits_as_the_logins_it_holds_do() {
    use crate::held::Purpose;
    use crate::root::{HeldLogins, Holder};
    let (device, chain, ..) = stage_fixture(9500);
    let root = device.root();
    let by = Holder { device: 7, chain: &chain };
    let limit = Purpose::Import.limits().entries;
    let ids: Vec<String> = (0..=limit).map(|index| alloc::format!("garbage-id-{index:016}")).collect();
    let claims: Vec<Held<'_>> = ids
        .iter()
        .map(|id| Held {
            origin: "https://a.example.com",
            username: "ana",
            has_password: false,
            record: Some(ServedLogin { id, version: 1, seen: None, envelope: &[1, 2, 3] }),
            stored: None,
        })
        .collect();
    let mut stage = HeldLogins::begin(by, NOW);
    // Every record is left out and none is held, yet the set takes no more than its limit of them: the one past it is refused `too_large`.
    let mut refused = None;
    for chunk in claims.chunks(4096) {
        if let Err(code) = root.hold_logins(by, NOW, chunk, &mut stage) {
            refused = Some(code);
            break;
        }
    }
    assert_eq!(refused, Some(Code::TooLarge));
    assert_eq!((stage.len(), stage.unreadable()), (0, u64::try_from(limit).unwrap()));
    // One record named again by another of its origins is one left out, charged once.
    let mut stage = HeldLogins::begin(by, NOW);
    root.hold_logins(by, NOW, &claims[..1], &mut stage).unwrap();
    root.hold_logins(by, NOW, &claims[..1], &mut stage).unwrap();
    assert_eq!(stage.unreadable(), 1);
}
