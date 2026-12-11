//! A picture as what draws it and nothing else. A PNG, a JPEG, a GIF or a WebP is a picture and a place to keep words (text chunks, comments, Exif,
//! XMP, a colour profile, a signed manifest, whatever follows its end), and a viewer reads the first and never shows the second. So a picture is not
//! checked for what it carries: it is rewritten with only the parts that draw it, and what is sent is that copy. Whatever a file might hold
//! besides its picture is not in the copy, with no detector to be wrong about it, so a picture is never refused for what it says.
//!
//! What is kept is what a decoder needs to put the same pixels on the screen: the data, the tables and palettes, the numbers that place the colours
//! (gamma, chromaticities, the sRGB mark) and, for a JPEG, the orientation written anew in an Exif of its own. A part that is none of these is
//! dropped, and so is every byte after the picture's end. Pixels are never decoded; the first PNG colour profile is inflated, bounded to 32 KiB in and out.

use super::budget::Budget;
use super::{Kind, Read, Unreadable, Words};

type Stripped = Result<Vec<u8>, Unreadable>;

/// `bytes`, a picture of `kind`, rewritten with only the parts that draw it.
pub(super) fn strip(kind: Kind, bytes: &[u8], budget: &Budget<'_>) -> Stripped {
    budget.charge(bytes.len())?;
    let out = match kind {
        Kind::Png => png(bytes, budget),
        Kind::Jpeg => jpeg(bytes, budget),
        Kind::Gif => gif(bytes),
        _ => webp(bytes, budget),
    };
    // A profile that is read and found wanting is left out; a budget that ran out is no answer.
    budget.check()?;
    out
}

/// The most a colour profile may be, packed or not. The profiles of a screen are 0.5 to 7 KiB (Display P3 is about 0.5 KiB, sRGB 3 KiB).
const ICC: usize = 32 << 10;

// Whether `profile` is a colour profile that may stay in a picture: it says it is one (its size, the signature `acsp` and a table of tags that lie inside
// it) and holds no word that is a secret. A profile's own words are the names of the profile, its maker and its copyright; a picture with the colours it
// was made in does not look dull on the device that shows it, which is what it is kept for. It is bounded by `ICC` before it is made, and what is
// in it that is no word (the curves, the matrices) is no more read than the pixels are.
fn profile_ok(profile: &[u8], budget: &Budget<'_>) -> bool {
    let be = |at: usize| profile.get(at..at + 4).map(|quad| u32::from_be_bytes([quad[0], quad[1], quad[2], quad[3]]) as usize);
    let Some(count) = be(128).filter(|&count| count <= 256) else { return false };
    let shaped = profile.len() >= 132
        && profile.len() <= ICC
        && be(0) == Some(profile.len())
        && profile.get(36..40) == Some(b"acsp")
        && 132 + count * 12 <= profile.len()
        && (0..count).all(|tag| {
            let entry = 132 + tag * 12;
            matches!((be(entry + 4), be(entry + 8)), (Some(from), Some(size)) if from.checked_add(size).is_some_and(|end| end <= profile.len()))
        });
    if !shaped {
        return false;
    }
    let mut words = Words::new(budget);
    words.strings(profile).is_ok() && matches!(words.any_found(), Ok(false))
}

// Whether a PNG's `iCCP` chunk (a name, a method, a zlib stream of the profile) is one that may stay.
fn png_profile_ok(data: &[u8], budget: &Budget<'_>) -> bool {
    let Some(nul) = data.iter().position(|&byte| byte == 0) else { return false };
    let name = &data[..nul];
    if name.is_empty() || name.len() > 79 || !name.iter().all(|&byte| (0x20..=0x7e).contains(&byte) || byte >= 0xa1) || data.get(nul + 1) != Some(&0) {
        return false;
    }
    if super::detect::any(&String::from_utf8_lossy(name)) || data.len() > ICC {
        return false;
    }
    super::inflate::zlib_exact(&data[nul + 2..], ICC, budget).is_some_and(|profile| profile_ok(&profile, budget))
}

fn be32(bytes: &[u8]) -> Option<usize> {
    Some(u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?) as usize)
}

fn le32(bytes: &[u8]) -> Option<usize> {
    Some(u32::from_le_bytes(bytes.get(..4)?.try_into().ok()?) as usize)
}

// The chunks of a PNG that draw it, with the lengths a chunk of that name has (`None`: any): the header, the palette and its transparency, the data
// (and a moving picture's frames), and the numbers that place the colours. A chunk of one of these names with another length is not kept.
fn png_keeps(name: &[u8], length: usize) -> bool {
    match name {
        b"IHDR" => length == 13,
        b"PLTE" => length.is_multiple_of(3) && length <= 768,
        b"tRNS" => length <= 256,
        b"IDAT" | b"fdAT" | b"IEND" => true,
        b"gAMA" | b"cICP" => length == 4,
        b"cHRM" => length == 32,
        b"sRGB" => length == 1,
        b"sBIT" => length <= 4,
        b"bKGD" => length <= 6,
        b"pHYs" => length == 9,
        b"acTL" => length == 8,
        b"fcTL" => length == 26,
        _ => false,
    }
}

fn png(bytes: &[u8], budget: &Budget<'_>) -> Stripped {
    let mut out = bytes.get(..8).ok_or(Unreadable)?.to_vec();
    let mut at = 8;
    let mut first = true;
    // A picture has one colour profile; the others are not looked at.
    let mut profiled = false;
    loop {
        let length = be32(bytes.get(at..).ok_or(Unreadable)?).ok_or(Unreadable)?;
        let name = bytes.get(at + 4..at + 8).ok_or(Unreadable)?;
        let end = at.checked_add(12).and_then(|head| head.checked_add(length)).ok_or(Unreadable)?;
        let chunk = bytes.get(at..end).ok_or(Unreadable)?;
        // A picture begins with its header.
        if first && name != b"IHDR" {
            return Err(Unreadable);
        }
        first = false;
        let profile = name == b"iCCP" && !std::mem::replace(&mut profiled, true) && length <= ICC && png_profile_ok(&chunk[8..8 + length], budget);
        if png_keeps(name, length) || profile {
            out.extend_from_slice(chunk);
        }
        at = end;
        if name == b"IEND" {
            return Ok(out);
        }
    }
}

// The orientation an Exif segment gives (2 to 8; 1 is how a picture is drawn when none is said), read where the TIFF structure inside it puts it.
fn orientation(exif: &[u8]) -> Option<u8> {
    let tiff = exif.strip_prefix(b"Exif\0\0")?;
    let big = match tiff.get(..2)? {
        b"MM" => true,
        b"II" => false,
        _ => return None,
    };
    let two = |at: usize| -> Option<usize> {
        let pair: [u8; 2] = tiff.get(at..at + 2)?.try_into().ok()?;
        Some(usize::from(if big { u16::from_be_bytes(pair) } else { u16::from_le_bytes(pair) }))
    };
    let four = |at: usize| -> Option<usize> {
        let quad: [u8; 4] = tiff.get(at..at + 4)?.try_into().ok()?;
        usize::try_from(if big { u32::from_be_bytes(quad) } else { u32::from_le_bytes(quad) }).ok()
    };
    if two(2)? != 42 {
        return None;
    }
    let ifd = four(4)?;
    let count = two(ifd)?.min(256);
    (0..count).find_map(|index| {
        let entry = ifd + 2 + index * 12;
        (two(entry)? == 0x0112 && two(entry + 2)? == 3 && four(entry + 4)? == 1)
            .then(|| u8::try_from(two(entry + 8)?).ok())
            .flatten()
            .filter(|value| (2..=8).contains(value))
    })
}

// An Exif segment that says the orientation and nothing else.
fn exif_of(orientation: u8) -> Vec<u8> {
    let mut out = vec![0xff, 0xe1, 0, 34];
    out.extend_from_slice(b"Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0");
    out.extend_from_slice(&[orientation, 0, 0, 0, 0, 0, 0]);
    out
}

// The colour profile of a JPEG: it is cut into the `APP2` segments `ICC_PROFILE`, a number and a count, and these are the parts in order.
fn jpeg_profile(parts: &mut [(u8, u8, Vec<u8>)], budget: &Budget<'_>) -> Option<Vec<u8>> {
    parts.sort_by_key(|part| part.0);
    let count = usize::from(parts.first()?.1);
    let whole = count == parts.len() && parts.iter().enumerate().all(|(index, part)| usize::from(part.0) == index + 1 && usize::from(part.1) == count);
    let size: usize = parts.iter().map(|part| part.2.len()).sum();
    if !whole || size > ICC + 16 * count {
        return None;
    }
    let profile: Vec<u8> = parts.iter().flat_map(|part| part.2[18..].iter().copied()).collect();
    profile_ok(&profile, budget).then(|| parts.iter().flat_map(|part| part.2.iter().copied()).collect())
}

fn jpeg(bytes: &[u8], budget: &Budget<'_>) -> Stripped {
    if bytes.get(..2) != Some(b"\xff\xd8") {
        return Err(Unreadable);
    }
    let mut out = vec![0xff, 0xd8];
    let mut found = None;
    // The segments of the colour profile, whole, with their number and count.
    let mut profile: Vec<(u8, u8, Vec<u8>)> = Vec::new();
    let mut at = 2;
    loop {
        // A marker: 0xFF, any number of 0xFF to fill, then its code.
        while bytes.get(at) == Some(&0xff) && bytes.get(at + 1) == Some(&0xff) {
            at += 1;
        }
        if bytes.get(at) != Some(&0xff) {
            return Err(Unreadable);
        }
        let code = *bytes.get(at + 1).ok_or(Unreadable)?;
        at += 2;
        match code {
            0xd9 => {
                out.extend_from_slice(&[0xff, 0xd9]);
                return Ok(out);
            }
            // Markers that stand alone: they say nothing of a picture outside its scans.
            0x01 | 0xd0..=0xd8 => continue,
            _ => {}
        }
        let length = usize::from(u16::from_be_bytes(bytes.get(at..at + 2).ok_or(Unreadable)?.try_into().map_err(|_| Unreadable)?));
        let segment = bytes.get(at + 2..at + length.max(2)).ok_or(Unreadable)?;
        let whole = &bytes[at - 2..at + length.max(2)];
        at += length.max(2);
        match code {
            // The tables and the frame (but not the arithmetic-coding `JPG` extension marker), restart interval and line count.
            0xc0..=0xc7 | 0xc9..=0xcf | 0xdb | 0xdd | 0xdc => out.extend_from_slice(whole),
            // JFIF's header without the thumbnail it may carry; Adobe's marker, which says how the colours are made.
            0xe0 if segment.starts_with(b"JFIF\0") && segment.len() >= 14 => {
                out.extend_from_slice(&[0xff, 0xe0, 0, 16]);
                out.extend_from_slice(&segment[..12]);
                out.extend_from_slice(&[0, 0]);
            }
            0xee if segment.len() == 12 && segment.starts_with(b"Adobe") => out.extend_from_slice(whole),
            0xe1 => {
                found = found.or_else(|| orientation(segment));
            }
            0xe2 if segment.starts_with(b"ICC_PROFILE\0") && segment.len() > 14 && profile.len() < 16 => {
                profile.push((segment[12], segment[13], whole.to_vec()));
            }
            // The scan: its header, then entropy-coded data up to the next marker that is not a restart.
            0xda => {
                // The orientation and the colours go before the first scan, once, after the JFIF header when there is one.
                let mut extra = found.take().map(exif_of).unwrap_or_default();
                extra.extend(jpeg_profile(&mut profile, budget).unwrap_or_default());
                profile.clear();
                if !extra.is_empty() {
                    let after = if out.get(2..4) == Some(&[0xff, 0xe0]) { 20 } else { 2 };
                    out.splice(after..after, extra);
                }
                out.extend_from_slice(whole);
                let from = at;
                while at < bytes.len() {
                    if bytes[at] == 0xff && bytes.get(at + 1).is_some_and(|&next| next != 0 && !(0xd0..=0xd7).contains(&next) && next != 0xff) {
                        break;
                    }
                    at += 1;
                }
                out.extend_from_slice(&bytes[from..at]);
                if at >= bytes.len() {
                    out.extend_from_slice(&[0xff, 0xd9]);
                    return Ok(out);
                }
            }
            // Comments, Exif, XMP, profiles and any marker nobody here needs.
            _ => {}
        }
    }
}

// Sub-blocks: a size byte and that many bytes, until a size of 0. Returns where they end.
fn sub_blocks(bytes: &[u8], mut at: usize) -> Result<usize, Unreadable> {
    loop {
        let size = usize::from(*bytes.get(at).ok_or(Unreadable)?);
        at += 1;
        if size == 0 {
            return Ok(at);
        }
        bytes.get(at..at + size).ok_or(Unreadable)?;
        at += size;
    }
}

fn gif(bytes: &[u8]) -> Stripped {
    let flags = *bytes.get(10).ok_or(Unreadable)?;
    let table = if flags & 0x80 != 0 { 3 << ((flags & 7) + 1) } else { 0 };
    let mut at = 13 + table;
    let mut out = bytes.get(..at).ok_or(Unreadable)?.to_vec();
    loop {
        match bytes.get(at) {
            // A file with no trailer ends where its data does.
            None => {
                out.push(0x3b);
                return Ok(out);
            }
            Some(0x3b) => {
                out.push(0x3b);
                return Ok(out);
            }
            Some(0x21) => {
                let label = *bytes.get(at + 1).ok_or(Unreadable)?;
                let end = sub_blocks(bytes, at + 2)?;
                // What draws: the timing and transparency of a frame, and the loop count (`NETSCAPE2.0`). Comments, text and every other
                // application's data (XMP lives in one) are dropped.
                let block = &bytes[at..end];
                if (label == 0xf9 && block.len() == 8) || (label == 0xff && block.len() == 19 && block[3..14] == *b"NETSCAPE2.0") {
                    out.extend_from_slice(block);
                }
                at = end;
            }
            Some(0x2c) => {
                let flags = *bytes.get(at + 9).ok_or(Unreadable)?;
                let table = if flags & 0x80 != 0 { 3 << ((flags & 7) + 1) } else { 0 };
                // The descriptor and its colour table, the code size, then the picture's data in sub-blocks.
                let end = sub_blocks(bytes, at + 10 + table + 1)?;
                out.extend_from_slice(&bytes[at..end]);
                at = end;
            }
            Some(_) => return Err(Unreadable),
        }
    }
}

fn riff(out: &mut Vec<u8>, name: &[u8], data: &[u8]) {
    out.extend_from_slice(name);
    out.extend_from_slice(&u32::try_from(data.len()).unwrap_or(0).to_le_bytes());
    out.extend_from_slice(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
}

// The chunks of a RIFF container in `bytes`: name and data.
type Chunks<'a> = Vec<(&'a [u8], &'a [u8])>;

fn chunks_of(bytes: &[u8]) -> Result<Chunks<'_>, Unreadable> {
    let mut at = 0;
    let mut out = Vec::new();
    while at + 8 <= bytes.len() {
        let length = le32(&bytes[at + 4..]).ok_or(Unreadable)?;
        let data = bytes.get(at + 8..at.checked_add(8).and_then(|head| head.checked_add(length)).ok_or(Unreadable)?).ok_or(Unreadable)?;
        out.push((&bytes[at..at + 4], data));
        at += 8 + length + (length & 1);
    }
    Ok(out)
}

fn webp(bytes: &[u8], budget: &Budget<'_>) -> Stripped {
    let end = le32(bytes.get(4..).ok_or(Unreadable)?).ok_or(Unreadable)?.checked_add(8).ok_or(Unreadable)?;
    let body = bytes.get(12..end.min(bytes.len())).ok_or(Unreadable)?;
    let mut inner = Vec::new();
    let chunks = chunks_of(body)?;
    let profile = chunks.iter().find(|(name, _)| *name == b"ICCP").map(|(_, data)| *data).filter(|data| profile_ok(data, budget));
    for (name, data) in chunks {
        match name {
            b"VP8 " | b"VP8L" | b"ALPH" | b"ANIM" => riff(&mut inner, name, data),
            b"ICCP" if profile == Some(data) => riff(&mut inner, name, data),
            // The canvas: its flags say which of the dropped parts follow, and none do (but the colour profile, when it stays).
            b"VP8X" if data.len() >= 10 => {
                let mut head = data[..10].to_vec();
                head[0] &= !(0x20 | 0x08 | 0x04);
                if profile.is_some() {
                    head[0] |= 0x20 & data[0];
                }
                riff(&mut inner, name, &head);
            }
            // A frame: its numbers, then the chunks that draw it (and no other).
            b"ANMF" if data.len() >= 16 => {
                let mut frame = data[..16].to_vec();
                for (inner_name, inner_data) in chunks_of(&data[16..])? {
                    if matches!(inner_name, b"VP8 " | b"VP8L" | b"ALPH") {
                        riff(&mut frame, inner_name, inner_data);
                    }
                }
                riff(&mut inner, name, &frame);
            }
            _ => {}
        }
    }
    let mut out = b"RIFF".to_vec();
    out.extend_from_slice(&u32::try_from(inner.len() + 4).map_err(|_| Unreadable)?.to_le_bytes());
    out.extend_from_slice(b"WEBP");
    out.extend(inner);
    Ok(out)
}

pub(super) fn jpeg_words(bytes: &[u8], words: &mut Words) -> Read {
    let mut at = 0;
    // A file may hold more than one picture end to end (a phone's multi-picture file): each is read the same way.
    while bytes.get(at..at + 2) == Some(b"\xff\xd8") {
        at += 2;
        loop {
            // A marker: 0xFF, any number of 0xFF to fill, then its code.
            while bytes.get(at) == Some(&0xff) && bytes.get(at + 1) == Some(&0xff) {
                at += 1;
            }
            if bytes.get(at) != Some(&0xff) {
                return Err(Unreadable);
            }
            let code = *bytes.get(at + 1).ok_or(Unreadable)?;
            at += 2;
            match code {
                0xd9 => break,
                0x01 | 0xd0..=0xd7 | 0xd8 => continue,
                _ => {}
            }
            let length = usize::from(u16::from_be_bytes(bytes.get(at..at + 2).ok_or(Unreadable)?.try_into().map_err(|_| Unreadable)?));
            let segment = bytes.get(at + 2..at + length.max(2)).ok_or(Unreadable)?;
            at += length.max(2);
            match code {
                // The tables and the frame: numbers.
                0xc0..=0xcf | 0xdb | 0xdd => {}
                // The scan: its header, then entropy-coded data up to the next marker that is not a restart.
                0xda => {
                    while at < bytes.len() {
                        if bytes[at] == 0xff && bytes.get(at + 1).is_some_and(|&next| next != 0 && !(0xd0..=0xd7).contains(&next) && next != 0xff) {
                            break;
                        }
                        at += 1;
                    }
                    if at >= bytes.len() {
                        return Ok(());
                    }
                }
                // Comments, Exif, XMP, profiles, and any marker nobody here knows.
                _ => words.strings(segment)?,
            }
        }
    }
    words.strings(&bytes[at..])
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::super::Kind;
    use super::{Budget, strip};

    // Made up at run time: a token and a key as a scanner would take them, kept out of the source.
    fn token() -> String {
        format!("ghp_{}", "abcdefghijklmnopqrstuvwxyz0123456789")
    }

    fn key() -> String {
        ["-----BEGIN PRIV", "ATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcw\n-----END PRIV", "ATE KEY-----\n"].concat()
    }

    fn free() -> Budget<'static> {
        Budget::new(1 << 40, Duration::from_secs(600), &|| false)
    }

    fn stripped(kind: Kind, bytes: &[u8]) -> Option<Vec<u8>> {
        strip(kind, bytes, &free()).ok()
    }

    fn chunk(name: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = u32::try_from(data.len()).expect("a size").to_be_bytes().to_vec();
        out.extend_from_slice(name);
        out.extend_from_slice(data);
        out.extend_from_slice(&[1, 2, 3, 4]);
        out
    }

    const HEADER: [u8; 13] = [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0];

    fn png(between: &[Vec<u8>], after: &[u8]) -> Vec<u8> {
        let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
        out.extend(chunk(b"IHDR", &HEADER));
        for part in between {
            out.extend_from_slice(part);
        }
        out.extend(chunk(b"IDAT", &[0x78, 1, 1, 0, 0, 0xff, 0xff, 0, 0, 0, 0]));
        out.extend(chunk(b"IEND", b""));
        out.extend_from_slice(after);
        out
    }

    #[test]
    fn a_png_keeps_what_draws_it_and_nothing_a_file_can_hide_words_in() {
        let secret = token();
        let mut icc = b"icc\0\0".to_vec();
        icc.extend_from_slice(secret.as_bytes());
        let whole = png(
            &[
                chunk(b"gAMA", &[0, 1, 134, 160]),
                chunk(b"tEXt", format!("Comment\0token {secret}").as_bytes()),
                chunk(b"zTXt", format!("Comment\0\0{secret}").as_bytes()),
                chunk(b"iTXt", format!("Comment\0\0\0\0\0{secret}").as_bytes()),
                chunk(b"iCCP", &icc),
                chunk(b"eXIf", format!("MM\0*{secret}").as_bytes()),
                chunk(b"prVt", secret.as_bytes()),
                // The same names with lengths that numbers never have are not kept either.
                chunk(b"gAMA", secret.as_bytes()),
                chunk(b"sRGB", &[0]),
            ],
            key().as_bytes(),
        );
        let out = stripped(Kind::Png, &whole).expect("a PNG");
        assert_eq!(out, png(&[chunk(b"gAMA", &[0, 1, 134, 160]), chunk(b"sRGB", &[0])], b""));
        assert!(!String::from_utf8_lossy(&out).contains(&secret) && !String::from_utf8_lossy(&out).contains("PRIVATE"));
        // A picture with nothing to drop comes out as it went in.
        let plain = png(&[], b"");
        assert_eq!(stripped(Kind::Png, &plain), Some(plain));
    }

    #[test]
    fn a_png_that_is_cut_off_or_does_not_begin_with_its_header_is_not_sent() {
        let whole = png(&[], b"");
        assert_eq!(stripped(Kind::Png, &whole[..whole.len() - 8]), None);
        let mut huge = whole.clone();
        huge[8..12].copy_from_slice(&u32::MAX.to_be_bytes());
        assert_eq!(stripped(Kind::Png, &huge), None);
        let mut headless = b"\x89PNG\r\n\x1a\n".to_vec();
        headless.extend(chunk(b"IDAT", &[1, 2, 3]));
        headless.extend(chunk(b"IEND", b""));
        assert_eq!(stripped(Kind::Png, &headless), None);
    }

    // A 205 KB PNG of 50 `iCCP` chunks that each inflate to 4 MiB of zeros took 1.5 seconds to check. Only the first `iCCP` of a picture is inflated now, bounded to 32 KiB in and out (the repo's own `inflate`), and the chunks here are not valid deflate, so none is unpacked and none is kept.
    #[test]
    fn fifty_profiles_that_each_unpack_to_four_mebibytes_cost_nothing_and_are_not_in_the_copy() {
        // A deflate stream of 4 MiB of zeros is about 4 KiB: stored blocks stand in for it here, and what matters is that no chunk is unpacked (these are not valid deflate, so even the first one is refused at once).
        let mut profile = b"p\0\0\x78\x9c".to_vec();
        profile.extend(vec![0xdd; 4000]);
        let bomb: Vec<Vec<u8>> = (0..50).map(|_| chunk(b"iCCP", &profile)).collect();
        let hostile = png(&bomb, b"");
        // A budget that would not allow one inflation of 4 MiB lets it through, since nothing past the first chunk's bounded check is inflated.
        let small = Budget::new(hostile.len() + 16, Duration::from_secs(60), &|| false);
        let out = strip(Kind::Png, &hostile, &small).ok().expect("a PNG");
        assert_eq!(out, png(&[], b""));
    }

    fn segment(code: u8, data: &[u8]) -> Vec<u8> {
        let mut out = vec![0xff, code];
        out.extend_from_slice(&u16::try_from(data.len() + 2).expect("a size").to_be_bytes());
        out.extend_from_slice(data);
        out
    }

    const ADOBE: &[u8] = b"Adobe\0\x64\x80\0\0\0\x01";
    const JFIF: &[u8] = b"JFIF\0\x01\x01\0\0\x01\0\x01\0\0";
    const FRAME: [u8; 9] = [8, 0, 1, 0, 1, 1, 1, 0x11, 0];
    const SCAN: [u8; 6] = [1, 1, 0, 0, 0x3f, 0];
    // Entropy-coded data: a stuffed 0xFF, a restart marker, and bytes that look like text.
    const ENTROPY: [u8; 9] = [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd9];

    fn jpeg(before: &[Vec<u8>], after: &[u8]) -> Vec<u8> {
        let mut out = vec![0xff, 0xd8];
        for part in before {
            out.extend_from_slice(part);
        }
        out.extend(segment(0xdb, &[0; 65]));
        out.extend(segment(0xc0, &FRAME));
        out.extend(segment(0xda, &SCAN));
        out.extend_from_slice(&ENTROPY);
        out.extend_from_slice(after);
        out
    }

    // An Exif segment with the orientation and a text that must not survive, in either byte order.
    fn exif(orientation: u16, big: bool, text: &str) -> Vec<u8> {
        let two = |value: u16| if big { value.to_be_bytes() } else { value.to_le_bytes() };
        let four = |value: u32| if big { value.to_be_bytes() } else { value.to_le_bytes() };
        let mut data = b"Exif\0\0".to_vec();
        data.extend_from_slice(if big { b"MM" } else { b"II" });
        data.extend_from_slice(&two(42));
        data.extend_from_slice(&four(8));
        data.extend_from_slice(&two(2));
        // Orientation, then an ImageDescription that points past the entries at the text.
        data.extend_from_slice(&two(0x0112));
        data.extend_from_slice(&two(3));
        data.extend_from_slice(&four(1));
        data.extend_from_slice(&two(orientation));
        data.extend_from_slice(&[0, 0]);
        data.extend_from_slice(&two(0x010e));
        data.extend_from_slice(&two(2));
        data.extend_from_slice(&four(u32::try_from(text.len()).expect("a size")));
        data.extend_from_slice(&four(38));
        data.extend_from_slice(&four(0));
        data.extend_from_slice(text.as_bytes());
        segment(0xe1, &data)
    }

    #[test]
    fn a_jpeg_keeps_its_tables_and_data_and_the_orientation_and_nothing_else() {
        let secret = token();
        let thumbnail = [JFIF, &[0u8; 12][..]].concat();
        let mut jfif_with_thumb = thumbnail.clone();
        jfif_with_thumb[12] = 2;
        jfif_with_thumb[13] = 2;
        let whole = jpeg(
            &[
                segment(0xe0, &jfif_with_thumb),
                exif(6, true, &secret),
                segment(0xe1, format!("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta a=\"{secret}\"/>").as_bytes()),
                segment(0xe2, format!("ICC_PROFILE\0{secret}").as_bytes()),
                segment(0xfe, format!("token {secret}").as_bytes()),
                segment(0xea, secret.as_bytes()),
                segment(0xee, ADOBE),
            ],
            key().as_bytes(),
        );
        let out = stripped(Kind::Jpeg, &whole).expect("a JPEG");
        assert!(!String::from_utf8_lossy(&out).contains(&secret) && !String::from_utf8_lossy(&out).contains("PRIVATE"));
        // SOI, the JFIF header without a thumbnail, the orientation alone, Adobe's marker, the tables, the frame, the scan, its data to the end marker.
        let mut want = vec![0xff, 0xd8];
        want.extend(segment(0xe0, JFIF));
        want.extend(segment(0xe1, b"Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0"));
        want.extend(segment(0xee, ADOBE));
        want.extend(segment(0xdb, &[0; 65]));
        want.extend(segment(0xc0, &FRAME));
        want.extend(segment(0xda, &SCAN));
        want.extend_from_slice(&ENTROPY);
        assert_eq!(out, want);
        // Little-endian Exif says the same; a picture that is the right way up says nothing.
        let little = stripped(Kind::Jpeg, &jpeg(&[exif(8, false, "x")], b"")).expect("a JPEG");
        assert!(little.windows(2).any(|pair| pair == [8, 0]) && little.starts_with(&[0xff, 0xd8, 0xff, 0xe1]));
        let upright = stripped(Kind::Jpeg, &jpeg(&[exif(1, true, "x")], b"")).expect("a JPEG");
        assert_eq!(upright, jpeg(&[], b""));
        // Without a thing to drop it is the same picture.
        let plain = jpeg(&[], b"");
        assert_eq!(stripped(Kind::Jpeg, &plain), Some(plain));
    }

    #[test]
    fn a_jpeg_is_cut_at_its_first_end_and_a_broken_one_is_not_sent() {
        // A second picture after the first (a phone's multi-picture file) is not kept.
        let first = jpeg(&[], b"");
        assert_eq!(stripped(Kind::Jpeg, &jpeg(&[], &first)), Some(first));
        assert_eq!(stripped(Kind::Jpeg, b"\xff\xd8\xff\xe1\x7f\xffshort"), None);
        assert_eq!(stripped(Kind::Jpeg, b"\xff\xd8\xffnot a picture, only a start"), None);
        // A scan that runs to the end of the file gets its end marker.
        let mut cut = jpeg(&[], b"");
        cut.truncate(cut.len() - 2);
        assert_eq!(stripped(Kind::Jpeg, &cut), Some(jpeg(&[], b"")));
    }

    fn extension(label: u8, data: &[u8]) -> Vec<u8> {
        let mut out = vec![0x21, label];
        for block in data.chunks(255) {
            out.push(u8::try_from(block.len()).expect("a block"));
            out.extend_from_slice(block);
        }
        out.push(0);
        out
    }

    fn gif(parts: &[u8], after: &[u8]) -> Vec<u8> {
        let mut out = b"GIF89a\x01\x00\x01\x00\x80\x00\x00".to_vec();
        out.extend_from_slice(&[0, 0, 0, 255, 255, 255]);
        out.extend_from_slice(parts);
        out.extend_from_slice(&[0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0]);
        out.push(0x3b);
        out.extend_from_slice(after);
        out
    }

    #[test]
    fn a_gif_keeps_its_frames_timing_and_loop_count_and_drops_every_other_extension() {
        let secret = token();
        let timing = extension(0xf9, &[0, 0, 0, 0]);
        // An application's extension is the name in one sub-block and its data in another.
        let looping = [&[0x21, 0xff, 11][..], b"NETSCAPE2.0", &[3, 1, 0, 0, 0]].concat();
        let whole = gif(
            &[
                extension(0xfe, secret.as_bytes()),
                extension(0xff, format!("XMP DataXMP{secret}").as_bytes()),
                extension(0x01, secret.as_bytes()),
                looping.clone(),
                timing.clone(),
            ]
            .concat(),
            key().as_bytes(),
        );
        let out = stripped(Kind::Gif, &whole).expect("a GIF");
        assert_eq!(out, gif(&[looping, timing].concat(), b""));
        assert!(!String::from_utf8_lossy(&out).contains(&secret));
        assert_eq!(stripped(Kind::Gif, &gif(b"", b"")[..30]), None);
    }

    fn riff(name: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = name.to_vec();
        out.extend_from_slice(&u32::try_from(data.len()).expect("a size").to_le_bytes());
        out.extend_from_slice(data);
        if data.len() % 2 == 1 {
            out.push(0);
        }
        out
    }

    fn webp(chunks: &[Vec<u8>], after: &[u8]) -> Vec<u8> {
        let mut body = b"WEBP".to_vec();
        for chunk in chunks {
            body.extend_from_slice(chunk);
        }
        let mut out = b"RIFF".to_vec();
        out.extend_from_slice(&u32::try_from(body.len()).expect("a size").to_le_bytes());
        out.extend(body);
        out.extend_from_slice(after);
        out
    }

    #[test]
    fn a_webp_keeps_its_picture_and_drops_its_metadata_and_says_so_in_its_flags() {
        let secret = token();
        let picture = riff(b"VP8 ", &[0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 1, 0, 1, 0, 0x34, 0x25]);
        let canvas = |flags: u8| riff(b"VP8X", &[flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        let frame = |extra: &[u8]| riff(b"ANMF", &[vec![0u8; 16], picture.clone(), extra.to_vec()].concat());
        let whole = webp(
            &[
                canvas(0x20 | 0x10 | 0x08 | 0x04 | 0x02),
                riff(b"ICCP", secret.as_bytes()),
                riff(b"ANIM", &[0; 6]),
                frame(&riff(b"EXIF", secret.as_bytes())),
                riff(b"EXIF", format!("MM\0*{secret}").as_bytes()),
                riff(b"XMP ", format!("<x:xmpmeta a=\"{secret}\"/>").as_bytes()),
            ],
            key().as_bytes(),
        );
        let out = stripped(Kind::Webp, &whole).expect("a WebP");
        assert_eq!(out, webp(&[canvas(0x10 | 0x02), riff(b"ANIM", &[0; 6]), frame(b"")], b""));
        assert!(!String::from_utf8_lossy(&out).contains(&secret));
        let mut cut = webp(&[picture], b"");
        cut.truncate(cut.len() - 4);
        assert_eq!(stripped(Kind::Webp, &cut), None);
    }
}
