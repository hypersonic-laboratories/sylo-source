use std::time::Duration;

use super::{Client, Fault, Wire, with_system};
use crate::hands::testing::TempDir;
use crate::home::bucket::check::{self, Failed};
use crate::home::bucket::standin::{ACCOUNT, StandIn, kept};

const GB: u64 = 1_000_000_000;

/// Runs `run` against a client for the stand-in, with the stand-in's own key.
fn against<T>(stand: &StandIn, run: impl FnOnce(&Client<'_>) -> T) -> T {
    let dir = TempDir::new("s3-client");
    let (buckets, id) = kept(dir.path(), stand, GB);
    let opened = buckets.read(&id, 0).expect("opened");
    with_system(&opened, run)
}

fn payload() -> Vec<u8> {
    (0..4096_u32).map(|n| (n % 251) as u8).collect()
}

#[test]
fn round_trip_against_the_standin() {
    let stand = StandIn::start(&ACCOUNT);
    let bytes = payload();
    against(&stand, |client| {
        client.put("sylo/blob-one", &bytes).expect("put");
        assert_eq!(client.get("sylo/blob-one").expect("get"), bytes);
        assert_eq!(client.range("sylo/blob-one", 10, 19).expect("range"), bytes[10..=19]);
        assert_eq!(client.head("sylo/blob-one").expect("head"), bytes.len() as u64);
        assert_eq!(client.put("sylo/blob-one", &bytes), Err(Fault::Exists), "if-none-match: * keeps the first");
        client.delete("sylo/blob-one").expect("delete");
        assert_eq!(client.get("sylo/blob-one"), Err(Fault::NotFound));
        assert_eq!(client.head("sylo/blob-one"), Err(Fault::NotFound));
        client.delete("sylo/blob-one").expect("a missing object is deleted");
    });
    assert!(stand.seen().iter().all(|seen| seen.signed), "every request carried a signature the stand-in checked");
    assert!(stand.names().is_empty());
}

#[test]
fn names_the_step_and_code_when_put_is_denied() {
    let stand = StandIn::start(&ACCOUNT);
    let dir = TempDir::new("s3-denied");
    let (buckets, id) = kept(dir.path(), &stand, GB);
    let mut opened = buckets.read(&id, 0).expect("opened");
    opened.signer = crate::home::bucket::store::Signer::new(ACCOUNT.id, "not-the-secret-0123456789", ACCOUNT.region).expect("a signer");
    let failed = with_system(&opened, |client| check::round_trip(client, "sylo/check-x", &payload()));
    assert_eq!(failed, Err(Failed { step: "put", code: "denied", status: None }));
    assert!(stand.names().is_empty(), "nothing was written");
}

#[test]
fn when_the_bucket_is_away() {
    let stand = StandIn::start(&ACCOUNT);
    stand.faults(|faults| faults.away = true);
    let failed = against(&stand, |client| check::round_trip(client, "sylo/check-x", &payload()));
    assert_eq!(failed, Err(Failed { step: "put", code: "unreachable", status: None }));
}

#[test]
fn a_bucket_that_answers_an_error_status_is_named_by_it() {
    let stand = StandIn::start(&ACCOUNT);
    stand.faults(|faults| faults.status = Some((503, "ServiceUnavailable")));
    let failed = against(&stand, |client| check::round_trip(client, "sylo/check-x", &payload()));
    assert_eq!(failed, Err(Failed { step: "put", code: "failed", status: Some(503) }));
    stand.faults(|faults| faults.status = Some((429, "SlowDown")));
    assert_eq!(against(&stand, |client| client.get("sylo/a")), Err(Fault::Throttled));
}

#[test]
fn when_get_returns_a_wrong_body() {
    let stand = StandIn::start(&ACCOUNT);
    stand.faults(|faults| faults.wrong_body = true);
    let failed = against(&stand, |client| check::round_trip(client, "sylo/check-x", &payload()));
    assert_eq!(failed, Err(Failed { step: "get", code: "mismatch", status: None }));
    assert!(stand.names().is_empty(), "the object put is deleted again");
}

#[test]
fn when_range_is_ignored() {
    let stand = StandIn::start(&ACCOUNT);
    stand.faults(|faults| faults.ignore_range = true);
    let big = vec![7_u8; 64 * 1024];
    let failed = against(&stand, |client| check::round_trip(client, "sylo/check-x", &big));
    assert_eq!(failed, Err(Failed { step: "range", code: "range_ignored", status: None }));
    assert!(stand.names().is_empty());
}

#[test]
fn wrong_region_and_no_bucket() {
    let stand = StandIn::start(&ACCOUNT);
    let dir = TempDir::new("s3-region");
    let (buckets, id) = kept(dir.path(), &stand, GB);
    let mut opened = buckets.read(&id, 0).expect("opened");
    opened.signer = crate::home::bucket::store::Signer::new(ACCOUNT.id, ACCOUNT.secret, "eu-west-1").expect("a signer");
    opened.place.region = String::from("eu-west-1");
    let failed = with_system(&opened, |client| check::round_trip(client, "sylo/check-x", &payload()));
    assert_eq!(failed, Err(Failed { step: "put", code: "wrong_region", status: None }));
    let mut opened = buckets.read(&id, 0).expect("opened");
    opened.place.bucket = String::from("another-bucket");
    let failed = with_system(&opened, |client| check::round_trip(client, "sylo/check-x", &payload()));
    assert_eq!(failed, Err(Failed { step: "put", code: "no_bucket", status: None }));
}

#[test]
fn still_deletes_after_a_failed_get() {
    let stand = StandIn::start(&ACCOUNT);
    stand.faults(|faults| faults.wrong_body = true);
    let _ = against(&stand, |client| check::round_trip(client, "sylo/check-x", &payload()));
    let methods: Vec<String> = stand.seen().iter().map(|seen| seen.method.clone()).collect();
    assert_eq!(methods, ["PUT", "GET", "DELETE"]);
}

#[test]
fn a_delete_the_bucket_answers_and_does_not_do_fails_the_check() {
    let stand = StandIn::start(&ACCOUNT);
    stand.faults(|faults| faults.keep_on_delete = true);
    let big = vec![9_u8; 64 * 1024];
    let failed = against(&stand, |client| check::round_trip(client, "sylo/check-x", &big));
    assert_eq!(failed, Err(Failed { step: "delete", code: "failed", status: None }));
}

#[test]
fn a_slow_bucket_times_out_by_the_time_it_was_given() {
    let stand = StandIn::start(&ACCOUNT);
    stand.faults(|faults| faults.slow = Some(Duration::from_millis(1500)));
    let dir = TempDir::new("s3-slow");
    let (buckets, id) = kept(dir.path(), &stand, GB);
    let opened = buckets.read(&id, 0).expect("opened");
    // The plain client is given a very short wait through a wire of this test's own.
    struct Short<'a>(&'a dyn Wire);
    impl Wire for Short<'_> {
        fn send(&self, sent: &super::Sent<'_>) -> Result<super::Got, Fault> {
            self.0.send(&super::Sent { timeout: Duration::from_millis(200), ..*sent })
        }
    }
    let crate::home::bucket::endpoint::Site::Plain(literal) = &opened.place.endpoint else { panic!("a plain endpoint") };
    let plain = super::Plain(literal);
    let short = Short(&plain);
    let client = Client::new(&opened.place, &opened.signer, &short, &|| 1_700_000_000);
    assert_eq!(client.get("sylo/a"), Err(Fault::Timeout));
}

#[test]
fn a_redirect_is_a_wrong_region_and_never_followed() {
    let stand = StandIn::start(&ACCOUNT);
    stand.faults(|faults| faults.status = Some((301, "PermanentRedirect")));
    assert_eq!(against(&stand, |client| client.get("sylo/a")), Err(Fault::WrongRegion));
    assert_eq!(stand.seen().len(), 1, "one request, no second one to anywhere");
}

#[test]
fn objects_are_named_as_given_and_paths_are_encoded() {
    let stand = StandIn::start(&ACCOUNT);
    against(&stand, |client| client.put("sylo/Ab_c-9", b"x").expect("put"));
    assert_eq!(stand.names(), ["sylo/Ab_c-9"]);
    assert_eq!(stand.seen()[0].path, format!("/{}/sylo/Ab_c-9", ACCOUNT.bucket));
}
