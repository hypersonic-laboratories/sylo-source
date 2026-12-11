use std::sync::Arc;

use serde_json::Value;

use super::Routes;
use crate::hands::testing::TempDir;
use crate::home::bucket::sigv4::sha256_hex;
use crate::home::bucket::standin::{ACCOUNT, StandIn, kept};
use crate::home::bucket::store::key_name;
use crate::home::operations::{Call, Operation, Reply, operation};
use crate::local_model::stub::keystore;

const GB: u64 = 1_000_000_000;

struct Setup {
    _dir: TempDir,
    stand: StandIn,
    routes: Routes,
    id: String,
}

fn setup(name: &str) -> Setup {
    let dir = TempDir::new(name);
    let stand = StandIn::start(&ACCOUNT);
    let (buckets, id) = kept(dir.path(), &stand, 5 * GB);
    let routes = Routes::new(buckets, Arc::new(|| Some(42 * GB)));
    Setup { _dir: dir, stand, routes, id }
}

fn ask(routes: &Routes, method: &str, target: &str, headers: &[(&str, &str)], body: &[u8]) -> Reply {
    let operation = operation(method, target).expect("an operation");
    let headers: Vec<(String, String)> = headers.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
    routes.answer(operation, &Call { method, target, headers: &headers, body }, 0)
}

fn error(reply: &Reply) -> String {
    serde_json::from_slice::<Value>(&reply.body).ok().and_then(|body| body["error"].as_str().map(str::to_owned)).unwrap_or_default()
}

fn put(setup: &Setup, blob: &str, body: &[u8]) -> Reply {
    let path = format!("/place/{}/{blob}", setup.id);
    ask(&setup.routes, "PUT", &path, &[("x-sylo-sha256", &sha256_hex(body))], body)
}

#[test]
fn place_put_get_range_head_delete_map_codes() {
    let setup = setup("routes-codes");
    let (id, body) = (&setup.id, b"sealed bytes of a blob, 0123456789".to_vec());
    let path = format!("/place/{id}/blob_1-A");
    assert_eq!(put(&setup, "blob_1-A", &body).status, 201);
    assert_eq!(setup.stand.names(), ["sylo/blob_1-A"]);
    assert_eq!(error(&put(&setup, "blob_1-A", &body)), "exists");
    let got = ask(&setup.routes, "GET", &path, &[], &[]);
    assert_eq!((got.status, got.body.clone()), (200, body.clone()));
    let part = ask(&setup.routes, "GET", &path, &[("range", "bytes=7-11")], &[]);
    assert_eq!((part.status, part.body.clone()), (206, body[7..=11].to_vec()));
    let head = ask(&setup.routes, "HEAD", &path, &[], &[]);
    assert_eq!(head.status, 200);
    assert!(head.body.is_empty());
    assert!(head.headers.contains(&(String::from("x-sylo-length"), body.len().to_string())));
    assert_eq!(ask(&setup.routes, "DELETE", &path, &[], &[]).status, 204);
    assert_eq!(ask(&setup.routes, "DELETE", &path, &[], &[]).status, 204, "a missing object is deleted");
    assert_eq!(error(&ask(&setup.routes, "GET", &path, &[], &[])), "not_found");
    assert_eq!(ask(&setup.routes, "HEAD", &path, &[], &[]).status, 404);
    assert_eq!(error(&ask(&setup.routes, "GET", &format!("/place/{id}/other"), &[("range", "bytes=5-2")], &[])), "range", "a range backwards");
    assert_eq!(error(&ask(&setup.routes, "GET", &format!("/place/{id}/other"), &[("range", "lines=1-2")], &[])), "range");
}

#[test]
fn a_put_whose_digest_is_not_the_bodys_is_refused_before_any_call() {
    let setup = setup("routes-digest");
    let path = format!("/place/{}/blob", setup.id);
    let reply = ask(&setup.routes, "PUT", &path, &[("x-sylo-sha256", &sha256_hex(b"other"))], b"bytes");
    assert_eq!((reply.status, error(&reply).as_str()), (400, "digest_mismatch"));
    assert_eq!(error(&ask(&setup.routes, "PUT", &path, &[], b"bytes")), "digest_mismatch", "and none at all");
    assert!(setup.stand.seen().is_empty());
}

#[test]
fn a_leaving_place_takes_no_new_object_but_still_reads_and_deletes() {
    let setup = setup("routes-leaving");
    let (id, body) = (&setup.id, b"sealed bytes".to_vec());
    assert_eq!(put(&setup, "kept", &body).status, 201);
    assert!(setup.routes.buckets().leave(id, 0).expect("the file"), "the place is leaving");
    let seen = setup.stand.seen().len();
    assert_eq!(error(&put(&setup, "later", &body)), "full", "a put to a leaving place is refused as a place with no room");
    assert_eq!(setup.stand.seen().len(), seen, "and none reached the bucket");
    assert_eq!(setup.stand.names(), ["sylo/kept"]);
    let path = format!("/place/{id}/kept");
    assert_eq!(ask(&setup.routes, "GET", &path, &[], &[]).body, body, "what it holds is still read");
    assert_eq!(ask(&setup.routes, "DELETE", &path, &[], &[]).status, 204, "and removed");
}

#[test]
fn invalid_name_before_any_call() {
    let setup = setup("routes-name");
    for blob in ["a%2Fb", "a.b", "a b", &"x".repeat(65), "caf%C3%A9"] {
        let reply = ask(&setup.routes, "GET", &format!("/place/{}/{blob}", setup.id), &[], &[]);
        assert_eq!((reply.status, error(&reply).as_str()), (400, "invalid_name"), "{blob}");
    }
    assert!(operation("GET", &format!("/place/{}/../x", setup.id)).is_none());
    assert!(setup.stand.seen().is_empty(), "nothing reached the bucket");
}

#[test]
fn not_set_without_entry() {
    let setup = setup("routes-notset");
    let dir = TempDir::new("routes-notset-keys");
    // The same places file with a keystore that holds nothing for it.
    let buckets = crate::home::bucket::store::Buckets::under(setup._dir.path()).with_keys(keystore(dir.path()));
    let routes = Routes::new(buckets, Arc::new(|| None));
    let reply = ask(&routes, "GET", &format!("/place/{}/blob", setup.id), &[], &[]);
    assert_eq!((reply.status, error(&reply).as_str()), (503, "not_set"));
    let unknown = ask(&setup.routes, "GET", "/place/AAAAAAAAAAAAAAAAAAAAAA/blob", &[], &[]);
    assert_eq!((unknown.status, error(&unknown).as_str()), (404, "no_place"));
    assert!(setup.stand.seen().is_empty());
}

#[test]
fn a_bucket_that_refuses_or_is_away_is_denied_or_unavailable() {
    let setup = setup("routes-faults");
    let path = format!("/place/{}/blob", setup.id);
    setup.stand.faults(|faults| faults.status = Some((403, "AccessDenied")));
    assert_eq!(error(&ask(&setup.routes, "GET", &path, &[], &[])), "denied");
    setup.stand.faults(|faults| faults.status = Some((429, "SlowDown")));
    assert_eq!(error(&ask(&setup.routes, "GET", &path, &[], &[])), "rate_limited");
    setup.stand.faults(|faults| faults.status = Some((500, "InternalError")));
    assert_eq!(error(&ask(&setup.routes, "GET", &path, &[], &[])), "unavailable");
    setup.stand.faults(|faults| faults.status = Some((507, "InsufficientStorage")));
    assert_eq!(ask(&setup.routes, "GET", &path, &[], &[]).status, 507);
    setup.stand.clear_faults();
    setup.stand.faults(|faults| faults.away = true);
    assert_eq!(error(&ask(&setup.routes, "GET", &path, &[], &[])), "unavailable");
}

#[test]
fn busy_past_two() {
    let setup = setup("routes-busy");
    setup.stand.faults(|faults| faults.slow = Some(std::time::Duration::from_millis(800)));
    let path = format!("/place/{}/blob", setup.id);
    let routes = &setup.routes;
    let answers: Vec<u16> = std::thread::scope(|scope| {
        let first = scope.spawn(|| ask(routes, "GET", &path, &[], &[]).status);
        let second = scope.spawn(|| ask(routes, "GET", &path, &[], &[]).status);
        std::thread::sleep(std::time::Duration::from_millis(300));
        let third = ask(routes, "GET", &path, &[], &[]);
        assert_eq!((third.status, error(&third).as_str()), (429, "busy"));
        vec![first.join().expect("first"), second.join().expect("second")]
    });
    assert_eq!(answers, [404, 404], "the two that held a slot were answered by the bucket");
    // The slots came back.
    setup.stand.clear_faults();
    assert_eq!(ask(routes, "GET", &path, &[], &[]).status, 404);
}

#[test]
fn places_lists_nothing_of_where_or_how() {
    let setup = setup("routes-list");
    let reply = ask(&setup.routes, "GET", "/places", &[], &[]);
    assert_eq!(reply.status, 200);
    let text = String::from_utf8(reply.body).expect("text");
    let body: Value = serde_json::from_str(&text).expect("json");
    assert_eq!(body["free"], 42 * GB);
    let places = body["places"].as_array().expect("places");
    assert_eq!(places.len(), 1);
    let mut names: Vec<&str> = places[0].as_object().expect("a place").keys().map(String::as_str).collect();
    names.sort_unstable();
    assert_eq!(names, ["capacity", "id", "leaving", "name", "role"]);
    for secret in [ACCOUNT.id, ACCOUNT.secret, ACCOUNT.bucket, ACCOUNT.region, "127.0.0.1", "http", "tested"] {
        assert!(!text.contains(secret), "{secret} in {text}");
    }
}

#[test]
fn emptied_refuses_a_place_not_leaving() {
    let setup = setup("routes-emptied");
    let path = format!("/place/{}/emptied", setup.id);
    let reply = ask(&setup.routes, "POST", &path, &[], &[]);
    assert_eq!((reply.status, error(&reply).as_str()), (409, "not_leaving"));
    assert!(setup.routes.buckets().read(&setup.id, 0).is_ok(), "the place and its key are still there");
    assert!(setup.routes.buckets().leave(&setup.id, 0).expect("marked"));
    assert_eq!(ask(&setup.routes, "POST", &path, &[], &[]).status, 204);
    assert!(setup.routes.buckets().places(0).is_empty());
    assert_eq!(error(&ask(&setup.routes, "POST", &path, &[], &[])), "no_place");
    let keys = keystore(setup._dir.path());
    assert!(keys.load(&key_name(&setup.id)).expect("loads").is_none());
}

#[test]
fn nothing_but_the_place_operations_is_answered() {
    let setup = setup("routes-other");
    let call = Call { method: "GET", target: "/health", headers: &[], body: &[] };
    assert_eq!(setup.routes.answer(Operation::Health, &call, 0).status, 404);
}
