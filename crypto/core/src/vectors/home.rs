//! Your Sylo on a computer's operations (crypto objects spec, rules 265 to 284) over the vectors' values: the home a chain names, tickets,
//! tunnel and channel proofs, the channel's handshake from pinned secrets and its messages from a key and a counter, move statements, a
//! home's releases and receipts, and a package's manifest with its parts.

use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use super::{Failure, In, Out, Outcome, Tree, cancelled, misuse, scopes_tree};
use crate::cbor::{Map, Value};
use crate::chain::Chain;
use crate::check::ScopeEpoch;
use crate::home::package::{self, Expected, FileEntry, ManifestSigner};
use crate::home::{self, ChannelGrant, ChannelOpener, LastTicket, MoveTo, channel};
use crate::keyring::{Keyring, Source};
use crate::keys::Activation;
use crate::object::ScopeKey;
use crate::secret::Secret;
use crate::verify::VerifiedReceipt;

/// The operations of this module that take no chain.
pub(super) const UNCHAINED: [&str; 8] = [
    "derive_channel_key",
    "channel_handshake",
    "channel_seal",
    "channel_open",
    "package_file_list",
    "package_file_list_pieces",
    "read_file_list_pieces",
    "check_package_file",
];

/// The operations of this module that check a chain first.
pub(super) const CHAINED: [&str; 12] = [
    "home_of",
    "verify_home_ticket",
    "verify_tunnel_proof",
    "verify_channel_proof",
    "verify_home_move",
    "open_home_release",
    "verify_home_receipt",
    "verify_home_receipts",
    "verify_home_manifest",
    "open_package_parts",
    "verify_mailbox_item",
    "open_epoch_link",
];

fn ids(inputs: In<'_>, name: &str) -> Result<Vec<[u8; 32]>, Failure> {
    if !inputs.has(name) {
        return Ok(Vec::new());
    }
    inputs.byte_items(name)?.into_iter().map(|id| id.try_into().map_err(|_| misuse(format!("`{name}` holds an id that isn't 32 bytes")))).collect()
}

pub(super) fn run(operation: &str, inputs: In<'_>) -> Outcome {
    match operation {
        "derive_channel_key" => Out::new().bytes("key", &home::channel_key(inputs.bytes("secret")?)?).done(),
        "package_file_list" => {
            let files = inputs.items("files")?.into_iter().map(file_entry).collect::<Result<Vec<_>, _>>()?;
            let (bytes, sum) = package::file_list(&files)?;
            Out::new().bytes("bytes", &bytes).int("count", sum.count)?.int("size", sum.size)?.bytes("hash", &sum.hash).done()
        }
        "package_file_list_pieces" => list_in_pages(inputs),
        "read_file_list_pieces" => list_in_pieces(inputs),
        "check_package_file" => {
            package::check_file(&FileEntry { hash: inputs.array_of("hash")?, size: inputs.uint("size")? }, inputs.bytes("bytes")?)?;
            Out::new().done()
        }
        "channel_handshake" => {
            let pinned = channel::Pinned {
                responder_secret: inputs.bytes("responder_secret")?,
                initiator_static: inputs.bytes("initiator_static")?,
                initiator_ephemeral: inputs.bytes("initiator_ephemeral")?,
                responder_ephemeral: inputs.bytes("responder_ephemeral")?,
            };
            let tamper = if inputs.has("tamper") {
                let tamper = inputs.object("tamper")?;
                let message = u8::try_from(tamper.uint("message")?).ok().filter(|message| matches!(message, 1 | 2));
                Some((message.ok_or_else(|| misuse("tamper names message 1 or 2"))?, tamper.bytes("with")?))
            } else {
                None
            };
            let done = channel::handshake_with(inputs.bytes("prologue_account")?, inputs.bytes("ticket")?, &pinned, tamper)?;
            Out::new()
                .bytes("message1", &done.message1)
                .bytes("message2", &done.message2)
                .bytes("hash", &done.hash)
                .bytes("initiator_key", done.initiator_key.expose())
                .bytes("responder_key", done.responder_key.expose())
                .done()
        }
        "channel_seal" => {
            // `pad` zero bytes after the plaintext, so a case reaches the limit without a large file.
            let mut plaintext = inputs.bytes("plaintext")?.to_vec();
            if inputs.has("pad") {
                let pad = usize::try_from(inputs.uint("pad")?).map_err(|_| misuse("pad too large"))?;
                plaintext.resize(plaintext.len().checked_add(pad).ok_or_else(|| misuse("pad overflows"))?, 0);
            }
            let (message, key) = channel::seal_at(inputs.bytes("key")?, inputs.uint("n")?, &plaintext)?;
            Out::new().bytes("message", &message).bytes("key", key.expose()).done()
        }
        "channel_open" => {
            let messages = inputs.byte_items("messages")?;
            let (plaintexts, key) = channel::open_at(inputs.bytes("key")?, inputs.uint("n")?, &messages)?;
            let plaintexts = plaintexts.iter().map(|plaintext| Tree::Bytes(plaintext.to_vec())).collect();
            Out::new().tree("plaintexts", Tree::Array(plaintexts)).bytes("key", key.expose()).done()
        }
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

pub(super) fn chained(operation: &str, chain: &Chain, inputs: In<'_>) -> Outcome {
    match operation {
        "home_of" => {
            let out = Out::new().bytes("account", chain.account()).int("seq", chain.seq()?.into())?.bytes("head", &chain.head()?);
            match chain.home() {
                Some(device) => out.bytes("device", &device).done(),
                None => out.done(),
            }
        }
        "verify_home_ticket" => {
            let last = if inputs.has("last") {
                let last = inputs.object("last")?;
                Some(LastTicket { at: last.uint("at")?, id: last.array_of("id")? })
            } else {
                None
            };
            let ticket = home::verify_home_ticket(chain, inputs.bytes("ticket")?, inputs.uint("now")?, last)?;
            Out::new()
                .bytes("id", &ticket.id)
                .bytes("device", &ticket.device)
                .bytes("activation", &ticket.activation)
                .bytes("activation_id", &ticket.activation_id)
                .bytes("key", &ticket.key)
                .int("at", ticket.at)?
                .int("exp", ticket.exp)?
                .done()
        }
        "verify_tunnel_proof" => {
            let last = if inputs.has("last") { Some(inputs.uint("last")?) } else { None };
            let (proof, challenge, ticket) = (inputs.bytes("proof")?, inputs.bytes("challenge")?, inputs.bytes("ticket")?);
            let verified = home::verify_tunnel_proof(chain, proof, challenge, ticket, inputs.uint("now")?, last)?;
            Out::new().bytes("id", &verified.id).bytes("device", &verified.device).int("at", verified.at)?.done()
        }
        "verify_channel_proof" => {
            let cancelled = cancelled(inputs)?;
            let grant = inputs.optional_bytes("intent")?.map(|intent| ChannelGrant { intent, cancelled: &cancelled });
            match home::verify_channel_proof(chain, inputs.bytes("proof")?, inputs.bytes("hash")?, inputs.uint("now")?, grant)? {
                ChannelOpener::Device(signed) => Out::new().bytes("device", &signed.device).text("role", signed.role.name()).done(),
                ChannelOpener::Grant { grant, kind, scopes, exp, signed } => Out::new()
                    .bytes("grant", &grant)
                    .text("kind", kind.name())
                    .tree("scopes", scopes_tree(&scopes)?)
                    .int("exp", exp)?
                    .bytes("device", &signed.device)
                    .text("role", signed.role.name())
                    .done(),
            }
        }
        "verify_home_move" => {
            let taken = ids(inputs, "taken")?;
            let current: Option<[u8; 32]> = if inputs.has("current") { Some(inputs.array_of("current")?) } else { None };
            let verified = home::verify_home_move(chain, inputs.bytes("move")?, inputs.uint("now")?, &taken, current.as_ref())?;
            let out = Out::new().bytes("id", &verified.id);
            let out = match verified.to {
                MoveTo::Device(device) => out.bytes("to", &device),
                MoveTo::Cloud => out.text("to", home::CLOUD),
            };
            out.bytes("device", &verified.signed.device).text("role", verified.signed.role.name()).int("exp", verified.exp)?.done()
        }
        "open_home_release" => {
            let activation = Activation::from_secret(Secret::copy_from(inputs.bytes("activation_secret")?)?)?;
            let keys = home::open_home_release(chain, inputs.bytes("receipt")?, inputs.bytes("intent")?, &activation, inputs.bytes("release")?)?;
            super::released(&keys)
        }
        "verify_home_receipt" => {
            let receipt = home::verify_home_receipt(chain, inputs.bytes("receipt")?, inputs.bytes("intent")?, inputs.bytes("activation")?)?;
            Out::new().bytes("id", &receipt.id).int("seq", receipt.seq)?.tree("scopes", scopes_tree(&receipt.scopes)?).int("due", receipt.due)?.done()
        }
        "verify_home_receipts" => {
            let previous = if inputs.has("previous") {
                let previous = inputs.object("previous")?;
                Some(VerifiedReceipt { id: previous.array_of("id")?, seq: previous.uint("seq")? })
            } else {
                None
            };
            let receipt = home::verify_home_receipts(chain, inputs.bytes("receipt")?, previous)?;
            Out::new().bytes("id", &receipt.id).int("seq", receipt.seq)?.done()
        }
        "verify_home_manifest" => manifest(chain, inputs),
        "open_package_parts" => parts(chain, inputs),
        "verify_mailbox_item" => {
            let verified = home::verify_mailbox_item(chain, inputs.bytes("intent")?, inputs.bytes("item")?, inputs.text("id")?, inputs.uint("now")?)?;
            Out::new()
                .bytes("id", &verified.id)
                .bytes("device", &verified.signed.device)
                .text("role", verified.signed.role.name())
                .int("exp", verified.exp)?
                .done()
        }
        "open_epoch_link" => epoch_link(chain, inputs),
        other => Err(misuse(format!("no operation `{other}`"))),
    }
}

/// `open_epoch_link` (rule 292): the held secrets in a keyring whose source stays live, and the secret it reads `epoch` of `scope` with.
fn epoch_link(chain: &Chain, inputs: In<'_>) -> Outcome {
    let epoch_of = |value: u64| u32::try_from(value).map_err(|_| misuse("an epoch past 2^32 - 1"));
    let keys = inputs
        .items("held")?
        .into_iter()
        .map(|held| {
            let scope = ScopeEpoch { scope: String::from(held.text("scope")?), epoch: epoch_of(held.uint("epoch")?)? };
            Ok(ScopeKey { scope, secret: Secret::copy_from(held.bytes("secret")?)? })
        })
        .collect::<Result<Vec<_>, Failure>>()?;
    let source =
        Source { intent: [0; 32], parent: None, receipt: None, account: *chain.account(), exp: u64::MAX, signers: Vec::new(), routine: None, task: None };
    let mut keyring = Keyring::default();
    keyring.add(keys, &source)?;
    let secret = keyring.reach(chain, inputs.text("scope")?, epoch_of(inputs.uint("epoch")?)?, 0)?;
    Out::new().bytes("secret", secret.expose()).done()
}

/// `verify_home_manifest`, with the keyless check beside it (rule 283).
fn manifest(chain: &Chain, inputs: In<'_>) -> Outcome {
    let activation = inputs.optional_bytes("activation")?;
    let signer = activation.map_or(ManifestSigner::Home, ManifestSigner::Activation);
    let expected = Expected { purpose: inputs.text("purpose")?, move_id: inputs.optional_bytes("move")?, signer };
    let parts = inputs.byte_items("parts")?;
    let manifest = inputs.bytes("manifest")?;
    // Every case runs the keyless check too (steps 1 to 6, as a relay checks a `package_ready`): it refuses as the whole check does
    // up to the parts, and takes what the parts alone break.
    let checked = package::check_home_manifest(chain, manifest, signer, Some(expected.purpose), expected.move_id);
    let files = inputs.optional_bytes("files")?;
    let verified = package::verify_home_manifest(chain, manifest, &expected, inputs.bytes("secret")?, &parts, files);
    let agrees = match (&checked, &verified) {
        (Err(keyless), Err(whole)) => keyless == whole,
        (Ok(_), Err(_)) => true,
        (Ok(keyless), Ok(whole)) => keyless.package == whole.package && keyless.seq == whole.seq && keyless.storage == whole.storage,
        (Err(_), Ok(_)) => false,
    };
    if !agrees {
        return Err(misuse("the keyless manifest check disagrees with the whole one"));
    }
    let verified = verified?;
    let out =
        Out::new().bytes("package", &verified.package).int("seq", verified.seq)?.int("storage", u64::from(verified.storage))?.bytes("data", &verified.data);
    match verified.files {
        Some(entries) => out.value("files", &files_value(&entries)?).done(),
        None => out.done(),
    }
}

/// `open_package_parts` (rule 288): the manifest and the file list checked once, each step's piece of a part given in turn, then the end.
fn parts(chain: &Chain, inputs: In<'_>) -> Outcome {
    let signer = inputs.optional_bytes("activation")?.map_or(ManifestSigner::Home, ManifestSigner::Activation);
    let expected = Expected { purpose: inputs.text("purpose")?, move_id: inputs.optional_bytes("move")?, signer };
    let secret = inputs.bytes("secret")?;
    let mut opening = package::PackageOpening::begin(chain, inputs.bytes("manifest")?, &expected)?;
    // The file list whole, or in pieces as rule 298 reads one, whose entries the pieces gave.
    let mut pieced = None;
    if inputs.has("file_pieces") {
        if inputs.has("files") {
            return Err(misuse("a case gives the file list whole or in pieces, not both"));
        }
        let (entries, read) = read_pieces(&inputs.byte_items("file_pieces")?);
        opening.check_files_read(Some(read))?;
        pieced = Some(entries);
    } else {
        opening.check_files(inputs.optional_bytes("files")?)?;
    }
    let mut data = Vec::new();
    for step in inputs.items("steps")? {
        let piece = opening.part(step.uint("part")?, step.bytes("bytes")?, &|header, ctx| header.opener(secret, crate::kem::KEM_X25519.into(), ctx))?;
        data.extend_from_slice(&piece.data);
    }
    opening.finish()?;
    let out = Out::new().bytes("package", opening.package()).int("seq", opening.seq())?.int("storage", u64::from(opening.storage()))?.bytes("data", &data);
    match pieced.as_deref().or_else(|| opening.files()) {
        Some(entries) => out.value("files", &files_value(entries)?).done(),
        None => out.done(),
    }
}

/// `pieces` given in turn to a reader of a file list (rule 298): the entries they gave, and what its end gave.
fn read_pieces(pieces: &[&[u8]]) -> (Vec<FileEntry>, package::ReadList) {
    let mut reader = package::FileListReader::new();
    let mut entries = Vec::new();
    for piece in pieces {
        entries.extend(reader.push(piece));
    }
    (entries, reader.finish())
}

/// `read_file_list_pieces` (rule 298): the list's entries, its count, sum of sizes and hash, or its code; held to the whole list's reading of
/// the same bytes, which must give the same entries or the same code.
fn list_in_pieces(inputs: In<'_>) -> Outcome {
    let pieces = inputs.byte_items("pieces")?;
    let (entries, read) = read_pieces(&pieces);
    let whole = pieces.concat();
    let agrees = match (package::read_file_list(&whole), &read.read) {
        (Ok(listed), Ok(_)) => listed == entries,
        (Err(whole), Err(cut)) => whole == *cut,
        _ => false,
    };
    if !agrees || read.hash != crate::hash::sha256(&whole) {
        return Err(misuse("the file list read in pieces disagrees with the whole one"));
    }
    let (count, size) = read.read?;
    Out::new().value("files", &files_value(&entries)?).int("count", count)?.int("size", size)?.bytes("hash", &read.hash).done()
}

/// `package_file_list_pieces` (rule 298): the list of every page's files, held to the list of all of them made at once.
fn list_in_pages(inputs: In<'_>) -> Outcome {
    let mut writer = package::FileListWriter::new();
    let mut all = Vec::new();
    let mut refused = None;
    for page in inputs.array("pages")? {
        let Tree::Array(items) = page else { return Err(misuse("`pages` holds a non-array")) };
        let mut files = Vec::with_capacity(items.len());
        for item in items {
            let Tree::Map(members) = item else { return Err(misuse("a page holds a non-object")) };
            files.push(file_entry(In(members))?);
        }
        all.extend_from_slice(&files);
        if let Err(code) = writer.add(&files) {
            refused.get_or_insert(code);
        }
    }
    let made = match refused {
        Some(code) => Err(code),
        None => writer.finish(),
    };
    if made != package::file_list(&all) {
        return Err(misuse("the file list made from pages disagrees with the one made at once"));
    }
    let (bytes, sum) = made?;
    Out::new().bytes("bytes", &bytes).int("count", sum.count)?.int("size", sum.size)?.bytes("hash", &sum.hash).done()
}

/// A file list's entry as a case writes it: `hash` and `size`.
fn file_entry(entry: In<'_>) -> Result<FileEntry, Failure> {
    Ok(FileEntry { hash: entry.array_of("hash")?, size: entry.uint("size")? })
}

/// A file list's entries as an operation gives them.
fn files_value(entries: &[FileEntry]) -> Result<Value, Failure> {
    let mut items = Vec::with_capacity(entries.len());
    for entry in entries {
        let size = i64::try_from(entry.size).map_err(|_| misuse("a file's size past 2^63"))?;
        items.push(Value::Map(Map::new().with("hash", Value::bytes(&entry.hash))?.with("size", Value::Int(size))?));
    }
    Ok(Value::Array(items))
}
