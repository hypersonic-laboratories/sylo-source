//! Host requests (backend API spec, rules 157 to 159; home spec, rule 34): the routes the runtime may ask the backend for through the keeper,
//! what the keeper refuses before it signs, and the request it sends, signed with the home device's background key.
//!
//! The keeper is the only signer of a home's requests, so it is also where they are held to the backend's list: a route rule 159 doesn't
//! list for a host, a target that isn't one by rule 2, another account, a time more than 30 seconds from the keeper's clock, and any header
//! that would carry an intent, an activation or a credential are refused `not_allowed` before anything is signed. So is a request that names one
//! of the headers it passes on twice, so no copy is checked here while another is sent.

use super::super::operations::Call;

/// A route a host request makes (rule 159): its method, its path's segments (`{}` for a parameter), the query names it takes and its body's
/// limit (rule 2's tables, `@sylo/protocol/api/routes`, whose test holds this list to the routes that name `host` among their callers).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Route {
    pub name: &'static str,
    pub method: &'static str,
    pub path: &'static [&'static str],
    pub query: &'static [&'static str],
    pub body: usize,
}

/// Every route a host request may make, and no other.
pub const ROUTES: [Route; 17] = [
    Route { name: "get_bundle", method: "GET", path: &["v1", "bundle"], query: &["from", "limit"], body: 0 },
    Route { name: "post_changeset", method: "POST", path: &["v1", "changesets"], query: &[], body: 6_291_456 },
    Route { name: "get_record", method: "GET", path: &["v1", "records", "{}", "{}", "{}"], query: &[], body: 0 },
    Route { name: "list_records", method: "GET", path: &["v1", "records", "{}", "{}"], query: &["after", "limit"], body: 0 },
    Route { name: "get_changes", method: "GET", path: &["v1", "changes"], query: &["after", "limit"], body: 0 },
    Route { name: "get_usage", method: "GET", path: &["v1", "usage"], query: &[], body: 0 },
    Route { name: "get_plan", method: "GET", path: &["v1", "plan"], query: &[], body: 0 },
    Route { name: "put_blob", method: "PUT", path: &["v1", "blobs", "{}"], query: &[], body: 67_108_864 },
    Route { name: "get_blob", method: "GET", path: &["v1", "blobs", "{}"], query: &[], body: 0 },
    Route { name: "delete_blob", method: "DELETE", path: &["v1", "blobs", "{}"], query: &["idem"], body: 0 },
    Route { name: "list_packages", method: "GET", path: &["v1", "packages"], query: &["after", "limit"], body: 0 },
    Route { name: "list_kinds", method: "GET", path: &["v1", "kinds"], query: &[], body: 0 },
    Route { name: "list_blobs", method: "GET", path: &["v1", "blobs"], query: &["after", "limit"], body: 0 },
    Route { name: "post_unlock_log", method: "POST", path: &["v1", "unlock-log"], query: &[], body: 131_072 },
    Route { name: "post_cancel", method: "POST", path: &["v1", "cancels"], query: &[], body: 4096 },
    Route { name: "delete_deposit", method: "DELETE", path: &["v1", "deposits", "{}"], query: &[], body: 0 },
    Route { name: "post_notify", method: "POST", path: &["v1", "notify"], query: &[], body: 4096 },
];

/// The routes a host request makes under a move statement, before the head naming this Mac is stored (backend API spec, rule 160).
pub const MOVE_ROUTES: [&str; 9] =
    ["get_bundle", "list_packages", "list_records", "get_record", "get_changes", "list_kinds", "list_blobs", "get_blob", "post_unlock_log"];

/// The largest body any host route takes: a blob.
pub const MAX_BODY: usize = 67_108_864;

/// The headers of a host request (backend API spec, rule 157), lowercase.
pub mod headers {
    pub const ACCOUNT: &str = "sylo-account";
    pub const TIME: &str = "sylo-time";
    pub const NONCE: &str = "sylo-nonce";
    pub const PROOF: &str = "sylo-host-proof";
    pub const MOVE: &str = "sylo-move";
}

/// Headers the runtime may not send through the keeper: an intent, an activation, a receipt or a credential (home spec, rule 34).
const REFUSED: [&str; 6] = ["sylo-intent", "sylo-activation", "sylo-activation-request", "sylo-receipt", "authorization", "sylo-signature"];
/// The headers passed on as the runtime sent them; the keeper adds its proof alone.
const PASSED: [&str; 5] = [headers::ACCOUNT, headers::TIME, headers::NONCE, headers::MOVE, "content-type"];
/// The answer's headers passed back.
pub const ANSWERED: [&str; 3] = ["sylo-api-version", "sylo-reads-used", "content-type"];
/// How far the runtime's time may be from the keeper's clock (rule 34).
pub const WINDOW_MS: u64 = 30_000;

/// Whether `text` is a target by the backend API's rule 2: segments of plain characters, an optional query of lowercase names and plain
/// values, nothing else.
pub fn is_target(text: &str) -> bool {
    let plain = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b':'));
    let (path, query) = match text.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (text, None),
    };
    let path_ok = path.strip_prefix('/').is_some_and(|rest| rest.split('/').all(plain));
    let query_ok = query.is_none_or(|query| {
        query.split('&').all(|member| {
            member.split_once('=').is_some_and(|(name, value)| !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_lowercase()) && plain(value))
        })
    });
    path_ok && query_ok
}

/// The host route `method` and `target` name, the query's names each one the route lists and at most once (rule 3).
pub fn route(method: &str, target: &str) -> Option<&'static Route> {
    if !is_target(target) {
        return None;
    }
    let (path, query) = target.split_once('?').map_or((target, None), |(path, query)| (path, Some(query)));
    let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    let found = ROUTES.iter().find(|route| {
        route.method == method && route.path.len() == segments.len() && route.path.iter().zip(&segments).all(|(want, got)| *want == "{}" || want == got)
    })?;
    let names: Vec<&str> = query.map(|query| query.split('&').filter_map(|member| member.split_once('=').map(|(name, _)| name)).collect()).unwrap_or_default();
    let unique = names.iter().enumerate().all(|(index, name)| !names[..index].contains(name));
    (unique && names.iter().all(|name| found.query.contains(name))).then_some(found)
}

/// A request the runtime asked to be sent, checked: its route, the headers to pass on and its time and nonce.
#[derive(Debug, PartialEq, Eq)]
pub struct Checked {
    pub route: &'static Route,
    pub target: String,
    pub passed: Vec<(String, String)>,
    pub at: u64,
    pub nonce: Vec<u8>,
}

/// Rule 34's refusals of a `/backend` request from the runtime for `account` (base64url), at the keeper's clock `now`. `None` is
/// `not_allowed`.
pub fn check(call: &Call<'_>, account: &str, now: u64) -> Option<Checked> {
    let target = call.target.strip_prefix("/backend")?;
    let route = route(call.method, target)?;
    let header = |name: &str| call.headers.iter().find(|(found, _)| found == name).map(|(_, value)| value.as_str());
    if call.headers.iter().any(|(name, _)| REFUSED.contains(&name.as_str())) {
        return None;
    }
    // Each header passed on at most once: the copy checked here is the one sent.
    if PASSED.iter().any(|name| call.headers.iter().filter(|(found, _)| found == name).count() > 1) {
        return None;
    }
    if header(headers::ACCOUNT)? != account || call.body.len() > route.body {
        return None;
    }
    let time = header(headers::TIME)?;
    let at: u64 = time.parse().ok().filter(|_| !time.is_empty() && time.bytes().all(|byte| byte.is_ascii_digit()) && !time.starts_with('0'))?;
    if at.abs_diff(now) > WINDOW_MS {
        return None;
    }
    let nonce = crate::hands::b64u::decode(header(headers::NONCE)?).ok().filter(|nonce| nonce.len() == 16)?;
    let passed = call.headers.iter().filter(|(name, _)| PASSED.contains(&name.as_str())).cloned().collect();
    Some(Checked { route, target: String::from(target), passed, at, nonce })
}

#[cfg(test)]
mod tests {
    use super::{ROUTES, check, is_target, route};
    use crate::home::operations::Call;

    const ACCOUNT: &str = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
    const NONCE: &str = "AAAAAAAAAAAAAAAAAAAAAA";

    fn headers(extra: &[(&str, &str)]) -> Vec<(String, String)> {
        let mut all = vec![
            (String::from("sylo-account"), String::from(ACCOUNT)),
            (String::from("sylo-time"), String::from("1790000000000")),
            (String::from("sylo-nonce"), String::from(NONCE)),
        ];
        all.extend(extra.iter().map(|(name, value)| (String::from(*name), String::from(*value))));
        all
    }

    fn call<'a>(method: &'a str, target: &'a str, headers: &'a [(String, String)], body: &'a [u8]) -> Call<'a> {
        Call { method, target, headers, body }
    }

    #[test]
    fn the_host_routes_are_the_backends_list_and_no_other() {
        assert_eq!(route("GET", "/v1/bundle?from=3").map(|found| found.name), Some("get_bundle"));
        assert_eq!(route("GET", "/v1/records/core/note/abc").map(|found| found.name), Some("get_record"));
        assert_eq!(route("GET", "/v1/records/core/note?after=x").map(|found| found.name), Some("list_records"));
        assert_eq!(route("DELETE", "/v1/blobs/pkg-a-1?idem=k").map(|found| found.name), Some("delete_blob"));
        assert_eq!(route("POST", "/v1/unlock-log").map(|found| found.name), Some("post_unlock_log"));
        assert_eq!(route("GET", "/v1/plan").map(|found| found.name), Some("get_plan"));
        for (method, target) in [
            ("POST", "/v1/intents"),
            ("POST", "/v1/deposits"),
            ("GET", "/v1/deposits/abc"),
            ("POST", "/v1/bundle"),
            ("GET", "/v1/unlock-log"),
            ("POST", "/v1/blobs/x/rewrap"),
            ("GET", "/v1/bundle?from=1&from=2"),
            ("GET", "/v1/bundle?after=1"),
            ("GET", "/v1/usage/"),
            ("PUT", "/v1/blobs"),
            ("GET", "/v1/kinds?after=x"),
        ] {
            assert_eq!(route(method, target), None, "{method} {target}");
        }
        assert_eq!(ROUTES.len(), 17);
        assert_eq!(route("GET", "/v1/kinds").map(|found| found.name), Some("list_kinds"));
        assert_eq!(route("GET", "/v1/blobs?after=b1").map(|found| found.name), Some("list_blobs"));
    }

    #[test]
    fn a_target_is_rule_2s_or_nothing() {
        assert!(is_target("/v1/bundle?from=0&limit=10"));
        for target in [
            "",
            "/",
            "v1/bundle",
            "/v1//bundle",
            "/v1/./bundle",
            "/v1/../x",
            "/v1/b%20",
            "/v1/bundle?",
            "/v1/bundle?From=1",
            "/v1/bundle?from=",
            "/v1/bundle#x",
        ] {
            assert!(!is_target(target), "{target}");
        }
    }

    #[test]
    fn the_keeper_refuses_what_rule_34_refuses_before_it_signs() {
        let now = 1_790_000_000_000;
        let plain = headers(&[("content-type", "application/json"), ("x-other", "dropped")]);
        let checked = check(&call("POST", "/backend/v1/unlock-log", &plain, b"{}"), ACCOUNT, now).expect("allowed");
        assert_eq!(checked.route.name, "post_unlock_log");
        assert_eq!(checked.nonce, vec![0; 16]);
        assert!(checked.passed.iter().all(|(name, _)| name != "x-other"), "only the request's own headers are passed on");
        assert!(check(&call("POST", "/backend/v1/unlock-log", &plain, b"{}"), ACCOUNT, now + 30_000).is_some(), "30 seconds is within");
        for header in ["sylo-intent", "sylo-activation", "sylo-activation-request", "sylo-receipt", "authorization", "sylo-signature"] {
            let carrying = headers(&[(header, "x")]);
            assert!(check(&call("POST", "/backend/v1/unlock-log", &carrying, b"{}"), ACCOUNT, now).is_none(), "{header}");
        }
        assert!(check(&call("POST", "/backend/v1/unlock-log", &plain, b"{}"), ACCOUNT, now + 30_001).is_none(), "a stale time");
        assert!(check(&call("POST", "/backend/v1/unlock-log", &plain, b"{}"), ACCOUNT, now - 30_001).is_none(), "a time ahead");
        assert!(check(&call("POST", "/backend/v1/intents", &plain, b"{}"), ACCOUNT, now).is_none(), "a route no host makes");
        assert!(check(&call("GET", "/backend/v1/bundle?x=..", &plain, b""), ACCOUNT, now).is_none(), "a target that isn't one");
        let other = headers(&[])
            .into_iter()
            .map(|(name, value)| if name == "sylo-account" { (name, String::from("other")) } else { (name, value) })
            .collect::<Vec<_>>();
        assert!(check(&call("GET", "/backend/v1/bundle", &other, b""), ACCOUNT, now).is_none(), "another account");
        assert!(check(&call("POST", "/backend/v1/notify", &plain, &[0; 4097]), ACCOUNT, now).is_none(), "past the route's body");
        for (name, value) in
            [("sylo-account", ACCOUNT), ("sylo-time", "1790000000000"), ("sylo-nonce", NONCE), ("sylo-move", "AAAA"), ("content-type", "text/plain")]
        {
            let mut twice = headers(&[(name, value)]);
            if name == "sylo-move" || name == "content-type" {
                twice.push((String::from(name), String::from(value)));
            }
            assert!(check(&call("POST", "/backend/v1/unlock-log", &twice, b"{}"), ACCOUNT, now).is_none(), "{name} twice");
        }
    }
}
