//! DEFLATE (RFC 1951) and the zlib wrapper around it (RFC 1950), enough to read what a picture, a PDF or an Office file packs its words in. It
//! never writes outside what it was given, stops at a cap and says `None` for anything malformed, so a file that cannot be read is a file that
//! cannot be vouched for. Written out here rather than taken from a crate because the host's core takes none for it: a crate would ship on every
//! platform the core does.

use super::budget::Budget;

struct Bits<'a> {
    data: &'a [u8],
    at: usize,
    hold: u32,
    held: u32,
}

impl Bits<'_> {
    fn take(&mut self, count: u32) -> Option<u32> {
        while self.held < count {
            self.hold |= u32::from(*self.data.get(self.at)?) << self.held;
            self.at += 1;
            self.held += 8;
        }
        let out = self.hold & ((1u32 << count) - 1);
        self.hold >>= count;
        self.held -= count;
        Some(out)
    }
}

// A canonical Huffman code, decoded a bit at a time (the way zlib's own `puff` does): how many codes have each length, and the symbols in order.
struct Code {
    counts: [u16; 16],
    symbols: Vec<u16>,
}

impl Code {
    fn new(lengths: &[u8]) -> Option<Self> {
        let mut counts = [0u16; 16];
        for &length in lengths {
            counts[usize::from(length)] += 1;
        }
        // Over-subscribed codes are malformed; incomplete ones are allowed (a single distance code is).
        let mut left = 1i32;
        for &count in &counts[1..16] {
            left = (left << 1) - i32::from(count);
            if left < 0 {
                return None;
            }
        }
        let mut offsets = [0u16; 16];
        for length in 1..15 {
            offsets[length + 1] = offsets[length] + counts[length];
        }
        let mut symbols = vec![0u16; lengths.len()];
        for (symbol, &length) in lengths.iter().enumerate() {
            if length != 0 {
                symbols[usize::from(offsets[usize::from(length)])] = u16::try_from(symbol).ok()?;
                offsets[usize::from(length)] += 1;
            }
        }
        Some(Self { counts, symbols })
    }

    fn decode(&self, bits: &mut Bits<'_>) -> Option<u16> {
        let (mut code, mut first, mut index) = (0i32, 0i32, 0i32);
        for length in 1..16 {
            code |= i32::try_from(bits.take(1)?).ok()?;
            let count = i32::from(self.counts[length]);
            if code - count < first {
                return self.symbols.get(usize::try_from(index + (code - first)).ok()?).copied();
            }
            index += count;
            first = (first + count) << 1;
            code <<= 1;
        }
        None
    }
}

const LENGTH_BASE: [u16; 29] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA: [u8; 29] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DISTANCE_BASE: [u16; 30] =
    [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DISTANCE_EXTRA: [u8; 30] = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

fn fixed() -> Option<(Code, Code)> {
    let mut lengths = [0u8; 288];
    for (symbol, length) in lengths.iter_mut().enumerate() {
        *length = match symbol {
            0..=143 => 8,
            144..=255 => 9,
            256..=279 => 7,
            _ => 8,
        };
    }
    Some((Code::new(&lengths)?, Code::new(&[5u8; 30])?))
}

fn dynamic(bits: &mut Bits<'_>) -> Option<(Code, Code)> {
    const ORDER: [usize; 19] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
    let literals = usize::try_from(bits.take(5)?).ok()? + 257;
    let distances = usize::try_from(bits.take(5)?).ok()? + 1;
    let lengths = usize::try_from(bits.take(4)?).ok()? + 4;
    if literals > 286 || distances > 30 {
        return None;
    }
    let mut table = [0u8; 19];
    for &slot in ORDER.iter().take(lengths) {
        table[slot] = u8::try_from(bits.take(3)?).ok()?;
    }
    let lengths_code = Code::new(&table)?;
    let mut all = vec![0u8; literals + distances];
    let mut at = 0;
    while at < all.len() {
        let symbol = lengths_code.decode(bits)?;
        if symbol < 16 {
            all[at] = u8::try_from(symbol).ok()?;
            at += 1;
            continue;
        }
        let (value, repeat) = match symbol {
            16 => (*all.get(at.checked_sub(1)?)?, 3 + bits.take(2)?),
            17 => (0, 3 + bits.take(3)?),
            _ => (0, 11 + bits.take(7)?),
        };
        let repeat = usize::try_from(repeat).ok()?;
        if at + repeat > all.len() {
            return None;
        }
        all[at..at + repeat].fill(value);
        at += repeat;
    }
    if all[256] == 0 {
        return None;
    }
    Some((Code::new(&all[..literals])?, Code::new(&all[literals..])?))
}

/// The bytes of a raw DEFLATE stream and how many input bytes it used, or `None` when it is malformed, runs out, would make more than `cap` bytes, or
/// costs more than the check's `budget` has left (what it makes is charged as it is made, so a stream that unpacks to a great deal is stopped on the way).
pub fn raw(data: &[u8], cap: usize, budget: &Budget<'_>) -> Option<(Vec<u8>, usize)> {
    let (out, used, _) = run(data, cap, budget, true)?;
    Some((out, used))
}

/// How many bytes a raw DEFLATE stream makes, with none of them kept (only the 32 KiB that a match may reach back over): the answer is `None` as for
/// [`raw`]. A stream is measured so, to say that it is no bomb, when its bytes are of no use to the one that measures it.
pub fn measure(data: &[u8], cap: usize, budget: &Budget<'_>) -> Option<usize> {
    run(data, cap, budget, false).map(|(_, _, made)| made)
}

/// The window a match reaches back over, and how much of the output is held, when it is not kept, before it is cut back to the window.
const WINDOW: usize = 1 << 15;
const HELD: usize = 1 << 17;

// What `raw` and `measure` are: the output (the whole of it when `keep`, else its last window), the input used, and how many bytes the stream made.
fn run(data: &[u8], cap: usize, budget: &Budget<'_>, keep: bool) -> Option<(Vec<u8>, usize, usize)> {
    let mut bits = Bits { data, at: 0, hold: 0, held: 0 };
    let mut out: Vec<u8> = Vec::new();
    // What was cut off the front of `out` (always nothing when it is kept), and how much of what was made has been charged.
    let mut cut = 0;
    let mut charged = 0;
    loop {
        // The work of a block, charged before the next one: its input and what it made.
        budget.charge(cut + out.len() - charged + 8).ok()?;
        charged = cut + out.len();
        let last = bits.take(1)? == 1;
        match bits.take(2)? {
            0 => {
                bits.hold = 0;
                bits.held = 0;
                let header = data.get(bits.at..bits.at + 4)?;
                let (length, inverse) = (usize::from(u16::from_le_bytes([header[0], header[1]])), u16::from_le_bytes([header[2], header[3]]));
                if inverse != !u16::try_from(length).ok()? || cut + out.len() + length > cap {
                    return None;
                }
                out.extend_from_slice(data.get(bits.at + 4..bits.at + 4 + length)?);
                bits.at += 4 + length;
            }
            kind @ (1 | 2) => {
                let (literals, distances) = if kind == 1 { fixed()? } else { dynamic(&mut bits)? };
                loop {
                    if cut + out.len() - charged >= 1 << 16 {
                        budget.charge(cut + out.len() - charged).ok()?;
                        charged = cut + out.len();
                    }
                    if !keep && out.len() >= HELD {
                        let gone = out.len() - WINDOW;
                        out.drain(..gone);
                        cut += gone;
                    }
                    let symbol = usize::from(literals.decode(&mut bits)?);
                    if symbol < 256 {
                        if cut + out.len() >= cap {
                            return None;
                        }
                        out.push(u8::try_from(symbol).ok()?);
                    } else if symbol == 256 {
                        break;
                    } else {
                        let symbol = symbol - 257;
                        let length = usize::from(*LENGTH_BASE.get(symbol)?) + usize::try_from(bits.take(u32::from(LENGTH_EXTRA[symbol]))?).ok()?;
                        let slot = usize::from(distances.decode(&mut bits)?);
                        let distance = usize::from(*DISTANCE_BASE.get(slot)?) + usize::try_from(bits.take(u32::from(DISTANCE_EXTRA[slot]))?).ok()?;
                        if distance > out.len() || cut + out.len() + length > cap {
                            return None;
                        }
                        for _ in 0..length {
                            out.push(out[out.len() - distance]);
                        }
                    }
                }
            }
            _ => return None,
        }
        if last {
            budget.charge(cut + out.len() - charged + bits.at).ok()?;
            let made = cut + out.len();
            return Some((out, bits.at, made));
        }
    }
}

/// The bytes inside a zlib wrapper (two header bytes, the stream, a checksum that is not checked), or `None` as for [`raw`].
pub fn zlib(data: &[u8], cap: usize, budget: &Budget<'_>) -> Option<Vec<u8>> {
    let (&method, &flags) = (data.first()?, data.get(1)?);
    if method & 0x0f != 8 || (u16::from(method) * 256 + u16::from(flags)) % 31 != 0 || flags & 0x20 != 0 {
        return None;
    }
    raw(&data[2..], cap, budget).map(|(bytes, _)| bytes)
}

/// How many bytes a zlib stream makes, as [`measure`] says of a raw one (`None` as for [`zlib`]).
pub fn zlib_size(data: &[u8], cap: usize, budget: &Budget<'_>) -> Option<usize> {
    let (&method, &flags) = (data.first()?, data.get(1)?);
    if method & 0x0f != 8 || (u16::from(method) * 256 + u16::from(flags)) % 31 != 0 || flags & 0x20 != 0 {
        return None;
    }
    measure(&data[2..], cap, budget)
}

/// The bytes of a zlib stream (header, deflate stream and its 4-byte checksum, which is not checked) that fills `data` exactly, or `None`: as [`zlib`], and
/// also when anything stands after the stream, which no reader of it would read.
pub fn zlib_exact(data: &[u8], cap: usize, budget: &Budget<'_>) -> Option<Vec<u8>> {
    let (&method, &flags) = (data.first()?, data.get(1)?);
    if method & 0x0f != 8 || (u16::from(method) * 256 + u16::from(flags)) % 31 != 0 || flags & 0x20 != 0 {
        return None;
    }
    let (bytes, used) = raw(&data[2..], cap, budget)?;
    (data.len() == 2 + used + 4).then_some(bytes)
}

#[cfg(test)]
pub(super) mod tests {
    use std::time::Duration;

    use super::{Budget, raw, zlib, zlib_size};

    pub fn free() -> Budget<'static> {
        Budget::new(1 << 40, Duration::from_secs(600), &|| false)
    }

    /// A zlib stream that stores `data` uncompressed, one block at a time: a way to make a compressed stream without a compressor.
    pub fn stored(data: &[u8]) -> Vec<u8> {
        let mut out = vec![0x78, 0x01];
        let mut blocks = data.chunks(60_000).peekable();
        if blocks.peek().is_none() {
            out.extend_from_slice(&[1, 0, 0, 0xff, 0xff]);
        }
        while let Some(block) = blocks.next() {
            let length = u16::try_from(block.len()).expect("a block");
            out.push(u8::from(blocks.peek().is_none()));
            out.extend_from_slice(&length.to_le_bytes());
            out.extend_from_slice(&(!length).to_le_bytes());
            out.extend_from_slice(block);
        }
        out.extend_from_slice(&[0, 0, 0, 0]);
        out
    }

    /// A zlib stream of `count` zero bytes (at least 1) in a few bytes: a literal and then the longest match of the fixed codes, over and over. What a
    /// decompression bomb is made of, written out without a compressor.
    pub fn zeros(count: usize) -> Vec<u8> {
        let mut bits: Vec<bool> = Vec::new();
        // The code of a symbol is packed from its most significant bit; the three bits of a block's header from the least significant.
        let mut put = |value: u32, length: u32, most_first: bool| {
            for index in 0..length {
                let at = if most_first { length - 1 - index } else { index };
                bits.push(value >> at & 1 == 1);
            }
        };
        put(1, 1, false);
        put(1, 2, false);
        // A literal 0: the 8-bit code 0x30.
        put(0x30, 8, true);
        let mut made = 1;
        while made < count {
            let run = (count - made).min(258);
            if run < 3 {
                put(0x30, 8, true);
                made += 1;
            } else {
                // Length 258 is symbol 285 (the 8-bit code 0xC5); the lengths 3 to 10 are symbols 257 to 264 (7-bit codes 1 to 8). Anything between
                // takes a shorter run of 3 now and the rest on the next turn.
                let run = if run == 258 { 258 } else { run.min(10) };
                if run == 258 {
                    put(0xc5, 8, true);
                } else {
                    put(u32::try_from(run).expect("a run") - 2, 7, true);
                }
                // Distance 1: the 5-bit code 0.
                put(0, 5, true);
                made += run;
            }
        }
        // The end of the block: symbol 256, seven zero bits.
        put(0, 7, true);
        let mut out = vec![0x78, 0x01];
        out.extend(bits.chunks(8).map(|byte| byte.iter().enumerate().fold(0u8, |acc, (at, &bit)| acc | (u8::from(bit) << at))));
        out.extend_from_slice(&[0, 0, 0, 0]);
        out
    }

    /// A zlib stream of `head` and then `count` more of its last byte, which must be 0 here (a match at distance 1 repeats the byte before it): the
    /// bytes of `head` as the fixed codes' literals, and the rest as the longest matches. A file's real bytes followed by a great deal of padding, as a
    /// font program with a tail of nothing, written out without a compressor.
    pub fn literals_then_zeros(head: &[u8], count: usize) -> Vec<u8> {
        assert!(count == 0 || head.last() == Some(&0), "the padding repeats the last byte");
        let mut bits: Vec<bool> = Vec::new();
        let mut put = |value: u32, length: u32, most_first: bool| {
            for index in 0..length {
                let at = if most_first { length - 1 - index } else { index };
                bits.push(value >> at & 1 == 1);
            }
        };
        put(1, 1, false);
        put(1, 2, false);
        for &byte in head {
            if byte < 144 {
                put(0x30 + u32::from(byte), 8, true);
            } else {
                put(0x190 + u32::from(byte) - 144, 9, true);
            }
        }
        let mut made = 0;
        while made < count {
            let run = (count - made).min(258);
            if run < 3 {
                put(0x30, 8, true);
                made += 1;
            } else {
                let run = if run == 258 { 258 } else { run.min(10) };
                if run == 258 {
                    put(0xc5, 8, true);
                } else {
                    put(u32::try_from(run).expect("a run") - 2, 7, true);
                }
                put(0, 5, true);
                made += run;
            }
        }
        put(0, 7, true);
        let mut out = vec![0x78, 0x01];
        out.extend(bits.chunks(8).map(|byte| byte.iter().enumerate().fold(0u8, |acc, (at, &bit)| acc | (u8::from(bit) << at))));
        out.extend_from_slice(&[0, 0, 0, 0]);
        out
    }

    // Made by Python's zlib: a dynamic-code block (`level 9` of a repeated line), a block with the fixed codes, and a longer dynamic one.
    const DYNAMIC: &str = "78daedccbb0d80300c05c055de004cc032287f073b76249282ede9a1a54c73e5511231d0db0d0ef156d76a80170b0ccb189430afe9045c35ee18c64951a81fce879872a17ab234b5fe0d57bbda3fdb0741fefea1";
    const FIXED: &str = "78014bcbac484d51c8284d4bcb4dcc5348cac94fced65148c31404002ff50ecd";
    const LONGER: &str = "78da4d575b721c370cbcca1e610810afe36c922d2765f951b292f3871c7453fe5a6a088260a3d180be3cbf7d7b5acae38fd7c7537cdcbf76c5e3bfe7dbbfaf99fa787ffdfcf1fe91ebd35fafb78f67796f4961674e7d3cdf7efefd8c21d80a695bbfecf657a28f5faf3fdf5f1f3ada56fcf1f6cff7177dc4851355c24f746bf3eabd48f8af15e6bd30f7de5253dc585844148cc31e1f3fbebebed7cc763879f99c7774a3aeb61827cc1ad1269608c746e1aa016bbf10457afb9beb117d410d04b1020548321f5f36d4bac2b93d5fbc2bb3ddf88a78ef8c75c16d6a4af0958f09bb704562a1c360e42e7d6e2cf8b72351c41389d8cdb8137cd6c2024f5e81f56a065f88585d900aad3e9f920c71b4c315733bac382008fcd922d16d74cdc669b96be094261b9e5eb53f33a233bdda5f0a536cc4c7b517994ddb44d672783f6001787f3784e464ea0af236100339c600786ad88a0134d7a1fbc3e6e1fdc579dab9359dd8d9856c8e1503124492ab910db99276bf45bc292856c071d244715e9429bf1c21e2775af3ce8b87cc58a4d5fea683894677f322d23bbb60cee17fb675d6091e082e02ee5f5d08373a0e787631f56165bdc6ec85afab3a9a95800605845256955c046e5c8c34e3840594ec6a94cac932bd9a5236a0277a6aa564202070f4f38e54645027ef9065d5b95c22d05ce15659d3555134b31a6e996d19134c4f67dd818fa528333a8f08823eda693aa2d46001ead2a79b0bc52c5019c6c26b1f8a6c0b152ad922d9fd61157857c24cbeb013e647a6a37d88f4c691450df23ba0790b9c6d313d591b6060ce2051fa4311f4b178717f190521cf8ba41c6ef007ca7881a5c3bbedcc4926a6401d15f0184b2c0460a8a0578d231e088fc2bc3b07c5e31046b842c595921555ca929d5085657c27e9539a993f598f69f1b1c97e8085981c9ea1e3a0411c252c8786e9aacf560e6e8d658cd363509cc6290e85103be4022d51f03b472ba0c43c913747710009938a2354a8c94cb09697449191a0cc96f4b638a6739e7eded908f4d4b4498aa0e78cc994b21b2d7ee3a513383b9e3112caba678abb173aea3b7410e57e99177293727a99e3f4ce4defc5800c4eaadfd11bf27f16a89b83a3c756cf563012c90a2ff7350601026469975c3bba18c808a0ae6cdbe0cc64428da35219ea450ea4763927174018a78875b22373a8296824ea3db25fec0b523cd491d63c8405f7e2c222bd20cbd0c71824fe95d0ff7e518da684e5a96e9e91d58da0a964db7e09c4470f614a91f35348c07fb7a8fb2e81caf85490ba7f2bc1c33d24deba61c676c770ca99c4d32eb796400ea88eae986fb7cb669ef09c8f86780e102dd0e0e400982d94f87367b5a7d112764d6820a70b19903ea9c15773020824c1280969e0469e41d0f2708361322391c1be394f53a527bd307e63001a02a9dc1e9b3f0948c24181538181e182351034e10c3f04440d859628ddee41938c0daa2b455e391e5b209c0d6d4f8890e2df9380690c1d6e4b7a9b9ef152d10d7f9b834e63aab3524cfbc6a9c4991d9ff3b39d363f669e7f7b58e68ebdc86e67a938a506beeef113a70aa3033338d964f710812f09690262686b71081ca4ada3188574201671a153b363384b5b86fe0f867f5b33";

    fn unhex(text: &str) -> Vec<u8> {
        (0..text.len()).step_by(2).map(|at| u8::from_str_radix(&text[at..at + 2], 16).expect("hex")).collect()
    }

    #[test]
    fn what_zlib_made_reads_back_with_dynamic_and_fixed_codes() {
        let line = "hello hello hello hello, a dynamic block of the usual kind: token ghp_abcdefghijklmnop ".repeat(8);
        assert_eq!(zlib(&unhex(DYNAMIC), 1 << 20, &free()).as_deref(), Some(line.as_bytes()));
        assert_eq!(zlib(&unhex(FIXED), 1 << 20, &free()).as_deref(), Some(&b"fixed huffman block, fixed huffman block"[..]));
        let longer = zlib(&unhex(LONGER), 1 << 20, &free()).expect("a longer block");
        assert_eq!(longer.len(), 3545);
        assert!(longer.starts_with(b"gamma582 beta261 bet"));
        assert_eq!(zlib(&unhex(DYNAMIC), 100, &free()), None, "over the cap");
        let mut cut = unhex(DYNAMIC);
        cut.truncate(40);
        assert_eq!(zlib(&cut, 1 << 20, &free()), None, "cut short");
    }

    #[test]
    fn a_stream_that_unpacks_to_more_than_the_budget_has_is_stopped_on_the_way() {
        // 4 MiB of zeros in about 26 KiB, against a budget of 1 MiB.
        let bomb = zeros(4 << 20);
        assert!(bomb.len() < 40_000);
        assert_eq!(zlib(&zeros(1000), 1 << 20, &free()).map(|bytes| bytes.len()), Some(1000));
        assert_eq!(zlib(&zeros(300), 1 << 20, &free()).map(|bytes| bytes.iter().all(|&byte| byte == 0)), Some(true));
        let small = Budget::new(1 << 20, Duration::from_secs(60), &|| false);
        assert_eq!(zlib(&bomb, 8 << 20, &small), None);
        assert_eq!(zlib(&bomb, 8 << 20, &free()).map(|bytes| bytes.len()), Some(4 << 20));
        assert_eq!(zlib(&bomb, 1 << 20, &free()), None, "and over its own cap");
    }

    #[test]
    fn a_stream_is_measured_without_being_kept_and_as_it_would_be_read() {
        let bomb = zeros(40 << 20);
        assert_eq!(zlib_size(&bomb, 64 << 20, &free()), Some(40 << 20));
        assert_eq!(zlib_size(&bomb, 8 << 20, &free()), None, "over the cap");
        let small = Budget::new(1 << 20, Duration::from_secs(60), &|| false);
        assert_eq!(zlib_size(&bomb, 64 << 20, &small), None, "over the budget");
        // What a dynamic block and a match across the cut-back window make is the same measured as kept.
        for text in [DYNAMIC, FIXED, LONGER] {
            let kept = zlib(&unhex(text), 1 << 20, &free()).expect("read").len();
            assert_eq!(zlib_size(&unhex(text), 1 << 20, &free()), Some(kept));
        }
        let long: Vec<u8> = (0..3_000_000u32).map(|n| u8::try_from(n * 7 % 251).expect("a byte")).collect();
        assert_eq!(zlib_size(&stored(&long), 4 << 20, &free()), Some(long.len()));
    }

    #[test]
    fn stored_and_wrong_streams() {
        let text = b"password: hunter2 and a line of words";
        assert_eq!(zlib(&stored(text), 1 << 20, &free()).as_deref(), Some(&text[..]));
        assert_eq!(zlib(&stored(b""), 1 << 20, &free()).as_deref(), Some(&b""[..]));
        assert_eq!(zlib(&stored(&vec![7u8; 200_000]), 1 << 20, &free()).map(|bytes| bytes.len()), Some(200_000));
        assert_eq!(zlib(&stored(text), 10, &free()), None, "over the cap");
        assert_eq!(zlib(&stored(text)[..10], 1 << 20, &free()), None, "cut short");
        assert_eq!(zlib(b"\x00\x00whatever", 1 << 20, &free()), None, "not zlib");
        assert_eq!(raw(&[0b0000_0111], 100, &free()), None, "a block of a kind that does not exist");
    }
}
