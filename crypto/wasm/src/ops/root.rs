//! What a device does with the account's ARK alone (`sylo_crypto_core::root`), whoever holds its signing keys: one implementation for a dev
//! device's calls (`dev.*`) and a platform device's (`device.*`), so the module carries each once.

use sylo_crypto_core::Code;
use sylo_crypto_core::allow::{Allowance, Scope};
use sylo_crypto_core::cbor::{Map, Value};
use sylo_crypto_core::chain::Chain;
use sylo_crypto_core::envelope::Authentication;
use sylo_crypto_core::fill::{CodeTarget, Field, Target};
use sylo_crypto_core::import::Held;
use sylo_crypto_core::otp;
use sylo_crypto_core::pod;
use sylo_crypto_core::random::Random;
use sylo_crypto_core::root::{EpochPlan, HeldLogins, Holder, Root};
use sylo_crypto_core::server::ActivationTarget;
use sylo_crypto_core::talk;
use sylo_crypto_core::vault_items::{self, Record, ServedLogin};

use sylo_crypto_core::object::Device;
use sylo_crypto_core::pair;

use super::{Args, Fault, Object, Stage, State, from_value, misuse, results, to_value};
use crate::tape::Tape;

pub(super) fn plan(args: Args<'_>) -> Result<EpochPlan, Fault> {
    let epoch = u32::try_from(args.uint("epoch")?).map_err(|_| misuse("an epoch is at most 2^32 - 1"))?;
    Ok(EpochPlan { scope: String::from(args.text("scope")?), epoch, from: args.uint("from")? })
}

/// The chain a vault record is read or written under, once the vault's security version is the one this version knows (rule 120): a device
/// adds the vault first (rule 119), and refuses a chain whose version it doesn't know or that broke the rule.
pub(super) fn vault_chain<'a>(args: Args<'_>, state: &'a State) -> Result<&'a Chain, Fault> {
    let chain = state.chain(args.handle("chain")?)?;
    match vault_items::security(chain)? {
        vault_items::SECURITY => Ok(chain),
        _ => Err(misuse("the account has no vault yet: add it with its head first (crypto objects spec, rule 119)")),
    }
}

/// Refuses a head's members the core won't sign because they list an epoch of `vault` without the vault's security version (crypto objects
/// spec, rule 141), saying so: signed, such a head would end the account's vault on every device.
pub(super) fn signable(members: &Map) -> Result<(), Fault> {
    if vault_items::signable_head(members) {
        Ok(())
    } else {
        Err(misuse("a device signs no head listing an epoch of `vault` without `ext.vault`: carry the last head's on, or add it with `signVaultHead`"))
    }
}

/// Why a seed's record never opens whole here: no call gives a seed's secret back once it is sealed (crypto objects spec, rule 179).
fn seed_stays() -> Fault {
    misuse("a seed's record opens only inside the core (`open_otp_labels`, `seal_otp_fill`, `show_otp_code`): its secret never comes back once sealed")
}

/// Why a pod copy never opens or seals here: the scope `logins` is opened by `activation.seal_pod_fill` alone and sealed by `seal_pod_login` alone
/// (crypto objects spec, rules 300 and 301), so its contents reach no caller.
pub(super) fn pod_stays() -> Fault {
    misuse(
        "a login's pod copy is made by `seal_pod_login` and opened only inside `activation.seal_pod_fill`: the scope `logins` is neither opened nor sealed here",
    )
}

/// Refuses the scopes no general open, seal or re-wrap serves: `logins` (rule 301) and `peers`, to which nothing is stored sealed and whose
/// items are signed, sealed and opened by their own calls alone, with every check of rules 352 and 353 (rules 344 and 345); and the epoch name
/// `talk-box`, no scope, whose secrets open the box of a talk record and nothing else (rule 371).
pub(super) fn own_calls_only(scope: &str) -> Result<(), Fault> {
    if scope == pod::SCOPE {
        return Err(pod_stays());
    }
    if scope == sylo_crypto_core::check::PEERS_SCOPE {
        return Err(misuse(
            "a peer item is signed and sealed by `activation.seal_peer_item` and opened by `activation.open_peer_item`: the scope `peers` is neither opened nor sealed here",
        ));
    }
    if scope == sylo_crypto_core::check::TALK_BOX {
        return Err(misuse(
            "a talk record's box is sealed by `make_talk` and opened by `open_talk`: the epoch name `talk-box` is neither opened nor sealed here",
        ));
    }
    Ok(())
}

/// Whether an envelope of `scope` whose context names `kind` is a seed's record.
fn is_seed(scope: &str, kind: Option<&str>) -> bool {
    scope == vault_items::SCOPE && kind == Some(otp::KIND)
}

/// A version of a login's or seed's record the backend served: its id, version, the highest version the device met, and the envelope.
fn served(args: Args<'_>) -> Result<ServedLogin<'_>, Fault> {
    Ok(ServedLogin { id: args.text("id")?, version: args.uint("version")?, seen: args.nullable_uint("seen")?, envelope: args.bytes("envelope")? })
}

/// Runs `action` of a device of `family` (`dev` or `device`) if it is one of the ARK's own, giving `None` for any other action.
pub(super) fn dispatch(family: &str, action: &str, args: Args<'_>, state: &State, random: &mut dyn Random) -> Option<Result<Tape, Fault>> {
    matches!(
        action,
        "epoch_entry"
            | "seal_intent_keys"
            | "seal_scope_wrap"
            | "open"
            | "seal"
            | "recovery"
            | "deposit"
            | "sign_change_head"
            | "sign_vault_head"
            | "sign_lapsed_head"
            | "seal_vault_item"
            | "open_vault_item"
            | "open_vault_labels"
            | "open_login_labels"
            | "seal_vault_fill"
            | "seal_login_fill"
            | "seal_pod_login"
            | "adopt_pod_login"
            | "seal_otp"
            | "open_otp_labels"
            | "seal_otp_fill"
            | "show_otp_code"
            | "allow_origin"
            | "open_part"
            | "sign_home_head"
            | "home_release_scopes"
            | "seal_home_release"
    )
    .then(|| run(family, action, args, state, random))
}

/// A home's head, and its releases from the ARK (crypto objects spec, rules 265, 267 and 280; key release spec, rules 62 and 63).
fn home(action: &str, args: Args<'_>, state: &State, held: &Root, random: &mut dyn Random) -> Result<Tape, Fault> {
    match action {
        "sign_home_head" => {
            // The head that takes the Sylo in, turning every Sylo scope with links back (crypto objects spec, rules 265, 267, 290 and 291), or
            // brings it back, with the home statement a presence key signed; checked to extend the chain.
            let chain = state.chain(args.handle("chain")?)?;
            let home = args.optional_array_of::<16>("home")?.copied();
            let signed = held.home_head(chain, args.bytes("statement")?, home, args.uint("at")?, random)?;
            Ok(results([("head", Tape::Bytes(signed))]))
        }
        "home_release_scopes" => {
            // Rule 62's step 8 of the key release spec: the epochs a home's release gives, each secret checked against the chain.
            let scopes = held.home_release_scopes(state.chain(args.handle("chain")?)?, args.bytes("intent")?)?;
            Ok(results([(
                "scopes",
                Tape::Array(scopes.iter().map(|scope| results([("scope", Tape::text(&scope.scope)), ("epoch", Tape::Int(i64::from(scope.epoch)))])).collect()),
            )]))
        }
        "seal_home_release" => {
            let chain = state.chain(args.handle("chain")?)?;
            let scopes = args
                .maps("scopes")?
                .into_iter()
                .map(|scope| {
                    let epoch = u32::try_from(scope.uint("epoch")?).map_err(|_| misuse("an epoch is at most 2^32 - 1"))?;
                    Ok(sylo_crypto_core::check::ScopeEpoch { scope: String::from(scope.text("scope")?), epoch })
                })
                .collect::<Result<Vec<_>, Fault>>()?;
            let release = held.seal_home_release(chain, args.bytes("activationKey")?, args.array_of("receipt")?, &scopes, random)?;
            Ok(results([("release", Tape::Bytes(release))]))
        }
        _ => Err(misuse("no such home action")),
    }
}

/// A scope wrap for a web entry (crypto objects spec, rule 256): the secret is derived here, and the entry's recipient is the chain's, never the
/// caller's.
fn scope_wrap(args: Args<'_>, state: &State, held: &Root, random: &mut dyn Random) -> Result<Tape, Fault> {
    let chain = state.chain(args.handle("chain")?)?;
    let epoch = u32::try_from(args.uint("epoch")?).map_err(|_| misuse("an epoch is at most 2^32 - 1"))?;
    let envelope = held.seal_scope_wrap(chain, args.array_of("web")?, args.text("scope")?, epoch, random)?;
    Ok(results([("envelope", Tape::Bytes(envelope))]))
}

/// The head that drops every lapsed or retired web entry (crypto objects spec, rules 251 and 257), or none when nothing lapsed: checked to extend the
/// chain. A device recovered with its recovery words signs it as any other.
fn lapsed_head(args: Args<'_>, state: &State, held: &Root, random: &mut dyn Random) -> Result<Tape, Fault> {
    let chain = state.chain(args.handle("chain")?)?;
    let retired = args
        .byte_list("retired")?
        .into_iter()
        .map(|id| <[u8; 16]>::try_from(id).map_err(|_| misuse("a retired device is its 16-byte id")))
        .collect::<Result<Vec<_>, _>>()?;
    let signed = held.lapsed_head(chain, &retired, args.uint("at")?, random)?;
    Ok(results([("head", signed.map_or(Tape::Null, Tape::Bytes))]))
}

#[expect(clippy::too_many_lines, reason = "one arm for each action of the root, as the other operation families' dispatchers")]
fn run(family: &str, action: &str, args: Args<'_>, state: &State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let held = state.root(args.handle("handle")?, family)?;
    match action {
        "epoch_entry" => Ok(results([("entry", from_value(&held.epoch_entry(&plan(args)?)?))])),
        "seal_intent_keys" => {
            // A proven activation, or an activation key object's bytes, which a marked device refuses (crypto objects spec, rule 369).
            let target = match args.optional_handle("proven")? {
                Some(proven) => ActivationTarget::Proven(state.proven(proven)?),
                None => ActivationTarget::Bytes(args.bytes("activationKey")?),
            };
            Ok(results([("sealed", Tape::Bytes(held.seal_intent_keys_to(target, args.bytes("intent")?, random)?))]))
        }
        "seal_scope_wrap" => scope_wrap(args, state, held, random),
        "sign_lapsed_head" => lapsed_head(args, state, held, random),
        "open" => {
            let chain = state.chain(args.handle("chain")?)?;
            let ctx = args.cbor_map("ctx")?;
            let authentication = if args.boolean("authenticated")? { Authentication::Required } else { Authentication::Optional };
            if authentication == Authentication::Optional && !Root::reads_unauthenticated(&ctx) {
                return Err(misuse("a device reads only an Unlock Log entry unauthenticated: open anything else with `authenticated: true`"));
            }
            if is_seed(args.text("scope")?, ctx.get("kind").and_then(Value::as_text)) {
                return Err(seed_stays());
            }
            own_calls_only(args.text("scope")?)?;
            let opened = held.open(chain, args.text("scope")?, &ctx, args.bytes("envelope")?, authentication)?;
            Ok(results([("plaintext", Tape::bytes(&opened.plaintext)), ("authenticated", Tape::Bool(opened.authenticated))]))
        }
        "seal" => {
            let chain = state.chain(args.handle("chain")?)?;
            own_calls_only(args.text("scope")?)?;
            let envelope = held.seal(chain, args.text("scope")?, &args.cbor_map("ctx")?, args.bytes("plaintext")?, args.uint("now")?, random)?;
            Ok(results([("envelope", Tape::Bytes(envelope))]))
        }
        "recovery" => {
            let (words, wrap) = held.recovery(state.chain(args.handle("chain")?)?, random)?;
            Ok(results([("words", Tape::text(&words)), ("wrap", Tape::Bytes(wrap))]))
        }
        "deposit" => Ok(results([("deposit", Tape::Bytes(held.deposit(args.bytes("keyreleasePk")?, args.bytes("intent")?, random)?))])),
        "sign_change_head" => {
            // The head a device-change statement asks for (rules 111 and 114), signed with the identity key, and checked to extend the chain;
            // removing the home device, with the home statement that drops the home in the same head (rule 267).
            let chain = state.chain(args.handle("chain")?)?;
            let entry = if args.present("entry") { Some(Device::from_value(&to_value(args.get("entry")?)?)?) } else { None };
            let homing = args.optional_bytes("homing")?;
            let members = pair::change_head_members_homing(chain, args.bytes("statement")?, entry.as_ref(), homing, args.uint("at")?)?;
            signable(&members)?;
            let signed = held.sign_head(&members, random)?;
            chain.clone().extend(&signed)?;
            Ok(results([("head", Tape::Bytes(signed))]))
        }
        "sign_home_head" | "home_release_scopes" | "seal_home_release" => home(action, args, state, held, random),
        "sign_vault_head" => {
            let chain = state.chain(args.handle("chain")?)?;
            if vault_items::security(chain)? != 0 {
                return Err(misuse("the account has its vault already: its chain carries a security version"));
            }
            Ok(results([("head", Tape::Bytes(held.vault_head(chain, args.uint("from")?, args.uint("at")?, random)?))]))
        }
        "seal_vault_item" => {
            if args.text("kind")? == otp::KIND {
                return Err(misuse("a seed is sealed from its key URI or key with `seal_otp`, so its secret never passes through here"));
            }
            if args.text("kind")? == talk::KIND {
                return Err(misuse("a talk record is made with its secrets and its card by `make_talk`, and by nothing else"));
            }
            let chain = vault_chain(args, state)?;
            let id = match args.optional_text("id")? {
                Some(id) => String::from(id),
                None => vault_items::new_id(random)?,
            };
            let record = Record { kind: args.text("kind")?, id: &id, version: args.uint("version")? };
            let envelope = held.seal_vault(chain, &record, &args.cbor_map("contents")?, args.uint("now")?, random)?;
            Ok(results([("envelope", Tape::Bytes(envelope)), ("id", Tape::text(&id))]))
        }
        "open_vault_item" => {
            if args.text("kind")? == otp::KIND {
                return Err(seed_stays());
            }
            let chain = vault_chain(args, state)?;
            let record = Record { kind: args.text("kind")?, id: args.text("id")?, version: args.uint("version")? };
            let item = held.open_vault(chain, &record, args.nullable_uint("seen")?, args.bytes("envelope")?)?;
            Ok(results([("item", from_value(&Value::Map(item)))]))
        }
        "open_vault_labels" => {
            let chain = vault_chain(args, state)?;
            let record = Record { kind: args.text("kind")?, id: args.text("id")?, version: args.uint("version")? };
            let labels = held.open_vault_labels(chain, &record, args.nullable_uint("seen")?, args.bytes("envelope")?)?;
            Ok(results([("labels", from_value(&Value::Map(labels)))]))
        }
        "open_part" => {
            own_calls_only(args.text("scope")?)?;
            let chain = state.chain(args.handle("chain")?)?;
            let opened = held.open_part(chain, args.text("scope")?, args.text("call")?, args.bytes("part")?)?;
            Ok(results([("part", Tape::bytes(&opened.part)), ("audio", Tape::Bytes(opened.audio)), ("segments", super::int(opened.segments)?)]))
        }
        "open_login_labels" => {
            let chain = vault_chain(args, state)?;
            let record = Record { kind: args.text("kind")?, id: args.text("id")?, version: args.uint("version")? };
            let labels = held.open_login_labels(chain, &record, args.nullable_uint("seen")?, args.bytes("envelope")?)?;
            Ok(results([("labels", from_value(&Value::Map(labels)))]))
        }
        "seal_vault_fill" => {
            let chain = vault_chain(args, state)?;
            let served =
                ServedLogin { id: args.text("id")?, version: args.uint("version")?, seen: args.nullable_uint("seen")?, envelope: args.bytes("envelope")? };
            let field = Field::from_name(args.text("field")?).ok_or_else(|| misuse("field is password or code"))?;
            let (key, run, fill) = (args.bytes("key")?, args.text("run")?, args.bytes("fill")?);
            let target = Target { key, run, fill, field, origin: args.text("origin")?, top: args.text("top")?, exp: args.uint("exp")?, now: args.uint("now")? };
            Ok(results([("sealed", Tape::Bytes(held.seal_vault_fill(chain, &served, &target, random)?))]))
        }
        "seal_pod_login" => {
            // A login's pod copy (crypto objects spec, rule 300): the vault record opened and the copy sealed to the `logins` epoch in one call, so the
            // password never reaches the caller. It gives the seal and the registrable domains the Durable Object files the copy under.
            let chain = vault_chain(args, state)?;
            let served =
                ServedLogin { id: args.text("id")?, version: args.uint("version")?, seen: args.nullable_uint("seen")?, envelope: args.bytes("envelope")? };
            let never = args.text_list("never")?;
            let (sealed, domains) = held.seal_pod_login(chain, &served, &never, args.uint("at")?, random)?;
            Ok(results([("sealed", Tape::Bytes(sealed)), ("domains", Tape::Array(domains.iter().map(|domain| Tape::text(domain)).collect()))]))
        }
        "adopt_pod_login" => {
            // A pod copy your Sylo made, adopted into the Vault (crypto objects spec, rule 362): the copy opened and the login's record sealed in
            // one call, so the password never reaches the caller. It gives the vault record's envelope alone.
            let chain = vault_chain(args, state)?;
            let stored = pod::Stored { item: args.text("item")?, version: args.uint("version")?, sealed: args.bytes("sealed")? };
            let envelope = held.adopt_pod_login(chain, &stored, args.uint("now")?, random)?;
            Ok(results([("envelope", Tape::Bytes(envelope))]))
        }
        "seal_login_fill" | "seal_otp" | "open_otp_labels" | "seal_otp_fill" | "show_otp_code" | "allow_origin" => codes(action, args, state, held, random),
        _ => Err(misuse("not one of the ARK's own operations")),
    }
}

/// The held logins a call names with `stage`, taken out of the instance: naming them ends them, whatever the call does (crypto objects spec,
/// rule 194), so what the call refuses before it reaches them is wiped too. None for a call that names none.
pub(super) fn take_set(args: Args<'_>, state: &mut State) -> Result<Option<Box<Stage>>, Fault> {
    args.optional_handle("stage")?.map(|handle| state.take_held(handle)).transpose()
}

/// An `import_logins` call of a dev or platform device of `family`: the held logins it names taken first, then the import.
pub(super) fn import_call(family: &str, args: Args<'_>, state: &mut State, random: &mut dyn Random) -> Result<Tape, Fault> {
    let named = take_set(args, state)?;
    let held = state.root(args.handle("handle")?, family)?;
    import(args, state, held, args.bytes("file")?, named, random)
}

/// An export file imported and sealed in one step (crypto objects spec, rules 190 to 194): `file` is the export's bytes, which the mobile
/// binding reads from the path a phone's call names (`ops::call_import`). `stage` is the held logins the call named, already taken out of the
/// instance and so consumed. Gives the records' kinds, ids and envelopes, and the counts.
pub(super) fn import(args: Args<'_>, state: &State, held: &Root, file: &[u8], named: Option<Box<Stage>>, random: &mut dyn Random) -> Result<Tape, Fault> {
    let chain = vault_chain(args, state)?;
    let never_fill = args.text_list("neverFill")?;
    let now = args.uint("now")?;
    let (records, counts) = if let Some(set) = named {
        // The logins the vault holds were given to `import_hold` a few at a time, and are named by the stage that holds them.
        if args.present("held") {
            return Err(misuse("an import names the logins the vault holds by `held` or by a `stage` of them, not both"));
        }
        let Stage::Logins(logins) = *set else {
            return Err(misuse("not held logins: these are held for another operation"));
        };
        held.import_held(Holder { device: args.handle("handle")?, chain }, logins, file, &never_fill, now, random)?
    } else {
        let logins = held_of(&args.maps("held")?)?;
        held.import_logins(chain, file, &never_fill, &logins, now, random)?
    };
    let records = records
        .iter()
        .map(|record| {
            Ok(results([
                ("kind", Tape::text(record.kind)),
                ("id", Tape::text(&record.id)),
                ("version", super::int(record.version)?),
                ("envelope", Tape::bytes(&record.envelope)),
            ]))
        })
        .collect::<Result<Vec<_>, Fault>>()?;
    let counts = counts.named().into_iter().map(|(name, count)| Ok((String::from(name), super::int(count)?))).collect::<Result<_, Fault>>()?;
    Ok(results([("records", Tape::Array(records)), ("counts", Tape::Map(counts))]))
}

/// The logins the vault holds, as an import takes them: each brings its record, which the core opens to compare a row with it by value, and
/// which a password the file gives a login that holds none is written to (rule 194). One that holds no password must bring it.
fn held_of<'a>(logins: &[Args<'a>]) -> Result<Vec<Held<'a>>, Fault> {
    logins
        .iter()
        .map(|login| {
            let has_password = login.boolean("hasPassword")?;
            let record = if has_password && login.optional_bytes("envelope")?.is_none() { None } else { Some(served(*login)?) };
            Ok(Held { origin: login.text("origin")?, username: login.optional_text("username")?.unwrap_or_default(), has_password, record, stored: None })
        })
        .collect()
}

/// Opens some of the logins the vault holds for an import (`import_hold`, crypto objects spec, rule 194) and keeps them in the instance as the
/// core's held records behind a handle, which the next call of the hold adds to and the import itself names (`stage`), so a vault of any size
/// reaches it in calls that are each of one call's size. Gives the handle, how many entries it holds, and how many records it has left out as
/// unreadable. A call that is refused ends the set it named, wiped.
pub(super) fn hold(family: &str, args: Args<'_>, state: &mut State) -> Result<Tape, Fault> {
    let named = args.optional_handle("stage")?;
    let taken = named.map(|handle| state.take_held(handle)).transpose()?;
    let now = args.uint("now")?;
    if taken.is_none() {
        state.make_room_for_held(now)?;
    }
    let set = hold_into(family, args, state, taken, now)?;
    state.check_held_total(&set)?;
    let Stage::Logins(logins) = &*set else {
        return Err(misuse("not held logins"));
    };
    let held = u64::try_from(logins.len()).map_err(|_| misuse("a stage holds more entries than a count can say"))?;
    let counts = [("held", super::int(held)?), ("unreadable", super::int(logins.unreadable())?)];
    let handle = match named {
        Some(handle) => {
            state.put_held(handle, set);
            Tape::Int(i64::from(handle))
        }
        None => state.keep(Object::Held(set))?,
    };
    Ok(results([("stage", handle), counts[0].clone(), counts[1].clone()]))
}

/// The set a hold call adds to, or begins, with the call's logins in it. Any refusal drops it here, wiping what it held.
fn hold_into(family: &str, args: Args<'_>, state: &State, taken: Option<Box<Stage>>, now: u64) -> Result<Box<Stage>, Fault> {
    let chain = vault_chain(args, state)?;
    let device = args.handle("handle")?;
    let root = state.root(device, family)?;
    let by = Holder { device, chain };
    let mut set = taken.unwrap_or_else(|| Box::new(Stage::Logins(HeldLogins::begin(by, now))));
    let Stage::Logins(kept) = &mut *set else {
        return Err(misuse("not held logins: these are held for another operation"));
    };
    let logins = held_of(&args.maps("held")?)?;
    if !logins.iter().all(Held::is_valid) {
        return Err(Fault::Refused(Code::InvalidObject));
    }
    root.hold_logins(by, now, &logins, kept)?;
    Ok(set)
}

/// One-time codes and allowances (crypto objects spec, rules 174 to 183): a seed sealed from its key URI, its labels, its code sealed for
/// one fill, a login or seed allowed further, and a saved login sealed with its allowance.
fn codes(action: &str, args: Args<'_>, state: &State, held: &Root, random: &mut dyn Random) -> Result<Tape, Fault> {
    match action {
        "seal_login_fill" => {
            let chain = vault_chain(args, state)?;
            let served = served(args)?;
            let field = Field::from_name(args.text("field")?).ok_or_else(|| misuse("field is password or code"))?;
            let (key, run, fill) = (args.bytes("key")?, args.text("run")?, args.bytes("fill")?);
            let target = Target { key, run, fill, field, origin: args.text("origin")?, top: args.text("top")?, exp: args.uint("exp")?, now: args.uint("now")? };
            Ok(results([("sealed", Tape::Bytes(held.seal_login_fill(chain, &served, &target, random)?))]))
        }
        "seal_otp" => {
            let chain = vault_chain(args, state)?;
            let read = otp::from_uri(args.text("text")?)?;
            let id = match args.optional_text("id")? {
                Some(id) => String::from(id),
                None => vault_items::new_id(random)?,
            };
            let record = Record { kind: otp::KIND, id: &id, version: args.uint("version")? };
            let envelope = held.seal_otp(chain, &record, &read, &args.cbor_map("contents")?, args.uint("now")?, random)?;
            Ok(results([("envelope", Tape::Bytes(envelope)), ("id", Tape::text(&id))]))
        }
        "open_otp_labels" => {
            let chain = vault_chain(args, state)?;
            let record = Record { kind: otp::KIND, id: args.text("id")?, version: args.uint("version")? };
            let labels = held.open_vault_labels(chain, &record, args.nullable_uint("seen")?, args.bytes("envelope")?)?;
            Ok(results([("labels", from_value(&Value::Map(labels)))]))
        }
        "seal_otp_fill" => {
            let chain = vault_chain(args, state)?;
            let served = served(args)?;
            let field = Field::from_name(args.text("field")?).ok_or_else(|| misuse("field is password or code"))?;
            let (key, run, fill) = (args.bytes("key")?, args.text("run")?, args.bytes("fill")?);
            let target = CodeTarget { key, run, fill, field, origin: args.text("origin")?, top: args.text("top")?, now: args.uint("now")? };
            Ok(results([("sealed", Tape::Bytes(held.seal_otp_fill(chain, &served, &target, random)?))]))
        }
        "show_otp_code" => {
            let chain = vault_chain(args, state)?;
            let served = served(args)?;
            let shown = held.show_otp_code(chain, &served, args.uint("now")?)?;
            Ok(results([
                ("code", Tape::text(&shown.code)),
                ("ends", super::int(shown.ends)?),
                ("digits", super::int(shown.digits)?),
                ("period", super::int(shown.period)?),
            ]))
        }
        "allow_origin" => {
            let chain = vault_chain(args, state)?;
            let served = served(args)?;
            let scope = Scope::from_name(args.text("scope")?).ok_or_else(|| misuse("scope is origin or site"))?;
            let allowance = Allowance { kind: args.text("kind")?, origin: args.text("origin")?, scope, at: args.uint("now")? };
            let (envelope, version) = held.allow_origin(chain, &served, &allowance, random)?;
            Ok(results([("envelope", Tape::Bytes(envelope)), ("version", super::int(version)?)]))
        }
        _ => Err(misuse("not one of the codes' operations")),
    }
}
