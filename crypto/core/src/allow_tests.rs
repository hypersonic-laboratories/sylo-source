//! Rule 181's login site beyond the vectors: on a host the core lists as shared by unrelated customers (`psl/shared_hosts.txt`), a login takes
//! in its own host and its `www.` twin alone, so another customer's host is `none` (change `login-site-shared-hosts`), and nothing writes it in.
//! Rule 182 writes another page of the site with the scope `origin`, and `near` is what the pod seals by (change `allow-origin-site-once`).

use alloc::vec::Vec;

use crate::allow::{Match, Near, Scope, login_site, near, takes_in, widened};
use crate::cbor::{Map, Value};
use crate::error::Code;
use crate::object::{self, ObjectType};

fn at(saved: &str, origin: &str) -> Match {
    takes_in(&[saved], origin)
}

#[test]
fn a_login_site_is_the_registrable_domain_except_under_a_shared_host() {
    assert_eq!(login_site("login.example.com"), Ok("example.com"));
    assert_eq!(login_site("www.example.co.uk"), Ok("example.co.uk"));
    assert_eq!(login_site("acme.zendesk.com"), Ok("acme.zendesk.com"));
    assert_eq!(login_site("www.acme.zendesk.com"), Ok("acme.zendesk.com"));
    assert_eq!(login_site("help.acme.zendesk.com"), Ok("help.acme.zendesk.com"));
    assert_eq!(login_site("zendesk.com"), Ok("zendesk.com"));
    assert_eq!(login_site("www.zendesk.com"), Ok("zendesk.com"));
    assert_eq!(login_site("acme.my.salesforce.com"), Ok("acme.my.salesforce.com"));
    assert_eq!(login_site("login.salesforce.com"), Ok("salesforce.com"));
    // Only one leading `www.`, and only that label: `www2.` and `wwwacme.` are hosts of their own.
    assert_eq!(login_site("www.www.acme.zendesk.com"), Ok("www.acme.zendesk.com"));
    assert_eq!(login_site("www2.acme.zendesk.com"), Ok("www2.acme.zendesk.com"));
    // A label boundary: a host that only ends with a shared host's text is not under it.
    assert_eq!(login_site("login.notzendesk.com"), Ok("notzendesk.com"));
    // A host with no registrable domain has no login site.
    assert_eq!(login_site("github.io"), Err(Code::PublicSuffix));
    assert_eq!(login_site("www.Zendesk.com"), Err(Code::InvalidObject));
}

#[test]
fn on_a_shared_host_a_login_takes_in_its_own_host_and_its_www_twin_alone() {
    let acme = "https://acme.zendesk.com";
    assert_eq!(at(acme, "https://other.zendesk.com"), Match::None);
    assert_eq!(at(acme, "https://acme.zendesk.com"), Match::Exact);
    assert_eq!(at(acme, "https://www.acme.zendesk.com"), Match::Site);
    assert_eq!(at("https://www.acme.zendesk.com", acme), Match::Site);
    assert_eq!(at(acme, "https://acme.zendesk.com:8443"), Match::Sibling);
    assert_eq!(at(acme, "https://acme-corp.zendesk.com"), Match::None);
    assert_eq!(at(acme, "https://zendesk.com"), Match::None);
    // The vendor's own apex takes in its `www.` twin and no customer's host.
    assert_eq!(at("https://zendesk.com", "https://acme.zendesk.com"), Match::None);
    assert_eq!(at("https://zendesk.com", "https://www.zendesk.com"), Match::Site);
    // A host below a customer's is another site, as another customer's is.
    assert_eq!(at("https://acme.atlassian.net", "https://a.acme.atlassian.net"), Match::None);
    assert_eq!(at("https://acme.my.salesforce.com", "https://other.my.salesforce.com"), Match::None);
    assert_eq!(at("https://acme.lightning.force.com", "https://other.lightning.force.com"), Match::None);
    assert_eq!(at("https://acme.slack.com", "https://app.slack.com"), Match::None);
    assert_eq!(at("https://slack.com", "https://app.slack.com"), Match::None);
}

#[test]
fn a_vendors_own_hosts_outside_its_shared_host_keep_the_registrable_domain() {
    assert_eq!(at("https://login.salesforce.com", "https://acme.my.salesforce.com"), Match::None);
    assert_eq!(at("https://acme.my.salesforce.com", "https://login.salesforce.com"), Match::None);
    assert_eq!(at("https://login.salesforce.com", "https://test.salesforce.com"), Match::Site);
    assert_eq!(at("https://login.notzendesk.com", "https://www.notzendesk.com"), Match::Site);
    // A login of several origins takes in what any of them does.
    assert_eq!(takes_in(&["https://acme.zendesk.com", "https://login.example.com"], "https://www.example.com"), Match::Site);
    assert_eq!(takes_in(&["https://acme.zendesk.com", "https://login.example.com"], "https://other.zendesk.com"), Match::None);
    // Hosts the list does not name read as before.
    assert_eq!(at("https://login.example.com", "https://example.com"), Match::Site);
    assert_eq!(at("https://alice.github.io", "https://bob.github.io"), Match::None);
}

fn item(origins: &[&str]) -> Map {
    let listed: Vec<Value> = origins.iter().map(|origin| Value::text(origin)).collect();
    Map::new().with("origins", Value::Array(listed)).unwrap().with("version", Value::Int(1)).unwrap()
}

#[test]
fn no_allowance_writes_another_customers_host_on_a_shared_host() {
    let acme = item(&["https://acme.zendesk.com"]);
    for scope in [Scope::Origin, Scope::Site] {
        assert_eq!(widened(&acme, "https://other.zendesk.com", scope, 1).err(), Some(Code::WrongOrigin));
        assert_eq!(widened(&acme, "https://other.zendesk.com:8443", scope, 1).err(), Some(Code::WrongOrigin));
        assert_eq!(widened(&acme, "https://zendesk.com", scope, 1).err(), Some(Code::WrongOrigin));
    }
    // Its own `www.` twin is written with the scope `origin` alone, and its own host on another port is still a sibling the person may allow.
    assert_eq!(widened(&acme, "https://www.acme.zendesk.com", Scope::Site, 1).err(), Some(Code::AlreadyAllowed));
    assert!(widened(&login_item(&["https://acme.zendesk.com"]), "https://www.acme.zendesk.com", Scope::Origin, 1_700_000_000_001).is_ok());
    assert_eq!(widened(&acme, "https://acme.zendesk.com:8443", Scope::Site, 1).err(), Some(Code::InvalidObject));
}

/// The origins of a widened item's encoding.
fn origins_of(encoded: &[u8]) -> Vec<alloc::string::String> {
    let decoded = object::decode(ObjectType::VaultItem, encoded).unwrap();
    decoded.map.get("origins").and_then(Value::as_array).unwrap().iter().filter_map(Value::as_text).map(alloc::string::String::from).collect()
}

fn login_item(origins: &[&str]) -> Map {
    let listed: Vec<Value> = origins.iter().map(|origin| Value::text(origin)).collect();
    Map::new()
        .with("v", Value::Int(1))
        .unwrap()
        .with("type", Value::text("vault-item"))
        .unwrap()
        .with("schema", Value::Int(1))
        .unwrap()
        .with("kind", Value::text("login"))
        .unwrap()
        .with("account", Value::Bytes([7u8; 32].to_vec()))
        .unwrap()
        .with("item", Value::text("AAECAwQFBgcICQoLDA0ODw"))
        .unwrap()
        .with("version", Value::Int(1))
        .unwrap()
        .with("at", Value::Int(1_700_000_000_000))
        .unwrap()
        .with("origins", Value::Array(listed))
        .unwrap()
        .with("password", Value::text("correct horse battery staple"))
        .unwrap()
}

#[test]
fn the_scope_origin_writes_another_page_of_the_site_in_and_the_scope_site_still_widens_nothing() {
    let one = login_item(&["https://login.example.com"]);
    // Another page of its site on its port, which it takes in already: written in byte for byte, in order, as the next version.
    let (encoded, version) = widened(&one, "https://accounts.example.com", Scope::Origin, 1_700_000_000_001).unwrap();
    assert_eq!(version, 2);
    assert_eq!(origins_of(&encoded), ["https://accounts.example.com", "https://login.example.com"]);
    // Its `www.` twin and the apex are pages of the site too.
    assert!(widened(&one, "https://www.login.example.com", Scope::Origin, 1_700_000_000_001).is_ok());
    assert!(widened(&one, "https://example.com", Scope::Origin, 1_700_000_000_001).is_ok());
    // The scope `site` widens nothing for one it takes in already, and is refused for another port.
    assert_eq!(widened(&one, "https://accounts.example.com", Scope::Site, 1).err(), Some(Code::AlreadyAllowed));
    assert_eq!(widened(&one, "https://accounts.example.com:8443", Scope::Site, 1).err(), Some(Code::InvalidObject));
    // Its own origin, and another registrable domain, as before.
    assert_eq!(widened(&one, "https://login.example.com", Scope::Origin, 1).err(), Some(Code::AlreadyAllowed));
    assert_eq!(widened(&one, "https://login.example.net", Scope::Origin, 1).err(), Some(Code::WrongOrigin));
    // A sibling is still written as before.
    let (encoded, _) = widened(&one, "https://accounts.example.com:8443", Scope::Origin, 1_700_000_000_001).unwrap();
    assert_eq!(origins_of(&encoded), ["https://accounts.example.com:8443", "https://login.example.com"]);
    // A seventeenth origin is refused by rule 48, whatever the match: the device still seals for the one request, and asks again next time.
    let names: Vec<alloc::string::String> = (0..16).map(|n| alloc::format!("https://a{n}.example.com")).collect();
    let mut sixteen: Vec<&str> = names.iter().map(alloc::string::String::as_str).collect();
    sixteen.sort_unstable_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
    let full = login_item(&sixteen);
    assert_eq!(widened(&full, "https://accounts.example.com", Scope::Origin, 1_700_000_000_001).err(), Some(Code::InvalidObject));
    assert_eq!(takes_in(&sixteen, "https://accounts.example.com"), Match::Site);
}

#[test]
fn near_is_exact_then_the_same_host_apart_from_one_leading_www_on_its_port_then_any_other_page_of_the_site() {
    let one = |saved: &str, origin: &str| near(&[saved], origin);
    assert_eq!(one("https://example.com", "https://example.com"), Some(Near::Exact));
    assert_eq!(one("https://www.example.com", "https://example.com"), Some(Near::Www));
    assert_eq!(one("https://example.com", "https://www.example.com"), Some(Near::Www));
    assert_eq!(one("https://www.login.example.com:8443", "https://login.example.com:8443"), Some(Near::Www));
    assert_eq!(one("https://www.acme.zendesk.com", "https://acme.zendesk.com"), Some(Near::Www));
    // One literal `www.` label, at the front, on the same port.
    assert_eq!(one("https://www2.example.com", "https://example.com"), Some(Near::Site));
    assert_eq!(one("https://www.www.example.com", "https://example.com"), Some(Near::Site));
    assert_eq!(one("https://www.www.example.com", "https://www.example.com"), Some(Near::Site));
    assert_eq!(one("https://login.example.com", "https://example.com"), Some(Near::Site));
    assert_eq!(one("https://www.example.com", "https://login.example.com"), Some(Near::Site));
    // A host that is no page of the site, or one of another port, has none: `near` reads what `takes_in` says, never more.
    assert_eq!(one("https://example.com", "https://wwwexample.com"), None);
    assert_eq!(one("https://www.example.com", "https://example.com:8443"), None);
    assert_eq!(one("https://acme.zendesk.com", "https://www.other.zendesk.com"), None);
    assert_eq!(one("https://example.com", "https://example.com."), None);
    // Of several origins, the nearest.
    assert_eq!(near(&["https://login.example.com", "https://www.example.com"], "https://example.com"), Some(Near::Www));
    assert_eq!(near(&["https://login.example.com", "https://example.com"], "https://example.com"), Some(Near::Exact));
}
