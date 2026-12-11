//! The text of a message in the Messages store, out of its `attributedBody`: the message as an `NSAttributedString` that Foundation's old
//! archiver (`NSArchiver`, the "typedstream" format) wrote. Newer versions of macOS leave the store's `text` column empty and keep a message's
//! words only there, so `messages_read` reads them here. Pure: bytes in, the string out, and nothing run, loaded or looked up, so it builds and
//! is tested on every system.
//!
//! Only the start of the stream is read, as far as the attributed string's own string: the header (`streamtyped`, then the system's version),
//! the attributed string's object and class chain, then its first member, an `NSString` (or `NSMutableString`) object, whose one member is its
//! UTF-8 bytes (the type `+`). The attributes after it (fonts, mentions, links, the parts of a message with an attachment) are never read.
//! Anything that isn't that shape, is cut short, or isn't UTF-8 gives `None`: the host then says the message has no text it can read, and never
//! guesses at one from the bytes around it.
//!
//! The stream's own numbering is kept as the archiver writes it: a string written once (a type's encoding, a class's name) is referred to
//! after by its place among the strings, and a class by its place among the objects and classes, each counted from `REFERENCE`.

/// The archiver's version, then its signature, as every stream begins.
const VERSION: u8 = 4;
const SIGNATURE: &[u8] = b"streamtyped";
/// The tags the archiver writes where a number, an object or a string goes: a 16-bit and a 32-bit number follow, something new follows,
/// nothing (`nil`), and an object ends. Every byte from `REFERENCE` up refers to something written before.
const SHORT: u8 = 0x81;
const LONG: u8 = 0x82;
const NEW: u8 = 0x84;
const NIL: u8 = 0x85;
const REFERENCE: u8 = 0x92;
/// The type encodings of the two members read: an object, and a string of bytes with its length before it.
const OBJECT: &[u8] = b"@";
const BYTES: &[u8] = b"+";
/// The classes a message's text is kept as.
const ATTRIBUTED: [&[u8]; 2] = [b"NSAttributedString", b"NSMutableAttributedString"];
const STRING: [&[u8]; 2] = [b"NSString", b"NSMutableString"];
/// The deepest class chain read: an attributed string's is two classes long.
const MOST_CLASSES: usize = 8;
/// A message's text is at most this many bytes; one that says it is longer isn't read.
const MOST_BYTES: usize = 1024 * 1024;

/// The text of a message whose `attributedBody` is `blob`, or `None` when it holds none the host can read.
pub fn text(blob: &[u8]) -> Option<String> {
    let mut stream = Stream { bytes: blob, at: 0, strings: Vec::new(), objects: 0, classes: Vec::new() };
    stream.header()?;
    if stream.type_encoding()? != OBJECT {
        return None;
    }
    if !ATTRIBUTED.contains(&stream.new_object()?.as_slice()) {
        return None;
    }
    if stream.type_encoding()? != OBJECT {
        return None;
    }
    if !STRING.contains(&stream.new_object()?.as_slice()) {
        return None;
    }
    if stream.type_encoding()? != BYTES {
        return None;
    }
    let length = usize::try_from(stream.number()?).ok().filter(|length| *length <= MOST_BYTES)?;
    String::from_utf8(stream.take(length)?.to_vec()).ok()
}

struct Stream<'a> {
    bytes: &'a [u8],
    at: usize,
    /// The strings written so far (type encodings and class names), in their order.
    strings: Vec<Vec<u8>>,
    /// How many objects and classes were written so far: a reference to one counts from the first.
    objects: usize,
    /// The classes among them: where each sits in that count, and its name.
    classes: Vec<(usize, Vec<u8>)>,
}

impl<'a> Stream<'a> {
    fn byte(&mut self) -> Option<u8> {
        let byte = *self.bytes.get(self.at)?;
        self.at += 1;
        Some(byte)
    }

    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        let end = self.at.checked_add(count)?;
        let taken = self.bytes.get(self.at..end)?;
        self.at = end;
        Some(taken)
    }

    // A number: one byte for a small one (signed), or a tag and two or four bytes, least significant first.
    fn number(&mut self) -> Option<i64> {
        match self.byte()? {
            SHORT => self.take(2).map(|bytes| i64::from(i16::from_le_bytes([bytes[0], bytes[1]]))),
            LONG => self.take(4).map(|bytes| i64::from(i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))),
            // The other tags are never a number; every other byte is one, written as a signed byte.
            NEW | NIL | 0x83 | 0x86..=0x91 => None,
            byte => Some(i64::from(i8::from_le_bytes([byte]))),
        }
    }

    // `streamtyped` after the archiver's version, then the system's version, a number.
    fn header(&mut self) -> Option<()> {
        if self.byte()? != VERSION || self.byte()? != u8::try_from(SIGNATURE.len()).ok()? || self.take(SIGNATURE.len())? != SIGNATURE {
            return None;
        }
        self.number().map(|_| ())
    }

    // A string written once and referred to after: a new one, with its length, or the place of one written before.
    fn shared_string(&mut self) -> Option<Vec<u8>> {
        match self.byte()? {
            NEW => {
                let length = usize::try_from(self.number()?).ok()?;
                let string = self.take(length)?.to_vec();
                self.strings.push(string.clone());
                Some(string)
            }
            byte if byte >= REFERENCE => self.strings.get(usize::from(byte - REFERENCE)).cloned(),
            _ => None,
        }
    }

    // The type encoding of the next member: a string, as the archiver shares them.
    fn type_encoding(&mut self) -> Option<Vec<u8>> {
        self.shared_string()
    }

    // A new object: its place is taken first, then its class and the classes above it. Gives the name of its own class.
    fn new_object(&mut self) -> Option<Vec<u8>> {
        if self.byte()? != NEW {
            return None;
        }
        self.objects += 1;
        let own = self.class()?;
        let mut above = 0;
        loop {
            match self.bytes.get(self.at).copied()? {
                NIL => {
                    self.at += 1;
                    return Some(own);
                }
                // A class written before ends the chain: the classes above it were written with it.
                byte if byte >= REFERENCE => {
                    self.at += 1;
                    let place = usize::from(byte - REFERENCE);
                    return self.classes.iter().any(|(at, _)| *at == place).then_some(own);
                }
                _ => {
                    above += 1;
                    if above > MOST_CLASSES {
                        return None;
                    }
                    self.class()?;
                }
            }
        }
    }

    // A new class: its name, then its version. Gives its name.
    fn class(&mut self) -> Option<Vec<u8>> {
        if self.byte()? != NEW {
            return None;
        }
        let name = self.shared_string()?;
        self.number()?;
        self.classes.push((self.objects, name.clone()));
        self.objects += 1;
        Some(name)
    }
}

#[cfg(test)]
mod tests {
    use super::text;

    // A stream as the archiver writes a message: the header, the attributed string and its class chain, its string, and attributes after.
    fn archived(outer: &str, inner: &str, words: &[u8]) -> Vec<u8> {
        let mut blob = vec![0x04, 0x0b];
        blob.extend_from_slice(b"streamtyped");
        blob.extend_from_slice(&[0x81, 0xe8, 0x03, 0x84, 0x01, b'@', 0x84, 0x84, 0x84]);
        blob.push(u8::try_from(outer.len()).expect("a short name"));
        blob.extend_from_slice(outer.as_bytes());
        blob.extend_from_slice(&[0x00, 0x84, 0x84, 0x08]);
        blob.extend_from_slice(b"NSObject");
        // nil ends the chain; the type encoding `@` is the first string written, so 0x92; then the string object.
        blob.extend_from_slice(&[0x00, 0x85, 0x92, 0x84, 0x84, 0x84]);
        blob.push(u8::try_from(inner.len()).expect("a short name"));
        blob.extend_from_slice(inner.as_bytes());
        // Version 1, then NSObject's class, third among the objects and classes (0x94), then the type `+`.
        blob.extend_from_slice(&[0x01, 0x94, 0x84, 0x01, b'+']);
        match words.len() {
            length @ 0..=127 => blob.push(u8::try_from(length).expect("small")),
            length => {
                blob.push(0x81);
                blob.extend_from_slice(&u16::try_from(length).expect("under 32k").to_le_bytes());
            }
        }
        blob.extend_from_slice(words);
        // What follows the string, which the reader never gets to: an attribute run and a dictionary, as Messages writes them.
        blob.extend_from_slice(&[0x86, 0x84, 0x02, b'i', b'I', 0x01, 0x05, 0x92, 0x84, 0x84, 0x84, 0x0c]);
        blob.extend_from_slice(b"NSDictionary");
        blob.extend_from_slice(&[0x00, 0x94, 0x84, 0x01, b'i', 0x01, 0x92, 0x84, 0x96, 0x96, 0x1d]);
        blob.extend_from_slice(b"__kIMMessagePartAttributeName");
        blob.extend_from_slice(&[0x86, 0x92, 0x84, 0x84, 0x84, 0x08, b'N', b'S', b'N', b'u', b'm', b'b', b'e', b'r', 0x00, 0x86]);
        blob
    }

    // A message in the shape the Messages store holds one: "Hi there" in an NSAttributedString, with the attributes Messages writes after it.
    const HI_THERE: &str = "040b73747265616d747970656481e803840140848484124e5341747472696275746564537472696e67008484084e534f626a6563740085928484\
                            84084e53537472696e67019484012b084869207468657265868402694901089284848\
                            40c4e5344696374696f6e617279009484016901928496961d5f5f6b494d4d657373616765506172744174747269627574654e616d658692848484\
                            084e534e756d626572008484074e5356616c7565009484012a8499990086868686";

    fn hex(text: &str) -> Vec<u8> {
        let digits: Vec<u8> = text.bytes().filter(u8::is_ascii_hexdigit).collect();
        digits.chunks(2).map(|pair| u8::from_str_radix(std::str::from_utf8(pair).expect("ascii"), 16).expect("hex")).collect()
    }

    #[test]
    fn a_message_as_the_store_holds_it_decodes() {
        assert_eq!(text(&hex(HI_THERE)).as_deref(), Some("Hi there"));
    }

    #[test]
    fn short_long_mutable_and_unicode_messages_decode() {
        assert_eq!(text(&archived("NSAttributedString", "NSString", b"Lunch at 1?")).as_deref(), Some("Lunch at 1?"));
        assert_eq!(text(&archived("NSMutableAttributedString", "NSMutableString", b"ok")).as_deref(), Some("ok"));
        // UTF-8 as it is: accents, a right-to-left script, and an emoji of four bytes.
        let words = "Olá, até já! \u{05e9}\u{05dc}\u{05d5}\u{05dd} \u{1f994}";
        assert_eq!(text(&archived("NSAttributedString", "NSString", words.as_bytes())).as_deref(), Some(words));
        // Past 127 bytes the length takes two bytes after its tag.
        let long = "a".repeat(300) + "\nand a second line";
        assert_eq!(text(&archived("NSAttributedString", "NSString", long.as_bytes())).as_deref(), Some(long.as_str()));
        // An empty string is a message with no words.
        assert_eq!(text(&archived("NSAttributedString", "NSString", b"")).as_deref(), Some(""));
    }

    #[test]
    fn anything_else_gives_no_text() {
        let good = archived("NSAttributedString", "NSString", b"Hi");
        // Cut short anywhere, a stream gives nothing rather than part of a message.
        let end = good.windows(2).position(|window| window == b"Hi").expect("the words") + 2;
        for cut in 0..end {
            assert_eq!(text(&good[..cut]), None, "cut at {cut}");
        }
        // Another archiver version or signature, other classes, or bytes that aren't UTF-8.
        let mut version = good.clone();
        version[0] = 0x03;
        assert_eq!(text(&version), None);
        let mut signature = good.clone();
        signature[2] = b'S';
        assert_eq!(text(&signature), None);
        assert_eq!(text(&archived("NSDictionary", "NSString", b"Hi")), None);
        assert_eq!(text(&archived("NSAttributedString", "NSNumber", b"Hi")), None);
        assert_eq!(text(&archived("NSAttributedString", "NSString", &[0xff, 0xfe, 0x41])), None);
        // A length past the end of the stream, a negative one, and a reference to a string never written.
        let mut long = archived("NSAttributedString", "NSString", b"Hi");
        let at = long.windows(3).position(|window| window == [0x01, b'+', 0x02]).expect("the length") + 2;
        long[at] = 0x7f;
        assert_eq!(text(&long), None);
        long[at] = 0xf0;
        assert_eq!(text(&long), None);
        let mut unknown = good.clone();
        let at = unknown.windows(2).position(|window| window == [0x85, 0x92]).expect("the second type") + 1;
        unknown[at] = 0x9f;
        assert_eq!(text(&unknown), None);
        assert_eq!(text(b""), None);
        assert_eq!(text(b"\x04\x0bstreamtyped"), None);
    }

    #[test]
    fn a_class_chain_must_end_in_a_class_written_before_or_nothing() {
        let mut blob = archived("NSAttributedString", "NSString", b"Hi");
        // The string's superclass refers to the attributed string object itself (0x92), which is no class.
        let at = blob.windows(2).position(|window| window == [0x01, 0x94]).expect("the reference") + 1;
        blob[at] = 0x92;
        assert_eq!(text(&blob), None);
    }
}
