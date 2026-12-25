//! A package: the home spec's export of the whole storage of a person's Sylo, cut into parts (crypto objects spec, rules 282 and 283). Each
//! part is a backup (rules 231 to 236) of its own context, sealed with no secret to the current epoch of `core`, so the runtime writes one
//! while it holds no key. Parts are unauthenticated: the manifest, signed by the head's home device or, for a move to a computer, by the
//! exporting activation, binds each part's length and hash, the package's purpose and, for a move, its statement. From version 1.36 the
//! store's blobs travel beside the parts as the package's files (rule 286): each an envelope as the store took it, named by its SHA-256, and
//! named in an unsealed file list that the manifest's `files` binds. From version 1.43 an importer checks the manifest once and opens the parts
//! one at a time, each in pieces cut anywhere (rule 288, [`PackageOpening`]), so neither a call nor the importer holds more than a piece of
//! a part and what its segments opened to; the whole check in one call (`verify_home_manifest`) is made of the same steps. From version 1.66
//! a file list is made from pages of files and read in pieces too (rule 298, [`FileListWriter`] and [`FileListReader`]), with the same bytes
//! and codes as made or read whole, so no call carries a list of any size whole.

use alloc::vec::Vec;

use sha2::{Digest as _, Sha256};

use crate::backup::{BackupOpener, BackupSealer, More, OwnHeader, read_stored_header};
use crate::cbor::{MAX_INT, Map, Value, Window};
use crate::chain::Chain;
use crate::check::{MAX_U32, array_of, bytes_of, check_ext, invalid, is_bytes, is_int, is_time, members, text_of, u64_of};
use crate::ed25519;
use crate::error::{Code, Result};
use crate::es256;
use crate::hash::{self, HASH_LEN, KeyAlg, key_id, sha256};
use crate::kem::KEM_X25519;
use crate::keyring::current_epoch;
use crate::keys::Activation;
use crate::make::sign_object_of;
use crate::object::{self, ActivationKey, ObjectType, Role};
use crate::random::Random;
use crate::sign::SigningKey;

/// A part's context's `use` (rule 282).
pub const USE: &str = "package";
/// The scope a part is sealed to (rule 282).
pub const SCOPE: &str = "core";
/// The most bytes of data a part holds: 32 MiB (rule 282).
pub const PART_DATA_MAX: u64 = 33_554_432;
/// The length of a package's id (rule 282).
pub const PACKAGE_ID_LEN: usize = 16;
/// The most parts a manifest lists (rule 283).
pub const MAX_PARTS: usize = 1024;
/// A package for the home's backups (rule 283).
pub const BACKUP: &str = "backup";
/// A package for a move (rule 283).
pub const MOVE: &str = "move";
/// What an importer bringing a Sylo back to the cloud expects (rule 283, step 6): the home's `backup` or `move`, whichever is newest, of any
/// statement, since it verified none.
pub const BACK: &str = "back";
/// The most files a file list names (rule 286).
pub const MAX_FILES: usize = 524_288;
/// The largest file list (rule 286): 32 MiB.
pub const FILE_LIST_MAX: usize = 33_554_432;
/// The largest file, a blob's own limit (rule 286): 64 MiB.
pub const FILE_MAX: i64 = 67_108_864;

/// A part's context (rule 282): `{"use": "package", "scope": "core", "account": <the account id>, "package": <its id>, "part": <its index>}`.
///
/// # Errors
/// [`Code::InvalidObject`] for an index past 2^53 - 1.
pub fn part_context(account: &[u8; HASH_LEN], package: &[u8; PACKAGE_ID_LEN], part: u64) -> Result<Map> {
    context_naming(account, package, part)
}

/// [`part_context`] for an account id of any length: one that isn't 32 bytes is no part's.
fn context_naming(account: &[u8], package: &[u8; PACKAGE_ID_LEN], part: u64) -> Result<Map> {
    let part = i64::try_from(part).ok().filter(|part| *part <= MAX_INT).ok_or(Code::InvalidObject)?;
    Map::new()
        .with("use", Value::text(USE))?
        .with("scope", Value::text(SCOPE))?
        .with("account", Value::bytes(account))?
        .with("package", Value::bytes(package))?
        .with("part", Value::Int(part))
}

/// Rule 282's context of a backup that is a package's part, once rule 35's checks passed.
pub(crate) fn check_part_context(ctx: &Map) -> Result<()> {
    members(ctx, &["use", "scope", "account", "package", "part"], &[])?;
    invalid(ctx.get("use").and_then(Value::as_text) == Some(USE) && ctx.get("scope").and_then(Value::as_text) == Some(SCOPE))?;
    invalid(is_bytes(ctx.get("account"), HASH_LEN) && is_bytes(ctx.get("package"), PACKAGE_ID_LEN) && is_int(ctx.get("part"), 0, MAX_INT))
}

/// The part a store takes bytes for: the account they are stored under, and the package and index their name there gives.
#[derive(Debug, Clone, Copy)]
pub struct PartName<'a> {
    /// The account id, or no bytes for an account that has none yet, which no part a sealer made names.
    pub account: &'a [u8],
    /// The package's id.
    pub package: &'a [u8; PACKAGE_ID_LEN],
    /// The part's index.
    pub part: u64,
}

/// What a store keeps of a part's header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PartHeader {
    /// The key id its content key is wrapped to.
    pub kid: [u8; HASH_LEN],
    /// How long the header is: where the part's sealed segments begin.
    pub header_len: usize,
}

/// A part's header as a store of packages checks it with no key (rule 282; backend API spec, rule 162), from the part's first 4096 bytes (all
/// of a shorter one) and its whole length. It says whose the part says it is and nothing of who made it: a part is unauthenticated, and its
/// reader checks it against the signed manifest.
///
/// # Errors
/// As rule 236's step 1 reads the part's header: [`Code::TooLarge`] for one that reaches past those bytes, [`Code::Malformed`] and
/// [`Code::NonCanonical`] for one that isn't a canonical map, then rule 48's steps 4 to 8 for the type `backup`. Then [`Code::WrongContext`]
/// for a context that isn't the named part's. [`Code::Internal`] when `prefix` isn't exactly the part's first bytes, and
/// [`Code::InvalidObject`] for a named index past 2^53 - 1.
pub fn read_part_header(prefix: &[u8], length: usize, name: &PartName<'_>) -> Result<PartHeader> {
    let expected = context_naming(name.account, name.package, name.part)?;
    let (header, header_len) = read_stored_header(prefix, length)?;
    if header.get("ctx").and_then(Value::as_map) != Some(&expected) {
        return Err(Code::WrongContext);
    }
    Ok(PartHeader { kid: array_of(&header, "kid")?, header_len })
}

/// Starts part `part` of a package (rule 282): a backup of the part's context, its content key made for it alone and wrapped with no secret
/// to the chain's current epoch of `core` at `now`, sealing at most 32 MiB of data. Gives the sealer and the part's header, which goes first.
///
/// # Errors
/// As [`current_epoch`] for `core`; then as [`BackupSealer::begin_with_context`].
pub fn begin_part(chain: &Chain, package: &[u8; PACKAGE_ID_LEN], part: u64, now: u64, random: &mut dyn Random) -> Result<(BackupSealer, Vec<u8>)> {
    let entry = current_epoch(chain, SCOPE, now)?;
    BackupSealer::begin_with_context(entry.kem.into(), &entry.pk, &part_context(chain.account(), package, part)?, Some(PART_DATA_MAX), random)
}

/// Rule 283's members of a manifest: `move` exactly with `purpose` `move`, and parts in order.
pub(crate) fn check_manifest(body: &Map) -> Result<()> {
    let purpose = body.get("purpose").and_then(Value::as_text).filter(|purpose| [BACKUP, MOVE].contains(purpose)).ok_or(Code::InvalidObject)?;
    let base = ["v", "type", "account", "bundle", "by", "package", "purpose", "seq", "storage", "parts", "at"];
    let mut required = Vec::from(base);
    if purpose == MOVE {
        required.push("move");
    }
    members(body, &required, &["ext", "files"])?;
    invalid(["account", "bundle", "by"].iter().all(|name| is_bytes(body.get(name), HASH_LEN)))?;
    invalid(is_bytes(body.get("package"), PACKAGE_ID_LEN))?;
    invalid(body.get("move").is_none_or(|id| is_bytes(Some(id), HASH_LEN)))?;
    invalid(is_int(body.get("seq"), 1, MAX_INT) && is_int(body.get("storage"), 1, MAX_U32) && is_time(body.get("at")))?;
    let parts = body.get("parts").and_then(Value::as_array).ok_or(Code::InvalidObject)?;
    invalid((1..=MAX_PARTS).contains(&parts.len()))?;
    for (index, part) in parts.iter().enumerate() {
        let part = part.as_map().ok_or(Code::InvalidObject)?;
        members(part, &["i", "size", "hash"], &[])?;
        let index = i64::try_from(index).map_err(|_| Code::Internal)?;
        invalid(is_int(part.get("i"), index, index) && is_int(part.get("size"), 1, MAX_INT) && is_bytes(part.get("hash"), HASH_LEN))?;
    }
    if let Some(files) = body.get("files") {
        let files = files.as_map().ok_or(Code::InvalidObject)?;
        members(files, &["count", "size", "hash"], &[])?;
        let most = i64::try_from(MAX_FILES).map_err(|_| Code::Internal)?;
        invalid(is_int(files.get("count"), 1, most) && is_int(files.get("size"), 1, MAX_INT) && is_bytes(files.get("hash"), HASH_LEN))?;
    }
    check_ext(body)
}

/// One file a file list names (rule 286): its SHA-256 and its length.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct FileEntry {
    /// The file's SHA-256.
    pub hash: [u8; HASH_LEN],
    /// Its length in bytes, 1 to 64 MiB.
    pub size: u64,
}

/// What a manifest's `files` says of its file list (rule 283).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FilesSum {
    /// How many files the list names.
    pub count: u64,
    /// The sum of their lengths.
    pub size: u64,
    /// The list's SHA-256.
    pub hash: [u8; HASH_LEN],
}

/// What a manifest says of one part (rule 283): its length and SHA-256. An exporter that writes a package part by part keeps only these of
/// the parts it already sent, never their bytes, so the signer is given sums.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PartSum {
    /// The part's length in bytes.
    pub size: u64,
    /// The part's SHA-256.
    pub hash: [u8; HASH_LEN],
}

impl PartSum {
    /// The sum of a part's bytes as written.
    #[must_use]
    pub fn of(part: &[u8]) -> Self {
        Self { size: u64::try_from(part.len()).unwrap_or(u64::MAX), hash: sha256(part) }
    }
}

/// A package's file list (rule 286, operation `package_file_list`): `files` sorted by hash, the same file named twice taken once, encoded
/// canonically, with the manifest's `files` for it.
///
/// # Errors
/// [`Code::InvalidObject`] for no file, more than 524288, a size out of 1 to 64 MiB, or one hash with two sizes; [`Code::TooLarge`] past
/// 32 MiB.
pub fn file_list(files: &[FileEntry]) -> Result<(Vec<u8>, FilesSum)> {
    let mut sorted = files.to_vec();
    sorted.sort_unstable();
    sorted.dedup();
    list_of(&sorted)
}

/// The list of `sorted`'s files, given in ascending order of hash and then size, none twice: one hash with two sizes is `invalid_object`.
fn list_of(sorted: &[FileEntry]) -> Result<(Vec<u8>, FilesSum)> {
    invalid(sorted.windows(2).all(|pair| matches!(pair, [first, second] if first.hash != second.hash)))?;
    invalid((1..=MAX_FILES).contains(&sorted.len()))?;
    let mut bytes = Vec::with_capacity(sorted.len().saturating_mul(ENTRY_LEN).saturating_add(5));
    crate::cbor::write_array_head(sorted.len(), &mut bytes)?;
    let mut size = 0_u64;
    for entry in sorted {
        let length = i64::try_from(entry.size).ok().filter(|length| (1..=FILE_MAX).contains(length)).ok_or(Code::InvalidObject)?;
        size = size.checked_add(entry.size).ok_or(Code::InvalidObject)?;
        // An array's one encoding is its head and its items' in order (rule 8), so each entry is encoded alone and no tree of the list is built.
        let item = Value::Map(Map::new().with("hash", Value::bytes(&entry.hash))?.with("size", Value::Int(length))?);
        bytes.extend_from_slice(&crate::cbor::encode(&item)?);
    }
    if bytes.len() > FILE_LIST_MAX {
        return Err(Code::TooLarge);
    }
    let count = u64::try_from(sorted.len()).map_err(|_| Code::Internal)?;
    let sum = FilesSum { count, size, hash: sha256(&bytes) };
    Ok((bytes, sum))
}

/// The length of a file list's entry as the maker writes it, with a size of 65536 bytes or more: what a list's bytes are reserved by.
const ENTRY_LEN: usize = 50;

/// Reads a file list (rule 286) as its reader does, with no key: decoded as rule 3 says within 32 MiB, then its shape.
///
/// # Errors
/// [`crate::cbor::decode`]'s codes; [`Code::InvalidObject`] for any other shape, files out of strictly ascending order of hash included.
pub fn read_file_list(bytes: &[u8]) -> Result<Vec<FileEntry>> {
    let value = crate::cbor::decode(bytes, FILE_LIST_MAX)?;
    let items = value.as_array().ok_or(Code::InvalidObject)?;
    invalid((1..=MAX_FILES).contains(&items.len()))?;
    let mut entries: Vec<FileEntry> = Vec::with_capacity(items.len());
    for item in items {
        let entry = entry_of(item).ok_or(Code::InvalidObject)?;
        invalid(entries.last().is_none_or(|last| last.hash < entry.hash))?;
        entries.push(entry);
    }
    Ok(entries)
}

/// A file list's element as rule 286 shapes one: a map of exactly `hash`, 32 bytes, and `size`, 1 to 64 MiB.
fn entry_of(item: &Value) -> Option<FileEntry> {
    let item = item.as_map()?;
    members(item, &["hash", "size"], &[]).ok()?;
    if !(is_bytes(item.get("hash"), HASH_LEN) && is_int(item.get("size"), 1, FILE_MAX)) {
        return None;
    }
    Some(FileEntry { hash: array_of::<HASH_LEN>(item, "hash").ok()?, size: u64_of(item, "size").ok()? })
}

/// More than any entry's encoding takes, whatever its heads: an element of a list still short of its end past this many bytes is no entry,
/// so a reader waits for twice as many before it reads it again, and a list of one large element is read in a bounded number of passes.
const ELEMENT_MOST: usize = 4096;

/// Where a file list read in pieces is (rule 298).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ListAt {
    /// Before its head is whole.
    Head,
    /// Within its array, this many elements left.
    Elements(u64),
    /// Not an array: the whole value is decoded at its end, as rule 286's reader decodes it.
    Other,
    /// Past its last element: any byte more is `malformed`.
    End,
}

/// What a file list read in pieces gave once its last piece was given (rule 298).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadList {
    /// The SHA-256 of every byte given, whatever they held.
    pub hash: [u8; HASH_LEN],
    /// The number of files the list names and the sum of their sizes, or the code rule 286's reader refuses the list with.
    pub read: Result<(u64, u64)>,
}

/// A file list read in pieces cut anywhere (crypto objects spec, rule 298, operation `read_file_list_pieces`), with no key: each piece gives
/// the entries it completed, and the end the code [`read_file_list`] gives the whole list, whatever the cuts. It holds the bytes of one element
/// at most, an element longer than an entry being read again only once as many more bytes came, and nothing past 32 MiB but the hash.
#[derive(Debug, Clone)]
pub struct FileListReader {
    hash: Sha256,
    length: usize,
    pending: Vec<u8>,
    /// How many bytes an element still short of its end held when it was last read.
    tried: usize,
    at: ListAt,
    malformed: bool,
    canonical: bool,
    /// Whether the list is still shaped as rule 286 says, so its entries still go out.
    shaped: bool,
    last: Option<[u8; HASH_LEN]>,
    count: u64,
    size: u64,
}

impl Default for FileListReader {
    fn default() -> Self {
        Self::new()
    }
}

impl FileListReader {
    /// A reader before the list's first byte.
    #[must_use]
    pub fn new() -> Self {
        Self {
            hash: Sha256::new(),
            length: 0,
            pending: Vec::new(),
            tried: 0,
            at: ListAt::Head,
            malformed: false,
            canonical: true,
            shaped: true,
            last: None,
            count: 0,
            size: 0,
        }
    }

    /// Takes the list's next piece and gives the entries it completed, in order. They are the list's only once [`Self::finish`] says it is
    /// shaped as rule 286 says, and an importer's only once its SHA-256 is the manifest's; none goes out after the list's first fault.
    pub fn push(&mut self, piece: &[u8]) -> Vec<FileEntry> {
        self.hash.update(piece);
        self.length = self.length.saturating_add(piece.len());
        let mut out = Vec::new();
        if self.length > FILE_LIST_MAX || self.malformed {
            // Past 32 MiB the list is `too_large` whatever it holds, as rule 3's limit refuses it before reading: only the hash goes on.
            self.pending = Vec::new();
            return out;
        }
        self.pending.extend_from_slice(piece);
        if self.tried <= ELEMENT_MOST || self.pending.len() >= self.tried.saturating_mul(2) {
            self.read(Window::Cut, &mut out);
        }
        out
    }

    /// Ends the list: its SHA-256, and its number of files and sum of sizes, or the code [`read_file_list`] gives the same bytes whole.
    #[must_use]
    pub fn finish(mut self) -> ReadList {
        let read = self.end();
        ReadList { hash: self.hash.finalize().into(), read }
    }

    fn end(&mut self) -> Result<(u64, u64)> {
        if self.length > FILE_LIST_MAX {
            return Err(Code::TooLarge);
        }
        if !self.malformed {
            self.read(Window::Whole, &mut Vec::new());
        }
        if self.at == ListAt::Other {
            crate::cbor::decode(&self.pending, FILE_LIST_MAX)?;
            return Err(Code::InvalidObject);
        }
        if self.malformed || self.at != ListAt::End {
            return Err(Code::Malformed);
        }
        if !self.canonical {
            return Err(Code::NonCanonical);
        }
        invalid(self.shaped)?;
        Ok((self.count, self.size))
    }

    /// Reads what the pending bytes hold whole, in byte order, as rule 7's decoding reads a list: the head, then each element; a read past
    /// the end waits for more within a [`Window::Cut`] and is `malformed` in a [`Window::Whole`], at the list's end.
    fn read(&mut self, window: Window, out: &mut Vec<FileEntry>) {
        let mut pos = 0;
        while let Some(rest) = self.pending.get(pos..) {
            match self.at {
                ListAt::Head => {
                    let Some(first) = rest.first() else { break };
                    if !crate::cbor::starts_array(*first) {
                        self.at = ListAt::Other;
                        break;
                    }
                    match crate::cbor::array_head(rest) {
                        Ok(Some((count, used, canonical))) => {
                            self.canonical &= canonical;
                            self.shaped &= usize::try_from(count).is_ok_and(|count| (1..=MAX_FILES).contains(&count));
                            self.at = if count == 0 { ListAt::End } else { ListAt::Elements(count) };
                            pos = pos.saturating_add(used);
                        }
                        Ok(None) if window == Window::Cut => break,
                        Ok(None) | Err(_) => {
                            self.malformed = true;
                            break;
                        }
                    }
                }
                ListAt::Elements(left) => {
                    if rest.is_empty() {
                        break;
                    }
                    match crate::cbor::decode_element(rest, window) {
                        Ok((value, used, canonical)) => {
                            self.canonical &= canonical;
                            self.take(&value, out);
                            self.tried = 0;
                            self.at = if left == 1 { ListAt::End } else { ListAt::Elements(left.saturating_sub(1)) };
                            pos = pos.saturating_add(used);
                        }
                        Err(Code::TooLarge) if window == Window::Cut => {
                            self.tried = rest.len();
                            break;
                        }
                        Err(_) => {
                            self.malformed = true;
                            break;
                        }
                    }
                }
                ListAt::End => {
                    self.malformed |= !rest.is_empty();
                    break;
                }
                ListAt::Other => break,
            }
        }
        if self.malformed {
            self.pending = Vec::new();
        } else {
            self.pending.drain(..pos.min(self.pending.len()));
        }
    }

    /// An element read whole: an entry goes out while the list is shaped and in strictly ascending order of hash.
    fn take(&mut self, value: &Value, out: &mut Vec<FileEntry>) {
        if !self.shaped {
            return;
        }
        match entry_of(value) {
            Some(entry) if self.last.is_none_or(|last| last < entry.hash) => {
                self.last = Some(entry.hash);
                self.count = self.count.saturating_add(1);
                self.size = self.size.saturating_add(entry.size);
                out.push(entry);
            }
            _ => self.shaped = false,
        }
    }
}

/// A file list made from files given in pages (crypto objects spec, rule 298, operation `package_file_list_pieces`): the same bytes and
/// `files` as [`file_list`] gives all of them at once, whatever the pages. It holds no more than twice 524288 files and a page: past that the
/// files are sorted and each kept once, and more than 524288 different ones are refused.
#[derive(Debug, Clone, Default)]
pub struct FileListWriter {
    files: Vec<FileEntry>,
    refused: Option<Code>,
}

impl FileListWriter {
    /// A maker holding no file.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Takes a page of files.
    ///
    /// # Errors
    /// [`Code::InvalidObject`] once it holds more than 524288 different files, as the list of all of them would be refused; after a refusal,
    /// every later call gives the same code.
    pub fn add(&mut self, files: &[FileEntry]) -> Result<()> {
        if let Some(code) = self.refused {
            return Err(code);
        }
        self.files.extend_from_slice(files);
        if self.files.len() > MAX_FILES.saturating_mul(2) {
            self.compact()?;
        }
        Ok(())
    }

    /// The list of every file given, and the manifest's `files` for it.
    ///
    /// # Errors
    /// As [`file_list`]; the refusal [`Self::add`] gave.
    pub fn finish(mut self) -> Result<(Vec<u8>, FilesSum)> {
        if let Some(code) = self.refused {
            return Err(code);
        }
        self.compact()?;
        list_of(&self.files)
    }

    /// Sorts the files and keeps each once, as [`file_list`] does, refusing more than 524288 different ones.
    fn compact(&mut self) -> Result<()> {
        self.files.sort_unstable();
        self.files.dedup();
        if self.files.len() > MAX_FILES {
            self.files = Vec::new();
            self.refused = Some(Code::InvalidObject);
            return Err(Code::InvalidObject);
        }
        Ok(())
    }
}

/// Checks a file against its entry (rule 286, operation `check_package_file`).
///
/// # Errors
/// [`Code::WrongPackage`] for another length or SHA-256.
pub fn check_file(entry: &FileEntry, bytes: &[u8]) -> Result<()> {
    if u64::try_from(bytes.len()).ok() != Some(entry.size) || sha256(bytes) != entry.hash {
        return Err(Code::WrongPackage);
    }
    Ok(())
}

/// Rule 283's step 8: the file list as the importer got it against the manifest's `files`, giving its entries.
fn checked_files(sum: Option<&FilesSum>, files: Option<&[u8]>) -> Result<Option<Vec<FileEntry>>> {
    let Some(sum) = sum else {
        return if files.is_some() { Err(Code::WrongPackage) } else { Ok(None) };
    };
    let given = files.ok_or(Code::Truncated)?;
    if sha256(given) != sum.hash {
        return Err(Code::WrongPackage);
    }
    let entries = read_file_list(given)?;
    let size = entries.iter().try_fold(0_u64, |total, entry| total.checked_add(entry.size)).ok_or(Code::WrongPackage)?;
    if u64::try_from(entries.len()).ok() != Some(sum.count) || size != sum.size {
        return Err(Code::WrongPackage);
    }
    Ok(Some(entries))
}

/// Rule 283's step 8 on a file list read in pieces (rule 298), in that step's order: its SHA-256, then what reading it gave, then its count and
/// sum of sizes.
fn checked_read(sum: Option<&FilesSum>, read: Option<ReadList>) -> Result<()> {
    let Some(sum) = sum else {
        return if read.is_some() { Err(Code::WrongPackage) } else { Ok(()) };
    };
    let read = read.ok_or(Code::Truncated)?;
    if read.hash != sum.hash {
        return Err(Code::WrongPackage);
    }
    let (count, size) = read.read?;
    if count != sum.count || size != sum.size {
        return Err(Code::WrongPackage);
    }
    Ok(())
}

/// Who signs a manifest (rule 283).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ManifestSigner<'a> {
    /// The background key of the home device of the head its `bundle` names: the home's backups and a move to the cloud.
    Home,
    /// The exporting activation's signing key, for a move to a computer: its activation key object's bytes, which the importer proved.
    Activation(&'a [u8]),
}

/// What a package's manifest says beyond its parts (rule 283).
#[derive(Debug, Clone, Copy)]
pub struct ManifestFields<'a> {
    /// The newest head the signer verified.
    pub bundle: &'a [u8; HASH_LEN],
    /// The package's id.
    pub package: &'a [u8; PACKAGE_ID_LEN],
    /// For a move, the id of its statement; `None` for a backup.
    pub move_id: Option<&'a [u8; HASH_LEN]>,
    /// One more than the last package its signer made for the account.
    pub seq: u64,
    /// The version of the storage's layout.
    pub storage: u32,
    /// Each part's length and SHA-256, in order ([`PartSum::of`] of its bytes as written), as the manifest lists them.
    pub parts: &'a [PartSum],
    /// The signer's clock.
    pub at: u64,
    /// From version 1.36, the file list's `files`, for a package with files.
    pub files: Option<FilesSum>,
}

/// The members of a manifest (rule 283), but `v`, `type` and `by`: the home device's background key signs it through the platform device,
/// or an activation's signing key through [`sign_manifest`].
///
/// # Errors
/// [`Code::InvalidObject`] for no part or more than 1024, an empty part, or a number out of its range.
pub fn manifest_members(account: &[u8; HASH_LEN], fields: &ManifestFields<'_>) -> Result<Map> {
    invalid((1..=MAX_PARTS).contains(&fields.parts.len()) && fields.parts.iter().all(|part| part.size > 0))?;
    invalid(fields.storage >= 1 && fields.seq >= 1)?;
    let int = |value: u64| i64::try_from(value).ok().filter(|value| *value <= MAX_INT).map(Value::Int).ok_or(Code::InvalidObject);
    let mut parts = Vec::with_capacity(fields.parts.len());
    for (index, part) in fields.parts.iter().enumerate() {
        let index = u64::try_from(index).map_err(|_| Code::Internal)?;
        parts.push(Value::Map(Map::new().with("i", int(index)?)?.with("size", int(part.size)?)?.with("hash", Value::bytes(&part.hash))?));
    }
    let mut map = Map::new()
        .with("account", Value::bytes(account))?
        .with("bundle", Value::bytes(fields.bundle))?
        .with("package", Value::bytes(fields.package))?
        .with("purpose", Value::text(if fields.move_id.is_some() { MOVE } else { BACKUP }))?
        .with("seq", int(fields.seq)?)?
        .with("storage", Value::Int(i64::from(fields.storage)))?
        .with("parts", Value::Array(parts))?
        .with("at", int(fields.at)?)?;
    if let Some(id) = fields.move_id {
        map.insert("move", Value::bytes(id))?;
    }
    if let Some(files) = fields.files {
        map.insert("files", Value::Map(Map::new().with("count", int(files.count)?)?.with("size", int(files.size)?)?.with("hash", Value::bytes(&files.hash))?))?;
    }
    Ok(map)
}

/// A manifest signed by an activation's signing key (rule 283): the cloud's object's, for a move to a computer.
///
/// # Errors
/// As [`manifest_members`]; [`Code::InvalidObject`] for a backup's manifest, which no activation signs.
pub fn sign_manifest(activation: &Activation, account: &[u8; HASH_LEN], fields: &ManifestFields<'_>, random: &mut dyn Random) -> Result<Vec<u8>> {
    invalid(fields.move_id.is_some())?;
    let members = manifest_members(account, fields)?;
    sign_object_of(ObjectType::HomeManifest, &members, SigningKey::Ed25519(activation.signing()), random)
}

/// What a verified package gives its importer (rule 283).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedPackage {
    /// The package's id.
    pub package: [u8; PACKAGE_ID_LEN],
    /// Its place among its signer's packages.
    pub seq: u64,
    /// The version of the storage's layout it holds.
    pub storage: u32,
    /// Its parts' data, joined in order.
    pub data: Vec<u8>,
    /// From version 1.36, its file list's entries, for a package with files: the importer checks each file with [`check_file`].
    pub files: Option<Vec<FileEntry>>,
}

/// What an importer expects of a package (rule 283): its purpose, for a move the statement it verified, and who signed it.
#[derive(Debug, Clone, Copy)]
pub struct Expected<'a> {
    /// `backup` or `move`.
    pub purpose: &'a str,
    /// For a move, the id of the move statement verified.
    pub move_id: Option<&'a [u8]>,
    /// Who signs it.
    pub signer: ManifestSigner<'a>,
}

/// Checks a manifest and opens its parts (rule 283, operation `verify_home_manifest`), against the chain, what the importer expects, and the
/// parts as it got them, in the manifest's order. Nothing of the package is given unless every part opened.
///
/// # Errors
/// Rule 283's codes, in its order: rule 48's, `wrong_account`, `unknown_bundle_head`, `unknown_key` (or `not_home` and `wrong_key_role`),
/// `bad_signature`, `wrong_package`, then for each part `wrong_package`, rule 236's codes or `too_large` past 32 MiB, and `truncated` for one
/// missing; then step 8's for the file list: `truncated`, `wrong_package`, and rule 286's.
pub fn verify_home_manifest(
    chain: &Chain,
    manifest: &[u8],
    expected: &Expected<'_>,
    secret: &[u8],
    parts: &[&[u8]],
    files: Option<&[u8]>,
) -> Result<VerifiedPackage> {
    verify_with(chain, manifest, expected, parts, files, &|header, ctx| header.opener(secret, KEM_X25519.into(), ctx))
}

/// What a manifest says of its package once rule 283's steps 1 to 6 passed: what a holder of no key keeps of one, as the home's relay does.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckedManifest {
    /// The package's id.
    pub package: [u8; PACKAGE_ID_LEN],
    /// `backup` or `move`.
    pub purpose: &'static str,
    /// For a move, the id of its statement.
    pub move_id: Option<[u8; HASH_LEN]>,
    /// Its place among its signer's packages.
    pub seq: u64,
    /// The version of the storage's layout it holds.
    pub storage: u32,
    /// How many parts it lists.
    pub parts: u64,
}

/// Checks a manifest without its parts and without a key (rule 283's steps 1 to 6): its decoding, the account, its head, its signer's key
/// and signature, then step 6 against `purpose` and `move_id` when the caller names a purpose, and always that an activation signs only a
/// move's. A relay, which holds no part and no key, checks a `package_ready` so (the home spec, rule 11); an importer checks the parts after.
///
/// # Errors
/// Rule 283's codes for its steps 1 to 6, in its order: rule 48's, `wrong_account`, `unknown_bundle_head`, `unknown_key` (or `not_home` and
/// `wrong_key_role`), `bad_signature`, `wrong_package`.
pub fn check_home_manifest(
    chain: &Chain,
    manifest: &[u8],
    signer: ManifestSigner<'_>,
    purpose: Option<&str>,
    move_id: Option<&[u8]>,
) -> Result<CheckedManifest> {
    let decoded = object::decode(ObjectType::HomeManifest, manifest)?;
    signed_by(chain, &decoded, signer, purpose.map(|purpose| (purpose, move_id)))?;
    let map = &decoded.map;
    let purpose = if text_of(map, "purpose")? == MOVE { MOVE } else { BACKUP };
    let move_id = map.get("move").map(|_| array_of::<HASH_LEN>(map, "move")).transpose()?;
    let parts = map.get("parts").and_then(Value::as_array).ok_or(Code::Internal)?.len();
    Ok(CheckedManifest {
        package: array_of::<PACKAGE_ID_LEN>(map, "package")?,
        purpose,
        move_id,
        seq: u64_of(map, "seq")?,
        storage: u32::try_from(u64_of(map, "storage")?).map_err(|_| Code::Internal)?,
        parts: u64::try_from(parts).map_err(|_| Code::Internal)?,
    })
}

/// Rule 283's steps 2 to 6 on a decoded manifest; step 6 compares the purpose and the move only when `expected` names them.
fn signed_by(chain: &Chain, decoded: &object::Decoded, signer: ManifestSigner<'_>, expected: Option<(&str, Option<&[u8]>)>) -> Result<()> {
    let map = &decoded.map;
    if array_of::<HASH_LEN>(map, "account")? != *chain.account() {
        return Err(Code::WrongAccount);
    }
    let bundle = bytes_of(map, "bundle")?;
    if !chain.holds(bundle) {
        return Err(Code::UnknownBundleHead);
    }
    let by = bytes_of(map, "by")?;
    let message = hash::signed_input(&decoded.body)?;
    match signer {
        ManifestSigner::Activation(activation) => {
            let key = ActivationKey::from_decoded(&object::decode(ObjectType::ActivationKey, activation)?)?;
            if by != key_id(KeyAlg::Named("ed25519"), &key.sign)? {
                return Err(Code::UnknownKey);
            }
            if !ed25519::PublicKey::parse(&key.sign)?.verify(&message, decoded.signature()?) {
                return Err(Code::BadSignature);
            }
        }
        ManifestSigner::Home => {
            let home = chain.home_at(bundle).ok_or(Code::NotHome)?;
            let key = home.keys.iter().find(|key| key.kid.as_slice() == by).ok_or(Code::UnknownKey)?;
            if key.role != Role::Background {
                return Err(Code::WrongKeyRole);
            }
            if !es256::verify(&key.pk, &message, decoded.signature()?) {
                return Err(Code::BadSignature);
            }
        }
    }
    let purpose = text_of(map, "purpose")?;
    let activation_not_move = matches!(signer, ManifestSigner::Activation(_)) && purpose != MOVE;
    // A Sylo brought back to the cloud (`back`) verified no statement of its own: it takes the home's backup or move of any statement, signed
    // by the home device, and never an activation's (rule 283, step 6).
    let unexpected = expected.is_some_and(|(wanted, move_id)| {
        if wanted == BACK {
            !matches!(signer, ManifestSigner::Home) || (purpose != MOVE && purpose != BACKUP)
        } else {
            purpose != wanted || map.get("move").and_then(Value::as_bytes) != move_id
        }
    });
    if unexpected || activation_not_move {
        return Err(Code::WrongPackage);
    }
    Ok(())
}

/// [`verify_home_manifest`] with each part opened by `open`, given its own header and the context it is expected to hold: with a given secret,
/// or with the one a keyring holds for the part's epoch. Rule 288's steps in rule 283's order: the manifest, a part more than it lists, each
/// part whole, and the file list last.
pub(crate) fn verify_with(
    chain: &Chain,
    manifest: &[u8],
    expected: &Expected<'_>,
    parts: &[&[u8]],
    files: Option<&[u8]>,
    open: OpenPart<'_>,
) -> Result<VerifiedPackage> {
    let mut opening = PackageOpening::begin(chain, manifest, expected)?;
    if u64::try_from(parts.len()).map_err(|_| Code::Internal)? > opening.parts() {
        return Err(Code::WrongPackage);
    }
    let mut data = Vec::new();
    for index in 0..opening.parts() {
        let part = parts.get(usize::try_from(index).map_err(|_| Code::Internal)?).ok_or(Code::Truncated)?;
        data.extend_from_slice(&opening.part(index, part, open)?.data);
    }
    opening.finish()?;
    opening.check_files(files)?;
    Ok(VerifiedPackage { package: opening.package, seq: opening.seq, storage: opening.storage, data, files: opening.files.take() })
}

/// How an importer opens a part once its own header arrived (rule 236's steps 2 to 4): with the header and the context rule 282 gives the part,
/// the opener of its segments, keyed by a given secret or by the one a keyring holds for the epoch the header names.
pub type OpenPart<'a> = &'a dyn Fn(&OwnHeader, &Map) -> Result<BackupOpener>;

/// A part's entry in its manifest (rule 283): its length and SHA-256.
#[derive(Debug, Clone, Copy)]
struct Listed {
    size: u64,
    hash: [u8; HASH_LEN],
}

/// Where a part being given is.
enum Reading {
    /// Before its own header is whole: the bytes so far.
    Header(Vec<u8>),
    /// Its segments opening as they come.
    Segments(BackupOpener),
    /// Its opening refused: the code goes out once the part's length and hash are checked, so a part is refused as it would be given whole.
    Failed(Code),
}

/// The part being given, piece by piece.
struct Giving {
    index: u64,
    hash: Sha256,
    length: u64,
    /// How many bytes its segments opened to.
    data: u64,
    reading: Reading,
}

/// What one piece of a part gives (rule 288).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Piece {
    /// The bytes of the segments it completed, in order. They are the package's only once the package is finished: a part's length and hash
    /// are checked at its last byte, and a later part may still be refused.
    pub data: Vec<u8>,
    /// Whether it was the part's last byte, and the part checked.
    pub done: bool,
}

/// A package being opened part by part (crypto objects spec, rule 288): its manifest checked once against the chain and what the importer
/// expects, then each part given in order, in pieces cut anywhere, and checked against its entry at its last byte. It holds at most one
/// segment of a part unread and one part's content key, which goes when the part ends, at any refusal, and when this drops. After a refusal
/// every later call gives the same code.
pub struct PackageOpening {
    account: [u8; HASH_LEN],
    package: [u8; PACKAGE_ID_LEN],
    seq: u64,
    storage: u32,
    listed: Vec<Listed>,
    sum: Option<FilesSum>,
    /// Whether the file list was checked (rule 283's step 8), and its entries.
    files_checked: bool,
    files: Option<Vec<FileEntry>>,
    next: u64,
    giving: Option<Giving>,
    refused: Option<Code>,
}

impl core::fmt::Debug for PackageOpening {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("PackageOpening").field("package", &self.package).field("next", &self.next).field("refused", &self.refused).finish_non_exhaustive()
    }
}

impl PackageOpening {
    /// Checks a manifest without its parts (rule 283's steps 1 to 6, as [`verify_home_manifest`] does) and starts opening its package.
    ///
    /// # Errors
    /// Rule 283's codes for its steps 1 to 6, in its order.
    pub fn begin(chain: &Chain, manifest: &[u8], expected: &Expected<'_>) -> Result<Self> {
        let decoded = object::decode(ObjectType::HomeManifest, manifest)?;
        signed_by(chain, &decoded, expected.signer, Some((expected.purpose, expected.move_id)))?;
        let map = &decoded.map;
        let mut listed = Vec::new();
        for entry in map.get("parts").and_then(Value::as_array).ok_or(Code::Internal)? {
            let entry = entry.as_map().ok_or(Code::Internal)?;
            listed.push(Listed { size: u64_of(entry, "size")?, hash: array_of::<HASH_LEN>(entry, "hash")? });
        }
        let sum = match map.get("files").and_then(Value::as_map) {
            Some(files) => Some(FilesSum { count: u64_of(files, "count")?, size: u64_of(files, "size")?, hash: array_of::<HASH_LEN>(files, "hash")? }),
            None => None,
        };
        Ok(Self {
            account: *chain.account(),
            package: array_of::<PACKAGE_ID_LEN>(map, "package")?,
            seq: u64_of(map, "seq")?,
            storage: u32::try_from(u64_of(map, "storage")?).map_err(|_| Code::Internal)?,
            listed,
            sum,
            files_checked: false,
            files: None,
            next: 0,
            giving: None,
            refused: None,
        })
    }

    /// The package's id.
    pub fn package(&self) -> &[u8; PACKAGE_ID_LEN] {
        &self.package
    }

    /// Its place among its signer's packages.
    pub fn seq(&self) -> u64 {
        self.seq
    }

    /// The version of the storage's layout it holds.
    pub fn storage(&self) -> u32 {
        self.storage
    }

    /// How many parts its manifest lists.
    pub fn parts(&self) -> u64 {
        u64::try_from(self.listed.len()).unwrap_or(u64::MAX)
    }

    /// The file list's entries once checked, for a package with files.
    pub fn files(&self) -> Option<&[FileEntry]> {
        self.files.as_deref()
    }

    /// Checks the file list as the importer got it (rule 283's step 8), once: before any part, as rule 288 reads a package, or after the last,
    /// as rule 283 does.
    ///
    /// # Errors
    /// Step 8's codes: `truncated`, `wrong_package`, and rule 286's; [`Code::Internal`] for a second check.
    pub fn check_files(&mut self, files: Option<&[u8]>) -> Result<()> {
        if let Some(code) = self.refused {
            return Err(code);
        }
        let checked = if self.files_checked { Err(Code::Internal) } else { checked_files(self.sum.as_ref(), files) };
        match checked {
            Ok(entries) => {
                self.files_checked = true;
                self.files = entries;
                Ok(())
            }
            Err(code) => Err(self.refuse(code)),
        }
    }

    /// Checks a file list read in pieces (rule 298) as [`Self::check_files`] checks one given whole, with the same codes for the same bytes:
    /// the importer took its entries from the pieces, and they are the package's once this passes. `None` for a list the importer can't get.
    ///
    /// # Errors
    /// As [`Self::check_files`].
    pub fn check_files_read(&mut self, read: Option<ReadList>) -> Result<()> {
        if let Some(code) = self.refused {
            return Err(code);
        }
        let checked = if self.files_checked { Err(Code::Internal) } else { checked_read(self.sum.as_ref(), read) };
        match checked {
            Ok(()) => {
                self.files_checked = true;
                self.files = None;
                Ok(())
            }
            Err(code) => Err(self.refuse(code)),
        }
    }

    /// Takes the next piece of part `index`, opening the segments it completes with `open`'s opener (rule 288). A part's first piece starts it;
    /// its last byte, the `size`th its entry names, checks its length and hash and then its opening, and ends it.
    ///
    /// # Errors
    /// For a piece while another part is being given, or one taking the part past its `size`: `wrong_package`. Starting a part: `wrong_package`
    /// for one past those the manifest lists, `out_of_order` for one out of its place or given again. At a part's last byte: `wrong_package`
    /// for another SHA-256; rule 236's codes for its opening; `too_large` for more than 32 MiB of data.
    pub fn part(&mut self, index: u64, bytes: &[u8], open: OpenPart<'_>) -> Result<Piece> {
        if let Some(code) = self.refused {
            return Err(code);
        }
        self.take(index, bytes, open).map_err(|code| self.refuse(code))
    }

    /// Ends the opening once every part was given (rule 288).
    ///
    /// # Errors
    /// `wrong_package` for a part given short of its `size`; `truncated` for a part the manifest lists that wasn't given.
    pub fn finish(&mut self) -> Result<()> {
        if let Some(code) = self.refused {
            return Err(code);
        }
        let outcome = if self.giving.is_some() {
            Err(Code::WrongPackage)
        } else if self.next < self.parts() {
            Err(Code::Truncated)
        } else {
            Ok(())
        };
        outcome.map_err(|code| self.refuse(code))
    }

    fn refuse(&mut self, code: Code) -> Code {
        self.refused = Some(code);
        self.giving = None;
        code
    }

    fn take(&mut self, index: u64, bytes: &[u8], open: OpenPart<'_>) -> Result<Piece> {
        match self.giving.as_ref().map(|giving| giving.index) {
            Some(giving) if giving != index => return Err(Code::WrongPackage),
            Some(_) => {}
            None if index >= self.parts() => return Err(Code::WrongPackage),
            None if index != self.next => return Err(Code::OutOfOrder),
            None => self.giving = Some(Giving { index, hash: Sha256::new(), length: 0, data: 0, reading: Reading::Header(Vec::new()) }),
        }
        let entry = *self.listed.get(usize::try_from(index).map_err(|_| Code::Internal)?).ok_or(Code::Internal)?;
        let ctx = part_context(&self.account, &self.package, index)?;
        let giving = self.giving.as_mut().ok_or(Code::Internal)?;
        let length = giving.length.checked_add(u64::try_from(bytes.len()).map_err(|_| Code::Internal)?).ok_or(Code::WrongPackage)?;
        if length > entry.size {
            return Err(Code::WrongPackage);
        }
        giving.hash.update(bytes);
        giving.length = length;
        let more = if length == entry.size { More::No } else { More::May };
        let mut out = Vec::new();
        giving.read(bytes, more, &ctx, open, &mut out);
        if more == More::May {
            return Ok(Piece { data: out, done: false });
        }
        let ended = self.giving.take().ok_or(Code::Internal)?;
        if <[u8; HASH_LEN]>::from(ended.hash.finalize()) != entry.hash {
            return Err(Code::WrongPackage);
        }
        match ended.reading {
            Reading::Failed(code) => return Err(code),
            Reading::Header(_) => return Err(Code::Internal),
            Reading::Segments(mut opener) => {
                opener.finish()?;
            }
        }
        if ended.data > PART_DATA_MAX {
            return Err(Code::TooLarge);
        }
        self.next = self.next.checked_add(1).ok_or(Code::Internal)?;
        Ok(Piece { data: out, done: true })
    }
}

impl Giving {
    /// Reads a piece into the part's header or segments, appending what its segments open to (none past 32 MiB) to `out`; a refusal is kept
    /// for the part's end. `More::No`: the piece ends the part, so a header it leaves unfinished is refused as one that ends early.
    fn read(&mut self, bytes: &[u8], more: More, ctx: &Map, open: OpenPart<'_>, out: &mut Vec<u8>) {
        if let Reading::Header(buffer) = &mut self.reading {
            buffer.extend_from_slice(bytes);
            let begun = OwnHeader::read(buffer, more).and_then(|header| match header {
                Some(header) => open(&header, ctx).map(|opener| Some((opener, buffer.split_off(header.len())))),
                None => Ok(None),
            });
            match begun {
                Ok(Some((opener, rest))) => {
                    self.reading = Reading::Segments(opener);
                    self.push(&rest, out);
                }
                Ok(None) => {}
                Err(code) => self.reading = Reading::Failed(code),
            }
            return;
        }
        self.push(bytes, out);
    }

    fn push(&mut self, bytes: &[u8], out: &mut Vec<u8>) {
        let Reading::Segments(opener) = &mut self.reading else {
            return;
        };
        match opener.push(bytes) {
            Ok(given) => {
                self.data = self.data.saturating_add(u64::try_from(given.len()).unwrap_or(u64::MAX));
                // Past 32 MiB the part is refused at its end, after its hash: nothing more of it goes out.
                if self.data <= PART_DATA_MAX {
                    out.extend_from_slice(&given);
                }
            }
            Err(code) => self.reading = Reading::Failed(code),
        }
    }
}
