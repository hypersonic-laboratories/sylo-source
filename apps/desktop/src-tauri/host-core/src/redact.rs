//! What a result never carries off the device (rule 13): card numbers, one-time codes and secret-like strings in what the host read from
//! apps, pages and files are masked before a result leaves the host, so the model never sees them whatever an app shows. Each rule errs
//! towards masking: a number that only looks like one of these is masked too. The ids the host gives for its own items are never masked, as
//! later calls name them back: a result is built with `ResultText`, which takes them apart from what was read.

/// Runs of at least this many base64url or hex characters are secret-like.
const SECRET_RUN: usize = 32;
/// The usual token prefixes; a token that starts with one and runs on for at least `PREFIXED_REST` characters is a secret.
const TOKEN_PREFIXES: [&str; 27] = [
    "sk-",
    "sk_live_",
    "sk_test_",
    "rk_live_",
    "rk_test_",
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "glpat-",
    "xoxa-",
    "xoxb-",
    "xoxp-",
    "xoxr-",
    "xoxs-",
    "xapp-",
    "AKIA",
    "ASIA",
    "AIza",
    "ya29.",
    "eyJ",
    "npm_",
    "pypi-",
    "shpat_",
    "hf_",
];
const PREFIXED_REST: usize = 10;
/// The words a one-time code is found near (rule 13's, and the same in the floors' other languages).
const CODE_WORDS: [&str; 22] = [
    "code",
    "codes",
    "pin",
    "passcode",
    "verification",
    "otp",
    "código",
    "codigo",
    "verificación",
    "verificacion",
    "clave",
    "vérification",
    "bestätigungscode",
    "verifizierung",
    "tan",
    "codice",
    "verifica",
    "verificação",
    "senha",
    "verificatie",
    "verificatiecode",
    "inlogcode",
];
/// A code is found when at most this many words stand between it and one of `CODE_WORDS`.
const CODE_REACH: usize = 3;

const SECRET: &str = "[secret]";
const CARD: &str = "[card number]";
const CODE: &str = "[code]";

/// A result's text as it leaves the host. What the host read goes in through `read` and is masked; the ids and refs the host gave for its
/// own items go in through `id` and come out whole, so a UUID-shaped event id or a note's `x-coredata://` id is never taken for a secret.
#[derive(Default)]
pub struct ResultText {
    text: String,
    // What was read since the last id, masked as one piece so a code is found with the word before it.
    read: String,
}

/// One line of a list in a result: what the host read of an item, between the host's own words for it. `before` and `after` come out
/// whole, as an id does, so they hold only what the host made itself: an id, a ref, a role in plain letters, a time, a place.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Listed {
    pub before: String,
    pub read: String,
    pub after: String,
}

/// A name a program or the system gave, as one line the host can put in its own words (rules 48 and 51): control characters and line breaks
/// become spaces, and no more than `most` characters stay. A name can never carry a line of its own.
pub fn one_line(text: &str, most: usize) -> String {
    // Format characters (a right-to-left override, a zero-width space) are control characters of a kind `is_control` does not see.
    let category = icu_properties::CodePointMapData::<icu_properties::props::GeneralCategory>::new();
    let hidden = |c: char| category.get(c) == icu_properties::props::GeneralCategory::Format;
    let flat: String = text.chars().map(|c| if c.is_control() || hidden(c) { ' ' } else { c }).collect();
    flat.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(most).collect::<String>().trim().to_owned()
}

impl ResultText {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds what the host read from an app, a page or a file, or its own words around it.
    pub fn read(&mut self, text: &str) -> &mut Self {
        self.read.push_str(text);
        self
    }

    /// Adds an id or ref the host gave for one of its own items (a note's, an event's, a tab's, an element's), as it is.
    pub fn id(&mut self, id: &str) -> &mut Self {
        self.mask_read();
        self.text.push_str(id);
        self
    }

    /// Adds the bytes of a file the host hands out, as the text that encodes them. Only `files_read_bytes` uses it: they are not text the host
    /// read for the model, which never sees them (rule 13), and a mask would corrupt them.
    pub fn bytes(&mut self, encoded: &str) -> &mut Self {
        self.mask_read();
        self.text.push_str(encoded);
        self
    }

    /// Adds a list, one line for each item. What was read of all of them is masked as one text, so a code on one line is found with the
    /// word on the line before it, whatever the host wrote between them.
    pub fn list(&mut self, lines: &[Listed]) -> &mut Self {
        self.mask_read();
        let read: Vec<String> = lines.iter().map(|line| line.read.replace(['\n', '\r'], " ")).collect();
        let masked = mask(&read.join("\n"));
        let parts: Vec<&str> = masked.split('\n').collect();
        if parts.len() == lines.len() {
            for (line, part) in lines.iter().zip(parts) {
                self.text.push_str(&line.before);
                self.text.push_str(part);
                self.text.push_str(&line.after);
                self.text.push('\n');
            }
        } else if !lines.is_empty() {
            // A mask that took line breaks with it (a key's whole block): the lines no longer match up, so only what was read is given.
            self.text.push_str(&masked);
            self.text.push('\n');
        }
        self
    }

    /// The result's text: what was read masked, the ids whole.
    pub fn finish(mut self) -> String {
        self.mask_read();
        self.text
    }

    fn mask_read(&mut self) {
        self.text.push_str(&mask(&self.read));
        self.read.clear();
    }
}

// The values this host has put in a program's environment that are secrets (the device-host spec's rule 42): a gateway's token, an API key.
// Held in memory for the life of the process and never written; masked whole wherever they appear, whatever their form.
static KEPT_SECRETS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
/// The shortest value kept: a shorter one would mask ordinary words, and no token is that short.
const KEPT_LEAST: usize = 8;
const KEPT_MOST: usize = 64;

/// Remembers a secret value the host has handed a program, so `mask` removes it from any text whole, even one in no usual token's form. It
/// holds the last 64 distinct values, and ignores one shorter than 8 characters.
pub fn keep_secret(value: &str) {
    let value = value.trim();
    if value.len() < KEPT_LEAST {
        return;
    }
    let mut kept = KEPT_SECRETS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if kept.iter().any(|known| known == value) {
        return;
    }
    if kept.len() >= KEPT_MOST {
        kept.remove(0);
    }
    kept.push(value.to_owned());
}

fn mask_kept(text: &str) -> String {
    let kept = KEPT_SECRETS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut masked = text.to_owned();
    for value in kept.iter() {
        // A value of several lines (headers) is masked line by line as well, so one line of it alone is not left.
        // A value that spans lines is also matched whole with the breaks of what the program says (rule 45 writes each as U+2028).
        let broken = value.contains('\n').then(|| value.replace("\r\n", "\n").replace('\n', "\u{2028}"));
        for part in std::iter::once(value.as_str()).chain(broken.as_deref()).chain(value.lines().filter(|line| line.trim().len() >= KEPT_LEAST).map(str::trim))
        {
            if masked.contains(part) {
                masked = masked.replace(part, SECRET);
            }
        }
    }
    masked
}

/// `text` with the secret values this host handed a program, private keys, tokens and secret-like runs, then card numbers, then one-time codes
/// masked. Only for what the host read, or wrote from a call's arguments; never for text that holds an id, which goes into a result through
/// `ResultText::id`.
pub fn mask(text: &str) -> String {
    mask_with(text, false)
}

/// `mask` for text a person and their coding program wrote to each other (the Remote chat): a session id, a commit id, a slug or a long
/// identifier shows as written, unless it stands right after a word like key, token, secret or password. Prefixed tokens, bearer values,
/// private keys, kept secrets and other secret-like runs are masked as in `mask`. Not for what the host read from apps, pages and files.
pub fn mask_chat(text: &str) -> String {
    mask_with(text, true)
}

fn mask_with(text: &str, readable: bool) -> String {
    let text = mask_kept(text);
    let text = mask_private_keys(&text);
    let text = mask_secrets(&text, readable);
    let text = mask_cards(&text);
    mask_codes(&text)
}

// Replaces each of the sorted, non-overlapping byte ranges with `with`.
fn replace(text: &str, ranges: &[(usize, usize)], with: &str) -> String {
    let mut masked = String::with_capacity(text.len());
    let mut at = 0;
    for &(start, end) in ranges {
        masked.push_str(&text[at..start]);
        masked.push_str(with);
        at = end;
    }
    masked.push_str(&text[at..]);
    masked
}

// A PEM block of a private key, from its BEGIN line to its END line; one with no END runs to the end of the text.
fn mask_private_keys(text: &str) -> String {
    let mut ranges = Vec::new();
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
        ranges.push((begin, end));
        from = end;
    }
    replace(text, &ranges, SECRET)
}

const fn is_token_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
}

// Dotted tokens (runs of base64url characters joined by single dots, as a JWT is): one that starts with a usual prefix is masked whole; in
// any other, each run of 32 or more is.
fn mask_secrets(text: &str, readable: bool) -> String {
    let bytes = text.as_bytes();
    let mut ranges = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if !is_token_byte(bytes[at]) {
            at += 1;
            continue;
        }
        let start = at;
        let mut runs = Vec::new();
        loop {
            let run_start = at;
            while at < bytes.len() && is_token_byte(bytes[at]) {
                at += 1;
            }
            runs.push((run_start, at));
            if at + 1 < bytes.len() && bytes[at] == b'.' && is_token_byte(bytes[at + 1]) {
                at += 1;
            } else {
                break;
            }
        }
        let token = &text[start..at];
        // `Bearer` and then any break or space: what the program says has its line breaks as U+2028 (rule 45), and a token on the line after
        // `Bearer` was masked when the host flattened its words, so it is still.
        let before = text[..start].trim_end();
        let bearer = before.len() < start && before.len() >= 6 && before.as_bytes()[before.len() - 6..].eq_ignore_ascii_case(b"bearer");
        let prefixed = TOKEN_PREFIXES.iter().any(|prefix| token.starts_with(prefix) && token.len() >= prefix.len() + PREFIXED_REST);
        if prefixed || (bearer && token.len() >= PREFIXED_REST) {
            ranges.push((start, at));
        } else {
            // A line of dashes or underscores is no secret.
            let secret = |&(from, to): &(usize, usize)| {
                to - from >= SECRET_RUN
                    && bytes[from..to].iter().any(u8::is_ascii_alphanumeric)
                    && (!readable || !reads_as_plain_text(&text[from..to]) || follows_secret_name(text, from))
            };
            ranges.extend(runs.into_iter().filter(secret));
        }
    }
    replace(text, &ranges, SECRET)
}

// A long run that is something people write: a session id (UUID), a git commit id (40 hex), or a name made only of lowercase words (a slug, a
// branch or file name) or only of letters (a long identifier; a random key of that length has a digit all but a thousandth of the time).
fn reads_as_plain_text(run: &str) -> bool {
    let hex = |part: &str| part.bytes().all(|b| b.is_ascii_hexdigit());
    let groups: Vec<&str> = run.split('-').collect();
    let uuid = groups.len() == 5 && groups.iter().zip([8, 4, 4, 4, 12]).all(|(group, len)| group.len() == len && hex(group));
    let commit = run.len() == 40
        && hex(run)
        && run.bytes().any(|b| b.is_ascii_digit())
        && run.bytes().any(|b| b.is_ascii_lowercase())
        && !run.bytes().any(|b| b.is_ascii_uppercase());
    let words: Vec<&str> = run.split(['-', '_']).collect();
    let slug = words.len() >= 3
        && words
            .iter()
            .all(|word| !word.is_empty() && (word.bytes().all(|b| b.is_ascii_lowercase()) || (word.len() <= 8 && word.bytes().all(|b| b.is_ascii_digit()))))
        && words.iter().filter(|word| word.len() >= 2 && word.bytes().all(|b| b.is_ascii_lowercase())).count() >= 2;
    let letters = run.bytes().all(|b| b.is_ascii_alphabetic() || b == b'-' || b == b'_');
    uuid || commit || slug || letters
}

// A secret word (key, token, secret, password, auth, credential, bearer) stands earlier on the run's line, within `NAME_REACH` bytes: then
// the run is a value to hide whatever its shape. A fixed window keeps a long line (minified output) linear.
const NAME_REACH: usize = 64;

fn follows_secret_name(text: &str, start: usize) -> bool {
    let mut from = start.saturating_sub(NAME_REACH);
    while !text.is_char_boundary(from) {
        from += 1;
    }
    let window = &text[from..start];
    let window = window.rfind(['\n', '\u{2028}']).map_or(window, |at| &window[at + 1..]).to_ascii_lowercase();
    ["key", "token", "secret", "passw", "auth", "credential", "bearer"].iter().any(|name| window.contains(name))
}

// A space of any kind (Unicode's general category Zs), or a hyphen, between two groups of digits. Pages keep a card number on one line with
// no-break spaces, and some languages group digits with narrow ones, so any of Unicode's spaces counts, as do its own hyphens. U+2028 counts too: it is
// how the host writes a line break of what the program says (device-host spec, rule 45), and a number the program laid out over lines was one
// number when the host flattened its words, so it is one still.
fn is_group_separator(c: char) -> bool {
    matches!(c, '-' | '\u{2010}' | '\u{2011}' | '\u{2028}') || (c.is_whitespace() && !c.is_control() && !matches!(c, '\u{2028}' | '\u{2029}'))
}

// Runs of ASCII digit groups with one separator between each two, as byte ranges of each group.
fn digit_runs(text: &str) -> Vec<Vec<(usize, usize)>> {
    let bytes = text.as_bytes();
    let mut runs = Vec::new();
    let mut at = 0;
    while at < bytes.len() {
        if !bytes[at].is_ascii_digit() {
            at += 1;
            continue;
        }
        let mut groups = Vec::new();
        loop {
            let start = at;
            while at < bytes.len() && bytes[at].is_ascii_digit() {
                at += 1;
            }
            groups.push((start, at));
            // `at` follows an ASCII digit, so it is a character's start.
            let gap = text[at..].chars().next().filter(|c| is_group_separator(*c)).map_or(0, char::len_utf8);
            if gap > 0 && bytes.get(at + gap).is_some_and(u8::is_ascii_digit) {
                at += gap;
            } else {
                break;
            }
        }
        runs.push(groups);
    }
    runs
}

fn passes_luhn(digits: &[u8]) -> bool {
    let sum: u32 = digits
        .iter()
        .rev()
        .enumerate()
        .map(|(index, digit)| {
            let value = u32::from(digit - b'0');
            if index % 2 == 1 { if value * 2 > 9 { value * 2 - 9 } else { value * 2 } } else { value }
        })
        .sum();
    sum.is_multiple_of(10)
}

/// The fewest and the most digits in each group of a card number printed in groups.
const CARD_GROUP: std::ops::RangeInclusive<usize> = 3..=6;

// In each run, the longest stretch of whole groups holding 13 to 19 digits that passes the Luhn check, from the left: a card written next
// to its expiry or another number is still found. A stretch is one unbroken group, groups of 3 to 6 digits each, as card numbers are
// printed (4-4-4-4, 4-6-5, 4-6-4, 4-4-4-4-3), or one digit a group, as a live card preview draws each typed digit in its own element: a
// calendar's day numbers or a row of page numbers joined by spaces pass Luhn often, and mix groups of 1 and 2 digits, so they are no card.
fn mask_cards(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut ranges = Vec::new();
    for groups in digit_runs(text) {
        let mut first = 0;
        while first < groups.len() {
            let mut digits = Vec::new();
            let mut found = None;
            let mut shaped = true;
            let mut single = true;
            for (last, &(start, end)) in groups.iter().enumerate().skip(first) {
                digits.extend_from_slice(&bytes[start..end]);
                shaped &= CARD_GROUP.contains(&(end - start));
                single &= end - start == 1;
                if digits.len() > 19 || (!shaped && !single && last > first) {
                    break;
                }
                if digits.len() >= 13 && (shaped || single || last == first) && passes_luhn(&digits) {
                    found = Some(last);
                }
            }
            match found {
                Some(last) => {
                    ranges.push((groups[first].0, groups[last].1));
                    first = last + 1;
                }
                None => first += 1,
            }
        }
    }
    replace(text, &ranges, CARD)
}

// Runs of 4 to 8 digits with at most three words between them and a code word.
fn mask_codes(text: &str) -> String {
    let mut words = Vec::new();
    let mut start = None;
    for (index, c) in text.char_indices().chain(std::iter::once((text.len(), ' '))) {
        match (start, c.is_alphanumeric()) {
            (None, true) => start = Some(index),
            (Some(from), false) => {
                words.push((from, index));
                start = None;
            }
            _ => {}
        }
    }
    let keywords: Vec<usize> =
        words.iter().enumerate().filter(|(_, (from, to))| CODE_WORDS.contains(&text[*from..*to].to_lowercase().as_str())).map(|(index, _)| index).collect();
    let mut ranges = Vec::new();
    // Runs and words both go left to right, so one pass over each finds the words a run spans: a long result stays quick to mask.
    let (mut first, mut last) = (0, 0);
    for groups in digit_runs(text) {
        let (Some(&(start, _)), Some(&(_, end))) = (groups.first(), groups.last()) else { continue };
        while first < words.len() && words[first].1 <= start {
            first += 1;
        }
        last = last.max(first);
        while last + 1 < words.len() && words[last + 1].0 < end {
            last += 1;
        }
        let digits: usize = groups.iter().map(|(from, to)| to - from).sum();
        if !(4..=8).contains(&digits) {
            continue;
        }
        let before = keywords.partition_point(|keyword| *keyword < first);
        let near_before = before > 0 && first - keywords[before - 1] <= CODE_REACH + 1;
        let after = keywords.partition_point(|keyword| *keyword <= last);
        let near_after = keywords.get(after).is_some_and(|keyword| keyword - last <= CODE_REACH + 1);
        if near_before || near_after {
            ranges.push((start, end));
        }
    }
    replace(text, &ranges, CODE)
}

#[cfg(test)]
mod tests {
    use icu_properties::CodePointMapData;
    use icu_properties::props::GeneralCategory;

    use super::{Listed, ResultText, is_group_separator, mask, mask_chat};

    #[test]
    fn the_bytes_of_a_file_come_out_whole_where_read_text_is_masked() {
        let run = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdEfGh";
        let mut text = ResultText::new();
        text.read("read ").bytes(run).read(&format!(" and {run}"));
        assert_eq!(text.finish(), format!("read {run} and [secret]"));
    }

    #[test]
    fn a_name_is_one_short_line_with_no_hidden_characters() {
        assert_eq!(super::one_line("Zoom\n\u{202e}Inc\u{200b}.app", 64), "Zoom Inc .app");
        assert_eq!(super::one_line("  a \t b  ", 64), "a b");
        assert_eq!(super::one_line(&"x".repeat(100), 64).chars().count(), 64);
    }

    #[test]
    fn a_kept_secret_of_several_lines_is_masked_in_the_form_the_program_says_it() {
        super::keep_secret("kept-line-one-secret\nkept-line-two-secret");
        assert_eq!(mask("a kept-line-one-secret\nkept-line-two-secret b"), "a [secret] b");
        assert_eq!(mask("a kept-line-one-secret\u{2028}kept-line-two-secret b"), "a [secret] b");
        assert_eq!(mask("code\u{2028}123456 and code\n123456"), "code\u{2028}[code] and code\n[code]");
        assert_eq!(
            mask("card 4111\u{2028}1111\u{2028}1111\u{2028}1111 on file"),
            "card [card number] on file",
            "a number over lines is one number, as when the host flattened them"
        );
        assert_eq!(mask("-----BEGIN PRIVATE KEY-----\u{2028}AAAA\u{2028}-----END PRIVATE KEY-----!"), "[secret]!");
    }

    #[test]
    fn a_bearer_token_on_the_line_after_its_word_is_masked() {
        // built from two halves: a plain literal of this shape is what the secret scan reads as a key
        let token = format!("{}{}", "abcdefghij", "0123456789");
        let token = token.as_str();
        for gap in [" ", "\u{2028}", "\n", "  "] {
            assert_eq!(mask(&format!("Authorization: Bearer{gap}{token} x")), format!("Authorization: Bearer{gap}[secret] x"), "{gap:?}");
        }
        let said = crate::harness::prose(&format!("curl -H \"Authorization: Bearer\n{token}\""), crate::harness::PROSE);
        assert!(!mask(&said).contains(token), "{said:?}");
        assert_eq!(mask(&format!("bearer{token}")), format!("bearer{token}"), "no gap, no bearer word");
    }

    #[test]
    fn digit_groups_are_split_by_a_space_separator_or_a_hyphen() {
        let category = CodePointMapData::<GeneralCategory>::new();
        for c in (0..=0x10_ffff_u32).filter_map(char::from_u32) {
            let separates = category.get(c) == GeneralCategory::SpaceSeparator || matches!(c, '\u{002d}' | '\u{2010}' | '\u{2011}' | '\u{2028}');
            assert_eq!(is_group_separator(c), separates, "U+{:04X}", u32::from(c));
        }
    }

    #[test]
    fn masks_luhn_cards_codes_and_secrets() {
        for (text, masked) in [
            ("Card 4111 1111 1111 1111 on file", "Card [card number] on file"),
            ("4111-1111-1111-1111", "[card number]"),
            ("4111111111111111", "[card number]"),
            ("Visa 4111 1111 1111 1111 12/27", "Visa [card number] 12/27"),
            ("Amex 3782 822463 10005.", "Amex [card number]."),
            ("ref 12 4111 1111 1111 1111", "ref 12 [card number]"),
            ("Your verification code is 482913.", "Your verification code is [code]."),
            ("482913 is your Instagram code", "[code] is your Instagram code"),
            ("Your WhatsApp code: 123-456", "Your WhatsApp code: [code]"),
            ("PIN: 0042", "PIN: [code]"),
            ("Tu código es 5521", "Tu código es [code]"),
            ("OTP 77881234 expires soon", "OTP [code] expires soon"),
            ("key sk-proj1234567890abcdef here", "key [secret] here"),
            ("ghp_abcdefghijklmnopqrstuvwxyz0123456789", "[secret]"),
            ("AKIAIOSFODNN7EXAMPLE", "[secret]"),
            ("Authorization: Bearer abc.def-ghi_jkl", "Authorization: Bearer [secret]"),
            ("jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl ok", "jwt [secret] ok"),
            ("hash d41d8cd98f00b204e9800998ecf8427e", "hash [secret]"),
            ("token=Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0", "token=[secret]"),
            ("a\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3Blbn+/=\n-----END OPENSSH PRIVATE KEY-----\nz", "a\n[secret]\nz"),
            ("-----BEGIN RSA PRIVATE KEY-----\nMIIE", "[secret]"),
            ("Card 4111\u{a0}1111\u{a0}1111\u{a0}1111 on file", "Card [card number] on file"),
            ("4111\u{202f}1111\u{202f}1111\u{202f}1111", "[card number]"),
            ("4111\u{2011}1111\u{2011}1111\u{2011}1111", "[card number]"),
            ("4111\u{2010}1111\u{2010}1111\u{2010}1111", "[card number]"),
            // A card's groups as networks print them: Diners 4-6-4, and a 19-digit number 4-4-4-4-3.
            ("Diners 3056 930902 5904", "Diners [card number]"),
            ("Card 6011 0009 9013 9424 124 on file", "Card [card number] on file"),
            ("Order 12 4111 1111 1111 1111", "Order 12 [card number]"),
            // A live card preview draws each typed digit in its own element, read one digit a group.
            ("4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1", "[card number]"),
            ("Your code: 123\u{a0}456", "Your code: [code]"),
        ] {
            assert_eq!(mask(text), masked, "{text:?}");
        }
    }

    #[test]
    fn keeps_ids_urls_and_names_people_write_readable() {
        for text in [
            "e1b2c3d4-0a1b-4c2d-8e3f-5a6b7c8d9e0f /Users/maya/Developer/sylo-cloud",
            "E1B2C3D4-0A1B-4C2D-8E3F-5A6B7C8D9E0F /Users/maya/Developer/quoll-workspace",
            "https://example.com/how-to-write-a-very-long-article-slug-for-the-blog?page=2",
            "https://example.com/threads/e1b2c3d4-0a1b-4c2d-8e3f-5a6b7c8d9e0f/messages",
            "commit 4daa886ba6c0ffee1234567890abcdef12345678 landed",
            "branch lane/remote-secret-mask-for-the-chat-bubble",
            "see ThisIsAVeryLongIdentifierNameForTheTestSuite here",
            "very-long-subdomain-name-for-our-service.internal.example.com",
        ] {
            assert_eq!(mask_chat(text), text, "{text:?}");
        }
    }

    #[test]
    fn still_masks_credential_shaped_values_beside_readable_ones() {
        for (text, masked) in [
            ("https://example.com/cb?api_key=abcdefghijklmnopqrstuvwxyzabcdef&page=2", "https://example.com/cb?api_key=[secret]&page=2"),
            ("password: abcdefghijklmnopqrstuvwxyzabcdefgh", "password: [secret]"),
            ("secret abcdefghijklmnopqrstuvwxyzabcdefgh", "secret [secret]"),
            ("https://example.com/x/Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0", "https://example.com/x/[secret]"),
            ("hash 4daa886ba6c0ffee1234567890ABCDEF12345678", "hash [secret]"),
            ("at https://example.com/ with sk-proj1234567890abcdef", "at https://example.com/ with [secret]"),
        ] {
            assert_eq!(mask_chat(text), masked, "{text:?}");
        }
    }

    #[test]
    fn a_session_id_after_a_token_word_is_masked_and_one_after_a_plain_word_is_not() {
        let id = ["e1b2c3d4", "0a1b", "4c2d", "8e3f", "5a6b7c8d9e0f"].join("-");
        assert_eq!(mask_chat(&format!("session {id} token={id}")), format!("session {id} token=[secret]"));
    }

    #[test]
    fn a_secret_word_earlier_on_the_line_masks_an_id_and_a_long_line_stays_fast() {
        let id = ["e1b2c3d4", "0a1b", "4c2d", "8e3f", "5a6b7c8d9e0f"].join("-");
        let sha = "4daa886ba6c0ffee1234567890abcdef12345678";
        assert_eq!(mask_chat(&format!("the api key is {id}")), "the api key is [secret]");
        assert_eq!(mask_chat(&format!("the password for it, as {sha}")), "the password for it, as [secret]");
        assert_eq!(mask_chat(&format!("the password:\n{id}")), format!("the password:\n{id}"));
        let accented = format!("{}{id} token", "é ".repeat(40));
        assert_eq!(mask_chat(&accented), accented);
        assert_eq!(mask_chat(&format!("commit {sha} landed")), format!("commit {sha} landed"));
        assert_eq!(mask_chat(&format!("monkey ... {id}")), "monkey ... [secret]");
        let long = format!("{id} ").repeat(1_000_000 / (id.len() + 1));
        let started = std::time::Instant::now();
        assert_eq!(mask_chat(&long), long);
        assert!(started.elapsed().as_secs() < 20, "{:?}", started.elapsed());
    }

    #[test]
    fn keeps_ordinary_numbers() {
        for text in [
            "Call +351 912 345 678 at 10:30",
            "It costs €1,234.56, or 1 234 567 in all",
            "Ça coûte 1\u{202f}234\u{a0}567,89\u{a0}€",
            "Meeting on 2026-10-14 in room 4021",
            "Order 4111 1111 1111 1112 is on its way",
            "Flight TP 1234 leaves at 18:05",
            "Invoice 20261011 for 3 nights",
            "Version 1.2.3, build 456789",
            "See https://example.com/notes/today?id=42",
            "A word with letters only: incomprehensibilities",
            "-----BEGIN CERTIFICATE-----",
            "Thanks!\n----------------------------------------\nAna",
            "",
        ] {
            assert_eq!(mask(text), text, "{text:?}");
        }
    }

    // Groups of 1 and 2 digits mixed, or of 2, are no card number's, though they pass Luhn often: a calendar's days, a row of page numbers, pairs
    // of digits. A calendar's longest run of single digits is 1 to 9, too few for a card.
    #[test]
    fn keeps_groups_that_are_no_cards() {
        let days = |count: u32| (1..=count).map(|day| day.to_string()).collect::<Vec<_>>().join(" ");
        for text in [days(30), format!("{} {}", days(31), days(30)), format!("29 30 31 {}", days(10)), days(15), "12 34 56 78 90 12 34 52".to_owned()] {
            assert_eq!(mask(&text), text, "{text:?}");
        }
    }

    #[test]
    fn a_long_result_masks_quickly() {
        let text = "1 a ".repeat(250_000);
        let started = std::time::Instant::now();
        assert_eq!(mask(&text), text);
        let near = format!("{}code 123456", "x ".repeat(100_000));
        assert!(mask(&near).ends_with("code [code]"));
        // A ceiling that matters only on failure: a masking that is quadratic takes minutes on this text, and a loaded host takes several times the usual.
        assert!(started.elapsed().as_secs() < 120, "{:?}", started.elapsed());
    }

    #[test]
    fn ids_come_back_whole_and_what_was_read_is_masked() {
        let event = "E621F5A0-3B2C-4D1E-9F8A-7B6C5D4E3F2A";
        let note = "x-coredata://8B1C2D3E-4F5A-6B7C-8D9E-0F1A2B3C4D5E/ICNote/p123";
        // Read alone, each looks like a secret.
        assert_eq!(mask(event), "[secret]");
        assert_eq!(mask(note), "x-coredata://[secret]/ICNote/p123");
        let mut result = ResultText::new();
        result.id(event).read(", Dentist, card 4111 1111 1111 1111\n").id(note).read(", Bank, your code is 482913\n").read("e4 button ").id("e4");
        assert_eq!(
            result.finish(),
            format!("{event}, Dentist, card [card number]\n{note}, Bank, your code is [code]\ne4 button e4"),
            "the ids whole, the content masked"
        );
        // An id that looks like a card number, or a group chat's that does, stays whole too.
        let mut result = ResultText::new();
        result.read("Chat ").id("iMessage;+;chat4111111111111111").read(" and ").id("4111-1111-1111-1111");
        assert_eq!(result.finish(), "Chat iMessage;+;chat4111111111111111 and 4111-1111-1111-1111");
        // What was read is masked as one piece between ids, so a code is found with its word however the host added the text.
        let mut result = ResultText::new();
        result.read("Your verification ").read("code is ").read("123456");
        assert_eq!(result.finish(), "Your verification code is [code]");
        // A key with no end is masked to the next id, never past it.
        let mut result = ResultText::new();
        result.read("-----BEGIN PRIVATE KEY-----\nMIIE").id(event);
        assert_eq!(result.finish(), format!("[secret]{event}"));
        assert_eq!(ResultText::new().finish(), "");
    }

    #[test]
    fn a_list_is_masked_as_one_text_and_the_hosts_own_words_stay_whole() {
        let listed = |before: &str, read: &str, after: &str| Listed { before: String::from(before), read: String::from(read), after: String::from(after) };
        let event = "1791965400@8F2C1A9E-3B7D-4C6A-9E15-0D2B7A4C6E81:5C1F";
        // A code on the line after its word is found, though an id and a time stand between the two; the id and the time come out whole.
        let mut result = ResultText::new();
        result.read("Events:\n").list(&[
            listed(&format!("{event} 2026-10-14T09:30 "), "\"Your verification code\"", " until 2026-10-14T10:00"),
            listed("e2 static text ", "\"482913\"", " at 1456,1106"),
            listed("", "card 4111 1111 1111 1111", ""),
        ]);
        assert_eq!(
            result.finish(),
            format!(
                "Events:\n{event} 2026-10-14T09:30 \"Your verification code\" until 2026-10-14T10:00\ne2 static text \"[code]\" at 1456,1106\n\
                 card [card number]\n"
            )
        );
        // What was read never joins the host's own words into something else: a line break inside an item counts as a space.
        let mut result = ResultText::new();
        result.list(&[listed("a ", "one\ntwo", ""), listed("b ", "three\r", "")]);
        assert_eq!(result.finish(), "a one two\nb three \n");
        // A key's block takes its line breaks with it: the lines no longer match up, so only what was read is given, masked.
        let mut result = ResultText::new();
        result.list(&[listed("n1 ", "-----BEGIN PRIVATE KEY-----", " kept"), listed("n2 ", "MIIE", ""), listed("n3 ", "-----END PRIVATE KEY-----", "")]);
        assert_eq!(result.finish(), "[secret]\n");
        // What was read before a list is masked apart from it, and an empty list adds nothing.
        let mut result = ResultText::new();
        result.read("code ").list(&[]).read("after");
        assert_eq!(result.finish(), "code after");
    }

    #[test]
    fn masking_twice_changes_nothing_more() {
        let text = "Code 1234, card 4111 1111 1111 1111, key ghp_abcdefghijklmnopqrstuvwxyz0123456789, é ü 日本";
        assert_eq!(mask(&mask(text)), mask(text));
    }
}
