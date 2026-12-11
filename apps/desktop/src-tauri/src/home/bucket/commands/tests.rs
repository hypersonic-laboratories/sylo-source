use serde_json::{Value, json};

use super::live::{added, listed, removed};
use crate::hands::testing::TempDir;
use crate::home::bucket::standin::{ACCOUNT, StandIn, kept};
use crate::home::bucket::store::{Buckets, key_name};
use crate::local_model::stub::keystore;

const GB: u64 = 1_000_000_000;

fn fields(stand: &StandIn, secret: &str) -> Value {
    json!({
        "name": "Test bucket",
        "endpoint": stand.endpoint(),
        "bucket": ACCOUNT.bucket,
        "region": ACCOUNT.region,
        "pathStyle": true,
        "capacity": 10 * GB,
        "keyId": ACCOUNT.id,
        "secret": secret,
    })
}

fn buckets(dir: &TempDir) -> Buckets {
    Buckets::under(dir.path()).with_keys(keystore(dir.path()))
}

#[test]
fn a_failed_check_writes_nothing() {
    let dir = TempDir::new("cmd-failed");
    let stand = StandIn::start(&ACCOUNT);
    let buckets = buckets(&dir);
    let answer = added(&buckets, &fields(&stand, "not-the-secret-0123456789"), 0, 5);
    assert_eq!(answer, json!({ "ok": false, "step": "put", "code": "denied" }));
    assert!(buckets.places(0).is_empty());
    assert!(!dir.path().join("drive").join("buckets.json").exists(), "no file");
    assert!(stand.names().is_empty(), "and no test object left");
    stand.faults(|faults| faults.status = Some((500, "InternalError")));
    let answer = added(&buckets, &fields(&stand, ACCOUNT.secret), 0, 5);
    assert_eq!(answer, json!({ "ok": false, "step": "put", "code": "failed", "status": 500 }));
    assert!(buckets.places(0).is_empty());
}

#[test]
fn success_writes_key_then_file() {
    let dir = TempDir::new("cmd-success");
    let stand = StandIn::start(&ACCOUNT);
    let buckets = buckets(&dir);
    let answer = added(&buckets, &fields(&stand, ACCOUNT.secret), 0, 1_700_000_000);
    assert_eq!(answer["ok"], true, "{answer}");
    let id = answer["id"].as_str().expect("an id").to_owned();
    let places = buckets.places(0);
    assert_eq!(places.len(), 1);
    assert_eq!((places[0].id.as_str(), places[0].tested, places[0].leaving, places[0].capacity), (id.as_str(), 1_700_000_000, false, 10 * GB));
    assert!(buckets.read(&id, 0).is_ok(), "the key is in the keychain for it");
    assert!(stand.names().is_empty(), "the test object is deleted");
    let methods: Vec<String> = stand.seen().iter().map(|seen| seen.method.clone()).collect();
    assert_eq!(methods, ["PUT", "GET", "GET", "DELETE", "HEAD"]);
}

#[test]
fn nothing_the_add_command_answers_holds_the_secret() {
    let dir = TempDir::new("cmd-secret");
    let stand = StandIn::start(&ACCOUNT);
    let buckets = buckets(&dir);
    let wrong = "wrong-secret-VERY-UNIQUE-0123456789";
    let mut answers = vec![added(&buckets, &fields(&stand, wrong), 0, 5), added(&buckets, &fields(&stand, ACCOUNT.secret), 0, 5)];
    let mut bad = fields(&stand, wrong);
    bad["endpoint"] = json!("http://minio.local:9000");
    answers.push(added(&buckets, &bad, 0, 5));
    stand.faults(|faults| faults.away = true);
    answers.push(added(&buckets, &fields(&stand, wrong), 0, 5));
    answers.push(listed(&buckets, 7, 0));
    for answer in answers {
        let text = answer.to_string();
        for secret in [wrong, ACCOUNT.secret, ACCOUNT.id] {
            assert!(!text.contains(secret), "{text}");
        }
    }
    let file = std::fs::read_to_string(dir.path().join("drive").join("buckets.json")).expect("the file");
    assert!(!file.contains(ACCOUNT.secret) && !file.contains(ACCOUNT.id), "the file holds no key");
}

#[test]
fn fields_that_do_not_fit_are_refused_before_any_call() {
    let dir = TempDir::new("cmd-fields");
    let stand = StandIn::start(&ACCOUNT);
    let buckets = buckets(&dir);
    let change = |name: &str, value: Value| {
        let mut changed = fields(&stand, ACCOUNT.secret);
        changed[name] = value;
        added(&buckets, &changed, 0, 5)
    };
    let refused = |code: &str| json!({ "ok": false, "step": "fields", "code": code });
    assert_eq!(change("endpoint", json!("https://169.254.169.254")), refused("endpoint"));
    assert_eq!(change("endpoint", json!("http://example.com")), refused("endpoint"));
    assert_eq!(change("endpoint", json!("s3.wasabisys.com")), refused("endpoint"));
    assert_eq!(change("bucket", json!("Bad_Bucket")), refused("bucket"));
    assert_eq!(change("region", json!("US East")), refused("region"));
    assert_eq!(change("name", json!("  ")), refused("name"));
    assert_eq!(change("secret", json!("has a space")), refused("keys"));
    assert_eq!(change("keyId", json!("")), refused("keys"));
    assert_eq!(change("capacity", json!(10)), refused("capacity"));
    assert_eq!(change("capacity", json!(200_000_000_000_000_u64)), refused("capacity"));
    assert_eq!(change("pathStyle", json!("yes")), refused("fields"));
    assert!(stand.seen().is_empty(), "no request left this computer for any of them");
}

#[test]
fn the_fifth_bucket_is_refused() {
    let dir = TempDir::new("cmd-five");
    let stand = StandIn::start(&ACCOUNT);
    let buckets = buckets(&dir);
    for _ in 0..4 {
        assert_eq!(added(&buckets, &fields(&stand, ACCOUNT.secret), 0, 5)["ok"], true);
    }
    assert_eq!(added(&buckets, &fields(&stand, ACCOUNT.secret), 0, 5), json!({ "ok": false, "step": "fields", "code": "full" }));
}

#[test]
fn remove_only_marks_leaving() {
    let dir = TempDir::new("cmd-remove");
    let stand = StandIn::start(&ACCOUNT);
    let (buckets, id) = kept(dir.path(), &stand, 5 * GB);
    stand.put_object("sylo/blob", b"kept there");
    assert_eq!(removed(&buckets, &id, 0), json!({ "ok": true }));
    assert!(buckets.places(0)[0].leaving);
    assert!(buckets.read(&id, 0).is_ok(), "its key is still kept, the runtime has files to move");
    assert_eq!(stand.names(), ["sylo/blob"], "and nothing was deleted");
    assert_eq!(removed(&buckets, &id, 0), json!({ "ok": true }), "twice is once");
    assert_eq!(removed(&buckets, "AAAAAAAAAAAAAAAAAAAAAA", 0), json!({ "ok": false, "code": "no_place" }));
    assert_eq!(removed(&buckets, "short", 0), json!({ "ok": false, "code": "no_place" }));
    let listing = listed(&buckets, 9 * GB, 0);
    assert_eq!(listing["free"], 9 * GB);
    assert_eq!(listing["places"][0], json!({ "id": id, "name": "Test bucket", "capacity": 5 * GB, "leaving": true }));
    assert!(keystore(dir.path()).load(&key_name(&id)).expect("loads").is_some());
}
