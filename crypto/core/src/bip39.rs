//! Recovery words (crypto objects spec, rule 30): 32 bytes of entropy as BIP-0039's 24 English words, and back. The words index the list by
//! secret values, so every lookup compares against every entry and selects without branching on what it finds (Security considerations).

use alloc::string::String;
use alloc::vec::Vec;

use subtle::{Choice, ConditionallySelectable as _, ConstantTimeEq as _, ConstantTimeGreater as _};
use zeroize::{Zeroize as _, Zeroizing};

use crate::error::{Code, Result};
use crate::hash::sha256;
use crate::secret::Secret;

/// BIP-0039's English list, whose SHA-256 the spec gives; NOTICE carries its licence.
const ENGLISH: &str = include_str!("bip39-english.txt");
/// How many words the list has.
const WORDS: usize = 2048;
/// The longest word of the list, in bytes.
const WORD_MAX: usize = 8;
/// How many words recovery entropy makes.
pub const WORD_COUNT: usize = 24;
/// The words in their padded slots, each followed by a separator.
const PADDED_LEN: usize = WORD_COUNT * (WORD_MAX + 1);
/// The length of recovery entropy.
pub const ENTROPY_LEN: usize = 32;

/// The list as one 64-bit value per word: its bytes, big-endian, padded with zeros, which no word holds.
fn table() -> Result<Vec<u64>> {
    let table: Vec<u64> = ENGLISH.split('\n').filter(|word| !word.is_empty()).map(pack).collect::<Option<_>>().ok_or(Code::Internal)?;
    if table.len() == WORDS { Ok(table) } else { Err(Code::Internal) }
}

/// A word's bytes as one 64-bit value, or `None` for a word longer than any on the list.
fn pack(word: &str) -> Option<u64> {
    let mut padded = [0u8; WORD_MAX];
    padded.get_mut(..word.len())?.copy_from_slice(word.as_bytes());
    Some(u64::from_be_bytes(padded))
}

/// The 24 words of `entropy`: the entropy and the first byte of its SHA-256, 264 bits, cut into 24 groups of 11 bits, most significant first,
/// each naming a word; lowercase, joined by single spaces.
///
/// # Errors
/// [`Code::Internal`] if `entropy` isn't 32 bytes.
pub fn words(entropy: &[u8]) -> Result<Zeroizing<String>> {
    if entropy.len() != ENTROPY_LEN {
        return Err(Code::Internal);
    }
    let table = table()?;
    let mut bits = Zeroizing::new([0u8; ENTROPY_LEN + 1]);
    bits.get_mut(..ENTROPY_LEN).ok_or(Code::Internal)?.copy_from_slice(entropy);
    *bits.last_mut().ok_or(Code::Internal)? = *sha256(entropy).first().ok_or(Code::Internal)?;
    // Each word in a slot of WORD_MAX bytes padded with zeros, then a space after every word but the last.
    let mut padded = Zeroizing::new([0u8; PADDED_LEN]);
    for group in 0..WORD_COUNT {
        let index = group_index(&bits, group)?;
        let mut word = 0u64;
        for (position, entry) in table.iter().enumerate() {
            let here = u16::try_from(position).map_err(|_| Code::Internal)?.ct_eq(&index);
            word.conditional_assign(entry, here);
        }
        let start = group.checked_mul(WORD_MAX.saturating_add(1)).ok_or(Code::Internal)?;
        let slot = padded.get_mut(start..start.saturating_add(WORD_MAX)).ok_or(Code::Internal)?;
        slot.copy_from_slice(&word.to_be_bytes());
        word.zeroize();
        if group.saturating_add(1) < WORD_COUNT {
            *padded.get_mut(start.saturating_add(WORD_MAX)).ok_or(Code::Internal)? = b' ';
        }
    }
    // Moves every non-zero byte to its place in the joined words, touching every slot of the output for every byte, so neither the time nor
    // the memory touched depends on where the padding was: each word's length stays as secret as the word.
    let mut joined = Zeroizing::new([0u8; PADDED_LEN]);
    let mut length = 0u16;
    for byte in padded.iter() {
        let kept = !byte.ct_eq(&0);
        for (place, out) in joined.iter_mut().enumerate() {
            let here = u16::try_from(place).map_err(|_| Code::Internal)?.ct_eq(&length) & kept;
            out.conditional_assign(byte, here);
        }
        length = length.wrapping_add(u16::from(kept.unwrap_u8()));
    }
    let used = joined.get(..usize::from(length)).ok_or(Code::Internal)?;
    // No character of the list is above ASCII, so the bytes are the text.
    Ok(Zeroizing::new(String::from(core::str::from_utf8(used).map_err(|_| Code::Internal)?)))
}

/// The 11-bit group `group` of `bits`, most significant first.
fn group_index(bits: &[u8; ENTROPY_LEN + 1], group: usize) -> Result<u16> {
    let start = group.checked_mul(11).ok_or(Code::Internal)?;
    let mut index = 0u16;
    for offset in 0..11 {
        let bit = start.checked_add(offset).ok_or(Code::Internal)?;
        let byte = bits.get(bit.checked_div(8).ok_or(Code::Internal)?).ok_or(Code::Internal)?;
        let shift = 7usize.checked_sub(bit.checked_rem(8).ok_or(Code::Internal)?).ok_or(Code::Internal)?;
        index = index.checked_shl(1).ok_or(Code::Internal)? | u16::from(byte.checked_shr(u32::try_from(shift).map_err(|_| Code::Internal)?).unwrap_or(0) & 1);
    }
    Ok(index)
}

/// The entropy recovery words stand for, refusing in this order: a count other than 24 when split on single spaces, `wrong_word_count`; a
/// word not on the list, `unknown_word`; a checksum byte that doesn't match, `bad_checksum`. Normalizing what the person typed is the app's.
///
/// # Errors
/// As above.
pub fn entropy(text: &str) -> Result<Secret<ENTROPY_LEN>> {
    let words: Vec<&str> = text.split(' ').collect();
    if words.len() != WORD_COUNT {
        return Err(Code::WrongWordCount);
    }
    let table = table()?;
    let mut all_found = Choice::from(1);
    let mut indices = Zeroizing::new([0u16; WORD_COUNT]);
    for (word, slot) in words.iter().zip(indices.iter_mut()) {
        let (found, index) = lookup(&table, word)?;
        all_found &= found;
        *slot = index;
    }
    if !bool::from(all_found) {
        return Err(Code::UnknownWord);
    }
    let mut bits = Zeroizing::new([0u8; ENTROPY_LEN + 1]);
    for (group, index) in indices.iter().enumerate() {
        let start = group.checked_mul(11).ok_or(Code::Internal)?;
        for offset in 0..11u32 {
            let bit = start.checked_add(usize::try_from(offset).map_err(|_| Code::Internal)?).ok_or(Code::Internal)?;
            let value = u8::try_from(index.checked_shr(10u32.checked_sub(offset).ok_or(Code::Internal)?).unwrap_or(0) & 1).map_err(|_| Code::Internal)?;
            let byte = bits.get_mut(bit.checked_div(8).ok_or(Code::Internal)?).ok_or(Code::Internal)?;
            let shift = 7u32.checked_sub(u32::try_from(bit.checked_rem(8).ok_or(Code::Internal)?).map_err(|_| Code::Internal)?).ok_or(Code::Internal)?;
            *byte |= value.checked_shl(shift).unwrap_or(0);
        }
    }
    let entropy = Secret::copy_from(bits.get(..ENTROPY_LEN).ok_or(Code::Internal)?)?;
    let checksum = bits.last().copied().ok_or(Code::Internal)?;
    if sha256(entropy.expose()).first() != Some(&checksum) {
        return Err(Code::BadChecksum);
    }
    Ok(entropy)
}

/// Whether `word` is on the list, and its index if it is, from a pass over every entry. Only `a` to `z` can spell a word: any other byte,
/// a NUL above all, which packing would read as padding, makes the word unknown.
fn lookup(table: &[u64], word: &str) -> Result<(Choice, u16)> {
    // A word longer than any on the list matches nothing; packing it as all zeros, which no entry is, keeps the pass the same.
    let mut packed = Zeroizing::new(pack(word).unwrap_or(0));
    let mut letters = Choice::from(1);
    for byte in word.bytes() {
        letters &= !byte.wrapping_sub(b'a').ct_gt(&25);
    }
    let mut found = Choice::from(0);
    let mut index = 0u16;
    for (position, entry) in table.iter().enumerate() {
        let here = packed.ct_eq(entry);
        found |= here;
        index.conditional_assign(&u16::try_from(position).map_err(|_| Code::Internal)?, here);
    }
    packed.zeroize();
    Ok((found & letters, index))
}

#[cfg(test)]
mod tests {
    use super::{ENGLISH, entropy, words};
    use crate::hash::sha256;

    #[test]
    fn the_list_is_bip39s() {
        let expected = [
            0x2f, 0x5e, 0xed, 0x53, 0xa4, 0x72, 0x7b, 0x4b, 0xf8, 0x88, 0x0d, 0x8f, 0x3f, 0x19, 0x9e, 0xfc, 0x90, 0xe5, 0x85, 0x03, 0x64, 0x6d, 0x9f, 0xf8,
            0xef, 0xf3, 0xa2, 0xed, 0x3b, 0x24, 0xdb, 0xda,
        ];
        assert_eq!(sha256(ENGLISH.as_bytes()), expected);
    }

    #[test]
    fn words_round_trip() {
        let source = [0x7fu8; 32];
        let text = words(&source).map(|text| alloc::string::String::from(text.as_str()));
        let back = text.as_deref().map_err(|code| *code).and_then(entropy).map(|secret| secret.expose().to_vec());
        assert_eq!(back, Ok(source.to_vec()));
    }
}
