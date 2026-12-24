//! Bundle chains (crypto objects spec, rules 55 to 66) and the checks of signed objects against them.

use sylo_crypto_core::call::{self, ProposedCall, VerifiedEnvelope};
use sylo_crypto_core::card;
use sylo_crypto_core::chain::{Chain, Pin};
use sylo_crypto_core::hash::{KeyAlg, key_id};
use sylo_crypto_core::host::{self, ActingHost, HostHello};
use sylo_crypto_core::keyring::current_epoch;
use sylo_crypto_core::object::{CancelTarget, EpochEntry};
use sylo_crypto_core::passkey::Environment;
use sylo_crypto_core::preapproval::{self, VerifiedPreapproval};
use sylo_crypto_core::rotate::{self, HeadKind};
use sylo_crypto_core::routine;
use sylo_crypto_core::sso;
use sylo_crypto_core::unlock_log::{self, SignedPin};
use sylo_crypto_core::vault_items;
use sylo_crypto_core::verify::{self, Canceller, Command, IntentRole, KeyNeed, ReceiptBinding, Taken, VerifiedReceipt};
use sylo_crypto_core::web_unlock;

use super::{Args, Fault, Object, State, int, misuse, optional_bytes, results, unknown};
use crate::tape::Tape;

pub(super) fn dispatch(operation: &str, args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    match operation {
        "bundle.verify" => summary(&open(args, state)?),
        "chain.open" => {
            let chain = open(args, state)?;
            let mut summary = summary(&chain)?;
            let handle = state.keep(Object::Chain(Box::new(chain)))?;
            if let Tape::Map(members) = &mut summary {
                members.insert(String::from("handle"), handle);
            }
            Ok(summary)
        }
        "chain.extend" => {
            let head = args.bytes("head")?;
            let chain = state.chain_mut(args.handle("chain")?)?;
            chain.extend(head)?;
            summary(chain)
        }
        "chain.state" => Ok(chain_state(state.chain(args.handle("chain")?)?)),
        "chain.line_state" => super::peers::line_state(state.chain(args.handle("chain")?)?),
        "chain.replace_fork" => {
            // Rules 341 and 342: whether the object whose pinned chain is `kept` (none after a pin reset) takes this chain, the backend's.
            let kept = args.optional_handle("kept")?.map(|kept| state.chain(kept)).transpose()?;
            let record = u32::try_from(args.uint("rotations")?).map_err(|_| misuse("a rotation record past 2^32 - 1"))?;
            rotate::replace_fork(kept, state.chain(args.handle("chain")?)?, record)?;
            Ok(results([]))
        }
        "bundle.head_digest" => Ok(results([("digest", Tape::bytes(&rotate::head_digest_of(args.bytes("head")?)?))])),
        "chain.check_pin" => {
            let pin = pin_of(args.map("pinned")?)?;
            state.chain(args.handle("chain")?)?.check_pin(&pin)?;
            Ok(results([]))
        }
        "chain.last" => last(state.chain(args.handle("chain")?)?),
        "chain.links" => {
            // Where the chain's epoch links go (crypto objects spec, rule 291), without the links themselves: what the backend serves by (backend
            // API spec, rule 57).
            let links =
                state.chain(args.handle("chain")?)?.links().iter().map(|link| {
                    results([("scope", Tape::text(&link.scope)), ("epoch", Tape::Int(i64::from(link.epoch))), ("to", Tape::Int(i64::from(link.to)))])
                });
            Ok(results([("links", Tape::Array(links.collect()))]))
        }
        "chain.bytes" => {
            let bytes = state.chain(args.handle("chain")?)?.bytes();
            Ok(results([("bytes", int(u64::try_from(bytes).map_err(|_| misuse("a chain past 2^64 bytes"))?)?)]))
        }
        "chain.current_epoch" => {
            let chain = state.chain(args.handle("chain")?)?;
            epoch_entry(current_epoch(chain, args.text("scope")?, args.uint("now")?)?)
        }
        "chain.log_pin_signed" => log_pin_signed(args, state),
        "chain.log_pin_message" => {
            let message = unlock_log::log_pin_input(state.chain(args.handle("chain")?)?.account(), args.uint("seq")?, args.array_of::<32>("hash")?)?;
            Ok(results([("message", Tape::Bytes(message))]))
        }
        "chain.key_history" => key_history(args, state),
        "chain.change_members" => super::pairing::change_members(args, state.chain(args.handle("chain")?)?),
        "chain.vault_security" => {
            let security = vault_items::security(state.chain(args.handle("chain")?)?)?;
            Ok(results([("security", Tape::Int(i64::from(security)))]))
        }
        _ => verifier(operation, args, state.chain(args.handle("chain")?)?),
    }
}

/// The checks of signed objects against a kept chain.
#[expect(clippy::too_many_lines, reason = "one arm for each kind of signed object a chain checks; the families of more are their own functions")]
fn verifier(operation: &str, args: Args<'_>, chain: &Chain) -> Result<Tape, Fault> {
    match operation {
        "request_proof.verify" => {
            let need = if args.boolean("presence")? { KeyNeed::Presence } else { KeyNeed::Any };
            let proof = verify::verify_request_proof(chain, args.bytes("proof")?, args.bytes("request")?, need, clock(args)?)?;
            Ok(results([
                ("device", Tape::bytes(&proof.signed.device)),
                ("role", Tape::text(proof.signed.role.name())),
                ("at", int(proof.at)?),
                ("nonce", Tape::bytes(&proof.nonce)),
            ]))
        }
        "intent.verify" => intent(args, chain),
        "intent.covers_routine" => routine_coverage(args, chain),
        "companion.verify" => {
            let challenge = args.optional_bytes("challenge")?;
            let (intent, proof, activation) = (args.bytes("intent")?, args.bytes("proof")?, args.bytes("activation")?);
            intent_results(&verify::verify_companion(chain, intent, args.uint("now")?, &cancel_records(args)?, proof, activation, challenge)?)
        }
        "hands.verify" => {
            let challenge = args.bytes("challenge")?;
            let (intent, proof, activation) = (args.bytes("intent")?, args.bytes("proof")?, args.bytes("activation")?);
            intent_results(&verify::verify_hands(chain, intent, args.uint("now")?, &cancel_records(args)?, proof, activation, challenge)?)
        }
        "host_fill_key.verify" => {
            let (intent, signed, run) = (args.bytes("intent")?, args.bytes("signed")?, args.text("run")?);
            let (held, grant) = verify::verify_host_fill_key(chain, intent, args.uint("now")?, &cancel_records(args)?, signed, run)?;
            let mut tape = intent_results(&grant)?;
            if let Tape::Map(members) = &mut tape {
                for (name, value) in [
                    ("grant", Tape::bytes(&grant.id)),
                    ("key", Tape::Bytes(held.key)),
                    ("fill_key_id", Tape::bytes(&held.id)),
                    ("kid", Tape::bytes(&held.kid)),
                    ("run", Tape::text(&held.run)),
                    ("start", Tape::text(&held.start)),
                    ("key_exp", int(held.exp)?),
                ] {
                    members.insert(String::from(name), value);
                }
            }
            Ok(tape)
        }
        "activation_request.verify" => activation_request(args, chain),
        "cancel.verify" => cancel(args, chain),
        "web_unlock.verify" => {
            let unlocked = web_unlock::verify(
                chain,
                args.bytes("statement")?,
                args.bytes("resume")?,
                args.array_of("proved")?,
                args.array_of("activation")?,
                args.array_of("challenge")?,
                args.uint("now")?,
            )?;
            Ok(results([
                ("device", Tape::bytes(&unlocked.device)),
                ("id", Tape::bytes(&unlocked.id)),
                ("at", int(unlocked.at)?),
                ("until", int(unlocked.until)?),
                ("be", Tape::Bool(unlocked.be)),
                ("bs", Tape::Bool(unlocked.bs)),
            ]))
        }
        "connection.verify" => {
            let signed = verify::verify_connection(chain, args.bytes("proof")?, args.bytes("activation")?, args.bytes("challenge")?, clock(args)?)?;
            Ok(results([("device", Tape::bytes(&signed.device)), ("role", Tape::text(signed.role.name()))]))
        }
        "approval.verify" | "approval.verify_host" => {
            let (approval, action, now, used, since) =
                (args.bytes("approval")?, args.bytes("action")?, args.uint("now")?, args.uint("used")?, args.nullable_uint("since")?);
            let (kind, run) = (args.text("kind")?, args.text("run")?);
            let approval = if operation == "approval.verify" {
                verify::verify_approval(chain, approval, action, Command { kind, connection: args.text("connection")?, run }, now, used, since, taken(args)?)?
            } else {
                let acting = ActingHost { kind, host: args.text("host")?, device: *args.array_of::<16>("device")?, run };
                host::verify_host_approval(chain, approval, action, acting, now, used, since, taken(args)?)?
            };
            Ok(results([
                ("id", Tape::bytes(&approval.id)),
                ("device", Tape::bytes(&approval.signed.device)),
                ("role", Tape::text(approval.signed.role.name())),
                ("count", int(approval.count)?),
            ]))
        }
        "approval.verify_call" | "consent.verify" | "transcendence.verify" | "transcendence.covers" | "preapproval.verify" | "preapproval.covers" => {
            call_verifier(operation, args, chain)
        }
        "host_proof.verify" => host_proof(args, chain),
        "chain.home"
        | "home_ticket.verify"
        | "tunnel_proof.verify"
        | "channel_proof.verify"
        | "home_move.verify"
        | "home_receipt.verify"
        | "home_receipt.verify_chain"
        | "home_manifest.check"
        | "mailbox_item.verify" => super::home::verifier(operation, args, chain),
        "approval.verify_card" => {
            let request = super::card::payment_request(args.map("request")?)?;
            let (approval, action, now, used) = (args.bytes("approval")?, args.bytes("action")?, args.uint("now")?, args.uint("used")?);
            let approval = card::verify_card_approval(chain, approval, action, &request, now, used, args.nullable_uint("since")?, taken(args)?)?;
            Ok(results([
                ("id", Tape::bytes(&approval.id)),
                ("device", Tape::bytes(&approval.signed.device)),
                ("role", Tape::text(approval.signed.role.name())),
                ("count", int(approval.count)?),
            ]))
        }
        "approval.verify_sso" => {
            let request = super::sso::sso_request(args.map("request")?)?;
            let (approval, action, now, used) = (args.bytes("approval")?, args.bytes("action")?, args.uint("now")?, args.uint("used")?);
            let approval = sso::verify_sso_approval(chain, approval, action, &request, now, used, args.nullable_uint("since")?, taken(args)?)?;
            Ok(results([
                ("id", Tape::bytes(&approval.id)),
                ("device", Tape::bytes(&approval.signed.device)),
                ("role", Tape::text(approval.signed.role.name())),
                ("count", int(approval.count)?),
            ]))
        }
        "receipt.verify" => {
            let previous = if args.present("previous") {
                let previous = args.map("previous")?;
                Some(VerifiedReceipt { id: *previous.array_of("id")?, seq: previous.uint("seq")? })
            } else {
                None
            };
            let receipt = verify::verify_receipt(args.bytes("keyreleasePk")?, chain.account(), args.bytes("receipt")?, previous)?;
            Ok(results([("id", Tape::bytes(&receipt.id)), ("seq", int(receipt.seq)?)]))
        }
        _ => Err(unknown(operation)),
    }
}

/// A host's proof (crypto objects spec, rule 240), with what the Durable Object kept of the host's earlier proofs (rule 241): every caller
/// says, null for a host it has taken none from.
fn host_proof(args: Args<'_>, chain: &Chain) -> Result<Tape, Fault> {
    let device = if *args.get("device")? == Tape::Null { None } else { Some(*args.array_of::<16>("device")?) };
    let hello =
        HostHello { host: args.text("host")?, activation: args.bytes("activation")?, now: args.uint("now")?, last: args.nullable_uint("last")?, device };
    let verified = host::verify_host_proof(chain, args.bytes("proof")?, hello)?;
    Ok(results([
        ("id", Tape::bytes(&verified.id)),
        ("device", Tape::bytes(&verified.signed.device)),
        ("role", Tape::text(verified.signed.role.name())),
        ("at", int(verified.at)?),
    ]))
}

/// A pin's account, and its head's `seq` and id, both or neither: one without the other is misuse, never an account-only pin, which would
/// drop rule 66's rollback and fork checks without a word.
pub(super) fn pin_of(pinned: Args<'_>) -> Result<Pin, Fault> {
    let account = *pinned.array_of("account")?;
    let head = match (pinned.present("seq"), pinned.present("head")) {
        (true, true) => {
            let seq = u32::try_from(pinned.uint("seq")?).map_err(|_| misuse("a pinned seq is at most 2^32 - 1"))?;
            Some((seq, *pinned.array_of("head")?))
        }
        (false, false) => None,
        _ => return Err(misuse("a pin holds its head's seq and id, both or neither")),
    };
    Ok(Pin { account, head })
}

/// Checks a chain as the instance's environment's verifier: production's refuses a dev device in any head (rule 63), and one of another
/// server than the instance's is `wrong_server` (rule 367). Every chain an instance holds came through here, and `chain.extend` checks each
/// later head with the verifier the chain was opened with, whose step 15 keeps its server, so no call skips it. `pinned` is always given, a
/// pin or null, so every caller says whether it holds one (rule 66).
fn open(args: Args<'_>, state: &State) -> Result<Chain, Fault> {
    let heads = args.byte_list("heads")?;
    let pin = if *args.get("pinned")? == Tape::Null { None } else { Some(pin_of(args.map("pinned")?)?) };
    let mut chain = Chain::verify_for(&heads, state.deployment()?.verifier(), state.server(), pin.as_ref())?;
    // The instance's own environment, never a caller's: `preview` and `local` take their key page from the deployment's build, which this
    // version doesn't carry yet, so they check no passkey signature (rule 249).
    chain.set_environment(Environment::named(state.environment()?));
    Ok(chain)
}

/// Where the caller took the object it checks from (rule 250): `proved`, the device whose key proved that connection or request, or none.
pub(super) fn taken(args: Args<'_>) -> Result<Taken, Fault> {
    Ok(Taken::proved(args.optional_array_of::<16>("proved")?.copied()))
}

/// The caller's clock, for the checks that read one only for the keys of web entries (rule 251): without it, no such key is known.
fn clock(args: Args<'_>) -> Result<Option<u64>, Fault> {
    if args.present("now") { args.uint("now").map(Some) } else { Ok(None) }
}

/// What a verifier keeps with its pin (crypto objects spec, rules 331, 338, 339 and 342): the chain's current identity, its committed
/// recovery key, the key ids of its trusted `biometric` keys, how many rotation heads it holds, each scope's rotation epoch, and what each
/// head is (`plain`, `trusted` or `rotation`).
fn chain_state(chain: &Chain) -> Tape {
    let trusted = chain.trusted();
    let floors = chain.rotation_epochs().iter().map(|(scope, epoch)| results([("scope", Tape::text(scope)), ("epoch", Tape::Int(i64::from(*epoch)))]));
    let kinds = chain.kinds().iter().map(|kind| {
        Tape::text(match kind {
            HeadKind::Plain => "plain",
            HeadKind::Trusted => "trusted",
            HeadKind::Rotation => "rotation",
        })
    });
    results([
        ("identity", Tape::bytes(chain.identity())),
        ("recovery", optional_bytes(trusted.recovery().map(<[u8; 32]>::as_slice))),
        ("trusted", Tape::Array(trusted.keys().iter().map(|key| Tape::bytes(&key.kid)).collect())),
        ("rotations", Tape::Int(i64::from(chain.rotations()))),
        ("floors", Tape::Array(floors.collect())),
        ("kinds", Tape::Array(kinds.collect())),
    ])
}

fn summary(chain: &Chain) -> Result<Tape, Fault> {
    Ok(results([("account", Tape::bytes(chain.account())), ("seq", Tape::Int(i64::from(chain.seq()?))), ("head", Tape::bytes(&chain.head()?))]))
}

fn epoch_entry(entry: &EpochEntry) -> Result<Tape, Fault> {
    Ok(results([
        ("scope", Tape::text(&entry.scope)),
        ("epoch", Tape::Int(i64::from(entry.epoch))),
        ("kem", Tape::Int(i64::from(entry.kem))),
        ("pk", Tape::bytes(&entry.pk)),
        ("kid", Tape::bytes(&key_id(KeyAlg::Kem(entry.kem), &entry.pk)?)),
        ("from", int(entry.from)?),
    ]))
}

/// The last head's public contents: its devices and their keys, its epochs, each with its key id, and the vault's security version it carries
/// (an integer, or null when it carries none or another value), which a head after it carries on (rule 120).
fn last(chain: &Chain) -> Result<Tape, Fault> {
    let head = chain.last();
    let devices = head
        .devices
        .iter()
        .map(|device| {
            let keys = device
                .keys
                .iter()
                .map(|key| {
                    Ok(results([
                        ("role", Tape::text(&key.role)),
                        ("alg", Tape::text(&key.alg)),
                        ("pk", Tape::bytes(&key.pk)),
                        ("kid", Tape::bytes(&key.kid()?)),
                    ]))
                })
                .collect::<Result<Vec<_>, Fault>>()?;
            Ok(results([("id", Tape::bytes(&device.id)), ("dev", Tape::Bool(device.dev)), ("soft", Tape::Bool(device.soft)), ("keys", Tape::Array(keys))]))
        })
        .collect::<Result<Vec<_>, Fault>>()?;
    let scopes = head.scopes.iter().map(epoch_entry).collect::<Result<Vec<_>, Fault>>()?;
    Ok(results([
        ("account", Tape::bytes(chain.account())),
        ("seq", Tape::Int(i64::from(head.seq))),
        ("head", Tape::bytes(&chain.head()?)),
        ("at", int(head.at)?),
        ("identity", Tape::bytes(chain.identity())),
        ("wrap", optional_bytes(head.wrap.as_ref().map(<[u8; 32]>::as_slice))),
        ("devices", Tape::Array(devices)),
        ("scopes", Tape::Array(scopes)),
        ("vault", head.vault.as_ref().and_then(sylo_crypto_core::cbor::Value::as_int).map_or(Tape::Null, Tape::Int)),
    ]))
}

fn log_pin_signed(args: Args<'_>, state: &State) -> Result<Tape, Fault> {
    let chain = state.chain(args.handle("chain")?)?;
    let pin = args.map("pin")?;
    let signed = SignedPin { seq: pin.uint("seq")?, hash: pin.bytes("hash")?, by: pin.bytes("by")?, sig: pin.bytes("sig")? };
    let signature = unlock_log::log_pin_signed_with(chain.account(), &signed, &chain.ever_known_keys(), chain.known_keys())?;
    Ok(results([
        ("signed", Tape::Bool(signature.signed)),
        ("current", Tape::Bool(signature.current)),
        ("device", optional_bytes(signature.device.as_ref().map(<[u8; 16]>::as_slice))),
    ]))
}

/// What became of a known key some head listed (backend API spec, rule 73), or null for one no head listed.
fn key_history(args: Args<'_>, state: &State) -> Result<Tape, Fault> {
    let chain = state.chain(args.handle("chain")?)?;
    let Some(history) = chain.key_history(args.bytes("kid")?) else {
        return Ok(Tape::Null);
    };
    let unlisted = match history.unlisted {
        Some(unlisted) => results([("seq", Tape::Int(i64::from(unlisted.seq))), ("at", int(unlisted.at)?)]),
        None => Tape::Null,
    };
    Ok(results([
        ("device", Tape::bytes(&history.device)),
        ("current", Tape::Bool(history.current)),
        ("deviceListed", Tape::Bool(history.device_listed)),
        ("unlisted", unlisted),
    ]))
}

/// The verifier's cancel records: required, an empty list when it holds none, so a caller that forgot them is misuse rather than "none".
pub(super) fn cancel_records(args: Args<'_>) -> Result<Vec<CancelTarget>, Fault> {
    args.maps("cancelled")?
        .into_iter()
        .map(|record| match record.0.keys().map(String::as_str).collect::<Vec<_>>().as_slice() {
            ["intent"] => Ok(CancelTarget::Intent(*record.array_of("intent")?)),
            ["routine"] => Ok(CancelTarget::Routine(String::from(record.text("routine")?))),
            ["task"] => Ok(CancelTarget::Task(String::from(record.text("task")?))),
            _ => Err(misuse("a cancel record names exactly one of intent, routine and task")),
        })
        .collect()
}

pub(super) fn intent_results(intent: &verify::VerifiedIntent) -> Result<Tape, Fault> {
    let body = &intent.body;
    let scopes = body.scopes.iter().map(|entry| results([("scope", Tape::text(&entry.scope)), ("epoch", Tape::Int(i64::from(entry.epoch)))])).collect();
    let optional = |value: Option<u32>| value.map_or(Tape::Null, |value| Tape::Int(i64::from(value)));
    Ok(results([
        ("id", Tape::bytes(&intent.id)),
        ("root", Tape::bytes(&intent.root())),
        ("renews", optional_bytes(intent.renews.as_ref().map(<[u8; 32]>::as_slice))),
        ("kind", Tape::text(body.kind.name())),
        ("device", Tape::bytes(&intent.signed.device)),
        ("role", Tape::text(intent.signed.role.name())),
        ("scopes", Tape::Array(scopes)),
        ("nbf", int(body.nbf)?),
        ("exp", int(body.exp)?),
        ("reads", optional(body.reads)),
        ("releases", optional(body.releases)),
        ("aud", optional_bytes(body.aud.as_ref().map(<[u8; 32]>::as_slice))),
        ("routine", body.routine.as_deref().map_or(Tape::Null, Tape::text)),
        ("task", body.task.as_deref().map_or(Tape::Null, Tape::text)),
        ("browser", optional_bytes(body.browser.as_ref().map(<[u8; 65]>::as_slice))),
        ("label", body.label.as_deref().map_or(Tape::Null, Tape::text)),
    ]))
}

fn intent(args: Args<'_>, chain: &Chain) -> Result<Tape, Fault> {
    let activation = if args.present("activation") { Some(args.array_of::<32>("activation")?) } else { None };
    let role = match (args.text("as")?, activation) {
        ("activation", Some(activation)) => IntentRole::Activation(activation),
        ("background", None) => IntentRole::Background,
        ("reader", None) => IntentRole::Reader,
        _ => return Err(misuse("as is activation, with the activation's id, or background or reader, without one")),
    };
    let cancelled = cancel_records(args)?;
    // The one-turn intents the home runtime used (crypto objects spec, rule 277); absent, none.
    let used = if args.present("used") { one_turn_ids(args)? } else { Vec::new() };
    let (intent, now, parent) = (args.bytes("intent")?, args.uint("now")?, args.optional_bytes("parent")?);
    let intent = verify::verify_intent_once(chain, intent, now, role, parent, &cancelled, taken(args)?, &used)?;
    intent_results(&intent)
}

/// The ids of the one-turn intents a call names as used (crypto objects spec, rule 277).
pub(super) fn one_turn_ids(args: Args<'_>) -> Result<Vec<[u8; 32]>, Fault> {
    args.byte_list("used")?.into_iter().map(|id| <[u8; 32]>::try_from(id).map_err(|_| misuse("`used` holds an id that isn't 32 bytes"))).collect()
}

fn activation_request(args: Args<'_>, chain: &Chain) -> Result<Tape, Fault> {
    let receipt = match (args.optional_bytes("receipt")?, args.optional_bytes("keyreleasePk")?) {
        (Some(receipt), Some(keyrelease_pk)) => Some(ReceiptBinding { receipt, keyrelease_pk }),
        (None, None) => None,
        _ => return Err(misuse("a receipt comes with the key-release Worker's key, and only with it")),
    };
    let verified =
        verify::verify_activation_request(chain, args.bytes("intent")?, args.bytes("activation")?, args.bytes("proof")?, args.bytes("request")?, receipt)?;
    Ok(results([("activation", Tape::bytes(&verified.activation)), ("at", int(verified.at)?), ("nonce", Tape::bytes(&verified.nonce))]))
}

/// A web device's own retire (crypto objects spec, rule 258), made by the key page with no chain: `cancel.retire_prepare` gives the body its
/// `background` key's `WebCrypto` signs and the message to sign, `cancel.retire_finish` the statement from that signature.
pub(super) fn retire(operation: &str, args: Args<'_>) -> Result<Tape, Fault> {
    match operation {
        "cancel.retire_prepare" => {
            let (body, message) =
                verify::retire_body(args.array_of("account")?, args.array_of("bundle")?, args.array_of("by")?, args.array_of("device")?, args.uint("at")?)?;
            Ok(results([("body", Tape::Bytes(body)), ("message", Tape::Bytes(message))]))
        }
        "cancel.retire_finish" => {
            let cancel = verify::retire_statement(args.bytes("body")?, args.array_of("key")?, args.bytes("signature")?)?;
            Ok(results([("cancel", Tape::Bytes(cancel))]))
        }
        _ => Err(unknown(operation)),
    }
}

fn cancel(args: Args<'_>, chain: &Chain) -> Result<Tape, Fault> {
    let cancel = verify::verify_cancel(chain, args.bytes("cancel")?, clock(args)?)?;
    let target = match &cancel.target {
        CancelTarget::Intent(id) | CancelTarget::Reset(id) => Tape::bytes(id),
        CancelTarget::Device(id) => Tape::bytes(id),
        CancelTarget::Routine(id) | CancelTarget::Task(id) => Tape::text(id),
    };
    let (device, role) = match cancel.by {
        Canceller::Device(signed) => (Tape::bytes(&signed.device), Tape::text(signed.role.name())),
        Canceller::Identity => (Tape::Null, Tape::text("identity")),
        Canceller::Recovery => (Tape::Null, Tape::text("recovery")),
        Canceller::Trusted => (Tape::Null, Tape::text("biometric")),
    };
    Ok(results([("id", Tape::bytes(&cancel.id)), ("names", Tape::text(cancel.target.member())), ("target", target), ("device", device), ("role", role)]))
}

/// The checks of a phone call's objects against a kept chain (crypto objects spec, rules 163, 165, 168 and 169).
fn call_verifier(operation: &str, args: Args<'_>, chain: &Chain) -> Result<Tape, Fault> {
    match operation {
        "approval.verify_call" => {
            let (approval, action, now, used) = (args.bytes("approval")?, args.bytes("action")?, args.uint("now")?, args.uint("used")?);
            let approval = call::verify_call_approval(
                chain,
                approval,
                action,
                ProposedCall { call: args.text("call")?, run: args.text("run")? },
                now,
                used,
                args.nullable_uint("since")?,
                taken(args)?,
            )?;
            Ok(results([
                ("id", Tape::bytes(&approval.id)),
                ("device", Tape::bytes(&approval.signed.device)),
                ("role", Tape::text(approval.signed.role.name())),
                ("count", int(approval.count)?),
            ]))
        }
        "consent.verify" => {
            let consent =
                call::verify_voice_consent(chain, args.bytes("consent")?, args.bytes("take")?, args.text("passage")?, args.uint("now")?, taken(args)?)?;
            Ok(results([
                ("id", Tape::bytes(&consent.id)),
                ("device", Tape::bytes(&consent.signed.device)),
                ("role", Tape::text(consent.signed.role.name())),
                ("at", int(consent.at)?),
                ("ms", int(consent.ms)?),
            ]))
        }
        "transcendence.verify" => envelope_results(&call::verify_envelope(chain, args.bytes("envelope")?, args.uint("now")?, taken(args)?)?),
        "transcendence.covers" => {
            let (envelope, action, now, used) = (args.bytes("envelope")?, args.bytes("action")?, args.uint("now")?, args.uint("used")?);
            let (verified, uncovered) = call::covers_call(chain, envelope, action, now, used, taken(args)?)?;
            let mut out = envelope_results(&verified)?;
            if let Tape::Map(members) = &mut out {
                members.insert(String::from("covers"), Tape::Bool(uncovered.is_none()));
                members.insert(String::from("why"), uncovered.map_or(Tape::Null, |why| Tape::text(why.as_str())));
            }
            Ok(out)
        }
        "preapproval.verify" => preapproval_results(&preapproval::verify_preapproval(
            chain,
            args.bytes("preapproval")?,
            args.optional_bytes("renewal")?,
            args.uint("now")?,
            taken(args)?,
        )?),
        "preapproval.covers" => preapproval_coverage(args, chain),
        _ => Err(unknown(operation)),
    }
}

/// A verified pre-approval (rule 222).
fn preapproval_results(verified: &VerifiedPreapproval) -> Result<Tape, Fault> {
    Ok(results([
        ("id", Tape::bytes(&verified.id)),
        ("device", Tape::bytes(&verified.signed.device)),
        ("role", Tape::text(verified.signed.role.name())),
        ("connection", Tape::text(&verified.connection)),
        ("perms", int(verified.perms)?),
        ("perDay", int(verified.per_day)?),
        ("first", int(verified.first)?),
        ("nbf", int(verified.nbf)?),
        ("exp", int(verified.exp)?),
    ]))
}

/// Whether a pre-approval covers an action (rule 223): the verified pre-approval, then whether it covers it or why not.
fn preapproval_coverage(args: Args<'_>, chain: &Chain) -> Result<Tape, Fault> {
    let (perms, used) = (super::to_value(args.get("perms")?)?, super::to_value(args.get("used")?)?);
    let proposed = preapproval::Proposed { action: args.bytes("action")?, perms: &perms, used: &used, started: args.text("started")? };
    let (verified, why) =
        preapproval::covers_preapproved_action(chain, args.bytes("preapproval")?, args.optional_bytes("renewal")?, proposed, args.uint("now")?, taken(args)?)?;
    let mut out = preapproval_results(&verified)?;
    if let Tape::Map(members) = &mut out {
        members.insert(String::from("covers"), Tape::Bool(why.is_none()));
        members.insert(String::from("why"), why.map_or(Tape::Null, |why| Tape::text(why.as_str())));
    }
    Ok(out)
}

/// Whether one of a routine's allowances covers an action (rule 218): the root intent's id, then the covering index or why none does.
fn routine_coverage(args: Args<'_>, chain: &Chain) -> Result<Tape, Fault> {
    let (intent, action, command, now) = (args.bytes("intent")?, args.bytes("action")?, args.text("command")?, args.uint("now")?);
    let used = super::to_value(args.get("used")?)?;
    let proposed = routine::Proposed { action, command, used: &used, started: args.text("started")? };
    let coverage = routine::covers_routine_action(chain, intent, args.optional_bytes("allowances")?, proposed, now)?;
    let (covers, allowance, why) = match coverage.covered {
        Ok(index) => (true, int(u64::try_from(index).map_err(|_| misuse("an index past u64"))?)?, Tape::Null),
        Err(why) => (false, Tape::Null, Tape::text(why.as_str())),
    };
    Ok(results([("intent", Tape::bytes(&coverage.intent)), ("covers", Tape::Bool(covers)), ("allowance", allowance), ("why", why)]))
}

/// A verified Transcendence envelope (rule 168).
fn envelope_results(envelope: &VerifiedEnvelope) -> Result<Tape, Fault> {
    Ok(results([
        ("id", Tape::bytes(&envelope.id)),
        ("device", Tape::bytes(&envelope.signed.device)),
        ("role", Tape::text(envelope.signed.role.name())),
        ("nbf", int(envelope.nbf)?),
        ("exp", int(envelope.exp)?),
        ("call", super::calls::part_tape(&envelope.call)?),
    ]))
}
