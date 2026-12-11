//! The objects only this app's own native code signs, never the page: a home statement (crypto objects spec, rule 266) and a move statement
//! (rule 278), which the take-in signs behind its native sheet and its presence check (`home::take_in`); a host proof (rule 238), which
//! this Mac's own host signs for each of its connections with the device's background key (`hands::sign`); and the home keeper's own objects,
//! a home ticket (rule 268), a tunnel proof (rule 270), a home receipt (rule 280) and a manifest (rule 283), which only the keeper signs, with
//! the home device's background key, for the runtime it started (`home::keeper::device`; the spec's table of who makes each object names the
//! keeper alone). All reach this computer's keys directly. The page's way to the keys (`keys_sign`, `keys_hold_sign` and `keys/sign_now`)
//! refuses to sign any of them, whatever the page's own code checked first, and its crypto calls refuse to prepare, finish or sign one
//! (`page_may_call` in `native.rs`): so a compromised page can neither move the person's Sylo, nor prove a host of its own with this
//! computer's device, nor pose as the home to the person's other devices with a ticket for a channel key of its own.
//!
//! What a key signs for an object is its signing input, `T("sylo/v1/signed", body)`: the CBOR array of that text and the body's bytes, the
//! body a CBOR map naming the object's `type` (rules 44 and 46). A signature is only ever good for the message it signed, so a message that
//! reads as the signing input of a body of one of these types is refused, and so is one that reads as a signing input whose body can't be
//! read here at all (no object the page signs is one). Anything else is no object's signing input, and so none of these.

/// The `type`s only native code signs: the page may not have one prepared, finished or signed.
pub const NATIVE_ONLY: [&str; 7] = ["home", "home-move", "host-proof", "home-ticket", "tunnel-proof", "home-receipt", "home-manifest"];

/// What the page is told when it asks for one: the words of a misuse, on its key calls and its crypto calls alike.
pub const REFUSED: &str =
    "a home or move statement, a host proof, or a home ticket, tunnel proof, home receipt or manifest is signed by this app's own native code alone";

/// The signing input's tag (crypto objects spec, rule 46).
const SIGNED: &[u8] = b"sylo/v1/signed";
/// How deep a body's values may nest before it is taken as unreadable: far more than any object has.
const MAX_DEPTH: usize = 16;

/// One CBOR item's head at `at`: its major type, its argument and where its content starts. `None` for anything this reader takes as
/// unreadable: an indefinite length, a reserved additional value, or bytes past the end.
fn head(data: &[u8], at: usize) -> Option<(u8, u64, usize)> {
    let first = *data.get(at)?;
    let (major, info) = (first >> 5, first & 0x1f);
    let width = match info {
        0..=23 => return Some((major, u64::from(info), at + 1)),
        24 => 1,
        25 => 2,
        26 => 4,
        27 => 8,
        _ => return None,
    };
    let bytes = data.get(at + 1..at + 1 + width)?;
    Some((major, bytes.iter().fold(0_u64, |value, byte| (value << 8) | u64::from(*byte)), at + 1 + width))
}

/// Where the item at `at` ends.
fn skip(data: &[u8], at: usize, depth: usize) -> Option<usize> {
    if depth > MAX_DEPTH {
        return None;
    }
    let (major, argument, mut next) = head(data, at)?;
    match major {
        0 | 1 | 7 => Some(next),
        2 | 3 => next.checked_add(usize::try_from(argument).ok()?).filter(|end| *end <= data.len()),
        4 | 5 => {
            let items = argument.checked_mul(if major == 5 { 2 } else { 1 })?;
            for _ in 0..items {
                next = skip(data, next, depth + 1)?;
            }
            Some(next)
        }
        6 => skip(data, next, depth + 1),
        _ => None,
    }
}

/// The text or bytes of the item at `at` of major type `major`, and where it ends.
fn string(data: &[u8], at: usize, major: u8) -> Option<(&[u8], usize)> {
    let (found, length, start) = head(data, at)?;
    let end = start.checked_add(usize::try_from(length).ok()?)?;
    (found == major).then(|| data.get(start..end).map(|content| (content, end))).flatten()
}

/// What a message is, as far as these objects go.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Reading {
    /// No object's signing input.
    NotAnObject,
    /// The signing input of a body of this `type`, or of a body naming none.
    Object(Option<String>),
    /// A signing input whose body can't be read here.
    Unreadable,
}

/// Reads `message` as an object's signing input.
pub fn read(message: &[u8]) -> Reading {
    // The array of two, its tag, then the body's bytes, which end the message.
    let Some((4, 2, at)) = head(message, 0) else { return Reading::NotAnObject };
    let Some((tag, at)) = string(message, at, 3) else { return Reading::NotAnObject };
    if tag != SIGNED {
        return Reading::NotAnObject;
    }
    let Some((body, end)) = string(message, at, 2) else { return Reading::Unreadable };
    if end != message.len() {
        return Reading::Unreadable;
    }
    let Some((5, pairs, mut at)) = head(body, 0) else { return Reading::Unreadable };
    let mut kind = None;
    for _ in 0..pairs {
        let Some((name, after_name)) = string(body, at, 3) else { return Reading::Unreadable };
        if name == b"type" {
            let Some((value, after_value)) = string(body, after_name, 3) else { return Reading::Unreadable };
            let Ok(value) = std::str::from_utf8(value) else { return Reading::Unreadable };
            kind = Some(String::from(value));
            at = after_value;
        } else {
            let Some(after_value) = skip(body, after_name, 0) else { return Reading::Unreadable };
            at = after_value;
        }
    }
    if at != body.len() {
        return Reading::Unreadable;
    }
    Reading::Object(kind)
}

/// Whether the page may have `message` signed: not when it is the signing input of an object only native code signs, or one this can't read.
pub fn page_may_sign(message: &[u8]) -> bool {
    match read(message) {
        Reading::NotAnObject => true,
        Reading::Object(kind) => kind.is_none_or(|kind| !NATIVE_ONLY.contains(&kind.as_str())),
        Reading::Unreadable => false,
    }
}

#[cfg(test)]
mod tests {
    use super::{Reading, page_may_sign, read};

    /// CBOR of a text or bytes item (short ones, as these tests need).
    fn item(major: u8, content: &[u8]) -> Vec<u8> {
        let mut out = match content.len() {
            length @ 0..=23 => vec![(major << 5) | u8::try_from(length).expect("short")],
            length => vec![(major << 5) | 24, u8::try_from(length).expect("short")],
        };
        out.extend_from_slice(content);
        out
    }

    /// A body map of `pairs` (text names; text or small unsigned values) and its signing input.
    fn input(pairs: &[(&str, Result<&str, u8>)]) -> Vec<u8> {
        let mut body = vec![0xa0 | u8::try_from(pairs.len()).expect("few")];
        for (name, value) in pairs {
            body.extend(item(3, name.as_bytes()));
            match value {
                Ok(text) => body.extend(item(3, text.as_bytes())),
                Err(number) => body.push(*number),
            }
        }
        let mut message = vec![0x82];
        message.extend(item(3, b"sylo/v1/signed"));
        message.extend(item(2, &body));
        message
    }

    #[test]
    fn a_home_or_move_statements_a_host_proofs_or_the_keepers_objects_signing_input_is_native_codes_alone() {
        for kind in ["home", "home-move", "host-proof", "home-ticket", "tunnel-proof", "home-receipt", "home-manifest"] {
            let message = input(&[("v", Err(1)), ("type", Ok(kind)), ("account", Ok("x"))]);
            assert_eq!(read(&message), Reading::Object(Some(String::from(kind))));
            assert!(!page_may_sign(&message), "{kind}");
        }
    }

    #[test]
    fn every_other_object_and_anything_that_is_no_object_still_signs() {
        for kind in ["intent", "approval", "request-proof", "cancel", "channel-proof", "homey", "host-proofs", "host", "home-tickets", "manifest"] {
            assert!(page_may_sign(&input(&[("v", Err(1)), ("type", Ok(kind))])), "{kind}");
        }
        assert!(page_may_sign(b"a challenge of the page's own"));
        assert!(page_may_sign(&[0x82, 0x63, b'a', b'b', b'c', 0x40]), "another tag");
        assert!(page_may_sign(&[]));
    }

    #[test]
    fn a_signing_input_whose_body_cant_be_read_is_refused() {
        let mut cut = input(&[("type", Ok("home"))]);
        cut.pop();
        assert!(!page_may_sign(&cut), "cut short");
        let mut longer = input(&[("type", Ok("intent"))]);
        longer.push(0);
        assert!(!page_may_sign(&longer), "more after the body");
        // A body of indefinite length, which no object's encoding has.
        let mut message = vec![0x82];
        message.extend(item(3, b"sylo/v1/signed"));
        message.extend(item(2, &[0xbf, 0x64, b't', b'y', b'p', b'e', 0x64, b'h', b'o', b'm', b'e', 0xff]));
        assert!(!page_may_sign(&message));
    }
}
