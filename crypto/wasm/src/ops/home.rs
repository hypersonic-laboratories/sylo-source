//! Your Sylo on a computer (crypto objects spec, rules 265 to 284): the home a chain names; the checks of tickets, tunnel proofs, channel
//! proofs, move statements, home receipts and manifests against a kept chain; and the home channel, its initiator and responder behind
//! handles, whose keys never leave the instance and are wiped when the channel ends, at any refusal, or when its handle drops.

use sylo_crypto_core::Code;
use sylo_crypto_core::chain::Chain;
use sylo_crypto_core::home::channel::{self, Channel, Initiator};
use sylo_crypto_core::home::package::{self, Expected, FileEntry, FileListReader, FileListWriter, ManifestFields, ManifestSigner, PackageOpening, PartSum};
use sylo_crypto_core::home::{self, ChannelGrant, ChannelOpener, LastTicket, MoveTo};
use sylo_crypto_core::random::Random;
use sylo_crypto_core::verify::VerifiedReceipt;

use super::chain::cancel_records;
use super::{Args, Fault, Object, State, int, misuse, results, unknown};
use crate::tape::Tape;

/// The home channel's ends an instance holds: an initiator between its two messages, and an open channel from either end.
#[derive(Debug)]
pub(crate) enum End {
    Initiator(Box<Initiator>),
    Channel(Box<Channel>),
}

/// A file list being read in pieces or made from pages of files (crypto objects spec, rule 298): keyless, so any caller may hold one, and
/// the call that ends it consumes it.
#[derive(Debug)]
pub(crate) enum FileList {
    Reading(FileListReader),
    Writing(FileListWriter),
}

/// A package being opened part by part (crypto objects spec, rule 288), bound to the activation whose keyring opens its parts.
#[derive(Debug)]
pub(crate) struct Opening {
    activation: u32,
    opening: PackageOpening,
}

fn scopes(list: &[sylo_crypto_core::check::ScopeEpoch]) -> Tape {
    Tape::Array(list.iter().map(|scope| results([("scope", Tape::text(&scope.scope)), ("epoch", Tape::Int(i64::from(scope.epoch)))])).collect())
}

fn ids(args: Args<'_>, name: &str) -> Result<Vec<[u8; 32]>, Fault> {
    args.byte_list(name)?.into_iter().map(|id| <[u8; 32]>::try_from(id).map_err(|_| misuse(format!("`{name}` holds an id that isn't 32 bytes")))).collect()
}

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    match operation {
        "home_channel.initiate" => {
            let (initiator, message) = channel::initiate(args.bytes("account")?, args.bytes("ticket")?, args.array_of("key")?, random)?;
            let handle = state.keep(Object::Home(End::Initiator(Box::new(initiator))))?;
            Ok(results([("handle", handle), ("message", Tape::Bytes(message))]))
        }
        "home_channel.finish" => {
            let handle = args.handle("handle")?;
            let End::Initiator(initiator) = state.take_home(handle, "an initiator")? else {
                return Err(misuse("not an initiator"));
            };
            // The initiator's secrets go whatever the outcome: a refused handshake leaves nothing behind the handle.
            let channel = initiator.finish(args.bytes("message")?)?;
            let hash = Tape::bytes(channel.hash());
            let handle = state.keep(Object::Home(End::Channel(Box::new(channel))))?;
            Ok(results([("handle", handle), ("hash", hash)]))
        }
        "home_channel.respond" => {
            let sylo = state.sylo(args.handle("activation")?)?;
            let (channel, message) =
                channel::respond(sylo.activation.secret().expose(), args.bytes("account")?, args.bytes("ticket")?, args.bytes("message")?, random)?;
            let hash = Tape::bytes(channel.hash());
            let handle = state.keep(Object::Home(End::Channel(Box::new(channel))))?;
            Ok(results([("handle", handle), ("message", Tape::Bytes(message)), ("hash", hash)]))
        }
        "home_channel.seal" | "home_channel.open" => {
            let handle = args.handle("handle")?;
            let channel = state.home_channel_mut(handle)?;
            let outcome = if operation == "home_channel.seal" {
                channel.seal(args.bytes("plaintext")?).map(|message| results([("message", Tape::Bytes(message))]))
            } else {
                channel.open(args.bytes("message")?).map(|plaintext| results([("plaintext", Tape::bytes(&plaintext))]))
            };
            // Any refusal ends the channel (rule 275): its keys are wiped, and its handle goes with it.
            if outcome.is_err() {
                state.take_home(handle, "a channel")?;
            }
            Ok(outcome?)
        }
        "activation.channel_key" => {
            let key = home::channel_key(state.sylo(args.handle("handle")?)?.activation.secret().expose())?;
            Ok(results([("key", Tape::bytes(&key))]))
        }
        "activation.sign_manifest" => {
            let sylo = state.sylo(args.handle("handle")?)?;
            // Each part's sum, which the exporter kept as it sent the part (rule 283's `parts`).
            let mut parts = Vec::new();
            for part in args.maps("parts")? {
                parts.push(PartSum { hash: *part.array_of("hash")?, size: part.uint("size")? });
            }
            let fields = ManifestFields {
                bundle: args.array_of("bundle")?,
                package: args.array_of("package")?,
                move_id: Some(args.array_of("move")?),
                seq: args.uint("seq")?,
                storage: u32::try_from(args.uint("storage")?).map_err(|_| Code::InvalidObject)?,
                parts: &parts,
                at: args.uint("at")?,
                files: None,
            };
            Ok(results([("manifest", Tape::Bytes(package::sign_manifest(&sylo.activation, args.array_of("account")?, &fields, random)?))]))
        }
        "activation.begin_package" | "package_open.part" | "package_open.finish" => opening(operation, args, state),
        "package.file_list"
        | "package.read_file_list"
        | "package.file_list_reader"
        | "package.file_list_writer"
        | "file_list_read.piece"
        | "file_list_read.end"
        | "file_list_write.add"
        | "file_list_write.end" => file_lists(operation, args, state),
        "package.check_file" => {
            package::check_file(&FileEntry { hash: *args.array_of("hash")?, size: args.uint("size")? }, args.bytes("bytes")?)?;
            Ok(results([]))
        }
        "mailbox_item.binding" => {
            Ok(results([("binding", super::from_value(&sylo_crypto_core::cbor::Value::Map(home::item_binding(args.bytes("item")?, args.text("id")?)?)))]))
        }
        "package.begin" => {
            let chain = state.chain(args.handle("chain")?)?;
            let (sealer, header) = package::begin_part(chain, args.array_of("package")?, args.uint("part")?, args.uint("now")?, random)?;
            let backup = Tape::bytes(sealer.backup());
            let handle = state.keep(Object::BackupSealer(Box::new(sealer)))?;
            Ok(results([("handle", handle), ("backup", backup), ("header", Tape::Bytes(header))]))
        }
        _ => Err(unknown(operation)),
    }
}

/// A package's file list made or read whole, or behind a handle in pages and pieces (crypto objects spec, rules 286 and 298).
fn file_lists(operation: &str, args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    match operation {
        "package.file_list" => {
            // One page: the same list as `package::file_list` makes (rule 298), with one maker in the module.
            let mut writer = FileListWriter::new();
            writer.add(&file_entries(args)?)?;
            let (bytes, sum) = writer.finish()?;
            Ok(results([("bytes", Tape::Bytes(bytes)), ("count", int(sum.count)?), ("size", int(sum.size)?), ("hash", Tape::bytes(&sum.hash))]))
        }
        "package.file_list_reader" => Ok(results([("handle", state.keep(Object::FileList(Box::new(FileList::Reading(FileListReader::new()))))?)])),
        "package.file_list_writer" => Ok(results([("handle", state.keep(Object::FileList(Box::new(FileList::Writing(FileListWriter::new()))))?)])),
        "file_list_read.piece" => {
            let FileList::Reading(reader) = state.file_list_mut(args.handle("handle")?)? else { return Err(misuse("not a file list being read")) };
            let entries = reader.push(args.bytes("bytes")?);
            Ok(results([("files", files_tape(Some(&entries))?)]))
        }
        "file_list_read.end" => {
            let FileList::Reading(reader) = state.take_file_list(args.handle("handle")?)? else { return Err(misuse("not a file list being read")) };
            let read = reader.finish();
            let (count, size) = read.read?;
            Ok(results([("count", int(count)?), ("size", int(size)?), ("hash", Tape::bytes(&read.hash))]))
        }
        "file_list_write.add" => {
            let files = file_entries(args)?;
            let FileList::Writing(writer) = state.file_list_mut(args.handle("handle")?)? else { return Err(misuse("not a file list being made")) };
            writer.add(&files)?;
            Ok(results([]))
        }
        "file_list_write.end" => {
            let FileList::Writing(writer) = state.take_file_list(args.handle("handle")?)? else { return Err(misuse("not a file list being made")) };
            let (bytes, sum) = writer.finish()?;
            Ok(results([("bytes", Tape::Bytes(bytes)), ("count", int(sum.count)?), ("size", int(sum.size)?), ("hash", Tape::bytes(&sum.hash))]))
        }
        "package.read_file_list" => {
            // One piece: the same entries and codes as `package::read_file_list` gives (rule 298), with one reader in the module.
            let (entries, read) = read_whole(args.bytes("bytes")?);
            read.read?;
            Ok(results([("files", files_tape(Some(&entries))?)]))
        }
        _ => Err(unknown(operation)),
    }
}

/// A package opened part by part (crypto objects spec, rule 288): its manifest and file list checked once into an opening bound to the
/// activation, then each piece of a part with that activation's keyring, then the end.
fn opening(operation: &str, args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    match operation {
        "activation.begin_package" => {
            let activation = args.handle("handle")?;
            state.sylo(activation)?;
            state.chain(args.handle("chain")?)?;
            let list = args.optional_handle("list")?;
            let files = args.optional_bytes("files")?;
            if list.is_some() && files.is_some() {
                return Err(misuse("a file list is given whole or read in pieces, not both"));
            }
            // A list read in pieces is consumed by the opening that names it, whatever its check gives; one given whole is read as one piece,
            // with the same codes (rule 298). Its entries are what the pieces gave.
            let (entries, read) = match (list, files) {
                (Some(handle), _) => match state.take_file_list(handle)? {
                    FileList::Reading(reader) => (Vec::new(), Some(reader.finish())),
                    FileList::Writing(_) => return Err(misuse("not a file list being read")),
                },
                (None, Some(bytes)) => {
                    let (entries, read) = read_whole(bytes);
                    (entries, Some(read))
                }
                (None, None) => (Vec::new(), None),
            };
            let chain = state.chain(args.handle("chain")?)?;
            let mut opening = PackageOpening::begin(chain, args.bytes("manifest")?, &expected(args)?)?;
            // The file list goes before any part (rule 288), so what the importer fetches next is known to be the package's.
            opening.check_files_read(read)?;
            let (pkg, seq, storage, parts) =
                (Tape::bytes(opening.package()), int(opening.seq())?, Tape::Int(i64::from(opening.storage())), int(opening.parts())?);
            let files = files_tape(Some(&entries))?;
            let handle = state.keep(Object::PackageOpening(Box::new(Opening { activation, opening })))?;
            Ok(results([("handle", handle), ("package", pkg), ("seq", seq), ("storage", storage), ("parts", parts), ("files", files)]))
        }
        "package_open.part" => {
            let (activation, chain) = (args.handle("activation")?, args.handle("chain")?);
            let (index, bytes, now) = (args.uint("part")?, args.bytes("bytes")?, args.uint("now")?);
            state.with_package_opening(args.handle("handle")?, |state, opening| {
                if opening.activation != activation {
                    return Err(misuse("another activation's package opening"));
                }
                state.with_sylo_and_chain(activation, chain, |sylo, chain| {
                    let piece = sylo.keyring.open_package_part(chain, &mut opening.opening, index, bytes, now)?;
                    Ok(results([("data", Tape::Bytes(piece.data)), ("done", Tape::Bool(piece.done))]))
                })
            })
        }
        "package_open.finish" => state.with_package_opening(args.handle("handle")?, |_, opening| {
            opening.opening.finish()?;
            Ok(results([]))
        }),
        _ => Err(unknown(operation)),
    }
}

fn expected(args: Args<'_>) -> Result<Expected<'_>, Fault> {
    let signer = args.optional_bytes("signer")?.map_or(ManifestSigner::Home, ManifestSigner::Activation);
    Ok(Expected { purpose: args.text("purpose")?, move_id: args.optional_bytes("move")?, signer })
}

/// A browser's channel proof (crypto objects rules 273 and 285), made as a companion proof is, with no chain: the body and the message its
/// `WebCrypto` session key signs, then the proof from that signature.
pub(super) fn browser_proof(operation: &str, args: Args<'_>) -> Result<Tape, Fault> {
    match operation {
        "channel_proof.prepare" => {
            let (body, message) = home::browser_channel_proof_body(
                args.array_of("account")?,
                args.array_of("bundle")?,
                args.array_of("hash")?,
                args.array_of("grant")?,
                args.array_of("browser")?,
            )?;
            Ok(results([("body", Tape::Bytes(body)), ("message", Tape::Bytes(message))]))
        }
        "channel_proof.finish" => {
            let proof = home::browser_channel_proof(args.bytes("body")?, args.array_of("browser")?, args.bytes("signature")?)?;
            Ok(results([("proof", Tape::Bytes(proof))]))
        }
        _ => Err(unknown(operation)),
    }
}

/// A file list given whole, read as one piece (rule 298): its entries, and what its end gave.
fn read_whole(bytes: &[u8]) -> (Vec<FileEntry>, package::ReadList) {
    let mut reader = FileListReader::new();
    let entries = reader.push(bytes);
    (entries, reader.finish())
}

/// The files a call names in `files`, each `hash` and `size`.
fn file_entries(args: Args<'_>) -> Result<Vec<FileEntry>, Fault> {
    let mut files = Vec::new();
    for entry in args.maps("files")? {
        files.push(FileEntry { hash: *entry.array_of("hash")?, size: entry.uint("size")? });
    }
    Ok(files)
}

/// A file list's entries for the caller, each `hash` and `size`: an empty array for a package with no files.
fn files_tape(entries: Option<&[FileEntry]>) -> Result<Tape, Fault> {
    let mut items = Vec::new();
    for entry in entries.unwrap_or_default() {
        items.push(results([("hash", Tape::bytes(&entry.hash)), ("size", int(entry.size)?)]));
    }
    Ok(Tape::Array(items))
}

/// The checks of a home's objects against a kept chain.
pub(super) fn verifier(operation: &str, args: Args<'_>, chain: &Chain) -> Result<Tape, Fault> {
    match operation {
        "chain.home" => Ok(results([("device", chain.home().map_or(Tape::Null, |device| Tape::bytes(&device)))])),
        "home_ticket.verify" => {
            let last = if args.present("last") && *args.get("last")? != Tape::Null {
                let last = args.map("last")?;
                Some(LastTicket { at: last.uint("at")?, id: *last.array_of("id")? })
            } else {
                None
            };
            let ticket = home::verify_home_ticket(chain, args.bytes("ticket")?, args.uint("now")?, last)?;
            Ok(results([
                ("id", Tape::bytes(&ticket.id)),
                ("device", Tape::bytes(&ticket.device)),
                ("activation", Tape::bytes(&ticket.activation)),
                ("activationId", Tape::bytes(&ticket.activation_id)),
                ("key", Tape::bytes(&ticket.key)),
                ("at", int(ticket.at)?),
                ("exp", int(ticket.exp)?),
            ]))
        }
        "tunnel_proof.verify" => {
            let (proof, challenge, ticket) = (args.bytes("proof")?, args.bytes("challenge")?, args.bytes("ticket")?);
            let verified = home::verify_tunnel_proof(chain, proof, challenge, ticket, args.uint("now")?, args.nullable_uint("last")?)?;
            Ok(results([("id", Tape::bytes(&verified.id)), ("device", Tape::bytes(&verified.device)), ("at", int(verified.at)?)]))
        }
        "channel_proof.verify" => {
            let cancelled = cancel_records(args)?;
            let grant = args.optional_bytes("intent")?.map(|intent| ChannelGrant { intent, cancelled: &cancelled });
            match home::verify_channel_proof(chain, args.bytes("proof")?, args.bytes("hash")?, args.uint("now")?, grant)? {
                ChannelOpener::Device(signed) => Ok(results([("device", Tape::bytes(&signed.device)), ("role", Tape::text(signed.role.name()))])),
                ChannelOpener::Grant { grant, kind, scopes: granted, exp, signed } => Ok(results([
                    ("grant", Tape::bytes(&grant)),
                    ("kind", Tape::text(kind.name())),
                    ("scopes", scopes(&granted)),
                    ("exp", int(exp)?),
                    ("device", Tape::bytes(&signed.device)),
                    ("role", Tape::text(signed.role.name())),
                ])),
            }
        }
        "home_move.verify" => {
            let taken = ids(args, "taken")?;
            let verified = home::verify_home_move(chain, args.bytes("move")?, args.uint("now")?, &taken, args.optional_array_of("current")?)?;
            let to = match verified.to {
                MoveTo::Device(device) => Tape::bytes(&device),
                MoveTo::Cloud => Tape::text(home::CLOUD),
            };
            Ok(results([
                ("id", Tape::bytes(&verified.id)),
                ("to", to),
                ("device", Tape::bytes(&verified.signed.device)),
                ("role", Tape::text(verified.signed.role.name())),
                ("exp", int(verified.exp)?),
            ]))
        }
        "mailbox_item.verify" => {
            let verified = home::verify_mailbox_item(chain, args.bytes("intent")?, args.bytes("item")?, args.text("id")?, args.uint("now")?)?;
            Ok(results([
                ("id", Tape::bytes(&verified.id)),
                ("device", Tape::bytes(&verified.signed.device)),
                ("role", Tape::text(verified.signed.role.name())),
                ("exp", int(verified.exp)?),
            ]))
        }
        "home_receipt.verify" => {
            let receipt = home::verify_home_receipt(chain, args.bytes("receipt")?, args.bytes("intent")?, args.bytes("activation")?)?;
            Ok(results([("id", Tape::bytes(&receipt.id)), ("seq", int(receipt.seq)?), ("scopes", scopes(&receipt.scopes)), ("due", int(receipt.due)?)]))
        }
        "home_manifest.check" => {
            let signer = args.optional_bytes("signer")?.map_or(ManifestSigner::Home, ManifestSigner::Activation);
            let checked = package::check_home_manifest(chain, args.bytes("manifest")?, signer, args.optional_text("purpose")?, args.optional_bytes("move")?)?;
            Ok(results([
                ("package", Tape::bytes(&checked.package)),
                ("purpose", Tape::text(checked.purpose)),
                ("move", checked.move_id.map_or(Tape::Null, |id| Tape::bytes(&id))),
                ("seq", int(checked.seq)?),
                ("storage", Tape::Int(i64::from(checked.storage))),
                ("parts", int(checked.parts)?),
            ]))
        }
        "home_receipt.verify_chain" => {
            let previous = if args.present("previous") && *args.get("previous")? != Tape::Null {
                let previous = args.map("previous")?;
                Some(VerifiedReceipt { id: *previous.array_of("id")?, seq: previous.uint("seq")? })
            } else {
                None
            };
            let receipt = home::verify_home_receipts(chain, args.bytes("receipt")?, previous)?;
            Ok(results([("id", Tape::bytes(&receipt.id)), ("seq", int(receipt.seq)?)]))
        }
        _ => Err(unknown(operation)),
    }
}

/// A home's release opened into the runtime's keyring (rule 281): checked against the home device's key, never the key set.
pub(super) fn open_home_release(args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    let (handle, chain) = (args.handle("handle")?, args.handle("chain")?);
    state.with_sylo_and_chain(handle, chain, |sylo, chain| {
        let (receipt, intent) = (args.bytes("receipt")?, args.bytes("intent")?);
        let keys = home::open_home_release(chain, receipt, intent, &sylo.activation, args.bytes("release")?)?;
        let receipt_id = sylo_crypto_core::object::decode(sylo_crypto_core::object::ObjectType::HomeReceipt, receipt)?.id()?;
        let decoded = sylo_crypto_core::object::decode(sylo_crypto_core::object::ObjectType::Intent, intent)?;
        let intent_id = decoded.id()?;
        let body = sylo_crypto_core::object::Intent::from_decoded(&decoded)?;
        let source = sylo_crypto_core::keyring::Source::of(&intent_id, &body, args.optional_bytes("parent")?, Some(receipt_id))?;
        let released =
            Tape::Array(keys.iter().map(|key| results([("scope", Tape::text(&key.scope.scope)), ("epoch", Tape::Int(i64::from(key.scope.epoch)))])).collect());
        sylo.keyring.add(keys, &source)?;
        Ok(results([("released", released), ("receipt", Tape::bytes(&receipt_id)), ("intent", Tape::bytes(&intent_id))]))
    })
}
