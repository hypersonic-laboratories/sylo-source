//! The secrets a file's words may hold, found precisely. Rule 13's detectors err towards masking (a number that only looks like a code is masked too),
//! which is right for a line the model might read and wrong for deciding what to do with a person's own file: they fire on a zip code, a document's
//! link, a commit hash and a snake_case name, and a file refused for those is a file the person cannot open. These detectors fire only on what is
//! very rarely anything else: a private key, a token with the prefix, the length and the character set its service gives it, a JWT, an AWS key pair,
//! a long string that is random and is written after a word that says what it is (`password`, `api_key`), and a card number that is written as one.
//! There is no one-time code here: a code is something a notification says, and a document does not.
//!
//! A hit is a range of the text. A document is masked by putting `[secret]` over each (`mask`), and a PDF is held back when it has any (`any`).

/// What stands where a secret was.
pub const SECRET: &str = "[secret]";
const CARD: &str = "[card number]";

/// A secret in a text: where it is, and what stands in its place.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hit {
    pub start: usize,
    pub end: usize,
    pub label: &'static str,
}

/// The secrets in `text`, in order and never overlapping: finds that overlap are one find, from the first's start to the last's end, so that the end of a
/// secret that one detector cut short (a labelled value that stops at its longest) is not left standing because another found the rest.
pub fn find(text: &str) -> Vec<Hit> {
    if super::as_written() {
        return Vec::new();
    }
    let bytes = text.as_bytes();
    let mut hits = Vec::new();
    private_keys(text, &mut hits);
    tokens(bytes, &mut hits);
    aws_pairs(bytes, &mut hits);
    labelled(text, &mut hits);
    cards(bytes, &mut hits);
    hits.sort_unstable_by_key(|hit| (hit.start, std::cmp::Reverse(hit.end)));
    let mut kept: Vec<Hit> = Vec::with_capacity(hits.len());
    for hit in hits {
        match kept.last_mut() {
            Some(last) if hit.start < last.end => last.end = last.end.max(hit.end),
            _ => kept.push(hit),
        }
    }
    // A find lies on whole characters, whatever the detector that cut it counted in.
    for hit in &mut kept {
        while !text.is_char_boundary(hit.start) {
            hit.start -= 1;
        }
        while !text.is_char_boundary(hit.end) {
            hit.end += 1;
        }
    }
    kept.dedup_by(|next, last| {
        let joined = next.start < last.end;
        if joined {
            last.end = last.end.max(next.end);
        }
        joined
    });
    kept
}

/// Whether `text` holds a secret.
pub fn any(text: &str) -> bool {
    !find(text).is_empty()
}

/// `text` with each secret in it replaced by its label.
pub fn mask(text: &str) -> String {
    let hits = find(text);
    mask_hits(text, &hits)
}

/// `text` with the given `hits` (from [`find`], for that same text) replaced.
pub fn mask_hits(text: &str, hits: &[Hit]) -> String {
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    for hit in hits {
        out.push_str(&text[at..hit.start]);
        out.push_str(hit.label);
        at = hit.end;
    }
    out.push_str(&text[at..]);
    out
}

fn secret(start: usize, end: usize) -> Hit {
    Hit { start, end, label: SECRET }
}

// A PEM block of a private key, from its BEGIN line to its END line; one with no END runs to the end of the text.
fn private_keys(text: &str, hits: &mut Vec<Hit>) {
    let mut from = 0;
    while let Some(begin) = text[from..].find("-----BEGIN ").map(|found| from + found) {
        let label_end = text[begin + 11..].find("-----").map_or(text.len(), |found| begin + 11 + found);
        if !text[begin..label_end].contains("PRIVATE KEY") {
            from = begin + 11;
            continue;
        }
        let end = text[label_end..]
            .find("-----END ")
            .and_then(|found| text[label_end + found + 9..].find("-----").map(|close| label_end + found + 9 + close + 5))
            .unwrap_or(text.len());
        hits.push(secret(begin, end));
        from = end.max(begin + 11);
    }
}

const fn word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
}

fn is_random(text: &[u8]) -> bool {
    text.iter().any(u8::is_ascii_lowercase) && text.iter().any(u8::is_ascii_uppercase) && text.iter().any(u8::is_ascii_digit)
}

fn all(text: &[u8], of: impl Fn(u8) -> bool) -> bool {
    text.iter().all(|&byte| of(byte))
}

// What a service's token is, by its prefix: what must follow it (a length, and the characters it is made of).
enum Rest {
    /// Exactly this many characters of the set.
    Exactly(usize, fn(u8) -> bool),
    /// At least this many characters of the set, and a mix of lower and upper case and digits, as a random string is.
    AtLeastRandom(usize, fn(u8) -> bool),
    /// At least this many characters of the set.
    AtLeast(usize, fn(u8) -> bool),
}

const fn alnum(byte: u8) -> bool {
    byte.is_ascii_alphanumeric()
}

const fn url_safe(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-')
}

const fn hex(byte: u8) -> bool {
    byte.is_ascii_hexdigit()
}

const fn slack(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'-'
}

const PREFIXED: &[(&str, Rest)] = &[
    ("ghp_", Rest::Exactly(36, alnum)),
    ("gho_", Rest::Exactly(36, alnum)),
    ("ghu_", Rest::Exactly(36, alnum)),
    ("ghs_", Rest::Exactly(36, alnum)),
    ("ghr_", Rest::Exactly(36, alnum)),
    ("github_pat_", Rest::Exactly(82, url_safe)),
    ("glpat-", Rest::AtLeast(20, url_safe)),
    ("sk-ant-", Rest::AtLeast(40, url_safe)),
    ("sk-proj-", Rest::AtLeast(40, url_safe)),
    ("sk-svcacct-", Rest::AtLeast(40, url_safe)),
    ("sk-or-v1-", Rest::AtLeast(40, url_safe)),
    ("sk-", Rest::AtLeastRandom(32, url_safe)),
    ("sk_live_", Rest::AtLeast(24, alnum)),
    ("sk_test_", Rest::AtLeast(24, alnum)),
    ("rk_live_", Rest::AtLeast(24, alnum)),
    ("rk_test_", Rest::AtLeast(24, alnum)),
    ("xoxa-", Rest::AtLeast(20, slack)),
    ("xoxb-", Rest::AtLeast(20, slack)),
    ("xoxp-", Rest::AtLeast(20, slack)),
    ("xoxr-", Rest::AtLeast(20, slack)),
    ("xoxs-", Rest::AtLeast(20, slack)),
    ("xapp-", Rest::AtLeast(20, slack)),
    ("AIza", Rest::Exactly(35, url_safe)),
    ("npm_", Rest::Exactly(36, alnum)),
    ("pypi-AgEIcHlwaS5vcmc", Rest::AtLeast(50, url_safe)),
    ("shpat_", Rest::Exactly(32, hex)),
    ("shpca_", Rest::Exactly(32, hex)),
    ("shppa_", Rest::Exactly(32, hex)),
    ("hf_", Rest::Exactly(34, alnum)),
];

// A token is a run of letters, digits, `_` and `-`, or runs joined by single dots (as a JWT is), starting where no such character stands before it.
fn tokens(bytes: &[u8], hits: &mut Vec<Hit>) {
    let mut at = 0;
    while at < bytes.len() {
        if !word_byte(bytes[at]) {
            at += 1;
            continue;
        }
        let start = at;
        let mut runs: Vec<(usize, usize)> = Vec::new();
        loop {
            let from = at;
            while at < bytes.len() && word_byte(bytes[at]) {
                at += 1;
            }
            runs.push((from, at));
            if runs.len() < 4 && at + 1 < bytes.len() && bytes[at] == b'.' && word_byte(bytes[at + 1]) {
                at += 1;
            } else {
                break;
            }
        }
        // A fourth run is not part of any token here; the rest of the dotted text is read afresh, which only ever makes fewer words one token.
        let first = &bytes[runs[0].0..runs[0].1];
        match runs.as_slice() {
            // A JWT: a header and a payload that are base64url JSON (`eyJ`), and a signature.
            [a, b, c] if first.starts_with(b"eyJ") && bytes[b.0..b.1].starts_with(b"eyJ") && a.1 - a.0 >= 10 && b.1 - b.0 >= 10 && c.1 - c.0 >= 8 => {
                hits.push(secret(start, at));
            }
            [_, ..] if first == b"ya29" && runs.len() >= 2 && at - start >= 40 => hits.push(secret(start, at)),
            // SendGrid: `SG.`, 22 characters, a dot, 43.
            [a, b, c] if &bytes[a.0..a.1] == b"SG" && b.1 - b.0 == 22 && c.1 - c.0 == 43 => hits.push(secret(start, at)),
            _ => {
                let (from, to) = runs[0];
                let run = &bytes[from..to];
                if (runs.len() == 1 || run.len() > 12) && prefixed(run) {
                    hits.push(secret(from, to));
                }
            }
        }
    }
}

fn prefixed(run: &[u8]) -> bool {
    PREFIXED.iter().any(|(prefix, rest)| {
        let Some(rest_of) = run.strip_prefix(prefix.as_bytes()) else { return false };
        match rest {
            Rest::Exactly(length, set) => rest_of.len() == *length && all(rest_of, set),
            Rest::AtLeast(length, set) => rest_of.len() >= *length && all(rest_of, set),
            Rest::AtLeastRandom(length, set) => rest_of.len() >= *length && all(rest_of, set) && is_random(rest_of),
        }
    })
}

// An AWS access key id (`AKIA` or `ASIA` and 16 capitals and digits) next to a 40-character secret key: the pair is what gets into an account. The id
// alone is only a name.
fn aws_pairs(bytes: &[u8], hits: &mut Vec<Hit>) {
    const REACH: usize = 200;
    let mut ids = Vec::new();
    for prefix in [&b"AKIA"[..], b"ASIA"] {
        let mut from = 0;
        while let Some(found) = bytes[from..].windows(4).position(|window| window == prefix).map(|found| from + found) {
            from = found + 4;
            let end = found + 20;
            let boundary = found == 0 || !word_byte(bytes[found - 1]);
            if boundary
                && bytes.get(found..end).is_some_and(|id| all(id, |byte| byte.is_ascii_uppercase() || byte.is_ascii_digit()))
                && !bytes.get(end).is_some_and(|&byte| word_byte(byte))
            {
                ids.push((found, end));
            }
        }
    }
    if ids.is_empty() {
        return;
    }
    let base64 = |byte: u8| byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'+');
    for &(id_start, id_end) in &ids {
        let (from, to) = (id_start.saturating_sub(REACH), (id_end + REACH).min(bytes.len()));
        let mut at = from;
        while at < to {
            if !base64(bytes[at]) {
                at += 1;
                continue;
            }
            let start = at;
            while at < to && base64(bytes[at]) {
                at += 1;
            }
            let whole_before = start == 0 || !base64(bytes[start - 1]);
            if at - start == 40
                && whole_before
                && !bytes.get(at).is_some_and(|&byte| base64(byte))
                && is_random(&bytes[start..at])
                && (start >= id_end || at <= id_start)
            {
                hits.push(secret(id_start, id_end));
                hits.push(secret(start, at));
            }
        }
    }
}

// The words a value is written after, to be read as a secret: `password: Xk3...`, `"api_key": "..."`, `Bearer ...`.
const LABELS: [&str; 11] = ["password", "passwd", "secret", "token", "api_key", "api-key", "apikey", "api key", "bearer", "private_key", "access_key"];
/// A value shorter than this is not a long random string; passwords that short are the person's to keep.
const LONG: usize = 20;
const LONGEST: usize = 512;

fn labelled(text: &str, hits: &mut Vec<Hit>) {
    let lower = text.to_ascii_lowercase();
    let bytes = text.as_bytes();
    let stops = |byte: u8| matches!(byte, b' ' | b'\t' | b'\n' | b'\r' | b'"' | b'\'' | b'`' | b'<' | b'>' | b',' | b';');
    for label in LABELS {
        // Where the last find of this label ends: a label inside a value already taken is not read again, so that a long run of them costs no more than
        // the run.
        let mut covered = 0;
        for (found, _) in lower.match_indices(label) {
            if found < covered {
                continue;
            }
            let mut at = found + label.len();
            // `password_hash`, `secret_access_key`, `tokens`: the rest of the word.
            while at < bytes.len() && at < found + label.len() + 20 && (word_byte(bytes[at])) {
                at += 1;
            }
            // A quote that closes the name, then the mark (`:`, `=` or `=>`); or, in a table, a line end and the value on the next line; or, for
            // `Bearer`, a space.
            if matches!(bytes.get(at), Some(b'"' | b'\'')) {
                at += 1;
            }
            let before_marks = at;
            while matches!(bytes.get(at), Some(b' ' | b'\t')) {
                at += 1;
            }
            let spaced = at > before_marks;
            let separated = if matches!(bytes.get(at), Some(b':' | b'=')) {
                at += 1;
                if bytes.get(at) == Some(&b'>') {
                    at += 1;
                }
                true
            } else if matches!(bytes.get(at), Some(b'\n' | b'\r')) {
                let mut lines = 0;
                while lines < 2 && matches!(bytes.get(at), Some(b'\n' | b'\r')) {
                    at += if bytes[at..].starts_with(b"\r\n") { 2 } else { 1 };
                    lines += 1;
                }
                true
            } else {
                label == "bearer" && spaced
            };
            if !separated {
                continue;
            }
            while matches!(bytes.get(at), Some(b' ' | b'\t')) {
                at += 1;
            }
            if matches!(bytes.get(at), Some(b'"' | b'\'' | b'`')) {
                at += 1;
            }
            let start = at;
            while at < bytes.len() && at - start < LONGEST && !stops(bytes[at]) {
                at += 1;
            }
            // Written round by a closing tag, bracket or full stop.
            let mut end = at;
            while end > start && matches!(bytes[end - 1], b'.' | b')' | b']' | b'}') {
                end -= 1;
            }
            let value = &bytes[start..end];
            if value.len() < LONG || value.starts_with(b"http") || value.windows(3).any(|window| window == b"://") {
                continue;
            }
            // A random string: mixed case and digits, or a long run of hex (a key written the way a hash is).
            let random = is_random(value) || (value.len() >= 32 && all(value, |byte| byte.is_ascii_hexdigit()));
            if random && value.iter().filter(|&&byte| byte == b'/').count() < 2 {
                // A value is judged by its first `LONGEST` characters, and taken whole: what a long one holds past them is no less of the secret.
                if at - start >= LONGEST {
                    while at < bytes.len() && !stops(bytes[at]) {
                        at += 1;
                    }
                    end = at;
                    while end > start && matches!(bytes[end - 1], b'.' | b')' | b']' | b'}') {
                        end -= 1;
                    }
                }
                covered = end;
                hits.push(secret(start, end));
            }
        }
    }
}

// Card numbers as they are written: digits in groups of 3 to 6 joined by single spaces or hyphens, 13 to 19 in all, that pass the Luhn check and begin as
// a card's do; or 13 to 19 together straight after the word `card`.
fn cards(bytes: &[u8], hits: &mut Vec<Hit>) {
    let mut at = 0;
    while at < bytes.len() {
        if !bytes[at].is_ascii_digit() || (at > 0 && (bytes[at - 1].is_ascii_alphanumeric() || bytes[at - 1] == b'.' || bytes[at - 1] == b'_')) {
            at += 1;
            continue;
        }
        let mut groups: Vec<(usize, usize)> = Vec::new();
        let mut cursor = at;
        loop {
            let from = cursor;
            while cursor < bytes.len() && bytes[cursor].is_ascii_digit() {
                cursor += 1;
            }
            groups.push((from, cursor));
            if groups.len() < 8 && matches!(bytes.get(cursor), Some(b' ' | b'-')) && bytes.get(cursor + 1).is_some_and(u8::is_ascii_digit) {
                cursor += 1;
            } else {
                break;
            }
        }
        let after_ok = !bytes
            .get(cursor)
            .is_some_and(|&byte| byte.is_ascii_alphanumeric() || byte == b'_' || (byte == b'.' && bytes.get(cursor + 1).is_some_and(u8::is_ascii_digit)));
        let digits = |range: &[(usize, usize)]| -> Vec<u8> { range.iter().flat_map(|&(from, to)| bytes[from..to].iter().copied()).collect() };
        let mut found = None;
        if after_ok {
            // Whole groups, from the first: written in groups.
            let shaped = |range: &[(usize, usize)]| range.len() >= 2 && range.iter().all(|&(from, to)| (3..=6).contains(&(to - from)));
            for first in 0..groups.len() {
                for last in (first + 1..groups.len()).rev() {
                    let range = &groups[first..=last];
                    let number = digits(range);
                    if shaped(range) && (13..=19).contains(&number.len()) && luhn(&number) && issuer(&number) {
                        found = Some((range[0].0, range[range.len() - 1].1));
                        break;
                    }
                }
                if found.is_some() {
                    break;
                }
            }
            if found.is_none() && groups.len() == 1 {
                let number = digits(&groups);
                let before = &bytes[at.saturating_sub(24)..at];
                let labelled = before.windows(4).any(|window| window.eq_ignore_ascii_case(b"card"));
                if labelled && (13..=19).contains(&number.len()) && luhn(&number) {
                    found = Some(groups[0]);
                }
            }
        }
        match found {
            Some((from, to)) => {
                hits.push(Hit { start: from, end: to, label: CARD });
                at = to;
            }
            None => at = cursor.max(at + 1),
        }
    }
}

fn luhn(digits: &[u8]) -> bool {
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(index, &digit)| {
            let value = u32::from(digit - b'0');
            if index % 2 == 1 {
                let doubled = value * 2;
                if doubled > 9 { doubled - 9 } else { doubled }
            } else {
                value
            }
        })
        .sum();
    sum.is_multiple_of(10)
}

// Whether a number begins as a card's does: Visa 4, Mastercard 51 to 55 and 2221 to 2720, American Express 34 and 37, Discover 6011 and 65, JCB 35, Diners
// 36, 38 and 300 to 305.
fn issuer(digits: &[u8]) -> bool {
    let number = |len: usize| digits.get(..len).map_or(0, |head| head.iter().fold(0u32, |sum, &digit| sum * 10 + u32::from(digit - b'0')));
    matches!(digits[0], b'4')
        || (51..=55).contains(&number(2))
        || (2221..=2720).contains(&number(4))
        || matches!(number(2), 34 | 37 | 35 | 36 | 38 | 65)
        || number(4) == 6011
        || (300..=305).contains(&number(3))
}

#[cfg(test)]
mod tests {
    use super::{any, find, mask};

    // Made up at run time so that no scanner of the repository takes them for what they imitate.
    fn token(prefix: &str, rest: &str) -> String {
        format!("{prefix}{rest}")
    }

    const RANDOM: &str = "aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bD2fG4";

    #[test]
    fn what_a_service_makes_of_its_tokens_is_found_and_nothing_near_it_is() {
        for secret in [
            token("ghp_", &format!("{RANDOM}xYz")),
            token("sk_live_", "aB3dE5gH7jK9mN1pQ3sT5vW7"),
            token("AIza", &format!("{RANDOM}xY")),
            token("xoxb-", "123456789012-123456789012-aB3dE5gH7j"),
            token("npm_", &format!("{RANDOM}xYz")),
        ] {
            assert!(any(&format!("here is {secret}, ok")), "{secret}");
        }
        // The same prefixes, shorter or longer than the service makes them, or the words that happen to begin so.
        for clean in [
            "ghp_short",
            "sk-the-quick-brown-fox-jumps-over-the-lazy-dog-again",
            "sk_live_abc",
            "hf_dataset_name_with_words",
            "AKIAIOSFODNN7EXAMPLE alone is a name",
            "npm_install_the_things_for_the_build_please_ok",
        ] {
            assert!(!any(clean), "{clean}");
        }
    }

    #[test]
    fn a_jwt_an_aws_pair_and_a_key_are_found() {
        // Made up at run time, so that no scanner of the repository takes it for a real one.
        let jwt = ["eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "dBjftJeZ4CVPmB92K27uhbUJU1p1r"].join(".");
        assert_eq!(mask(&format!("Authorization {jwt} end")), "Authorization [secret] end");
        assert!(!any("eyJhbGciOiJIUzI1NiJ9 and eyJ.x.y"), "two parts are no JWT");
        let pair = "AKIAIOSFODNN7EXAMPLE and wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
        assert_eq!(mask(pair), "[secret] and [secret]");
        assert!(!any("AKIAIOSFODNN7EXAMPLE and the other part is missing"));
        let pem = ["-----BEGIN PRIV", "ATE KEY-----\nMIIEvQIBADANBgkq\n-----END PRIV", "ATE KEY-----"].concat();
        assert_eq!(mask(&format!("a {pem} b")), "a [secret] b");
        assert!(!any("-----BEGIN CERTIFICATE-----\nMIIEvQIBADANBgkq\n-----END CERTIFICATE-----"));
    }

    #[test]
    fn a_long_random_string_is_a_secret_when_a_word_says_so() {
        let value = "Xk3Zp9QwLm2Rt7Vb4Nc8Yh1Jd6Fg5Sa0";
        for text in [
            format!("password: {value}"),
            format!("\"api_key\": \"{value}\""),
            format!("API-KEY={value}"),
            format!("Authorization: Bearer {value}"),
            format!("client_secret = {value}"),
            format!("token\n{value}"),
            format!("secret: {}", "0123456789abcdef".repeat(3)),
        ] {
            assert!(any(&text), "{text}");
        }
        for text in [
            format!("{value} with no word before it"),
            "password: hunter2".to_owned(),
            "token: the-quick-brown-fox-jumps-over-the-lazy-dog".to_owned(),
            "secret: https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdef/edit".to_owned(),
            "the password policy says Xk3Zp9QwLm2Rt7Vb4Nc8Yh1Jd6Fg5Sa0".to_owned(),
        ] {
            assert!(!any(&text), "{text}");
        }
    }

    #[test]
    fn the_things_rule_thirteen_masks_and_a_person_writes_are_left_alone() {
        for text in [
            "Zip code 94110",
            "Invoice 2024-0001, total 1,234.56 USD",
            "https://docs.google.com/document/d/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefg/edit",
            "commit 3b6a6f2c0d9e4d3a9f6a1b2c3d4e5f60aabbccdd",
            "customer 3b6a6f2c0d9e4d3a9f6a1b2c3d4e5f60",
            "the-quick-brown-fox-jumps-over-the-lazy-dog",
            "calculate_total_revenue_for_the_quarter",
            "IMG_20240131_123456_HDR_portrait_mode_edit.jpg",
            "Your verification code is 482913.",
            "uuid:3b6a6f2c-0d9e-4d3a-9f6a-1b2c3d4e5f60 D:20240131120000+01'00'",
            "1234567890123.4567890123 and 1.2345678901234567E-10",
            "Call 415 555 0132 or 4155550132",
            "order 1234 5678 9012 3456",
        ] {
            assert!(!any(text), "{text}");
        }
    }

    #[test]
    fn a_card_is_a_card_when_it_is_written_as_one() {
        assert_eq!(mask("Card 4111 1111 1111 1111 on file"), "Card [card number] on file");
        assert_eq!(mask("4111-1111-1111-1111."), "[card number].");
        assert_eq!(mask("Amex 3782 822463 10005"), "Amex [card number]");
        assert_eq!(mask("card number 4111111111111111"), "card number [card number]");
        assert!(!any("4111111111111111"), "a bare number is a number");
        assert!(!any("4111 1111 1111 1112"), "it must pass Luhn");
        assert!(!any("1.4111 1111 1111 1111"), "or be part of a decimal");
        assert_eq!(find("x").len(), 0);
    }
}
