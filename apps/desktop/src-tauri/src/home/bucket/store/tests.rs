use std::fs;

use super::{Buckets, Forgot, Missing, Place, Signer, key_name, new_id};
use crate::hands::testing::TempDir;
use crate::home::bucket::endpoint;
use crate::home::bucket::standin::{ACCOUNT, StandIn, kept};
use crate::keys::NATIVE_PREFIX;
use crate::local_model::stub::keystore;

const GB: u64 = 1_000_000_000;

fn place(address: &str) -> Place {
    Place {
        id: new_id().expect("an id"),
        name: String::from("Wasabi"),
        endpoint: endpoint::parse(address, 0).expect("an address"),
        bucket: String::from("my-bucket"),
        region: String::from("us-east-1"),
        path_style: false,
        capacity: 10 * GB,
        leaving: false,
        tested: 7,
    }
}

#[test]
fn a_signer_shows_no_key_in_debug_or_json() {
    let signer = Signer::new(ACCOUNT.id, ACCOUNT.secret, "us-east-1").expect("a signer");
    let shown = format!("{signer:?} {signer:#?}");
    assert!(!shown.contains(ACCOUNT.id) && !shown.contains(ACCOUNT.secret) && !shown.contains(&ACCOUNT.secret[..8]), "{shown}");
    // It signs, and what it signs carries the key id (the public half) and no secret.
    let signed = signer.sign("GET", "/b/o", &[("host", "h")], crate::home::bucket::sigv4::EMPTY_SHA256, 1_700_000_000);
    assert!(signed.authorization.contains(ACCOUNT.id));
    assert!(!signed.authorization.contains(ACCOUNT.secret));
    // Not serializable: a type that were would make this ambiguous, and the compiler would refuse the probe.
    trait Probe {
        const SERIALIZABLE: bool = false;
    }
    impl<T> Probe for T {}
    struct Wrap<T>(std::marker::PhantomData<T>);
    #[allow(dead_code)]
    impl<T: serde::Serialize> Wrap<T> {
        const SERIALIZABLE: bool = true;
    }
    const { assert!(!<Wrap<Signer> as Probe>::SERIALIZABLE) };
    let dir = TempDir::new("bucket-debug");
    let stand = StandIn::start(&ACCOUNT);
    let (buckets, id) = kept(dir.path(), &stand, 5 * GB);
    let opened = buckets.read(&id, 0).expect("opened");
    let shown = format!("{opened:?} {buckets:?}");
    assert!(!shown.contains(ACCOUNT.secret) && !shown.contains(ACCOUNT.id), "{shown}");
}

#[test]
fn a_file_naming_another_endpoint_or_bucket_gets_no_key() {
    let dir = TempDir::new("bucket-fingerprint");
    let stand = StandIn::start(&ACCOUNT);
    let (buckets, id) = kept(dir.path(), &stand, 5 * GB);
    assert!(buckets.read(&id, 0).is_ok(), "the control");
    let file = dir.path().join("drive").join("buckets.json");
    let text = fs::read_to_string(&file).expect("the file");
    let other_port = text.replace(&stand.endpoint(), "http://127.0.0.1:59999");
    assert_ne!(other_port, text);
    fs::write(&file, &other_port).expect("edited");
    assert_eq!(buckets.read(&id, 0).map(|_| ()), Err(Missing::NotSet), "another endpoint");
    fs::write(&file, text.replace(ACCOUNT.bucket, "someone-elses-bucket")).expect("edited");
    assert_eq!(buckets.read(&id, 0).map(|_| ()), Err(Missing::NotSet), "another bucket");
    fs::write(&file, text.replace("us-east-1", "eu-west-1")).expect("edited");
    assert_eq!(buckets.read(&id, 0).map(|_| ()), Err(Missing::NotSet), "another region");
    fs::write(&file, &text).expect("restored");
    assert!(buckets.read(&id, 0).is_ok(), "and back");
}

#[test]
fn the_entry_is_in_the_native_space() {
    let id = new_id().expect("an id");
    let name = key_name(&id);
    assert!(name.starts_with(NATIVE_PREFIX), "{name}");
    assert!(!crate::keys::page_name(&name), "the page's commands refuse the native space");
}

#[test]
fn a_place_is_kept_whole_at_mode_0600_and_read_back() {
    let dir = TempDir::new("bucket-kept");
    let buckets = Buckets::under(dir.path()).with_keys(keystore(dir.path()));
    let first = place("https://s3.wasabisys.com");
    buckets.write(&first, "AKIAFIRSTFIRST0000", "secretsecretsecret", 0).expect("kept");
    let second = place("http://127.0.0.1:9000");
    buckets.write(&second, "AKIASECONDSECOND00", "secretsecretsecret2", 0).expect("kept");
    let read = buckets.places(0);
    assert_eq!(read, vec![first.clone(), second.clone()], "in file order");
    let text = fs::read_to_string(dir.path().join("drive").join("buckets.json")).expect("the file");
    assert!(!text.contains("secretsecret") && !text.contains("AKIA"), "no key in the file");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        assert_eq!(fs::metadata(dir.path().join("drive").join("buckets.json")).expect("meta").permissions().mode() & 0o777, 0o600);
    }
    assert!(buckets.read(&first.id, 0).is_ok());
    assert_eq!(buckets.write(&first, "AKIAFIRSTFIRST0000", "secretsecretsecret", 0).unwrap_err().kind(), std::io::ErrorKind::InvalidInput, "an id twice");
}

#[test]
fn only_four_places_and_only_a_file_that_fits() {
    let dir = TempDir::new("bucket-four");
    let buckets = Buckets::under(dir.path()).with_keys(keystore(dir.path()));
    for _ in 0..4 {
        buckets.write(&place("https://s3.wasabisys.com"), "AKIAFIRSTFIRST0000", "secretsecretsecret", 0).expect("kept");
    }
    assert_eq!(
        buckets.write(&place("https://s3.wasabisys.com"), "AKIAFIRSTFIRST0000", "secretsecretsecret", 0).unwrap_err().kind(),
        std::io::ErrorKind::InvalidInput
    );
    assert_eq!(buckets.places(0).len(), 4);
    let file = dir.path().join("drive").join("buckets.json");
    let text = fs::read_to_string(&file).expect("the file");
    fs::write(&file, text.replace("\"role\":\"store\"", "\"role\":\"backup\"")).expect("edited");
    assert!(buckets.places(0).is_empty(), "a role this slice does not know is no place");
    fs::write(&file, "{not json").expect("edited");
    assert!(buckets.places(0).is_empty());
    fs::write(&file, vec![b' '; 20_000]).expect("edited");
    assert!(buckets.places(0).is_empty(), "a file past its size holds none");
}

#[test]
fn a_failed_write_of_the_file_erases_the_key_again() {
    let dir = TempDir::new("bucket-rollback");
    let keys = keystore(dir.path());
    let buckets = Buckets::under(dir.path()).with_keys(std::sync::Arc::clone(&keys));
    let one = place("https://s3.wasabisys.com");
    // The file's place taken by a folder: the rename can't happen.
    fs::create_dir_all(dir.path().join("drive").join("buckets.json")).expect("a folder");
    assert!(buckets.write(&one, "AKIAFIRSTFIRST0000", "secretsecretsecret", 0).is_err());
    assert!(keys.load(&key_name(&one.id)).expect("loads").is_none(), "no key is left for a place that was not kept");
}

#[test]
fn leaving_marks_and_forgetting_needs_it() {
    let dir = TempDir::new("bucket-leave");
    let keys = keystore(dir.path());
    let buckets = Buckets::under(dir.path()).with_keys(std::sync::Arc::clone(&keys));
    let one = place("https://s3.wasabisys.com");
    buckets.write(&one, "AKIAFIRSTFIRST0000", "secretsecretsecret", 0).expect("kept");
    assert_eq!(buckets.forget(&one.id, 0).expect("asked"), Forgot::NotLeaving);
    assert!(buckets.read(&one.id, 0).is_ok(), "still there with its key");
    assert!(!buckets.leave("nope", 0).expect("asked"));
    assert!(buckets.leave(&one.id, 0).expect("marked"));
    assert!(buckets.places(0)[0].leaving);
    assert!(buckets.read(&one.id, 0).is_ok(), "marking forgets nothing");
    assert_eq!(buckets.forget(&one.id, 0).expect("forgotten"), Forgot::Done);
    assert!(buckets.places(0).is_empty());
    assert!(keys.load(&key_name(&one.id)).expect("loads").is_none(), "the key is gone with the place");
    assert_eq!(buckets.forget(&one.id, 0).expect("again"), Forgot::NoPlace);
}
