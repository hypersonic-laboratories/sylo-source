//! The core's copy of the Public Suffix List: the vendored text is the one `psl/source.txt` names, the rules compiled in are exactly that
//! text's, and the matcher reads them as the list's own algorithm does where the vectors don't reach. The shared hosts beside it
//! (`psl/shared_hosts.txt`, rule 181) are tied to the same commit, and none of them is a rule of it.

use alloc::string::String;
use alloc::vec::Vec;
use core::fmt::Write;

use crate::error::Code;
use crate::hash::sha256;
use crate::suffix::{registrable_domain, shared_hosts};

const SNAPSHOT: &[u8] = include_bytes!("psl/public_suffix_list.dat");
const SOURCE: &str = include_str!("psl/source.txt");
const RULES: &str = include_str!("psl/rules.txt");
const SHARED: &str = include_str!("psl/shared_hosts.txt");

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut out, byte| {
        write!(out, "{byte:02x}").unwrap();
        out
    })
}

/// RFC 3492's encoding of one label's code points, as an IDNA A-label writes it after `xn--`.
fn punycode(label: &str) -> Option<String> {
    const BASE: u32 = 36;
    const T_MIN: u32 = 1;
    const T_MAX: u32 = 26;
    // (BASE - T_MIN) * T_MAX / 2, and BASE - T_MIN + 1.
    const LIMIT: u32 = 455;
    const SPAN: u32 = 36;
    fn digit(value: u32) -> Option<char> {
        if value < 26 { char::from_u32(u32::from(b'a').checked_add(value)?) } else { char::from_u32(u32::from(b'0').checked_add(value.checked_sub(26)?)?) }
    }
    // RFC 3492 section 6.1, its damping 700 for the first code point written and 2 after.
    fn adapt(delta: u32, points: u32, damping: u32) -> Option<u32> {
        let mut delta = delta.checked_div(damping)?;
        delta = delta.checked_add(delta.checked_div(points)?)?;
        let mut shift = 0u32;
        while delta > LIMIT {
            delta = delta.checked_div(35)?;
            shift = shift.checked_add(BASE)?;
        }
        shift.checked_add(SPAN.checked_mul(delta)?.checked_div(delta.checked_add(38)?)?)
    }
    let points: Vec<u32> = label.chars().map(u32::from).collect();
    let mut out: String = label.chars().filter(char::is_ascii).collect();
    let basic = u32::try_from(out.len()).ok()?;
    if basic > 0 {
        out.push('-');
    }
    let (mut current, mut delta, mut bias, mut handled) = (128u32, 0u32, 72u32, basic);
    while usize::try_from(handled).ok()? < points.len() {
        let next = points.iter().copied().filter(|point| *point >= current).min()?;
        delta = delta.checked_add(next.checked_sub(current)?.checked_mul(handled.checked_add(1)?)?)?;
        current = next;
        for point in &points {
            if *point < current {
                delta = delta.checked_add(1)?;
            }
            if *point == current {
                let mut rest = delta;
                let mut place = BASE;
                loop {
                    let threshold = if place <= bias {
                        T_MIN
                    } else if place >= bias.checked_add(T_MAX)? {
                        T_MAX
                    } else {
                        place.checked_sub(bias)?
                    };
                    if rest < threshold {
                        break;
                    }
                    let span = BASE.checked_sub(threshold)?;
                    out.push(digit(threshold.checked_add(rest.checked_sub(threshold)?.checked_rem(span)?)?)?);
                    rest = rest.checked_sub(threshold)?.checked_div(span)?;
                    place = place.checked_add(BASE)?;
                }
                out.push(digit(rest)?);
                bias = adapt(delta, handled.checked_add(1)?, if handled == basic { 700 } else { 2 })?;
                delta = 0;
                handled = handled.checked_add(1)?;
            }
        }
        delta = delta.checked_add(1)?;
        current = current.checked_add(1)?;
    }
    Some(out)
}

#[test]
fn punycode_writes_rfc_3492s_examples() {
    assert_eq!(punycode("bücher").unwrap(), "bcher-kva");
    assert_eq!(punycode("münchen").unwrap(), "mnchen-3ya");
    // RFC 3492 section 7.1 (L), Chinese (simplified).
    assert_eq!(punycode("他们为什么不说中文").unwrap(), "ihqwcrb4cv8a8dqg056pqjye");
}

#[test]
fn the_snapshot_is_the_text_its_source_names() {
    let named = SOURCE.lines().find_map(|line| line.strip_prefix("sha256 ")).unwrap();
    assert_eq!(hex(&sha256(SNAPSHOT)), named);
    let commit = SOURCE.lines().find_map(|line| line.strip_prefix("commit ")).unwrap();
    let url = SOURCE.lines().find_map(|line| line.strip_prefix("url ")).unwrap();
    assert_eq!(url, alloc::format!("https://raw.githubusercontent.com/publicsuffix/list/{commit}/public_suffix_list.dat"));
}

#[test]
fn the_rules_compiled_in_are_the_snapshots() {
    let text = core::str::from_utf8(SNAPSHOT).unwrap();
    assert!(text.contains("===BEGIN ICANN DOMAINS===") && text.contains("===BEGIN PRIVATE DOMAINS==="));
    let mut made: Vec<String> = text
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .filter(|rule| !rule.starts_with("//"))
        .map(|rule| {
            let (bang, rest) = rule.strip_prefix('!').map_or(("", rule), |rest| ("!", rest));
            let labels: Vec<String> =
                rest.split('.').map(|label| if label.is_ascii() { String::from(label) } else { alloc::format!("xn--{}", punycode(label).unwrap()) }).collect();
            alloc::format!("{bang}{}", labels.join("."))
        })
        .collect();
    made.sort_unstable_by(|a, b| a.as_bytes().cmp(b.as_bytes()));
    made.dedup();
    let compiled: Vec<&str> = RULES.lines().filter(|line| !line.starts_with("//")).collect();
    assert!(compiled.len() > 9000);
    assert_eq!(compiled, made.iter().map(String::as_str).collect::<Vec<_>>());
    // The matcher looks a wildcard up only as a rule's leftmost label, and every rule is lowercase ASCII once in A-labels.
    for rule in &compiled {
        let labels = rule.trim_start_matches('!');
        let wildcards = labels.matches('*').count();
        assert!(wildcards == 0 || wildcards == 1 && labels.starts_with("*."), "{rule}");
        assert!(rule.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || b"-.*!".contains(&byte)), "{rule}");
    }
}

#[test]
fn wildcards_exceptions_and_a_labels() {
    // A wildcard with an exception (`*.ck`, `!www.ck`), a private rule under an ICANN one (`us.com`), and A-labels the list writes in Unicode.
    assert_eq!(registrable_domain("www.ck"), Ok("www.ck"));
    assert_eq!(registrable_domain("www.www.ck"), Ok("www.ck"));
    assert_eq!(registrable_domain("test.ck"), Err(Code::PublicSuffix));
    assert_eq!(registrable_domain("b.test.ck"), Ok("b.test.ck"));
    assert_eq!(registrable_domain("a.b.test.ck"), Ok("b.test.ck"));
    assert_eq!(registrable_domain("us.com"), Err(Code::PublicSuffix));
    assert_eq!(registrable_domain("example.us.com"), Ok("example.us.com"));
    assert_eq!(registrable_domain("www.example.us.com"), Ok("example.us.com"));
    assert_eq!(registrable_domain("xn--85x722f.xn--55qx5d.cn"), Ok("xn--85x722f.xn--55qx5d.cn"));
    assert_eq!(registrable_domain("xn--55qx5d.cn"), Err(Code::PublicSuffix));
    assert_eq!(registrable_domain("a.b.c.d.example.invalid"), Ok("example.invalid"));
}

#[test]
fn the_shared_hosts_name_the_pinned_lists_commit_and_their_version() {
    let commit = SOURCE.lines().find_map(|line| line.strip_prefix("commit ")).unwrap();
    let checked: Vec<&str> = SHARED.lines().filter_map(|line| line.strip_prefix("// checked-against ")).collect();
    // A refresh of the pin (refresh.py) moves this line with it, once each host below is checked against the new list.
    assert_eq!(checked, [commit]);
    let version: Vec<&str> = SHARED.lines().filter_map(|line| line.strip_prefix("// version ")).collect();
    assert_eq!(version, ["1"]);
    // The header is the file's first lines and nothing else is a comment.
    let after: Vec<&str> = SHARED.lines().skip_while(|line| line.starts_with("//")).collect();
    assert_eq!(after, shared_hosts().collect::<Vec<_>>());
}

#[test]
fn no_shared_host_is_a_rule_of_the_pinned_list() {
    let compiled: Vec<&str> = RULES.lines().filter(|line| !line.starts_with("//")).collect();
    let hosts: Vec<&str> = shared_hosts().collect();
    assert_eq!(hosts.len(), 17);
    for host in &hosts {
        for rule in [String::from(*host), alloc::format!("*.{host}"), alloc::format!("!{host}")] {
            assert!(compiled.binary_search_by(|each| each.as_bytes().cmp(rule.as_bytes())).is_err(), "{rule} is a rule of the pinned list");
        }
    }
}

#[test]
fn every_shared_host_is_a_lowercase_host_with_a_registrable_domain_in_order_once() {
    let hosts: Vec<&str> = shared_hosts().collect();
    for host in &hosts {
        assert!(registrable_domain(host).is_ok(), "{host} has no registrable domain");
        assert!(host.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-' || byte == b'.'), "{host}");
    }
    assert!(hosts.windows(2).all(|pair| pair[0].as_bytes() < pair[1].as_bytes()), "sorted by their bytes, each once");
}
