//! A picture as a PNG with nothing but the standard library: the rows are stored, not compressed (deflate's stored blocks), so the file is as
//! large as the pixels. The probe and the Ask's picture need a file anything opens; a compressed one is the app crate's job, which already has
//! a PNG encoder in its graph through Tauri, if the size ever matters.

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xffff_ffff_u32;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
        }
    }
    !crc
}

fn adler32(bytes: &[u8]) -> u32 {
    let (mut a, mut b) = (1_u32, 0_u32);
    for byte in bytes {
        a = (a + u32::from(*byte)) % 65_521;
        b = (b + a) % 65_521;
    }
    (b << 16) | a
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&u32::try_from(data.len()).unwrap_or(u32::MAX).to_be_bytes());
    let start = out.len();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let crc = crc32(&out[start..]);
    out.extend_from_slice(&crc.to_be_bytes());
}

/// `rgba` is `width * height * 4` bytes, row by row from the top left. `None` when the length doesn't match or the picture is empty.
pub fn encode(width: u32, height: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    let (w, h) = (usize::try_from(width).ok()?, usize::try_from(height).ok()?);
    if w == 0 || h == 0 || rgba.len() != w.checked_mul(h)?.checked_mul(4)? {
        return None;
    }
    // Each row: a filter byte (0) and its RGB (the alpha of a screen picture is nothing, so it is left out).
    let mut raw = Vec::with_capacity(h * (1 + w * 3));
    for row in rgba.chunks_exact(w * 4) {
        raw.push(0);
        let (pixels, _) = row.as_chunks::<4>();
        for pixel in pixels {
            raw.extend_from_slice(&pixel[..3]);
        }
    }
    let mut zlib = vec![0x78, 0x01];
    let mut blocks = raw.chunks(65_535).peekable();
    while let Some(block) = blocks.next() {
        zlib.push(u8::from(blocks.peek().is_none()));
        let len = u16::try_from(block.len()).ok()?;
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(block);
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    let mut header = Vec::new();
    header.extend_from_slice(&width.to_be_bytes());
    header.extend_from_slice(&height.to_be_bytes());
    header.extend_from_slice(&[8, 2, 0, 0, 0]);
    chunk(&mut out, b"IHDR", &header);
    chunk(&mut out, b"IDAT", &zlib);
    chunk(&mut out, b"IEND", &[]);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::{adler32, crc32, encode};

    #[test]
    fn checksums_match_their_reference_values() {
        assert_eq!(crc32(b"IEND"), 0xae42_6082, "the CRC every PNG ends with");
        assert_eq!(adler32(b"Wikipedia"), 0x11e6_0398);
    }

    #[test]
    fn a_picture_encodes_with_the_png_signature_and_its_size() {
        let rgba: Vec<u8> = (0..4 * 3 * 4).map(|n| u8::try_from(n % 256).unwrap_or(0)).collect();
        let png = encode(4, 3, &rgba).expect("png");
        assert_eq!(&png[..8], &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
        assert_eq!(&png[12..16], b"IHDR");
        assert_eq!(&png[16..24], &[0, 0, 0, 4, 0, 0, 0, 3]);
        assert_eq!(&png[png.len() - 8..png.len() - 4], b"IEND");
        assert!(encode(4, 3, &rgba[1..]).is_none());
        assert!(encode(0, 3, &[]).is_none());
        // A picture larger than one stored block spans several.
        let big = vec![7_u8; 300 * 100 * 4];
        assert!(encode(300, 100, &big).is_some_and(|png| png.len() > 300 * 100 * 3));
    }
}
